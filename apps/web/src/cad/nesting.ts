import type { CadDocument } from './document';
import {
  boxesOverlap,
  dist,
  entitiesBBox,
  entityBBox,
  entityToSegments,
  flattenPathNodes,
  pointToSegmentDist,
  polylineSignedArea,
  segmentSegmentIntersection,
} from './geometry2d';
import type { BBox, CadEntity, NestingOptions, NestingResult, Vec2 } from './types';

export interface NestingPart {
  entityIds: number[];
  bbox: BBox;
  width: number;
  height: number;
  area: number;
}

interface InternalCluster extends NestingPart {
  isClosedContainer: boolean;
}

interface FreeRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

interface Placement {
  partIdx: number;
  sheetIndex: number;
  x: number;
  y: number;
  w: number;
  h: number;
  rotated: boolean;
}

type SortOrder = 'areaDesc' | 'maxSideDesc' | 'heightDesc' | 'widthDesc';
type PackHeuristic = 'bssf' | 'bl';

function unionBBox(a: BBox, b: BBox): BBox {
  return {
    minX: Math.min(a.minX, b.minX),
    minY: Math.min(a.minY, b.minY),
    maxX: Math.max(a.maxX, b.maxX),
    maxY: Math.max(a.maxY, b.maxY),
  };
}

function padBox(b: BBox, pad: number): BBox {
  return {
    minX: b.minX - pad,
    minY: b.minY - pad,
    maxX: b.maxX + pad,
    maxY: b.maxY + pad,
  };
}

function boxArea(b: BBox): number {
  return Math.max(0, b.maxX - b.minX) * Math.max(0, b.maxY - b.minY);
}

function pointInPolygon(pt: Vec2, poly: Vec2[]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const xi = poly[i].x;
    const yi = poly[i].y;
    const xj = poly[j].x;
    const yj = poly[j].y;
    const intersect = yi > pt.y !== yj > pt.y && pt.x < ((xj - xi) * (pt.y - yi)) / (yj - yi + 1e-18) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

function isClosedEntity(e: CadEntity): boolean {
  if (e.type === 'CIRCLE') return true;
  if (e.type === 'LWPOLYLINE' && e.closed && e.vertices.length >= 3) return true;
  if (e.type === 'PATH' && e.closed && e.nodes.length >= 3) return true;
  if (e.type === 'ELLIPSE' && Math.abs(e.endAngle - e.startAngle) >= Math.PI * 2 - 1e-3) return true;
  return false;
}

function entityContainsPoint(e: CadEntity, pt: Vec2, getSegs: () => [Vec2, Vec2][]): boolean {
  if (e.type === 'CIRCLE') {
    return dist(pt, e.center) <= e.radius + 0.05;
  }
  if (e.type === 'PATH' && e.closed && e.nodes.length >= 3) {
    return pointInPolygon(pt, flattenPathNodes(e.nodes, true, 0.25));
  }
  if (e.type === 'LWPOLYLINE' && e.closed && e.vertices.length >= 3) {
    const segs = getSegs();
    if (!segs.length) return false;
    const poly = segs.map((s) => s[0]);
    return pointInPolygon(pt, poly);
  }
  if (e.type === 'ELLIPSE') {
    const segs = getSegs();
    if (segs.length >= 3) return pointInPolygon(pt, segs.map((s) => s[0]));
  }
  return false;
}

function segmentsIntersectOrTouch(segsA: [Vec2, Vec2][], segsB: [Vec2, Vec2][], tol: number): boolean {
  for (const [a1, a2] of segsA) {
    const aMinX = Math.min(a1.x, a2.x) - tol;
    const aMaxX = Math.max(a1.x, a2.x) + tol;
    const aMinY = Math.min(a1.y, a2.y) - tol;
    const aMaxY = Math.max(a1.y, a2.y) + tol;

    for (const [b1, b2] of segsB) {
      if (
        Math.max(b1.x, b2.x) < aMinX ||
        Math.min(b1.x, b2.x) > aMaxX ||
        Math.max(b1.y, b2.y) < aMinY ||
        Math.min(b1.y, b2.y) > aMaxY
      ) {
        continue;
      }
      if (segmentSegmentIntersection(a1, a2, b1, b2)) return true;
      if (
        pointToSegmentDist(a1, b1, b2).dist <= tol ||
        pointToSegmentDist(a2, b1, b2).dist <= tol ||
        pointToSegmentDist(b1, a1, a2).dist <= tol ||
        pointToSegmentDist(b2, a1, a2).dist <= tol
      ) {
        return true;
      }
    }
  }
  return false;
}

/**
 * 将画布实体聚合为可独立排料的 CNC 零件：
 * 1) 保留显式编组（groupId）
 * 2) 任何几何相交、边界重叠或端点邻接（<=0.5mm）的图形合并为同一个整体
 * 3) 被外轮廓包含在内部的图形（内孔 / 槽口 / 雕刻线 / 文字）自动归入外轮廓整体，排料平移旋转时刚性跟随
 */
export function extractNestingParts(doc: CadDocument, restrictIds?: number[]): NestingPart[] {
  const restrictSet = restrictIds && restrictIds.length > 0 ? new Set(restrictIds) : null;
  const candidates = doc
    .orderedVisibleEntities()
    .filter((e) => doc.isLayerEditable(e.layer) && (!restrictSet || restrictSet.has(e.id)));

  if (!candidates.length) return [];

  const n = candidates.length;
  const parent = Array.from({ length: n }, (_, i) => i);
  const find = (i: number): number => {
    while (parent[i] !== i) {
      parent[i] = parent[parent[i]];
      i = parent[i];
    }
    return i;
  };
  const unite = (a: number, b: number) => {
    const ra = find(a);
    const rb = find(b);
    if (ra !== rb) parent[rb] = ra;
  };

  // 1. 同 groupId 合并
  const groupLeader = new Map<number, number>();
  for (let i = 0; i < n; i++) {
    const gid = candidates[i].groupId;
    if (gid !== undefined) {
      const first = groupLeader.get(gid);
      if (first === undefined) groupLeader.set(gid, i);
      else unite(first, i);
    }
  }

  const touchTol = 0.5;
  const bboxes = candidates.map((e) => entityBBox(e));
  const segCache = new Map<number, [Vec2, Vec2][]>();
  const getSegs = (idx: number): [Vec2, Vec2][] => {
    let s = segCache.get(idx);
    if (!s) {
      s = entityToSegments(candidates[idx]);
      segCache.set(idx, s);
    }
    return s;
  };

  // 2. 相交 / 重叠 / 首尾相连的图元传递合并为同一个整体零件
  for (let i = 0; i < n; i++) {
    const boxA = padBox(bboxes[i], touchTol);
    for (let j = i + 1; j < n; j++) {
      if (find(i) === find(j)) continue;
      if (!boxesOverlap(boxA, padBox(bboxes[j], touchTol))) continue;

      const ea = candidates[i];
      const eb = candidates[j];
      if (ea.type === 'TEXT' || eb.type === 'TEXT') {
        if (boxesOverlap(bboxes[i], bboxes[j])) unite(i, j);
        continue;
      }
      if (segmentsIntersectOrTouch(getSegs(i), getSegs(j), touchTol)) {
        unite(i, j);
      }
    }
  }

  // 3. 封闭图形内部的孔/槽/子图形直接并入外封闭图形（Union-Find 传递合一）
  for (let i = 0; i < n; i++) {
    if (!isClosedEntity(candidates[i])) continue;
    const outerBox = bboxes[i];
    const outerArea = boxArea(outerBox);
    const outerPadded = padBox(outerBox, touchTol);

    for (let j = 0; j < n; j++) {
      if (i === j || find(i) === find(j)) continue;
      const innerBox = bboxes[j];
      if (boxArea(innerBox) >= outerArea + 1e-3) continue;
      if (
        innerBox.minX < outerPadded.minX ||
        innerBox.maxX > outerPadded.maxX ||
        innerBox.minY < outerPadded.minY ||
        innerBox.maxY > outerPadded.maxY
      ) {
        continue;
      }
      const center: Vec2 = {
        x: (innerBox.minX + innerBox.maxX) * 0.5,
        y: (innerBox.minY + innerBox.maxY) * 0.5,
      };
      const segsJ = getSegs(j);
      const samplePt = segsJ.length > 0 ? segsJ[0][0] : center;
      if (
        entityContainsPoint(candidates[i], center, () => getSegs(i)) ||
        entityContainsPoint(candidates[i], samplePt, () => getSegs(i))
      ) {
        unite(i, j);
      }
    }
  }

  // 生成连通分量零件簇
  const clusterMap = new Map<number, CadEntity[]>();
  for (let i = 0; i < n; i++) {
    const r = find(i);
    const list = clusterMap.get(r) ?? [];
    list.push(candidates[i]);
    clusterMap.set(r, list);
  }

  const parts: InternalCluster[] = [];
  for (const list of clusterMap.values()) {
    const bbox = entitiesBBox(list);
    if (!bbox) continue;
    const width = Math.max(0.01, bbox.maxX - bbox.minX);
    const height = Math.max(0.01, bbox.maxY - bbox.minY);

    let area = width * height;
    let isClosedContainer = list.some(isClosedEntity);
    if (list.length === 1) {
      const only = list[0];
      if (only.type === 'LWPOLYLINE' && only.closed && only.vertices.length >= 3) {
        area = Math.max(area * 0.1, Math.abs(polylineSignedArea(only.vertices)));
      } else if (only.type === 'CIRCLE') {
        area = Math.PI * only.radius * only.radius;
      }
    } else if (!isClosedContainer && list.every((e) => e.type === 'LINE' || e.type === 'ARC' || e.type === 'LWPOLYLINE')) {
      // 未 Join 的闭合多段散线框（4条以上首尾相连构成的外框）也可包容内部孔洞
      isClosedContainer = list.length >= 3;
    }

    parts.push({
      entityIds: list.map((e) => e.id),
      bbox,
      width,
      height,
      area,
      isClosedContainer,
    });
  }

  // 4. 兜底：若存在由多条未 Join 散线围成的闭合外框且内部包着独立小孔洞，再吸附合并一次
  parts.sort((a, b) => b.width * b.height - a.width * a.height);
  const absorbed = new Set<number>();

  for (let i = 0; i < parts.length; i++) {
    if (absorbed.has(i) || !parts[i].isClosedContainer) continue;
    const outer = parts[i];
    for (let j = i + 1; j < parts.length; j++) {
      if (absorbed.has(j)) continue;
      const inner = parts[j];
      if (
        inner.bbox.minX >= outer.bbox.minX - 0.1 &&
        inner.bbox.maxX <= outer.bbox.maxX + 0.1 &&
        inner.bbox.minY >= outer.bbox.minY - 0.1 &&
        inner.bbox.maxY <= outer.bbox.maxY + 0.1
      ) {
        absorbed.add(j);
        outer.entityIds.push(...inner.entityIds);
        outer.bbox = unionBBox(outer.bbox, inner.bbox);
        outer.width = Math.max(0.01, outer.bbox.maxX - outer.bbox.minX);
        outer.height = Math.max(0.01, outer.bbox.maxY - outer.bbox.minY);
      }
    }
  }

  return parts
    .filter((_, idx) => !absorbed.has(idx))
    .map(({ entityIds, bbox, width, height, area }) => ({ entityIds, bbox, width, height, area }));
}

function subtractFreeRect(free: FreeRect, used: FreeRect): FreeRect[] {
  if (
    used.x >= free.x + free.w - 1e-6 ||
    used.x + used.w <= free.x + 1e-6 ||
    used.y >= free.y + free.h - 1e-6 ||
    used.y + used.h <= free.y + 1e-6
  ) {
    return [free];
  }
  const out: FreeRect[] = [];
  if (used.x > free.x + 1e-6) {
    out.push({ x: free.x, y: free.y, w: used.x - free.x, h: free.h });
  }
  if (used.x + used.w < free.x + free.w - 1e-6) {
    out.push({ x: used.x + used.w, y: free.y, w: free.x + free.w - (used.x + used.w), h: free.h });
  }
  if (used.y > free.y + 1e-6) {
    out.push({ x: free.x, y: free.y, w: free.w, h: used.y - free.y });
  }
  if (used.y + used.h < free.y + free.h - 1e-6) {
    out.push({ x: free.x, y: used.y + used.h, w: free.w, h: free.y + free.h - (used.y + used.h) });
  }
  return out;
}

function pruneFreeRects(rects: FreeRect[]): FreeRect[] {
  const out: FreeRect[] = [];
  for (let i = 0; i < rects.length; i++) {
    const a = rects[i];
    if (a.w <= 1e-4 || a.h <= 1e-4) continue;
    let contained = false;
    for (let j = 0; j < rects.length; j++) {
      if (i === j) continue;
      const b = rects[j];
      if (
        a.x >= b.x - 1e-6 &&
        a.y >= b.y - 1e-6 &&
        a.x + a.w <= b.x + b.w + 1e-6 &&
        a.y + a.h <= b.y + b.h + 1e-6
      ) {
        if (
          i > j ||
          Math.abs(a.w - b.w) > 1e-5 ||
          Math.abs(a.h - b.h) > 1e-5 ||
          Math.abs(a.x - b.x) > 1e-5 ||
          Math.abs(a.y - b.y) > 1e-5
        ) {
          contained = true;
          break;
        }
      }
    }
    if (!contained) out.push(a);
  }
  return out;
}

function packVariant(
  parts: NestingPart[],
  usableW: number,
  usableH: number,
  margin: number,
  partGap: number,
  allowRotate90: boolean,
  order: SortOrder,
  heuristic: PackHeuristic,
): { placements: Placement[]; unplaced: number[]; sheetCount: number; maxUsedX: number } {
  const indices = parts.map((_, i) => i);
  indices.sort((ia, ib) => {
    const a = parts[ia];
    const b = parts[ib];
    if (order === 'areaDesc') return b.width * b.height - a.width * a.height;
    if (order === 'maxSideDesc') return Math.max(b.width, b.height) - Math.max(a.width, a.height);
    if (order === 'heightDesc') return b.height - a.height || b.width - a.width;
    return b.width - a.width || b.height - a.height;
  });

  // 技巧：把每个零件外扩 partGap，同时把整板右/上安全区也外扩 partGap，确保相邻零件严格保持 >= partGap 且贴板边不浪费刀缝
  const capW = usableW + partGap;
  const capH = usableH + partGap;

  const sheets: FreeRect[][] = [[{ x: margin, y: margin, w: capW, h: capH }]];
  const placements: Placement[] = [];
  const unplaced: number[] = [];
  let maxUsedX = 0;

  const findBestInSheet = (
    freeList: FreeRect[],
    reqW: number,
    reqH: number,
    rot: boolean,
  ): { x: number; y: number; w: number; h: number; rotated: boolean; s1: number; s2: number } | null => {
    let best: { x: number; y: number; w: number; h: number; rotated: boolean; s1: number; s2: number } | null = null;
    for (const r of freeList) {
      if (reqW <= r.w + 1e-6 && reqH <= r.h + 1e-6) {
        const s1 = heuristic === 'bssf' ? Math.min(r.w - reqW, r.h - reqH) : r.y;
        const s2 = heuristic === 'bssf' ? Math.max(r.w - reqW, r.h - reqH) : r.x;
        if (
          !best ||
          s1 < best.s1 - 1e-5 ||
          (Math.abs(s1 - best.s1) <= 1e-5 && (s2 < best.s2 - 1e-5 || (Math.abs(s2 - best.s2) <= 1e-5 && (r.y < best.y - 1e-5 || (Math.abs(r.y - best.y) <= 1e-5 && r.x < best.x)))))
        ) {
          best = { x: r.x, y: r.y, w: reqW, h: reqH, rotated: rot, s1, s2 };
        }
      }
    }
    return best;
  };

  for (const idx of indices) {
    const p = parts[idx];
    const reqW0 = p.width + partGap;
    const reqH0 = p.height + partGap;
    const canRot = allowRotate90 && Math.abs(p.width - p.height) > 1e-4;
    const reqW1 = p.height + partGap;
    const reqH1 = p.width + partGap;

    let chosenSheet = -1;
    let bestPick: ReturnType<typeof findBestInSheet> = null;

    for (let s = 0; s < sheets.length; s++) {
      const c0 = findBestInSheet(sheets[s], reqW0, reqH0, false);
      const c1 = canRot ? findBestInSheet(sheets[s], reqW1, reqH1, true) : null;
      const pick =
        c0 && c1
          ? c0.s1 < c1.s1 - 1e-5 || (Math.abs(c0.s1 - c1.s1) <= 1e-5 && c0.s2 <= c1.s2)
            ? c0
            : c1
          : c0 ?? c1;
      if (pick) {
        chosenSheet = s;
        bestPick = pick;
        break;
      }
    }

    if (chosenSheet < 0) {
      const newSheet: FreeRect[] = [{ x: margin, y: margin, w: capW, h: capH }];
      const c0 = findBestInSheet(newSheet, reqW0, reqH0, false);
      const c1 = canRot ? findBestInSheet(newSheet, reqW1, reqH1, true) : null;
      const pick =
        c0 && c1
          ? c0.s1 < c1.s1 - 1e-5 || (Math.abs(c0.s1 - c1.s1) <= 1e-5 && c0.s2 <= c1.s2)
            ? c0
            : c1
          : c0 ?? c1;
      if (!pick) {
        unplaced.push(idx);
        continue;
      }
      sheets.push(newSheet);
      chosenSheet = sheets.length - 1;
      bestPick = pick;
    }

    if (!bestPick) continue;

    // 从对应板材空余矩形中减去已占区域
    const nextFree: FreeRect[] = [];
    for (const r of sheets[chosenSheet]) {
      nextFree.push(...subtractFreeRect(r, { x: bestPick.x, y: bestPick.y, w: bestPick.w, h: bestPick.h }));
    }
    sheets[chosenSheet] = pruneFreeRects(nextFree);

    const actualW = bestPick.rotated ? p.height : p.width;
    const actualH = bestPick.rotated ? p.width : p.height;
    placements.push({
      partIdx: idx,
      sheetIndex: chosenSheet,
      x: bestPick.x,
      y: bestPick.y,
      w: actualW,
      h: actualH,
      rotated: bestPick.rotated,
    });
    if (chosenSheet === sheets.length - 1) {
      maxUsedX = Math.max(maxUsedX, bestPick.x + actualW);
    }
  }

  return { placements, unplaced, sheetCount: placements.length > 0 ? sheets.length : 1, maxUsedX };
}

/** 对文档（或当前选中图形）执行 2D CNC 自动排料，支持一键 Ctrl+Z 撤销 */
export function applyAutoNesting(
  doc: CadDocument,
  options: NestingOptions,
  selectedIds?: number[],
): NestingResult {
  const restrict = options.onlySelection && selectedIds?.length ? selectedIds : undefined;
  const parts = extractNestingParts(doc, restrict);
  if (!parts.length) {
    return {
      partCount: 0,
      placedCount: 0,
      unplacedCount: 0,
      sheetCount: 0,
      utilizationPct: 0,
      usedArea: 0,
      totalSheetArea: 0,
    };
  }

  const sheetW = Math.max(20, options.sheetWidth);
  const sheetH = Math.max(20, options.sheetHeight);
  const margin = Math.max(0, Math.min(options.margin, Math.min(sheetW, sheetH) * 0.45));
  const partGap = Math.max(0, options.partGap);
  const sheetSpacing = Math.max(10, options.sheetSpacing ?? 80);
  const usableW = sheetW - margin * 2;
  const usableH = sheetH - margin * 2;

  const orders: SortOrder[] = ['areaDesc', 'maxSideDesc', 'heightDesc', 'widthDesc'];
  const heuristics: PackHeuristic[] = ['bssf', 'bl'];
  let best: ReturnType<typeof packVariant> | null = null;

  for (const order of orders) {
    for (const heur of heuristics) {
      const candidate = packVariant(parts, usableW, usableH, margin, partGap, options.allowRotate90, order, heur);
      if (
        !best ||
        candidate.unplaced.length < best.unplaced.length ||
        (candidate.unplaced.length === best.unplaced.length &&
          (candidate.sheetCount < best.sheetCount ||
            (candidate.sheetCount === best.sheetCount && candidate.maxUsedX < best.maxUsedX)))
      ) {
        best = candidate;
      }
    }
  }

  const result = best!;
  doc.saveUndo();

  let usedArea = 0;
  for (const pl of result.placements) {
    const part = parts[pl.partIdx];
    const sheetOffsetX = pl.sheetIndex * (sheetW + sheetSpacing);
    let curBox = part.bbox;
    if (pl.rotated) {
      const cx = (curBox.minX + curBox.maxX) * 0.5;
      const cy = (curBox.minY + curBox.maxY) * 0.5;
      doc.rotateEntities(part.entityIds, { x: cx, y: cy }, Math.PI * 0.5, false);
      const updated = entitiesBBox(doc.getEntities(part.entityIds));
      if (updated) curBox = updated;
    }
    const dx = sheetOffsetX + pl.x - curBox.minX;
    const dy = pl.y - curBox.minY;
    if (Math.abs(dx) > 1e-6 || Math.abs(dy) > 1e-6) {
      doc.translateEntities(part.entityIds, dx, dy, false);
    }
    usedArea += part.area;
  }

  // 超出单张板材最大尺寸的超大件，统一移至板材下方留白区避免和排好的零件重叠
  let overflowX = 0;
  for (const uIdx of result.unplaced) {
    const part = parts[uIdx];
    const dx = overflowX - part.bbox.minX;
    const dy = -part.height - 60 - part.bbox.minY;
    doc.translateEntities(part.entityIds, dx, dy, false);
    overflowX += part.width + partGap;
  }

  const sheetCount = Math.max(1, result.sheetCount);
  const totalSheetArea = sheetCount * sheetW * sheetH;
  const utilizationPct = totalSheetArea > 0 ? Math.min(100, (usedArea / totalSheetArea) * 100) : 0;

  return {
    partCount: parts.length,
    placedCount: result.placements.length,
    unplacedCount: result.unplaced.length,
    sheetCount,
    utilizationPct,
    usedArea,
    totalSheetArea,
  };
}
