/// <reference lib="webworker" />
/** DXF 解析 Worker */
import { transferables } from './transfer';
import { decodeDxf, dxfToDoc } from './dxf/convert';
import type { WorkerMessage } from './workerClient';

const post = (msg: WorkerMessage, transfer: Transferable[] = []) => self.postMessage(msg, transfer);

self.onmessage = (e: MessageEvent<{ buffer: ArrayBuffer; fileName: string }>) => {
  try {
    post({ type: 'progress', progress: { stage: 'parsing' } });
    const bytes = new Uint8Array(e.data.buffer);
    if (new TextDecoder('latin1').decode(bytes.subarray(0, 22)) === 'AutoCAD Binary DXF\r\n\u001a\u0000'.slice(0, 22)) {
      throw new Error('Binary DXF is not supported yet — please save it as ASCII DXF');
    }
    const doc = dxfToDoc(decodeDxf(bytes), e.data.fileName);
    post({ type: 'progress', progress: { stage: 'building' } });
    post({ type: 'result', doc }, transferables(doc));
  } catch (err) {
    post({ type: 'error', message: err instanceof Error ? err.message : String(err) });
  }
};
