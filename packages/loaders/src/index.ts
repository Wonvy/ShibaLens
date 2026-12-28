import { expandInputFiles } from './archive';
import { buildObject, type ModelDoc } from './doc';
import { baseName, detectFormat, extensionOf, FORMATS } from './formats';
import { decodeTextBytes, loadWithThree } from './threeLoaders';
import { LoadError, type FormatDescriptor, type FormatId, type LoadOptions, type LoadResult } from './types';
import { runWorker } from './workerClient';

export * from './types';
export { buildObject, type ModelDoc } from './doc';
export { FORMATS, AUXILIARY_EXTENSIONS, ARCHIVE_EXTENSIONS, acceptExtensions, detectFormat, extensionOf, baseName } from './formats';
export { expandInputFiles, collectDroppedFiles } from './archive';
export { relativePathOf, type RelativeFile } from './threeLoaders';
export { triangulateObjPolygons } from './objTriangulate';

const createOcctWorker = () => new Worker(new URL('./occt.worker.ts', import.meta.url), { type: 'module' });
const createSkpWorker = () => new Worker(new URL('./skp.worker.ts', import.meta.url), { type: 'module' });
const createDxfWorker = () => new Worker(new URL('./dxf.worker.ts', import.meta.url), { type: 'module' });
const createMeshWorker = () => new Worker(new URL('./mesh.worker.ts', import.meta.url), { type: 'module' });
const createRhinoWorker = () => new Worker(new URL('./rhino.worker.ts', import.meta.url), { type: 'module' });
const createIfcWorker = () => new Worker(new URL('./ifc.worker.ts', import.meta.url), { type: 'module' });

/**
 * 外部格式（例如 GPL 协议的 DWG 加载器）通过注册接入，
 * 这样本包不依赖它们，移除时只需要去掉注册代码。
 */
export type ExternalLoader = (file: File, options: LoadOptions) => Promise<ModelDoc>;
const externalLoaders = new Map<FormatId, ExternalLoader>();

export function registerFormat(descriptor: FormatDescriptor, loader: ExternalLoader): void {
  if (!FORMATS.some((f) => f.id === descriptor.id)) {
    // 图纸格式排在 DXF 后面，其他格式放最后
    const dxfIndex = FORMATS.findIndex((f) => f.id === 'dxf');
    FORMATS.splice(descriptor.kind === 'drawing' && dxfIndex >= 0 ? dxfIndex + 1 : FORMATS.length, 0, descriptor);
  }
  externalLoaders.set(descriptor.id, loader);
}

/** 多个文件里挑出主模型文件（其余当作材质、贴图等附属文件） */
export function pickMainFile(files: File[]): { file: File; format: FormatDescriptor } | null {
  for (const format of FORMATS) {
    const file = files.find((f) => detectFormat(f.name)?.id === format.id);
    if (file) return { file, format };
  }
  return null;
}

const SOLID_FORMATS: FormatId[] = ['stl', '3mf', 'amf'];
const HAS_WORKER = typeof Worker !== 'undefined';

/** 检测 OBJ 的 MTL 是否包含贴图指令（含贴图时走主线程 LoadingManager 以支持 TGA/TIFF/DDS/PNG 解码） */
function mtlHasTextures(mtlText: string): boolean {
  return /^\s*(map_|bump|disp|decal|refl|norm)\b/im.test(mtlText);
}

export async function loadFiles(rawFiles: File[], options: LoadOptions = {}): Promise<LoadResult> {
  options.onProgress?.({ stage: 'reading' });
  const files = await expandInputFiles(rawFiles, options.signal);
  if (options.signal?.aborted) throw new LoadError('aborted');

  const picked = pickMainFile(files);
  if (!picked) throw new LoadError('unsupported', rawFiles.map((f) => f.name).join(', '));
  const { file, format } = picked;
  if (file.size === 0) throw new LoadError('empty', file.name);

  const name = baseName(file.name);
  const common = {
    name,
    format: format.id,
    formatLabel: format.label,
    unit: format.unit,
    upAxis: format.upAxis,
    solid: format.kind === 'cad' || SOLID_FORMATS.includes(format.id),
    drawing: format.kind === 'drawing',
  };

  const fromDoc = async (doc: ModelDoc): Promise<LoadResult> => {
    options.onProgress?.({ stage: 'building' });
    return {
      ...common,
      unit: doc.unit ?? common.unit,
      upAxis: doc.upAxis ?? common.upAxis,
      solid: doc.pointCloud ? false : common.solid,
      pointCloud: doc.pointCloud,
      cameras: doc.cameras,
      root: await buildObject(doc),
      warnings: doc.warnings,
    };
  };

  const external = externalLoaders.get(format.id);
  if (external) {
    try {
      return await fromDoc(await external(file, options));
    } catch (err) {
      if (err instanceof LoadError) throw err;
      throw new LoadError('parse', err instanceof Error ? err.message : String(err));
    }
  }

  if (format.id === 'step' || format.id === 'iges' || format.id === 'brep') {
    const buffer = await file.arrayBuffer();
    return fromDoc(
      await runWorker(createOcctWorker, { format: format.id, buffer, quality: options.quality ?? 'normal', fileName: name }, [buffer], options),
    );
  }

  if (format.id === '3dm') {
    const buffer = await file.arrayBuffer();
    return fromDoc(await runWorker(createRhinoWorker, { buffer, fileName: name }, [buffer], options));
  }

  if (format.id === 'ifc') {
    const buffer = await file.arrayBuffer();
    return fromDoc(await runWorker(createIfcWorker, { buffer, fileName: name }, [buffer], options));
  }

  if (format.id === 'skp') {
    const buffer = await file.arrayBuffer();
    return fromDoc(await runWorker(createSkpWorker, { buffer, fileName: name }, [buffer], options));
  }

  if (format.id === 'dxf') {
    const buffer = await file.arrayBuffer();
    return fromDoc(await runWorker(createDxfWorker, { buffer, fileName: name }, [buffer], options));
  }

  // STL / PLY / PCD / XYZ 在 Web Worker 中解析（大文件不卡界面且可随时取消）
  if (HAS_WORKER && (format.id === 'stl' || format.id === 'ply' || format.id === 'pcd' || format.id === 'xyz')) {
    const buffer = await file.arrayBuffer();
    return fromDoc(await runWorker(createMeshWorker, { format: format.id, buffer, fileName: name }, [buffer], options));
  }

  // OBJ：无远程 basePath 且无外部贴图时也在 Worker 中解析，避免百兆 OBJ 卡顿主线程
  if (HAS_WORKER && format.id === 'obj' && !options.basePath) {
    const buffer = await file.arrayBuffer();
    const headText = decodeTextBytes(new Uint8Array(buffer, 0, Math.min(buffer.byteLength, 16384)));
    const mtlName = /^mtllib\s+(.+?)\s*$/m.exec(headText)?.[1]?.toLowerCase();
    const mtlLeaf = mtlName?.split(/[\\/]/).pop();
    const mtlFile =
      files.find((f) => mtlLeaf && f.name.toLowerCase() === mtlLeaf) ??
      files.find((f) => extensionOf(f.name) === 'mtl');
    if (!mtlFile) {
      return fromDoc(await runWorker(createMeshWorker, { format: 'obj', buffer, fileName: name }, [buffer], options));
    }
    const mtlBuffer = await mtlFile.arrayBuffer();
    const mtlText = decodeTextBytes(new Uint8Array(mtlBuffer));
    if (!mtlHasTextures(mtlText)) {
      return fromDoc(
        await runWorker(createMeshWorker, { format: 'obj', buffer, mtlBuffer, fileName: name }, [buffer, mtlBuffer], options),
      );
    }
  }

  options.onProgress?.({ stage: 'parsing' });
  try {
    const loaded = await loadWithThree(format.id, file, files, options.basePath, options.renderer);
    if (options.signal?.aborted) throw new LoadError('aborted');
    return {
      ...common,
      solid: loaded.pointCloud ? false : common.solid,
      root: loaded.root,
      animations: loaded.animations,
      cameras: loaded.cameras,
      materialVariants: loaded.materialVariants,
      pointCloud: loaded.pointCloud,
      warnings: [],
    };
  } catch (err) {
    if (err instanceof LoadError) throw err;
    throw new LoadError('parse', err instanceof Error ? err.message : String(err));
  }
}

/** 从 URL 加载（用于 ?model= 参数和示例模型） */
export async function loadUrl(url: string, options: LoadOptions = {}): Promise<LoadResult> {
  options.onProgress?.({ stage: 'reading' });
  let response: Response;
  try {
    response = await fetch(url, { signal: options.signal });
  } catch (err) {
    if (options.signal?.aborted) throw new LoadError('aborted');
    throw new LoadError('network', err instanceof Error ? err.message : String(err));
  }
  if (!response.ok) throw new LoadError('network', `${response.status} ${response.statusText}`);
  const blob = await response.blob();
  const fileName = decodeURIComponent(new URL(url, location.href).pathname.split('/').pop() || 'model');
  const basePath = url.slice(0, url.lastIndexOf('/') + 1);
  return loadFiles([new File([blob], fileName)], { ...options, basePath });
}
