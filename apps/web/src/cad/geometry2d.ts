import { bulgeArcInfo, tessellateArc2D, tessellateBulge, tessellateEllipse2D, tessellateSpline } from '@shibalens/loaders/dxf';
import type { BBox, CadBezierNode, CadEntity, CadVertex, Vec2 } from './types';

export const EPS = 1e-6;

export function v2(x: number, y: number): Vec2 {
  return { x, y };
}

export function add(a: Vec2, b: Vec2): Vec2 {
  return { x: a.x + b.x, y: a.y + b.y };
}

export function sub(a: Vec2, b: Vec2): Vec2 {
  return { x: a.x - b.x, y: a.y - b.y };
}

export function scaleV(a: Vec2, s: number): Vec2 {
  return { x: a.x * s, y: a.y * s };
}

export function dot(a: Vec2, b: Vec2): number {
  return a.x * b.x + a.y * b.y;
}

export function cross(a: Vec2, b: Vec2): number {
  return a.x * b.y - a.y * b.x;
}

export function len(a: Vec2): number {
  return Math.hypot(a.x, a.y);
}

export function dist(a: Vec2, b: Vec2): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

export function distSq(a: Vec2, b: Vec2): number {
  const dx = a.x - b.x;
  const dy = a.y - b.y;
  return dx * dx + dy * dy;
}

export function norm(a: Vec2): Vec2 {
  const l = Math.hypot(a.x, a.y);
  return l > 1e-12 ? { x: a.x / l, y: a.y / l } : { x: 0, y: 0 };
}

export function perpCCW(a: Vec2): Vec2 {
  return { x: -a.y, y: a.x };
}

export function rotatePt(p: Vec2, center: Vec2, angleRad: number): Vec2 {
  const c = Math.cos(angleRad);
  const s = Math.sin(angleRad);
  const dx = p.x - center.x;
  const dy = p.y - center.y;
  return { x: center.x + dx * c - dy * s, y: center.y + dx * s + dy * c };
}

export function mirrorPt(p: Vec2, a: Vec2, b: Vec2): Vec2 {
  const dir = sub(b, a);
  const l2 = dot(dir, dir);
  if (l2 < 1e-14) return { ...p };
  const t = dot(sub(p, a), dir) / l2;
  const proj = add(a, scaleV(dir, t));
  return { x: 2 * proj.x - p.x, y: 2 * proj.y - p.y };
}

export function normAngle(a: number): number {
  const tau = Math.PI * 2;
  return ((a % tau) + tau) % tau;
}

export function ccwSweep(startAngle: number, endAngle: number): number {
  const s = normAngle(startAngle);
  const e = normAngle(endAngle);
  let d = e - s;
  if (d <= 1e-9) d += Math.PI * 2;
  return d;
}

/** 从圆心与起止点计算严格满足弧度角的 DXF bulge（CCW > 0, CW < 0） */
export function bulgeFromArc(p1: Vec2, p2: Vec2, center: Vec2, ccw: boolean): number {
  const a1 = Math.atan2(p1.y - center.y, p1.x - center.x);
  const a2 = Math.atan2(p2.y - center.y, p2.x - center.x);
  let sweep: number;
  if (ccw) {
    sweep = a2 - a1;
    while (sweep <= 1e-9) sweep += Math.PI * 2;
  } else {
    sweep = a2 - a1;
    while (sweep >= -1e-9) sweep -= Math.PI * 2;
  }
  return Math.tan(sweep / 4);
}

/** 根据两端点与给定点构造三点圆弧（用于 3 点画弧工具） */
export function arcFrom3Points(p1: Vec2, p2: Vec2, p3: Vec2): { center: Vec2; radius: number; startAngle: number; endAngle: number } | null {
  const ax = p1.x, ay = p1.y;
  const bx = p2.x, by = p2.y;
  const cx = p3.x, cy = p3.y;
  const d = 2 * (ax * (by - cy) + bx * (cy - ay) + cx * (ay - by));
  if (Math.abs(d) < 1e-10) return null;
  const a2 = ax * ax + ay * ay;
  const b2 = bx * bx + by * by;
  const c2 = cx * cx + cy * cy;
  const ux = (a2 * (by - cy) + b2 * (cy - ay) + c2 * (ay - by)) / d;
  const uy = (a2 * (cx - bx) + b2 * (ax - cx) + c2 * (bx - ax)) / d;
  const center = { x: ux, y: uy };
  const radius = dist(center, p1);
  const a1 = Math.atan2(ay - uy, ax - ux);
  const am = Math.atan2(by - uy, bx - ux);
  const a3 = Math.atan2(cy - uy, cx - ux);
  // 判断 p1 → p2 → p3 是否为 CCW；若为 CW，则交换 startAngle/endAngle 让 ARC 仍以 CCW 扫掠经过 p2
  const span13 = normAngle(a3 - a1);
  const span12 = normAngle(am - a1);
  if (span12 <= span13) {
    return { center, radius, startAngle: a1, endAngle: a3 };
  }
  return { center, radius, startAngle: a3, endAngle: a1 };
}

export function lineLineIntersection(p1: Vec2, p2: Vec2, p3: Vec2, p4: Vec2): Vec2 | null {
  const d1 = sub(p2, p1);
  const d2 = sub(p4, p3);
  const denom = cross(d1, d2);
  if (Math.abs(denom) < 1e-10 * Math.max(1, len(d1) * len(d2))) return null;
  const t = cross(sub(p3, p1), d2) / denom;
  return { x: p1.x + d1.x * t, y: p1.y + d1.y * t };
}

export function segmentSegmentIntersection(a1: Vec2, a2: Vec2, b1: Vec2, b2: Vec2): Vec2 | null {
  const d1 = sub(a2, a1);
  const d2 = sub(b2, b1);
  const denom = cross(d1, d2);
  if (Math.abs(denom) < 1e-10) return null;
  const diff = sub(b1, a1);
  const t = cross(diff, d2) / denom;
  const u = cross(diff, d1) / denom;
  if (t >= -1e-6 && t <= 1 + 1e-6 && u >= -1e-6 && u <= 1 + 1e-6) {
    return { x: a1.x + d1.x * Math.min(1, Math.max(0, t)), y: a1.y + d1.y * Math.min(1, Math.max(0, t)) };
  }
  return null;
}

export function pointToSegmentDist(p: Vec2, a: Vec2, b: Vec2): { dist: number; t: number; closest: Vec2 } {
  const ab = sub(b, a);
  const l2 = dot(ab, ab);
  if (l2 <= 1e-16) return { dist: dist(p, a), t: 0, closest: { ...a } };
  const t = Math.max(0, Math.min(1, dot(sub(p, a), ab) / l2));
  const closest = { x: a.x + ab.x * t, y: a.y + ab.y * t };
  return { dist: dist(p, closest), t, closest };
}

export function pointToArcDist(p: Vec2, cx: number, cy: number, r: number, startAngle: number, sweepRad: number): number {
  if (r <= 1e-9) return dist(p, { x: cx, y: cy });
  const a = Math.atan2(p.y - cy, p.x - cx);
  const absSweep = Math.abs(sweepRad);
  if (absSweep >= Math.PI * 2 - 1e-5) {
    return Math.abs(Math.hypot(p.x - cx, p.y - cy) - r);
  }
  let rel: number;
  if (sweepRad >= 0) {
    rel = normAngle(a - startAngle);
  } else {
    rel = normAngle(startAngle - a);
  }
  if (rel <= absSweep + 1e-6) {
    return Math.abs(Math.hypot(p.x - cx, p.y - cy) - r);
  }
  const pS = { x: cx + Math.cos(startAngle) * r, y: cy + Math.sin(startAngle) * r };
  const pE = { x: cx + Math.cos(startAngle + sweepRad) * r, y: cy + Math.sin(startAngle + sweepRad) * r };
  return Math.min(dist(p, pS), dist(p, pE));
}

/**
 * 反转多段线顶点顺序并精确移位+取反 bulge，保证圆弧形状完全不变。
 */
export function reversePolylineVertices(vertices: CadVertex[], closed: boolean): CadVertex[] {
  const n = vertices.length;
  if (n === 0) return [];
  if (n === 1) return [{ x: vertices[0].x, y: vertices[0].y }];
  const out: CadVertex[] = [];
  for (let i = 0; i < n; i++) {
    const srcIdx = n - 1 - i;
    const v = vertices[srcIdx];
    let b = 0;
    if (closed) {
      const segOwner = (srcIdx - 1 + n) % n;
      b = -(vertices[segOwner].bulge ?? 0);
    } else if (i < n - 1) {
      b = -(vertices[srcIdx - 1].bulge ?? 0);
    }
    out.push(Math.abs(b) > 1e-9 ? { x: v.x, y: v.y, bulge: b } : { x: v.x, y: v.y });
  }
  return out;
}

/** 离散化多段线有向面积（>0 为 CCW，<0 为 CW） */
export function polylineSignedArea(vertices: CadVertex[]): number {
  const n = vertices.length;
  if (n < 3) return 0;
  const pts: [number, number][] = [];
  for (let i = 0; i < n; i++) {
    const a = vertices[i];
    const b = vertices[(i + 1) % n];
    pts.push([a.x, a.y]);
    if (a.bulge && Math.abs(a.bulge) > 1e-7) {
      pts.push(...tessellateBulge([a.x, a.y], [b.x, b.y], a.bulge));
    }
  }
  let area = 0;
  for (let i = 0; i < pts.length; i++) {
    const p1 = pts[i];
    const p2 = pts[(i + 1) % pts.length];
    area += p1[0] * p2[1] - p2[0] * p1[1];
  }
  return area * 0.5;
}

export function makeRectVertices(p1: Vec2, p2: Vec2): CadVertex[] {
  const minX = Math.min(p1.x, p2.x);
  const maxX = Math.max(p1.x, p2.x);
  const minY = Math.min(p1.y, p2.y);
  const maxY = Math.max(p1.y, p2.y);
  return [
    { x: minX, y: minY },
    { x: maxX, y: minY },
    { x: maxX, y: maxY },
    { x: minX, y: maxY },
  ];
}

/** 生成精确闭合腰型槽（两条直边 + 两端 bulge=1 半圆） */
export function makeSlotVertices(c1: Vec2, c2: Vec2, width: number): CadVertex[] {
  const r = Math.max(1e-4, Math.abs(width) * 0.5);
  const d = sub(c2, c1);
  const l = len(d);
  if (l < 1e-6) {
    // 退化为近似圆的 2 顶点闭合半圆
    return [
      { x: c1.x - r, y: c1.y, bulge: 1 },
      { x: c1.x + r, y: c1.y, bulge: 1 },
    ];
  }
  const u = scaleV(d, 1 / l);
  const n = perpCCW(u);
  const p1 = sub(c1, scaleV(n, r));
  const p2 = sub(c2, scaleV(n, r));
  const p3 = add(c2, scaleV(n, r));
  const p4 = add(c1, scaleV(n, r));
  return [
    { x: p1.x, y: p1.y },
    { x: p2.x, y: p2.y, bulge: 1 },
    { x: p3.x, y: p3.y },
    { x: p4.x, y: p4.y, bulge: 1 },
  ];
}

export function makePolygonVertices(center: Vec2, radiusPt: Vec2, sides: number): CadVertex[] {
  const n = Math.max(3, Math.min(64, Math.round(sides)));
  const r = Math.max(1e-4, dist(center, radiusPt));
  const baseAngle = Math.atan2(radiusPt.y - center.y, radiusPt.x - center.x);
  const verts: CadVertex[] = [];
  for (let i = 0; i < n; i++) {
    const a = baseAngle + (i * Math.PI * 2) / n;
    verts.push({ x: center.x + Math.cos(a) * r, y: center.y + Math.sin(a) * r });
  }
  return verts;
}

export function makeRoundedRectVertices(p1: Vec2, p2: Vec2, radius: number): CadVertex[] {
  const minX = Math.min(p1.x, p2.x);
  const maxX = Math.max(p1.x, p2.x);
  const minY = Math.min(p1.y, p2.y);
  const maxY = Math.max(p1.y, p2.y);
  const w = maxX - minX;
  const h = maxY - minY;
  const r = Math.min(Math.max(0, radius), w * 0.49, h * 0.49);
  if (r < 1e-4) return makeRectVertices(p1, p2);
  const b = Math.tan(Math.PI / 8); // 90° CCW 圆弧 bulge
  return [
    { x: minX + r, y: minY },
    { x: maxX - r, y: minY, bulge: b },
    { x: maxX, y: minY + r },
    { x: maxX, y: maxY - r, bulge: b },
    { x: maxX - r, y: maxY },
    { x: minX + r, y: maxY, bulge: b },
    { x: minX, y: maxY - r },
    { x: minX, y: minY + r, bulge: b },
  ];
}

export function evalCubic(p0: Vec2, p1: Vec2, p2: Vec2, p3: Vec2, t: number): Vec2 {
  const mt = 1 - t;
  const mt2 = mt * mt;
  const t2 = t * t;
  return {
    x: mt2 * mt * p0.x + 3 * mt2 * t * p1.x + 3 * mt * t2 * p2.x + t2 * t * p3.x,
    y: mt2 * mt * p0.y + 3 * mt2 * t * p1.y + 3 * mt * t2 * p2.y + t2 * t * p3.y,
  };
}

export function subdivideCubic(p0: Vec2, p1: Vec2, p2: Vec2, p3: Vec2, t = 0.5): [Vec2, Vec2, Vec2, Vec2, Vec2, Vec2, Vec2] {
  const lerp = (a: Vec2, b: Vec2) => ({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });
  const p01 = lerp(p0, p1);
  const p12 = lerp(p1, p2);
  const p23 = lerp(p2, p3);
  const p012 = lerp(p01, p12);
  const p123 = lerp(p12, p23);
  const p0123 = lerp(p012, p123);
  return [p0, p01, p012, p0123, p123, p23, p3];
}

export function flattenCubicSegment(p0: Vec2, p1: Vec2, p2: Vec2, p3: Vec2, tol = 0.1, depth = 0): Vec2[] {
  const d = sub(p3, p0);
  const l = len(d);
  let err = 0;
  if (l < 1e-8) err = Math.max(dist(p0, p1), dist(p0, p2));
  else {
    const ux = d.x / l;
    const uy = d.y / l;
    err = Math.max(Math.abs((p1.x - p0.x) * uy - (p1.y - p0.y) * ux), Math.abs((p2.x - p0.x) * uy - (p2.y - p0.y) * ux));
  }
  if (err <= tol || depth >= 8) return [p3];
  const [a0, a1, a2, mid, b1, b2, b3] = subdivideCubic(p0, p1, p2, p3, 0.5);
  return [...flattenCubicSegment(a0, a1, a2, mid, tol, depth + 1), ...flattenCubicSegment(mid, b1, b2, b3, tol, depth + 1)];
}

export function flattenPathNodes(nodes: CadBezierNode[], closed: boolean, tol = 0.1): Vec2[] {
  const n = nodes.length;
  if (n === 0) return [];
  if (n === 1) return [{ x: nodes[0].x, y: nodes[0].y }];
  const pts: Vec2[] = [{ x: nodes[0].x, y: nodes[0].y }];
  const segCount = closed ? n : n - 1;
  for (let i = 0; i < segCount; i++) {
    const a = nodes[i];
    const b = nodes[(i + 1) % n];
    const p0 = { x: a.x, y: a.y };
    const p3 = { x: b.x, y: b.y };
    if (!a.outHandle && !b.inHandle) pts.push(p3);
    else pts.push(...flattenCubicSegment(p0, a.outHandle ?? p0, b.inHandle ?? p3, p3, tol, 0));
  }
  return pts;
}

export function entityToSegments(e: CadEntity): [Vec2, Vec2][] {
  const segs: [Vec2, Vec2][] = [];
  switch (e.type) {
    case 'LINE':
      segs.push([e.start, e.end]);
      break;
    case 'LWPOLYLINE': {
      const n = e.vertices.length;
      if (n < 2) break;
      const count = e.closed ? n : n - 1;
      for (let i = 0; i < count; i++) {
        const a = e.vertices[i];
        const b = e.vertices[(i + 1) % n];
        if (a.bulge && Math.abs(a.bulge) > 1e-7) {
          const arcPts = tessellateBulge([a.x, a.y], [b.x, b.y], a.bulge);
          let prev: Vec2 = { x: a.x, y: a.y };
          for (const ap of arcPts) {
            const cur = { x: ap[0], y: ap[1] };
            segs.push([prev, cur]);
            prev = cur;
          }
          segs.push([prev, { x: b.x, y: b.y }]);
        } else {
          segs.push([{ x: a.x, y: a.y }, { x: b.x, y: b.y }]);
        }
      }
      break;
    }
    case 'PATH': {
      const pts = flattenPathNodes(e.nodes, e.closed, 0.1);
      for (let i = 0; i + 1 < pts.length; i++) segs.push([pts[i], pts[i + 1]]);
      break;
    }
    case 'CIRCLE': {
      const pts = tessellateArc2D(e.center.x, e.center.y, e.radius, 0, Math.PI * 2, true);
      for (let i = 0; i + 1 < pts.length; i++) {
        segs.push([{ x: pts[i][0], y: pts[i][1] }, { x: pts[i + 1][0], y: pts[i + 1][1] }]);
      }
      break;
    }
    case 'ARC': {
      const pts = tessellateArc2D(e.center.x, e.center.y, e.radius, e.startAngle, e.endAngle, true);
      for (let i = 0; i + 1 < pts.length; i++) {
        segs.push([{ x: pts[i][0], y: pts[i][1] }, { x: pts[i + 1][0], y: pts[i + 1][1] }]);
      }
      break;
    }
    case 'ELLIPSE': {
      const pts = tessellateEllipse2D(e.center.x, e.center.y, e.major.x, e.major.y, e.axisRatio, e.startAngle, e.endAngle, true);
      for (let i = 0; i + 1 < pts.length; i++) {
        segs.push([{ x: pts[i][0], y: pts[i][1] }, { x: pts[i + 1][0], y: pts[i + 1][1] }]);
      }
      break;
    }
    case 'SPLINE': {
      const pts = tessellateSpline(
        e.controlPoints.map((p) => ({ x: p.x, y: p.y, z: 0 })),
        e.degree,
        e.knots,
        e.weights,
        e.fitPoints.map((p) => ({ x: p.x, y: p.y, z: 0 })),
      );
      for (let i = 0; i + 1 < pts.length; i++) {
        segs.push([{ x: pts[i][0], y: pts[i][1] }, { x: pts[i + 1][0], y: pts[i + 1][1] }]);
      }
      break;
    }
    case 'TEXT': {
      const w = Math.max(e.text.length, 1) * e.height * 0.65;
      const h = e.height;
      const rad = (e.rotationDeg * Math.PI) / 180;
      const p0 = e.position;
      const p1 = rotatePt({ x: p0.x + w, y: p0.y }, p0, rad);
      const p2 = rotatePt({ x: p0.x + w, y: p0.y + h }, p0, rad);
      const p3 = rotatePt({ x: p0.x, y: p0.y + h }, p0, rad);
      segs.push([p0, p1], [p1, p2], [p2, p3], [p3, p0]);
      break;
    }
    case 'RAW': {
      const arr = e.previewSegments;
      for (let i = 0; i + 3 < arr.length; i += 4) {
        segs.push([{ x: arr[i], y: arr[i + 1] }, { x: arr[i + 2], y: arr[i + 3] }]);
      }
      break;
    }
  }
  return segs;
}

export function entityBBox(e: CadEntity): BBox {
  if (e.type === 'CIRCLE') {
    return {
      minX: e.center.x - e.radius,
      minY: e.center.y - e.radius,
      maxX: e.center.x + e.radius,
      maxY: e.center.y + e.radius,
    };
  }
  if (e.type === 'RAW') return { ...e.bbox };
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  const bump = (p: Vec2) => {
    if (p.x < minX) minX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.x > maxX) maxX = p.x;
    if (p.y > maxY) maxY = p.y;
  };
  if (e.type === 'LINE') {
    bump(e.start);
    bump(e.end);
  } else {
    for (const [a, b] of entityToSegments(e)) {
      bump(a);
      bump(b);
    }
    if (e.type === 'LWPOLYLINE' && e.vertices.length === 1) bump(e.vertices[0]);
  }
  if (!Number.isFinite(minX)) return { minX: 0, minY: 0, maxX: 0, maxY: 0 };
  return { minX, minY, maxX, maxY };
}

export function entitiesBBox(list: CadEntity[]): BBox | null {
  if (!list.length) return null;
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const e of list) {
    const b = entityBBox(e);
    if (b.minX < minX) minX = b.minX;
    if (b.minY < minY) minY = b.minY;
    if (b.maxX > maxX) maxX = b.maxX;
    if (b.maxY > maxY) maxY = b.maxY;
  }
  return Number.isFinite(minX) ? { minX, minY, maxX, maxY } : null;
}

export function boxesOverlap(a: BBox, b: BBox): boolean {
  return a.minX <= b.maxX && a.maxX >= b.minX && a.minY <= b.maxY && a.maxY >= b.minY;
}

export function boxContainsBox(outer: BBox, inner: BBox): boolean {
  return inner.minX >= outer.minX && inner.maxX <= outer.maxX && inner.minY >= outer.minY && inner.maxY <= outer.maxY;
}

export function hitTestEntity(e: CadEntity, pt: Vec2, tol: number): boolean {
  const b = entityBBox(e);
  if (pt.x < b.minX - tol || pt.x > b.maxX + tol || pt.y < b.minY - tol || pt.y > b.maxY + tol) return false;
  switch (e.type) {
    case 'LINE':
      return pointToSegmentDist(pt, e.start, e.end).dist <= tol;
    case 'CIRCLE':
      return Math.abs(dist(pt, e.center) - e.radius) <= tol;
    case 'ARC': {
      const sweep = ccwSweep(e.startAngle, e.endAngle);
      return pointToArcDist(pt, e.center.x, e.center.y, e.radius, e.startAngle, sweep) <= tol;
    }
    case 'LWPOLYLINE': {
      const n = e.vertices.length;
      if (n === 0) return false;
      if (n === 1) return dist(pt, e.vertices[0]) <= tol;
      const count = e.closed ? n : n - 1;
      for (let i = 0; i < count; i++) {
        const va = e.vertices[i];
        const vb = e.vertices[(i + 1) % n];
        if (va.bulge && Math.abs(va.bulge) > 1e-7) {
          const info = bulgeArcInfo([va.x, va.y], [vb.x, vb.y], va.bulge);
          if (info) {
            if (pointToArcDist(pt, info.cx, info.cy, info.radius, info.startAngle, info.sweep) <= tol) return true;
            continue;
          }
        }
        if (pointToSegmentDist(pt, va, vb).dist <= tol) return true;
      }
      return false;
    }
    case 'TEXT': {
      const tb = entityBBox(e);
      return pt.x >= tb.minX - tol && pt.x <= tb.maxX + tol && pt.y >= tb.minY - tol && pt.y <= tb.maxY + tol;
    }
    default: {
      for (const [a, segB] of entityToSegments(e)) {
        if (pointToSegmentDist(pt, a, segB).dist <= tol) return true;
      }
      return false;
    }
  }
}

function segmentIntersectsBox(a: Vec2, b: Vec2, box: BBox): boolean {
  if (
    (a.x >= box.minX && a.x <= box.maxX && a.y >= box.minY && a.y <= box.maxY) ||
    (b.x >= box.minX && b.x <= box.maxX && b.y >= box.minY && b.y <= box.maxY)
  ) {
    return true;
  }
  const c00 = { x: box.minX, y: box.minY };
  const c10 = { x: box.maxX, y: box.minY };
  const c11 = { x: box.maxX, y: box.maxY };
  const c01 = { x: box.minX, y: box.maxY };
  return (
    !!segmentSegmentIntersection(a, b, c00, c10) ||
    !!segmentSegmentIntersection(a, b, c10, c11) ||
    !!segmentSegmentIntersection(a, b, c11, c01) ||
    !!segmentSegmentIntersection(a, b, c01, c00)
  );
}

/** Window（蓝框全包含）与 Crossing（绿框碰触即选） */
export function entityInBox(e: CadEntity, box: BBox, crossing: boolean): boolean {
  const eb = entityBBox(e);
  if (!boxesOverlap(eb, box)) return false;
  if (!crossing) return boxContainsBox(box, eb);
  if (boxContainsBox(box, eb)) return true;
  for (const [a, b] of entityToSegments(e)) {
    if (segmentIntersectsBox(a, b, box)) return true;
  }
  return false;
}
