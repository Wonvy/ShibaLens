import * as THREE from 'three';

/**
 * Worker 和主线程之间传递的中间格式（只含普通对象和 TypedArray，可零拷贝转移）。
 * 主线程用 buildObject() 把它变成 three.js 对象树。
 */

export interface DocMaterial {
  name?: string;
  /** sRGB 0..1 */
  color: [number, number, number];
  opacity: number;
  doubleSided: boolean;
  /** DocTexture 下标 */
  texture?: number;
}

export interface DocTexture {
  data: Uint8Array;
  mimeType: string;
}

export interface DocMesh {
  positions: Float32Array;
  normals?: Float32Array;
  uvs?: Float32Array;
  indices?: Uint32Array;
  /** 按材质分段（index 范围），至少一段 */
  groups: { start: number; count: number; material: number }[];
}

export interface DocNode {
  name: string;
  /** 名称为空时 UI 用的 i18n key */
  nameKey?: string;
  /** 相对父节点的 4x4 列主序矩阵 */
  matrix?: number[];
  meshes: number[];
  children: DocNode[];
  part?: boolean;
  hidden?: boolean;
  props?: Record<string, string>;
}

export interface ModelDoc {
  root: DocNode;
  meshes: DocMesh[];
  materials: DocMaterial[];
  textures: DocTexture[];
  warnings: { key: string; params?: Record<string, string | number> }[];
}

/** 收集可转移的 ArrayBuffer（去重，否则 postMessage 会报错） */
export function transferables(doc: ModelDoc): ArrayBuffer[] {
  const set = new Set<ArrayBuffer>();
  const add = (a?: ArrayBufferView) => {
    if (a && a.buffer instanceof ArrayBuffer) set.add(a.buffer);
  };
  for (const m of doc.meshes) {
    add(m.positions);
    add(m.normals);
    add(m.uvs);
    add(m.indices);
  }
  for (const t of doc.textures) add(t.data);
  return [...set];
}

async function buildTexture(t: DocTexture): Promise<THREE.Texture | null> {
  try {
    const blob = new Blob([t.data as Uint8Array<ArrayBuffer>], { type: t.mimeType || 'image/png' });
    const bitmap = await createImageBitmap(blob, { imageOrientation: 'none' });
    const tex = new THREE.Texture(bitmap);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.wrapS = THREE.RepeatWrapping;
    tex.wrapT = THREE.RepeatWrapping;
    tex.flipY = false;
    tex.anisotropy = 4;
    tex.needsUpdate = true;
    return tex;
  } catch {
    return null; // 贴图坏了不影响模型显示
  }
}

export async function buildObject(doc: ModelDoc): Promise<THREE.Object3D> {
  const textures = await Promise.all(doc.textures.map(buildTexture));

  const materials = doc.materials.map((m) => {
    const tex = m.texture !== undefined ? textures[m.texture] : null;
    const mat = new THREE.MeshStandardMaterial({
      name: m.name ?? '',
      color: new THREE.Color().setRGB(m.color[0], m.color[1], m.color[2], THREE.SRGBColorSpace),
      map: tex ?? null,
      opacity: m.opacity,
      transparent: m.opacity < 0.999,
      depthWrite: m.opacity >= 0.6,
      side: m.doubleSided ? THREE.DoubleSide : THREE.FrontSide,
      roughness: 0.55,
      metalness: 0.05,
    });
    return mat;
  });

  const geometries = doc.meshes.map((m) => {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(m.positions, 3));
    if (m.normals && m.normals.length === m.positions.length) g.setAttribute('normal', new THREE.BufferAttribute(m.normals, 3));
    if (m.uvs && m.uvs.length) g.setAttribute('uv', new THREE.BufferAttribute(m.uvs, 2));
    if (m.indices) g.setIndex(new THREE.BufferAttribute(m.indices, 1));
    if (!g.getAttribute('normal')) g.computeVertexNormals();
    if (m.groups.length > 1) m.groups.forEach((gr, i) => g.addGroup(gr.start, gr.count, i));
    g.computeBoundingBox();
    g.computeBoundingSphere();
    return g;
  });

  const meshMaterials = doc.meshes.map((m) =>
    m.groups.length > 1 ? m.groups.map((gr) => materials[gr.material]) : materials[m.groups[0]?.material ?? 0],
  );

  const makeMesh = (index: number) => new THREE.Mesh(geometries[index], meshMaterials[index]);

  const applyNode = (o: THREE.Object3D, n: DocNode) => {
    o.name = n.name;
    if (n.matrix) o.applyMatrix4(new THREE.Matrix4().fromArray(n.matrix));
    if (n.hidden) o.visible = false;
    if (n.part) o.userData.slPart = true;
    if (n.nameKey) o.userData.slNameKey = n.nameKey;
    if (n.props && Object.keys(n.props).length) o.userData.slProps = n.props;
  };

  const build = (n: DocNode): THREE.Object3D => {
    // 只有一个网格的叶子节点直接用网格对象，少一层
    if (n.meshes.length === 1 && n.children.length === 0) {
      const mesh = makeMesh(n.meshes[0]);
      applyNode(mesh, n);
      return mesh;
    }
    const group = new THREE.Group();
    applyNode(group, n);
    for (const mi of n.meshes) group.add(makeMesh(mi));
    for (const c of n.children) group.add(build(c));
    return group;
  };

  return build(doc.root);
}
