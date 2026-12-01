import { bulgeArcInfo, type DrawingEntity } from '@shibalens/loaders/dxf';
import {
  add,
  arcFrom3Points,
  bulgeFromArc,
  cross,
  dist,
  dot,
  evalCubic,
  flattenCubicSegment,
  flattenPathNodes,
  len,
  lineLineIntersection,
  norm,
  scaleV,
  sub,
  subdivideCubic,
} from './geometry2d';
import type { CadBezierNode, CadEntityInput, CadPathEntity, CadPolylineEntity, CadVertex, Vec2 } from './types';

export { evalCubic, flattenCadPath, flattenCubicSegment, subdivideCubic };

export function evalCubicTangent(p0: Vec2, p1: Vec2, p2: Vec2, p3: Vec2, t: number): Vec2 {
  const mt = 1 - t;
  return {
    x: 3 * mt * mt * (p1.x - p0.x) + 6 * mt * t * (p2.x - p1.x) + 3 * t * t * (p3.x - p2.x),
    y: 3 * mt * mt * (p1.y - p0.y) + 6 * mt * t * (p2.y - p1.y) + 3 * t * t * (p3.y - p2.y),
  };
}

export function segmentControlPoints(a: CadBezierNode, b: CadBezierNode): { p0: Vec2; p1: Vec2; p2: Vec2; p3: Vec2; isStraight: boolean } {
  const p0 = { x: a.x, y: a.y };
  const p3 = { x: b.x, y: b.y };
  const p1 = a.outHandle ? { ...a.outHandle } : p0;
  const p2 = b.inHandle ? { ...b.inHandle } : p3;
  const isStraight = !a.outHandle && !b.inHandle;
  return { p0, p1, p2, p3, isStraight };
}

function flattenCadPath(path: Pick<CadPathEntity, 'nodes' | 'closed'>, tol = 0.1): Vec2[] {
  return flattenPathNodes(path.nodes, path.closed, tol);
}

export function pathToSegments(path: Pick<CadPathEntity, 'nodes' | 'closed'>, tol = 0.1): [Vec2, Vec2][] {
  const pts = flattenCadPath(path, tol);
  const segs: [Vec2, Vec2][] = [];
  for (let i = 0; i + 1 < pts.length; i++) {
    segs.push([pts[i], pts[i + 1]]);
  }
  return segs;
}

// ───────────────────────── Bi-Arc 拟合（贝塞尔曲线 → CNC G02/G03 真圆弧多段线） ─────────────────────────

function singleBiArc(
  p0: Vec2,
  t0: Vec2,
  p1: Vec2,
  t1: Vec2,
): { mid: Vec2; b1: number; b2: number; c1: Vec2; r1: number; c2: Vec2; r2: number } | null {
  const v = sub(p1, p0);
  const vLenSq = dot(v, v);
  if (vLenSq < 1e-10) return null;

  // 若起止切线几乎与弦平行，退化为直线
  if (Math.abs(cross(t0, v)) < 1e-5 * Math.sqrt(vLenSq) && Math.abs(cross(t1, v)) < 1e-5 * Math.sqrt(vLenSq)) {
    return null;
  }

  const tSum = add(t0, t1);
  const denom = 2 * (1 - dot(t0, t1));
  let d: number;
  if (Math.abs(denom) > 1e-6) {
    const b = dot(v, tSum);
    const disc = b * b + denom * vLenSq;
    if (disc < 0) return null;
    d = (-b + Math.sqrt(disc)) / denom;
    if (d <= 1e-6) return null;
  } else {
    const tv = dot(v, tSum);
    if (Math.abs(tv) < 1e-6) return null;
    d = vLenSq / (2 * tv);
    if (d <= 1e-6) return null;
  }

  const q0 = add(p0, scaleV(t0, d));
  const q1 = sub(p1, scaleV(t1, d));
  const mid = scaleV(add(q0, q1), 0.5);

  const buildHalf = (a: Vec2, ta: Vec2, bPt: Vec2) => {
    const ab = sub(bPt, a);
    const chord = len(ab);
    if (chord < 1e-7) return null;
    const nA = { x: -ta.y, y: ta.x };
    const midAb = scaleV(add(a, bPt), 0.5);
    const perpAb = { x: -ab.y, y: ab.x };
    const center = lineLineIntersection(a, add(a, nA), midAb, add(midAb, perpAb));
    if (!center) return { center: midAb, radius: 1e9, bulge: 0 };
    const radius = dist(center, a);
    if (radius > 1e5 * chord) return { center, radius, bulge: 0 };
    const ccw = cross(ta, sub(bPt, a)) >= 0;
    const bulge = bulgeFromArc(a, bPt, center, ccw);
    return { center, radius, bulge };
  };

  const h1 = buildHalf(p0, t0, mid);
  const h2 = buildHalf(mid, norm(sub(q1, q0)), p1);
  if (!h1 || !h2) return null;
  return { mid, b1: h1.bulge, b2: h2.bulge, c1: h1.center, r1: h1.radius, c2: h2.center, r2: h2.radius };
}

function fitCubicToBiArcs(p0: Vec2, p1: Vec2, p2: Vec2, p3: Vec2, maxError: number, depth = 0): CadVertex[] {
  const t0Raw = len(sub(p1, p0)) > 1e-6 ? sub(p1, p0) : evalCubicTangent(p0, p1, p2, p3, 0.02);
  const t1Raw = len(sub(p3, p2)) > 1e-6 ? sub(p3, p2) : evalCubicTangent(p0, p1, p2, p3, 0.98);
  const t0 = norm(t0Raw);
  const t1 = norm(t1Raw);

  if (depth < 5 && len(t0) > 0.5 && len(t1) > 0.5) {
    const bi = singleBiArc(p0, t0, p3, t1);
    if (bi) {
      // 在 t=0.25, 0.5, 0.75 检查最大几何误差
      let err = 0;
      for (const sampleT of [0.25, 0.5, 0.75]) {
        const sp = evalCubic(p0, p1, p2, p3, sampleT);
        const d1 = bi.b1 === 0 ? dist(sp, p0) : Math.abs(dist(sp, bi.c1) - bi.r1);
        const d2 = bi.b2 === 0 ? dist(sp, p3) : Math.abs(dist(sp, bi.c2) - bi.r2);
        err = Math.max(err, Math.min(d1, d2));
      }
      if (err <= maxError) {
        return [
          Math.abs(bi.b1) > 1e-6 ? { x: p0.x, y: p0.y, bulge: bi.b1 } : { x: p0.x, y: p0.y },
          Math.abs(bi.b2) > 1e-6 ? { x: bi.mid.x, y: bi.mid.y, bulge: bi.b2 } : { x: bi.mid.x, y: bi.mid.y },
        ];
      }
    }
  }

  // 检查是否已接近直线段
  const chord = dist(p0, p3);
  if (chord < 1e-6 || depth >= 5) {
    const pts = flattenCubicSegment(p0, p1, p2, p3, maxError, depth);
    const out: CadVertex[] = [{ x: p0.x, y: p0.y }];
    for (let i = 0; i < pts.length - 1; i++) out.push({ x: pts[i].x, y: pts[i].y });
    return out;
  }

  const [a0, a1, a2, mid, b1, b2, b3] = subdivideCubic(p0, p1, p2, p3, 0.5);
  return [...fitCubicToBiArcs(a0, a1, a2, mid, maxError, depth + 1), ...fitCubicToBiArcs(mid, b1, b2, b3, maxError, depth + 1)];
}

/** 将钢笔贝塞尔路径转化为高精度 CNC 圆弧多段线（LWPOLYLINE with bulge） */
export function convertPathToBiArcPolyline(path: CadPathEntity, maxError = 0.05): CadEntityInput {
  const n = path.nodes.length;
  const vertices: CadVertex[] = [];
  if (n >= 2) {
    const segCount = path.closed ? n : n - 1;
    for (let i = 0; i < segCount; i++) {
      const a = path.nodes[i];
      const b = path.nodes[(i + 1) % n];
      const { p0, p1, p2, p3, isStraight } = segmentControlPoints(a, b);
      if (isStraight) {
        vertices.push({ x: p0.x, y: p0.y });
      } else {
        vertices.push(...fitCubicToBiArcs(p0, p1, p2, p3, Math.max(0.005, maxError), 0));
      }
    }
    if (!path.closed) {
      const last = path.nodes[n - 1];
      vertices.push({ x: last.x, y: last.y });
    }
  } else if (n === 1) {
    vertices.push({ x: path.nodes[0].x, y: path.nodes[0].y });
  }

  return {
    type: 'LWPOLYLINE',
    layer: path.layer,
    groupId: path.groupId,
    colorNumber: path.colorNumber,
    trueColor: path.trueColor,
    lineTypeName: path.lineTypeName,
    vertices,
    closed: path.closed,
  };
}

/** 将 PATH 导出为 DXF SPLINE（分段 3 次样条控制点，保真无损） */
export function pathToDxfSpline(path: CadPathEntity): DrawingEntity {
  const n = path.nodes.length;
  const ctrl: { x: number; y: number; z: number }[] = [];
  if (n >= 2) {
    const segCount = path.closed ? n : n - 1;
    ctrl.push({ x: path.nodes[0].x, y: path.nodes[0].y, z: 0 });
    for (let i = 0; i < segCount; i++) {
      const a = path.nodes[i];
      const b = path.nodes[(i + 1) % n];
      const { p0, p1, p2, p3, isStraight } = segmentControlPoints(a, b);
      if (isStraight) {
        const c1 = { x: p0.x + (p3.x - p0.x) / 3, y: p0.y + (p3.y - p0.y) / 3, z: 0 };
        const c2 = { x: p0.x + ((p3.x - p0.x) * 2) / 3, y: p0.y + ((p3.y - p0.y) * 2) / 3, z: 0 };
        ctrl.push(c1, c2, { x: p3.x, y: p3.y, z: 0 });
      } else {
        ctrl.push({ x: p1.x, y: p1.y, z: 0 }, { x: p2.x, y: p2.y, z: 0 }, { x: p3.x, y: p3.y, z: 0 });
      }
    }
  } else if (n === 1) {
    ctrl.push({ x: path.nodes[0].x, y: path.nodes[0].y, z: 0 });
  }

  // 分段 3 次 Bezier 在 B-spline 中每个接点重复度为 3
  const segs = Math.max(0, Math.floor((ctrl.length - 1) / 3));
  const knots: number[] = [0, 0, 0, 0];
  for (let i = 1; i < segs; i++) knots.push(i, i, i);
  if (segs > 0) knots.push(segs, segs, segs, segs);

  return {
    type: 'SPLINE',
    layer: path.layer,
    colorNumber: path.colorNumber,
    trueColor: path.trueColor,
    lineTypeName: path.lineTypeName,
    degree: 3,
    closed: path.closed,
    knots,
    controlPoints: ctrl,
    weights: ctrl.map(() => 1),
    fitPoints: [],
  };
}

// ───────────────────────── 顶点 / 节点编辑操作 ─────────────────────────

/** 在多段线第 segIndex 段上插入顶点（直边直接插入；圆弧段精确拆分 bulge） */
export function insertVertexOnPolyline(poly: CadPolylineEntity, segIndex: number, pt: Vec2): number {
  const n = poly.vertices.length;
  if (n < 2) return -1;
  const a = poly.vertices[segIndex];
  const b = poly.vertices[(segIndex + 1) % n];
  if (a.bulge && Math.abs(a.bulge) > 1e-7) {
    const info = bulgeArcInfo([a.x, a.y], [b.x, b.y], a.bulge);
    if (info) {
      const ccw = info.sweep >= 0;
      const center = { x: info.cx, y: info.cy };
      const ang = Math.atan2(pt.y - center.y, pt.x - center.x);
      const onArc = { x: center.x + Math.cos(ang) * info.radius, y: center.y + Math.sin(ang) * info.radius };
      const b1 = bulgeFromArc(a, onArc, center, ccw);
      const b2 = bulgeFromArc(onArc, b, center, ccw);
      a.bulge = b1;
      poly.vertices.splice(segIndex + 1, 0, { x: onArc.x, y: onArc.y, bulge: b2 });
      return segIndex + 1;
    }
  }
  poly.vertices.splice(segIndex + 1, 0, { x: pt.x, y: pt.y });
  return segIndex + 1;
}

/** 删除多段线指定顶点 */
export function deleteVertexFromPolyline(poly: CadPolylineEntity, vertexIndex: number): boolean {
  const minCount = poly.closed ? 3 : 2;
  if (poly.vertices.length <= minCount || vertexIndex < 0 || vertexIndex >= poly.vertices.length) return false;
  poly.vertices.splice(vertexIndex, 1);
  if (!poly.closed && poly.vertices.length >= 1) {
    delete poly.vertices[poly.vertices.length - 1].bulge;
  }
  return true;
}

/** 拖动多段线边中点，将直边/弧段弯曲为经过 midPt 的精确圆弧（几乎共线时拉直） */
export function bendPolylineSegmentToPoint(poly: CadPolylineEntity, segIndex: number, midPt: Vec2): boolean {
  const n = poly.vertices.length;
  if (segIndex < 0 || segIndex >= n) return false;
  const a = poly.vertices[segIndex];
  const b = poly.vertices[(segIndex + 1) % n];
  const ab = sub(b, a);
  const chord = len(ab);
  if (chord < 1e-6) return false;
  const perpDist = Math.abs(cross(ab, sub(midPt, a))) / chord;
  if (perpDist < chord * 0.008) {
    delete a.bulge;
    return true;
  }
  const arc = arcFrom3Points(a, midPt, b);
  if (!arc) {
    delete a.bulge;
    return true;
  }
  // 判断 a -> midPt -> b 是 CCW 还是 CW
  const ccw = cross(sub(midPt, a), sub(b, midPt)) > 0;
  a.bulge = bulgeFromArc(a, b, arc.center, ccw);
  return true;
}

/** 在指定顶点处断开多段线（闭合变开放，或开放拆成两段） */
export function splitPolylineAtVertex(poly: CadPolylineEntity, vertexIndex: number): CadVertex[][] | null {
  const n = poly.vertices.length;
  if (n < 2 || vertexIndex < 0 || vertexIndex >= n) return null;
  if (poly.closed) {
    const out: CadVertex[] = [];
    for (let i = 0; i <= n; i++) {
      const v = poly.vertices[(vertexIndex + i) % n];
      out.push(i < n && v.bulge ? { x: v.x, y: v.y, bulge: v.bulge } : { x: v.x, y: v.y });
    }
    return [out];
  }
  if (vertexIndex === 0 || vertexIndex === n - 1) return null;
  const part1 = poly.vertices.slice(0, vertexIndex + 1).map((v, idx, arr) => (idx < arr.length - 1 && v.bulge ? { ...v } : { x: v.x, y: v.y }));
  const part2 = poly.vertices.slice(vertexIndex).map((v, idx, arr) => (idx < arr.length - 1 && v.bulge ? { ...v } : { x: v.x, y: v.y }));
  return [part1, part2];
}

export function insertNodeOnPath(path: CadPathEntity, segIndex: number, t = 0.5): number {
  const n = path.nodes.length;
  if (segIndex < 0 || segIndex >= n) return -1;
  const a = path.nodes[segIndex];
  const b = path.nodes[(segIndex + 1) % n];
  const { p0, p1, p2, p3, isStraight } = segmentControlPoints(a, b);
  if (isStraight) {
    const mid = { x: p0.x + (p3.x - p0.x) * t, y: p0.y + (p3.y - p0.y) * t };
    path.nodes.splice(segIndex + 1, 0, mid);
    return segIndex + 1;
  }
  const [, a1, a2, mid, b1, b2] = subdivideCubic(p0, p1, p2, p3, t);
  a.outHandle = a1;
  b.inHandle = b2;
  path.nodes.splice(segIndex + 1, 0, { x: mid.x, y: mid.y, inHandle: a2, outHandle: b1, smooth: true });
  return segIndex + 1;
}

export function deleteNodeFromPath(path: CadPathEntity, nodeIndex: number): boolean {
  const minCount = path.closed ? 3 : 2;
  if (path.nodes.length <= minCount || nodeIndex < 0 || nodeIndex >= path.nodes.length) return false;
  path.nodes.splice(nodeIndex, 1);
  return true;
}

export function togglePathNodeSmooth(path: CadPathEntity, nodeIndex: number): void {
  const n = path.nodes.length;
  const node = path.nodes[nodeIndex];
  if (!node) return;
  if (node.smooth || node.inHandle || node.outHandle) {
    delete node.inHandle;
    delete node.outHandle;
    node.smooth = false;
  } else {
    const prev = path.nodes[(nodeIndex - 1 + n) % n];
    const next = path.nodes[(nodeIndex + 1) % n];
    const dir = norm(sub(next, prev));
    const dPrev = dist(node, prev) * 0.28;
    const dNext = dist(node, next) * 0.28;
    node.inHandle = sub(node, scaleV(dir, dPrev));
    node.outHandle = add(node, scaleV(dir, dNext));
    node.smooth = true;
  }
}
