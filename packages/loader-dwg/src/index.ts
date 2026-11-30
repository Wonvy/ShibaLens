/**
 * DWG 支持（GPL-3.0）。
 *
 * 这个包依赖 LibreDWG（GPL-3.0），所以独立出来：应用启动时调用 registerDwg() 注册格式。
 * 如果以后需要发布不含 GPL 代码的版本，删除这个包和 registerDwg() 调用即可，其余代码不受影响。
 */
import { baseName, registerFormat } from '@shibalens/loaders';
import { runWorker } from '@shibalens/loaders/worker';

const createDwgWorker = () => new Worker(new URL('./dwg.worker.ts', import.meta.url), { type: 'module' });

export function registerDwg(): void {
  registerFormat(
    { id: 'dwg', label: 'DWG', extensions: ['dwg'], kind: 'drawing', upAxis: 'Z', unit: 'unknown', worker: true },
    async (file, options) => {
      const buffer = await file.arrayBuffer();
      return runWorker(createDwgWorker, { buffer, fileName: baseName(file.name) }, [buffer], options);
    },
  );
}
