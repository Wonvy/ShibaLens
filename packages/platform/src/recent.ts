/**
 * 最近打开的文件。
 *
 * 网页端拿不到文件路径，所以把文件内容本身存进 IndexedDB（有大小上限）；
 * 桌面端知道路径时只记路径，重新打开时从磁盘读。
 */

export interface RecentEntry {
  id: string;
  name: string;
  format?: string;
  fileNames: string[];
  size: number;
  openedAt: number;
  /** 缩略图 data URL */
  thumbnail?: string;
  /** 桌面端：文件路径 */
  paths?: string[];
  /** 是否能直接重新打开（缓存了内容或者有路径） */
  available: boolean;
}

export interface RecentStore {
  list(): Promise<RecentEntry[]>;
  add(files: File[], meta: { name: string; format?: string }): Promise<RecentEntry | null>;
  setThumbnail(id: string, dataUrl: string): Promise<void>;
  /** 读回文件；文件没缓存或者已经不存在时返回 null */
  open(id: string): Promise<File[] | null>;
  remove(id: string): Promise<void>;
  clear(): Promise<void>;
}

const DB_NAME = 'shibalens';
const DB_VERSION = 1;
const META = 'recent';
const BLOBS = 'recentFiles';
const MAX_ENTRIES = 12;
const MAX_ENTRY_BYTES = 150 * 1024 * 1024;
const MAX_TOTAL_BYTES = 400 * 1024 * 1024;

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(META)) db.createObjectStore(META, { keyPath: 'id' });
      if (!db.objectStoreNames.contains(BLOBS)) db.createObjectStore(BLOBS, { keyPath: 'id' });
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

function done(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error);
  });
}

function request<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

/** 同一组文件（名字 + 大小 + 修改时间）算同一条记录 */
function signature(files: File[], paths?: (string | undefined)[]): string {
  const parts = files.map((f, i) => paths?.[i] ?? `${f.name}:${f.size}:${f.lastModified}`).sort();
  let h = 2166136261;
  for (const ch of parts.join('|')) h = Math.imul(h ^ ch.charCodeAt(0), 16777619);
  return (h >>> 0).toString(36);
}

export interface RecentStoreOptions {
  /** 桌面端：文件对应的磁盘路径 */
  pathOf?: (file: File) => string | undefined;
  /** 桌面端：按路径读回文件 */
  readPaths?: (paths: string[]) => Promise<File[]>;
}

export function createRecentStore(options: RecentStoreOptions = {}): RecentStore {
  let dbPromise: Promise<IDBDatabase> | null = null;
  const db = () => (dbPromise ??= openDb());

  const all = async (): Promise<RecentEntry[]> => {
    const d = await db();
    const list = await request(d.transaction(META, 'readonly').objectStore(META).getAll() as IDBRequest<RecentEntry[]>);
    return list.sort((a, b) => b.openedAt - a.openedAt);
  };

  /** 超出条数或总大小时，从最旧的开始删 */
  const prune = async () => {
    const list = await all();
    let total = 0;
    const d = await db();
    const tx = d.transaction([META, BLOBS], 'readwrite');
    list.forEach((e, i) => {
      const cachedBytes = e.available && !e.paths ? e.size : 0;
      if (i >= MAX_ENTRIES) {
        tx.objectStore(META).delete(e.id);
        tx.objectStore(BLOBS).delete(e.id);
        return;
      }
      if (total + cachedBytes > MAX_TOTAL_BYTES) {
        tx.objectStore(BLOBS).delete(e.id);
        tx.objectStore(META).put({ ...e, available: false });
        return;
      }
      total += cachedBytes;
    });
    await done(tx);
  };

  return {
    async list() {
      try {
        return await all();
      } catch {
        return []; // 隐私模式等情况下 IndexedDB 不可用
      }
    },

    async add(files, meta) {
      try {
        if (!files.length) return null;
        const paths = options.pathOf ? files.map(options.pathOf) : undefined;
        const hasPaths = !!paths && paths.every(Boolean);
        const size = files.reduce((s, f) => s + f.size, 0);
        const id = signature(files, hasPaths ? paths : undefined);
        const d = await db();
        const old = await request(d.transaction(META, 'readonly').objectStore(META).get(id) as IDBRequest<RecentEntry | undefined>);
        const cache = !hasPaths && size <= MAX_ENTRY_BYTES;
        const entry: RecentEntry = {
          id,
          name: meta.name,
          format: meta.format,
          fileNames: files.map((f) => f.name),
          size,
          openedAt: Date.now(),
          thumbnail: old?.thumbnail,
          paths: hasPaths ? (paths as string[]) : undefined,
          available: hasPaths || cache,
        };
        const tx = d.transaction([META, BLOBS], 'readwrite');
        tx.objectStore(META).put(entry);
        if (cache) tx.objectStore(BLOBS).put({ id, files });
        else tx.objectStore(BLOBS).delete(id);
        await done(tx);
        await prune();
        return entry;
      } catch {
        return null;
      }
    },

    async setThumbnail(id, dataUrl) {
      try {
        const d = await db();
        const store = d.transaction(META, 'readwrite').objectStore(META);
        const entry = await request(store.get(id) as IDBRequest<RecentEntry | undefined>);
        if (!entry) return;
        const tx = d.transaction(META, 'readwrite');
        tx.objectStore(META).put({ ...entry, thumbnail: dataUrl });
        await done(tx);
      } catch {
        /* 缩略图存不了不影响使用 */
      }
    },

    async open(id) {
      try {
        const d = await db();
        const entry = await request(d.transaction(META, 'readonly').objectStore(META).get(id) as IDBRequest<RecentEntry | undefined>);
        if (!entry || !entry.available) return null;
        if (entry.paths && options.readPaths) return await options.readPaths(entry.paths);
        const blob = await request(d.transaction(BLOBS, 'readonly').objectStore(BLOBS).get(id) as IDBRequest<{ files: File[] } | undefined>);
        return blob?.files ?? null;
      } catch {
        return null;
      }
    },

    async remove(id) {
      try {
        const d = await db();
        const tx = d.transaction([META, BLOBS], 'readwrite');
        tx.objectStore(META).delete(id);
        tx.objectStore(BLOBS).delete(id);
        await done(tx);
      } catch {
        /* ignore */
      }
    },

    async clear() {
      try {
        const d = await db();
        const tx = d.transaction([META, BLOBS], 'readwrite');
        tx.objectStore(META).clear();
        tx.objectStore(BLOBS).clear();
        await done(tx);
      } catch {
        /* ignore */
      }
    },
  };
}
