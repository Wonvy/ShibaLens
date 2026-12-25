/**
 * 零件分析：零件清单、零件平铺（以后还有板材排版）都从这里取数据。
 *
 * 对每个零件算出：
 * - 最小外接盒：长 ≥ 宽 ≥ 厚，和零件在装配里怎么摆没有关系（斜着放的板也能量准）
 * - 是不是板件：够薄，而且沿厚度方向是「上下两个大面 + 一圈侧面」的 2.5D 形状
 * - 复杂的一面：槽、盲孔这类加工特征的底面朝哪边，平铺时让这一面朝上
 * 再把尺寸、表面积、材质都一样的零件合并成一种（×n）。
 *
 * 计算都在世界坐标里做（只用到旋转不变的量），结果里的方向和中心存成零件局部坐标，
 * 所以零件被爆炸、平铺移动过以后，结果仍然可以用。
 */
import * as THREE from 'three';
import { boxOf, collectParts, forEachMesh } from './model';
import type { PartEntry, PartFeatureSide, PartGroup, PartKind, PartsReport } from './types';

/** 零件的外接盒（零件局部坐标），平铺、缩略图用它把零件摆正 */
export interface PartFrame {
  /** 外接盒中心 */
  center: THREE.Vector3;
  /** 长、宽、厚三个方向（零件局部坐标，变换到世界坐标后再归一化） */
  axes: [THREE.Vector3, THREE.Vector3, THREE.Vector3];
  /** 长 ≥ 宽 ≥ 厚（世界 / 模型单位） */
  size: [number, number, number];
  /** 1：厚度方向 axes[2] 那一面朝上；-1：反过来（复杂的一面朝上） */
  up: 1 | -1;
}

interface Analysis {
  obj: THREE.Object3D;
  frame: PartFrame;
  kind: PartKind;
  features: PartFeatureSide;
  area: number;
  volume: number;
  triangles: number;
  mirrored: boolean;
  materials: string[];
  name: string;
  nameKey?: string;
  /** SketchUp 组件定义名（同一个组件的各个实例名字可能不同） */
  definition?: string;
}

export interface PartsAnalysis {
  report: PartsReport;
  frames: Map<number, PartFrame>;
}

export interface AnalyzeOptions {
  /** 1 个模型单位是多少毫米（未知单位传 null）：用来排除太厚的「板」 */
  mmPerUnit: number | null;
  signal?: AbortSignal;
  onProgress?: (ratio: number) => void;
}

/** 超过这个厚度（毫米）就不算板件（常见板材最厚到 40～50 mm 的台面板） */
const MAX_BOARD_MM = 50;
/** 选外接盒方向时最多用多少个顶点（太多的话抽样；最后的尺寸仍按全部顶点算） */
const FRAME_SAMPLE = 60_000;

const nextFrame = () =>
  new Promise<void>((r) => (typeof requestAnimationFrame === 'function' ? requestAnimationFrame(() => r()) : setTimeout(r, 0)));

// ───────────────────────── 几何 ─────────────────────────

interface Soup {
  /** 世界坐标顶点 */
  pos: Float64Array;
  /** 三角形顶点索引（已按镜像修正绕向） */
  tris: Uint32Array;
  mirrored: boolean;
}

function gather(part: THREE.Object3D): Soup {
  const meshes: THREE.Mesh[] = [];
  forEachMesh(part, (m) => meshes.push(m));
  let vCount = 0;
  let tCount = 0;
  for (const m of meshes) {
    const p = m.geometry.getAttribute('position');
    if (!p) continue;
    vCount += p.count;
    tCount += m.geometry.index ? m.geometry.index.count : p.count;
  }
  const pos = new Float64Array(vCount * 3);
  const tris = new Uint32Array(tCount - (tCount % 3));
  let mirrored = false;
  let vo = 0;
  let to = 0;
  const v = new THREE.Vector3();
  for (const m of meshes) {
    const g = m.geometry;
    const p = g.getAttribute('position');
    if (!p) continue;
    m.updateWorldMatrix(true, false);
    const mat = m.matrixWorld;
    const flip = mat.determinant() < 0;
    if (flip) mirrored = true;
    for (let i = 0; i < p.count; i++) {
      v.fromBufferAttribute(p, i).applyMatrix4(mat);
      pos[(vo + i) * 3] = v.x;
      pos[(vo + i) * 3 + 1] = v.y;
      pos[(vo + i) * 3 + 2] = v.z;
    }
    const index = g.index;
    const n = index ? index.count : p.count;
    for (let i = 0; i + 2 < n; i += 3) {
      const a = index ? index.getX(i) : i;
      const b = index ? index.getX(i + 1) : i + 1;
      const c = index ? index.getX(i + 2) : i + 2;
      tris[to++] = vo + a;
      tris[to++] = vo + (flip ? c : b);
      tris[to++] = vo + (flip ? b : c);
    }
    vo += p.count;
  }
  return { pos, tris: dedupe(pos, tris.subarray(0, to)), mirrored };
}

/** 超过这个三角面数就不去重（太慢），面积、体积会偏大，但尺寸和分类不受影响 */
const MAX_DEDUPE_TRIS = 600_000;

/**
 * 去掉重复的三角形。SketchUp 的面是双面的，正面、反面各一份三角形（绕向相反、顶点相同），
 * 不去掉的话表面积翻倍、体积抵消成 0。保留先出现的那份（OpenSKP 先给正面）。
 */
function dedupe(pos: Float64Array, tris: Uint32Array): Uint32Array {
  const n = tris.length / 3;
  if (n > MAX_DEDUPE_TRIS) return tris;
  const key = (i: number) => `${pos[i * 3]},${pos[i * 3 + 1]},${pos[i * 3 + 2]}`;
  const seen = new Set<string>();
  const out = new Uint32Array(tris.length);
  let k = 0;
  for (let t = 0; t < tris.length; t += 3) {
    const tri = [key(tris[t]), key(tris[t + 1]), key(tris[t + 2])].sort().join('|');
    if (seen.has(tri)) continue;
    seen.add(tri);
    out[k++] = tris[t];
    out[k++] = tris[t + 1];
    out[k++] = tris[t + 2];
  }
  return k === tris.length ? tris : out.subarray(0, k);
}

/**
 * 槽底、盲孔底这类「内部的平面」从哪一面看得见：沿厚度方向往上 / 往下，没有被别的面挡住就是看得见。
 * 只看位置、不看三角形绕向，所以双面模型、法线反了的模型也能判断。
 * 挡光的只可能是不和厚度方向平行的面（大面、斜面），按二维投影分格加速。
 */
class Occluders {
  private readonly cells = new Map<number, number[]>();
  private readonly size: number;
  private readonly u0: number;
  private readonly v0: number;
  private readonly cu: number;
  private readonly cv: number;

  constructor(
    private readonly tri: Float64Array, // 每个三角形 9 个数：(u, v, h) × 3
    count: number,
    uRange: [number, number],
    vRange: [number, number],
  ) {
    this.size = Math.max(1, Math.min(96, Math.ceil(Math.sqrt(count / 4))));
    this.u0 = uRange[0];
    this.v0 = vRange[0];
    this.cu = Math.max(uRange[1] - uRange[0], 1e-12) / this.size;
    this.cv = Math.max(vRange[1] - vRange[0], 1e-12) / this.size;
    for (let t = 0; t < count; t++) {
      const o = t * 9;
      const [ia0, ia1] = this.cellRange(Math.min(tri[o], tri[o + 3], tri[o + 6]), Math.max(tri[o], tri[o + 3], tri[o + 6]), this.u0, this.cu);
      const [ib0, ib1] = this.cellRange(Math.min(tri[o + 1], tri[o + 4], tri[o + 7]), Math.max(tri[o + 1], tri[o + 4], tri[o + 7]), this.v0, this.cv);
      for (let i = ia0; i <= ia1; i++) {
        for (let j = ib0; j <= ib1; j++) {
          const c = i * this.size + j;
          const list = this.cells.get(c);
          if (list) list.push(t);
          else this.cells.set(c, [t]);
        }
      }
    }
  }

  private cellRange(min: number, max: number, origin: number, cell: number): [number, number] {
    const clamp = (x: number) => Math.max(0, Math.min(this.size - 1, x));
    return [clamp(Math.floor((min - origin) / cell)), clamp(Math.floor((max - origin) / cell))];
  }

  /** (u, v) 处沿厚度方向，高于 h + eps（dir = 1）或低于 h - eps（dir = -1）的地方有没有面 */
  blocked(u: number, v: number, h: number, dir: 1 | -1, eps: number): boolean {
    const i = Math.max(0, Math.min(this.size - 1, Math.floor((u - this.u0) / this.cu)));
    const j = Math.max(0, Math.min(this.size - 1, Math.floor((v - this.v0) / this.cv)));
    const list = this.cells.get(i * this.size + j);
    if (!list) return false;
    const t = this.tri;
    for (const k of list) {
      const o = k * 9;
      const x1 = t[o], y1 = t[o + 1], x2 = t[o + 3], y2 = t[o + 4], x3 = t[o + 6], y3 = t[o + 7];
      const det = (y2 - y3) * (x1 - x3) + (x3 - x2) * (y1 - y3);
      if (Math.abs(det) < 1e-18) continue;
      const a = ((y2 - y3) * (u - x3) + (x3 - x2) * (v - y3)) / det;
      const b = ((y3 - y1) * (u - x3) + (x1 - x3) * (v - y3)) / det;
      const c = 1 - a - b;
      const tol = -1e-9;
      if (a < tol || b < tol || c < tol) continue;
      const z = a * t[o + 2] + b * t[o + 5] + c * t[o + 8];
      if (dir > 0 ? z > h + eps : z < h - eps) return true;
    }
    return false;
  }
}

/** 二维凸包（Andrew 单调链），输入 [x0, y0, x1, y1, …] */
function hull2d(xy: Float64Array): Float64Array {
  const n = xy.length / 2;
  if (n < 3) return xy.slice();
  const order = new Uint32Array(n);
  for (let i = 0; i < n; i++) order[i] = i;
  order.sort((a, b) => xy[a * 2] - xy[b * 2] || xy[a * 2 + 1] - xy[b * 2 + 1]);
  const out: number[] = [];
  const cross = (o: number, a: number, b: number) =>
    (out[a * 2] - out[o * 2]) * (xy[b * 2 + 1] - out[o * 2 + 1]) - (out[a * 2 + 1] - out[o * 2 + 1]) * (xy[b * 2] - out[o * 2]);
  const build = (indices: Iterable<number>) => {
    const start = out.length / 2;
    for (const i of indices) {
      while (out.length / 2 >= start + 2) {
        const k = out.length / 2;
        if (cross(k - 2, k - 1, i) > 0) break;
        out.length -= 2;
      }
      out.push(xy[i * 2], xy[i * 2 + 1]);
    }
    out.length -= 2; // 终点就是另一条链的起点
  };
  build(order);
  build(
    (function* () {
      for (let i = n - 1; i >= 0; i--) yield order[i];
    })(),
  );
  return Float64Array.from(out);
}

/** 凸包的最小面积外接矩形：返回矩形一条边的方向角 */
function minAreaRectAngle(hull: Float64Array): number {
  const n = hull.length / 2;
  if (n < 2) return 0;
  // 边太多（圆形截面）时隔几条边试一次，结果差别很小
  const step = Math.max(1, Math.floor(n / 1500));
  let best = Infinity;
  let bestAngle = 0;
  for (let i = 0; i < n; i += step) {
    const j = (i + 1) % n;
    const dx = hull[j * 2] - hull[i * 2];
    const dy = hull[j * 2 + 1] - hull[i * 2 + 1];
    const len = Math.hypot(dx, dy);
    if (len < 1e-12) continue;
    const ux = dx / len;
    const uy = dy / len;
    let minU = Infinity;
    let maxU = -Infinity;
    let minV = Infinity;
    let maxV = -Infinity;
    for (let k = 0; k < n; k++) {
      const x = hull[k * 2];
      const y = hull[k * 2 + 1];
      const pu = x * ux + y * uy;
      const pv = -x * uy + y * ux;
      if (pu < minU) minU = pu;
      if (pu > maxU) maxU = pu;
      if (pv < minV) minV = pv;
      if (pv > maxV) maxV = pv;
    }
    const area = (maxU - minU) * (maxV - minV);
    if (area < best) {
      best = area;
      bestAngle = Math.atan2(uy, ux);
    }
  }
  return bestAngle;
}

function perpendicularBasis(a: THREE.Vector3): [THREE.Vector3, THREE.Vector3] {
  const u = new THREE.Vector3().crossVectors(a, Math.abs(a.x) < 0.9 ? new THREE.Vector3(1, 0, 0) : new THREE.Vector3(0, 1, 0)).normalize();
  const v = new THREE.Vector3().crossVectors(a, u).normalize();
  return [u, v];
}

function extent(pos: Float64Array, axis: THREE.Vector3, stride = 1): [number, number] {
  let min = Infinity;
  let max = -Infinity;
  for (let i = 0; i < pos.length; i += 3 * stride) {
    const d = pos[i] * axis.x + pos[i + 1] * axis.y + pos[i + 2] * axis.z;
    if (d < min) min = d;
    if (d > max) max = d;
  }
  return [min, max];
}

/**
 * 最小外接盒：候选方向是面积最大的几个平面的法线（板件的大面）和坐标轴，
 * 每个候选方向在垂直平面里求最小面积矩形，取体积最小的那个。
 */
function orientedBox(soup: Soup): { axes: THREE.Vector3[]; min: number[]; max: number[] } {
  const { pos, tris } = soup;
  // 法线按方向分桶（正反算同一个方向），累计面积
  const buckets = new Map<string, { n: THREE.Vector3; area: number }>();
  const a = new THREE.Vector3();
  const b = new THREE.Vector3();
  const c = new THREE.Vector3();
  for (let t = 0; t < tris.length; t += 3) {
    a.fromArray(pos, tris[t] * 3);
    b.fromArray(pos, tris[t + 1] * 3).sub(a);
    c.fromArray(pos, tris[t + 2] * 3).sub(a);
    const n = b.cross(c);
    const len = n.length();
    if (len < 1e-20) continue;
    n.divideScalar(len);
    const qx = Math.round(n.x * 50);
    const qy = Math.round(n.y * 50);
    const qz = Math.round(n.z * 50);
    const k1 = `${qx},${qy},${qz}`;
    const k2 = `${-qx},${-qy},${-qz}`;
    const key = k1 < k2 ? k1 : k2;
    const sign = key === k1 ? 1 : -1;
    let e = buckets.get(key);
    if (!e) {
      e = { n: new THREE.Vector3(), area: 0 };
      buckets.set(key, e);
    }
    e.n.addScaledVector(n, (sign * len) / 2);
    e.area += len / 2;
  }
  const candidates: THREE.Vector3[] = [];
  const addCandidate = (v: THREE.Vector3) => {
    if (v.lengthSq() < 1e-20) return;
    const d = v.clone().normalize();
    if (candidates.some((c2) => Math.abs(c2.dot(d)) > 0.9998)) return;
    candidates.push(d);
  };
  [...buckets.values()]
    .sort((x, y) => y.area - x.area)
    .slice(0, 3)
    .forEach((e) => addCandidate(e.n));
  addCandidate(new THREE.Vector3(0, 1, 0));
  addCandidate(new THREE.Vector3(1, 0, 0));
  addCandidate(new THREE.Vector3(0, 0, 1));

  const vCount = pos.length / 3;
  const stride = Math.max(1, Math.ceil(vCount / FRAME_SAMPLE));
  const sampleCount = Math.ceil(vCount / stride);
  const xy = new Float64Array(sampleCount * 2);
  let best: { axes: THREE.Vector3[]; volume: number } | null = null;
  for (const axis of candidates) {
    const [u, v] = perpendicularBasis(axis);
    for (let i = 0, k = 0; i < vCount; i += stride, k++) {
      const x = pos[i * 3];
      const y = pos[i * 3 + 1];
      const z = pos[i * 3 + 2];
      xy[k * 2] = x * u.x + y * u.y + z * u.z;
      xy[k * 2 + 1] = x * v.x + y * v.y + z * v.z;
    }
    const angle = minAreaRectAngle(hull2d(xy));
    const d1 = u.clone().multiplyScalar(Math.cos(angle)).addScaledVector(v, Math.sin(angle)).normalize();
    const d2 = new THREE.Vector3().crossVectors(axis, d1).normalize();
    const axes = [d1, d2, axis];
    let volume = 1;
    for (const ax of axes) {
      const [lo, hi] = extent(pos, ax, stride);
      volume *= Math.max(hi - lo, 1e-12);
    }
    // 体积差不多时优先面积大的平面法线（排在前面的候选），板件的方向更稳定
    if (!best || volume < best.volume * 0.999) best = { axes, volume };
  }
  const axes = best ? best.axes : [new THREE.Vector3(1, 0, 0), new THREE.Vector3(0, 1, 0), new THREE.Vector3(0, 0, 1)];
  const ranges = axes.map((ax) => extent(pos, ax));
  return { axes, min: ranges.map((r) => r[0]), max: ranges.map((r) => r[1]) };
}

/**
 * 导出软件自动生成的「材质」名，其实只是对象显示颜色，不代表真实板材：
 * 3ds Max 的 wire_xxxxxxxxx（每个对象随机线框色）、Material #12、默认材质等。
 * 这些名字不参与相同零件的合并判断，也不在清单里显示。
 */
export function isAutoMaterialName(name: string): boolean {
  const n = name.trim();
  return (
    !n ||
    /^wire_\d{6,}$/i.test(n) ||
    /^material(\s*#?\s*\d+)?$/i.test(n) ||
    /^(default|defaultmaterial|default_material|none|null|initialshadinggroup|lambert\d*)$/i.test(n)
  );
}

function materialNames(part: THREE.Object3D): string[] {
  const names = new Set<string>();
  forEachMesh(part, (m) => {
    // 从材质库指定的材质：用材质库里的名字（内置材质是 i18n key，界面负责翻译）
    const def = m.userData.slMaterialDef as { id: string; name?: string; nameKey?: string } | undefined;
    if (def) {
      names.add(def.name || def.nameKey || def.id);
      return;
    }
    const orig = (m.userData.slOrig ?? m.material) as THREE.Material | THREE.Material[];
    for (const mat of Array.isArray(orig) ? orig : [orig]) if (mat?.name && !isAutoMaterialName(mat.name)) names.add(mat.name);
  });
  return [...names];
}

function analyzePart(part: THREE.Object3D, mmPerUnit: number | null): Analysis | null {
  const soup = gather(part);
  if (soup.tris.length < 3) return null;
  const box = orientedBox(soup);
  // 按尺寸从大到小排：长、宽、厚
  const order = [0, 1, 2].sort((i, j) => box.max[j] - box.min[j] - (box.max[i] - box.min[i]));
  const axes = order.map((i) => box.axes[i]);
  const mins = order.map((i) => box.min[i]);
  const maxs = order.map((i) => box.max[i]);
  const size = order.map((i) => box.max[i] - box.min[i]) as [number, number, number];
  const [L, W, T] = size;
  const thick = axes[2];
  const tMin = mins[2];
  const tMax = maxs[2];
  const eps = Math.max(T * 0.02, (L + W + T) * 1e-7);

  // 面分类：大面（法线沿厚度方向）、侧面（垂直于厚度方向）、斜面
  let cap = 0;
  let slanted = 0;
  let total = 0;
  let volume = 0;
  const { pos, tris } = soup;
  const p0 = new THREE.Vector3();
  const p1 = new THREE.Vector3();
  const p2 = new THREE.Vector3();
  const e1 = new THREE.Vector3();
  const e2 = new THREE.Vector3();
  const [uAxis, vAxis] = axes;
  // 不和厚度方向平行的面（会挡住视线），存成 (u, v, h) 坐标
  const occ = new Float64Array(tris.length * 3);
  let occCount = 0;
  /** 内部平面（不在顶面、底面上的大面）：三角形序号、面积、重心 */
  const inner: { u: number; v: number; h: number; area: number }[] = [];
  for (let t = 0; t < tris.length; t += 3) {
    p0.fromArray(pos, tris[t] * 3);
    p1.fromArray(pos, tris[t + 1] * 3);
    p2.fromArray(pos, tris[t + 2] * 3);
    volume += p0.dot(e1.crossVectors(p1, p2)) / 6;
    e1.subVectors(p1, p0);
    e2.subVectors(p2, p0);
    const n = e1.cross(e2);
    const len = n.length();
    if (len < 1e-20) continue;
    const area = len / 2;
    total += area;
    const d = Math.abs(n.dot(thick) / len);
    if (d > 0.1) {
      const o = occCount++ * 9;
      for (const [k, p] of [p0, p1, p2].entries()) {
        occ[o + k * 3] = p.dot(uAxis);
        occ[o + k * 3 + 1] = p.dot(vAxis);
        occ[o + k * 3 + 2] = p.dot(thick);
      }
    }
    if (d > 0.985) {
      cap += area;
      const h = (p0.dot(thick) + p1.dot(thick) + p2.dot(thick)) / 3;
      if (h > tMin + eps && h < tMax - eps) {
        const o = (occCount - 1) * 9;
        inner.push({ u: (occ[o] + occ[o + 3] + occ[o + 6]) / 3, v: (occ[o + 1] + occ[o + 4] + occ[o + 7]) / 3, h, area });
      }
    } else if (d > 0.1) {
      slanted += area;
    }
  }

  // 槽底、盲孔底、台阶面：从上面看得见算正面的加工，从下面看得见算背面的
  let topFeature = 0;
  let bottomFeature = 0;
  if (inner.length) {
    const index = new Occluders(occ, occCount, [mins[0], maxs[0]], [mins[1], maxs[1]]);
    for (const f of inner) {
      const openUp = !index.blocked(f.u, f.v, f.h, 1, eps * 0.5);
      const openDown = !index.blocked(f.u, f.v, f.h, -1, eps * 0.5);
      // 两边都看得见（悬空的薄片）或都看不见（内部空腔）的不算
      if (openUp && !openDown) topFeature += f.area;
      if (openDown && !openUp) bottomFeature += f.area;
    }
  }

  const thinEnough = T > 0 && T <= W * 0.5 && (mmPerUnit === null || T * mmPerUnit <= MAX_BOARD_MM);
  const prismatic = slanted <= total * 0.08 && cap >= L * W * 0.6;
  const kind: PartKind = thinEnough && prismatic ? 'board' : 'other';

  // 复杂的一面朝上；两面一样（或都没有特征）时保持模型里原来朝上的那一面
  const noise = L * W * 1e-6;
  let up: 1 | -1;
  if (topFeature > bottomFeature + noise) up = 1;
  else if (bottomFeature > topFeature + noise) up = -1;
  else up = thick.y >= 0 ? 1 : -1;
  const hasTop = (up === 1 ? topFeature : bottomFeature) > noise;
  const hasBottom = (up === 1 ? bottomFeature : topFeature) > noise;
  const features: PartFeatureSide = hasTop && hasBottom ? 'both' : hasTop ? 'top' : 'none';

  // 中心和方向存成零件局部坐标
  part.updateWorldMatrix(true, false);
  const inv = part.matrixWorld.clone().invert();
  const centerWorld = new THREE.Vector3();
  for (let i = 0; i < 3; i++) centerWorld.addScaledVector(axes[i], (mins[i] + maxs[i]) / 2);
  const invLinear = new THREE.Matrix3().setFromMatrix4(inv);
  const frame: PartFrame = {
    center: centerWorld.applyMatrix4(inv),
    axes: axes.map((ax) => ax.clone().applyMatrix3(invLinear)) as PartFrame['axes'],
    size,
    up,
  };

  return {
    obj: part,
    frame,
    kind,
    features,
    area: total,
    volume: Math.abs(volume),
    triangles: tris.length / 3,
    mirrored: soup.mirrored,
    materials: materialNames(part),
    name: part.name,
    definition: (part.userData.slProps as Record<string, string> | undefined)?.['@definition'],
    nameKey: part.userData.slNameKey as string | undefined,
  };
}

// ───────────────────────── 合并相同零件 ─────────────────────────

/**
 * 一种零件的名称：成员名字都一样就用它；不一样时优先用共同的组件定义名（例如 Left side / Right side → Side panel），
 * 再试去掉末尾编号、左右之后是否相同（Leg 1、Leg 2 → Leg；左侧板、右侧板 → 侧板），都不行就用出现最多的名字。
 */
function commonName(names: string[], members: Analysis[]): string {
  if (names.length <= 1) return names[0] ?? '';
  const defs = new Set(members.map((m) => m.definition ?? ''));
  const def = defs.size === 1 ? [...defs][0] : '';
  if (def) return def;
  const strip = (n: string) =>
    n
      .replace(/[\s_#-]*\d+$/, '')
      .replace(/\b(left|right)\b|[左右]/gi, ' ')
      .replace(/[\s_-]+/g, ' ')
      .trim();
  const stripped = new Set(names.map(strip));
  if (stripped.size === 1) {
    const base = [...stripped][0];
    if (base) return base[0].toUpperCase() + base.slice(1);
  }
  return names[0];
}

/** 0 → A，25 → Z，26 → AA */
export function groupCode(i: number): string {
  let s = '';
  let n = i + 1;
  while (n > 0) {
    const r = (n - 1) % 26;
    s = String.fromCharCode(65 + r) + s;
    n = Math.floor((n - 1) / 26);
  }
  return s;
}

function buildReport(list: Analysis[], tol: number): PartsReport {
  interface Bucket {
    kind: PartKind;
    size: [number, number, number];
    area: number;
    materialKey: string;
    members: Analysis[];
  }
  const buckets: Bucket[] = [];
  const index = new Map<number, Bucket[]>();
  const cell = tol * 8;
  for (const a of list) {
    const materialKey = [...a.materials].sort().join('|');
    const key = Math.round(a.frame.size[0] / cell);
    let found: Bucket | undefined;
    for (let k = key - 1; k <= key + 1 && !found; k++) {
      found = index.get(k)?.find(
        (g) =>
          g.kind === a.kind &&
          g.materialKey === materialKey &&
          g.size.every((s, i) => Math.abs(s - a.frame.size[i]) <= Math.max(tol, s * 1e-3)) &&
          Math.abs(g.area - a.area) <= Math.max(g.area * 1e-3, tol * tol),
      );
    }
    if (found) {
      found.members.push(a);
      continue;
    }
    const g: Bucket = { kind: a.kind, size: a.frame.size, area: a.area, materialKey, members: [a] };
    buckets.push(g);
    const list2 = index.get(key);
    if (list2) list2.push(g);
    else index.set(key, [g]);
  }

  // 板件在前（厚的在前，同厚度按面积从大到小），其他零件按体积从大到小
  buckets.sort((x, y) => {
    if (x.kind !== y.kind) return x.kind === 'board' ? -1 : 1;
    if (x.kind === 'board') {
      if (Math.abs(x.size[2] - y.size[2]) > tol) return y.size[2] - x.size[2];
      return y.size[0] * y.size[1] - x.size[0] * x.size[1];
    }
    return y.size[0] * y.size[1] * y.size[2] - x.size[0] * x.size[1] * x.size[2];
  });

  const groups: PartGroup[] = [];
  const parts: PartEntry[] = [];
  buckets.forEach((b, gi) => {
    const code = groupCode(gi);
    const counts = new Map<string, number>();
    for (const m of b.members) if (m.name) counts.set(m.name, (counts.get(m.name) ?? 0) + 1);
    const names = [...counts.entries()].sort((x, y) => y[1] - x[1]).map(([n]) => n);
    const first = b.members[0];
    const features: PartFeatureSide = b.members.some((m) => m.features === 'both')
      ? 'both'
      : b.members.some((m) => m.features === 'top')
        ? 'top'
        : 'none';
    groups.push({
      index: gi,
      code,
      name: commonName(names, b.members),
      nameKey: names.length ? undefined : (first.nameKey ?? 'tree.unnamedPart'),
      names,
      ids: b.members.map((m) => m.obj.id),
      kind: b.kind,
      size: b.size,
      features,
      materials: first.materials,
      area: first.area,
      volume: first.volume,
      triangles: first.triangles,
    });
    b.members.forEach((m, k) => {
      parts.push({
        id: m.obj.id,
        name: m.name,
        nameKey: m.nameKey,
        group: gi,
        code: b.members.length > 1 ? `${code}${k + 1}` : code,
        mirrored: m.mirrored,
      });
    });
  });
  return { groups, parts };
}

/**
 * 分析模型里的所有零件。分批计算，每一帧让出主线程，几千个零件也不会卡住界面。
 */
export async function analyzeParts(root: THREE.Object3D, options: AnalyzeOptions): Promise<PartsAnalysis> {
  root.updateMatrixWorld(true);
  const parts = collectParts(root);
  const list: Analysis[] = [];
  let last = performance.now();
  for (let i = 0; i < parts.length; i++) {
    if (options.signal?.aborted) throw new DOMException('Aborted', 'AbortError');
    const a = analyzePart(parts[i], options.mmPerUnit);
    if (a) list.push(a);
    if (performance.now() - last > 24) {
      options.onProgress?.((i + 1) / parts.length);
      await nextFrame();
      last = performance.now();
    }
  }
  if (options.signal?.aborted) throw new DOMException('Aborted', 'AbortError');
  const diag = boxOf(root).getSize(new THREE.Vector3()).length();
  const report = buildReport(list, Math.max(diag * 1e-4, 1e-9));
  const frames = new Map<number, PartFrame>();
  for (const a of list) frames.set(a.obj.id, a.frame);
  return { report, frames };
}

// ───────────────────────── 摆正 ─────────────────────────

/**
 * 把零件「摆正」的变换（世界坐标）：外接盒中心移到原点，长边沿 X、复杂的一面朝上（+Y）、宽沿 Z。
 * 返回的矩阵左乘零件当前的 matrixWorld 即可。
 */
export function alignMatrix(obj: THREE.Object3D, frame: PartFrame): THREE.Matrix4 {
  obj.updateWorldMatrix(true, false);
  const m = obj.matrixWorld;
  const center = frame.center.clone().applyMatrix4(m);
  const ex = frame.axes[0].clone().transformDirection(m);
  const ey = frame.axes[2].clone().transformDirection(m).multiplyScalar(frame.up);
  const ez = new THREE.Vector3().crossVectors(ex, ey).normalize();
  ex.crossVectors(ey, ez).normalize();
  // 基矩阵的列是 ex、ey、ez（单位正交、右手系）；它的转置把这三个方向转到 X、Y、Z
  const rot = new THREE.Matrix4().makeBasis(ex, ey, ez).transpose();
  return rot.multiply(new THREE.Matrix4().makeTranslation(-center.x, -center.y, -center.z));
}
