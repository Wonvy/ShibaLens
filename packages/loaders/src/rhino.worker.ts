/// <reference lib="webworker" />
/**
 * Rhino (.3dm) 解析 Worker，基于官方开源 rhino3dm v9 (OpenNURBS WASM，MIT 协议)。
 */
import rhino3dm from 'rhino3dm';
import wasmUrl from 'rhino3dm/rhino3dm.wasm?url';
import { parseRhino3dm } from './rhinoParser';
import { transferables } from './transfer';
import type { WorkerMessage } from './workerClient';

interface Request {
  buffer: ArrayBuffer;
  fileName: string;
}

const post = (msg: WorkerMessage, transfer: Transferable[] = []) => self.postMessage(msg, transfer);

self.onmessage = async (e: MessageEvent<Request>) => {
  const { buffer, fileName } = e.data;
  try {
    post({ type: 'progress', progress: { stage: 'engine' } });
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const rhino: any = await rhino3dm({ locateFile: () => wasmUrl });

    post({ type: 'progress', progress: { stage: 'parsing' } });
    const doc = parseRhino3dm(rhino, buffer, fileName, (ratio) => {
      post({ type: 'progress', progress: { stage: 'parsing', ratio } });
    });
    post({ type: 'progress', progress: { stage: 'building' } });
    post({ type: 'result', doc }, transferables(doc));
  } catch (err) {
    post({ type: 'error', message: err instanceof Error ? err.message : String(err) });
  }
};
