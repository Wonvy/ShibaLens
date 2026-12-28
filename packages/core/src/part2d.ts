/**
 * 3D 零件 → 1:1 真实尺寸 2D CAD 轮廓提取（外轮廓、通孔、盲孔、挖槽及深度）
 * 同时输出 ShibaLens ⇄ ShibaCAD 剪贴板直传协议（SHIBALENS_CAD_V1）与 DXF 导出所需的标准二维数据。
 */
import * as THREE from 'three';
import { createSharpEdgesGeometry } from './edges';
import { forEachMesh } from './model';
import { alignMatrix, type PartFrame } from './parts';

export const SHIBALENS_CAD_MAGIC = 'SHIBALENS_CAD_V1';

export type CadContourKind = 'outer' | 'throughHole' | 'pocket' | 'blindHole' | 'open';

export interface CadCircle2D {
  cx: number;
  cy: number;
  r: number;
}

export interface CadContour2D {
  kind: CadContourKind;
  closed: boolean;
  /** 相对零件顶面的加工深度（mm），仅 pocket / blindHole 有值 */
  depth?: number;
  /** 识别为标准整圆时附带精确圆心和半径（mm），CAD 可直接生成 Circle 实体 */
  circle?: CadCircle2D;
  /** 零件局部二维坐标点（mm，原点在零件包围盒左下角） */
  points: [number, number][];
}

export interface CadPart2D {
  code?: string;
  name: string;
  length: number;
  width: number;
  thickness: number;
  qty: number;
  material?: string;
  /** 排版偏移（mm），单件为 (0, 0) */
  x: number;
  y: number;
  contours: CadContour2D[];
}

export interface ShibaLensCadPayload {
  protocol: 'shibalens-cad';
  version: 1;
  source: 'ShibaLens';
  unit: 'mm';
  modelName: string;
  mode: 'parts' | 'view';
  stacked?: boolean;
  parts: CadPart2D[];
}

export function serializeShibaLensCadPayload(payload: ShibaLensCadPayload): string {
  return `${SHIBALENS_CAD_MAGIC}\n${JSON.stringify(payload)}`;
}

export function parseShibaLensCadPayload(raw: string): ShibaLensCadPayload | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  let jsonStr = trimmed;
  if (trimmed.startsWith(SHIBALENS_CAD_MAGIC)) {
    jsonStr = trimmed.slice(SHIBALENS_CAD_MAGIC.length).trim();
    if (jsonStr.startsWith(':')) jsonStr = jsonStr.slice(1).trim();
  }
  if (!jsonStr.startsWith('{')) return null;
  try {
    const parsed = JSON.parse(jsonStr) as Partial<ShibaLensCadPayload>;
    if (parsed.protocol !== 'shibalens-cad' || parsed.version !== 1 || !Array.isArray(parsed.parts)) return null;
    return parsed as ShibaLensCadPayload;
  } catch {
    return null;
  }
}

const r3 = (v: number) => Math.round(v * 1000) / 1000;
const r2 = (v: number) => Math.round(v * 100) / 100;

interface Tri2D {
  ax: number;
  ay: number;
  bx: number;
  by: number;
  cx: number;
  cy: number;
  area: number;
}

interface PlaneCluster {
  hSum: number;
  areaSum: number;
  tris: Tri2D[];
}

function signedArea(pts: [number, number][]): number {
  let a = 0;
  for (let i = 0; i < pts.length; i++) {
    const [x1, y1] = pts[i];
    const [x2, y2] = pts[(i + 1) % pts.length];
    a += x1 * y2 - x2 * y1;
  }
  return a * 0.5;
}

function pointInPolygon(x: number, y: number, poly: [number, number][]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i];
    const [xj, yj] = poly[j];
    const intersect = yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi + 1e-30) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

function pointInTri(px: number, py: number, t: Tri2D): boolean {
  const v0x = t.cx - t.ax;
  const v0y = t.cy - t.ay;
  const v1x = t.bx - t.ax;
  const v1y = t.by - t.ay;
  const v2x = px - t.ax;
  const v2y = py - t.ay;
  const dot00 = v0x * v0x + v0y * v0y;
  const dot01 = v0x * v1x + v0y * v1y;
  const dot02 = v0x * v2x + v0y * v2y;
  const dot11 = v1x * v1x + v1y * v1y;
  const dot12 = v1x * v2x + v1y * v2y;
  const denom = dot00 * dot11 - dot01 * dot01;
  if (Math.abs(denom) < 1e-18) return false;
  const inv = 1 / denom;
  const u = (dot11 * dot02 - dot01 * dot12) * inv;
  const v = (dot00 * dot12 - dot01 * dot02) * inv;
  return u >= -1e-6 && v >= -1e-6 && u + v <= 1 + 1e-6;
}

function polygonInteriorSample(poly: [number, number][]): [number, number] {
  // 先试重心；若凹多边形重心在外部，则找任意一条边中点向内微偏的测试点
  let cx = 0;
  let cy = 0;
  for (const [x, y] of poly) {
    cx += x;
    cy += y;
  }
  cx /= poly.length;
  cy /= poly.length;
  if (pointInPolygon(cx, cy, poly)) return [cx, cy];

  const ccw = signedArea(poly) >= 0;
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (const [x, y] of poly) {
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  }
  const eps = Math.max(1e-3, Math.min(maxX - minX, maxY - minY) * 0.02);
  for (let i = 0; i < poly.length; i++) {
    const [x1, y1] = poly[i];
    const [x2, y2] = poly[(i + 1) % poly.length];
    const dx = x2 - x1;
    const dy = y2 - y1;
    const len = Math.hypot(dx, dy);
    if (len < 1e-6) continue;
    // CCW 左侧朝内，CW 右侧朝内
    const nx = (ccw ? -dy : dy) / len;
    const ny = (ccw ? dx : -dx) / len;
    const mx = (x1 + x2) * 0.5 + nx * eps;
    const my = (y1 + y2) * 0.5 + ny * eps;
    if (pointInPolygon(mx, my, poly)) return [mx, my];
  }
  return [cx, cy];
}

function simplifyColinearLoop(raw: [number, number][], tol = 0.015): [number, number][] {
  const minEdge = Math.max(0.005, tol * 0.5);
  // 去掉相邻重合/微短边顶点
  let pts: [number, number][] = [];
  for (const p of raw) {
    const prev = pts[pts.length - 1];
    if (!prev || Math.hypot(p[0] - prev[0], p[1] - prev[1]) > minEdge) pts.push(p);
  }
  if (pts.length > 1 && Math.hypot(pts[0][0] - pts[pts.length - 1][0], pts[0][1] - pts[pts.length - 1][1]) <= minEdge) {
    pts.pop();
  }
  if (pts.length < 3) return pts;

  let changed = true;
  let guard = 0;
  while (changed && pts.length >= 3 && guard++ < 8) {
    changed = false;
    const next: [number, number][] = [];
    const n = pts.length;
    for (let i = 0; i < n; i++) {
      const prev = next.length ? next[next.length - 1] : pts[n - 1];
      const cur = pts[i];
      const nxt = i + 1 < n ? pts[i + 1] : (next[0] ?? pts[0]);
      const vx = nxt[0] - prev[0];
      const vy = nxt[1] - prev[1];
      const len = Math.hypot(vx, vy);
      if (len > 1e-6) {
        // 只有 cur 在 prev→nxt 线段投影区间内且垂距小于 tol 时才合并
        const t = ((cur[0] - prev[0]) * vx + (cur[1] - prev[1]) * vy) / (len * len);
        const dist = Math.abs((cur[0] - prev[0]) * vy - (cur[1] - prev[1]) * vx) / len;
        if (t > 0 && t < 1 && dist <= tol) {
          changed = true;
          continue;
        }
      }
      next.push(cur);
    }
    pts = next;
  }
  return pts.map(([x, y]) => [r3(x), r3(y)]);
}

/** 识别闭合轮廓是否为标准整圆（Kåsa 最小二乘圆拟合 + 全周覆盖校验） */
function detectCircle(pts: [number, number][]): CadCircle2D | undefined {
  const n = pts.length;
  if (n < 8) return undefined;
  let sx = 0;
  let sy = 0;
  for (const [x, y] of pts) {
    sx += x;
    sy += y;
  }
  const mx = sx / n;
  const my = sy / n;

  // 平移到均心做 Kåsa 线性最小二乘，数值更稳定
  let suu = 0;
  let suv = 0;
  let svv = 0;
  let suuu = 0;
  let svvv = 0;
  let suvv = 0;
  let svuu = 0;
  for (const [x, y] of pts) {
    const u = x - mx;
    const v = y - my;
    const uu = u * u;
    const vv = v * v;
    suu += uu;
    suv += u * v;
    svv += vv;
    suuu += uu * u;
    svvv += vv * v;
    suvv += u * vv;
    svuu += v * uu;
  }
  const det = suu * svv - suv * suv;
  if (Math.abs(det) < 1e-12) return undefined;
  const b1 = 0.5 * (suuu + suvv);
  const b2 = 0.5 * (svvv + svuu);
  const uc = (b1 * svv - b2 * suv) / det;
  const vc = (suu * b2 - suv * b1) / det;
  const cx = mx + uc;
  const cy = my + vc;
  const r = Math.sqrt(uc * uc + vc * vc + (suu + svv) / n);
  if (!Number.isFinite(r) || r < 0.25) return undefined;

  const maxAllowed = Math.max(0.05, r * 0.008);
  let maxErr = 0;
  const angles: number[] = [];
  for (const [x, y] of pts) {
    const d = Math.hypot(x - cx, y - cy);
    const err = Math.abs(d - r);
    if (err > maxErr) maxErr = err;
    if (maxErr > maxAllowed) return undefined;
    angles.push(Math.atan2(y - cy, x - cx));
  }
  // 检查顶点是否均匀覆盖整圈（排除圆弧或切角矩形）
  angles.sort((a, b) => a - b);
  let maxGap = 0;
  for (let i = 0; i < angles.length; i++) {
    const a = angles[i];
    const b = i + 1 < angles.length ? angles[i + 1] : angles[0] + Math.PI * 2;
    const gap = b - a;
    if (gap > maxGap) maxGap = gap;
  }
  if (maxGap > Math.PI * 0.55) return undefined;
  // 面积与 πr² 一致（排除正多边形误判）
  const polyArea = Math.abs(signedArea(pts));
  const circleArea = Math.PI * r * r;
  const minRatio = Math.sin((2 * Math.PI) / n) / ((2 * Math.PI) / n) * 0.96;
  if (polyArea / circleArea < Math.min(0.95, minRatio)) return undefined;

  return { cx: r3(cx), cy: r3(cy), r: r3(r) };
}

/**
 * 从同一水平面上的三角形集合提取精确二维闭合边界环：
 * 内部共享边出现偶数次相互抵消，外边界和所有内孔边界仅出现奇数次，串成闭合环。
 */
function extractBoundaryLoops(tris: Tri2D[], snapTol = 0.01): [number, number][][] {
  if (!tris.length) return [];
  const inv = 1 / snapTol;
  const tolSq = snapTol * snapTol;
  const buckets = new Map<string, number[]>();
  const vx: number[] = [];
  const vy: number[] = [];
  const vc: number[] = [];

  const getVert = (x: number, y: number): number => {
    const qx = Math.floor(x * inv);
    const qy = Math.floor(y * inv);
    for (let dx = -1; dx <= 1; dx++) {
      for (let dy = -1; dy <= 1; dy++) {
        const list = buckets.get(`${qx + dx},${qy + dy}`);
        if (!list) continue;
        for (const id of list) {
          const ax = vx[id] / vc[id] - x;
          const ay = vy[id] / vc[id] - y;
          if (ax * ax + ay * ay <= tolSq) {
            vx[id] += x;
            vy[id] += y;
            vc[id] += 1;
            return id;
          }
        }
      }
    }
    const id = vx.length;
    vx.push(x);
    vy.push(y);
    vc.push(1);
    const key = `${qx},${qy}`;
    const list = buckets.get(key);
    if (list) list.push(id);
    else buckets.set(key, [id]);
    return id;
  };

  // 去重完全重合的三角形（如 SketchUp 正反双面）
  const seenTri = new Set<string>();
  const edgeCounts = new Map<string, { a: number; b: number; count: number }>();
  const addEdge = (a: number, b: number) => {
    if (a === b) return;
    const lo = a < b ? a : b;
    const hi = a < b ? b : a;
    const key = `${lo}_${hi}`;
    const entry = edgeCounts.get(key);
    if (entry) entry.count++;
    else edgeCounts.set(key, { a: lo, b: hi, count: 1 });
  };

  for (const t of tris) {
    const i0 = getVert(t.ax, t.ay);
    const i1 = getVert(t.bx, t.by);
    const i2 = getVert(t.cx, t.cy);
    if (i0 === i1 || i1 === i2 || i2 === i0) continue;
    const sorted = [i0, i1, i2].sort((a, b) => a - b);
    const tKey = `${sorted[0]}_${sorted[1]}_${sorted[2]}`;
    if (seenTri.has(tKey)) continue;
    seenTri.add(tKey);
    addEdge(i0, i1);
    addEdge(i1, i2);
    addEdge(i2, i0);
  }

  for (let i = 0; i < vx.length; i++) {
    vx[i] /= vc[i];
    vy[i] /= vc[i];
  }

  // 收集初始边界边（出现奇数次），并做 T 型结（共线跨顶点边）拆分 + 异或抵消
  // 可彻底消除 Earcut / 3ds Max / SketchUp 三角化在共线孔边处产生的零面积桥接毛刺
  const boundaryMap = new Map<string, [number, number]>();
  const toggleBoundary = (a: number, b: number) => {
    if (a === b) return;
    const lo = a < b ? a : b;
    const hi = a < b ? b : a;
    const key = `${lo}_${hi}`;
    if (boundaryMap.has(key)) boundaryMap.delete(key);
    else boundaryMap.set(key, [lo, hi]);
  };
  for (const e of edgeCounts.values()) {
    if (e.count % 2 === 1) toggleBoundary(e.a, e.b);
  }

  const activeVerts = new Set<number>();
  for (const [a, b] of boundaryMap.values()) {
    activeVerts.add(a);
    activeVerts.add(b);
  }
  const activeVertList = [...activeVerts];
  const splitTol = Math.max(0.015, snapTol * 2);
  let splitRound = 0;
  while (splitRound++ < 4) {
    let didSplit = false;
    for (const [a, b] of [...boundaryMap.values()]) {
      const key = `${a}_${b}`;
      if (!boundaryMap.has(key)) continue;
      const ax = vx[a], ay = vy[a], bx = vx[b], by = vy[b];
      const dx = bx - ax, dy = by - ay;
      const lenSq = dx * dx + dy * dy;
      if (lenSq < 1e-6) continue;
      const len = Math.sqrt(lenSq);
      const minX = Math.min(ax, bx) - splitTol;
      const maxX = Math.max(ax, bx) + splitTol;
      const minY = Math.min(ay, by) - splitTol;
      const maxY = Math.max(ay, by) + splitTol;

      const hits: { id: number; t: number }[] = [];
      for (const vid of activeVertList) {
        if (vid === a || vid === b) continue;
        const px = vx[vid], py = vy[vid];
        if (px < minX || px > maxX || py < minY || py > maxY) continue;
        const t = ((px - ax) * dx + (py - ay) * dy) / lenSq;
        if (t <= 1e-4 || t >= 1 - 1e-4) continue;
        const perp = Math.abs((px - ax) * dy - (py - ay) * dx) / len;
        if (perp <= splitTol) hits.push({ id: vid, t });
      }
      if (hits.length) {
        hits.sort((u, v) => u.t - v.t);
        toggleBoundary(a, b);
        let prevId = a;
        for (const h of hits) {
          toggleBoundary(prevId, h.id);
          prevId = h.id;
        }
        toggleBoundary(prevId, b);
        didSplit = true;
      }
    }
    if (!didSplit) break;
  }

  interface HalfEdge {
    id: number;
    u: number;
    v: number;
    used: boolean;
  }
  const edges: HalfEdge[] = [];
  const adj = new Map<number, number[]>();
  const pushAdj = (u: number, edgeIdx: number) => {
    const list = adj.get(u);
    if (list) list.push(edgeIdx);
    else adj.set(u, [edgeIdx]);
  };

  for (const [a, b] of boundaryMap.values()) {
    const idx = edges.length;
    edges.push({ id: idx, u: a, v: b, used: false });
    pushAdj(a, idx);
    pushAdj(b, idx);
  }

  const other = (e: HalfEdge, node: number) => (e.u === node ? e.v : e.u);

  const loops: [number, number][][] = [];
  for (let i = 0; i < edges.length; i++) {
    if (edges[i].used) continue;
    edges[i].used = true;
    const start = edges[i].u;
    let prev = start;
    let cur = edges[i].v;
    const chain: number[] = [start, cur];

    let guard = 0;
    while (cur !== start && guard++ < edges.length + 2) {
      const inc = adj.get(cur);
      if (!inc) break;
      let chosen = -1;
      let bestTurn = Infinity;
      const inAngle = Math.atan2(vy[prev] - vy[cur], vx[prev] - vx[cur]);

      for (const ei of inc) {
        const he = edges[ei];
        if (he.used) continue;
        const nxt = other(he, cur);
        if (chosen < 0) {
          chosen = ei;
          const outAngle = Math.atan2(vy[nxt] - vy[cur], vx[nxt] - vx[cur]);
          bestTurn = (outAngle - inAngle + Math.PI * 2) % (Math.PI * 2);
          continue;
        }
        // 多分支交点：选最小左转角保持环不自交
        const outAngle = Math.atan2(vy[nxt] - vy[cur], vx[nxt] - vx[cur]);
        const turn = (outAngle - inAngle + Math.PI * 2) % (Math.PI * 2);
        if (turn < bestTurn) {
          bestTurn = turn;
          chosen = ei;
        }
      }

      if (chosen < 0) break;
      edges[chosen].used = true;
      prev = cur;
      cur = other(edges[chosen], cur);
      if (cur !== start) chain.push(cur);
    }

    if (cur === start && chain.length >= 3) {
      const rawPts: [number, number][] = chain.map((idx) => [vx[idx], vy[idx]]);
      const simplified = simplifyColinearLoop(rawPts, Math.max(0.015, snapTol * 2));
      if (simplified.length >= 3 && Math.abs(signedArea(simplified)) >= 0.05) {
        loops.push(simplified);
      }
    }
  }

  // 按面积从大到小排序
  loops.sort((a, b) => Math.abs(signedArea(b)) - Math.abs(signedArea(a)));
  return loops;
}

function bboxOfLoop(pts: [number, number][]): { minX: number; minY: number; maxX: number; maxY: number } {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const [x, y] of pts) {
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (x > maxX) maxX = x;
    if (y > maxY) maxY = y;
  }
  return { minX, minY, maxX, maxY };
}

function loopsSimilar(a: [number, number][], b: [number, number][]): boolean {
  const ba = bboxOfLoop(a);
  const bb = bboxOfLoop(b);
  const diag = Math.max(1, Math.hypot(ba.maxX - ba.minX, ba.maxY - ba.minY));
  const tol = Math.max(0.5, diag * 0.02);
  if (
    Math.abs(ba.minX - bb.minX) > tol ||
    Math.abs(ba.maxX - bb.maxX) > tol ||
    Math.abs(ba.minY - bb.minY) > tol ||
    Math.abs(ba.maxY - bb.maxY) > tol
  ) {
    return false;
  }
  const aa = Math.abs(signedArea(a));
  const ab = Math.abs(signedArea(b));
  return Math.abs(aa - ab) <= Math.max(1, Math.max(aa, ab) * 0.05);
}

function pointCoveredByTris(x: number, y: number, tris: Tri2D[]): boolean {
  for (const t of tris) {
    if (x < Math.min(t.ax, t.bx, t.cx) - 1e-4 || x > Math.max(t.ax, t.bx, t.cx) + 1e-4) continue;
    if (y < Math.min(t.ay, t.by, t.cy) - 1e-4 || y > Math.max(t.ay, t.by, t.cy) + 1e-4) continue;
    if (pointInTri(x, y, t)) return true;
  }
  return false;
}

/**
 * 从单个 3D 零件提取 1:1 真实毫米二维轮廓（主面朝上，长沿 X，宽沿 Y，左下角归零）。
 * 可传入 orientationFix（与平铺对齐一致的朝向修正矩阵），确保同种零件导出/复制方向完全一致。
 */
export function extractPartContours2D(
  obj: THREE.Object3D,
  frame: PartFrame,
  mmPerUnit = 1,
  orientationFix?: THREE.Matrix4,
): { length: number; width: number; thickness: number; contours: CadContour2D[] } {
  const align = orientationFix ? orientationFix.clone().multiply(alignMatrix(obj, frame)) : alignMatrix(obj, frame);
  const scale = mmPerUnit > 0 ? mmPerUnit : 1;

  const meshes: THREE.Mesh[] = [];
  forEachMesh(obj, (m) => meshes.push(m));

  // 收集对齐到零件主坐标系并缩放为 mm 的全部三角形
  const rawTris: number[] = [];
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;

  const va = new THREE.Vector3();
  const vb = new THREE.Vector3();
  const vc = new THREE.Vector3();
  const mat = new THREE.Matrix4();

  for (const m of meshes) {
    const pos = m.geometry.getAttribute('position');
    if (!pos) continue;
    m.updateWorldMatrix(true, false);
    mat.multiplyMatrices(align, m.matrixWorld);
    const index = m.geometry.index;
    const count = index ? index.count : pos.count;
    for (let i = 0; i + 2 < count; i += 3) {
      const ia = index ? index.getX(i) : i;
      const ib = index ? index.getX(i + 1) : i + 1;
      const ic = index ? index.getX(i + 2) : i + 2;
      va.fromBufferAttribute(pos, ia).applyMatrix4(mat).multiplyScalar(scale);
      vb.fromBufferAttribute(pos, ib).applyMatrix4(mat).multiplyScalar(scale);
      vc.fromBufferAttribute(pos, ic).applyMatrix4(mat).multiplyScalar(scale);
      rawTris.push(va.x, va.y, va.z, vb.x, vb.y, vb.z, vc.x, vc.y, vc.z);
      for (const p of [va, vb, vc]) {
        if (p.x < minX) minX = p.x;
        if (p.x > maxX) maxX = p.x;
        if (p.y < minY) minY = p.y;
        if (p.y > maxY) maxY = p.y;
        if (p.z < minZ) minZ = p.z;
        if (p.z > maxZ) maxZ = p.z;
      }
    }
  }

  if (!rawTris.length || !Number.isFinite(minX)) {
    return {
      length: r2(frame.size[0] * scale),
      width: r2(frame.size[1] * scale),
      thickness: r2(frame.size[2] * scale),
      contours: [],
    };
  }

  const length = maxX - minX;
  const width = maxZ - minZ;
  const thickness = maxY - minY;
  const hTol = Math.max(0.05, Math.min(0.4, thickness * 0.02));
  const snapTol = Math.max(0.005, Math.min(0.02, Math.max(length, width) * 1e-5));

  // 把水平三角形（|ny| >= 0.85）按高度聚类：顶面、底面、中间槽底
  const clusters: PlaneCluster[] = [];
  for (let i = 0; i < rawTris.length; i += 9) {
    const ax = rawTris[i], ay = rawTris[i + 1], az = rawTris[i + 2];
    const bx = rawTris[i + 3], by = rawTris[i + 4], bz = rawTris[i + 5];
    const cx = rawTris[i + 6], cy = rawTris[i + 7], cz = rawTris[i + 8];
    const abx = bx - ax, aby = by - ay, abz = bz - az;
    const acx = cx - ax, acy = cy - ay, acz = cz - az;
    const nx = aby * acz - abz * acy;
    const ny = abz * acx - abx * acz;
    const nz = abx * acy - aby * acx;
    const nLen = Math.hypot(nx, ny, nz);
    if (nLen < 1e-12) continue;
    if (Math.abs(ny) / nLen < 0.85) continue;

    const h = (ay + by + cy) / 3;
    const area = nLen * 0.5;
    // 转成标准 CAD 二维坐标：u = x - minX (右为正), v = maxZ - z (上为正)
    const tri2d: Tri2D = {
      ax: ax - minX,
      ay: maxZ - az,
      bx: bx - minX,
      by: maxZ - bz,
      cx: cx - minX,
      cy: maxZ - cz,
      area,
    };

    let matched: PlaneCluster | null = null;
    for (const c of clusters) {
      const ch = c.hSum / c.areaSum;
      if (Math.abs(h - ch) <= hTol) {
        matched = c;
        break;
      }
    }
    if (matched) {
      matched.hSum += h * area;
      matched.areaSum += area;
      matched.tris.push(tri2d);
    } else {
      clusters.push({ hSum: h * area, areaSum: area, tris: [tri2d] });
    }
  }

  let topCluster: PlaneCluster | null = null;
  let bottomCluster: PlaneCluster | null = null;
  const midClusters: { h: number; cluster: PlaneCluster }[] = [];

  for (const c of clusters) {
    const h = c.hSum / c.areaSum;
    if (Math.abs(h - maxY) <= hTol * 2.5) {
      if (!topCluster || c.areaSum > topCluster.areaSum) topCluster = c;
    } else if (Math.abs(h - minY) <= hTol * 2.5) {
      if (!bottomCluster || c.areaSum > bottomCluster.areaSum) bottomCluster = c;
    } else if (c.areaSum >= 0.25 && h > minY + hTol * 2 && h < maxY - hTol * 2) {
      midClusters.push({ h, cluster: c });
    }
  }

  const topLoops = topCluster ? extractBoundaryLoops(topCluster.tris, snapTol) : [];
  const bottomLoops = bottomCluster ? extractBoundaryLoops(bottomCluster.tris, snapTol) : [];

  const contours: CadContour2D[] = [];
  const outerLoops: [number, number][][] = [];

  // 1) 选定外轮廓：优先顶面；若底面外框明显更大（例如顶面带倒角），用底面作为外轮廓
  const primaryLoops =
    bottomLoops.length &&
    (!topLoops.length || Math.abs(signedArea(bottomLoops[0])) > Math.abs(signedArea(topLoops[0])) * 1.008)
      ? bottomLoops
      : topLoops;

  const secondaryInnerCandidates: [number, number][][] = [];

  for (const loop of primaryLoops) {
    const sample = polygonInteriorSample(loop);
    const insideAnyOuter = outerLoops.some((o) => pointInPolygon(sample[0], sample[1], o));
    if (!insideAnyOuter) {
      outerLoops.push(loop);
      contours.push({
        kind: 'outer',
        closed: true,
        circle: detectCircle(loop),
        points: loop,
      });
    } else {
      secondaryInnerCandidates.push(loop);
    }
  }

  // 如果外框取自底面，同时把顶面内部孔槽也纳入候选
  if (primaryLoops === bottomLoops) {
    for (const loop of topLoops) {
      const sample = polygonInteriorSample(loop);
      const insideOuter = outerLoops.some((o) => pointInPolygon(sample[0], sample[1], o));
      if (insideOuter && !outerLoops.some((o) => loopsSimilar(o, loop)) && !secondaryInnerCandidates.some((s) => loopsSimilar(s, loop))) {
        secondaryInnerCandidates.push(loop);
      }
    }
  }

  // 2) 中间槽底 / 盲孔底（自带精确加工深度）
  const pocketContours: CadContour2D[] = [];
  midClusters.sort((a, b) => b.h - a.h); // 从浅到深
  for (const { h, cluster } of midClusters) {
    const depth = r2(Math.max(0.1, maxY - h));
    const loops = extractBoundaryLoops(cluster.tris, snapTol);
    for (const loop of loops) {
      if (outerLoops.some((o) => loopsSimilar(o, loop))) continue;
      const circle = detectCircle(loop);
      pocketContours.push({
        kind: circle ? 'blindHole' : 'pocket',
        closed: true,
        depth,
        circle,
        points: loop,
      });
    }
  }

  // 3) 归类顶面/底面的内部孔：已匹配槽底的跳过（避免重复双线），否则判通孔 / 盲孔
  const bottomTris = bottomCluster?.tris ?? [];
  for (const loop of secondaryInnerCandidates) {
    if (pocketContours.some((p) => loopsSimilar(p.points, loop))) continue;
    const sample = polygonInteriorSample(loop);
    const hasBottomFloor = bottomTris.length > 0 && pointCoveredByTris(sample[0], sample[1], bottomTris);
    const circle = detectCircle(loop);
    contours.push({
      kind: hasBottomFloor ? (circle ? 'blindHole' : 'pocket') : 'throughHole',
      closed: true,
      circle,
      points: loop,
    });
  }
  contours.push(...pocketContours);

  // 4) 兜底：曲面/异形件没有平顶底面时，把折边/边界边投影成二维线段，保证任意 3D 零件均可复制进 CAD
  if (contours.length === 0) {
    const fallbackSegs = extractProjectedFallbackEdges(meshes, align, scale, minX, maxZ);
    contours.push(...fallbackSegs);
  }

  return {
    length: r2(length),
    width: r2(width),
    thickness: r2(thickness),
    contours,
  };
}

function extractProjectedFallbackEdges(
  meshes: THREE.Mesh[],
  align: THREE.Matrix4,
  scale: number,
  minX: number,
  maxZ: number,
): CadContour2D[] {
  const mat = new THREE.Matrix4();
  const a = new THREE.Vector3();
  const b = new THREE.Vector3();
  const seen = new Set<string>();
  const out: CadContour2D[] = [];

  for (const m of meshes) {
    m.updateWorldMatrix(true, false);
    mat.multiplyMatrices(align, m.matrixWorld);
    const edges = createSharpEdgesGeometry(m.geometry, 25);
    const pos = edges.getAttribute('position');
    if (pos) {
      for (let i = 0; i + 1 < pos.count; i += 2) {
        a.fromBufferAttribute(pos, i).applyMatrix4(mat).multiplyScalar(scale);
        b.fromBufferAttribute(pos, i + 1).applyMatrix4(mat).multiplyScalar(scale);
        const x1 = r3(a.x - minX);
        const y1 = r3(maxZ - a.z);
        const x2 = r3(b.x - minX);
        const y2 = r3(maxZ - b.z);
        if (Math.hypot(x2 - x1, y2 - y1) < 0.05) continue;
        const k1 = `${Math.round(x1 * 10)},${Math.round(y1 * 10)}`;
        const k2 = `${Math.round(x2 * 10)},${Math.round(y2 * 10)}`;
        const key = k1 < k2 ? `${k1}|${k2}` : `${k2}|${k1}`;
        if (seen.has(key)) continue;
        seen.add(key);
        out.push({
          kind: 'open',
          closed: false,
          points: [
            [x1, y1],
            [x2, y2],
          ],
        });
      }
    }
    edges.dispose();
  }
  return out;
}

/**
 * 为多个零件分配干净的二维平铺坐标（mm，左下角从 (0, 0) 起，行间留出标注空隙）。
 */
export function layoutCadParts2D(parts: CadPart2D[], colGapMm?: number, rowGapMm?: number): CadPart2D[] {
  if (parts.length === 0) return [];
  if (parts.length === 1) {
    parts[0].x = 0;
    parts[0].y = 0;
    return parts;
  }

  const area = parts.reduce((s, p) => s + Math.max(1, p.length) * Math.max(1, p.width), 0);
  const maxW = Math.max(...parts.map((p) => p.length));
  const targetWidth = Math.max(maxW, Math.sqrt(area * 1.6) * 1.15);
  const colGap = colGapMm ?? Math.max(30, Math.min(120, Math.round(targetWidth * 0.025)));
  const rowGap = rowGapMm ?? Math.max(50, Math.min(180, Math.round(targetWidth * 0.045)));

  interface Row {
    items: CadPart2D[];
    height: number;
  }
  const rows: Row[] = [];
  let curRow: CadPart2D[] = [];
  let curX = 0;
  let curH = 0;

  for (const p of parts) {
    if (curRow.length && curX + p.length > targetWidth) {
      rows.push({ items: curRow, height: curH });
      curRow = [];
      curX = 0;
      curH = 0;
    }
    p.x = r2(curX);
    curRow.push(p);
    curX += p.length + colGap;
    curH = Math.max(curH, p.width);
  }
  if (curRow.length) rows.push({ items: curRow, height: curH });

  // 按阅读顺序：第 1 排（最大的板件）在最上方，整体左下角贴 (0, 0)
  let totalY = 0;
  for (let r = rows.length - 1; r >= 0; r--) {
    for (const p of rows[r].items) {
      p.y = r2(totalY);
    }
    totalY += rows[r].height + rowGap;
  }

  return parts;
}
