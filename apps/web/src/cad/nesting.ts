import type { CadDocument } from './document';
import {
  boxesOverlap,
  dist,
  entitiesBBox,
  entityBBox,
  entityToSegments,
  flattenPathNodes,
  polylineSignedArea,
} from './geometry2d';
import {
  padBox,
  pointInPolygon,
  segmentsIntersectOrTouch,
  solveSingleNesting,
  type PartShape,
  type SerializablePart,
} from './nestingCore';
import type { BBox, CadEntity, NestingOptions, NestingPlanCandidate, NestingResult, Vec2 } from './types';

export interface NestingPart {
  entityIds: number[];
  bbox: BBox;
  width: number;
  height: number;
  area: number;
}

function unionBBox(a: BBox, b: BBox): BBox {
  return {
    minX: Math.min(a.minX, b.minX),
    minY: Math.min(a.minY, b.minY),
    maxX: Math.max(a.maxX, b.maxX),
    maxY: Math.max(a.maxY, b.maxY),
  };
}

function boxArea(b: BBox): number {
  return Math.max(0, b.maxX - b.minX) * Math.max(0, b.maxY - b.minY);
}

function polygonSignedArea(poly: Vec2[]): number {
  if (poly.length < 3) return 0;
  let sum = 0;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    sum += poly[j].x * poly[i].y - poly[i].x * poly[j].y;
  }
  return sum * 0.5;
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
    return pointInPolygon(pt, segs.map((s) => s[0]));
  }
  if (e.type === 'ELLIPSE') {
    const segs = getSegs();
    if (segs.length >= 3) return pointInPolygon(pt, segs.map((s) => s[0]));
  }
  return false;
}

function closedEntityArea(e: CadEntity): number {
  if (e.type === 'CIRCLE') return Math.PI * e.radius * e.radius;
  if (e.type === 'LWPOLYLINE' && e.closed && e.vertices.length >= 3) {
    return Math.abs(polylineSignedArea(e.vertices));
  }
  if (e.type === 'PATH' && e.closed && e.nodes.length >= 3) {
    return Math.abs(polygonSignedArea(flattenPathNodes(e.nodes, true, 0.25)));
  }
  if (e.type === 'ELLIPSE' && Math.abs(e.endAngle - e.startAngle) >= Math.PI * 2 - 1e-3) {
    const a = Math.hypot(e.major.x, e.major.y);
    return Math.PI * a * a * Math.abs(e.axisRatio);
  }
  return 0;
}

function closedEntityLocalPoly(e: CadEntity, ox: number, oy: number): Vec2[] {
  if (e.type === 'PATH' && e.closed && e.nodes.length >= 3) {
    return flattenPathNodes(e.nodes, true, 0.5).map((p) => ({ x: p.x - ox, y: p.y - oy }));
  }
  const segs = entityToSegments(e);
  if (segs.length < 3) return [];
  return segs.map(([a]) => ({ x: a.x - ox, y: a.y - oy }));
}

function findOptimalAlignmentAngle(
  localSegs: [Vec2, Vec2][],
  origW: number,
  origH: number,
): { bestAngleRad: number; orientedW: number; orientedH: number } {
  const origArea = origW * origH;
  if (!localSegs.length || localSegs.length > 160) {
    return { bestAngleRad: 0, orientedW: origW, orientedH: origH };
  }

  let bestAngleRad = 0;
  let bestW = origW;
  let bestH = origH;
  let bestArea = origArea;

  for (let deg = 15; deg < 180; deg += 15) {
    if (deg === 90) continue;
    const rad = (deg * Math.PI) / 180;
    const c = Math.cos(rad);
    const s = Math.sin(rad);
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const [a, b] of localSegs) {
      const ax = a.x * c - a.y * s;
      const ay = a.x * s + a.y * c;
      const bx = b.x * c - b.y * s;
      const by = b.x * s + b.y * c;
      if (ax < minX) minX = ax;
      if (bx < minX) minX = bx;
      if (ay < minY) minY = ay;
      if (by < minY) minY = by;
      if (ax > maxX) maxX = ax;
      if (bx > maxX) maxX = bx;
      if (ay > maxY) maxY = ay;
      if (by > maxY) maxY = by;
    }
    const w = Math.max(0.01, maxX - minX);
    const h = Math.max(0.01, maxY - minY);
    const area = w * h;
    if (area < bestArea * 0.99) {
      bestArea = area;
      bestAngleRad = rad;
      bestW = w;
      bestH = h;
    }
  }

  return { bestAngleRad, orientedW: bestW, orientedH: bestH };
}

function buildPartShape(entities: CadEntity[], bbox: BBox, area: number): PartShape {
  const width = Math.max(0.01, bbox.maxX - bbox.minX);
  const height = Math.max(0.01, bbox.maxY - bbox.minY);
  const fillRatio = area / (width * height);
  const ox = bbox.minX;
  const oy = bbox.minY;

  const closedEnts = entities
    .filter(isClosedEntity)
    .map((e) => ({ entity: e, box: entityBBox(e), area: boxArea(entityBBox(e)) }))
    .sort((a, b) => b.area - a.area);

  const outerEntities: CadEntity[] = [];
  const innerHoles: Vec2[][] = [];

  if (closedEnts.length > 0) {
    const largest = closedEnts[0];
    outerEntities.push(largest.entity);

    const otherBoxes = entities.map((e) => ({ id: e.id, box: entityBBox(e) }));

    for (const e of entities) {
      if (e.id === largest.entity.id) continue;
      const eb = entityBBox(e);
      const insideLargest =
        eb.minX >= largest.box.minX - 0.1 &&
        eb.maxX <= largest.box.maxX + 0.1 &&
        eb.minY >= largest.box.minY - 0.1 &&
        eb.maxY <= largest.box.maxY + 0.1;

      if (!insideLargest && e.type !== 'TEXT') {
        outerEntities.push(e);
      } else if (insideLargest && isClosedEntity(e)) {
        const hw = eb.maxX - eb.minX;
        const hh = eb.maxY - eb.minY;
        const holeArea = closedEntityArea(e);
        if (hw >= 30 && hh >= 30 && holeArea >= 1200 && holeArea >= area * 0.1) {
          // 确保该大孔内部没有浮空的其它加工特征，才允许孔内套裁
          const hasInnerFeature = otherBoxes.some(
            (ob) =>
              ob.id !== largest.entity.id &&
              ob.id !== e.id &&
              ob.box.minX >= eb.minX - 0.1 &&
              ob.box.maxX <= eb.maxX + 0.1 &&
              ob.box.minY >= eb.minY - 0.1 &&
              ob.box.maxY <= eb.maxY + 0.1,
          );
          if (!hasInnerFeature) {
            const poly = closedEntityLocalPoly(e, ox, oy);
            if (poly.length >= 3) innerHoles.push(poly);
          }
        }
      }
    }
  } else {
    for (const e of entities) {
      if (e.type !== 'TEXT') outerEntities.push(e);
    }
  }

  const localSegs: [Vec2, Vec2][] = [];
  const localPolys: Vec2[][] = [];

  for (const e of outerEntities) {
    if (e.type === 'PATH' && e.closed && e.nodes.length >= 3) {
      const pts = flattenPathNodes(e.nodes, true, 0.5).map((p) => ({ x: p.x - ox, y: p.y - oy }));
      if (pts.length >= 3) {
        localPolys.push(pts);
        for (let i = 0; i < pts.length; i++) {
          localSegs.push([pts[i], pts[(i + 1) % pts.length]]);
        }
      }
      continue;
    }
    const segs = entityToSegments(e).map(([a, b]): [Vec2, Vec2] => [
      { x: a.x - ox, y: a.y - oy },
      { x: b.x - ox, y: b.y - oy },
    ]);
    localSegs.push(...segs);
    if (isClosedEntity(e) && segs.length >= 3) {
      localPolys.push(segs.map((s) => s[0]));
    }
  }

  const isNonRect = fillRatio < 0.88 && localSegs.length > 0 && localSegs.length <= 160;
  const { bestAngleRad, orientedW, orientedH } = findOptimalAlignmentAngle(localSegs, width, height);

  return { localSegs, localPolys, innerHoles, fillRatio, isNonRect, bestAngleRad, orientedW, orientedH };
}

/**
 * 提取可独立排料且可序列化的 CNC 零件列表（支持传入 Web Worker）：
 * 1) 保留显式编组（groupId）
 * 2) 任何几何相交、边界重叠或端点邻接（<=0.5mm）的图形合并为同一个整体
 * 3) 被外轮廓包含在内部的图形（内孔 / 槽口 / 雕刻线 / 文字）自动归入外轮廓整体，排料平移旋转时刚性跟随
 */
export function extractSerializableParts(
  doc: CadDocument,
  options?: Pick<NestingOptions, 'grainLockedLayers'>,
  restrictIds?: number[],
): SerializablePart[] {
  const restrictSet = restrictIds && restrictIds.length > 0 ? new Set(restrictIds) : null;
  const candidates = doc
    .orderedVisibleEntities()
    .filter((e) => doc.isLayerEditable(e.layer) && (!restrictSet || restrictSet.has(e.id)));

  if (!candidates.length) return [];

  const lockedLayers = new Set((options?.grainLockedLayers ?? []).map((l) => l.toLowerCase()));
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

  const clusterMap = new Map<number, CadEntity[]>();
  for (let i = 0; i < n; i++) {
    const r = find(i);
    const list = clusterMap.get(r) ?? [];
    list.push(candidates[i]);
    clusterMap.set(r, list);
  }

  const rawClusters: { entities: CadEntity[]; bbox: BBox; width: number; height: number; isClosedContainer: boolean }[] = [];
  for (const list of clusterMap.values()) {
    const bbox = entitiesBBox(list);
    if (!bbox) continue;
    const width = Math.max(0.01, bbox.maxX - bbox.minX);
    const height = Math.max(0.01, bbox.maxY - bbox.minY);
    let isClosedContainer = list.some(isClosedEntity);
    if (!isClosedContainer && list.every((e) => e.type === 'LINE' || e.type === 'ARC' || e.type === 'LWPOLYLINE')) {
      isClosedContainer = list.length >= 3;
    }
    rawClusters.push({ entities: list, bbox, width, height, isClosedContainer });
  }

  // 4. 兜底：若存在由多条未 Join 散线围成的闭合外框且内部包着独立小孔洞，再吸附合并一次
  rawClusters.sort((a, b) => b.width * b.height - a.width * a.height);
  const absorbed = new Set<number>();

  for (let i = 0; i < rawClusters.length; i++) {
    if (absorbed.has(i) || !rawClusters[i].isClosedContainer) continue;
    const outer = rawClusters[i];
    for (let j = i + 1; j < rawClusters.length; j++) {
      if (absorbed.has(j)) continue;
      const inner = rawClusters[j];
      if (
        inner.bbox.minX >= outer.bbox.minX - 0.1 &&
        inner.bbox.maxX <= outer.bbox.maxX + 0.1 &&
        inner.bbox.minY >= outer.bbox.minY - 0.1 &&
        inner.bbox.maxY <= outer.bbox.maxY + 0.1
      ) {
        absorbed.add(j);
        outer.entities.push(...inner.entities);
        outer.bbox = unionBBox(outer.bbox, inner.bbox);
        outer.width = Math.max(0.01, outer.bbox.maxX - outer.bbox.minX);
        outer.height = Math.max(0.01, outer.bbox.maxY - outer.bbox.minY);
      }
    }
  }

  const parts: SerializablePart[] = [];
  for (let i = 0; i < rawClusters.length; i++) {
    if (absorbed.has(i)) continue;
    const cl = rawClusters[i];
    const boxA = cl.width * cl.height;
    let maxClosed = 0;
    let primaryLayer = cl.entities[0]?.layer ?? '0';
    let maxEntBoxA = -1;
    for (const e of cl.entities) {
      if (isClosedEntity(e)) {
        const ca = closedEntityArea(e);
        if (ca > maxClosed) maxClosed = ca;
      }
      const ba = boxArea(entityBBox(e));
      if (ba > maxEntBoxA) {
        maxEntBoxA = ba;
        primaryLayer = e.layer;
      }
    }
    const area = maxClosed > 0 ? Math.max(boxA * 0.05, Math.min(boxA, maxClosed)) : boxA;
    const grainLocked = cl.entities.some((e) => lockedLayers.has((e.layer || '0').toLowerCase()));

    parts.push({
      entityIds: cl.entities.map((e) => e.id),
      layer: primaryLayer,
      grainLocked,
      bbox: cl.bbox,
      width: cl.width,
      height: cl.height,
      area,
      shape: buildPartShape(cl.entities, cl.bbox, area),
    });
  }

  return parts;
}

export function extractNestingParts(doc: CadDocument, restrictIds?: number[]): NestingPart[] {
  return extractSerializableParts(doc, undefined, restrictIds).map(({ entityIds, bbox, width, height, area }) => ({
    entityIds,
    bbox,
    width,
    height,
    area,
  }));
}

/** 把选中的排料方案精确写回 CAD 文档 */
export function applyNestingPlanToDoc(
  doc: CadDocument,
  parts: SerializablePart[],
  plan: NestingPlanCandidate,
  sheetSpacing = 80,
  partGap = 6,
  recordUndo = true,
): void {
  if (recordUndo) doc.saveUndo();

  const sheetW = plan.sheetWidth;
  for (const pl of plan.placements) {
    const part = parts[pl.partIdx];
    const sheetOffsetX = pl.sheetIndex * (sheetW + sheetSpacing);
    let curBox = part.bbox;
    if (Math.abs(pl.angleRad) > 1e-6) {
      const cx = (curBox.minX + curBox.maxX) * 0.5;
      const cy = (curBox.minY + curBox.maxY) * 0.5;
      doc.rotateEntities(part.entityIds, { x: cx, y: cy }, pl.angleRad, false);
      const updated = entitiesBBox(doc.getEntities(part.entityIds));
      if (updated) curBox = updated;
    }
    const dx = sheetOffsetX + pl.x - curBox.minX;
    const dy = pl.y - curBox.minY;
    if (Math.abs(dx) > 1e-6 || Math.abs(dy) > 1e-6) {
      doc.translateEntities(part.entityIds, dx, dy, false);
    }
  }

  let overflowX = 0;
  for (const uIdx of plan.unplaced) {
    const part = parts[uIdx];
    const dx = overflowX - part.bbox.minX;
    const dy = -part.height - 60 - part.bbox.minY;
    doc.translateEntities(part.entityIds, dx, dy, false);
    overflowX += part.width + partGap;
  }
}

/** 对文档（或当前选中图形）执行 2D CNC 自动排料，支持一键 Ctrl+Z 撤销 */
export function applyAutoNesting(
  doc: CadDocument,
  options: NestingOptions,
  selectedIds?: number[],
): NestingResult {
  const restrict = options.onlySelection && selectedIds?.length ? selectedIds : undefined;
  const parts = extractSerializableParts(doc, options, restrict);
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

  const plan = solveSingleNesting(parts, options);
  const sheetSpacing = Math.max(10, options.sheetSpacing ?? 80);
  const partGap = Math.max(0, options.partGap);
  applyNestingPlanToDoc(doc, parts, plan, sheetSpacing, partGap, true);
  return plan.result;
}
