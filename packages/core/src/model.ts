import * as THREE from 'three';
import type { ExportQuality } from './types';

/**
 * 模型约定（所有格式的解析器最终都产出符合这些约定的 three.js 对象树）：
 *
 * - userData.slPart = true      零件：爆炸、选中的最小单位。零件下面不会再有零件。
 * - userData.slInternal = true  内部辅助对象（例如边线），不进模型树、不参与拾取和爆炸。
 * - userData.slNameKey          名称为空时 UI 用来显示占位名称的 i18n key。
 * - userData.slProps            零件属性（字符串键值对），显示在属性面板。
 * - userData.slOrig             零件的原始材质（显示模式切换时用来还原）。
 * - userData.slAnnotation       注释对象（图纸文字），不受显示模式影响、不计入三角面。
 * - userData.slAutoColor        跟随主题变色的线条 / 文字（CAD 的 7 号色）。
 */

export function isPart(o: THREE.Object3D): boolean {
  return o.userData.slPart === true;
}

export function isInternal(o: THREE.Object3D): boolean {
  return o.userData.slInternal === true;
}

/** 实体网格（不含图纸文字这类注释） */
export function isRenderableMesh(o: THREE.Object3D): o is THREE.Mesh {
  return (o as THREE.Mesh).isMesh === true && !isInternal(o) && o.userData.slAnnotation !== true;
}

/** 线段对象（图纸的线条），不含内部的边线 */
export function isLineObject(o: THREE.Object3D): o is THREE.LineSegments {
  return (o as THREE.Line).isLine === true && !isInternal(o);
}

/** 点云对象（PCD / XYZ / 纯点云 PLY / Rhino PointCloud） */
export function isPointsObject(o: THREE.Object3D): o is THREE.Points {
  return (o as THREE.Points).isPoints === true && !isInternal(o);
}

/** 所有会画出来的内容：网格、注释、线条、点云 */
export function isRenderable(o: THREE.Object3D): o is THREE.Mesh | THREE.LineSegments | THREE.Points {
  return !isInternal(o) && ((o as THREE.Mesh).isMesh === true || (o as THREE.Line).isLine === true || (o as THREE.Points).isPoints === true);
}

export function contentChildren(o: THREE.Object3D): THREE.Object3D[] {
  return o.children.filter((c) => !isInternal(c));
}

/** 遍历对象下的所有可渲染网格（跳过内部辅助对象） */
export function forEachMesh(
  root: THREE.Object3D,
  fn: (mesh: THREE.Mesh) => void,
  visibleOnly = false,
): void {
  const visit = (o: THREE.Object3D) => {
    if (isInternal(o)) return;
    if (visibleOnly && !o.visible) return;
    if (isRenderableMesh(o)) fn(o);
    for (const c of o.children) visit(c);
  };
  visit(root);
}

export function forEachRenderable(
  root: THREE.Object3D,
  fn: (o: THREE.Mesh | THREE.LineSegments | THREE.Points) => void,
  visibleOnly = false,
): void {
  const visit = (o: THREE.Object3D) => {
    if (isInternal(o)) return;
    if (visibleOnly && !o.visible) return;
    if (isRenderable(o)) fn(o);
    for (const c of o.children) visit(c);
  };
  visit(root);
}

export function forEachLine(root: THREE.Object3D, fn: (line: THREE.LineSegments) => void): void {
  forEachRenderable(root, (o) => {
    if (isLineObject(o)) fn(o);
  });
}

export function forEachPoints(root: THREE.Object3D, fn: (pts: THREE.Points) => void): void {
  forEachRenderable(root, (o) => {
    if (isPointsObject(o)) fn(o);
  });
}

export function containsPart(o: THREE.Object3D): boolean {
  if (isPart(o)) return true;
  return contentChildren(o).some(containsPart);
}

export function collectParts(root: THREE.Object3D): THREE.Object3D[] {
  const parts: THREE.Object3D[] = [];
  const visit = (o: THREE.Object3D) => {
    if (isInternal(o)) return;
    if (isPart(o)) {
      parts.push(o);
      return;
    }
    for (const c of o.children) visit(c);
  };
  visit(root);
  return parts;
}

export function isAncestorOrSelf(ancestor: THREE.Object3D, o: THREE.Object3D | null): boolean {
  for (let cur = o; cur; cur = cur.parent) if (cur === ancestor) return true;
  return false;
}

const _tmpBox = new THREE.Box3();
const _tmpMat = new THREE.Matrix4();

/**
 * 计算对象的包围盒。
 * @param space 可选：把结果变换到这个坐标系（传入该坐标系 matrixWorld 的逆矩阵）
 */
export function boxOf(
  obj: THREE.Object3D,
  visibleOnly = false,
  space: THREE.Matrix4 | null = null,
): THREE.Box3 {
  const box = new THREE.Box3();
  forEachRenderable(
    obj,
    (mesh) => {
      const g = mesh.geometry;
      if (!g.boundingBox) g.computeBoundingBox();
      if (!g.boundingBox) return;
      _tmpMat.copy(mesh.matrixWorld);
      if (space) _tmpMat.premultiply(space);
      _tmpBox.copy(g.boundingBox).applyMatrix4(_tmpMat);
      box.union(_tmpBox);
    },
    visibleOnly,
  );
  return box;
}

export function segmentCount(geometry: THREE.BufferGeometry): number {
  const pos = geometry.getAttribute('position');
  return pos ? Math.floor(pos.count / 2) : 0;
}

export function pointCount(geometry: THREE.BufferGeometry): number {
  const pos = geometry.getAttribute('position');
  return pos ? pos.count : 0;
}

const _a = new THREE.Vector3();
const _b = new THREE.Vector3();
const _c = new THREE.Vector3();
const _d = new THREE.Vector3();

const _areaCache = new WeakMap<THREE.Mesh, { geometry: THREE.BufferGeometry; m: Float32Array; area: number; volume: number }>();

/** 网格的表面积和有符号体积（世界坐标）；体积只有封闭网格才有意义 */
export function areaAndVolume(mesh: THREE.Mesh): { area: number; volume: number } {
  const g = mesh.geometry;
  const pos = g.getAttribute('position');
  if (!pos) return { area: 0, volume: 0 };
  const elems = mesh.matrixWorld.elements;
  const cached = _areaCache.get(mesh);
  if (cached && cached.geometry === g) {
    let same = true;
    for (let i = 0; i < 16; i++) {
      if (cached.m[i] !== elems[i]) {
        same = false;
        break;
      }
    }
    if (same) return { area: cached.area, volume: cached.volume };
  }
  const index = g.index;
  const count = index ? index.count : pos.count;
  const m = mesh.matrixWorld;
  let area = 0;
  let volume = 0;
  for (let i = 0; i + 2 < count; i += 3) {
    const ia = index ? index.getX(i) : i;
    const ib = index ? index.getX(i + 1) : i + 1;
    const ic = index ? index.getX(i + 2) : i + 2;
    _a.fromBufferAttribute(pos, ia).applyMatrix4(m);
    _b.fromBufferAttribute(pos, ib).applyMatrix4(m);
    _c.fromBufferAttribute(pos, ic).applyMatrix4(m);
    volume += _a.dot(_d.copy(_b).cross(_c)) / 6;
    area += _b.sub(_a).cross(_c.sub(_a)).length() / 2;
  }
  const result = { area, volume };
  _areaCache.set(mesh, { geometry: g, m: Float32Array.from(elems), ...result });
  return result;
}

export function triangleCount(geometry: THREE.BufferGeometry): number {
  if (geometry.index) return geometry.index.count / 3;
  const pos = geometry.getAttribute('position');
  return pos ? pos.count / 3 : 0;
}

/** Phong / Lambert 材质不吃环境光照，统一换成 PBR 材质，所有格式看起来一致 */
function toStandard(m: THREE.Material, cache: Map<THREE.Material, THREE.Material>): THREE.Material {
  const cached = cache.get(m);
  if (cached) return cached;
  let out: THREE.Material = m;
  if (m instanceof THREE.MeshPhongMaterial || m instanceof THREE.MeshLambertMaterial) {
    const s = new THREE.MeshStandardMaterial({
      name: m.name,
      color: m.color,
      map: m.map,
      transparent: m.transparent,
      opacity: m.opacity,
      side: m.side,
      vertexColors: m.vertexColors,
      alphaTest: m.alphaTest,
      alphaMap: m.alphaMap,
      emissive: m.emissive,
      emissiveMap: m.emissiveMap,
      normalMap: m.normalMap,
      roughness: 0.6,
      metalness: 0.05,
    });
    m.dispose();
    out = s;
  } else if (m instanceof THREE.MeshBasicMaterial && !m.map && !m.vertexColors) {
    // 没有贴图的 Basic 材质通常是解析器的缺省材质，换成有光照的材质
    out = new THREE.MeshStandardMaterial({ name: m.name, color: m.color, side: m.side, roughness: 0.6, metalness: 0.05 });
    m.dispose();
  }
  // 着色 + 边线模式下避免边线和面闪烁
  out.polygonOffset = true;
  out.polygonOffsetFactor = 1;
  out.polygonOffsetUnits = 1;
  cache.set(m, out);
  return out;
}

/**
 * 把任意解析器产出的对象树整理成符合约定的结构：
 * 1. 带子节点的网格拆成「组 + 网格」，保证零件永远是叶子（若含原生骨骼/关键帧动画则保留节点层级以免破坏轨道绑定）；
 * 2. 解析器没有标记零件时，把每个网格/线段/点云标为零件；
 * 3. 统一材质，并记录原始材质；
 * 4. 去掉没有名字（或名字就是文件名）的单子节点空壳。
 */
export function normalizeModel(input: THREE.Object3D, fileName = '', options: { preserveHierarchy?: boolean } = {}): THREE.Object3D {
  let root = input;
  const preserve = options.preserveHierarchy === true;

  if (!preserve) {
    if (isRenderableMesh(root) && contentChildren(root).length > 0 && !(root as THREE.SkinnedMesh).isSkinnedMesh) {
      const wrapper = new THREE.Group();
      wrapper.name = root.name;
      wrapper.add(root);
      root = wrapper;
    }

    const meshesWithChildren: THREE.Mesh[] = [];
    root.traverse((o) => {
      if (isRenderableMesh(o) && contentChildren(o).length > 0 && !(o as THREE.SkinnedMesh).isSkinnedMesh) meshesWithChildren.push(o);
    });
    for (const mesh of meshesWithChildren) {
      const parent = mesh.parent;
      if (!parent) continue;
      const group = new THREE.Group();
      group.name = mesh.name;
      group.visible = mesh.visible;
      group.position.copy(mesh.position);
      group.quaternion.copy(mesh.quaternion);
      group.scale.copy(mesh.scale);
      const idx = parent.children.indexOf(mesh);
      parent.children.splice(idx, 1, group);
      group.parent = parent;
      mesh.parent = null;
      const children = contentChildren(mesh);
      mesh.position.set(0, 0, 0);
      mesh.quaternion.identity();
      mesh.scale.set(1, 1, 1);
      mesh.visible = true;
      // 自身几何体排在前面，子组件在后
      group.add(mesh);
      for (const child of children) group.add(child);
    }

    // 去掉只包着一个子组件、且没有自己名字的空壳（例如 glTF 的 scene → 唯一根节点）
    for (;;) {
      const kids = contentChildren(root);
      const anonymous = !root.name || root.name === fileName;
      if (!anonymous || isRenderableMesh(root) || kids.length !== 1 || isRenderableMesh(kids[0]) || isPointsObject(kids[0]) || isPart(root)) break;
      const child = kids[0];
      root.updateMatrix();
      child.applyMatrix4(root.matrix);
      if (!root.visible) child.visible = false;
      for (const k of ['slOriginOffset', 'slCircles', 'slTexts', 'slLayouts', 'slActiveLayout', 'slDrawingData'] as const) {
        if (root.userData[k] !== undefined && child.userData[k] === undefined) child.userData[k] = root.userData[k];
      }
      root.remove(child);
      if (!child.name) child.name = root.name;
      root = child;
    }
  }

  let hasParts = false;
  root.traverse((o) => {
    if (isPart(o)) hasParts = true;
  });
  if (!hasParts) {
    root.traverse((o) => {
      if (isRenderableMesh(o) || isLineObject(o) || isPointsObject(o)) o.userData.slPart = true;
    });
  }

  const cache = new Map<THREE.Material, THREE.Material>();
  root.traverse((o) => {
    if (isLineObject(o) || isPointsObject(o)) {
      o.userData.slOrig = o.material;
      return;
    }
    if (!isRenderableMesh(o)) return;
    const mat = o.material;
    o.material = Array.isArray(mat) ? mat.map((m) => toStandard(m, cache)) : toStandard(mat, cache);
    o.userData.slOrig = o.material;
    if (o.userData.slDefaultVariantMaterial) {
      o.userData.slDefaultVariantMaterial = o.material;
    }
  });

  root.updateMatrixWorld(true);
  return root;
}

/** 释放对象树占用的 GPU 资源 */
export function disposeObject(root: THREE.Object3D): void {
  const geometries = new Set<THREE.BufferGeometry>();
  const materials = new Set<THREE.Material>();
  root.traverse((o) => {
    const mesh = o as THREE.Mesh;
    if (mesh.geometry) geometries.add(mesh.geometry);
    // 内部对象（边线）和显示模式材质是 Viewer 共享的，不能在这里释放
    if (isInternal(o)) return;
    // 当前材质，以及被材质库或变体替换掉的原始材质
    for (const key of ['slOrig', 'slImported', 'slDefaultVariantMaterial'] as const) {
      const mat = (o.userData[key] ?? (key === 'slOrig' ? mesh.material : undefined)) as THREE.Material | THREE.Material[] | undefined;
      if (mat) (Array.isArray(mat) ? mat : [mat]).forEach((m) => materials.add(m));
    }
    const variants = o.userData.slVariantMaterials as Record<number, THREE.Material> | undefined;
    if (variants) {
      for (const m of Object.values(variants)) materials.add(m);
    }
  });
  for (const g of geometries) {
    g.disposeBoundsTree?.();
    g.dispose();
  }
  for (const m of materials) {
    for (const value of Object.values(m)) {
      if (value instanceof THREE.Texture) value.dispose();
    }
    m.dispose();
  }
}

const TEX_FIELDS = [
  'map',
  'normalMap',
  'roughnessMap',
  'metalnessMap',
  'aoMap',
  'emissiveMap',
  'bumpMap',
  'alphaMap',
  'clearcoatMap',
  'clearcoatNormalMap',
  'clearcoatRoughnessMap',
  'sheenColorMap',
  'sheenRoughnessMap',
  'transmissionMap',
  'thicknessMap',
  'specularColorMap',
  'specularIntensityMap',
] as const;

function materialHasTextures(mat: THREE.Material | THREE.Material[]): boolean {
  const list = Array.isArray(mat) ? mat : [mat];
  for (const m of list) {
    const rec = m as unknown as Record<string, unknown>;
    for (const k of TEX_FIELDS) {
      if (rec[k]) return true;
    }
  }
  return false;
}

interface QuantizePassOptions {
  posSteps: number;
  normSteps: number;
  uvSteps: number;
  keepUv: boolean;
  keepColor: boolean;
  colorSize: number;
  posAttr: THREE.BufferAttribute | THREE.InterleavedBufferAttribute;
  normAttr: THREE.BufferAttribute | THREE.InterleavedBufferAttribute;
  uvAttr: THREE.BufferAttribute | THREE.InterleavedBufferAttribute | null;
  colorAttr: THREE.BufferAttribute | THREE.InterleavedBufferAttribute | null;
  index: THREE.BufferAttribute | null;
  groups: { start: number; count: number; materialIndex?: number }[];
  minX: number;
  minY: number;
  minZ: number;
  maxDim: number;
}

function runQuantizePass(opts: QuantizePassOptions): THREE.BufferGeometry | null {
  const {
    posSteps,
    normSteps,
    uvSteps,
    keepUv,
    keepColor,
    colorSize,
    posAttr,
    normAttr,
    uvAttr,
    colorAttr,
    index,
    groups,
    minX,
    minY,
    minZ,
    maxDim,
  } = opts;
  const step = maxDim / posSteps;
  const invStep = posSteps / maxDim;
  const halfNorm = normSteps * 0.5;

  const map = new Map<string, number>();
  const outPos: number[] = [];
  const outNorm: number[] = [];
  const outUv: number[] = [];
  const outColor: number[] = [];
  const outIndices: number[] = [];
  const outGroups: { start: number; count: number; materialIndex: number }[] = [];

  const qv = (vi: number) => {
    const qx = Math.round((posAttr.getX(vi) - minX) * invStep);
    const qy = Math.round((posAttr.getY(vi) - minY) * invStep);
    const qz = Math.round((posAttr.getZ(vi) - minZ) * invStep);
    const qnx = Math.round((Math.max(-1, Math.min(1, normAttr.getX(vi))) + 1) * halfNorm);
    const qny = Math.round((Math.max(-1, Math.min(1, normAttr.getY(vi))) + 1) * halfNorm);
    const qnz = Math.round((Math.max(-1, Math.min(1, normAttr.getZ(vi))) + 1) * halfNorm);
    let key = `${qx},${qy},${qz}|${qnx},${qny},${qnz}`;
    let qu = 0;
    let qvCoord = 0;
    if (keepUv && uvAttr) {
      qu = Math.round(uvAttr.getX(vi) * uvSteps);
      qvCoord = Math.round(uvAttr.getY(vi) * uvSteps);
      key += `|${qu},${qvCoord}`;
    }
    let cr = 0;
    let cg = 0;
    let cb = 0;
    let ca = 255;
    if (keepColor && colorAttr) {
      cr = Math.round(colorAttr.getX(vi) * 255);
      cg = Math.round(colorAttr.getY(vi) * 255);
      cb = Math.round(colorAttr.getZ(vi) * 255);
      ca = colorSize >= 4 ? Math.round(colorAttr.getW(vi) * 255) : 255;
      key += colorSize >= 4 ? `|${cr},${cg},${cb},${ca}` : `|${cr},${cg},${cb}`;
    }
    return { key, qx, qy, qz, qnx, qny, qnz, qu, qvCoord, cr, cg, cb, ca };
  };

  type QVert = ReturnType<typeof qv>;
  let nextId = 0;
  const emit = (q: QVert): number => {
    const hit = map.get(q.key);
    if (hit !== undefined) return hit;
    const id = nextId++;
    map.set(q.key, id);
    outPos.push(minX + q.qx * step, minY + q.qy * step, minZ + q.qz * step);
    let nx = (q.qnx / normSteps) * 2 - 1;
    let ny = (q.qny / normSteps) * 2 - 1;
    let nz = (q.qnz / normSteps) * 2 - 1;
    const nLen = Math.hypot(nx, ny, nz);
    if (nLen > 1e-6) {
      nx /= nLen;
      ny /= nLen;
      nz /= nLen;
    } else {
      nx = 0;
      ny = 1;
      nz = 0;
    }
    outNorm.push(nx, ny, nz);
    if (keepUv && uvAttr) {
      outUv.push(q.qu / uvSteps, q.qvCoord / uvSteps);
    }
    if (keepColor && colorAttr) {
      if (colorSize >= 4) outColor.push(q.cr / 255, q.cg / 255, q.cb / 255, q.ca / 255);
      else outColor.push(q.cr / 255, q.cg / 255, q.cb / 255);
    }
    return id;
  };

  for (const g of groups) {
    const startOut = outIndices.length;
    const end = g.start + g.count;
    for (let k = g.start; k + 2 < end; k += 3) {
      const i0 = index ? index.getX(k) : k;
      const i1 = index ? index.getX(k + 1) : k + 1;
      const i2 = index ? index.getX(k + 2) : k + 2;
      const q0 = qv(i0);
      const q1 = qv(i1);
      const q2 = qv(i2);
      if (q0.key === q1.key || q1.key === q2.key || q0.key === q2.key) continue;
      // 同一空间坐标（即使法线不同）也不构成有效三角形，跳过零面积退化面
      if (
        (q0.qx === q1.qx && q0.qy === q1.qy && q0.qz === q1.qz) ||
        (q1.qx === q2.qx && q1.qy === q2.qy && q1.qz === q2.qz) ||
        (q0.qx === q2.qx && q0.qy === q2.qy && q0.qz === q2.qz)
      ) {
        continue;
      }
      outIndices.push(emit(q0), emit(q1), emit(q2));
    }
    if (outIndices.length > startOut) {
      outGroups.push({ start: startOut, count: outIndices.length - startOut, materialIndex: g.materialIndex ?? 0 });
    }
  }

  if (outIndices.length === 0) return null;

  const result = new THREE.BufferGeometry();
  result.setAttribute('position', new THREE.Float32BufferAttribute(outPos, 3));
  result.setAttribute('normal', new THREE.Float32BufferAttribute(outNorm, 3));
  if (keepUv && uvAttr) result.setAttribute('uv', new THREE.Float32BufferAttribute(outUv, 2));
  if (keepColor && colorAttr) result.setAttribute('color', new THREE.Float32BufferAttribute(outColor, colorSize >= 4 ? 4 : 3));
  const idxArray = nextId <= 65535 ? new Uint16Array(outIndices) : new Uint32Array(outIndices);
  result.setIndex(new THREE.BufferAttribute(idxArray, 1));
  if (outGroups.length > 1 || (groups.length === 1 && (groups[0].materialIndex ?? 0) !== 0)) {
    for (const g of outGroups) result.addGroup(g.start, g.count, g.materialIndex);
  }
  return result;
}

/**
 * 导出前非破坏式优化几何体（始终返回新几何体，不改动视口中的原始网格）：
 * - 去掉无贴图材质用不到的 UV / 切线属性
 * - 按质量档位进行 O(N) 空间网格焊接与浮点量化，消除重复顶点并显著提升 gzip 压缩率
 * - 顶点数 ≤ 65535 时将索引降为 Uint16Array 减半体积
 */
export function optimizeGeometryForExport(
  geo: THREE.BufferGeometry,
  options: { quality: ExportQuality; keepUv: boolean },
): THREE.BufferGeometry {
  if (Object.keys(geo.morphAttributes).length > 0 || geo.getAttribute('skinIndex')) {
    return geo.clone();
  }
  const posAttr = geo.getAttribute('position');
  if (!posAttr || posAttr.count === 0) return geo.clone();

  let tmpNormalGeo: THREE.BufferGeometry | null = null;
  let normAttr = geo.getAttribute('normal');
  if (!normAttr) {
    tmpNormalGeo = geo.clone();
    tmpNormalGeo.computeVertexNormals();
    normAttr = tmpNormalGeo.getAttribute('normal');
  }

  try {
    const uvAttr = options.keepUv ? geo.getAttribute('uv') ?? null : null;
    const colorAttr = geo.getAttribute('color') ?? null;
    const index = geo.getIndex();
    const totalCount = index ? index.count : posAttr.count;
    const triCount = Math.floor(totalCount / 3);
    if (triCount === 0) return geo.clone();

    let minX = Infinity;
    let minY = Infinity;
    let minZ = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    let maxZ = -Infinity;
    for (let i = 0; i < posAttr.count; i++) {
      const x = posAttr.getX(i);
      const y = posAttr.getY(i);
      const z = posAttr.getZ(i);
      if (x < minX) minX = x;
      if (y < minY) minY = y;
      if (z < minZ) minZ = z;
      if (x > maxX) maxX = x;
      if (y > maxY) maxY = y;
      if (z > maxZ) maxZ = z;
    }
    const maxDim = Math.max(maxX - minX, maxY - minY, maxZ - minZ, 1e-6);

    let posSteps: number;
    let normSteps: number;
    let uvSteps: number;
    if (options.quality === 'high') {
      posSteps = 65535;
      normSteps = 127;
      uvSteps = 16383;
    } else if (options.quality === 'balanced') {
      posSteps = triCount > 4000 ? 1200 : 4095;
      normSteps = 31;
      uvSteps = 2047;
    } else {
      posSteps = triCount > 1500 ? 320 : 1023;
      normSteps = 15;
      uvSteps = 1023;
    }

    const groups = geo.groups.length > 0 ? geo.groups : [{ start: 0, count: totalCount, materialIndex: 0 }];
    const baseOpts: QuantizePassOptions = {
      posSteps,
      normSteps,
      uvSteps,
      keepUv: Boolean(uvAttr),
      keepColor: Boolean(colorAttr),
      colorSize: colorAttr?.itemSize ?? 3,
      posAttr,
      normAttr,
      uvAttr,
      colorAttr,
      index,
      groups,
      minX,
      minY,
      minZ,
      maxDim,
    };

    let result = runQuantizePass(baseOpts);
    if (!result && posSteps < 4095) {
      // 细长薄片在粗糙网格下若全部退化，退回高精度量化以免零件丢失
      result = runQuantizePass({ ...baseOpts, posSteps: 4095, normSteps: 63 });
    }
    return result ?? geo.clone();
  } finally {
    tmpNormalGeo?.dispose();
  }
}

export interface CloneForExportOptions {
  quality?: ExportQuality;
  cache?: Map<string, THREE.BufferGeometry>;
  owned?: THREE.BufferGeometry[];
}

/**
 * 复制一份用来导出（GLB）的对象树：只要模型内容（不要边线这类内部辅助对象），
 * 网格用文件本身 / 指定的材质（不是显示模式临时换上的材质）。传入 quality 时会优化并缓存几何体。
 */
export function cloneForExport(o: THREE.Object3D, options?: CloneForExportOptions): THREE.Object3D {
  let out: THREE.Object3D;
  const mesh = o as THREE.Mesh;
  const line = o as THREE.LineSegments;
  const pts = o as THREE.Points;
  if (mesh.isMesh) {
    const material = (o.userData.slOrig ?? mesh.material) as THREE.Material | THREE.Material[];
    let geometry = mesh.geometry;
    if (options?.quality && geometry) {
      const keepUv = materialHasTextures(material);
      const cacheKey = `${geometry.uuid}:${options.quality}:${keepUv ? 1 : 0}`;
      const cached = options.cache?.get(cacheKey);
      if (cached) {
        geometry = cached;
      } else {
        geometry = optimizeGeometryForExport(geometry, { quality: options.quality, keepUv });
        options.cache?.set(cacheKey, geometry);
        options.owned?.push(geometry);
      }
    }
    out = new THREE.Mesh(geometry, material);
  } else if (line.isLine) {
    const material = (o.userData.slOrig ?? line.material) as THREE.Material | THREE.Material[];
    out = line.isLineSegments ? new THREE.LineSegments(line.geometry, material) : new THREE.Line(line.geometry, material);
  } else if (pts.isPoints) {
    const material = (o.userData.slOrig ?? pts.material) as THREE.Material | THREE.Material[];
    out = new THREE.Points(pts.geometry, material);
  } else {
    out = new THREE.Group();
  }
  out.name = o.name;
  // glTF 读回来时会改名字（空格变下划线、重名加后缀），原样的名字与零件标记另存进 userData（写进 glTF 的 extras）
  const ud: Record<string, unknown> = {};
  if (o.name) ud.name = o.name;
  if (o.userData.slPart === true) ud.slPart = true;
  if (Object.keys(ud).length) out.userData = ud;
  out.position.copy(o.position);
  out.quaternion.copy(o.quaternion);
  out.scale.copy(o.scale);
  out.visible = o.visible;
  for (const child of o.children) if (!isInternal(child)) out.add(cloneForExport(child, options));
  return out;
}
