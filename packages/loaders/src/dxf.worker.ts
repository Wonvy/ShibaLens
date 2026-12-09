/// <reference lib="webworker" />
/** DXF 解析 Worker（支持 ASCII DXF 与 Binary DXF） */
import { transferables } from './transfer';
import { parseDxfBytesToDoc } from './dxf/convert';
import type { WorkerMessage } from './workerClient';

const post = (msg: WorkerMessage, transfer: Transferable[] = []) => self.postMessage(msg, transfer);

self.onmessage = (e: MessageEvent<{ buffer: ArrayBuffer; fileName: string }>) => {
  try {
    post({ type: 'progress', progress: { stage: 'parsing' } });
    const bytes = new Uint8Array(e.data.buffer);
    const doc = parseDxfBytesToDoc(bytes, e.data.fileName);
    post({ type: 'progress', progress: { stage: 'building' } });
    post({ type: 'result', doc }, transferables(doc));
  } catch (err) {
    post({
      type: 'error',
      message: err instanceof Error ? err.message : String(err),
      stack: err instanceof Error ? err.stack : undefined,
    });
  }
};
