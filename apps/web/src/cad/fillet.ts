import { bulgeArcInfo } from '@shibalens/loaders/dxf';
import type { CadDocument } from './document';
import {
  add,
  bulgeFromArc,
  ccwSweep,
  cross,
  dist,
  dot,
  len,
  lineLineIntersection,
  norm,
  normAngle,
  pointToArcDist,
  pointToSegmentDist,
  polylineSignedArea,
  scaleV,
  sub,
} from './geometry2d';
import type {
  BatchFilletPreviewItem,
  CadEntity,
  CadPolylineEntity,
  CadVertex,
  CncFilletType,
  FilletArcPreview,
  FilletBatchScope,
  FilletTargetPreview,
  Vec2,
} from './types';

const DEG = Math.PI / 180;
const EDGE_EPS = 1e-4;

interface CornerGeom {
  pPrev: Vec2;
  v: Vec2;
  pNext: Vec2;
  u1: Vec2;
  u2: Vec2;
  L1: number;
  L2: number;
  theta: number;
  bisector: Vec2;
  turn: number;
}

export interface PolylineFilletSpan {
  startIdx: number;
  endIdx: number;
  corner: Vec2;
  prevAnchor: Vec2;
  nextAnchor: Vec2;
  radius: number;
  arcs: FilletArcPreview[];
  arcMidpoint: Vec2;
}

function analyzeCorner(pPrev: Vec2, v: Vec2, pNext: Vec2): CornerGeom | null {
  const e1raw = sub(pPrev, v);
  const e2raw = sub(pNext, v);
  const L1 = len(e1raw);
  const L2 = len(e2raw);
  if (L1 < EDGE_EPS || L2 < EDGE_EPS) return null;
  const u1 = scaleV(e1raw, 1 / L1);
  const u2 = scaleV(e2raw, 1 / L2);
  const cosTheta = Math.max(-1, Math.min(1, dot(u1, u2)));
  const theta = Math.acos(cosTheta);
  if (theta < 4 * DEG || theta > 176 * DEG) return null;
  const bisector = norm(add(u1, u2));
  if (len(bisector) < 1e-8) return null;
  // (-u1) x u2 = u2 x u1；> 0 表示沿 prev->v->next 为左转（CCW）
  const turn = cross(u2, u1);
  if (Math.abs(turn) < 1e-9) return null;
  return { pPrev, v, pNext, u1, u2, L1, L2, theta, bisector, turn };
}

function arcPreview(center: Vec2, radius: number, pStart: Vec2, pEnd: Vec2, ccw: boolean): FilletArcPreview {
  const a1 = Math.atan2(pStart.y - center.y, pStart.x - center.x);
  const a2 = Math.atan2(pEnd.y - center.y, pEnd.x - center.x);
  return { center, radius, startAngle: a1, endAngle: a2, ccw };
}

function buildCornerReplacement(
  geom: CornerGeom,
  kind: Exclude<CncFilletType, 'remove'>,
  radius: number,
  clearance: number,
  cursor?: Vec2,
  explicitTboneSide?: 1 | 2,
): { valid: boolean; vertices: CadVertex[]; arcs: FilletArcPreview[]; reason?: 'edgeTooShort' | 'collinear'; maxRadius?: number; chosenSide?: 1 | 2 } {
  const { v, u1, u2, L1, L2, theta, bisector, turn } = geom;
  const ccw = turn > 0;
  const R = Math.max(1e-4, radius + (kind === 'normal' ? 0 : Math.max(0, clearance)));

  if (kind === 'normal') {
    const tanHalf = Math.tan(theta / 2);
    const sinHalf = Math.sin(theta / 2);
    const d = R / tanHalf;
    const maxR = Math.min(L1, L2) * tanHalf;
    if (d >= L1 - EDGE_EPS || d >= L2 - EDGE_EPS) {
      return { valid: false, vertices: [], arcs: [], reason: 'edgeTooShort', maxRadius: Math.max(0, maxR - 1e-3) };
    }
    const p1 = add(v, scaleV(u1, d));
    const p2 = add(v, scaleV(u2, d));
    const center = add(v, scaleV(bisector, R / sinHalf));
    const b = bulgeFromArc(p1, p2, center, ccw);
    return {
      valid: true,
      vertices: [
        { x: p1.x, y: p1.y, bulge: b },
        { x: p2.x, y: p2.y },
      ],
      arcs: [arcPreview(center, R, p1, p2, ccw)],
    };
  }

  if (kind === 'dogbone') {
    const cosHalf = Math.cos(theta / 2);
    const t = 2 * R * cosHalf;
    const maxR = Math.min(L1, L2) / (2 * cosHalf);
    if (t >= L1 - EDGE_EPS || t >= L2 - EDGE_EPS) {
      return { valid: false, vertices: [], arcs: [], reason: 'edgeTooShort', maxRadius: Math.max(0, maxR - 1e-3) };
    }
    const center = add(v, scaleV(bisector, R));
    const p1 = add(v, scaleV(u1, t));
    const p2 = add(v, scaleV(u2, t));
    const sweep = 2 * (Math.PI - theta);
    if (sweep > Math.PI * 1.15) {
      const b1 = bulgeFromArc(p1, v, center, ccw);
      const b2 = bulgeFromArc(v, p2, center, ccw);
      return {
        valid: true,
        vertices: [
          { x: p1.x, y: p1.y, bulge: b1 },
          { x: v.x, y: v.y, bulge: b2 },
          { x: p2.x, y: p2.y },
        ],
        arcs: [arcPreview(center, R, p1, v, ccw), arcPreview(center, R, v, p2, ccw)],
      };
    }
    const b = bulgeFromArc(p1, p2, center, ccw);
    return {
      valid: true,
      vertices: [
        { x: p1.x, y: p1.y, bulge: b },
        { x: p2.x, y: p2.y },
      ],
      arcs: [arcPreview(center, R, p1, p2, ccw)],
    };
  }

  if (kind === 'tbone') {
    let side: 1 | 2 = explicitTboneSide ?? 2;
    if (!explicitTboneSide && cursor) {
      const dToEdge1 = pointToSegmentDist(cursor, v, geom.pPrev).dist;
      const dToEdge2 = pointToSegmentDist(cursor, v, geom.pNext).dist;
      side = dToEdge2 <= dToEdge1 ? 2 : 1;
    }
    const sinT = Math.sin(theta);
    const t = 2 * R * sinT;
    if (side === 2) {
      const maxR = L1 / (2 * Math.max(sinT, 1e-6));
      if (t >= L1 - EDGE_EPS) {
        return { valid: false, vertices: [], arcs: [], reason: 'edgeTooShort', maxRadius: Math.max(0, maxR - 1e-3), chosenSide: 2 };
      }
      let n2 = { x: -u2.y, y: u2.x };
      if (dot(n2, u1) < 0) n2 = scaleV(n2, -1);
      const center = add(v, scaleV(n2, R));
      const p1 = add(v, scaleV(u1, t));
      const p2 = { ...v };
      const b = bulgeFromArc(p1, p2, center, ccw);
      return {
        valid: true,
        vertices: [
          { x: p1.x, y: p1.y, bulge: b },
          { x: p2.x, y: p2.y },
        ],
        arcs: [arcPreview(center, R, p1, p2, ccw)],
        chosenSide: 2,
      };
    } else {
      const maxR = L2 / (2 * Math.max(sinT, 1e-6));
      if (t >= L2 - EDGE_EPS) {
        return { valid: false, vertices: [], arcs: [], reason: 'edgeTooShort', maxRadius: Math.max(0, maxR - 1e-3), chosenSide: 1 };
      }
      let n1 = { x: -u1.y, y: u1.x };
      if (dot(n1, u2) < 0) n1 = scaleV(n1, -1);
      const center = add(v, scaleV(n1, R));
      const p1 = { ...v };
      const p2 = add(v, scaleV(u2, t));
      const b = bulgeFromArc(p1, p2, center, ccw);
      return {
        valid: true,
        vertices: [
          { x: p1.x, y: p1.y, bulge: b },
          { x: p2.x, y: p2.y },
        ],
        arcs: [arcPreview(center, R, p1, p2, ccw)],
        chosenSide: 1,
      };
    }
  }

  // plasma / drag-knife 外部回环角
  const tanHalf = Math.tan(theta / 2);
  const sinHalf = Math.sin(theta / 2);
  const d = R / tanHalf;
  const center = sub(v, scaleV(bisector, R / sinHalf));
  const t1 = sub(v, scaleV(u1, d));
  const t2 = sub(v, scaleV(u2, d));
  const apex = sub(center, scaleV(bisector, R));
  const outerCcw = !ccw;
  const b1 = bulgeFromArc(t1, apex, center, outerCcw);
  const b2 = bulgeFromArc(apex, t2, center, outerCcw);
  return {
    valid: true,
    vertices: [
      { x: t1.x, y: t1.y, bulge: b1 },
      { x: apex.x, y: apex.y, bulge: b2 },
      { x: t2.x, y: t2.y },
    ],
    arcs: [arcPreview(center, R, t1, apex, outerCcw), arcPreview(center, R, apex, t2, outerCcw)],
  };
}

/** 识别多段线上所有可逆的角部圆角/狗骨/T型/等离子弧段（自动跳过腰型槽半圆端或平行直边） */
export function findPolylineFilletSpans(poly: Pick<CadPolylineEntity, 'vertices' | 'closed'>): PolylineFilletSpan[] {
  const verts = poly.vertices;
  const n = verts.length;
  if (n < 3) return [];
  const segCount = poly.closed ? n : n - 1;
  const visited = new Set<number>();
  const spans: PolylineFilletSpan[] = [];

  for (let i = 0; i < segCount; i++) {
    if (visited.has(i)) continue;
    const va = verts[i];
    const vb = verts[(i + 1) % n];
    if (!va.bulge || Math.abs(va.bulge) < 1e-7) continue;
    const baseInfo = bulgeArcInfo([va.x, va.y], [vb.x, vb.y], va.bulge);
    if (!baseInfo) continue;

    const sameCircle = (idx: number): boolean => {
      const a = verts[idx];
      const b = verts[(idx + 1) % n];
      if (!a.bulge || Math.abs(a.bulge) < 1e-7) return false;
      const info = bulgeArcInfo([a.x, a.y], [b.x, b.y], a.bulge);
      if (!info) return false;
      return Math.hypot(info.cx - baseInfo.cx, info.cy - baseInfo.cy) < 1e-3 && Math.abs(info.radius - baseInfo.radius) < 1e-3;
    };

    let startSeg = i;
    let endSeg = i;
    const groupSegs = new Set<number>([i]);

    // 向前合并同圆弧（针对回绕或拆分弧）
    for (let step = 0; step < segCount; step++) {
      const prevSeg = (startSeg - 1 + n) % n;
      if (!poly.closed && startSeg === 0) break;
      if (groupSegs.has(prevSeg) || !sameCircle(prevSeg)) break;
      groupSegs.add(prevSeg);
      startSeg = prevSeg;
    }

    // 向后合并同圆弧
    for (let step = 0; step < segCount; step++) {
      const nextSeg = (endSeg + 1) % n;
      if (!poly.closed && nextSeg >= segCount) break;
      if (groupSegs.has(nextSeg) || !sameCircle(nextSeg)) break;
      groupSegs.add(nextSeg);
      endSeg = nextSeg;
    }

    for (const s of groupSegs) visited.add(s);

    const startIdx = startSeg;
    const endIdx = (endSeg + 1) % n;
    if (!poly.closed && (startIdx === 0 || endIdx === n - 1)) continue;

    const prevIdx = (startIdx - 1 + n) % n;
    const nextIdx = (endIdx + 1) % n;
    // 前后必须是直边（且不能是零长退化边）
    if (verts[prevIdx].bulge && Math.abs(verts[prevIdx].bulge!) > 1e-6) continue;
    if (verts[endIdx].bulge && Math.abs(verts[endIdx].bulge!) > 1e-6) continue;

    const prevEdgeA = verts[prevIdx];
    const prevEdgeB = verts[startIdx];
    const nextEdgeA = verts[endIdx];
    const nextEdgeB = verts[nextIdx];
    if (dist(prevEdgeA, prevEdgeB) < EDGE_EPS || dist(nextEdgeA, nextEdgeB) < EDGE_EPS) continue;

    // 两条相邻直边必须相交（不能平行，避免误伤腰型槽半圆端）
    const corner = lineLineIntersection(prevEdgeA, prevEdgeB, nextEdgeA, nextEdgeB);
    if (!corner) continue;

    const maxSpanDist = Math.max(baseInfo.radius * 6, 0.5);
    if (dist(corner, prevEdgeB) > maxSpanDist || dist(corner, nextEdgeA) > maxSpanDist) continue;

    const arcs: FilletArcPreview[] = [];
    let cur = startSeg;
    for (let step = 0; step < groupSegs.size; step++) {
      const a = verts[cur];
      const b = verts[(cur + 1) % n];
      const info = bulgeArcInfo([a.x, a.y], [b.x, b.y], a.bulge!);
      if (info) arcs.push(arcPreview({ x: info.cx, y: info.cy }, info.radius, a, b, info.sweep >= 0));
      cur = (cur + 1) % n;
    }

    const midAngle = baseInfo.startAngle + baseInfo.sweep * 0.5;
    const arcMidpoint = {
      x: baseInfo.cx + Math.cos(midAngle) * baseInfo.radius,
      y: baseInfo.cy + Math.sin(midAngle) * baseInfo.radius,
    };

    spans.push({
      startIdx,
      endIdx,
      corner,
      prevAnchor: { x: prevEdgeA.x, y: prevEdgeA.y },
      nextAnchor: { x: nextEdgeB.x, y: nextEdgeB.y },
      radius: baseInfo.radius,
      arcs,
      arcMidpoint,
    });
  }

  return spans;
}

/** 将单个圆角弧跨度替换为新的顶点组（兼容跨数组末尾回绕） */
function spliceSpanVertices(verts: CadVertex[], startIdx: number, endIdx: number, replacement: CadVertex[]): CadVertex[] {
  if (startIdx <= endIdx) {
    const out = [...verts];
    out.splice(startIdx, endIdx - startIdx + 1, ...replacement);
    return out;
  }
  // 跨越末尾回绕：保留 endIdx+1 .. startIdx-1 的中间部分
  const middle = verts.slice(endIdx + 1, startIdx);
  return [...replacement, ...middle];
}

/** 还原多段线上全部可逆角部圆角为原尖角（纯函数，不改原数组） */
export function restorePolylineSharpCorners(poly: Pick<CadPolylineEntity, 'vertices' | 'closed'>): {
  vertices: CadVertex[];
  restoredCount: number;
} {
  let verts = poly.vertices.map((v) => (v.bulge ? { x: v.x, y: v.y, bulge: v.bulge } : { x: v.x, y: v.y }));
  let restoredCount = 0;
  // 逐个查找并还原，避免索引漂移（每次只减不增，最多循环 spans 次数）
  for (let guard = 0; guard < 256; guard++) {
    const spans = findPolylineFilletSpans({ vertices: verts, closed: poly.closed });
    if (!spans.length) break;
    const sp = spans[0];
    verts = spliceSpanVertices(verts, sp.startIdx, sp.endIdx, [{ x: sp.corner.x, y: sp.corner.y }]);
    restoredCount++;
  }
  return { vertices: verts, restoredCount };
}

/** 收集手动模式下可点击的尖角顶点与可切换/恢复的圆角弧中点 */
export function collectManualCornerHandles(doc: CadDocument, limit = 400): { sharp: Vec2[]; filleted: Vec2[] } {
  const sharp: Vec2[] = [];
  const filleted: Vec2[] = [];
  for (const e of doc.orderedVisibleEntities()) {
    if (e.type !== 'LWPOLYLINE' || !doc.isLayerEditable(e.layer)) continue;
    const n = e.vertices.length;
    if (n < 3) continue;
    const startI = e.closed ? 0 : 1;
    const endI = e.closed ? n : n - 1;
    for (let i = startI; i < endI; i++) {
      if (sharp.length >= limit) break;
      const v = e.vertices[i];
      const prev = e.vertices[(i - 1 + n) % n];
      const next = e.vertices[(i + 1) % n];
      if ((prev.bulge && Math.abs(prev.bulge) > 1e-6) || (v.bulge && Math.abs(v.bulge) > 1e-6)) continue;
      if (analyzeCorner(prev, v, next)) sharp.push({ x: v.x, y: v.y });
    }
    for (const sp of findPolylineFilletSpans(e)) {
      if (filleted.length >= limit) break;
      filleted.push(sp.arcMidpoint);
    }
  }
  return { sharp, filleted };
}

/** 鼠标悬停时寻找最近的尖角顶点、已有圆角弧（支持直接替换或移除）或相邻直线对 */
export function previewCncFillet(
  doc: CadDocument,
  cursor: Vec2,
  type: CncFilletType,
  radius: number,
  clearance: number,
  tol: number,
): FilletTargetPreview | null {
  const entities = doc.orderedVisibleEntities().filter((e) => doc.isLayerEditable(e.layer));

  // 查找鼠标悬停的已有圆角弧段（无论是 remove 模式还是直接切换为其他圆角样式）
  let bestArcHit: { poly: CadPolylineEntity; span: PolylineFilletSpan; d: number } | null = null;
  for (const e of entities) {
    if (e.type !== 'LWPOLYLINE') continue;
    for (const sp of findPolylineFilletSpans(e)) {
      let minD = Infinity;
      for (const a of sp.arcs) {
        const sweep = a.ccw ? ccwSweep(a.startAngle, a.endAngle) : -ccwSweep(a.endAngle, a.startAngle);
        const d = pointToArcDist(cursor, a.center.x, a.center.y, a.radius, a.startAngle, sweep);
        if (d < minD) minD = d;
      }
      if (minD <= tol * 1.4 && (!bestArcHit || minD < bestArcHit.d)) {
        bestArcHit = { poly: e, span: sp, d: minD };
      }
    }
  }

  if (type === 'remove') {
    if (!bestArcHit) return null;
    return {
      valid: true,
      kind: 'remove',
      corner: bestArcHit.span.corner,
      arcs: bestArcHit.span.arcs,
      hit: {
        kind: 'removePolyArc',
        entityId: bestArcHit.poly.id,
        startIdx: bestArcHit.span.startIdx,
        endIdx: bestArcHit.span.endIdx,
      },
    };
  }

  // 先查尖角顶点
  let bestPoly: { poly: CadPolylineEntity; idx: number; dist: number; geom: CornerGeom } | null = null;
  for (const e of entities) {
    if (e.type !== 'LWPOLYLINE') continue;
    const n = e.vertices.length;
    if (n < 3) continue;
    const startI = e.closed ? 0 : 1;
    const endI = e.closed ? n : n - 1;
    for (let i = startI; i < endI; i++) {
      const v = e.vertices[i];
      const prev = e.vertices[(i - 1 + n) % n];
      const next = e.vertices[(i + 1) % n];
      if ((prev.bulge && Math.abs(prev.bulge) > 1e-6) || (v.bulge && Math.abs(v.bulge) > 1e-6)) continue;
      const d = dist(cursor, v);
      if (d <= tol * 2.2 && (!bestPoly || d < bestPoly.dist)) {
        const geom = analyzeCorner(prev, v, next);
        if (geom) bestPoly = { poly: e, idx: i, dist: d, geom };
      }
    }
  }

  if (bestPoly) {
    const res = buildCornerReplacement(bestPoly.geom, type, radius, clearance, cursor);
    return {
      valid: res.valid,
      kind: type,
      corner: bestPoly.geom.v,
      arcs: res.arcs,
      reason: res.reason,
      maxRadius: res.maxRadius,
      hit: { kind: 'polyVertex', entityId: bestPoly.poly.id, vertexIndex: bestPoly.idx, tboneSide: res.chosenSide },
    };
  }

  // 若悬停在已有圆角/狗骨弧上：直接预览替换后的新样式！
  if (bestArcHit) {
    const sp = bestArcHit.span;
    const geom = analyzeCorner(sp.prevAnchor, sp.corner, sp.nextAnchor);
    if (geom) {
      const res = buildCornerReplacement(geom, type, radius, clearance, cursor);
      return {
        valid: res.valid,
        kind: type,
        corner: sp.corner,
        arcs: res.arcs,
        isReplacement: true,
        replacedArcs: sp.arcs,
        reason: res.reason,
        maxRadius: res.maxRadius,
        hit: {
          kind: 'replacePolyArc',
          entityId: bestArcHit.poly.id,
          startIdx: sp.startIdx,
          endIdx: sp.endIdx,
          tboneSide: res.chosenSide,
        },
      };
    }
  }

  // 再查两条独立 LINE 共用端点构成的角点
  const lines = entities.filter((e): e is Extract<CadEntity, { type: 'LINE' }> => e.type === 'LINE');
  let bestPair: {
    a: typeof lines[number];
    b: typeof lines[number];
    endA: 'start' | 'end';
    endB: 'start' | 'end';
    d: number;
    geom: CornerGeom;
  } | null = null;

  for (let i = 0; i < lines.length; i++) {
    const la = lines[i];
    for (const endA of ['start', 'end'] as const) {
      const va = la[endA];
      const d = dist(cursor, va);
      if (d > tol * 2.2) continue;
      for (let j = i + 1; j < lines.length; j++) {
        const lb = lines[j];
        for (const endB of ['start', 'end'] as const) {
          if (dist(va, lb[endB]) > 0.05) continue;
          const pPrev = endA === 'start' ? la.end : la.start;
          const pNext = endB === 'start' ? lb.end : lb.start;
          const geom = analyzeCorner(pPrev, va, pNext);
          if (geom && (!bestPair || d < bestPair.d)) {
            bestPair = { a: la, b: lb, endA, endB, d, geom };
          }
        }
      }
    }
  }

  if (bestPair) {
    const res = buildCornerReplacement(bestPair.geom, type, radius, clearance, cursor);
    return {
      valid: res.valid,
      kind: type,
      corner: bestPair.geom.v,
      arcs: res.arcs,
      reason: res.reason,
      maxRadius: res.maxRadius,
      hit: {
        kind: 'linePair',
        entityAId: bestPair.a.id,
        entityBId: bestPair.b.id,
        sharedEndA: bestPair.endA,
        sharedEndB: bestPair.endB,
        tboneSide: res.chosenSide,
      },
    };
  }

  return null;
}

/** 执行预判结果对应的角部/顶点修改 */
export function applyCncFilletPreview(
  doc: CadDocument,
  preview: FilletTargetPreview,
  radius: number,
  clearance: number,
): boolean {
  if (!preview.valid || !preview.hit) return false;

  if (preview.hit.kind === 'removePolyArc') {
    const poly = doc.getEntity(preview.hit.entityId);
    if (!poly || poly.type !== 'LWPOLYLINE') return false;
    doc.saveUndo();
    poly.vertices = spliceSpanVertices(poly.vertices, preview.hit.startIdx, preview.hit.endIdx, [{ x: preview.corner.x, y: preview.corner.y }]);
    return true;
  }

  if (preview.hit.kind === 'replacePolyArc') {
    const poly = doc.getEntity(preview.hit.entityId);
    if (!poly || poly.type !== 'LWPOLYLINE' || preview.kind === 'remove') return false;
    const n = poly.vertices.length;
    const prevAnchor = poly.vertices[(preview.hit.startIdx - 1 + n) % n];
    const nextAnchor = poly.vertices[(preview.hit.endIdx + 1) % n];
    const geom = analyzeCorner(prevAnchor, preview.corner, nextAnchor);
    if (!geom) return false;
    const res = buildCornerReplacement(geom, preview.kind, radius, clearance, undefined, preview.hit.tboneSide);
    if (!res.valid) return false;
    doc.saveUndo();
    poly.vertices = spliceSpanVertices(poly.vertices, preview.hit.startIdx, preview.hit.endIdx, res.vertices);
    return true;
  }

  if (preview.hit.kind === 'polyVertex') {
    const poly = doc.getEntity(preview.hit.entityId);
    if (!poly || poly.type !== 'LWPOLYLINE') return false;
    const n = poly.vertices.length;
    const idx = preview.hit.vertexIndex;
    const prev = poly.vertices[(idx - 1 + n) % n];
    const v = poly.vertices[idx];
    const next = poly.vertices[(idx + 1) % n];
    const geom = analyzeCorner(prev, v, next);
    if (!geom || preview.kind === 'remove') return false;
    const res = buildCornerReplacement(geom, preview.kind, radius, clearance, undefined, preview.hit.tboneSide);
    if (!res.valid) return false;
    doc.saveUndo();
    poly.vertices.splice(idx, 1, ...res.vertices);
    return true;
  }

  if (preview.hit.kind === 'linePair') {
    const la = doc.getEntity(preview.hit.entityAId);
    const lb = doc.getEntity(preview.hit.entityBId);
    if (!la || !lb || la.type !== 'LINE' || lb.type !== 'LINE' || preview.kind === 'remove') return false;
    const va = la[preview.hit.sharedEndA];
    const pPrev = preview.hit.sharedEndA === 'start' ? la.end : la.start;
    const pNext = preview.hit.sharedEndB === 'start' ? lb.end : lb.start;
    const geom = analyzeCorner(pPrev, va, pNext);
    if (!geom) return false;
    const res = buildCornerReplacement(geom, preview.kind, radius, clearance, undefined, preview.hit.tboneSide);
    if (!res.valid) return false;

    doc.saveUndo();
    const vertices: CadVertex[] = [{ x: pPrev.x, y: pPrev.y }, ...res.vertices, { x: pNext.x, y: pNext.y }];
    doc.removeEntities([la.id, lb.id], false);
    doc.addEntity(
      {
        type: 'LWPOLYLINE',
        layer: la.layer,
        colorNumber: la.colorNumber,
        trueColor: la.trueColor,
        lineTypeName: la.lineTypeName,
        vertices,
        closed: false,
      },
      false,
    );
    return true;
  }

  return false;
}

/** 实时计算批量圆角预览（基于先还原到理论尖角再重构，支持任意样式互切与恢复为常规圆角） */
export function previewBatchFillet(
  doc: CadDocument,
  entityIds: number[],
  type: CncFilletType,
  radius: number,
  clearance: number,
  scope: FilletBatchScope = 'innerRightAngles',
): BatchFilletPreviewItem[] {
  const targets = doc
    .getEntities(entityIds)
    .filter((e): e is CadPolylineEntity => e.type === 'LWPOLYLINE' && e.vertices.length >= 3 && doc.isLayerEditable(e.layer));
  const items: BatchFilletPreviewItem[] = [];

  for (const poly of targets) {
    const base = restorePolylineSharpCorners(poly);
    if (type === 'remove') {
      items.push({
        entityId: poly.id,
        previewVertices: base.vertices,
        newArcs: [],
        invalidCorners: [],
        appliedCount: base.restoredCount,
      });
      continue;
    }

    const baseVerts = base.vertices;
    const n = baseVerts.length;
    if (n < 3) continue;

    const area = polylineSignedArea(baseVerts);
    const isCcw = area >= 0;
    const startI = poly.closed ? 0 : 1;
    const endI = poly.closed ? n : n - 1;
    const allSameSign =
      poly.closed &&
      baseVerts.every((_, k) => {
        const g = analyzeCorner(baseVerts[(k - 1 + n) % n], baseVerts[k], baseVerts[(k + 1) % n]);
        return !g || (g.turn > 0) === isCcw;
      });

    const replacements = new Map<number, CadVertex[]>();
    const newArcs: FilletArcPreview[] = [];
    const invalidCorners: Vec2[] = [];

    for (let i = startI; i < endI; i++) {
      const prev = baseVerts[(i - 1 + n) % n];
      const v = baseVerts[i];
      const next = baseVerts[(i + 1) % n];
      if ((prev.bulge && Math.abs(prev.bulge) > 1e-6) || (v.bulge && Math.abs(v.bulge) > 1e-6)) continue;
      const geom = analyzeCorner(prev, v, next);
      if (!geom) continue;
      if (scope === 'innerRightAngles' && poly.closed) {
        const isRight = Math.abs(geom.theta - Math.PI / 2) < 12 * DEG;
        if (!isRight) continue;
        const turnMatches = (geom.turn > 0) === isCcw;
        if (!allSameSign && turnMatches) continue;
      }
      const res = buildCornerReplacement(geom, type, radius, clearance, undefined, 2);
      if (res.valid) {
        replacements.set(i, res.vertices);
        newArcs.push(...res.arcs);
      } else {
        invalidCorners.push({ x: v.x, y: v.y });
      }
    }

    const previewVertices: CadVertex[] = [];
    for (let i = 0; i < n; i++) {
      const rep = replacements.get(i);
      if (rep) previewVertices.push(...rep);
      else previewVertices.push(baseVerts[i].bulge ? { ...baseVerts[i] } : { x: baseVerts[i].x, y: baseVerts[i].y });
    }

    items.push({
      entityId: poly.id,
      previewVertices,
      newArcs,
      invalidCorners,
      appliedCount: replacements.size,
    });
  }

  return items;
}

/** 批量应用（或切换 / 恢复为常规圆角 / 还原尖角） */
export function batchApplyFilletToPolylines(
  doc: CadDocument,
  entityIds: number[],
  type: CncFilletType,
  radius: number,
  clearance: number,
  scope: FilletBatchScope = 'allCorners',
): number {
  const previews = previewBatchFillet(doc, entityIds, type, radius, clearance, scope);
  const effective = previews.filter((p) => p.appliedCount > 0 || type === 'remove');
  if (!effective.length) return 0;

  let total = 0;
  let undoSaved = false;
  for (const item of effective) {
    const poly = doc.getEntity(item.entityId);
    if (!poly || poly.type !== 'LWPOLYLINE') continue;
    const changed = JSON.stringify(poly.vertices) !== JSON.stringify(item.previewVertices);
    if (!changed) continue;
    if (!undoSaved) {
      doc.saveUndo();
      undoSaved = true;
    }
    poly.vertices = item.previewVertices;
    total += Math.max(item.appliedCount, 1);
  }
  return total;
}

export { ccwSweep, normAngle };
