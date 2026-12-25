import * as THREE from 'three';
import type { DrawingData } from './dxf/ir';
import { TextAtlasBuilder } from './textAtlas';
import type { LengthUnit, SceneCamera, UpAxis } from './types';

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
  /** 使用网格的顶点颜色（DXF 的三维面、实心填充等） */
  vertexColors?: boolean;
  roughness?: number;
  metalness?: number;
}

export interface DocTexture {
  data: Uint8Array;
  mimeType: string;
}

export interface DocMesh {
  positions: Float32Array;
  normals?: Float32Array;
  uvs?: Float32Array;
  /** 顶点颜色，sRGB 0..1 */
  colors?: Float32Array;
  indices?: Uint32Array;
  /** 按材质分段（index 范围），至少一段 */
  groups: { start: number; count: number; material: number }[];
  /**
   * 相切边（每两个点一段）：CAD 曲面之间平滑过渡的分界线，例如倒圆角和平面的交界。
   * 三角网格上这里没有折角，按法线找不出来；只有 STEP / IGES 这种带 B-rep 面信息的格式才有。
   */
  tangentEdges?: Float32Array;
  /**
   * 折边（每两个点一段）：CAD 模型里真正有折角的边。有它时用它代替按三角形折角找的边，
   * 否则曲面三角化的折角会在光滑曲面上画出锯齿状的假边线。
   */
  sharpEdges?: Float32Array;
}

/** 线段集合（每两个点一段），用于 DXF / DWG 图纸或 3D 曲线 */
export interface DocLines {
  positions: Float32Array;
  /** 顶点颜色，sRGB 0..1；为空时使用跟随主题的颜色 */
  colors?: Float32Array;
  /** 跟随主题变色（CAD 的 7 号色：亮底黑线、暗底白线） */
  auto?: boolean;
  /** 标记是否为 HATCH 剖面填充线（不参与快速测量） */
  hatch?: boolean;
}

/** 点云集合（PCD / XYZ / 纯点云 PLY / Rhino PointCloud） */
export interface DocPoints {
  positions: Float32Array;
  /** 顶点颜色，sRGB 0..1 */
  colors?: Float32Array;
  /** 无顶点颜色时的默认 sRGB 颜色 */
  color?: [number, number, number];
  /** 点像素尺寸（默认 2.5） */
  size?: number;
}

export interface DocText {
  text: string;
  position: [number, number, number];
  /** 字高（模型单位） */
  height: number;
  /** 绕 Z 轴旋转（弧度） */
  rotation: number;
  /** 锚点：0 = 左 / 下，0.5 = 中，1 = 右 / 上 */
  anchor: [number, number];
  color: [number, number, number];
  auto?: boolean;
  layer?: string;
}

export interface DocCircle {
  center: [number, number, number];
  radius: number;
  startAngle?: number;
  endAngle?: number;
  layer: string;
}

export interface DocNode {
  name: string;
  /** 名称为空时 UI 用的 i18n key */
  nameKey?: string;
  /** 相对父节点的 4x4 列主序矩阵 */
  matrix?: number[];
  meshes: number[];
  lines?: number[];
  points?: number[];
  texts?: number[];
  children: DocNode[];
  part?: boolean;
  hidden?: boolean;
  props?: Record<string, string>;
  /** 图层颜色（#rrggbb）；'auto' 表示 CAD 的 7 号色（亮底黑、暗底白） */
  color?: string;
}

export interface DocLayout {
  name: string;
  root: DocNode;
  meshes: DocMesh[];
  materials: DocMaterial[];
  textures: DocTexture[];
  lines?: DocLines[];
  points?: DocPoints[];
  texts?: DocText[];
  circles?: DocCircle[];
  originOffset?: [number, number, number];
}

export interface ModelDoc {
  root: DocNode;
  meshes: DocMesh[];
  materials: DocMaterial[];
  textures: DocTexture[];
  lines?: DocLines[];
  points?: DocPoints[];
  texts?: DocText[];
  circles?: DocCircle[];
  /** 大坐标中心化偏移量（加回后等于原始 CAD 坐标） */
  originOffset?: [number, number, number];
  /** 多布局列表（含当前激活布局及其余布局） */
  activeLayout?: string;
  layouts?: DocLayout[];
  /** 文件里声明的单位（覆盖格式默认值） */
  unit?: LengthUnit;
  /** 文件里声明的上方向（覆盖格式默认值） */
  upAxis?: UpAxis;
  /** 预设相机 / 场景页 */
  cameras?: SceneCamera[];
  /** 是否以点云为主 */
  pointCloud?: boolean;
  /** 原始图纸中间表示（供编辑模式无损读写） */
  drawingData?: DrawingData;
  warnings: { key: string; params?: Record<string, string | number> }[];
}

export { transferables } from './transfer';

const MAX_TEXTS = 50000;

function srgbToLinearArray(srgb: Float32Array): Float32Array {
  const out = new Float32Array(srgb.length);
  const c = new THREE.Color();
  for (let i = 0; i + 2 < srgb.length; i += 3) {
    c.setRGB(srgb[i], srgb[i + 1], srgb[i + 2], THREE.SRGBColorSpace);
    out[i] = c.r;
    out[i + 1] = c.g;
    out[i + 2] = c.b;
  }
  return out;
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

function buildLines(l: DocLines): THREE.LineSegments {
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(l.positions, 3));
  if (l.colors && !l.auto) {
    g.setAttribute('color', new THREE.BufferAttribute(srgbToLinearArray(l.colors), 3));
    g.userData.slSrgbColors = l.colors;
  }
  g.computeBoundingBox();
  g.computeBoundingSphere();
  const material = new THREE.LineBasicMaterial({ vertexColors: !!l.colors && !l.auto });
  const lines = new THREE.LineSegments(g, material);
  if (l.auto) lines.userData.slAutoColor = true;
  if (l.hatch) lines.userData.slHatch = true;
  return lines;
}

function buildPoints(p: DocPoints): THREE.Points {
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(p.positions, 3));
  if (p.colors && p.colors.length === p.positions.length) {
    g.setAttribute('color', new THREE.BufferAttribute(srgbToLinearArray(p.colors), 3));
    g.userData.slSrgbColors = p.colors;
  }
  g.computeBoundingBox();
  g.computeBoundingSphere();
  const hasColors = !!p.colors && p.colors.length === p.positions.length;
  const col = p.color
    ? new THREE.Color().setRGB(p.color[0], p.color[1], p.color[2], THREE.SRGBColorSpace)
    : new THREE.Color(hasColors ? 0xffffff : 0x8ea4c8);
  const material = new THREE.PointsMaterial({
    color: col,
    vertexColors: hasColors,
    size: p.size ?? 2.5,
    sizeAttenuation: false,
  });
  return new THREE.Points(g, material);
}

async function buildSingleDoc(doc: Omit<ModelDoc, 'warnings' | 'layouts' | 'activeLayout'>, atlas: TextAtlasBuilder): Promise<THREE.Object3D> {
  const textures = await Promise.all(doc.textures.map(buildTexture));

  const materials = doc.materials.map((m) => {
    const tex = m.texture !== undefined ? textures[m.texture] : null;
    const mat = new THREE.MeshStandardMaterial({
      name: m.name ?? '',
      color: m.vertexColors ? new THREE.Color(1, 1, 1) : new THREE.Color().setRGB(m.color[0], m.color[1], m.color[2], THREE.SRGBColorSpace),
      vertexColors: !!m.vertexColors,
      map: tex ?? null,
      opacity: m.opacity,
      transparent: m.opacity < 0.999,
      depthWrite: m.opacity >= 0.6,
      side: m.doubleSided ? THREE.DoubleSide : THREE.FrontSide,
      roughness: m.roughness ?? 0.55,
      metalness: m.metalness ?? 0.05,
    });
    return mat;
  });

  const geometries = doc.meshes.map((m) => {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(m.positions, 3));
    if (m.normals && m.normals.length === m.positions.length) g.setAttribute('normal', new THREE.BufferAttribute(m.normals, 3));
    if (m.uvs && m.uvs.length) g.setAttribute('uv', new THREE.BufferAttribute(m.uvs, 2));
    if (m.colors && m.colors.length === m.positions.length) {
      g.setAttribute('color', new THREE.BufferAttribute(srgbToLinearArray(m.colors), 3));
      g.userData.slSrgbColors = m.colors;
    }
    if (m.indices) g.setIndex(new THREE.BufferAttribute(m.indices, 1));
    if (!g.getAttribute('normal')) g.computeVertexNormals();
    if (m.groups.length > 1) m.groups.forEach((gr, i) => g.addGroup(gr.start, gr.count, i));
    if (m.tangentEdges?.length) g.userData.slTangentEdges = m.tangentEdges;
    if (m.sharpEdges) g.userData.slSharpEdges = m.sharpEdges;
    g.computeBoundingBox();
    g.computeBoundingSphere();
    return g;
  });

  const meshMaterials = doc.meshes.map((m) =>
    m.groups.length > 1 ? m.groups.map((gr) => materials[gr.material]) : materials[m.groups[0]?.material ?? 0],
  );

  const makeMesh = (index: number) => new THREE.Mesh(geometries[index], meshMaterials[index]);

  let textBudget = MAX_TEXTS;
  const applyNode = (o: THREE.Object3D, n: DocNode) => {
    o.name = n.name;
    if (n.matrix) o.applyMatrix4(new THREE.Matrix4().fromArray(n.matrix));
    if (n.hidden) o.visible = false;
    if (n.part) o.userData.slPart = true;
    if (n.nameKey) o.userData.slNameKey = n.nameKey;
    if (n.props && Object.keys(n.props).length) o.userData.slProps = n.props;
    if (n.color) o.userData.slColor = n.color;
  };

  const build = (n: DocNode): THREE.Object3D => {
    const lineIdx = n.lines ?? [];
    const pointIdx = n.points ?? [];
    const textIdx = n.texts ?? [];
    // 只有一个网格的叶子节点直接用网格对象，少一层
    if (n.meshes.length === 1 && n.children.length === 0 && !lineIdx.length && !pointIdx.length && !textIdx.length) {
      const mesh = makeMesh(n.meshes[0]);
      applyNode(mesh, n);
      return mesh;
    }
    if (pointIdx.length === 1 && n.meshes.length === 0 && n.children.length === 0 && !lineIdx.length && !textIdx.length) {
      const p = doc.points?.[pointIdx[0]];
      if (p) {
        const pts = buildPoints(p);
        applyNode(pts, n);
        return pts;
      }
    }
    const group = new THREE.Group();
    applyNode(group, n);
    for (const mi of n.meshes) group.add(makeMesh(mi));
    for (const li of lineIdx) {
      const l = doc.lines?.[li];
      if (l) group.add(buildLines(l));
    }
    for (const pi of pointIdx) {
      const p = doc.points?.[pi];
      if (p) group.add(buildPoints(p));
    }
    if (textIdx.length && doc.texts?.length && textBudget > 0) {
      const slice = textIdx.slice(0, textBudget);
      textBudget -= slice.length;
      const items = slice.map((ti) => doc.texts![ti]).filter(Boolean);
      for (const tm of atlas.buildLayerMeshes(items)) group.add(tm);
    }
    for (const c of n.children) group.add(build(c));
    return group;
  };

  const built = build(doc.root);
  if (doc.originOffset) built.userData.slOriginOffset = doc.originOffset;
  if (doc.circles?.length) built.userData.slCircles = doc.circles;
  if (doc.texts?.length) built.userData.slTexts = doc.texts.slice(0, MAX_TEXTS);
  return built;
}

export async function buildObject(doc: ModelDoc): Promise<THREE.Object3D> {
  const atlas = new TextAtlasBuilder();
  const root = await buildSingleDoc(doc, atlas);
  if (doc.layouts?.length) {
    const builtLayouts: { name: string; root: THREE.Object3D }[] = [];
    for (const layout of doc.layouts) {
      if (layout.name === doc.activeLayout) {
        builtLayouts.push({ name: layout.name, root });
      } else {
        builtLayouts.push({ name: layout.name, root: await buildSingleDoc(layout, atlas) });
      }
    }
    root.userData.slLayouts = builtLayouts;
    root.userData.slActiveLayout = doc.activeLayout ?? builtLayouts[0]?.name;
  }
  if (doc.drawingData) root.userData.slDrawingData = doc.drawingData;
  return root;
}
