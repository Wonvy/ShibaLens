/**
 * CAD 曲线离散、OCS→WCS 任意轴变换与 HATCH 填充几何计算。
 */
import * as THREE from 'three';
import type { HatchBoundary, Vec2, Vec3 } from './ir';

export type Pt3 = [number, number, number];

/**
 * AutoCAD Arbitrary Axis Algorithm: 将 OCS（法向 extrusion）局部坐标变换到父空间矩阵。
 */
export function ocsMatrix(extrusion?: Vec3): THREE.Matrix4 {
  const m = new THREE.Matrix4();
  if (!extrusion) return m;
  const nx = extrusion.x;
  const ny = extrusion.y;
  const nz = extrusion.z;
  const len = Math.hypot(nx, ny, nz);
  if (len < 1e-9) return m;
  const az = new THREE.Vector3(nx / len, ny / len, nz / len);
  if (Math.abs(az.x) < 1e-9 && Math.abs(az.y) < 1e-9 && Math.abs(az.z - 1) < 1e-9) return m;

  // AutoCAD 阈值 1/64
  const threshold = 1 / 64;
  const ref = Math.abs(az.x) < threshold && Math.abs(az.y) < threshold ? new THREE.Vector3(0, 1, 0) : new THREE.Vector3(0, 0, 1);
  const ax = new THREE.Vector3().crossVectors(ref, az).normalize();
  const ay = new THREE.Vector3().crossVectors(az, ax).normalize();
  return m.makeBasis(ax, ay, az);
}

/** 按半径与扫掠角自适应计算弧段细分数量 */
function adaptiveSegments(radius: number, sweepRad: number, minSeg = 8, maxSeg = 256): number {
  const absSweep = Math.abs(sweepRad);
  if (absSweep < 1e-6) return 1;
  // 按视觉弧度精度与弦高误差结合决定分段
  const baseByAngle = Math.ceil((absSweep / (Math.PI * 2)) * 64);
  const byRadius = radius > 0 ? Math.ceil(absSweep * Math.sqrt(Math.max(1, radius)) * 2.5) : 0;
  const seg = Math.max(minSeg, Math.min(maxSeg, Math.max(baseByAngle, byRadius)));
  return Math.max(2, Math.ceil((seg * absSweep) / (Math.PI * 2)) + 2);
}

export function tessellateArc2D(
  cx: number,
  cy: number,
  radius: number,
  startAngle: number,
  endAngle: number,
  ccw = true,
): [number, number][] {
  if (radius <= 0) return [];
  let s = startAngle;
  let e = endAngle;
  if (ccw) {
    while (e <= s) e += Math.PI * 2;
  } else {
    while (e >= s) e -= Math.PI * 2;
  }
  const sweep = e - s;
  const count = adaptiveSegments(radius, sweep, 16, 256);
  const pts: [number, number][] = [];
  for (let i = 0; i <= count; i++) {
    const a = s + (sweep * i) / count;
    pts.push([cx + Math.cos(a) * radius, cy + Math.sin(a) * radius]);
  }
  return pts;
}

export function tessellateEllipse2D(
  cx: number,
  cy: number,
  majorX: number,
  majorY: number,
  axisRatio: number,
  startAngle: number,
  endAngle: number,
  ccw = true,
): [number, number][] {
  const rx = Math.hypot(majorX, majorY);
  if (rx <= 0) return [];
  const ry = rx * axisRatio;
  const rot = Math.atan2(majorY, majorX);
  const cosR = Math.cos(rot);
  const sinR = Math.sin(rot);
  let s = startAngle;
  let e = endAngle;
  if (ccw) {
    while (e <= s) e += Math.PI * 2;
  } else {
    while (e >= s) e -= Math.PI * 2;
  }
  const sweep = e - s;
  const count = adaptiveSegments(Math.max(rx, ry), sweep, 20, 256);
  const pts: [number, number][] = [];
  for (let i = 0; i <= count; i++) {
    const t = s + (sweep * i) / count;
    const lx = Math.cos(t) * rx;
    const ly = Math.sin(t) * ry;
    pts.push([cx + lx * cosR - ly * sinR, cy + lx * sinR + ly * cosR]);
  }
  return pts;
}

export interface BulgeArcInfo {
  cx: number;
  cy: number;
  radius: number;
  startAngle: number;
  endAngle: number;
  sweep: number;
}

/** 计算多段线凸度弧的圆心、半径和起止角度（弧度）；无有效凸度时返回 null */
export function bulgeArcInfo(p1: [number, number], p2: [number, number], bulge: number): BulgeArcInfo | null {
  if (!bulge || Math.abs(bulge) < 1e-7) return null;
  const dx = p2[0] - p1[0];
  const dy = p2[1] - p1[1];
  const chord = Math.hypot(dx, dy);
  if (chord < 1e-9) return null;

  const sweep = 4 * Math.atan(bulge);
  const sinHalf = Math.sin(Math.abs(sweep) / 2);
  if (sinHalf < 1e-9) return null;
  const radius = chord / (2 * sinHalf);
  const sagitta = (Math.abs(bulge) * chord) / 2;
  const d = radius - sagitta;

  const mx = (p1[0] + p2[0]) / 2;
  const my = (p1[1] + p2[1]) / 2;
  const nx = -dy / chord;
  const ny = dx / chord;
  // bulge > 0 逆时针，圆心在 chord 左侧（除非 |theta| > pi 则在右侧）
  const sign = bulge > 0 ? (Math.abs(bulge) <= 1 ? 1 : -1) : Math.abs(bulge) <= 1 ? -1 : 1;
  const cx = mx + nx * d * sign;
  const cy = my + ny * d * sign;

  const startAngle = Math.atan2(p1[1] - cy, p1[0] - cx);
  return { cx, cy, radius, startAngle, endAngle: startAngle + sweep, sweep };
}

/** 离散多段线凸度弧（不包含起止点本身，只返回中间采样点） */
export function tessellateBulge(p1: [number, number], p2: [number, number], bulge: number): [number, number][] {
  const info = bulgeArcInfo(p1, p2, bulge);
  if (!info) return [];
  const count = Math.max(2, adaptiveSegments(info.radius, info.sweep, 8, 128));
  const out: [number, number][] = [];
  for (let i = 1; i < count; i++) {
    const a = info.startAngle + (info.sweep * i) / count;
    out.push([info.cx + Math.cos(a) * info.radius, info.cy + Math.sin(a) * info.radius]);
  }
  return out;
}

/** 有理 / 非有理 B-样条求值（Cox-de Boor），返回三维点 */
export function tessellateSpline(
  controlPoints: Vec3[],
  degree: number,
  knots: number[],
  weights: number[],
  fitPoints: Vec3[],
): Pt3[] {
  if (controlPoints.length < 2) {
    return fitPoints.map((p) => [p.x, p.y, p.z]);
  }
  const n = controlPoints.length - 1;
  const p = Math.max(1, Math.min(degree || 3, n));
  let kv = knots;
  if (kv.length !== n + p + 2) {
    // 缺少或长度不匹配节点向量时构造均匀钳位节点
    const m = n + p + 1;
    kv = [];
    for (let i = 0; i <= m; i++) {
      if (i <= p) kv.push(0);
      else if (i >= m - p) kv.push(1);
      else kv.push((i - p) / (m - 2 * p));
    }
  }

  const tMin = kv[p];
  const tMax = kv[kv.length - 1 - p];
  if (!(tMax > tMin)) {
    return controlPoints.map((c) => [c.x, c.y, c.z]);
  }

  const hasWeights = weights.length === controlPoints.length && weights.some((w) => w !== 1);
  // 按跨度自适应采点数
  const spans = Math.max(1, kv.length - 2 * p - 1);
  const samples = Math.min(512, Math.max(24, spans * 16));
  const out: Pt3[] = [];

  const basis = new Float64Array(p + 1);
  const findSpan = (u: number): number => {
    if (u >= tMax) return n;
    if (u <= tMin) return p;
    let low = p;
    let high = n + 1;
    let mid = (low + high) >> 1;
    while (u < kv[mid] || u >= kv[mid + 1]) {
      if (u < kv[mid]) high = mid;
      else low = mid;
      mid = (low + high) >> 1;
    }
    return mid;
  };

  for (let s = 0; s <= samples; s++) {
    const u = s === samples ? tMax : tMin + ((tMax - tMin) * s) / samples;
    const span = findSpan(u);
    basis[0] = 1;
    const left = new Float64Array(p + 1);
    const right = new Float64Array(p + 1);
    for (let j = 1; j <= p; j++) {
      left[j] = u - kv[span + 1 - j];
      right[j] = kv[span + j] - u;
      let saved = 0;
      for (let r = 0; r < j; r++) {
        const denom = right[r + 1] + left[j - r];
        const temp = denom > 1e-12 ? basis[r] / denom : 0;
        basis[r] = saved + right[r + 1] * temp;
        saved = left[j - r] * temp;
      }
      basis[j] = saved;
    }

    let x = 0;
    let y = 0;
    let z = 0;
    let wSum = 0;
    for (let i = 0; i <= p; i++) {
      const idx = span - p + i;
      const cp = controlPoints[idx];
      if (!cp) continue;
      const w = hasWeights ? weights[idx] ?? 1 : 1;
      const bw = basis[i] * w;
      x += cp.x * bw;
      y += cp.y * bw;
      z += cp.z * bw;
      wSum += bw;
    }
    if (wSum > 1e-12) out.push([x / wSum, y / wSum, z / wSum]);
  }
  return out;
}

/** 把 HATCH 边界离散成闭合 2D 多边形环 */
export function hatchBoundaryToPolygon(b: HatchBoundary): [number, number][] {
  const pts: [number, number][] = [];
  const pushPt = (x: number, y: number) => {
    const last = pts[pts.length - 1];
    if (!last || Math.hypot(x - last[0], y - last[1]) > 1e-7) pts.push([x, y]);
  };

  if (b.kind === 'polyline') {
    const verts = b.vertices;
    if (verts.length < 2) return [];
    const count = b.closed ? verts.length : verts.length - 1;
    for (let i = 0; i < count; i++) {
      const a = verts[i];
      const next = verts[(i + 1) % verts.length];
      pushPt(a.x, a.y);
      if (a.bulge) {
        for (const arcPt of tessellateBulge([a.x, a.y], [next.x, next.y], a.bulge)) {
          pushPt(arcPt[0], arcPt[1]);
        }
      }
    }
    if (!b.closed) pushPt(verts[verts.length - 1].x, verts[verts.length - 1].y);
  } else {
    for (const edge of b.edges) {
      if (edge.kind === 'line') {
        pushPt(edge.start.x, edge.start.y);
        pushPt(edge.end.x, edge.end.y);
      } else if (edge.kind === 'arc') {
        for (const p of tessellateArc2D(edge.center.x, edge.center.y, edge.radius, edge.startAngle, edge.endAngle, edge.ccw)) {
          pushPt(p[0], p[1]);
        }
      } else if (edge.kind === 'ellipse') {
        for (const p of tessellateEllipse2D(
          edge.center.x,
          edge.center.y,
          edge.major.x,
          edge.major.y,
          edge.axisRatio,
          edge.startAngle,
          edge.endAngle,
          edge.ccw,
        )) {
          pushPt(p[0], p[1]);
        }
      } else if (edge.kind === 'spline') {
        const cp3 = edge.controlPoints.map((c) => ({ x: c.x, y: c.y, z: 0 }));
        const fit3 = (edge.fitPoints ?? []).map((c) => ({ x: c.x, y: c.y, z: 0 }));
        for (const p of tessellateSpline(cp3, edge.degree, edge.knots, edge.weights ?? [], fit3)) {
          pushPt(p[0], p[1]);
        }
      }
    }
  }

  if (pts.length >= 2 && Math.hypot(pts[0][0] - pts[pts.length - 1][0], pts[0][1] - pts[pts.length - 1][1]) < 1e-7) {
    pts.pop();
  }
  return pts.length >= 3 ? pts : [];
}

function polygonAreaSigned(poly: [number, number][]): number {
  let a = 0;
  for (let i = 0; i < poly.length; i++) {
    const p = poly[i];
    const q = poly[(i + 1) % poly.length];
    a += p[0] * q[1] - q[0] * p[1];
  }
  return a / 2;
}

export function pointInPolygon(x: number, y: number, poly: [number, number][]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const xi = poly[i][0], yi = poly[i][1];
    const xj = poly[j][0], yj = poly[j][1];
    if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi + 0) + xi) {
      inside = !inside;
    }
  }
  return inside;
}

/** 实心填充多环三角化（外环 + 孔洞），返回三角形顶点下标对应的 2D 点对列表 */
export function triangulateLoops(loops: [number, number][][]): [number, number][] {
  if (!loops.length) return [];
  // 按绝对面积从大到小排序，确定嵌套深度（奇数为洞，偶数为外环）
  const sorted = loops
    .map((pts) => ({ pts, area: Math.abs(polygonAreaSigned(pts)) }))
    .filter((l) => l.area > 1e-10)
    .sort((a, b) => b.area - a.area);

  const depth = new Array<number>(sorted.length).fill(0);
  const parent = new Array<number>(sorted.length).fill(-1);
  for (let i = 0; i < sorted.length; i++) {
    const probe = sorted[i].pts[0];
    for (let j = i - 1; j >= 0; j--) {
      if (pointInPolygon(probe[0], probe[1], sorted[j].pts)) {
        parent[i] = j;
        depth[i] = depth[j] + 1;
        break;
      }
    }
  }

  const triangles: [number, number][] = [];
  for (let i = 0; i < sorted.length; i++) {
    if (depth[i] % 2 !== 0) continue; // 洞挂在父外环下处理
    const contour = sorted[i].pts.map(([x, y]) => new THREE.Vector2(x, y));
    const holes: THREE.Vector2[][] = [];
    for (let k = 0; k < sorted.length; k++) {
      if (parent[k] === i) holes.push(sorted[k].pts.map(([x, y]) => new THREE.Vector2(x, y)));
    }
    try {
      const faces = THREE.ShapeUtils.triangulateShape(contour, holes);
      const allPts = [...contour, ...holes.flat()];
      for (const [ia, ib, ic] of faces) {
        const pa = allPts[ia];
        const pb = allPts[ib];
        const pc = allPts[ic];
        if (pa && pb && pc) {
          triangles.push([pa.x, pa.y], [pb.x, pb.y], [pc.x, pc.y]);
        }
      }
    } catch {
      // 个别自交边界退化为忽略或耳切失败时不阻断整张图纸加载
    }
  }
  return triangles;
}

/** 根据 HATCH definition lines 生成剖面线段（每 4 个数字一条 2D 线段 [x1,y1,x2,y2]） */
export function generateHatchPatternSegments(
  loops: [number, number][][],
  defLines: { angleDeg: number; base: Vec2; offset: Vec2; dashes: number[] }[],
  maxSegments = 6000,
): number[] {
  if (!loops.length || !defLines.length) return [];
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const loop of loops) {
    for (const [x, y] of loop) {
      if (x < minX) minX = x;
      if (y < minY) minY = y;
      if (x > maxX) maxX = x;
      if (y > maxY) maxY = y;
    }
  }
  if (!Number.isFinite(minX)) return [];
  const diag = Math.hypot(maxX - minX, maxY - minY);
  if (diag < 1e-8) return [];

  const out: number[] = [];
  for (const dl of defLines) {
    if (out.length / 4 >= maxSegments) break;
    const rad = (dl.angleDeg * Math.PI) / 180;
    const dx = Math.cos(rad);
    const dy = Math.sin(rad);
    // 法向单位向量（用于算线族间距）
    const nx = -dy;
    const ny = dx;
    const stepN = dl.offset.x * nx + dl.offset.y * ny;
    const absStep = Math.abs(stepN);
    if (absStep < diag * 1e-4) continue;
    const stepShift = dl.offset.x * dx + dl.offset.y * dy;

    // 投影包围盒四个角到法向上
    const corners = [
      [minX, minY],
      [maxX, minY],
      [minX, maxY],
      [maxX, maxY],
    ];
    const baseProj = dl.base.x * nx + dl.base.y * ny;
    let pMin = Infinity, pMax = -Infinity;
    for (const [cx, cy] of corners) {
      const p = cx * nx + cy * ny - baseProj;
      if (p < pMin) pMin = p;
      if (p > pMax) pMax = p;
    }
    const kStart = Math.floor(pMin / stepN);
    const kEnd = Math.ceil(pMax / stepN);
    const kLo = Math.min(kStart, kEnd) - 1;
    const kHi = Math.max(kStart, kEnd) + 1;
    if (kHi - kLo > 800) continue;

    // 沿方向投影范围
    const baseU = dl.base.x * dx + dl.base.y * dy;
    let uMin = Infinity, uMax = -Infinity;
    for (const [cx, cy] of corners) {
      const u = cx * dx + cy * dy - baseU;
      if (u < uMin) uMin = u;
      if (u > uMax) uMax = u;
    }

    const dashTotal = dl.dashes.reduce((s, v) => s + Math.abs(v), 0);

    for (let k = kLo; k <= kHi; k++) {
      if (out.length / 4 >= maxSegments) break;
      const ox = dl.base.x + k * dl.offset.x;
      const oy = dl.base.y + k * dl.offset.y;
      const lineSignedDist = ox * nx + oy * ny;

      // 收集与所有边界边的交点参数 t
      const hits: number[] = [];
      for (const poly of loops) {
        for (let i = 0; i < poly.length; i++) {
          const a = poly[i];
          const b = poly[(i + 1) % poly.length];
          const da = a[0] * nx + a[1] * ny - lineSignedDist;
          const db = b[0] * nx + b[1] * ny - lineSignedDist;
          if ((da <= 0 && db > 0) || (db <= 0 && da > 0)) {
            const frac = da / (da - db);
            const ix = a[0] + (b[0] - a[0]) * frac;
            const iy = a[1] + (b[1] - a[1]) * frac;
            hits.push((ix - ox) * dx + (iy - oy) * dy);
          }
        }
      }
      if (hits.length < 2) continue;
      hits.sort((a, b) => a - b);

      for (let i = 0; i + 1 < hits.length; i += 2) {
        const t0 = hits[i];
        const t1 = hits[i + 1];
        if (t1 - t0 < 1e-7) continue;
        if (!dl.dashes.length || dashTotal < diag * 1e-4) {
          out.push(ox + t0 * dx, oy + t0 * dy, ox + t1 * dx, oy + t1 * dy);
        } else {
          const shift = ((k * stepShift) % dashTotal + dashTotal) % dashTotal;
          let cur = Math.floor((t0 - shift) / dashTotal) * dashTotal + shift;
          if (cur > t0) cur -= dashTotal;
          while (cur < t1 && out.length / 4 < maxSegments) {
            for (const d of dl.dashes) {
              const segLen = Math.abs(d);
              const next = cur + segLen;
              if (d >= 0) {
                const a = Math.max(cur, t0);
                const b = Math.min(next, t1);
                if (b > a + 1e-8) {
                  const endB = d === 0 ? a + Math.max(dashTotal * 0.02, 1e-5) : b;
                  out.push(ox + a * dx, oy + a * dy, ox + endB * dx, oy + endB * dy);
                }
              }
              cur = next;
              if (cur >= t1) break;
            }
          }
        }
      }
    }
  }
  return out;
}
