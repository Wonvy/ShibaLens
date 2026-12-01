/// <reference lib="webworker" />
/**
 * DWG 解析 Worker：优先使用 LibreDWG.convertEx() 直读 DwgDatabase 映射为 ModelDoc（保留真彩色、图层、线型、布局与全部实体）；
 * 若直读失败或无实体，再回退到 dwg_write_dxf → DXF 解析器。
 */
import { createModule, Dwg_File_Type, LibreDwg } from '@mlightcad/libredwg-web';
import { drawingToDoc, parseDxfBytesToDoc } from '@shibalens/loaders/dxf';
import { transferables } from '@shibalens/loaders/transfer';
import type { WorkerMessage } from '@shibalens/loaders/worker';
import { dwgDatabaseToDrawing } from './dwgToDrawing';

/** LibreDWG 错误码：低于这个值的只是警告（例如有不认识的对象类型），图形一般完整 */
const DWG_ERR_CRITICAL = 128;

const DWG_VERSIONS: Record<string, string> = {
  AC1009: 'AutoCAD R11/R12',
  AC1012: 'AutoCAD R13',
  AC1014: 'AutoCAD R14',
  AC1015: 'AutoCAD 2000',
  AC1018: 'AutoCAD 2004',
  AC1021: 'AutoCAD 2007',
  AC1024: 'AutoCAD 2010',
  AC1027: 'AutoCAD 2013',
  AC1032: 'AutoCAD 2018+',
};

function detectDwgVersion(buf: ArrayBuffer): string {
  if (buf.byteLength < 6) return 'unknown';
  const sig = new TextDecoder('ascii').decode(new Uint8Array(buf, 0, 6));
  const label = DWG_VERSIONS[sig];
  return label ? `${sig} (${label})` : sig;
}

const post = (msg: WorkerMessage, transfer: Transferable[] = []) => self.postMessage(msg, transfer);

self.onmessage = async (e: MessageEvent<{ buffer: ArrayBuffer; fileName: string }>) => {
  try {
    post({ type: 'progress', progress: { stage: 'engine' } });
    const wasm = await createModule();
    const version = detectDwgVersion(e.data.buffer);

    post({ type: 'progress', progress: { stage: 'parsing' } });

    // 主路径：直接通过 LibreDwg.convertEx 读取 DwgDatabase，无中间 ASCII DXF 序列化开销
    try {
      const lib = LibreDwg.createByWasmInstance(wasm as never);
      const dataPtr = lib.dwg_read_data(e.data.buffer, Dwg_File_Type.DWG);
      if (dataPtr) {
        try {
          const { database, stats } = lib.convertEx(dataPtr);
          const drawing = dwgDatabaseToDrawing(database);
          const doc = drawingToDoc(drawing, e.data.fileName);
          if (stats?.unknownEntityCount > 0) {
            doc.warnings.push({ key: 'warn.dwgPartial', params: { code: stats.unknownEntityCount } });
          }
          post({ type: 'progress', progress: { stage: 'building' } });
          post({ type: 'result', doc }, transferables(doc));
          return;
        } finally {
          lib.dwg_free(dataPtr);
        }
      }
    } catch {
      // 直读异常时回退到 dwg_write_dxf
    }

    // 回退路径：LibreDWG 转 DXF 再由 DXF 解析器处理
    wasm.FS.writeFile('input.dwg', new Uint8Array(e.data.buffer));
    const error = wasm.dwg_write_dxf('input.dwg', 'output.dxf');
    let dxf: Uint8Array | null = null;
    try {
      dxf = wasm.FS.readFile('output.dxf');
    } catch {
      dxf = null;
    }
    if (!dxf || dxf.length < 32) {
      throw new Error(`LibreDWG could not read this DWG [${version}] (error code ${error})`);
    }

    const doc = parseDxfBytesToDoc(dxf, e.data.fileName);
    if (error >= DWG_ERR_CRITICAL) doc.warnings.push({ key: 'warn.dwgPartial', params: { code: error } });

    post({ type: 'progress', progress: { stage: 'building' } });
    post({ type: 'result', doc }, transferables(doc));
  } catch (err) {
    post({ type: 'error', message: err instanceof Error ? err.message : String(err) });
  }
};
