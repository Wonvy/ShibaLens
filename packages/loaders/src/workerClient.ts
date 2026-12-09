import type { ModelDoc } from './doc';
import { LoadError, type LoadOptions, type LoadProgress } from './types';

export type WorkerMessage =
  | { type: 'progress'; progress: LoadProgress }
  | { type: 'result'; doc: ModelDoc }
  | { type: 'error'; message: string; stack?: string };

/**
 * 每次加载新建一个 Worker，用完就销毁：WASM 的内存只增不减，
 * 销毁 Worker 是把几百 MB 内存还给系统最可靠的办法。取消加载 = 直接 terminate。
 */
export function runWorker(
  createWorker: () => Worker,
  message: unknown,
  transfer: Transferable[],
  options: LoadOptions,
): Promise<ModelDoc> {
  return new Promise((resolve, reject) => {
    if (options.signal?.aborted) {
      reject(new LoadError('aborted'));
      return;
    }
    const worker = createWorker();
    const cleanup = () => {
      worker.terminate();
      options.signal?.removeEventListener('abort', onAbort);
    };
    const onAbort = () => {
      cleanup();
      reject(new LoadError('aborted'));
    };
    options.signal?.addEventListener('abort', onAbort);

    worker.onmessage = (e: MessageEvent<WorkerMessage>) => {
      const msg = e.data;
      if (msg.type === 'progress') {
        options.onProgress?.(msg.progress);
      } else if (msg.type === 'result') {
        cleanup();
        resolve(msg.doc);
      } else {
        cleanup();
        reject(new LoadError('parse', msg.message, { stack: msg.stack }));
      }
    };
    worker.onerror = (e) => {
      cleanup();
      reject(new LoadError('parse', e.message || 'Worker crashed (out of memory?)'));
    };
    worker.postMessage(message, transfer);
  });
}
