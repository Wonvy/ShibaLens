/**
 * 矢量线稿：把当前视角下「看得见的线」算成二维折线，用来导出 SVG / PDF。
 *
 * 线的来源（都是三维线段）：
 * - 轮廓线：相邻两个三角形一个朝向相机、一个背向相机的边（圆柱、球的外轮廓，随视角变化）
 * - 折边：相邻面夹角超过阈值的边，以及开放网格的边界
 * - 相切边：STEP / IGES 里 B-rep 面之间的光滑分界线（加载时已经算好）
 * - 图纸线：DXF / DWG 的线段
 *
 * 消隐：先把模型的深度渲染到浮点缓冲区读回来，再沿每条线段逐像素比较深度，只保留没被挡住的部分。
 */
import * as THREE from 'three';
import { forEachMesh, forEachRenderable, isLineObject } from './model';
import { OUTLINE_LAYER } from './outline';

export type LineKind = 'silhouette' | 'crease' | 'tangent' | 'line';

export interface LineArtPath {
  kind: LineKind;
  /** 图纸线自己的颜色（#rrggbb）；没有就用墨色 */
  color?: string;
  /** 折线点 [x0, y0, x1, y1, …]，单位是 CSS 像素，原点在视图左上角 */
  points: number[];
}

export interface LineArtView {
  /** 视图在整张图里的位置和大小（CSS 像素） */
  x: number;
  y: number;
  width: number;
  height: number;
  paths: LineArtPath[];
}

export interface LineArt {
  width: number;
  height: number;
  views: LineArtView[];
}

export interface LineArtOptions {
  /** 采样精度：每个 CSS 像素对应几个深度像素 */
  scale?: number;
  tangentEdges?: boolean;
  /** 跟随主题变色的图纸线用什么颜色 */
  autoLineColor?: string;
}

const CREASE_COS = Math.cos(THREE.MathUtils.degToRad(25));
/** 超过这个三角面数的网格不算轮廓线（太慢），只保留折边 */
const MAX_SILHOUETTE_TRIS = 1_500_000;

// ───────────────────────── 网格的边（按几何体缓存） ─────────────────────────

interface EdgeData {
  /** 每条边 12 个数：a(3) b(3) n1(3) n2(3)；边界边的 n2 是 NaN */
  data: Float32Array;
  /** 1 = 折边或边界（不管朝向都要画） */
  crease: Uint8Array;
  count: number;
}

const edgeCache = new WeakMap<THREE.BufferGeometry, EdgeData>();

function edgeDataOf(geometry: THREE.BufferGeometry): EdgeData | null {
  const cached = edgeCache.get(geometry);
  if (cached) return cached;
  const pos = geometry.getAttribute('position') as THREE.BufferAttribute | undefined;
  if (!pos) return null;
  const index = geometry.getIndex();
  const triCount = index ? index.count / 3 : pos.count / 3;
  if (triCount > MAX_SILHOUETTE_TRIS) return null;
  const vi = (i: number) => (index ? index.getX(i) : i);

  // 按位置合并顶点（同一位置的顶点常常因为法线 / UV 不同被拆开）
  if (!geometry.boundingBox) geometry.computeBoundingBox();
  const size = geometry.boundingBox!.getSize(new THREE.Vector3()).length();
  const tol = Math.max(size * 1e-6, 1e-9);
  const ids = new Map<string, number>();
  const weld = new Uint32Array(pos.count);
  for (let v = 0; v < pos.count; v++) {
    const key = `${Math.round(pos.getX(v) / tol)},${Math.round(pos.getY(v) / tol)},${Math.round(pos.getZ(v) / tol)}`;
    let id = ids.get(key);
    if (id === undefined) {
      id = ids.size;
      ids.set(key, id);
    }
    weld[v] = id;
  }
  const n = ids.size;

  const normals = new Float32Array(triCount * 3);
  const a = new THREE.Vector3();
  const b = new THREE.Vector3();
  const c = new THREE.Vector3();
  for (let t = 0; t < triCount; t++) {
    a.fromBufferAttribute(pos, vi(t * 3));
    b.fromBufferAttribute(pos, vi(t * 3 + 1));
    c.fromBufferAttribute(pos, vi(t * 3 + 2));
    c.sub(b);
    a.sub(b);
    c.cross(a);
    const len = c.length();
    if (len > 0) c.divideScalar(len);
    normals[t * 3] = c.x;
    normals[t * 3 + 1] = c.y;
    normals[t * 3 + 2] = c.z;
  }

  // 每条边：第一次出现记下三角形和端点；第二次出现配成一对
  const first = new Map<number, number>();
  const out: number[] = [];
  const crease: number[] = [];
  const push = (ia: number, ib: number, t1: number, t2: number) => {
    out.push(pos.getX(ia), pos.getY(ia), pos.getZ(ia), pos.getX(ib), pos.getY(ib), pos.getZ(ib));
    out.push(normals[t1 * 3], normals[t1 * 3 + 1], normals[t1 * 3 + 2]);
    if (t2 < 0) {
      out.push(NaN, NaN, NaN);
      crease.push(1);
    } else {
      out.push(normals[t2 * 3], normals[t2 * 3 + 1], normals[t2 * 3 + 2]);
      const dot = normals[t1 * 3] * normals[t2 * 3] + normals[t1 * 3 + 1] * normals[t2 * 3 + 1] + normals[t1 * 3 + 2] * normals[t2 * 3 + 2];
      crease.push(dot <= CREASE_COS ? 1 : 0);
    }
  };
  // 记下第一次出现时的顶点（原始下标），边界边要用
  const firstVerts = new Map<number, [number, number]>();
  for (let t = 0; t < triCount; t++) {
    for (let k = 0; k < 3; k++) {
      const ia = vi(t * 3 + k);
      const ib = vi(t * 3 + ((k + 1) % 3));
      const wa = weld[ia];
      const wb = weld[ib];
      if (wa === wb) continue;
      const key = wa < wb ? wa * n + wb : wb * n + wa;
      const prev = first.get(key);
      if (prev === undefined) {
        first.set(key, t);
        firstVerts.set(key, [ia, ib]);
      } else if (prev >= 0) {
        first.set(key, -1);
        push(ia, ib, prev, t);
      }
    }
  }
  for (const [key, t] of first) {
    if (t < 0) continue;
    const [ia, ib] = firstVerts.get(key)!;
    push(ia, ib, t, -1);
  }
  const result: EdgeData = { data: Float32Array.from(out), crease: Uint8Array.from(crease), count: crease.length };
  edgeCache.set(geometry, result);
  return result;
}

// ───────────────────────── 深度缓冲 ─────────────────────────

const depthMaterial = new THREE.ShaderMaterial({
  side: THREE.DoubleSide,
  vertexShader: /* glsl */ `
    varying float vDepth;
    void main() {
      vec4 p = vec4(position, 1.0);
      #ifdef USE_INSTANCING
        p = instanceMatrix * p;
      #endif
      vec4 mv = modelViewMatrix * p;
      vDepth = -mv.z;
      gl_Position = projectionMatrix * mv;
    }`,
  fragmentShader: /* glsl */ `
    varying float vDepth;
    void main() {
      gl_FragColor = vec4(vDepth, 0.0, 0.0, 1.0);
    }`,
});

function renderDepth(renderer: THREE.WebGLRenderer, scene: THREE.Scene, camera: THREE.Camera, w: number, h: number): Float32Array {
  const target = new THREE.WebGLRenderTarget(w, h, { type: THREE.FloatType, minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter, depthBuffer: true });
  const prevTarget = renderer.getRenderTarget();
  const prevOverride = scene.overrideMaterial;
  const prevBackground = scene.background;
  const prevMask = camera.layers.mask;
  const prevColor = renderer.getClearColor(new THREE.Color());
  const prevAlpha = renderer.getClearAlpha();
  try {
    scene.overrideMaterial = depthMaterial;
    scene.background = null;
    camera.layers.set(OUTLINE_LAYER);
    renderer.setRenderTarget(target);
    renderer.setClearColor(0x000000, 0);
    renderer.clear();
    renderer.render(scene, camera);
    const buf = new Float32Array(w * h * 4);
    renderer.readRenderTargetPixels(target, 0, 0, w, h, buf);
    return buf;
  } finally {
    scene.overrideMaterial = prevOverride;
    scene.background = prevBackground;
    camera.layers.mask = prevMask;
    renderer.setClearColor(prevColor, prevAlpha);
    renderer.setRenderTarget(prevTarget);
    target.dispose();
  }
}

// ───────────────────────── 提取 ─────────────────────────

/** 把多段短线按端点连成折线，文件更小，转角也更圆滑 */
function chain(pieces: number[][]): number[][] {
  const key = (x: number, y: number) => `${Math.round(x * 20)},${Math.round(y * 20)}`;
  const ends = new Map<string, number[]>();
  pieces.forEach((p, i) => {
    for (const k of [key(p[0], p[1]), key(p[2], p[3])]) {
      const list = ends.get(k);
      if (list) list.push(i);
      else ends.set(k, [i]);
    }
  });
  const used = new Uint8Array(pieces.length);
  const take = (k: string): number[] | null => {
    for (const i of ends.get(k) ?? []) {
      if (used[i]) continue;
      used[i] = 1;
      const p = pieces[i];
      return key(p[0], p[1]) === k ? [p[2], p[3]] : [p[0], p[1]];
    }
    return null;
  };
  const out: number[][] = [];
  for (let i = 0; i < pieces.length; i++) {
    if (used[i]) continue;
    used[i] = 1;
    const p = pieces[i];
    const line = [p[0], p[1], p[2], p[3]];
    // 先往尾部接
    let next: number[] | null;
    while ((next = take(key(line[line.length - 2], line[line.length - 1])))) line.push(next[0], next[1]);
    // 再往头部接（找到的点是从头往外排的，最后倒过来放到前面）
    const head: number[] = [];
    let hx = line[0];
    let hy = line[1];
    while ((next = take(key(hx, hy)))) {
      head.push(next[0], next[1]);
      hx = next[0];
      hy = next[1];
    }
    const full: number[] = [];
    for (let j = head.length - 2; j >= 0; j -= 2) full.push(head[j], head[j + 1]);
    full.push(...line);
    out.push(simplify(full));
  }
  return out;
}

/** 去掉几乎共线的中间点 */
function simplify(points: number[]): number[] {
  if (points.length <= 4) return points;
  const out = [points[0], points[1]];
  for (let i = 2; i < points.length - 2; i += 2) {
    const ax = out[out.length - 2], ay = out[out.length - 1];
    const bx = points[i], by = points[i + 1];
    const cx = points[i + 2], cy = points[i + 3];
    const cross = Math.abs((bx - ax) * (cy - ay) - (by - ay) * (cx - ax));
    const len = Math.hypot(cx - ax, cy - ay);
    if (len > 0 && cross / len < 0.04) continue;
    out.push(bx, by);
  }
  out.push(points[points.length - 2], points[points.length - 1]);
  return out;
}

const round = (v: number) => Math.round(v * 100) / 100;

/**
 * 从一个相机提取可见线。width / height 是视图的 CSS 尺寸；相机的宽高比必须已经和它一致。
 */
export function extractLineArt(
  renderer: THREE.WebGLRenderer,
  scene: THREE.Scene,
  model: THREE.Object3D,
  camera: THREE.PerspectiveCamera | THREE.OrthographicCamera,
  width: number,
  height: number,
  options: LineArtOptions = {},
): LineArtPath[] {
  const scale = options.scale ?? 2;
  const maxSize = renderer.capabilities.maxTextureSize;
  const s = Math.min(scale, maxSize / Math.max(width, height));
  const w = Math.max(1, Math.round(width * s));
  const h = Math.max(1, Math.round(height * s));
  camera.updateMatrixWorld();
  scene.updateMatrixWorld();
  const depth = renderDepth(renderer, scene, camera, w, h);

  const ortho = (camera as THREE.OrthographicCamera).isOrthographicCamera === true;
  const view = camera.matrixWorldInverse;
  const proj = camera.projectionMatrix.elements;
  const near = camera.near;
  // 每个深度像素对应的世界尺寸（透视时再乘以深度）
  const pixelWorld = ortho
    ? ((camera as THREE.OrthographicCamera).top - (camera as THREE.OrthographicCamera).bottom) / (camera as THREE.OrthographicCamera).zoom / h
    : (2 * Math.tan(THREE.MathUtils.degToRad((camera as THREE.PerspectiveCamera).fov) / 2)) / (camera as THREE.PerspectiveCamera).zoom / h;

  /** 深度缓冲里 (px, py) 周围 3×3 最远的深度；没有几何体是无穷远 */
  const farthest = (px: number, py: number): number => {
    let m = -Infinity;
    for (let dy = -1; dy <= 1; dy++) {
      const y = py + dy;
      if (y < 0 || y >= h) continue;
      const row = (h - 1 - y) * w;
      for (let dx = -1; dx <= 1; dx++) {
        const x = px + dx;
        if (x < 0 || x >= w) continue;
        const i = (row + x) * 4;
        const d = depth[i + 3] > 0.5 ? depth[i] : Infinity;
        if (d > m) m = d;
      }
    }
    return m;
  };

  const buckets = new Map<string, { kind: LineKind; color?: string; pieces: number[][] }>();
  const bucketOf = (kind: LineKind, color?: string) => {
    const k = `${kind}|${color ?? ''}`;
    let b = buckets.get(k);
    if (!b) {
      b = { kind, color, pieces: [] };
      buckets.set(k, b);
    }
    return b.pieces;
  };

  const va = new THREE.Vector3();
  const vb = new THREE.Vector3();
  /** 视图空间的点 → 深度像素坐标 */
  const toScreen = (x: number, y: number, z: number, out: number[]) => {
    const cw = proj[3] * x + proj[7] * y + proj[11] * z + proj[15];
    const nx = (proj[0] * x + proj[4] * y + proj[8] * z + proj[12]) / cw;
    const ny = (proj[1] * x + proj[5] * y + proj[9] * z + proj[13]) / cw;
    out[0] = ((nx + 1) / 2) * w;
    out[1] = ((1 - ny) / 2) * h;
  };
  const sa = [0, 0];
  const sb = [0, 0];
  const sp = [0, 0];

  /** 世界坐标的一条线段：按像素采样，保留可见部分 */
  const addSegment = (a: THREE.Vector3, b: THREE.Vector3, pieces: number[][]) => {
    va.copy(a).applyMatrix4(view);
    vb.copy(b).applyMatrix4(view);
    // 裁掉相机后面的部分（视图空间 z 必须小于 -near）
    const zc = -near * 1.0001;
    if (!ortho) {
      if (va.z > zc && vb.z > zc) return;
      if (va.z > zc) va.lerp(vb, (va.z - zc) / (va.z - vb.z));
      else if (vb.z > zc) vb.lerp(va, (vb.z - zc) / (vb.z - va.z));
    }
    toScreen(va.x, va.y, va.z, sa);
    toScreen(vb.x, vb.y, vb.z, sb);
    if ((sa[0] < 0 && sb[0] < 0) || (sa[0] > w && sb[0] > w) || (sa[1] < 0 && sb[1] < 0) || (sa[1] > h && sb[1] > h)) return;
    const len = Math.hypot(sb[0] - sa[0], sb[1] - sa[1]);
    const steps = Math.max(1, Math.ceil(len / 0.75));
    let runStart = -1;
    let lastVisible = -1;
    for (let i = 0; i <= steps; i++) {
      const t = i / steps;
      const x = va.x + (vb.x - va.x) * t;
      const y = va.y + (vb.y - va.y) * t;
      const z = va.z + (vb.z - va.z) * t;
      toScreen(x, y, z, sp);
      const px = Math.floor(sp[0]);
      const py = Math.floor(sp[1]);
      let visible = false;
      if (px >= 0 && px < w && py >= 0 && py < h) {
        const d = -z;
        const eps = pixelWorld * (ortho ? 1 : d) * 2.5 + 1e-7;
        visible = d <= farthest(px, py) + eps;
      }
      if (visible) {
        if (runStart < 0) runStart = i;
        lastVisible = i;
      } else if (runStart >= 0) {
        emit(runStart, lastVisible);
        runStart = -1;
      }
    }
    if (runStart >= 0) emit(runStart, lastVisible);

    function emit(i0: number, i1: number) {
      if (i1 <= i0 && steps > 1) return; // 只有一个采样点，太短
      const p0 = [0, 0];
      const p1 = [0, 0];
      const t0 = i0 / steps;
      const t1 = i1 / steps;
      toScreen(va.x + (vb.x - va.x) * t0, va.y + (vb.y - va.y) * t0, va.z + (vb.z - va.z) * t0, p0);
      toScreen(va.x + (vb.x - va.x) * t1, va.y + (vb.y - va.y) * t1, va.z + (vb.z - va.z) * t1, p1);
      pieces.push([round(p0[0] / s), round(p0[1] / s), round(p1[0] / s), round(p1[1] / s)]);
    }
  };

  const camPos = new THREE.Vector3().setFromMatrixPosition(camera.matrixWorld);
  const camDir = new THREE.Vector3();
  camera.getWorldDirection(camDir);
  const normalMatrix = new THREE.Matrix3();
  const a = new THREE.Vector3();
  const b = new THREE.Vector3();
  const n1 = new THREE.Vector3();
  const n2 = new THREE.Vector3();
  const toCam = new THREE.Vector3();
  const silhouette = bucketOf('silhouette');
  const crease = bucketOf('crease');
  const tangent = bucketOf('tangent');

  forEachMesh(
    model,
    (mesh) => {
      const m = mesh.matrixWorld;
      normalMatrix.getNormalMatrix(m);
      const edges = edgeDataOf(mesh.geometry);
      // STEP / IGES 有 B-rep 算好的折边：折边用它，三角形的边只用来找轮廓线
      const sharp = mesh.geometry.userData.slSharpEdges as Float32Array | undefined;
      if (sharp) {
        for (let i = 0; i < sharp.length; i += 6) {
          a.set(sharp[i], sharp[i + 1], sharp[i + 2]).applyMatrix4(m);
          b.set(sharp[i + 3], sharp[i + 4], sharp[i + 5]).applyMatrix4(m);
          addSegment(a, b, crease);
        }
      }
      if (edges) {
        const d = edges.data;
        for (let e = 0; e < edges.count; e++) {
          const o = e * 12;
          a.set(d[o], d[o + 1], d[o + 2]).applyMatrix4(m);
          b.set(d[o + 3], d[o + 4], d[o + 5]).applyMatrix4(m);
          let isSilhouette = false;
          if (!Number.isNaN(d[o + 9])) {
            n1.set(d[o + 6], d[o + 7], d[o + 8]).applyMatrix3(normalMatrix);
            n2.set(d[o + 9], d[o + 10], d[o + 11]).applyMatrix3(normalMatrix);
            if (ortho) toCam.copy(camDir).negate();
            else toCam.copy(camPos).sub(a).add(camPos).sub(b).multiplyScalar(0.5);
            isSilhouette = n1.dot(toCam) * n2.dot(toCam) < 0;
          }
          if (isSilhouette) addSegment(a, b, silhouette);
          else if (edges.crease[e] && !sharp) addSegment(a, b, crease);
        }
      }
      const t = mesh.geometry.userData.slTangentEdges as Float32Array | undefined;
      if (t && options.tangentEdges !== false) {
        for (let i = 0; i < t.length; i += 6) {
          a.set(t[i], t[i + 1], t[i + 2]).applyMatrix4(m);
          b.set(t[i + 3], t[i + 4], t[i + 5]).applyMatrix4(m);
          addSegment(a, b, tangent);
        }
      }
    },
    true,
  );

  // 图纸线（DXF / DWG）
  const tmpColor = new THREE.Color();
  const srgbHexFromArray = (arr: Float32Array, idx: number): string => {
    const i = idx * 3;
    if (i + 2 >= arr.length) return '#000000';
    const r = Math.round(THREE.MathUtils.clamp(arr[i], 0, 1) * 255).toString(16).padStart(2, '0');
    const g = Math.round(THREE.MathUtils.clamp(arr[i + 1], 0, 1) * 255).toString(16).padStart(2, '0');
    const b = Math.round(THREE.MathUtils.clamp(arr[i + 2], 0, 1) * 255).toString(16).padStart(2, '0');
    return `#${r}${g}${b}`;
  };
  forEachRenderable(
    model,
    (o) => {
      if (!isLineObject(o)) return;
      const line = o as THREE.LineSegments | THREE.Line;
      const mat = line.material as THREE.LineBasicMaterial;
      const auto = line.userData.slAutoColor === true;
      const srgbArr = !auto ? (line.geometry.userData.slSrgbColors as Float32Array | undefined) : undefined;
      const colAttr = !auto && mat.vertexColors ? line.geometry.getAttribute('color') : undefined;
      const fallbackColor = auto ? (options.autoLineColor ?? '#000000') : `#${mat.color?.getHexString() ?? '000000'}`;
      const colorAt = (idx: number): string => {
        if (auto) return options.autoLineColor ?? '#000000';
        if (srgbArr) return srgbHexFromArray(srgbArr, idx);
        if (colAttr) {
          tmpColor.setRGB(colAttr.getX(idx), colAttr.getY(idx), colAttr.getZ(idx), THREE.LinearSRGBColorSpace);
          return `#${tmpColor.getHexString()}`;
        }
        return fallbackColor;
      };
      const pos = line.geometry.getAttribute('position');
      if (!pos) return;
      const m = line.matrixWorld;
      const segs = (line as THREE.LineSegments).isLineSegments === true;
      const step = segs ? 2 : 1;
      const last = pos.count - 1;
      for (let i = 0; i < last; i += step) {
        a.fromBufferAttribute(pos, i).applyMatrix4(m);
        b.fromBufferAttribute(pos, i + 1).applyMatrix4(m);
        addSegment(a, b, bucketOf('line', colorAt(i)));
      }
      if ((line as THREE.LineLoop).isLineLoop && pos.count > 2) {
        a.fromBufferAttribute(pos, pos.count - 1).applyMatrix4(m);
        b.fromBufferAttribute(pos, 0).applyMatrix4(m);
        addSegment(a, b, bucketOf('line', colorAt(pos.count - 1)));
      }
    },
    true,
  );

  const paths: LineArtPath[] = [];
  for (const bucket of buckets.values()) {
    for (const points of chain(bucket.pieces)) paths.push({ kind: bucket.kind, color: bucket.color, points });
  }
  return paths;
}

// ───────────────────────── 线稿优化 ─────────────────────────

export interface LineArtOptimizeOptions {
  /** 两条线靠得比这个距离（CSS 像素）还近就算一条，后画的那条被剪掉；0 = 不合并 */
  mergeDistance: number;
  /** 比这个长度（CSS 像素）还短的线段直接丢掉（导出后是一个个小圆点） */
  minLength: number;
}

const KIND_PRIORITY: Record<LineKind, number> = { silhouette: 0, crease: 1, line: 2, tangent: 3 };

function polylineLength(p: number[]): number {
  let len = 0;
  for (let i = 2; i < p.length; i += 2) len += Math.hypot(p[i] - p[i - 2], p[i + 1] - p[i - 1]);
  return len;
}

/** Douglas–Peucker：在误差 epsilon 内去掉多余的点 */
function douglasPeucker(points: number[], epsilon: number): number[] {
  const n = points.length / 2;
  if (n <= 2 || epsilon <= 0) return points;
  const keep = new Uint8Array(n);
  keep[0] = keep[n - 1] = 1;
  const stack: [number, number][] = [[0, n - 1]];
  while (stack.length) {
    const [a, b] = stack.pop()!;
    const ax = points[a * 2], ay = points[a * 2 + 1];
    const bx = points[b * 2], by = points[b * 2 + 1];
    const dx = bx - ax, dy = by - ay;
    const len = Math.hypot(dx, dy) || 1;
    let worst = -1;
    let worstD = epsilon;
    for (let i = a + 1; i < b; i++) {
      const d = Math.abs((points[i * 2] - ax) * dy - (points[i * 2 + 1] - ay) * dx) / len;
      if (d > worstD) {
        worstD = d;
        worst = i;
      }
    }
    if (worst > 0) {
      keep[worst] = 1;
      stack.push([a, worst], [worst, b]);
    }
  }
  const out: number[] = [];
  for (let i = 0; i < n; i++) if (keep[i]) out.push(points[i * 2], points[i * 2 + 1]);
  return out;
}

/**
 * 让线稿在小尺寸下也干净：
 * - 重叠 / 几乎重合的线只留一条（外轮廓优先，其次折边、图纸线、相切边；同类里长的优先）
 * - 去掉极短的碎线（导出后的小圆点）
 * - 折线去掉多余的点
 */
/**
 * 把端点几乎重合（距离 < tol）的同类同色折线接起来。
 * 曲面的轮廓线常常被三角面切成很多极短的小段，单独看每段都像「碎点」，接起来才是一条完整的轮廓。
 */
function joinPaths(paths: LineArtPath[], tol: number): LineArtPath[] {
  const groups = new Map<string, LineArtPath[]>();
  for (const p of paths) {
    const k = `${p.kind}|${p.color ?? ''}`;
    let g = groups.get(k);
    if (!g) groups.set(k, (g = []));
    g.push(p);
  }
  const out: LineArtPath[] = [];
  const cellKey = (x: number, y: number) => `${Math.floor(x / tol)},${Math.floor(y / tol)}`;
  for (const group of groups.values()) {
    const ends = new Map<string, number[]>();
    const addEnd = (x: number, y: number, i: number) => {
      const k = cellKey(x, y);
      const list = ends.get(k);
      if (list) list.push(i);
      else ends.set(k, [i]);
    };
    group.forEach((p, i) => {
      addEnd(p.points[0], p.points[1], i);
      addEnd(p.points[p.points.length - 2], p.points[p.points.length - 1], i);
    });
    const used = new Uint8Array(group.length);
    /** 找一条没用过、某个端点离 (x, y) 不到 tol 的折线，返回按「从这个端点出发」排好方向的点 */
    const take = (x: number, y: number): number[] | null => {
      const cx = Math.floor(x / tol);
      const cy = Math.floor(y / tol);
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          for (const i of ends.get(`${cx + dx},${cy + dy}`) ?? []) {
            if (used[i]) continue;
            const q = group[i].points;
            const n = q.length;
            if (Math.hypot(q[0] - x, q[1] - y) <= tol) {
              used[i] = 1;
              return q.slice(2);
            }
            if (Math.hypot(q[n - 2] - x, q[n - 1] - y) <= tol) {
              used[i] = 1;
              const r: number[] = [];
              for (let j = n - 4; j >= 0; j -= 2) r.push(q[j], q[j + 1]);
              return r;
            }
          }
        }
      }
      return null;
    };
    for (let i = 0; i < group.length; i++) {
      if (used[i]) continue;
      used[i] = 1;
      const line = [...group[i].points];
      let next: number[] | null;
      while ((next = take(line[line.length - 2], line[line.length - 1]))) line.push(...next);
      const head: number[] = [];
      let hx = line[0];
      let hy = line[1];
      while ((next = take(hx, hy))) {
        // next 是从 (hx, hy) 往外走的点
        for (let j = 0; j < next.length; j += 2) head.push(next[j], next[j + 1]);
        hx = head[head.length - 2];
        hy = head[head.length - 1];
      }
      const full: number[] = [];
      for (let j = head.length - 2; j >= 0; j -= 2) full.push(head[j], head[j + 1]);
      full.push(...line);
      out.push({ kind: group[i].kind, color: group[i].color, points: full });
    }
  }
  return out;
}

export function optimizeLineArtPaths(paths: LineArtPath[], options: LineArtOptimizeOptions): LineArtPath[] {
  const merge = options.mergeDistance;
  // 已保留的线段放进空间哈希，查询时算点到线段的真实距离（用网格近似会让平行线时断时续，变成虚线）
  const bucket = Math.max(merge * 3, 4);
  const hash = new Map<number, number[]>();
  const hashKey = (cx: number, cy: number) => (cx + 1048576) * 2097152 + (cy + 1048576);
  const addSegment = (ax: number, ay: number, bx: number, by: number) => {
    const x0 = Math.floor((Math.min(ax, bx) - merge) / bucket);
    const x1 = Math.floor((Math.max(ax, bx) + merge) / bucket);
    const y0 = Math.floor((Math.min(ay, by) - merge) / bucket);
    const y1 = Math.floor((Math.max(ay, by) + merge) / bucket);
    for (let cy = y0; cy <= y1; cy++) {
      for (let cx = x0; cx <= x1; cx++) {
        const k = hashKey(cx, cy);
        let list = hash.get(k);
        if (!list) hash.set(k, (list = []));
        list.push(ax, ay, bx, by);
      }
    }
  };
  const covered = (x: number, y: number) => {
    if (merge <= 0) return false;
    const list = hash.get(hashKey(Math.floor(x / bucket), Math.floor(y / bucket)));
    if (!list) return false;
    const m2 = merge * merge;
    for (let i = 0; i < list.length; i += 4) {
      const ax = list[i], ay = list[i + 1], dx = list[i + 2] - ax, dy = list[i + 3] - ay;
      const len2 = dx * dx + dy * dy;
      const t = len2 > 0 ? Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / len2)) : 0;
      const ex = ax + dx * t - x;
      const ey = ay + dy * t - y;
      if (ex * ex + ey * ey <= m2) return true;
    }
    return false;
  };

  const order = joinPaths(paths, Math.max(1.25, merge * 0.8))
    .map((p) => ({ p, len: polylineLength(p.points) }))
    .sort((a, b) => KIND_PRIORITY[a.p.kind] - KIND_PRIORITY[b.p.kind] || b.len - a.len);

  const out: LineArtPath[] = [];
  const step = Math.max(merge * 0.5, 0.25);
  for (const { p } of order) {
    const pts = p.points;
    // 沿折线采样，标记每个采样点有没有被已经保留的线盖住
    const samples: number[] = [];
    const hidden: boolean[] = [];
    for (let i = 0; i + 3 < pts.length; i += 2) {
      const ax = pts[i], ay = pts[i + 1], bx = pts[i + 2], by = pts[i + 3];
      const n = Math.max(1, Math.ceil(Math.hypot(bx - ax, by - ay) / step));
      for (let j = i === 0 ? 0 : 1; j <= n; j++) {
        const x = ax + ((bx - ax) * j) / n;
        const y = ay + ((by - ay) * j) / n;
        samples.push(x, y);
        hidden.push(covered(x, y));
      }
    }
    // 连续没被盖住的采样点组成一段；两端各多留一个点，和盖住它的线接上，不会断开
    const runs: number[][] = [];
    let run: number[] | null = null;
    for (let k = 0; k < hidden.length; k++) {
      if (!hidden[k]) {
        if (!run) {
          run = [];
          if (k > 0) run.push(samples[(k - 1) * 2], samples[(k - 1) * 2 + 1]);
        }
        run.push(samples[k * 2], samples[k * 2 + 1]);
      } else if (run) {
        run.push(samples[k * 2], samples[k * 2 + 1]);
        runs.push(run);
        run = null;
      }
    }
    if (run) runs.push(run);

    const trimmed = runs.length !== 1 || hidden.some(Boolean);
    for (const r of runs) {
      if (r.length < 4) continue;
      // 只丢掉「孤立」的短线（小圆点）；被剪剩下的短段是在接缝处把线接上的，要留着
      if (!trimmed && polylineLength(r) < options.minLength) continue;
      const simple = douglasPeucker(r, Math.min(0.35, Math.max(merge, 0.25) * 0.4));
      for (let k = 0; k + 3 < simple.length; k += 2) addSegment(simple[k], simple[k + 1], simple[k + 2], simple[k + 3]);
      out.push({ kind: p.kind, color: p.color, points: simple.map(round) });
    }
  }
  return out;
}

export function optimizeLineArt(art: LineArt, options: LineArtOptimizeOptions): LineArt {
  return { ...art, views: art.views.map((v) => ({ ...v, paths: optimizeLineArtPaths(v.paths, options) })) };
}
