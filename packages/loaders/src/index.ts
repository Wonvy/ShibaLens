import { buildObject, type ModelDoc } from './doc';
import { baseName, detectFormat, FORMATS } from './formats';
import { loadWithThree } from './threeLoaders';
import { LoadError, type FormatDescriptor, type FormatId, type LoadOptions, type LoadResult } from './types';
import { runWorker } from './workerClient';

export * from './types';
export { buildObject, type ModelDoc } from './doc';
export { FORMATS, acceptExtensions, detectFormat, extensionOf, baseName } from './formats';

const createOcctWorker = () => new Worker(new URL('./occt.worker.ts', import.meta.url), { type: 'module' });
const createSkpWorker = () => new Worker(new URL('./skp.worker.ts', import.meta.url), { type: 'module' });
const createDxfWorker = () => new Worker(new URL('./dxf.worker.ts', import.meta.url), { type: 'module' });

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

export async function loadFiles(files: File[], options: LoadOptions = {}): Promise<LoadResult> {
  const picked = pickMainFile(files);
  if (!picked) throw new LoadError('unsupported', files.map((f) => f.name).join(', '));
  const { file, format } = picked;
  if (file.size === 0) throw new LoadError('empty', file.name);

  options.onProgress?.({ stage: 'reading' });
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
    return { ...common, unit: doc.unit ?? common.unit, root: await buildObject(doc), warnings: doc.warnings };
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

  if (format.id === 'skp') {
    const buffer = await file.arrayBuffer();
    return fromDoc(await runWorker(createSkpWorker, { buffer, fileName: name }, [buffer], options));
  }

  if (format.id === 'dxf') {
    const buffer = await file.arrayBuffer();
    return fromDoc(await runWorker(createDxfWorker, { buffer, fileName: name }, [buffer], options));
  }

  options.onProgress?.({ stage: 'parsing' });
  try {
    const root = await loadWithThree(format.id, file, files, options.basePath);
    if (options.signal?.aborted) throw new LoadError('aborted');
    return { ...common, root, warnings: [] };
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
