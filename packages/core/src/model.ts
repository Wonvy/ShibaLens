import * as THREE from 'three';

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

/** 所有会画出来的内容：网格、注释、线条 */
export function isRenderable(o: THREE.Object3D): o is THREE.Mesh | THREE.LineSegments {
  return !isInternal(o) && ((o as THREE.Mesh).isMesh === true || (o as THREE.Line).isLine === true);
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
  fn: (o: THREE.Mesh | THREE.LineSegments) => void,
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

const _a = new THREE.Vector3();
const _b = new THREE.Vector3();
const _c = new THREE.Vector3();
const _d = new THREE.Vector3();

/** 网格的表面积和有符号体积（世界坐标）；体积只有封闭网格才有意义 */
export function areaAndVolume(mesh: THREE.Mesh): { area: number; volume: number } {
  const g = mesh.geometry;
  const pos = g.getAttribute('position');
  if (!pos) return { area: 0, volume: 0 };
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
  return { area, volume };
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
 * 1. 带子节点的网格拆成「组 + 网格」，保证零件永远是叶子；
 * 2. 解析器没有标记零件时，把每个网格标为零件；
 * 3. 统一材质，并记录原始材质；
 * 4. 去掉没有名字（或名字就是文件名）的单子节点空壳。
 */
export function normalizeModel(input: THREE.Object3D, fileName = ''): THREE.Object3D {
  let root = input;

  if (isRenderableMesh(root) && contentChildren(root).length > 0) {
    const wrapper = new THREE.Group();
    wrapper.name = root.name;
    wrapper.add(root);
    root = wrapper;
  }

  const meshesWithChildren: THREE.Mesh[] = [];
  root.traverse((o) => {
    if (isRenderableMesh(o) && contentChildren(o).length > 0) meshesWithChildren.push(o);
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
    if (!anonymous || isRenderableMesh(root) || kids.length !== 1 || isRenderableMesh(kids[0]) || isPart(root)) break;
    const child = kids[0];
    root.updateMatrix();
    child.applyMatrix4(root.matrix);
    if (!root.visible) child.visible = false;
    root.remove(child);
    if (!child.name) child.name = root.name;
    root = child;
  }

  let hasParts = false;
  root.traverse((o) => {
    if (isPart(o)) hasParts = true;
  });
  if (!hasParts) {
    root.traverse((o) => {
      if (isRenderableMesh(o) || isLineObject(o)) o.userData.slPart = true;
    });
  }

  const cache = new Map<THREE.Material, THREE.Material>();
  root.traverse((o) => {
    if (isLineObject(o)) {
      o.userData.slOrig = o.material;
      return;
    }
    if (!isRenderableMesh(o)) return;
    const mat = o.material;
    o.material = Array.isArray(mat) ? mat.map((m) => toStandard(m, cache)) : toStandard(mat, cache);
    o.userData.slOrig = o.material;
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
    // 当前材质，以及被材质库替换掉的文件原始材质
    for (const key of ['slOrig', 'slImported'] as const) {
      const mat = (o.userData[key] ?? (key === 'slOrig' ? mesh.material : undefined)) as THREE.Material | THREE.Material[] | undefined;
      if (mat) (Array.isArray(mat) ? mat : [mat]).forEach((m) => materials.add(m));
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

/**
 * 复制一份用来导出（GLB）的对象树：只要模型内容（不要边线这类内部辅助对象），
 * 网格用文件本身 / 指定的材质（不是显示模式临时换上的材质），几何体共享不复制。
 */
export function cloneForExport(o: THREE.Object3D): THREE.Object3D {
  let out: THREE.Object3D;
  const mesh = o as THREE.Mesh;
  const line = o as THREE.LineSegments;
  if (mesh.isMesh) {
    out = new THREE.Mesh(mesh.geometry, (o.userData.slOrig ?? mesh.material) as THREE.Material | THREE.Material[]);
  } else if (line.isLine) {
    const material = (o.userData.slOrig ?? line.material) as THREE.Material | THREE.Material[];
    out = line.isLineSegments ? new THREE.LineSegments(line.geometry, material) : new THREE.Line(line.geometry, material);
  } else {
    out = new THREE.Group();
  }
  out.name = o.name;
  // glTF 读回来时会改名字（空格变下划线、重名加后缀），原样的名字另存一份（写进 glTF 的 extras）
  if (o.name) out.userData = { name: o.name };
  out.position.copy(o.position);
  out.quaternion.copy(o.quaternion);
  out.scale.copy(o.scale);
  out.visible = o.visible;
  for (const child of o.children) if (!isInternal(child)) out.add(cloneForExport(child));
  return out;
}
