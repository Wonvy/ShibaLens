/**
 * 材质库：引用本地的材质文件夹（例如 KeyShot 的资源库、Substance / Poly Haven 的贴图文件夹）。
 *
 * - 网页版（Chrome / Edge）：用 File System Access API 记住文件夹，不复制文件；刷新页面后要点一下重新授权
 * - 其他浏览器：只能导入一份副本（只复制材质相关的文件，有总大小上限）
 * - 桌面版：记住文件夹路径，直接从磁盘读
 */
import { done, getAll, getOne, openDb, putOne, request, STORES } from './db';

export interface MaterialLibrary {
  id: string;
  name: string;
  /** reference = 引用文件夹（不复制）；copy = 导入的副本 */
  kind: 'reference' | 'copy';
  /** 桌面版：文件夹路径 */
  path?: string;
  addedAt: number;
  /** 副本占用的空间 */
  bytes?: number;
}

export interface LibraryFile {
  /** 库内相对路径，用 / 分隔 */
  path: string;
  size: number;
}

/** 在本机找到的其他软件的材质 / 贴图文件夹 */
export interface DetectedFolder {
  /** 软件名，例如 KeyShot、SketchUp、Blender */
  app: string;
  kind: 'materials' | 'textures' | 'assets';
  path: string;
}

export interface LibraryStore {
  /** 能否直接引用文件夹（不复制文件） */
  readonly canReference: boolean;
  /** 自动查找本机软件的材质库（只有桌面版能做） */
  detect?(): Promise<DetectedFolder[]>;
  /** 按路径直接添加（桌面版，配合 detect 使用） */
  addPath?(path: string, name?: string): Promise<MaterialLibrary | null>;
  list(): Promise<MaterialLibrary[]>;
  /** 选择一个文件夹加入材质库；用户取消时返回 null */
  add(): Promise<MaterialLibrary | null>;
  remove(id: string): Promise<void>;
  rename(id: string, name: string): Promise<void>;
  /** 网页版刷新后需要重新授权才能读文件夹 */
  hasAccess(id: string): Promise<boolean>;
  /** 必须在用户点击里调用 */
  requestAccess(id: string): Promise<boolean>;
  files(id: string): Promise<LibraryFile[]>;
  read(id: string, path: string): Promise<Blob | null>;
  getCache<T>(id: string): Promise<T | null>;
  setCache(id: string, data: unknown): Promise<void>;
}

/** 材质库里我们关心的文件：材质定义 + 浏览器能解码的贴图 */
export const LIBRARY_EXTENSIONS = ['mtl', 'mtlx', 'kmp', 'skm', 'png', 'jpg', 'jpeg', 'webp', 'bmp', 'gif', 'avif'];
const MAX_FILES = 20_000;
const MAX_COPY_BYTES = 600 * 1024 * 1024;

export function isLibraryFile(name: string): boolean {
  const ext = name.split('.').pop()?.toLowerCase() ?? '';
  return LIBRARY_EXTENSIONS.includes(ext) && !name.startsWith('.');
}

function newId(): string {
  return 'lib-' + Array.from(crypto.getRandomValues(new Uint8Array(6)), (b) => b.toString(16).padStart(2, '0')).join('');
}

interface StoredLibrary extends MaterialLibrary {
  handle?: FileSystemDirectoryHandle;
}

type PermissionHandle = FileSystemDirectoryHandle & {
  queryPermission?: (d: { mode: 'read' }) => Promise<PermissionState>;
  requestPermission?: (d: { mode: 'read' }) => Promise<PermissionState>;
  values(): AsyncIterable<FileSystemDirectoryHandle | FileSystemFileHandle>;
};

/** 递归列出文件夹里的材质相关文件（跳过隐藏文件夹） */
async function walkHandle(dir: FileSystemDirectoryHandle): Promise<{ path: string; handle: FileSystemFileHandle }[]> {
  const out: { path: string; handle: FileSystemFileHandle }[] = [];
  const visit = async (d: FileSystemDirectoryHandle, prefix: string) => {
    try {
      for await (const entry of (d as PermissionHandle).values()) {
        if (out.length >= MAX_FILES) return;
        if (entry.name.startsWith('.') || entry.name === 'node_modules') continue;
        const path = prefix ? `${prefix}/${entry.name}` : entry.name;
        if (entry.kind === 'directory') await visit(entry as FileSystemDirectoryHandle, path);
        else if (isLibraryFile(entry.name)) out.push({ path, handle: entry as FileSystemFileHandle });
      }
    } catch {
      /* 没有权限或无法读取的子文件夹跳过 */
    }
  };
  await visit(dir, '');
  return out;
}

async function resolveHandle(root: FileSystemDirectoryHandle, path: string): Promise<FileSystemFileHandle | null> {
  const parts = path.split('/');
  let dir = root;
  try {
    for (const part of parts.slice(0, -1)) dir = await dir.getDirectoryHandle(part);
    return await dir.getFileHandle(parts[parts.length - 1]);
  } catch {
    return null;
  }
}

/** 浏览器不支持引用文件夹时：选文件夹并导入一份副本 */
function pickFolderAsFiles(): Promise<File[]> {
  return new Promise((resolve) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.multiple = true;
    (input as HTMLInputElement & { webkitdirectory: boolean }).webkitdirectory = true;
    input.style.display = 'none';
    input.addEventListener('change', () => {
      resolve(Array.from(input.files ?? []));
      input.remove();
    });
    input.addEventListener('cancel', () => {
      resolve([]);
      input.remove();
    });
    document.body.appendChild(input);
    input.click();
  });
}

export interface DesktopLibraryAccess {
  pickFolder(): Promise<string | null>;
  detect?(): Promise<DetectedFolder[]>;
  walk(root: string): Promise<LibraryFile[]>;
  readFile(absolutePath: string): Promise<Uint8Array>;
}

const DESKTOP_MIME: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
  bmp: 'image/bmp',
  gif: 'image/gif',
  avif: 'image/avif',
  mtl: 'text/plain',
  mtlx: 'application/xml',
  kmp: 'application/zip',
  skm: 'application/zip',
};

export function createLibraryStore(desktop?: DesktopLibraryAccess): LibraryStore {
  const fsAccess = typeof window !== 'undefined' && window.isSecureContext && 'showDirectoryPicker' in window;
  const canReference = !!desktop || fsAccess;
  /** 目录句柄内存缓存（某些环境里 IndexedDB 无法存储句柄） */
  const dirHandleCache = new Map<string, FileSystemDirectoryHandle>();
  /** 文件句柄缓存：同一次会话里不用每次都从根目录找 */
  const handleCache = new Map<string, Map<string, FileSystemFileHandle>>();

  const get = (id: string) => getOne<StoredLibrary>(STORES.libraries, id);

  const store: LibraryStore = {
    canReference,
    detect: desktop?.detect,
    addPath: desktop
      ? async (path, name) => {
          const existing = (await getAll<StoredLibrary>(STORES.libraries)).find((l) => l.path === path);
          if (existing) return null;
          const lib: StoredLibrary = { id: newId(), name: name ?? path.split(/[\\/]/).filter(Boolean).pop() ?? path, kind: 'reference', path, addedAt: Date.now() };
          await putOne(STORES.libraries, lib);
          return lib;
        }
      : undefined,

    async list() {
      try {
        const all = await getAll<StoredLibrary>(STORES.libraries);
        return all.map(({ handle: _h, ...lib }) => lib).sort((a, b) => a.addedAt - b.addedAt);
      } catch {
        return [];
      }
    },

    async add() {
      if (desktop) {
        const path = await desktop.pickFolder();
        if (!path) return null;
        const lib: StoredLibrary = { id: newId(), name: path.split(/[\\/]/).filter(Boolean).pop() ?? path, kind: 'reference', path, addedAt: Date.now() };
        await putOne(STORES.libraries, lib);
        return lib;
      }
      if (fsAccess) {
        try {
          const win = window as unknown as { showDirectoryPicker: (o: object) => Promise<FileSystemDirectoryHandle> };
          const handle = await win.showDirectoryPicker({ id: 'shibalens-materials', mode: 'read' });
          const lib: StoredLibrary = { id: newId(), name: handle.name, kind: 'reference', addedAt: Date.now(), handle };
          dirHandleCache.set(lib.id, handle);
          try {
            await putOne(STORES.libraries, lib);
          } catch {
            const { handle: _h, ...meta } = lib;
            await putOne(STORES.libraries, meta);
          }
          const { handle: _h, ...meta } = lib;
          return meta;
        } catch (err) {
          if (err instanceof DOMException && err.name === 'AbortError') return null; // 用户取消
          // 受限环境（iframe / WebView / 策略限制）调用 showDirectoryPicker 失败时，降级为导入副本
        }
      }
      // 只能导入副本
      const raw = await pickFolderAsFiles();
      if (!raw.length) return null;
      const rootName = (raw[0] as File & { webkitRelativePath?: string }).webkitRelativePath?.split('/')[0] || 'Materials';
      const files = raw.filter((f) => isLibraryFile(f.name)).slice(0, MAX_FILES);
      const id = newId();
      let bytes = 0;
      if (files.length) {
        const db = await openDb();
        const tx = db.transaction(STORES.libraryFiles, 'readwrite');
        for (const f of files) {
          if (bytes + f.size > MAX_COPY_BYTES) break;
          bytes += f.size;
          const rel = ((f as File & { webkitRelativePath?: string }).webkitRelativePath ?? f.name).split('/').slice(1).join('/') || f.name;
          tx.objectStore(STORES.libraryFiles).put({ id: `${id}|${rel}`, file: f });
        }
        await done(tx);
      }
      const lib: StoredLibrary = { id, name: rootName, kind: 'copy', addedAt: Date.now(), bytes };
      await putOne(STORES.libraries, lib);
      return lib;
    },

    async remove(id) {
      dirHandleCache.delete(id);
      handleCache.delete(id);
      const db = await openDb();
      // 引用的库只删记录，不碰原文件夹；副本把复制的文件一起删掉
      const keys = await request(db.transaction(STORES.libraryFiles, 'readonly').objectStore(STORES.libraryFiles).getAllKeys());
      const tx = db.transaction([STORES.libraries, STORES.libraryFiles, STORES.libraryCache], 'readwrite');
      tx.objectStore(STORES.libraries).delete(id);
      tx.objectStore(STORES.libraryCache).delete(id);
      for (const k of keys) if (String(k).startsWith(`${id}|`)) tx.objectStore(STORES.libraryFiles).delete(k);
      await done(tx);
    },

    async rename(id, name) {
      const lib = await get(id);
      if (lib) await putOne(STORES.libraries, { ...lib, name: name.trim() || lib.name });
    },

    async hasAccess(id) {
      const lib = await get(id);
      if (!lib) return false;
      if (lib.kind === 'copy' || lib.path) return true;
      const h = (lib.handle ?? dirHandleCache.get(id)) as PermissionHandle | undefined;
      if (!h?.queryPermission) return !!h;
      return (await h.queryPermission({ mode: 'read' })) === 'granted';
    },

    async requestAccess(id) {
      const lib = await get(id);
      if (!lib) return false;
      if (lib.kind === 'copy' || lib.path) return true;
      const h = (lib.handle ?? dirHandleCache.get(id)) as PermissionHandle | undefined;
      if (!h) return false;
      if (!h.requestPermission) return true;
      return (await h.requestPermission({ mode: 'read' })) === 'granted';
    },

    async files(id) {
      const lib = await get(id);
      if (!lib) return [];
      if (lib.path && desktop) return desktop.walk(lib.path);
      const handle = lib.handle ?? dirHandleCache.get(id);
      if (handle) {
        const entries = await walkHandle(handle);
        handleCache.set(id, new Map(entries.map((e) => [e.path, e.handle])));
        return entries.map((e) => ({ path: e.path, size: 0 }));
      }
      const db = await openDb();
      const all = await request(db.transaction(STORES.libraryFiles, 'readonly').objectStore(STORES.libraryFiles).getAll() as IDBRequest<{ id: string; file: File }[]>);
      return all.filter((r) => r.id.startsWith(`${id}|`)).map((r) => ({ path: r.id.slice(id.length + 1), size: r.file.size }));
    },

    async read(id, path) {
      try {
        const lib = await get(id);
        if (!lib) return null;
        if (lib.path && desktop) {
          const sep = lib.path.includes('\\') ? '\\' : '/';
          const data = await desktop.readFile(`${lib.path.replace(/[\\/]+$/, '')}${sep}${path.split('/').join(sep)}`);
          const ext = path.split('.').pop()?.toLowerCase() ?? '';
          return new Blob([data as Uint8Array<ArrayBuffer>], { type: DESKTOP_MIME[ext] ?? '' });
        }
        const handle = lib.handle ?? dirHandleCache.get(id);
        if (handle) {
          const fh = handleCache.get(id)?.get(path) ?? (await resolveHandle(handle, path));
          return fh ? await fh.getFile() : null;
        }
        const row = await getOne<{ file: File }>(STORES.libraryFiles, `${id}|${path}`);
        return row?.file ?? null;
      } catch {
        return null;
      }
    },

    async getCache<T>(id: string) {
      try {
        return ((await getOne<{ data: T }>(STORES.libraryCache, id))?.data ?? null) as T | null;
      } catch {
        return null;
      }
    },

    async setCache(id, data) {
      try {
        await putOne(STORES.libraryCache, { id, data, savedAt: Date.now() });
      } catch {
        /* ignore */
      }
    },
  };
  return store;
}
