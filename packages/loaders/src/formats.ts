import type { FormatDescriptor, FormatId } from './types';

/** 支持的格式。顺序即多文件拖入时选择「主文件」的优先级 */
export const FORMATS: FormatDescriptor[] = [
  { id: 'skp', label: 'SketchUp', extensions: ['skp'], kind: 'scene', upAxis: 'Y', unit: 'm', worker: true },
  { id: '3dm', label: 'Rhino 3DM', extensions: ['3dm'], kind: 'cad', upAxis: 'Z', unit: 'mm', worker: true },
  { id: 'ifc', label: 'IFC', extensions: ['ifc'], kind: 'scene', upAxis: 'Y', unit: 'm', worker: true },
  { id: 'step', label: 'STEP', extensions: ['step', 'stp'], kind: 'cad', upAxis: 'Z', unit: 'mm', worker: true },
  { id: 'iges', label: 'IGES', extensions: ['iges', 'igs'], kind: 'cad', upAxis: 'Z', unit: 'mm', worker: true },
  { id: 'brep', label: 'BREP', extensions: ['brep', 'brp'], kind: 'cad', upAxis: 'Z', unit: 'mm', worker: true },
  { id: 'dxf', label: 'DXF', extensions: ['dxf'], kind: 'drawing', upAxis: 'Z', unit: 'unknown', worker: true },
  { id: 'gltf', label: 'glTF', extensions: ['glb', 'gltf'], kind: 'scene', upAxis: 'Y', unit: 'm', worker: false },
  { id: 'usd', label: 'USD', extensions: ['usdz', 'usd', 'usda', 'usdc'], kind: 'scene', upAxis: 'Y', unit: 'm', worker: false },
  { id: 'fbx', label: 'FBX', extensions: ['fbx'], kind: 'scene', upAxis: 'Y', unit: 'unknown', worker: false },
  { id: 'dae', label: 'Collada', extensions: ['dae'], kind: 'scene', upAxis: 'Y', unit: 'unknown', worker: false },
  { id: '3mf', label: '3MF', extensions: ['3mf'], kind: 'scene', upAxis: 'Z', unit: 'mm', worker: false },
  { id: 'obj', label: 'OBJ', extensions: ['obj'], kind: 'mesh', upAxis: 'Y', unit: 'unknown', worker: true },
  { id: '3ds', label: '3DS', extensions: ['3ds'], kind: 'scene', upAxis: 'Z', unit: 'unknown', worker: false },
  { id: 'amf', label: 'AMF', extensions: ['amf'], kind: 'mesh', upAxis: 'Z', unit: 'mm', worker: false },
  { id: 'wrl', label: 'VRML', extensions: ['wrl', 'vrml'], kind: 'scene', upAxis: 'Y', unit: 'unknown', worker: false },
  { id: 'stl', label: 'STL', extensions: ['stl'], kind: 'mesh', upAxis: 'Z', unit: 'unknown', worker: true },
  { id: 'ply', label: 'PLY', extensions: ['ply'], kind: 'mesh', upAxis: 'Y', unit: 'unknown', worker: true },
  { id: 'pcd', label: 'PCD', extensions: ['pcd'], kind: 'mesh', upAxis: 'Y', unit: 'unknown', worker: true },
  { id: 'xyz', label: 'XYZ', extensions: ['xyz', 'pts'], kind: 'mesh', upAxis: 'Y', unit: 'unknown', worker: true },
];

/** 作为附属文件一起拖入时可以识别的扩展名（材质、贴图、二进制缓冲） */
export const AUXILIARY_EXTENSIONS = [
  'mtl',
  'bin',
  'png',
  'jpg',
  'jpeg',
  'webp',
  'bmp',
  'gif',
  'tga',
  'tif',
  'tiff',
  'dds',
  'ktx2',
  'hdr',
  'exr',
];

/** 压缩包扩展名（可包含模型与贴图附属文件） */
export const ARCHIVE_EXTENSIONS = ['zip'];

/** 文件选择框可接受的扩展名（包含后注册的格式，所以是函数） */
export function acceptExtensions(): string[] {
  return [...FORMATS.flatMap((f) => f.extensions), ...AUXILIARY_EXTENSIONS, ...ARCHIVE_EXTENSIONS].map((e) => `.${e}`);
}

export function extensionOf(fileName: string): string {
  const i = fileName.lastIndexOf('.');
  return i >= 0 ? fileName.slice(i + 1).toLowerCase() : '';
}

export function baseName(fileName: string): string {
  const name = fileName.split(/[\\/]/).pop() ?? fileName;
  const i = name.lastIndexOf('.');
  return i > 0 ? name.slice(0, i) : name;
}

export function detectFormat(fileName: string): FormatDescriptor | null {
  const ext = extensionOf(fileName);
  return FORMATS.find((f) => f.extensions.includes(ext)) ?? null;
}

export function formatById(id: FormatId): FormatDescriptor {
  const f = FORMATS.find((x) => x.id === id);
  if (!f) throw new Error(`Unknown format ${id}`);
  return f;
}
