import type * as THREE from 'three';

export type FormatId =
  | 'step'
  | 'iges'
  | 'brep'
  | '3dm'
  | 'ifc'
  | 'skp'
  | 'gltf'
  | 'usd'
  | 'obj'
  | 'fbx'
  | 'dae'
  | '3mf'
  | 'stl'
  | 'ply'
  | 'pcd'
  | 'xyz'
  | '3ds'
  | 'wrl'
  | 'amf'
  | 'dxf'
  | 'dwg';

export type LengthUnit = 'mm' | 'cm' | 'm' | 'inch' | 'unknown';
export type UpAxis = 'Y' | 'Z';
export type MeshQuality = 'draft' | 'normal' | 'fine';

export interface SceneCamera {
  name: string;
  /** 相机位置（模型坐标系） */
  position: [number, number, number];
  /** 观察目标（模型坐标系） */
  target: [number, number, number];
  /** 上方向（可选，模型坐标系） */
  up?: [number, number, number];
  projection: 'perspective' | 'orthographic';
  /** 透视视场角（度） */
  fov?: number;
  /** 正交视口高度（模型单位） */
  orthoHeight?: number;
  /** 场景隐藏的图层名（例如 SketchUp Scenes） */
  hiddenLayers?: string[];
}

export interface FormatDescriptor {
  id: FormatId;
  label: string;
  extensions: string[];
  /** cad = B-rep 实体，会做三角化；mesh = 网格/点云；scene = 带层级/材质的场景；drawing = 图纸（DXF/DWG） */
  kind: 'cad' | 'mesh' | 'scene' | 'drawing';
  upAxis: UpAxis;
  unit: LengthUnit;
  /** 在 Web Worker 中解析（大文件不卡界面） */
  worker: boolean;
}

export interface LoadProgress {
  stage: 'reading' | 'engine' | 'parsing' | 'building';
  /** 0..1，未知时为空 */
  ratio?: number;
}

export interface LoadOptions {
  signal?: AbortSignal;
  onProgress?: (p: LoadProgress) => void;
  /** CAD 格式三角化精度 */
  quality?: MeshQuality;
  /** 从 URL 加载时，外部资源（贴图、.bin）的相对路径基准 */
  basePath?: string;
  /** WebGLRenderer 实例（用于 KTX2Loader 检测 GPU 压缩纹理支持） */
  renderer?: THREE.WebGLRenderer;
}

export interface LoadResult {
  root: THREE.Object3D;
  name: string;
  format: FormatId;
  formatLabel: string;
  unit: LengthUnit;
  upAxis: UpAxis;
  /** 封闭实体（可以计算体积） */
  solid: boolean;
  /** 图纸格式（DXF / DWG） */
  drawing?: boolean;
  /** 点云模型 */
  pointCloud?: boolean;
  /** 模型自带的骨骼 / 关键帧 / 变形动画 */
  animations?: THREE.AnimationClip[];
  /** 模型自带的预设相机 / 场景页（SketchUp Scenes、glTF Cameras、Rhino Named Views） */
  cameras?: SceneCamera[];
  /** glTF KHR_materials_variants 材质变体名称列表 */
  materialVariants?: string[];
  /** i18n key，UI 负责翻译 */
  warnings: { key: string; params?: Record<string, string | number> }[];
}

export type LoadErrorCode = 'unsupported' | 'parse' | 'aborted' | 'empty' | 'network';

export class LoadError extends Error {
  constructor(
    readonly code: LoadErrorCode,
    readonly detail = '',
    options?: { cause?: unknown; stack?: string },
  ) {
    super(detail ? `${code}: ${detail}` : code, options?.cause !== undefined ? { cause: options.cause } : undefined);
    this.name = 'LoadError';
    if (options?.stack) this.stack = options.stack;
  }
}
