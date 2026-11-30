/// <reference lib="webworker" />
/**
 * DWG 解析 Worker：LibreDWG（GPL-3.0）把 DWG 转成 DXF，再交给 DXF 转换器。
 */
import { createModule } from '@mlightcad/libredwg-web';
import { decodeDxf, dxfToDoc } from '@shibalens/loaders/dxf';
import { transferables } from '@shibalens/loaders/transfer';
import type { WorkerMessage } from '@shibalens/loaders/worker';

/** LibreDWG 错误码：低于这个值的只是警告（例如有不认识的对象类型），图形一般完整 */
const DWG_ERR_CRITICAL = 128;

const post = (msg: WorkerMessage, transfer: Transferable[] = []) => self.postMessage(msg, transfer);

self.onmessage = async (e: MessageEvent<{ buffer: ArrayBuffer; fileName: string }>) => {
  try {
    post({ type: 'progress', progress: { stage: 'engine' } });
    const lib = await createModule();

    post({ type: 'progress', progress: { stage: 'parsing' } });
    lib.FS.writeFile('input.dwg', new Uint8Array(e.data.buffer));
    const error = lib.dwg_write_dxf('input.dwg', 'output.dxf');
    let dxf: Uint8Array | null = null;
    try {
      dxf = lib.FS.readFile('output.dxf');
    } catch {
      dxf = null;
    }
    if (!dxf || dxf.length < 32) throw new Error(`LibreDWG could not read this DWG (error code ${error})`);

    const doc = dxfToDoc(decodeDxf(dxf), e.data.fileName);
    if (error >= DWG_ERR_CRITICAL) doc.warnings.push({ key: 'warn.dwgPartial', params: { code: error } });

    post({ type: 'progress', progress: { stage: 'building' } });
    post({ type: 'result', doc }, transferables(doc));
  } catch (err) {
    post({ type: 'error', message: err instanceof Error ? err.message : String(err) });
  }
};
