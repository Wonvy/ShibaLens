import { unzipSync } from 'fflate';
import { AUXILIARY_EXTENSIONS, detectFormat, extensionOf } from './formats';
import type { RelativeFile } from './threeLoaders';

const MAX_ZIP_ENTRIES = 500;
const MAX_ZIP_BYTES = 512 * 1024 * 1024;
const AUX_SET = new Set(AUXILIARY_EXTENSIONS);

function isRelevantArchiveEntry(path: string): boolean {
  if (!path || path.endsWith('/')) return false;
  const norm = path.replace(/\\/g, '/');
  if (norm.startsWith('__MACOSX/') || norm.includes('/__MACOSX/')) return false;
  const leaf = norm.split('/').pop() ?? '';
  if (!leaf || leaf.startsWith('.') || leaf === 'Thumbs.db') return false;
  if (detectFormat(leaf)) return true;
  return AUX_SET.has(extensionOf(leaf));
}

function attachRelativePath(file: File, relPath: string): File {
  const norm = relPath.replace(/\\/g, '/').replace(/^\/+/, '');
  (file as RelativeFile).slRelativePath = norm;
  return file;
}

/**
 * 展开输入文件列表：将 `.zip` 压缩包自动解压出其中的 3D 模型与贴图/MTL/bin 等附属文件，
 * 并保留压缩包内的相对路径，供多文件加载器准确解析子目录贴图。
 */
export async function expandInputFiles(files: File[], signal?: AbortSignal): Promise<File[]> {
  const hasZip = files.some((f) => extensionOf(f.name) === 'zip');
  if (!hasZip) return files;

  const out: File[] = [];
  for (const file of files) {
    if (signal?.aborted) break;
    if (extensionOf(file.name) !== 'zip') {
      out.push(file);
      continue;
    }
    const bytes = new Uint8Array(await file.arrayBuffer());
    if (signal?.aborted) break;
    const entries = unzipSync(bytes, {
      filter: (info) => isRelevantArchiveEntry(info.name),
    });
    let count = 0;
    let totalBytes = 0;
    for (const [entryPath, data] of Object.entries(entries)) {
      if (count >= MAX_ZIP_ENTRIES) break;
      totalBytes += data.byteLength;
      if (totalBytes > MAX_ZIP_BYTES) break;
      const norm = entryPath.replace(/\\/g, '/');
      const leaf = norm.split('/').pop() ?? norm;
      const extracted = new File([data as Uint8Array<ArrayBuffer>], leaf);
      out.push(attachRelativePath(extracted, norm));
      count++;
    }
  }
  return out;
}

interface FsEntryLike {
  isFile: boolean;
  isDirectory: boolean;
  name: string;
  fullPath?: string;
  file?: (success: (file: File) => void, error?: (err: unknown) => void) => void;
  createReader?: () => {
    readEntries: (success: (entries: FsEntryLike[]) => void, error?: (err: unknown) => void) => void;
  };
}

function readAllDirEntries(reader: NonNullable<FsEntryLike['createReader']> extends () => infer R ? R : never): Promise<FsEntryLike[]> {
  return new Promise((resolve) => {
    const all: FsEntryLike[] = [];
    const next = () => {
      reader.readEntries(
        (batch) => {
          if (!batch.length) resolve(all);
          else {
            all.push(...batch);
            next();
          }
        },
        () => resolve(all),
      );
    };
    next();
  });
}

async function walkEntry(entry: FsEntryLike, prefix: string, out: File[], limit: number): Promise<void> {
  if (out.length >= limit) return;
  if (entry.name.startsWith('.') || entry.name === '__MACOSX') return;
  if (entry.isFile && entry.file) {
    const file = await new Promise<File | null>((resolve) => {
      entry.file!(
        (f) => resolve(f),
        () => resolve(null),
      );
    });
    if (file) {
      const rel = prefix ? `${prefix}/${file.name}` : file.name;
      out.push(attachRelativePath(file, rel));
    }
    return;
  }
  if (entry.isDirectory && entry.createReader) {
    const children = await readAllDirEntries(entry.createReader());
    const nextPrefix = prefix ? `${prefix}/${entry.name}` : entry.name;
    for (const child of children) {
      if (out.length >= limit) break;
      await walkEntry(child, nextPrefix, out, limit);
    }
  }
}

/**
 * 从拖拽事件收集所有文件，支持直接拖入文件夹（递归读取子目录及贴图）与普通多文件。
 */
export async function collectDroppedFiles(dt: DataTransfer | null, limit = 1000): Promise<File[]> {
  if (!dt) return [];
  const items = Array.from(dt.items ?? []);
  const entries: FsEntryLike[] = [];
  for (const item of items) {
    const raw = (item as DataTransferItem & { webkitGetAsEntry?: () => unknown }).webkitGetAsEntry?.();
    if (raw) entries.push(raw as FsEntryLike);
  }

  if (!entries.length || !entries.some((e) => e.isDirectory)) {
    return Array.from(dt.files ?? []);
  }

  const out: File[] = [];
  for (const entry of entries) {
    if (out.length >= limit) break;
    await walkEntry(entry, '', out, limit);
  }
  return out.length ? out : Array.from(dt.files ?? []);
}
