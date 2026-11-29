import { buildObject } from './doc';
import { baseName, detectFormat, FORMATS } from './formats';
import { loadWithThree } from './threeLoaders';
import { LoadError, type FormatDescriptor, type LoadOptions, type LoadResult } from './types';
import { runWorker } from './workerClient';

export * from './types';
export { FORMATS, ACCEPT_EXTENSIONS, detectFormat, extensionOf, baseName } from './formats';

const createOcctWorker = () => new Worker(new URL('./occt.worker.ts', import.meta.url), { type: 'module' });
const createSkpWorker = () => new Worker(new URL('./skp.worker.ts', import.meta.url), { type: 'module' });

/** 多个文件里挑出主模型文件（其余当作材质、贴图等附属文件） */
function pickMainFile(files: File[]): { file: File; format: FormatDescriptor } | null {
  for (const format of FORMATS) {
    const file = files.find((f) => detectFormat(f.name)?.id === format.id);
    if (file) return { file, format };
  }
  return null;
}

export async function loadFiles(files: File[], options: LoadOptions = {}): Promise<LoadResult> {
  const picked = pickMainFile(files);
  if (!picked) throw new LoadError('unsupported', files.map((f) => f.name).join(', '));
  const { file, format } = picked;
  if (file.size === 0) throw new LoadError('empty', file.name);

  options.onProgress?.({ stage: 'reading' });
  const name = baseName(file.name);
  const common = { name, format: format.id, formatLabel: format.label, unit: format.unit, upAxis: format.upAxis };

  if (format.id === 'step' || format.id === 'iges' || format.id === 'brep') {
    const buffer = await file.arrayBuffer();
    const doc = await runWorker(
      createOcctWorker,
      { format: format.id, buffer, quality: options.quality ?? 'normal', fileName: name },
      [buffer],
      options,
    );
    options.onProgress?.({ stage: 'building' });
    return { ...common, root: await buildObject(doc), warnings: doc.warnings };
  }

  if (format.id === 'skp') {
    const buffer = await file.arrayBuffer();
    const doc = await runWorker(createSkpWorker, { buffer, fileName: name }, [buffer], options);
    options.onProgress?.({ stage: 'building' });
    return { ...common, root: await buildObject(doc), warnings: doc.warnings };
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
