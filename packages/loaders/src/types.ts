import type * as THREE from 'three';

export type FormatId =
  | 'step'
  | 'iges'
  | 'brep'
  | 'skp'
  | 'gltf'
  | 'obj'
  | 'fbx'
  | 'dae'
  | '3mf'
  | 'stl'
  | 'ply'
  | '3ds'
  | 'wrl'
  | 'amf'
  | 'dxf'
  | 'dwg';

export type LengthUnit = 'mm' | 'cm' | 'm' | 'inch' | 'unknown';
export type UpAxis = 'Y' | 'Z';
export type MeshQuality = 'draft' | 'normal' | 'fine';

export interface FormatDescriptor {
  id: FormatId;
  label: string;
  extensions: string[];
  /** cad = B-rep 实体，会做三角化；mesh = 网格；scene = 带层级/材质的场景；drawing = 图纸（DXF/DWG） */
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
