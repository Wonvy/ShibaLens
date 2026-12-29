/**
 * 矢量线稿：把当前视角下「看得见的线」算成二维折线，用来导出 SVG / PDF。
 *
 * 线的来源（都是三维线段）：
 * - 轮廓线：相邻两个三角形一个朝向相机、一个背向相机的边（圆柱、球的外轮廓，随视角变化）
 * - 折边：相邻面夹角超过阈值的边，以及开放网格的边界
 * - 相切边：STEP / IGES 里 B-rep 面之间的光滑分界线（加载时已经算好）
 * - 图纸线：DXF / DWG 的线段
 *
 * 消隐（混合深度缓冲 + 精确三维 BVH 射线检测）：
 * - 先把模型深度渲染到浮点缓冲，用 3×3 深度范围快速通过「明显可见」和快速剔除「明显被挡」的采样点；
 * - 落在边界、薄壁文字、凹角、斜坡等模糊区间的采样点，用 three-mesh-bvh 做精确三维射线遮挡检测，
 *   并在可见/遮挡边界做二分查找，消除斜坡破线、薄字透穿与接缝缺口。
 */
import * as THREE from 'three';
import { INTERSECTED, MeshBVH, NOT_INTERSECTED } from 'three-mesh-bvh';
import { SLIVER_AREA_RATIO } from './edges';
import { forEachMesh, forEachRenderable, isLineObject } from './model';
import { OUTLINE_LAYER } from './outline';
import type { ProjectedCallout2D, ProjectedDimension2D } from './types';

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
  /** 可选专业尺寸标注（SVG / PDF 矢量导出直接带上） */
  dimensions?: ProjectedDimension2D[];
  /** 可选三维引线标注与零件编号（SVG / PDF 矢量导出直接带上） */
  callouts?: ProjectedCallout2D[];
  /** 可选手动爆炸虚线轨迹线段 [x1, y1, x2, y2][] */
  trails?: [number, number, number, number][];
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
/** 超过这个总三角面数时跳过 BVH 构建，退回改进的深度缓冲消隐 */
const MAX_BVH_TRIS = 800_000;
/** 单次导出精确 BVH 射线的安全上限，避免极端网格卡顿 */
const MAX_BVH_RAYS = 2_000_000;
/** 近距离合并时判定「近似平行」的严格夹角阈值（6°），避免啃掉锐角拐角与斜交路口 */
const PARALLEL_COS = Math.cos(THREE.MathUtils.degToRad(6));
/** 精确重合去重（≤ 0.12px）的严格共线夹角阈值（2°），确保 4°~15° 锐角交汇处零缺口 */
const EXACT_PARALLEL_COS = Math.cos(THREE.MathUtils.degToRad(2));
/** 始终生效的精确重合去重容差（CSS 像素）：即使「不合并」模式也确保完全重合的边只保留一条 */
const EXACT_DEDUP_TOL = 0.12;
/** 2D 屏幕网格分辨率（用于快速筛选可能遮挡射线的网格） */
const OCCLUDER_GRID = 32;

// ───────────────────────── 网格的边（按几何体缓存） ─────────────────────────

interface EdgeData {
  /** 每条边 12 个数：a(3) b(3) n1(3) n2(3)；边界边的 n2 是 NaN */
  data: Float32Array;
  /** 1 = 折边或边界（不管朝向都要画） */
  crease: Uint8Array;
  /** 每条边相邻的两个三角形下标 [t1, t2]；边界边 t2 = -1 */
  tris: Int32Array;
  /** 非流形边（3 个及以上三角形共用一条边）：edgeIndex → [nx, ny, nz, triIndex, …] */
  extra: Map<number, number[]> | null;
  /** 根据局部坐标端点反查边下标（供 B-rep 折边/相切边跳过自身相邻三角形，避免自遮挡断线） */
  lookupEdge: (ax: number, ay: number, az: number, bx: number, by: number, bz: number) => number;
  count: number;
  /** 构建缓存时的 boundsTree 引用（非 indirect BVH 会重排 index，引用变化时重建） */
  bvh: THREE.BufferGeometry['boundsTree'];
}

const edgeCache = new WeakMap<THREE.BufferGeometry, EdgeData>();

/** 确保几何体已有 BVH；自己新建时用 indirect 模式，不改动原有 index 顺序 */
function ensureBoundsTree(geometry: THREE.BufferGeometry): MeshBVH | null {
  if (geometry.boundsTree instanceof MeshBVH) return geometry.boundsTree;
  const pos = geometry.getAttribute('position');
  if (!pos || pos.count < 3) return null;
  const triCount = geometry.index ? Math.floor(geometry.index.count / 3) : Math.floor(pos.count / 3);
  if (triCount < 1) return null;
  try {
    const bvh = new MeshBVH(geometry, { indirect: true });
    geometry.boundsTree = bvh;
    return bvh;
  } catch {
    return null;
  }
}

function edgeDataOf(geometry: THREE.BufferGeometry): EdgeData | null {
  const cached = edgeCache.get(geometry);
  if (cached && cached.bvh === geometry.boundsTree) return cached;
  const pos = geometry.getAttribute('position') as THREE.BufferAttribute | undefined;
  if (!pos || pos.count < 3) return null;
  const index = geometry.getIndex();
  const triCount = Math.floor((index ? index.count : pos.count) / 3);
  if (triCount < 1 || triCount > MAX_SILHOUETTE_TRIS) return null;
  const vi = (i: number) => (index ? index.getX(i) : i);

  // 计算有限包围盒，并用无边界切分瑕疵的 3D 空间哈希按位置焊接顶点
  let minX = Infinity;
  let minY = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let maxZ = -Infinity;
  for (let v = 0; v < pos.count; v++) {
    const x = pos.getX(v);
    const y = pos.getY(v);
    const z = pos.getZ(v);
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) continue;
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (z < minZ) minZ = z;
    if (x > maxX) maxX = x;
    if (y > maxY) maxY = y;
    if (z > maxZ) maxZ = z;
  }
  const size = Math.hypot(maxX - minX, maxY - minY, maxZ - minZ);
  if (!(size > 0)) return null;

  const tol = Math.max(size * 1e-6, 1e-9);
  const tol2 = tol * tol;
  // cellSize = 10 * tol，则所有坐标落在 [0, 100000]，+1 后严格小于 131072 = 2^17，
  // 三维打包键严格小于 2^51 < MAX_SAFE_INTEGER，零字符串分配且无冲突。
  const cellSize = Math.max(size * 1e-5, 1e-8);
  const invCell = 1 / cellSize;
  const borderRatio = tol * invCell;
  const STRIDE = 131072;
  const cells = new Map<number, number[]>();
  const wx: number[] = [];
  const wy: number[] = [];
  const wz: number[] = [];
  const weld = new Uint32Array(pos.count);

  for (let v = 0; v < pos.count; v++) {
    const x = pos.getX(v);
    const y = pos.getY(v);
    const z = pos.getZ(v);
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) {
      const id = wx.length;
      wx.push(0);
      wy.push(0);
      wz.push(0);
      weld[v] = id;
      continue;
    }
    const ux = (x - minX) * invCell;
    const uy = (y - minY) * invCell;
    const uz = (z - minZ) * invCell;
    const ix = Math.floor(ux);
    const iy = Math.floor(uy);
    const iz = Math.floor(uz);
    const fx = ux - ix;
    const fy = uy - iy;
    const fz = uz - iz;

    const dx0 = fx <= borderRatio ? -1 : 0;
    const dx1 = fx >= 1 - borderRatio ? 1 : 0;
    const dy0 = fy <= borderRatio ? -1 : 0;
    const dy1 = fy >= 1 - borderRatio ? 1 : 0;
    const dz0 = fz <= borderRatio ? -1 : 0;
    const dz1 = fz >= 1 - borderRatio ? 1 : 0;

    let found = -1;
    search: for (let dz = dz0; dz <= dz1; dz++) {
      const cz = iz + dz + 1;
      for (let dy = dy0; dy <= dy1; dy++) {
        const cy = iy + dy + 1;
        for (let dx = dx0; dx <= dx1; dx++) {
          const cx = ix + dx + 1;
          const bucket = cells.get((cx * STRIDE + cy) * STRIDE + cz);
          if (!bucket) continue;
          for (let b = 0; b < bucket.length; b++) {
            const id = bucket[b];
            const ex = x - wx[id];
            const ey = y - wy[id];
            const ez = z - wz[id];
            if (ex * ex + ey * ey + ez * ez <= tol2) {
              found = id;
              break search;
            }
          }
        }
      }
    }

    if (found >= 0) {
      weld[v] = found;
    } else {
      const id = wx.length;
      wx.push(x);
      wy.push(y);
      wz.push(z);
      weld[v] = id;
      const key = ((ix + 1) * STRIDE + (iy + 1)) * STRIDE + (iz + 1);
      const bucket = cells.get(key);
      if (bucket) bucket.push(id);
      else cells.set(key, [id]);
    }
  }
  const n = wx.length;

  // 跳过顶点重合的退化三角形；共线 T 型结桥接细片沿最长边继承相邻有效面法线，避免平面出现伪折边或开放边界
  const normals = new Float32Array(triCount * 3);
  const validTri = new Uint8Array(triCount);
  const sliverLong = new Uint8Array(triCount);
  const areaEps = Math.max(size * size * 1e-14, 1e-18);
  const a = new THREE.Vector3();
  const b = new THREE.Vector3();
  const c = new THREE.Vector3();
  let sliverCount = 0;
  for (let t = 0; t < triCount; t++) {
    const i0 = vi(t * 3);
    const i1 = vi(t * 3 + 1);
    const i2 = vi(t * 3 + 2);
    const w0 = weld[i0];
    const w1 = weld[i1];
    const w2 = weld[i2];
    if (w0 === w1 || w1 === w2 || w2 === w0) continue;
    a.fromBufferAttribute(pos, i0);
    b.fromBufferAttribute(pos, i1);
    c.fromBufferAttribute(pos, i2);
    const e0Sq = a.distanceToSquared(b);
    const e1Sq = b.distanceToSquared(c);
    const e2Sq = c.distanceToSquared(a);
    let maxESq = e0Sq;
    let maxIdx = 0;
    if (e1Sq > maxESq) {
      maxESq = e1Sq;
      maxIdx = 1;
    }
    if (e2Sq > maxESq) {
      maxESq = e2Sq;
      maxIdx = 2;
    }
    c.sub(b);
    a.sub(b);
    c.cross(a);
    const len = c.length();
    if (!(len > areaEps) || len <= maxESq * SLIVER_AREA_RATIO) {
      validTri[t] = 2;
      sliverLong[t] = maxIdx;
      sliverCount++;
      continue;
    }
    c.divideScalar(len);
    normals[t * 3] = c.x;
    normals[t * 3 + 1] = c.y;
    normals[t * 3 + 2] = c.z;
    validTri[t] = 1;
  }

  if (sliverCount > 0) {
    const needed = new Set<number>();
    for (let t = 0; t < triCount; t++) {
      if (validTri[t] !== 2) continue;
      for (let k = 0; k < 3; k++) {
        const wa = weld[vi(t * 3 + k)];
        const wb = weld[vi(t * 3 + ((k + 1) % 3))];
        needed.add(wa < wb ? wa * n + wb : wb * n + wa);
      }
    }
    const validEdgeTri = new Map<number, number>();
    const validEdgeDir = new Map<number, number>();
    for (let t = 0; t < triCount; t++) {
      if (validTri[t] !== 1) continue;
      for (let k = 0; k < 3; k++) {
        const wa = weld[vi(t * 3 + k)];
        const wb = weld[vi(t * 3 + ((k + 1) % 3))];
        const key = wa < wb ? wa * n + wb : wb * n + wa;
        if (needed.has(key) && !validEdgeTri.has(key)) {
          validEdgeTri.set(key, t);
          validEdgeDir.set(key, wa < wb ? 1 : -1);
        }
      }
    }
    for (let t = 0; t < triCount; t++) {
      if (validTri[t] !== 2) continue;
      const base = sliverLong[t];
      let resolved = false;
      for (let step = 0; step < 3; step++) {
        const k = (base + step) % 3;
        const wa = weld[vi(t * 3 + k)];
        const wb = weld[vi(t * 3 + ((k + 1) % 3))];
        const key = wa < wb ? wa * n + wb : wb * n + wa;
        const sib = validEdgeTri.get(key);
        if (sib !== undefined) {
          const dir = wa < wb ? 1 : -1;
          const sign = dir === validEdgeDir.get(key)! ? -1 : 1;
          normals[t * 3] = normals[sib * 3] * sign;
          normals[t * 3 + 1] = normals[sib * 3 + 1] * sign;
          normals[t * 3 + 2] = normals[sib * 3 + 2] * sign;
          validTri[t] = 1;
          resolved = true;
          break;
        }
      }
      if (!resolved) validTri[t] = 0;
    }
  }

  // 每条边：第一次出现记下三角形、半边方向与端点；第二次出现对齐绕序配对；第 3+ 次记入非流形表
  const first = new Map<number, number>();
  const firstDir = new Map<number, number>();
  const firstVerts = new Map<number, [number, number]>();
  const out: number[] = [];
  const crease: number[] = [];
  const tris: number[] = [];
  const extra = new Map<number, number[]>();

  const pushPair = (ia: number, ib: number, t1: number, t2: number, flip2: number): number => {
    const edgeIndex = crease.length;
    out.push(pos.getX(ia), pos.getY(ia), pos.getZ(ia), pos.getX(ib), pos.getY(ib), pos.getZ(ib));
    const n1x = normals[t1 * 3];
    const n1y = normals[t1 * 3 + 1];
    const n1z = normals[t1 * 3 + 2];
    out.push(n1x, n1y, n1z);
    if (t2 < 0) {
      out.push(NaN, NaN, NaN);
      crease.push(1);
    } else {
      const n2x = normals[t2 * 3] * flip2;
      const n2y = normals[t2 * 3 + 1] * flip2;
      const n2z = normals[t2 * 3 + 2] * flip2;
      out.push(n2x, n2y, n2z);
      const dot = n1x * n2x + n1y * n2y + n1z * n2z;
      crease.push(dot <= CREASE_COS ? 1 : 0);
    }
    tris.push(t1, t2);
    return edgeIndex;
  };

  for (let t = 0; t < triCount; t++) {
    if (!validTri[t]) continue;
    for (let k = 0; k < 3; k++) {
      const ia = vi(t * 3 + k);
      const ib = vi(t * 3 + ((k + 1) % 3));
      const wa = weld[ia];
      const wb = weld[ib];
      if (wa === wb) continue;
      const dir = wa < wb ? 1 : -1;
      const key = wa < wb ? wa * n + wb : wb * n + wa;
      const prev = first.get(key);
      if (prev === undefined) {
        first.set(key, t);
        firstDir.set(key, dir);
        firstVerts.set(key, [ia, ib]);
      } else if (prev >= 0) {
        // 一致绕序的相邻三角形沿公共边方向相反；方向相同时说明其中一面绕序翻转，对齐其法线
        const flip = dir === firstDir.get(key)! ? -1 : 1;
        const edgeIdx = pushPair(ia, ib, prev, t, flip);
        first.set(key, -(edgeIdx + 1));
      } else {
        // 非流形边（3 个及以上面共享同一条边）：保留所有相邻面原始法线用于折边与轮廓判定
        const edgeIdx = -prev - 1;
        const nx = normals[t * 3];
        const ny = normals[t * 3 + 1];
        const nz = normals[t * 3 + 2];
        let list = extra.get(edgeIdx);
        if (!list) extra.set(edgeIdx, (list = []));
        list.push(nx, ny, nz, t);
        const o = edgeIdx * 12;
        const d1 = Math.abs(out[o + 6] * nx + out[o + 7] * ny + out[o + 8] * nz);
        const d2 = Math.abs(out[o + 9] * nx + out[o + 10] * ny + out[o + 11] * nz);
        if (d1 <= CREASE_COS || d2 <= CREASE_COS) crease[edgeIdx] = 1;
      }
    }
  }
  for (const [key, t] of first) {
    if (t < 0) continue;
    const [ia, ib] = firstVerts.get(key)!;
    const edgeIdx = pushPair(ia, ib, t, -1, 1);
    first.set(key, -(edgeIdx + 1));
  }
  const findWelded = (x: number, y: number, z: number): number => {
    const ux = (x - minX) * invCell;
    const uy = (y - minY) * invCell;
    const uz = (z - minZ) * invCell;
    const ix = Math.floor(ux);
    const iy = Math.floor(uy);
    const iz = Math.floor(uz);
    const fx = ux - ix;
    const fy = uy - iy;
    const fz = uz - iz;
    const dx0 = fx <= borderRatio ? -1 : 0;
    const dx1 = fx >= 1 - borderRatio ? 1 : 0;
    const dy0 = fy <= borderRatio ? -1 : 0;
    const dy1 = fy >= 1 - borderRatio ? 1 : 0;
    const dz0 = fz <= borderRatio ? -1 : 0;
    const dz1 = fz >= 1 - borderRatio ? 1 : 0;
    for (let dz = dz0; dz <= dz1; dz++) {
      const cz = iz + dz + 1;
      for (let dy = dy0; dy <= dy1; dy++) {
        const cy = iy + dy + 1;
        for (let dx = dx0; dx <= dx1; dx++) {
          const cx = ix + dx + 1;
          const bucket = cells.get((cx * STRIDE + cy) * STRIDE + cz);
          if (!bucket) continue;
          for (let b = 0; b < bucket.length; b++) {
            const id = bucket[b];
            const ex = x - wx[id];
            const ey = y - wy[id];
            const ez = z - wz[id];
            if (ex * ex + ey * ey + ez * ez <= tol2) return id;
          }
        }
      }
    }
    return -1;
  };
  const lookupEdge = (ax: number, ay: number, az: number, bx: number, by: number, bz: number): number => {
    const wa = findWelded(ax, ay, az);
    if (wa < 0) return -1;
    const wb = findWelded(bx, by, bz);
    if (wb < 0 || wa === wb) return -1;
    const key = wa < wb ? wa * n + wb : wb * n + wa;
    const v = first.get(key);
    return v !== undefined && v < 0 ? -v - 1 : -1;
  };
  const result: EdgeData = {
    data: Float32Array.from(out),
    crease: Uint8Array.from(crease),
    tris: Int32Array.from(tris),
    extra: extra.size ? extra : null,
    lookupEdge,
    count: crease.length,
    bvh: geometry.boundsTree,
  };
  edgeCache.set(geometry, result);
  return result;
}

// ───────────────────────── 深度缓冲 ─────────────────────────

const depthMaterial = new THREE.ShaderMaterial({
  side: THREE.DoubleSide,
  clipping: true,
  vertexShader: /* glsl */ `
    #include <clipping_planes_pars_vertex>
    varying float vDepth;
    void main() {
      vec4 p = vec4(position, 1.0);
      #ifdef USE_INSTANCING
        p = instanceMatrix * p;
      #endif
      vec4 mvPosition = modelViewMatrix * p;
      vDepth = -mvPosition.z;
      gl_Position = projectionMatrix * mvPosition;
      #include <clipping_planes_vertex>
    }`,
  fragmentShader: /* glsl */ `
    #include <clipping_planes_pars_fragment>
    varying float vDepth;
    void main() {
      #include <clipping_planes_fragment>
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

// ───────────────────────── BVH 精确三维遮挡索引 ─────────────────────────

interface OccluderEntry {
  mesh: THREE.Mesh;
  bvh: MeshBVH;
  pos: THREE.BufferAttribute;
  index: THREE.BufferAttribute | null;
  indirect: boolean;
  invMatrix: THREE.Matrix4;
  normalMatrix: THREE.Matrix3;
  minSx: number;
  maxSx: number;
  minSy: number;
  maxSy: number;
  minViewDepth: number;
}

interface BvhOcclusionIndex {
  entries: OccluderEntry[];
  /** 32×32 屏幕瓦片，每格按 minViewDepth 从近到远排序 */
  grid: (number[] | null)[];
  sceneDiag: number;
  hasUnindexedOccluder: boolean;
}

function buildBvhOcclusionIndex(
  model: THREE.Object3D,
  camera: THREE.PerspectiveCamera | THREE.OrthographicCamera,
  w: number,
  h: number,
): BvhOcclusionIndex {
  const ortho = (camera as THREE.OrthographicCamera).isOrthographicCamera === true;
  const view = camera.matrixWorldInverse;
  const proj = camera.projectionMatrix.elements;
  const near = camera.near;

  const meshes: THREE.Mesh[] = [];
  let totalTris = 0;
  const sceneBox = new THREE.Box3();
  const tmpBox = new THREE.Box3();
  forEachMesh(
    model,
    (mesh) => {
      const pos = mesh.geometry.getAttribute('position');
      if (!pos || pos.count < 3) return;
      const triCount = Math.floor((mesh.geometry.index ? mesh.geometry.index.count : pos.count) / 3);
      if (triCount < 1) return;
      if (!mesh.geometry.boundingBox) mesh.geometry.computeBoundingBox();
      if (mesh.geometry.boundingBox) {
        tmpBox.copy(mesh.geometry.boundingBox).applyMatrix4(mesh.matrixWorld);
        sceneBox.union(tmpBox);
      }
      totalTris += triCount;
      meshes.push(mesh);
    },
    true,
  );

  const sceneDiag = sceneBox.isEmpty() ? 1 : Math.max(sceneBox.getSize(new THREE.Vector3()).length(), 1e-6);
  const grid: (number[] | null)[] = new Array(OCCLUDER_GRID * OCCLUDER_GRID).fill(null);
  if (totalTris > MAX_BVH_TRIS) {
    return { entries: [], grid, sceneDiag, hasUnindexedOccluder: true };
  }

  const entries: OccluderEntry[] = [];
  let hasUnindexedOccluder = false;
  const corner = new THREE.Vector3();
  const worldMat = new THREE.Matrix4();
  const instMat = new THREE.Matrix4();

  const registerInstance = (mesh: THREE.Mesh, bvh: MeshBVH, matWorld: THREE.Matrix4) => {
    const geom = mesh.geometry;
    const box = geom.boundingBox;
    if (!box) return;
    if (Math.abs(matWorld.determinant()) < 1e-18) return;

    let minSx = Infinity;
    let maxSx = -Infinity;
    let minSy = Infinity;
    let maxSy = -Infinity;
    let minViewDepth = Infinity;
    let maxViewDepth = -Infinity;
    let crossesNear = false;

    for (let c = 0; c < 8; c++) {
      corner.set(c & 1 ? box.max.x : box.min.x, c & 2 ? box.max.y : box.min.y, c & 4 ? box.max.z : box.min.z);
      corner.applyMatrix4(matWorld).applyMatrix4(view);
      const d = -corner.z;
      if (d < minViewDepth) minViewDepth = d;
      if (d > maxViewDepth) maxViewDepth = d;
      if (!ortho && d <= near * 1.0001) {
        crossesNear = true;
        continue;
      }
      const cw = proj[3] * corner.x + proj[7] * corner.y + proj[11] * corner.z + proj[15];
      if (Math.abs(cw) < 1e-12) {
        crossesNear = true;
        continue;
      }
      const nx = (proj[0] * corner.x + proj[4] * corner.y + proj[8] * corner.z + proj[12]) / cw;
      const ny = (proj[1] * corner.x + proj[5] * corner.y + proj[9] * corner.z + proj[13]) / cw;
      const sx = ((nx + 1) * 0.5) * w;
      const sy = ((1 - ny) * 0.5) * h;
      if (sx < minSx) minSx = sx;
      if (sx > maxSx) maxSx = sx;
      if (sy < minSy) minSy = sy;
      if (sy > maxSy) maxSy = sy;
    }

    if (maxViewDepth < near) return;
    if (crossesNear) {
      minSx = 0;
      maxSx = w;
      minSy = 0;
      maxSy = h;
      minViewDepth = Math.min(minViewDepth, near);
    } else {
      minSx = Math.max(0, minSx - 1);
      maxSx = Math.min(w, maxSx + 1);
      minSy = Math.max(0, minSy - 1);
      maxSy = Math.min(h, maxSy + 1);
      if (maxSx < 0 || minSx > w || maxSy < 0 || minSy > h) return;
    }

    const invMatrix = matWorld.clone().invert();
    const normalMatrix = new THREE.Matrix3().getNormalMatrix(matWorld);
    const entryIndex = entries.length;
    entries.push({
      mesh,
      bvh,
      pos: geom.getAttribute('position') as THREE.BufferAttribute,
      index: geom.getIndex(),
      indirect: bvh.indirect,
      invMatrix,
      normalMatrix,
      minSx,
      maxSx,
      minSy,
      maxSy,
      minViewDepth,
    });

    const tx0 = Math.max(0, Math.min(OCCLUDER_GRID - 1, Math.floor((minSx / w) * OCCLUDER_GRID)));
    const tx1 = Math.max(0, Math.min(OCCLUDER_GRID - 1, Math.floor((maxSx / w) * OCCLUDER_GRID)));
    const ty0 = Math.max(0, Math.min(OCCLUDER_GRID - 1, Math.floor((minSy / h) * OCCLUDER_GRID)));
    const ty1 = Math.max(0, Math.min(OCCLUDER_GRID - 1, Math.floor((maxSy / h) * OCCLUDER_GRID)));
    for (let ty = ty0; ty <= ty1; ty++) {
      const row = ty * OCCLUDER_GRID;
      for (let tx = tx0; tx <= tx1; tx++) {
        let cell = grid[row + tx];
        if (!cell) grid[row + tx] = cell = [];
        cell.push(entryIndex);
      }
    }
  };

  for (const mesh of meshes) {
    const bvh = ensureBoundsTree(mesh.geometry);
    if (!bvh) {
      hasUnindexedOccluder = true;
      continue;
    }
    if ((mesh as THREE.InstancedMesh).isInstancedMesh) {
      const inst = mesh as THREE.InstancedMesh;
      if (inst.count > 2000) {
        hasUnindexedOccluder = true;
        continue;
      }
      for (let k = 0; k < inst.count; k++) {
        inst.getMatrixAt(k, instMat);
        worldMat.multiplyMatrices(inst.matrixWorld, instMat);
        registerInstance(mesh, bvh, worldMat);
      }
    } else {
      registerInstance(mesh, bvh, mesh.matrixWorld);
    }
  }

  for (let i = 0; i < grid.length; i++) {
    const cell = grid[i];
    if (cell && cell.length > 1) cell.sort((a, b) => entries[a].minViewDepth - entries[b].minViewDepth);
  }
  return { entries, grid, sceneDiag, hasUnindexedOccluder };
}

// ───────────────────────── 二维折线连接与共线简化 ─────────────────────────

const round = (v: number) => Math.round(v * 100) / 100;

function isClosedPoints(pts: number[], tol = 0.08): boolean {
  if (pts.length < 8) return false;
  return Math.hypot(pts[0] - pts[pts.length - 2], pts[1] - pts[pts.length - 1]) <= tol;
}

/** 去掉严格位于中间且几乎共线的点（绝不删 180° 折返尖角） */
function simplifyCollinear(points: number[], eps = 0.02): number[] {
  if (points.length <= 4) return points;
  const closed = isClosedPoints(points, 1e-3);
  const out = [points[0], points[1]];
  for (let i = 2; i < points.length - 2; i += 2) {
    const ax = out[out.length - 2];
    const ay = out[out.length - 1];
    const bx = points[i];
    const by = points[i + 1];
    const cx = points[i + 2];
    const cy = points[i + 3];
    // 检查 b 是否在 a→c 之间前进，避免把尖锐折返的顶点删掉
    const abx = bx - ax;
    const aby = by - ay;
    const bcx = cx - bx;
    const bcy = cy - by;
    if (abx * bcx + aby * bcy > 0) {
      const acx = cx - ax;
      const acy = cy - ay;
      const len = Math.hypot(acx, acy);
      if (len > 0 && Math.abs(abx * acy - aby * acx) / len < eps) continue;
    }
    out.push(bx, by);
  }
  out.push(points[points.length - 2], points[points.length - 1]);
  if (closed && out.length < 8) return points;
  return out;
}

/**
 * 把多段短线按端点连成折线：
 * - 使用 3×3 邻域空间哈希，避免单一网格取整边界拆断端点
 * - 在 T 型/十字路口优先沿切线最平顺的方向继续连接，不乱拐弯
 * - 自动闭合首尾重合的环
 */
function chainSegments(pieces: number[][], snapTol = 0.08): number[][] {
  const invCell = 1 / snapTol;
  const cellKey = (cx: number, cy: number) => (cx + 1048576) * 2097152 + (cy + 1048576);
  const snapTol2 = snapTol * snapTol;

  // 先去掉完全重合的重复原始线段（多零件装配体中相邻零件常共用同一条边），并同时建立端点索引
  const segs: number[][] = [];
  // 每个端点编码为 segIdx * 2 + endBit（0 = 起点，1 = 终点）
  const ends = new Map<number, number[]>();
  const addEnd = (x: number, y: number, code: number) => {
    const k = cellKey(Math.floor(x * invCell), Math.floor(y * invCell));
    const list = ends.get(k);
    if (list) list.push(code);
    else ends.set(k, [code]);
  };
  const isDuplicateSeg = (x0: number, y0: number, x1: number, y1: number): boolean => {
    const cx = Math.floor(x0 * invCell);
    const cy = Math.floor(y0 * invCell);
    for (let dy = -1; dy <= 1; dy++) {
      for (let dx = -1; dx <= 1; dx++) {
        const list = ends.get(cellKey(cx + dx, cy + dy));
        if (!list) continue;
        for (let m = 0; m < list.length; m++) {
          const code = list[m];
          const s = segs[code >> 1];
          const endBit = code & 1;
          const ax = endBit === 0 ? s[0] : s[2];
          const ay = endBit === 0 ? s[1] : s[3];
          if ((ax - x0) * (ax - x0) + (ay - y0) * (ay - y0) > snapTol2) continue;
          const bx = endBit === 0 ? s[2] : s[0];
          const by = endBit === 0 ? s[3] : s[1];
          if ((bx - x1) * (bx - x1) + (by - y1) * (by - y1) <= snapTol2) return true;
        }
      }
    }
    return false;
  };
  for (const p of pieces) {
    if (Math.hypot(p[2] - p[0], p[3] - p[1]) < 1e-4) continue;
    if (isDuplicateSeg(p[0], p[1], p[2], p[3])) continue;
    const idx = segs.length;
    segs.push(p);
    addEnd(p[0], p[1], idx * 2);
    addEnd(p[2], p[3], idx * 2 + 1);
  }
  if (!segs.length) return [];

  const used = new Uint8Array(segs.length);

  /** 寻找离 (x, y) 不超过 snapTol 且切线最顺接的未使用线段（禁止 180° 原路折返叠画） */
  const takeBest = (x: number, y: number, dirX: number, dirY: number): [number, number] | null => {
    const cx = Math.floor(x * invCell);
    const cy = Math.floor(y * invCell);
    let bestSeg = -1;
    let bestEnd = 0;
    let bestScore = -Infinity;
    for (let dy = -1; dy <= 1; dy++) {
      for (let dx = -1; dx <= 1; dx++) {
        const list = ends.get(cellKey(cx + dx, cy + dy));
        if (!list) continue;
        for (let m = 0; m < list.length; m++) {
          const code = list[m];
          const si = code >> 1;
          if (used[si]) continue;
          const endBit = code & 1;
          const p = segs[si];
          const ex = endBit === 0 ? p[0] : p[2];
          const ey = endBit === 0 ? p[1] : p[3];
          const d2 = (ex - x) * (ex - x) + (ey - y) * (ey - y);
          if (d2 > snapTol2) continue;
          const nx = endBit === 0 ? p[2] : p[0];
          const ny = endBit === 0 ? p[3] : p[1];
          const ndx = nx - ex;
          const ndy = ny - ey;
          const nlen = Math.hypot(ndx, ndy);
          if (nlen < 1e-6) continue;
          const dot = (dirX * ndx + dirY * ndy) / nlen;
          // 禁止近似 180° 原路折返，避免重合线段首尾折叠成来回描两遍的折线
          if (dot < -0.985) continue;
          // 优先切线平顺（dot ∈ [-1, 1]），距离极近时微弱加分打破平局
          const score = dot - Math.sqrt(d2) * 0.25;
          if (score > bestScore) {
            bestScore = score;
            bestSeg = si;
            bestEnd = endBit;
          }
        }
      }
    }
    if (bestSeg < 0) return null;
    used[bestSeg] = 1;
    const p = segs[bestSeg];
    return bestEnd === 0 ? [p[2], p[3]] : [p[0], p[1]];
  };

  const out: number[][] = [];
  for (let i = 0; i < segs.length; i++) {
    if (used[i]) continue;
    used[i] = 1;
    const p = segs[i];
    const line = [p[0], p[1], p[2], p[3]];

    // 向尾部延伸
    for (;;) {
      const n = line.length;
      const tx = line[n - 2];
      const ty = line[n - 1];
      const dx = tx - line[n - 4];
      const dy = ty - line[n - 3];
      const len = Math.hypot(dx, dy) || 1;
      const next = takeBest(tx, ty, dx / len, dy / len);
      if (!next) break;
      line.push(next[0], next[1]);
      if (line.length >= 8 && Math.hypot(next[0] - line[0], next[1] - line[1]) <= snapTol) {
        line[line.length - 2] = line[0];
        line[line.length - 1] = line[1];
        break;
      }
    }

    // 如果未闭合，再向头部延伸
    const head: number[] = [];
    if (!isClosedPoints(line, snapTol)) {
      let hx = line[0];
      let hy = line[1];
      let hdx = line[0] - line[2];
      let hdy = line[1] - line[3];
      for (;;) {
        const len = Math.hypot(hdx, hdy) || 1;
        const next = takeBest(hx, hy, hdx / len, hdy / len);
        if (!next) break;
        head.push(next[0], next[1]);
        hdx = next[0] - hx;
        hdy = next[1] - hy;
        hx = next[0];
        hy = next[1];
        if (Math.hypot(hx - line[line.length - 2], hy - line[line.length - 1]) <= snapTol) {
          head[head.length - 2] = line[line.length - 2];
          head[head.length - 1] = line[line.length - 1];
          break;
        }
      }
    }

    const full: number[] = [];
    for (let j = head.length - 2; j >= 0; j -= 2) full.push(head[j], head[j + 1]);
    full.push(...line);
    if (full.length >= 8 && Math.hypot(full[0] - full[full.length - 2], full[1] - full[full.length - 1]) <= snapTol) {
      full[full.length - 2] = full[0];
      full[full.length - 1] = full[1];
    }
    out.push(simplifyCollinear(full).map(round));
  }
  return out;
}

// ───────────────────────── 核心提取（支持混合深度+BVH 或纯 BVH） ─────────────────────────

interface ExtractInternalParams {
  model: THREE.Object3D;
  camera: THREE.PerspectiveCamera | THREE.OrthographicCamera;
  width: number;
  height: number;
  depth: Float32Array | null;
  depthScale: number;
  depthW: number;
  depthH: number;
  clippingPlanes: THREE.Plane[];
  options: LineArtOptions;
}

function extractLineArtCore(params: ExtractInternalParams): LineArtPath[] {
  const { model, camera, depth, depthScale: s, depthW: w, depthH: h, clippingPlanes, options } = params;
  camera.updateMatrixWorld();
  model.updateMatrixWorld(true);

  const bvhIndex = buildBvhOcclusionIndex(model, camera, w, h);
  const { entries: occEntries, grid: occGrid, sceneDiag, hasUnindexedOccluder } = bvhIndex;
  const useBvh = occEntries.length > 0;

  const ortho = (camera as THREE.OrthographicCamera).isOrthographicCamera === true;
  const view = camera.matrixWorldInverse;
  const invView = camera.matrixWorld;
  const proj = camera.projectionMatrix.elements;
  const near = camera.near;
  const pixelWorld = ortho
    ? ((camera as THREE.OrthographicCamera).top - (camera as THREE.OrthographicCamera).bottom) / (camera as THREE.OrthographicCamera).zoom / h
    : (2 * Math.tan(THREE.MathUtils.degToRad((camera as THREE.PerspectiveCamera).fov) / 2)) / (camera as THREE.PerspectiveCamera).zoom / h;

  const camPos = new THREE.Vector3().setFromMatrixPosition(camera.matrixWorld);
  const camDir = new THREE.Vector3();
  camera.getWorldDirection(camDir);

  /** 查询深度缓冲 (px, py) 周围 3×3 的最小/最大深度以及是否包含背景 */
  const depthStats = { min: Infinity, max: -Infinity, hasBg: false };
  const queryDepth3x3 = (px: number, py: number) => {
    let minD = Infinity;
    let maxD = -Infinity;
    let hasBg = false;
    const dBuf = depth!;
    for (let dy = -1; dy <= 1; dy++) {
      const y = py + dy;
      if (y < 0 || y >= h) continue;
      const row = (h - 1 - y) * w;
      for (let dx = -1; dx <= 1; dx++) {
        const x = px + dx;
        if (x < 0 || x >= w) continue;
        const idx = (row + x) * 4;
        if (dBuf[idx + 3] > 0.5) {
          const dv = dBuf[idx];
          if (dv < minD) minD = dv;
          if (dv > maxD) maxD = dv;
        } else {
          hasBg = true;
          maxD = Infinity;
        }
      }
    }
    depthStats.min = minD;
    depthStats.max = maxD;
    depthStats.hasBg = hasBg;
  };

  // 复用的 BVH 射线检测临时变量（热循环零分配）
  const _pw = new THREE.Vector3();
  const _rayOrigW = new THREE.Vector3();
  const _rayDirW = new THREE.Vector3();
  const _rayVecW = new THREE.Vector3();
  const _locOrig = new THREE.Vector3();
  const _locTarget = new THREE.Vector3();
  const _triNorm = new THREE.Vector3();

  let bvhRayCount = 0;

  // 当前正在检测的射线状态（被闭包回调复用，避免每条射线新建对象）
  let curEntry: OccluderEntry | null = null;
  let curSkipMesh: THREE.Mesh | null = null;
  let curSkipT1 = -1;
  let curSkipT2 = -1;
  let curSkipExtra: number[] | null = null;
  let curOx = 0;
  let curOy = 0;
  let curOz = 0;
  let curVx = 0;
  let curVy = 0;
  let curVz = 0;
  let curIvx = 0;
  let curIvy = 0;
  let curIvz = 0;
  let curUMin = 0;
  let curUMax = 1;
  let curTargetDist = 1;
  let curBaseEps = 1e-5;
  let curMaxGrazingEps = 1e-3;
  const curMaxCoplanarDist = sceneDiag * 0.25;
  const hasClipPlanes = clippingPlanes.length > 0;

  const shapecastCallbacks = {
    intersectsBounds(box: THREE.Box3) {
      let t0 = curUMin;
      let t1 = curUMax;
      if (curVx !== 0) {
        let a = (box.min.x - curOx) * curIvx;
        let b = (box.max.x - curOx) * curIvx;
        if (a > b) {
          const tmp = a;
          a = b;
          b = tmp;
        }
        if (a > t0) t0 = a;
        if (b < t1) t1 = b;
        if (t0 > t1) return NOT_INTERSECTED;
      } else if (curOx < box.min.x || curOx > box.max.x) {
        return NOT_INTERSECTED;
      }
      if (curVy !== 0) {
        let a = (box.min.y - curOy) * curIvy;
        let b = (box.max.y - curOy) * curIvy;
        if (a > b) {
          const tmp = a;
          a = b;
          b = tmp;
        }
        if (a > t0) t0 = a;
        if (b < t1) t1 = b;
        if (t0 > t1) return NOT_INTERSECTED;
      } else if (curOy < box.min.y || curOy > box.max.y) {
        return NOT_INTERSECTED;
      }
      if (curVz !== 0) {
        let a = (box.min.z - curOz) * curIvz;
        let b = (box.max.z - curOz) * curIvz;
        if (a > b) {
          const tmp = a;
          a = b;
          b = tmp;
        }
        if (a > t0) t0 = a;
        if (b < t1) t1 = b;
        if (t0 > t1) return NOT_INTERSECTED;
      } else if (curOz < box.min.z || curOz > box.max.z) {
        return NOT_INTERSECTED;
      }
      return INTERSECTED;
    },
    intersectsRange(offset: number, count: number): boolean {
      const entry = curEntry!;
      const pos = entry.pos;
      const idx = entry.index;
      const bvh = entry.bvh;
      const indirect = entry.indirect;
      const checkSkip = curSkipMesh === entry.mesh;
      const skip1 = curSkipT1;
      const skip2 = curSkipT2;
      const skipEx = curSkipExtra;

      for (let i = offset, end = offset + count; i < end; i++) {
        const tri = indirect ? bvh.resolveTriangleIndex(i) : i;
        if (checkSkip) {
          if (tri === skip1 || tri === skip2) continue;
          if (skipEx) {
            let skipped = false;
            for (let k = 3; k < skipEx.length; k += 4) {
              if (skipEx[k] === tri) {
                skipped = true;
                break;
              }
            }
            if (skipped) continue;
          }
        }
        const t3 = tri * 3;
        const ia = idx ? idx.getX(t3) : t3;
        const ib = idx ? idx.getX(t3 + 1) : t3 + 1;
        const ic = idx ? idx.getX(t3 + 2) : t3 + 2;
        const ax = pos.getX(ia);
        const ay = pos.getY(ia);
        const az = pos.getZ(ia);
        const e1x = pos.getX(ib) - ax;
        const e1y = pos.getY(ib) - ay;
        const e1z = pos.getZ(ib) - az;
        const e2x = pos.getX(ic) - ax;
        const e2y = pos.getY(ic) - ay;
        const e2z = pos.getZ(ic) - az;

        // Möller–Trumbore：射线 O + u * V 与三角形 (a, b, c) 求交（u ∈ [0, 1] 对仿射变换不变）
        const px = curVy * e2z - curVz * e2y;
        const py = curVz * e2x - curVx * e2z;
        const pz = curVx * e2y - curVy * e2x;
        const det = e1x * px + e1y * py + e1z * pz;
        if (det > -1e-12 && det < 1e-12) continue;
        const invDet = 1 / det;

        const sx = curOx - ax;
        const sy = curOy - ay;
        const sz = curOz - az;
        const baryU = (sx * px + sy * py + sz * pz) * invDet;
        if (baryU < -1e-6 || baryU > 1 + 1e-6) continue;

        const qx = sy * e1z - sz * e1y;
        const qy = sz * e1x - sx * e1z;
        const qz = sx * e1y - sy * e1x;
        const baryV = (curVx * qx + curVy * qy + curVz * qz) * invDet;
        if (baryV < -1e-6 || baryU + baryV > 1 + 1e-6) continue;

        const u = (e2x * qx + e2y * qy + e2z * qz) * invDet;
        if (u <= curUMin || u >= curUMax) continue;

        // 若开启剖切面，被剖切掉的三角形部分不遮挡视线
        if (hasClipPlanes) {
          const hx = _rayOrigW.x + _rayVecW.x * u;
          const hy = _rayOrigW.y + _rayVecW.y * u;
          const hz = _rayOrigW.z + _rayVecW.z * u;
          let clipped = false;
          for (let c = 0; c < clippingPlanes.length; c++) {
            const pl = clippingPlanes[c];
            if (pl.normal.x * hx + pl.normal.y * hy + pl.normal.z * hz + pl.constant < 0) {
              clipped = true;
              break;
            }
          }
          if (clipped) continue;
        }

        // 共面与掠射面保护：
        // 1. 对近掠射三角形取消重心外扩，防止紧贴侧壁边缘的射线被外部 1e-6 区域误拦截；
        // 2. 若目标点落在该三角形所在平面内（同一平面四边形的另一三角形、相邻贴合件的共面壁、凹角邻面），
        //    其到平面的垂直距离 planeDist = (1 - u) * curTargetDist * cosAngle 趋近于 0，不应自遮挡导致断线。
        _triNorm
          .set(e1y * e2z - e1z * e2y, e1z * e2x - e1x * e2z, e1x * e2y - e1y * e2x)
          .applyMatrix3(entry.normalMatrix);
        const nLen = _triNorm.length();
        if (nLen > 1e-12) {
          const cosAngle = Math.abs((_triNorm.x * _rayDirW.x + _triNorm.y * _rayDirW.y + _triNorm.z * _rayDirW.z) / nLen);
          if (cosAngle < 0.15 && (baryU < 0 || baryV < 0 || baryU + baryV > 1)) continue;
          const hitDistBehind = (1 - u) * curTargetDist;
          const planeDist = hitDistBehind * cosAngle;
          if (planeDist <= curBaseEps && hitDistBehind <= curMaxCoplanarDist) continue;
          if (cosAngle < 0.15) {
            const grazingEps = Math.min(curBaseEps / Math.max(cosAngle, 0.01), curMaxGrazingEps);
            if (hitDistBehind <= grazingEps) continue;
          }
        }
        return true;
      }
      return false;
    },
  };

  /** 判断视图空间点 (vx, vy, vz)（对应深度像素 sx, sy）是否被遮挡 */
  const isOccludedByBvh = (
    vx: number,
    vy: number,
    vz: number,
    sx: number,
    sy: number,
    skipMesh: THREE.Mesh | null,
    skipT1: number,
    skipT2: number,
    skipExtra: number[] | null,
  ): boolean => {
    const tx = Math.max(0, Math.min(OCCLUDER_GRID - 1, Math.floor((sx / w) * OCCLUDER_GRID)));
    const ty = Math.max(0, Math.min(OCCLUDER_GRID - 1, Math.floor((sy / h) * OCCLUDER_GRID)));
    const cell = occGrid[ty * OCCLUDER_GRID + tx];
    if (!cell) return false;

    bvhRayCount++;
    _pw.set(vx, vy, vz).applyMatrix4(invView);
    const viewDepth = -vz;
    if (ortho) {
      const targetDist = viewDepth - near;
      if (targetDist <= 1e-7) return false;
      _rayDirW.copy(camDir);
      _rayOrigW.copy(_pw).addScaledVector(camDir, -targetDist);
      _rayVecW.subVectors(_pw, _rayOrigW);
      curTargetDist = targetDist;
      curUMin = 0;
    } else {
      _rayOrigW.copy(camPos);
      _rayVecW.subVectors(_pw, _rayOrigW);
      const targetDist = _rayVecW.length();
      if (targetDist <= 1e-7) return false;
      _rayDirW.copy(_rayVecW).divideScalar(targetDist);
      curTargetDist = targetDist;
      curUMin = viewDepth > 1e-7 ? Math.max(0, Math.min(1, near / viewDepth)) : 0;
    }

    const baseEps = Math.max(sceneDiag * 4e-5, curTargetDist * 3e-5, 1e-6);
    curBaseEps = baseEps;
    curMaxGrazingEps = Math.min(pixelWorld * (ortho ? 1 : viewDepth) * 0.6, sceneDiag * 2e-3);
    curUMax = 1 - baseEps / curTargetDist;
    if (curUMax <= curUMin) return false;

    curSkipMesh = skipMesh;
    curSkipT1 = skipT1;
    curSkipT2 = skipT2;
    curSkipExtra = skipExtra;

    for (let i = 0; i < cell.length; i++) {
      const entry = occEntries[cell[i]];
      if (entry.minViewDepth > viewDepth + baseEps) break;
      if (sx < entry.minSx || sx > entry.maxSx || sy < entry.minSy || sy > entry.maxSy) continue;

      _locOrig.copy(_rayOrigW).applyMatrix4(entry.invMatrix);
      _locTarget.copy(_pw).applyMatrix4(entry.invMatrix);
      curOx = _locOrig.x;
      curOy = _locOrig.y;
      curOz = _locOrig.z;
      curVx = _locTarget.x - curOx;
      curVy = _locTarget.y - curOy;
      curVz = _locTarget.z - curOz;
      curIvx = curVx !== 0 ? 1 / curVx : 0;
      curIvy = curVy !== 0 ? 1 / curVy : 0;
      curIvz = curVz !== 0 ? 1 / curVz : 0;
      curEntry = entry;

      if (entry.bvh.shapecast(shapecastCallbacks)) return true;
    }
    return false;
  };

  /**
   * 混合可见性判定：
   * 返回 0 = 不可见（深度快拒或 BVH 确认被挡），1 = 可见（深度快通或 BVH 确认可见），
   * 以及是否走了模糊区间（供长边抽样加速使用）。
   */
  let lastWasAmbiguous = false;
  const isPointVisible = (
    vx: number,
    vy: number,
    vz: number,
    sx: number,
    sy: number,
    skipMesh: THREE.Mesh | null,
    skipT1: number,
    skipT2: number,
    skipExtra: number[] | null,
  ): boolean => {
    lastWasAmbiguous = false;
    if (sx < -1e-4 || sx > w + 1e-4 || sy < -1e-4 || sy > h + 1e-4) return false;
    const d = -vz;
    if (depth) {
      const px = Math.min(w - 1, Math.max(0, Math.floor(sx)));
      const py = Math.min(h - 1, Math.max(0, Math.floor(sy)));
      queryDepth3x3(px, py);
      const pw = pixelWorld * (ortho ? 1 : d);
      const fastAcceptEps = Math.max(d * 1e-4, sceneDiag * 3e-5, 1e-7);
      // 整个 3×3 邻域里没有任何几何体比当前点更近 → 必然可见
      if (d <= depthStats.min + fastAcceptEps) return true;
      // 仅当 3×3 邻域深度平缓（非陡峭掠射面或凹角深度跳变）且明显更近时才快拒；其余全部交给精确 BVH 判定
      const depthSpan = depthStats.max - depthStats.min;
      const rejectMargin = Math.max(pw * 12, depthSpan * 3) + sceneDiag * 2e-4 + 1e-7;
      if (!depthStats.hasBg && depthSpan <= pw * 6 && d > depthStats.max + rejectMargin) return false;

      lastWasAmbiguous = true;
      if (!useBvh || hasUnindexedOccluder || bvhRayCount >= MAX_BVH_RAYS) {
        const fallbackEps = pw * 3.0 + sceneDiag * 1e-4 + 1e-7;
        return d <= depthStats.max + fallbackEps;
      }
      return !isOccludedByBvh(vx, vy, vz, sx, sy, skipMesh, skipT1, skipT2, skipExtra);
    }
    if (!useBvh) return true;
    lastWasAmbiguous = true;
    return !isOccludedByBvh(vx, vy, vz, sx, sy, skipMesh, skipT1, skipT2, skipExtra);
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

  const toScreen = (x: number, y: number, z: number, out: number[]) => {
    const cw = proj[3] * x + proj[7] * y + proj[11] * z + proj[15];
    const nx = (proj[0] * x + proj[4] * y + proj[8] * z + proj[12]) / cw;
    const ny = (proj[1] * x + proj[5] * y + proj[9] * z + proj[13]) / cw;
    out[0] = ((nx + 1) * 0.5) * w;
    out[1] = ((1 - ny) * 0.5) * h;
  };

  const wa3 = new THREE.Vector3();
  const wb3 = new THREE.Vector3();
  const va = new THREE.Vector3();
  const vb = new THREE.Vector3();
  const sa = [0, 0];
  const sb = [0, 0];
  const sp = [0, 0];

  /** 世界坐标线段裁掉剖切面外侧、再按视锥精确裁剪、逐点检测并在边界二分精化 */
  const addSegment = (
    aIn: THREE.Vector3,
    bIn: THREE.Vector3,
    pieces: number[][],
    skipMesh: THREE.Mesh | null = null,
    skipT1 = -1,
    skipT2 = -1,
    skipExtra: number[] | null = null,
  ) => {
    wa3.copy(aIn);
    wb3.copy(bIn);
    if (hasClipPlanes) {
      for (let c = 0; c < clippingPlanes.length; c++) {
        const pl = clippingPlanes[c];
        const da = pl.distanceToPoint(wa3);
        const db = pl.distanceToPoint(wb3);
        if (da < -1e-6 && db < -1e-6) return;
        if (da < 0) wa3.lerp(wb3, da / (da - db));
        else if (db < 0) wb3.lerp(wa3, db / (db - da));
      }
    }

    va.copy(wa3).applyMatrix4(view);
    vb.copy(wb3).applyMatrix4(view);

    // 齐次裁剪空间六平面裁剪（同时精确处理近/远平面与视口四边，避免离屏长线浪费采样）
    const cax = proj[0] * va.x + proj[4] * va.y + proj[8] * va.z + proj[12];
    const cay = proj[1] * va.x + proj[5] * va.y + proj[9] * va.z + proj[13];
    const caz = proj[2] * va.x + proj[6] * va.y + proj[10] * va.z + proj[14];
    const caw = proj[3] * va.x + proj[7] * va.y + proj[11] * va.z + proj[15];
    const cbx = proj[0] * vb.x + proj[4] * vb.y + proj[8] * vb.z + proj[12];
    const cby = proj[1] * vb.x + proj[5] * vb.y + proj[9] * vb.z + proj[13];
    const cbz = proj[2] * vb.x + proj[6] * vb.y + proj[10] * vb.z + proj[14];
    const cbw = proj[3] * vb.x + proj[7] * vb.y + proj[11] * vb.z + proj[15];

    let tMin = 0;
    let tMax = 1;
    const clipPlane = (fa: number, fb: number): boolean => {
      if (fa < 0 && fb < 0) return false;
      if (fa < 0) {
        const t = fa / (fa - fb);
        if (t > tMin) tMin = t;
      } else if (fb < 0) {
        const t = fa / (fa - fb);
        if (t < tMax) tMax = t;
      }
      return tMin <= tMax;
    };
    if (
      !clipPlane(caw + cax, cbw + cbx) ||
      !clipPlane(caw - cax, cbw - cbx) ||
      !clipPlane(caw + cay, cbw + cby) ||
      !clipPlane(caw - cay, cbw - cby) ||
      !clipPlane(caw + caz, cbw + cbz) ||
      !clipPlane(caw - caz, cbw - cbz)
    ) {
      return;
    }
    if (tMax < 1) {
      const bx = va.x + (vb.x - va.x) * tMax;
      const by = va.y + (vb.y - va.y) * tMax;
      const bz = va.z + (vb.z - va.z) * tMax;
      if (tMin > 0) va.lerp(vb, tMin);
      vb.set(bx, by, bz);
    } else if (tMin > 0) {
      va.lerp(vb, tMin);
    }

    toScreen(va.x, va.y, va.z, sa);
    toScreen(vb.x, vb.y, vb.z, sb);
    const lenCss = Math.hypot(sb[0] - sa[0], sb[1] - sa[1]) / s;
    if (lenCss < 1e-4) return;

    // 屏幕均匀步长（透视下做透视校正，确保每一步都是精确的 0.5 CSS 像素）
    const steps = Math.max(2, Math.ceil(lenCss / 0.5));
    const waInv = !ortho ? -1 / Math.min(va.z, -1e-7) : 1;
    const wbInv = !ortho ? -1 / Math.min(vb.z, -1e-7) : 1;
    const tOf = (alpha: number) => (ortho ? alpha : (alpha * wbInv) / ((1 - alpha) * waInv + alpha * wbInv));

    const testAlpha = (alpha: number): boolean => {
      const t = tOf(alpha);
      const x = va.x + (vb.x - va.x) * t;
      const y = va.y + (vb.y - va.y) * t;
      const z = va.z + (vb.z - va.z) * t;
      toScreen(x, y, z, sp);
      return isPointVisible(x, y, z, sp[0], sp[1], skipMesh, skipT1, skipT2, skipExtra);
    };

    /** 在可见与不可见两个参数之间二分 5 次，将端点精确贴合到遮挡边界（误差 ≤ 0.016 CSS px） */
    const refineBoundary = (alphaVis: number, alphaOcc: number): number => {
      let v = alphaVis;
      let o = alphaOcc;
      for (let iter = 0; iter < 5; iter++) {
        const mid = (v + o) * 0.5;
        if (testAlpha(mid)) v = mid;
        else o = mid;
      }
      return v;
    };

    const emitAlpha = (a0: number, a1: number) => {
      const x0 = (sa[0] + (sb[0] - sa[0]) * a0) / s;
      const y0 = (sa[1] + (sb[1] - sa[1]) * a0) / s;
      const x1 = (sa[0] + (sb[0] - sa[0]) * a1) / s;
      const y1 = (sa[1] + (sb[1] - sa[1]) * a1) / s;
      if (Math.hypot(x1 - x0, y1 - y0) < 0.01) return;
      pieces.push([x0, y0, x1, y1]);
    };

    // 长直线段在光滑模糊区间内每隔 3 步做一次 BVH，若翻转则回补中间步，兼顾速度与零漏检
    const allowStride = depth !== null && useBvh && lenCss > 6;
    const vis = new Uint8Array(steps + 1);
    let lastChecked = -1;
    let lastDepthMin = 0;
    let lastDepthMax = 0;
    let lastAmbig = false;

    for (let i = 0; i <= steps; i++) {
      const alpha = i / steps;
      if (allowStride && lastAmbig && i < steps && i - lastChecked < 3) {
        const t = tOf(alpha);
        const x = va.x + (vb.x - va.x) * t;
        const y = va.y + (vb.y - va.y) * t;
        const z = va.z + (vb.z - va.z) * t;
        toScreen(x, y, z, sp);
        const px = Math.min(w - 1, Math.max(0, Math.floor(sp[0])));
        const py = Math.min(h - 1, Math.max(0, Math.floor(sp[1])));
        queryDepth3x3(px, py);
        const d = -z;
        const pw = pixelWorld * (ortho ? 1 : d);
        const jumpTol = pw * 2.5 + sceneDiag * 1e-4;
        if (Math.abs(depthStats.min - lastDepthMin) <= jumpTol && Math.abs(depthStats.max - lastDepthMax) <= jumpTol) {
          vis[i] = vis[lastChecked];
          continue;
        }
      }

      const v = testAlpha(alpha) ? 1 : 0;
      vis[i] = v;
      if (lastChecked >= 0 && i - lastChecked > 1 && v !== vis[lastChecked]) {
        // 中间发生了遮挡变化，补齐刚才跳过的采样点
        for (let k = lastChecked + 1; k < i; k++) vis[k] = testAlpha(k / steps) ? 1 : 0;
      }
      lastChecked = i;
      lastAmbig = lastWasAmbiguous;
      if (lastAmbig && depth) {
        lastDepthMin = depthStats.min;
        lastDepthMax = depthStats.max;
      }
    }

    let inRun = false;
    let runStartAlpha = 0;
    for (let i = 0; i <= steps; i++) {
      const v = vis[i] === 1;
      if (v && !inRun) {
        runStartAlpha = i === 0 ? 0 : refineBoundary(i / steps, (i - 1) / steps);
        inRun = true;
      } else if (!v && inRun) {
        const runEndAlpha = refineBoundary((i - 1) / steps, i / steps);
        emitAlpha(runStartAlpha, runEndAlpha);
        inRun = false;
      }
    }
    if (inRun) emitAlpha(runStartAlpha, 1);
  };

  const normalMatrix = new THREE.Matrix3();
  const instMat = new THREE.Matrix4();
  const worldMat = new THREE.Matrix4();
  const a = new THREE.Vector3();
  const b = new THREE.Vector3();
  const n1 = new THREE.Vector3();
  const n2 = new THREE.Vector3();
  const nEx = new THREE.Vector3();
  const toCam = new THREE.Vector3();
  const silhouette = bucketOf('silhouette');
  const crease = bucketOf('crease');
  const tangent = bucketOf('tangent');

  const processMeshInstance = (mesh: THREE.Mesh, m: THREE.Matrix4, edges: EdgeData | null) => {
    normalMatrix.getNormalMatrix(m);
    const tris = edges?.tris;
    const extraMap = edges?.extra ?? null;
    // STEP / IGES 有 B-rep 算好的折边：折边用它（并反查相邻三角形以防自遮挡），三角形的边只用来找轮廓线
    const sharp = mesh.geometry.userData.slSharpEdges as Float32Array | undefined;
    if (sharp) {
      for (let i = 0; i < sharp.length; i += 6) {
        const ax = sharp[i];
        const ay = sharp[i + 1];
        const az = sharp[i + 2];
        const bx = sharp[i + 3];
        const by = sharp[i + 4];
        const bz = sharp[i + 5];
        a.set(ax, ay, az).applyMatrix4(m);
        b.set(bx, by, bz).applyMatrix4(m);
        const ei = edges ? edges.lookupEdge(ax, ay, az, bx, by, bz) : -1;
        if (ei >= 0 && tris) {
          addSegment(a, b, crease, mesh, tris[ei * 2], tris[ei * 2 + 1], extraMap ? (extraMap.get(ei) ?? null) : null);
        } else {
          addSegment(a, b, crease, mesh);
        }
      }
    }
    if (edges && tris) {
      const d = edges.data;
      const edgeOnEps = 1e-4;
      for (let e = 0; e < edges.count; e++) {
        const o = e * 12;
        a.set(d[o], d[o + 1], d[o + 2]).applyMatrix4(m);
        b.set(d[o + 3], d[o + 4], d[o + 5]).applyMatrix4(m);
        let isSilhouette = false;
        const extraList = extraMap ? (extraMap.get(e) ?? null) : null;
        if (!Number.isNaN(d[o + 9])) {
          n1.set(d[o + 6], d[o + 7], d[o + 8]).applyMatrix3(normalMatrix);
          n2.set(d[o + 9], d[o + 10], d[o + 11]).applyMatrix3(normalMatrix);
          if (ortho) toCam.copy(camDir).negate();
          else toCam.copy(camPos).sub(a).add(camPos).sub(b).multiplyScalar(0.5);
          const lenCam = toCam.length() || 1;
          const c1 = n1.dot(toCam) / ((n1.length() || 1) * lenCam);
          const c2 = n2.dot(toCam) / ((n2.length() || 1) * lenCam);
          if (!extraList) {
            isSilhouette = (c1 > edgeOnEps && c2 <= edgeOnEps) || (c2 > edgeOnEps && c1 <= edgeOnEps);
          } else {
            let hasPos = c1 > edgeOnEps || c2 > edgeOnEps;
            let hasNegOrEdge = c1 <= edgeOnEps || c2 <= edgeOnEps;
            for (let k = 0; k < extraList.length && !(hasPos && hasNegOrEdge); k += 4) {
              nEx.set(extraList[k], extraList[k + 1], extraList[k + 2]).applyMatrix3(normalMatrix);
              const ck = nEx.dot(toCam) / ((nEx.length() || 1) * lenCam);
              if (ck > edgeOnEps) hasPos = true;
              else hasNegOrEdge = true;
            }
            isSilhouette = hasPos && hasNegOrEdge;
          }
        }
        const t1 = tris[e * 2];
        const t2 = tris[e * 2 + 1];
        if (isSilhouette) addSegment(a, b, silhouette, mesh, t1, t2, extraList);
        else if (edges.crease[e] && !sharp) addSegment(a, b, crease, mesh, t1, t2, extraList);
      }
    }
    const t = mesh.geometry.userData.slTangentEdges as Float32Array | undefined;
    if (t && options.tangentEdges !== false) {
      for (let i = 0; i < t.length; i += 6) {
        const ax = t[i];
        const ay = t[i + 1];
        const az = t[i + 2];
        const bx = t[i + 3];
        const by = t[i + 4];
        const bz = t[i + 5];
        a.set(ax, ay, az).applyMatrix4(m);
        b.set(bx, by, bz).applyMatrix4(m);
        const ei = edges ? edges.lookupEdge(ax, ay, az, bx, by, bz) : -1;
        if (ei >= 0 && tris) {
          addSegment(a, b, tangent, mesh, tris[ei * 2], tris[ei * 2 + 1], extraMap ? (extraMap.get(ei) ?? null) : null);
        } else {
          addSegment(a, b, tangent, mesh);
        }
      }
    }
  };

  forEachMesh(
    model,
    (mesh) => {
      const edges = edgeDataOf(mesh.geometry);
      if ((mesh as THREE.InstancedMesh).isInstancedMesh) {
        const inst = mesh as THREE.InstancedMesh;
        for (let k = 0; k < inst.count; k++) {
          inst.getMatrixAt(k, instMat);
          worldMat.multiplyMatrices(inst.matrixWorld, instMat);
          processMeshInstance(mesh, worldMat, edges);
        }
      } else {
        processMeshInstance(mesh, mesh.matrixWorld, edges);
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
    for (const points of chainSegments(bucket.pieces)) paths.push({ kind: bucket.kind, color: bucket.color, points });
  }
  return paths;
}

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
  const maxSize = Math.min(renderer.capabilities.maxTextureSize, 4096);
  const s = Math.min(scale, maxSize / Math.max(width, height));
  const w = Math.max(1, Math.round(width * s));
  const h = Math.max(1, Math.round(height * s));
  camera.updateMatrixWorld();
  scene.updateMatrixWorld();
  const depth = renderDepth(renderer, scene, camera, w, h);
  return extractLineArtCore({
    model,
    camera,
    width,
    height,
    depth,
    depthScale: s,
    depthW: w,
    depthH: h,
    clippingPlanes: renderer.clippingPlanes ?? [],
    options,
  });
}

/** 纯 BVH 离线提取可见线（无 WebGL 依赖，便于自动化测试与无头验证） */
export function extractLineArtBvh(
  model: THREE.Object3D,
  camera: THREE.PerspectiveCamera | THREE.OrthographicCamera,
  width: number,
  height: number,
  options: LineArtOptions = {},
  clippingPlanes: THREE.Plane[] = [],
): LineArtPath[] {
  const s = options.scale ?? 2;
  const w = Math.max(1, Math.round(width * s));
  const h = Math.max(1, Math.round(height * s));
  return extractLineArtCore({
    model,
    camera,
    width,
    height,
    depth: null,
    depthScale: s,
    depthW: w,
    depthH: h,
    clippingPlanes,
    options,
  });
}

// ───────────────────────── 线稿优化 ─────────────────────────

export interface LineArtOptimizeOptions {
  /** 两条近似平行的线靠得比这个距离（CSS 像素）还近就算一条，后画的那条被剪掉；0 = 仅去除完全重合的重复线 */
  mergeDistance: number;
  /** 比这个长度（CSS 像素）还短的孤立线段直接丢掉（导出后是一个个小圆点） */
  minLength: number;
  /** 可选：各类线的实际描边宽度（CSS 像素），传入后自动按两线实际描边重叠半径合并成单线 */
  strokeWidths?: Partial<Record<LineKind, number>>;
  /** 可选：按描边宽度合并的倍率（默认在传了 strokeWidths 且 mergeDistance > 0 时为 1；0 = 仅精确去重） */
  strokeMergeFactor?: number;
  /** 可选：将外轮廓（silhouette）与折边（crease）统一连接为连续路径（统一线宽导出时消除跨类断点） */
  unifyOutlines?: boolean;
}

const KIND_PRIORITY: Record<LineKind, number> = { silhouette: 0, crease: 1, line: 2, tangent: 3 };

function polylineLength(p: number[]): number {
  let len = 0;
  for (let i = 2; i < p.length; i += 2) len += Math.hypot(p[i] - p[i - 2], p[i + 1] - p[i - 1]);
  return len;
}

/** 开放折线的 Douglas–Peucker（使用点到线段距离，防止近闭合曲线误删点） */
function douglasPeuckerOpen(points: number[], epsilon: number): number[] {
  const n = points.length / 2;
  if (n <= 2 || epsilon <= 0) return points;
  const keep = new Uint8Array(n);
  keep[0] = keep[n - 1] = 1;
  const stack: [number, number][] = [[0, n - 1]];
  const eps2 = epsilon * epsilon;
  while (stack.length) {
    const [a, b] = stack.pop()!;
    const ax = points[a * 2];
    const ay = points[a * 2 + 1];
    const bx = points[b * 2];
    const by = points[b * 2 + 1];
    const dx = bx - ax;
    const dy = by - ay;
    const len2 = dx * dx + dy * dy;
    let worst = -1;
    let worstD2 = eps2;
    for (let i = a + 1; i < b; i++) {
      const px = points[i * 2];
      const py = points[i * 2 + 1];
      let d2: number;
      if (len2 < 1e-12) {
        const ex = px - ax;
        const ey = py - ay;
        d2 = ex * ex + ey * ey;
      } else {
        const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / len2));
        const ex = px - (ax + dx * t);
        const ey = py - (ay + dy * t);
        d2 = ex * ex + ey * ey;
      }
      if (d2 > worstD2) {
        worstD2 = d2;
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
 * 闭环安全的 Douglas–Peucker：
 * - 对开放折线直接简化
 * - 对闭合环（如字母 O / B / P 的内外轮廓），从最尖锐拐角与最远对跖点拆成两段分别简化再合拢，
 *   绝不会把闭合环坍缩成一个点
 */
function douglasPeucker(points: number[], epsilon: number): number[] {
  const n = points.length / 2;
  if (n <= 2 || epsilon <= 0) return points;
  if (!isClosedPoints(points, 1e-2)) return douglasPeuckerOpen(points, epsilon);
  const m = n - 1; // 去掉末尾重复起点后的顶点数
  if (m < 3) return points;

  // 找最尖锐的拐角作为环起点（保护矩形/字母尖角）；全圆弧则自然落在第一个最弯曲点
  let k1 = 0;
  let minDot = 2;
  for (let i = 0; i < m; i++) {
    const prev = (i + m - 1) % m;
    const next = (i + 1) % m;
    const v1x = points[i * 2] - points[prev * 2];
    const v1y = points[i * 2 + 1] - points[prev * 2 + 1];
    const v2x = points[next * 2] - points[i * 2];
    const v2y = points[next * 2 + 1] - points[i * 2 + 1];
    const l1 = Math.hypot(v1x, v1y);
    const l2 = Math.hypot(v2x, v2y);
    if (l1 < 1e-6 || l2 < 1e-6) continue;
    const dot = (v1x * v2x + v1y * v2y) / (l1 * l2);
    if (dot < minDot) {
      minDot = dot;
      k1 = i;
    }
  }

  // 找距 k1 最远的顶点作为另一拆分点
  let k2 = (k1 + Math.floor(m / 2)) % m;
  let maxDist2 = -1;
  const x1 = points[k1 * 2];
  const y1 = points[k1 * 2 + 1];
  for (let i = 0; i < m; i++) {
    if (i === k1) continue;
    const dx = points[i * 2] - x1;
    const dy = points[i * 2 + 1] - y1;
    const d2 = dx * dx + dy * dy;
    if (d2 > maxDist2) {
      maxDist2 = d2;
      k2 = i;
    }
  }

  const arc1: number[] = [];
  for (let i = k1; ; i = (i + 1) % m) {
    arc1.push(points[i * 2], points[i * 2 + 1]);
    if (i === k2) break;
  }
  const arc2: number[] = [];
  for (let i = k2; ; i = (i + 1) % m) {
    arc2.push(points[i * 2], points[i * 2 + 1]);
    if (i === k1) break;
  }

  const s1 = douglasPeuckerOpen(arc1, epsilon);
  const s2 = douglasPeuckerOpen(arc2, epsilon);
  const combined = [...s1, ...s2.slice(2)];
  // 确保非退化闭环至少保留 3 个不同顶点 + 闭合点
  if (combined.length < 8) return points;
  combined[combined.length - 2] = combined[0];
  combined[combined.length - 1] = combined[1];
  return combined;
}

/** 计算开放折线起点或终点的外向单位切线 */
function endpointDir(pts: number[], atEnd: boolean): [number, number] {
  const n = pts.length;
  if (atEnd) {
    for (let i = n - 4; i >= 0; i -= 2) {
      const dx = pts[n - 2] - pts[i];
      const dy = pts[n - 1] - pts[i + 1];
      const len = Math.hypot(dx, dy);
      if (len > 1e-5) return [dx / len, dy / len];
    }
  } else {
    for (let i = 2; i < n; i += 2) {
      const dx = pts[0] - pts[i];
      const dy = pts[1] - pts[i + 1];
      const len = Math.hypot(dx, dy);
      if (len > 1e-5) return [dx / len, dy / len];
    }
  }
  return [1, 0];
}

/**
 * 安全拼接同类同色开放折线：
 * - 已闭合的环直接保留，绝不扯开或拼接到其他路径
 * - 极近端点（≤ 0.2 px）按切线最顺接优先合并
 * - 稍宽微小断缝（≤ bridgeTol）仅在两端切线与连线三者平滑共线时才桥接，且保留拐角顶点，绝不跨笔画乱连
 */
function joinPaths(paths: LineArtPath[], merge: number): LineArtPath[] {
  const groups = new Map<string, LineArtPath[]>();
  for (const p of paths) {
    if (p.points.length < 4) continue;
    const k = `${p.kind}|${p.color ?? ''}`;
    let g = groups.get(k);
    if (!g) groups.set(k, (g = []));
    g.push(p);
  }

  const tightTol = 0.2;
  const bridgeTol = merge > 0 ? Math.min(0.6, Math.max(0.25, merge * 0.45)) : 0.25;
  const out: LineArtPath[] = [];
  const invCell = 1 / bridgeTol;
  const cellKey = (cx: number, cy: number) => (cx + 1048576) * 2097152 + (cy + 1048576);

  for (const group of groups.values()) {
    const open: LineArtPath[] = [];
    for (const p of group) {
      if (isClosedPoints(p.points, 0.1)) out.push(p);
      else open.push(p);
    }
    if (!open.length) continue;

    // 端点编码：idx * 2 + endBit（0 = 起点，1 = 终点）
    const ends = new Map<number, number[]>();
    const addEnd = (x: number, y: number, code: number) => {
      const k = cellKey(Math.floor(x * invCell), Math.floor(y * invCell));
      const list = ends.get(k);
      if (list) list.push(code);
      else ends.set(k, [code]);
    };
    for (let i = 0; i < open.length; i++) {
      const pts = open[i].points;
      addEnd(pts[0], pts[1], i * 2);
      addEnd(pts[pts.length - 2], pts[pts.length - 1], i * 2 + 1);
    }

    const used = new Uint8Array(open.length);

    /**
     * 找最匹配 (x, y) 且顺着外向切线 (dirX, dirY) 接续的开放折线。
     * 返回 { pts, dropFirst }：极近时合并重叠端点，桥接时保留两端顶点以免切掉圆角/拐角。
     */
    const takeBest = (x: number, y: number, dirX: number, dirY: number): { pts: number[]; dropFirst: boolean } | null => {
      const cx = Math.floor(x * invCell);
      const cy = Math.floor(y * invCell);
      let bestIdx = -1;
      let bestEnd = 0;
      let bestDist = Infinity;
      let bestScore = -Infinity;

      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          const list = ends.get(cellKey(cx + dx, cy + dy));
          if (!list) continue;
          for (let m = 0; m < list.length; m++) {
            const code = list[m];
            const idx = code >> 1;
            if (used[idx]) continue;
            const endBit = code & 1;
            const q = open[idx].points;
            const n = q.length;
            const ex = endBit === 0 ? q[0] : q[n - 2];
            const ey = endBit === 0 ? q[1] : q[n - 1];
            const dist = Math.hypot(ex - x, ey - y);
            if (dist > bridgeTol) continue;

            // 对方沿「从此端点出发」的切线方向
            const [odx, ody] = endpointDir(q, endBit === 1);
            const nextDirX = -odx;
            const nextDirY = -ody;
            const dotTangents = dirX * nextDirX + dirY * nextDirY;
            if (dotTangents < -0.985) continue;

            if (dist > tightTol) {
              // 较宽缝隙：要求两端切线及桥接方向三者顺滑对齐，避免跨平行笔画乱接
              const bx = (ex - x) / dist;
              const by = (ey - y) / dist;
              if (dirX * bx + dirY * by < 0.85 || bx * nextDirX + by * nextDirY < 0.85 || dotTangents < 0.8) continue;
            }

            // 极近端点始终优于远端点；距离相近时切线更平顺者胜出
            const tierBonus = dist <= tightTol ? 4 : 0;
            const score = tierBonus + dotTangents - dist * 2;
            if (score > bestScore) {
              bestScore = score;
              bestIdx = idx;
              bestEnd = endBit;
              bestDist = dist;
            }
          }
        }
      }

      if (bestIdx < 0) return null;
      used[bestIdx] = 1;
      const q = open[bestIdx].points;
      const n = q.length;
      const ordered: number[] = [];
      if (bestEnd === 0) {
        for (let j = 0; j < n; j++) ordered.push(q[j]);
      } else {
        for (let j = n - 2; j >= 0; j -= 2) ordered.push(q[j], q[j + 1]);
      }
      return { pts: ordered, dropFirst: bestDist <= 0.12 };
    };

    for (let i = 0; i < open.length; i++) {
      if (used[i]) continue;
      used[i] = 1;
      const line = [...open[i].points];

      // 往尾部接
      for (;;) {
        const [dx, dy] = endpointDir(line, true);
        const hit = takeBest(line[line.length - 2], line[line.length - 1], dx, dy);
        if (!hit) break;
        const start = hit.dropFirst ? 2 : 0;
        for (let j = start; j < hit.pts.length; j++) line.push(hit.pts[j]);
        if (line.length >= 8 && Math.hypot(line[0] - line[line.length - 2], line[1] - line[line.length - 1]) <= tightTol) {
          line[line.length - 2] = line[0];
          line[line.length - 1] = line[1];
          break;
        }
      }

      // 若未闭合，再往头部接
      const head: number[] = [];
      if (!isClosedPoints(line, tightTol)) {
        const prefix = [...line];
        let hx = prefix[0];
        let hy = prefix[1];
        let [hdx, hdy] = endpointDir(prefix, false);
        for (;;) {
          const hit = takeBest(hx, hy, hdx, hdy);
          if (!hit) break;
          const start = hit.dropFirst ? 2 : 0;
          for (let j = start; j < hit.pts.length; j += 2) head.push(hit.pts[j], hit.pts[j + 1]);
          if (head.length >= 2) {
            const nx = head[head.length - 2];
            const ny = head[head.length - 1];
            const [odx, ody] = endpointDir(hit.pts, true);
            hx = nx;
            hy = ny;
            hdx = odx;
            hdy = ody;
          }
          if (Math.hypot(hx - line[line.length - 2], hy - line[line.length - 1]) <= tightTol) {
            head[head.length - 2] = line[line.length - 2];
            head[head.length - 1] = line[line.length - 1];
            break;
          }
        }
      }

      const full: number[] = [];
      for (let j = head.length - 2; j >= 0; j -= 2) full.push(head[j], head[j + 1]);
      full.push(...line);

      // 若首尾非常接近（或顺滑闭合），收拢成严格闭环
      if (full.length >= 8) {
        const gap = Math.hypot(full[0] - full[full.length - 2], full[1] - full[full.length - 1]);
        if (gap <= tightTol) {
          full[full.length - 2] = full[0];
          full[full.length - 1] = full[1];
        } else if (gap <= bridgeTol) {
          const [dEndX, dEndY] = endpointDir(full, true);
          const [dStartX, dStartY] = endpointDir(full, false);
          const bx = (full[0] - full[full.length - 2]) / gap;
          const by = (full[1] - full[full.length - 1]) / gap;
          if (dEndX * bx + dEndY * by >= 0.85 && bx * -dStartX + by * -dStartY >= 0.85) {
            full.push(full[0], full[1]);
          }
        }
      }
      out.push({ kind: open[i].kind, color: open[i].color, points: full });
    }
  }
  return out;
}

/**
 * 让线稿在小尺寸下也干净，且不破坏字母与精细转角：
 * - 方向感知 + 区间精确的重叠线合并：仅合并近似平行（≤ 25°）且在投影区间内真正重合的重复线，
 *   绝不在垂直拐角、T 字路口、轮廓↔折边衔接处咬出白缝
 * - 二分精化修剪端点，无缝贴合覆盖线
 * - 闭环安全的 Douglas–Peucker 简化（保护字母 O / B / P 的内外闭环与圆弧平滑度）
 * - 去掉孤立碎点与重线残留毛刺
 */
export function optimizeLineArtPaths(paths: LineArtPath[], options: LineArtOptimizeOptions): LineArtPath[] {
  const merge = Math.max(0, options.mergeDistance);
  const strokeWidths = options.strokeWidths;
  const strokeFactor =
    options.strokeMergeFactor !== undefined
      ? Math.max(0, options.strokeMergeFactor)
      : strokeWidths && merge > 0
        ? 1
        : 0;
  const halfWidthOf = (kind: LineKind): number => ((strokeWidths?.[kind] ?? 0) * 0.5);
  let maxStrokeWidth = 0;
  if (strokeWidths) {
    for (const w of Object.values(strokeWidths)) {
      if (w && w > maxStrokeWidth) maxStrokeWidth = w;
    }
  }
  const maxRadius = Math.max(EXACT_DEDUP_TOL, merge, maxStrokeWidth * strokeFactor);
  const mergingNear = merge > 0 || strokeFactor > 0;
  const dpEps = !mergingNear ? 0.05 : Math.min(0.18, Math.max(0.06, maxRadius * 0.12));

  // 已保留线段存入空间哈希，每条存 8 个数：ax, ay, bx, by, ux, uy, len, halfWidth
  const bucket = Math.max(maxRadius * 3, 4);
  const hash = new Map<number, number[]>();
  const hashKey = (cx: number, cy: number) => (cx + 1048576) * 2097152 + (cy + 1048576);
  const addStoredSegment = (ax: number, ay: number, bx: number, by: number, halfW: number) => {
    const dx = bx - ax;
    const dy = by - ay;
    const len = Math.hypot(dx, dy);
    if (len < 1e-4) return;
    const ux = dx / len;
    const uy = dy / len;
    const x0 = Math.floor((Math.min(ax, bx) - maxRadius) / bucket);
    const x1 = Math.floor((Math.max(ax, bx) + maxRadius) / bucket);
    const y0 = Math.floor((Math.min(ay, by) - maxRadius) / bucket);
    const y1 = Math.floor((Math.max(ay, by) + maxRadius) / bucket);
    for (let cy = y0; cy <= y1; cy++) {
      for (let cx = x0; cx <= x1; cx++) {
        const k = hashKey(cx, cy);
        let list = hash.get(k);
        if (!list) hash.set(k, (list = []));
        list.push(ax, ay, bx, by, ux, uy, len, halfW);
      }
    }
  };

  const endTol = 1e-3;
  // 当前折线已扫描通过的自身线段，每条 9 个数：ax, ay, bx, by, ux, uy, len, arcStart, arcEnd
  const selfSegs: number[] = [];

  const minCoverCos = Math.min(PARALLEL_COS, EXACT_PARALLEL_COS);
  /**
   * 覆盖分级：
   * - 0 = 可见
   * - 1 = 近平行合并覆盖（夹角 ≤ 6° 且垂直距离 ≤ limit）
   * - 2 = 精确重合覆盖（夹角 ≤ 2° 且垂直距离 ≤ 0.12px，完全叠画）
   */
  const coverLevelAt = (
    x: number,
    y: number,
    dirX: number,
    dirY: number,
    candHalfW: number,
    sampleArc: number,
    totalArc: number,
    isClosed: boolean,
  ): 0 | 1 | 2 => {
    let level: 0 | 1 | 2 = 0;
    // 1. 检查已保留的其他折线（按实际描边重叠半径或固定 merge 距离，且始终执行精确重合去重）
    const list = hash.get(hashKey(Math.floor(x / bucket), Math.floor(y / bucket)));
    if (list) {
      for (let i = 0; i < list.length; i += 8) {
        const ux = list[i + 4];
        const uy = list[i + 5];
        const absDot = Math.abs(dirX * ux + dirY * uy);
        if (absDot < minCoverCos) continue;
        const ax = list[i];
        const ay = list[i + 1];
        const len = list[i + 6];
        const rx = x - ax;
        const ry = y - ay;
        // 投影必须落在已有线段内部（不向端点外扩张 merge 半径），轮廓接折边处零缺口
        const s = rx * ux + ry * uy;
        if (s < -endTol || s > len + endTol) continue;
        const perp = Math.abs(rx * uy - ry * ux);
        if (absDot >= EXACT_PARALLEL_COS && perp <= EXACT_DEDUP_TOL) return 2;
        if (absDot >= PARALLEL_COS) {
          const existHalfW = list[i + 7];
          const strokeLimit = strokeFactor > 0 ? (existHalfW + candHalfW) * strokeFactor : 0;
          const limit = Math.max(EXACT_DEDUP_TOL, merge, strokeLimit);
          if (perp <= limit) level = 1;
        }
      }
    }

    // 2. 检查同一条折线自身较早经过的线段（消除薄管/薄板 U 形回折与原路折返的自我重叠）
    if (selfSegs.length > 0) {
      const selfLimit = Math.max(EXACT_DEDUP_TOL, merge, strokeFactor > 0 ? candHalfW * 2 * strokeFactor : 0);
      const selfGuard = Math.max(selfLimit * 2.5, 1.5);
      for (let i = 0; i < selfSegs.length; i += 9) {
        // 只与当前位置之前已经过并保留的自身线段比较，保证二分精化与扫描期状态完全一致
        if (selfSegs[i + 8] > sampleArc + 1e-4) break;
        const ux = selfSegs[i + 4];
        const uy = selfSegs[i + 5];
        const dot = dirX * ux + dirY * uy;
        const absDot = Math.abs(dot);
        if (absDot < minCoverCos) continue;
        const ax = selfSegs[i];
        const ay = selfSegs[i + 1];
        const len = selfSegs[i + 6];
        const rx = x - ax;
        const ry = y - ay;
        const s = rx * ux + ry * uy;
        if (s < -endTol || s > len + endTol) continue;
        const perp = Math.abs(rx * uy - ry * ux);
        // 严格 180° 原路折返：哪怕紧邻折返点也必定是重复叠画
        if (dot < -0.99 && perp <= EXACT_DEDUP_TOL) return 2;
        if (absDot >= EXACT_PARALLEL_COS && perp <= EXACT_DEDUP_TOL) {
          const footArc = selfSegs[i + 7] + Math.max(0, Math.min(len, s));
          const rawDiff = Math.abs(sampleArc - footArc);
          const arcDist = isClosed ? Math.min(rawDiff, totalArc - rawDiff) : rawDiff;
          if (arcDist > selfGuard) return 2;
        }
        if (absDot >= PARALLEL_COS && perp <= selfLimit) {
          const footArc = selfSegs[i + 7] + Math.max(0, Math.min(len, s));
          const rawDiff = Math.abs(sampleArc - footArc);
          const arcDist = isClosed ? Math.min(rawDiff, totalArc - rawDiff) : rawDiff;
          if (arcDist > selfGuard) level = 1;
        }
      }
    }
    return level;
  };

  /** 判断可见样本是否仍位于某条近平行覆盖线段投影区间内（即从侧向离开合并管而非从端点续接） */
  const isSidewaysExit = (x: number, y: number, dirX: number, dirY: number, candHalfW: number): boolean => {
    const list = hash.get(hashKey(Math.floor(x / bucket), Math.floor(y / bucket)));
    if (!list) return false;
    for (let i = 0; i < list.length; i += 8) {
      const ux = list[i + 4];
      const uy = list[i + 5];
      if (Math.abs(dirX * ux + dirY * uy) < PARALLEL_COS) continue;
      const ax = list[i];
      const ay = list[i + 1];
      const len = list[i + 6];
      const rx = x - ax;
      const ry = y - ay;
      const s = rx * ux + ry * uy;
      if (s < -endTol || s > len + endTol) continue;
      const existHalfW = list[i + 7];
      const strokeLimit = strokeFactor > 0 ? (existHalfW + candHalfW) * strokeFactor : 0;
      const limit = Math.max(EXACT_DEDUP_TOL, merge, strokeLimit);
      const perp = Math.abs(rx * uy - ry * ux);
      if (perp <= limit * 2.5 + 0.5) return true;
    }
    return false;
  };

  const order = joinPaths(paths, mergingNear ? maxRadius : 0)
    .map((p) => ({ p, len: polylineLength(p.points) }))
    .sort((a, b) => KIND_PRIORITY[a.p.kind] - KIND_PRIORITY[b.p.kind] || b.len - a.len);

  const out: LineArtPath[] = [];
  const sampleStep = mergingNear ? Math.min(0.4, Math.max(0.15, maxRadius * 0.25)) : 0.5;

  for (const { p, len: totalArc } of order) {
    const pts = p.points;
    if (pts.length < 4) continue;
    const candHalfW = halfWidthOf(p.kind);
    const closed = isClosedPoints(pts, 0.08);
    selfSegs.length = 0;

    // 逐段采样并保留每段真实方向；只有确实出现覆盖时才做精确裁剪，未受覆盖的路径原样保留全部顶点
    interface SampleMeta {
      x: number;
      y: number;
      ax: number;
      ay: number;
      bx: number;
      by: number;
      ux: number;
      uy: number;
      t: number;
      arcStart: number;
      segLen: number;
      level: 0 | 1 | 2;
      hidden: boolean;
      exactOnly: boolean;
    }
    const samples: SampleMeta[] = [];
    let anyHidden = false;
    let allHidden = true;
    let curArc = 0;

    for (let i = 0; i + 3 < pts.length; i += 2) {
      const ax = pts[i];
      const ay = pts[i + 1];
      const bx = pts[i + 2];
      const by = pts[i + 3];
      const segLen = Math.hypot(bx - ax, by - ay);
      if (segLen < 1e-5) continue;
      const ux = (bx - ax) / segLen;
      const uy = (by - ay) / segLen;
      const n = Math.max(1, Math.ceil(segLen / sampleStep));
      let segHasVisible = false;
      for (let j = 0; j <= n; j++) {
        // 避免在拐角处合并前后两段不同方向的采样点：始终分别测试首尾点，确保方向准确
        const t = j / n;
        const x = ax + (bx - ax) * t;
        const y = ay + (by - ay) * t;
        const lvl = coverLevelAt(x, y, ux, uy, candHalfW, curArc + t * segLen, totalArc, closed);
        const h = lvl > 0;
        if (h) anyHidden = true;
        else {
          allHidden = false;
          segHasVisible = true;
        }
        samples.push({ x, y, ax, ay, bx, by, ux, uy, t, arcStart: curArc, segLen, level: lvl, hidden: h, exactOnly: lvl === 2 });
      }
      if (segHasVisible) {
        selfSegs.push(ax, ay, bx, by, ux, uy, segLen, curArc, curArc + segLen);
      }
      curArc += segLen;
    }

    if (allHidden || samples.length < 2) continue;

    // 锐角汇合/拐角保护：对于部分可见的折线，如果一段仅因「近平行距离」被标为 level=1 的区间
    // 是从侧向与可见段汇合或分离（典型如锐角转角、圆弧切入轮廓线），保留该过渡段直到精确重合点（level=2）
    // 或真实顶点，彻底消除锐角端点的悬空断线。
    if (anyHidden && mergingNear) {
      let idx = 0;
      while (idx < samples.length) {
        if (samples[idx].level !== 1) {
          idx++;
          continue;
        }
        const start = idx;
        while (idx < samples.length && samples[idx].level === 1) idx++;
        const end = idx - 1;
        const prevVis = start > 0 && samples[start - 1].level === 0 ? samples[start - 1] : null;
        const nextVis = end + 1 < samples.length && samples[end + 1].level === 0 ? samples[end + 1] : null;
        const sideways =
          (prevVis !== null && isSidewaysExit(prevVis.x, prevVis.y, prevVis.ux, prevVis.uy, candHalfW)) ||
          (nextVis !== null && isSidewaysExit(nextVis.x, nextVis.y, nextVis.ux, nextVis.uy, candHalfW));
        if (sideways) {
          for (let m = start; m <= end; m++) {
            samples[m].hidden = false;
            samples[m].exactOnly = true;
          }
        }
      }
      anyHidden = samples.some((s) => s.hidden);
    }

    if (!anyHidden) {
      if (totalArc < options.minLength) continue;
      const simple = douglasPeucker(pts, dpEps);
      if (simple.length < 4) continue;
      for (let k = 0; k + 3 < simple.length; k += 2) addStoredSegment(simple[k], simple[k + 1], simple[k + 2], simple[k + 3], candHalfW);
      out.push({ kind: p.kind, color: p.color, points: simple.map(round) });
      continue;
    }

    /** 在同一原始线段内的相邻可见/被覆盖采样之间二分 5 次，把裁剪断点贴死到覆盖线边界 */
    const refineTrim = (visSample: SampleMeta, hidSample: SampleMeta): [number, number] => {
      if (visSample.ax !== hidSample.ax || visSample.ay !== hidSample.ay || visSample.bx !== hidSample.bx || visSample.by !== hidSample.by) {
        return [visSample.x, visSample.y];
      }
      const minLevel = visSample.exactOnly || hidSample.level === 2 ? 2 : 1;
      let tv = visSample.t;
      let th = hidSample.t;
      const { ax, ay, bx, by, ux, uy, arcStart, segLen } = visSample;
      for (let iter = 0; iter < 5; iter++) {
        const tm = (tv + th) * 0.5;
        if (coverLevelAt(ax + (bx - ax) * tm, ay + (by - ay) * tm, ux, uy, candHalfW, arcStart + tm * segLen, totalArc, closed) >= minLevel) {
          th = tm;
        } else {
          tv = tm;
        }
      }
      const tMid = (tv + th) * 0.5;
      return [ax + (bx - ax) * tMid, ay + (by - ay) * tMid];
    };

    interface Run {
      points: number[];
      startTrimmed: boolean;
      endTrimmed: boolean;
    }
    const runs: Run[] = [];
    let cur: Run | null = null;
    const pushPoint = (arr: number[], x: number, y: number) => {
      const n = arr.length;
      if (n >= 2 && Math.hypot(x - arr[n - 2], y - arr[n - 1]) < 1e-4) return;
      arr.push(x, y);
    };

    for (let k = 0; k < samples.length; k++) {
      const curS = samples[k];
      if (!curS.hidden) {
        if (!cur) {
          cur = { points: [], startTrimmed: k > 0, endTrimmed: false };
          if (k > 0) {
            const [bx, by] = refineTrim(curS, samples[k - 1]);
            pushPoint(cur.points, bx, by);
          }
        }
        pushPoint(cur.points, curS.x, curS.y);
      } else if (cur) {
        const [ex, ey] = refineTrim(samples[k - 1], curS);
        pushPoint(cur.points, ex, ey);
        cur.endTrimmed = true;
        runs.push(cur);
        cur = null;
      }
    }
    if (cur) runs.push(cur);

    // 闭环在任意起点处刚好都可见时，把首尾两段重新缝合，避免闭环在任意接缝处被一刀切开
    if (closed && runs.length >= 2 && !runs[0].startTrimmed && !runs[runs.length - 1].endTrimmed) {
      const first = runs[0];
      const last = runs.pop()!;
      const mergedPts = [...last.points];
      for (let j = 0; j < first.points.length; j += 2) pushPoint(mergedPts, first.points[j], first.points[j + 1]);
      runs[0] = { points: mergedPts, startTrimmed: last.startTrimmed, endTrimmed: first.endTrimmed };
    }

    const sliverLimit = mergingNear ? Math.max(options.minLength, maxRadius * 1.4) : Math.min(0.25, options.minLength);
    for (const r of runs) {
      if (r.points.length < 4) continue;
      const len = polylineLength(r.points);
      if (!r.startTrimmed && !r.endTrimmed) {
        if (len < options.minLength) continue;
      } else if (r.startTrimmed && r.endTrimmed) {
        // 两端都被平行线盖住的极短残留段只是重线毛刺，直接丢弃，避免平行线变成断断续续的小短点
        if (len < sliverLimit) continue;
      } else {
        // 一端接在覆盖线、一端向外延伸的合法续接段保留（仅过滤极微浮点噪声）
        if (len < Math.min(0.25, options.minLength)) continue;
      }
      const simple = douglasPeucker(r.points, dpEps);
      if (simple.length < 4) continue;
      for (let k = 0; k + 3 < simple.length; k += 2) addStoredSegment(simple[k], simple[k + 1], simple[k + 2], simple[k + 3], candHalfW);
      out.push({ kind: p.kind, color: p.color, points: simple.map(round) });
    }
  }
  if (options.unifyOutlines) {
    const unified = out.map((p) => (p.kind === 'crease' ? { ...p, kind: 'silhouette' as LineKind } : p));
    return joinPaths(unified, mergingNear ? Math.min(maxRadius, 0.5) : 0).map((p) => ({
      ...p,
      points: simplifyCollinear(p.points).map(round),
    }));
  }
  return out;
}

export function optimizeLineArt(art: LineArt, options: LineArtOptimizeOptions): LineArt {
  return { ...art, views: art.views.map((v) => ({ ...v, paths: optimizeLineArtPaths(v.paths, options) })) };
}
