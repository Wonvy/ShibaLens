/**
 * 桌面端（Tauri）的平台实现：原生打开/保存对话框、按路径读文件、文件关联、在线更新。
 * 只在 Tauri 里动态加载，网页版不会打包进首屏。
 */
import {
  createLibraryStore,
  createRecentStore,
  isLibraryFile,
  safeLocalStorage,
  type DetectedFolder,
  type LibraryFile,
  type Platform,
  type ShareInfo,
  type SharePresence,
  type ShareSyncMessage,
  type ShareSyncState,
  type ShareTransport,
  type ThumbnailInspection,
} from '@shibalens/platform';
import { AUXILIARY_EXTENSIONS, extensionOf, type RelativeFile } from '@shibalens/loaders';
import { documentDir, homeDir } from '@tauri-apps/api/path';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { open, save } from '@tauri-apps/plugin-dialog';
import { readDir, readFile, writeFile } from '@tauri-apps/plugin-fs';
import { relaunch } from '@tauri-apps/plugin-process';
import { check, type Update } from '@tauri-apps/plugin-updater';

const baseName = (p: string) => p.split(/[\\/]/).pop() ?? p;

/**
 * 桌面版内置的共享服务（src-tauri/src/share.rs）。主机就是桌面窗口本身：
 * 不走 HTTP，用命令开关服务、上传模型、发同步消息，用事件收在线列表和访客的画面变化。
 */
const tauriShare: ShareTransport = {
  info: () => invoke<ShareInfo>('share_info'),

  async setRunning(on) {
    await invoke(on ? 'share_start' : 'share_stop');
  },

  async setTunnel(on) {
    await invoke('share_tunnel', { on });
  },

  async uploadModel(body) {
    return invoke<string>('share_model', new Uint8Array(await body.arrayBuffer()));
  },

  connect(self, handlers) {
    const pending = [
      listen<SharePresence[]>('share-presence', (e) => handlers.presence(e.payload)),
      listen<ShareSyncMessage>('share-sync', (e) => handlers.sync(e.payload)),
      listen<ShareSyncState>('share-sync-state', (e) => handlers.syncState(e.payload)),
      listen<{ id: string }>('share-activity', (e) => handlers.activity(e.payload.id)),
    ];
    // 监听都挂好之后再报到，服务会回发一次当前状态
    void Promise.all(pending).then(() => invoke('share_hello', { id: self.id, name: self.name }));
    return () => pending.forEach((p) => void p.then((unlisten) => unlisten()));
  },

  async updatePresence(_id, patch) {
    await invoke('share_presence', { name: patch.name ?? null, model: patch.model ?? null, setModel: 'model' in patch });
  },

  async setSync(on, snapshot) {
    await invoke('share_sync_state', { enabled: on, snapshot });
  },

  async sendSync(message) {
    await invoke('share_sync_send', { message });
  },

  async setAccess(patch) {
    await invoke('share_access', { required: patch.required ?? null, regenerate: !!patch.regenerate });
  },

  // 桌面窗口就是主机，不需要访问密码
  async submitCode() {
    return { ok: true };
  },

  async sendActivity(id) {
    await invoke('share_activity', { id });
  },
};

/** 递归列出材质文件夹里的材质定义和贴图 */
async function walkFolder(root: string): Promise<LibraryFile[]> {
  const sep = root.includes('\\') ? '\\' : '/';
  const out: LibraryFile[] = [];
  const visit = async (dir: string, prefix: string) => {
    if (out.length >= 20_000) return;
    let entries: Awaited<ReturnType<typeof readDir>>;
    try {
      entries = await readDir(dir);
    } catch {
      return; // 没有权限的子文件夹跳过
    }
    for (const e of entries) {
      if (e.name.startsWith('.')) continue;
      const rel = prefix ? `${prefix}/${e.name}` : e.name;
      if (e.isDirectory) await visit(`${dir}${sep}${e.name}`, rel);
      else if (e.isFile && isLibraryFile(e.name)) out.push({ path: rel, size: 0 });
    }
  };
  await visit(root.replace(/[\\/]+$/, ''), '');
  return out;
}

/**
 * 常见软件的材质 / 贴图文件夹（* 匹配版本号，例如 SketchUp 2024、KeyShot 11、KeyShot Studio）。
 * 每一段都按不区分大小写匹配，不同版本的目录名大小写不一样。
 */
function materialFolderPatterns(home: string, docs: string): { app: string; kind: DetectedFolder['kind']; pattern: string }[] {
  const ua = navigator.userAgent;
  if (/Windows/i.test(ua)) {
    return [
      { app: 'KeyShot', kind: 'materials', pattern: `${docs}\\KeyShot*\\Materials` },
      { app: 'KeyShot', kind: 'textures', pattern: `${docs}\\KeyShot*\\Textures` },
      { app: 'KeyShot', kind: 'materials', pattern: 'C:\\Users\\Public\\Documents\\KeyShot*\\Materials' },
      { app: 'KeyShot', kind: 'textures', pattern: 'C:\\Users\\Public\\Documents\\KeyShot*\\Textures' },
      { app: 'SketchUp', kind: 'materials', pattern: 'C:\\ProgramData\\SketchUp\\SketchUp*\\SketchUp\\Materials' },
      { app: 'SketchUp', kind: 'materials', pattern: `${home}\\AppData\\Roaming\\SketchUp\\SketchUp*\\SketchUp\\Materials` },
      { app: 'Blender', kind: 'assets', pattern: `${docs}\\Blender\\Assets` },
      { app: 'Blender', kind: 'assets', pattern: 'C:\\Program Files\\Blender Foundation\\Blender*\\*\\datafiles\\assets' },
    ];
  }
  if (/Mac/i.test(ua)) {
    return [
      { app: 'KeyShot', kind: 'materials', pattern: '/Library/Application Support/KeyShot*/Materials' },
      { app: 'KeyShot', kind: 'textures', pattern: '/Library/Application Support/KeyShot*/Textures' },
      { app: 'KeyShot', kind: 'materials', pattern: `${home}/Library/Application Support/KeyShot*/Materials` },
      { app: 'KeyShot', kind: 'textures', pattern: `${home}/Library/Application Support/KeyShot*/Textures` },
      { app: 'KeyShot', kind: 'materials', pattern: `${docs}/KeyShot*/Materials` },
      { app: 'SketchUp', kind: 'materials', pattern: '/Applications/SketchUp*/SketchUp.app/Contents/Resources/Content/Materials' },
      { app: 'SketchUp', kind: 'materials', pattern: `${home}/Library/Application Support/SketchUp*/SketchUp/Materials` },
      { app: 'Blender', kind: 'assets', pattern: `${docs}/Blender/Assets` },
      { app: 'Blender', kind: 'assets', pattern: '/Applications/Blender*.app/Contents/Resources/*/datafiles/assets' },
    ];
  }
  return [{ app: 'Blender', kind: 'assets', pattern: `${docs}/Blender/Assets` }];
}

/** 展开带 * 的路径：固定段直接拼接，只有含 * 的段才列目录匹配（不区分大小写） */
async function expandPattern(pattern: string): Promise<string[]> {
  const sep = pattern.includes('\\') ? '\\' : '/';
  const parts = pattern.split(sep);
  let current = [parts[0] === '' ? sep : `${parts[0]}${sep}`];
  const joinDir = (dir: string, seg: string) => (dir.endsWith(sep) ? `${dir}${seg}` : `${dir}${sep}${seg}`);
  let hadWildcard = false;
  for (const part of parts.slice(1)) {
    if (!part) continue;
    if (!part.includes('*')) {
      current = current.map((dir) => joinDir(dir, part));
      continue;
    }
    hadWildcard = true;
    const re = new RegExp(`^${part.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*')}$`, 'i');
    const next: string[] = [];
    for (const dir of current) {
      let entries: Awaited<ReturnType<typeof readDir>>;
      try {
        entries = await readDir(dir);
      } catch {
        continue;
      }
      for (const e of entries) if (e.isDirectory && re.test(e.name)) next.push(joinDir(dir, e.name));
    }
    current = next.slice(0, 20);
    if (!current.length) break;
  }
  if (!hadWildcard || !parts[parts.length - 1]?.includes('*')) {
    const existing: string[] = [];
    for (const dir of current) {
      try {
        await readDir(dir);
        existing.push(dir);
      } catch {
        /* 目录不存在或无权限 */
      }
    }
    return existing;
  }
  return current;
}

async function detectMaterialFolders(): Promise<DetectedFolder[]> {
  const strip = (p: string) => p.replace(/[\\/]+$/, '');
  const [home, docs] = await Promise.all([homeDir().then(strip), documentDir().then(strip)]);
  const found: DetectedFolder[] = [];
  const seen = new Set<string>();
  for (const c of materialFolderPatterns(home, docs)) {
    for (const path of await expandPattern(c.pattern)) {
      if (seen.has(path.toLowerCase())) continue;
      seen.add(path.toLowerCase());
      found.push({ app: c.app, kind: c.kind, path });
    }
  }
  return found;
}

/** 会引用外部材质/贴图/缓冲文件的格式，桌面端双击单文件时自动扫描同目录及贴图子目录 */
const MULTI_FILE_EXTS = new Set(['obj', 'gltf', 'dae', 'fbx', '3ds', 'wrl', 'usd', 'usda', 'usdc']);
const AUX_EXT_SET = new Set(AUXILIARY_EXTENSIONS);
const TEXTURE_SUBDIRS = new Set(['textures', 'texture', 'maps', 'map', 'images', 'image', 'materials', 'material', 'tex', 'assets']);
const MAX_SIBLING_FILES = 80;
const MAX_SIBLING_TOTAL_BYTES = 150 * 1024 * 1024;
const MAX_SINGLE_SIBLING_BYTES = 50 * 1024 * 1024;

function parentDirOf(filePath: string): { dir: string; sep: string } | null {
  const sep = filePath.includes('\\') ? '\\' : '/';
  const idx = Math.max(filePath.lastIndexOf('\\'), filePath.lastIndexOf('/'));
  if (idx <= 0) return null;
  return { dir: filePath.slice(0, idx), sep };
}

/** 扫描主模型同目录及常见贴图子目录中的附属文件（.mtl / .bin / 贴图等） */
async function collectSiblingAuxFiles(mainPath: string, alreadyLoaded: Set<string>): Promise<File[]> {
  const parent = parentDirOf(mainPath);
  if (!parent) return [];
  const mainStem = baseName(mainPath).replace(/\.[^.]+$/, '').toLowerCase();
  const out: File[] = [];
  let totalBytes = 0;

  const scanDir = async (dir: string, relPrefix: string, depth: number) => {
    if (out.length >= MAX_SIBLING_FILES || totalBytes >= MAX_SIBLING_TOTAL_BYTES) return;
    let entries: Awaited<ReturnType<typeof readDir>>;
    try {
      entries = await readDir(dir);
    } catch {
      return;
    }
    for (const e of entries) {
      if (out.length >= MAX_SIBLING_FILES || totalBytes >= MAX_SIBLING_TOTAL_BYTES) break;
      if (!e.name || e.name.startsWith('.')) continue;
      const fullPath = `${dir}${parent.sep}${e.name}`;
      const relPath = relPrefix ? `${relPrefix}/${e.name}` : e.name;
      if (e.isDirectory) {
        if (depth === 0) {
          const low = e.name.toLowerCase();
          if (TEXTURE_SUBDIRS.has(low) || low === mainStem || low === `${mainStem}_textures`) {
            await scanDir(fullPath, relPath, 1);
          }
        }
        continue;
      }
      if (!e.isFile) continue;
      const key = fullPath.toLowerCase();
      if (alreadyLoaded.has(key)) continue;
      const ext = extensionOf(e.name);
      if (!AUX_EXT_SET.has(ext) && ext !== 'usd' && ext !== 'usda' && ext !== 'usdc') continue;
      try {
        const bytes = await readFile(fullPath);
        if (bytes.byteLength > MAX_SINGLE_SIBLING_BYTES) continue;
        if (totalBytes + bytes.byteLength > MAX_SIBLING_TOTAL_BYTES) continue;
        totalBytes += bytes.byteLength;
        alreadyLoaded.add(key);
        const f = new File([bytes], e.name) as RelativeFile;
        f.slRelativePath = relPath;
        out.push(f);
      } catch {
        /* 单个附属文件不可读时跳过 */
      }
    }
  };

  await scanDir(parent.dir, '', 0);
  return out;
}

export function createTauriPlatform(): Platform {
  /** 从磁盘读进来的文件记住路径，「最近打开」只存路径不存内容 */
  const paths = new WeakMap<File, string>();

  const readPaths = async (list: string[]) => {
    const primary = await Promise.all(
      list.map(async (p) => {
        const file = new File([await readFile(p)], baseName(p));
        paths.set(file, p);
        return file;
      }),
    );
    // 桌面端双击或单选打开 OBJ / glTF / FBX / DAE 等多文件格式时，自动附带同目录下的 MTL / bin / 贴图
    const loadedKeys = new Set(list.map((p) => p.toLowerCase()));
    const hasAuxAlready = list.some((p) => AUX_EXT_SET.has(extensionOf(p)));
    if (!hasAuxAlready) {
      const multiPath = list.find((p) => MULTI_FILE_EXTS.has(extensionOf(p)));
      if (multiPath) {
        const siblings = await collectSiblingAuxFiles(multiPath, loadedKeys);
        if (siblings.length) return [...primary, ...siblings];
      }
    }
    return primary;
  };

  let pending: Update | null = null;
  let downloaded = false;
  const progress = (onProgress?: (ratio: number | null) => void) => {
    let total = 0;
    let received = 0;
    return (ev: Parameters<NonNullable<Parameters<Update['download']>[0]>>[0]) => {
      if (ev.event === 'Started') total = ev.data.contentLength ?? 0;
      else if (ev.event === 'Progress') {
        received += ev.data.chunkLength;
        onProgress?.(total ? received / total : null);
      }
    };
  };

  return {
    kind: 'desktop',
    share: tauriShare,

    async pickFiles(options = {}) {
      const extensions = (options.accept ?? []).map((e) => e.replace(/^\./, ''));
      const selected = await open({
        multiple: options.multiple ?? true,
        directory: false,
        filters: extensions.length ? [{ name: 'ShibaLens', extensions }] : undefined,
      });
      if (!selected) return [];
      return readPaths(Array.isArray(selected) ? selected : [selected]);
    },

    async saveFile(fileName, data) {
      const ext = fileName.split('.').pop();
      const path = await save({ defaultPath: fileName, filters: ext ? [{ name: ext.toUpperCase(), extensions: [ext] }] : undefined });
      if (!path) return;
      await writeFile(path, new Uint8Array(await data.arrayBuffer()));
    },

    storage: safeLocalStorage,
    recent: createRecentStore({ pathOf: (f) => paths.get(f), readPaths }),
    libraries: createLibraryStore({
      async pickFolder() {
        const dir = await open({ directory: true, multiple: false });
        return typeof dir === 'string' ? dir : null;
      },
      walk: walkFolder,
      readFile: (p) => readFile(p),
      detect: detectMaterialFolders,
    }),

    updater: {
      async check() {
        pending = await check();
        downloaded = false;
        return pending ? { version: pending.version, notes: pending.body, date: pending.date } : null;
      },
      async download(onProgress) {
        const update = pending ?? (pending = await check());
        if (!update || downloaded) return;
        await update.download(progress(onProgress));
        downloaded = true;
      },
      async install(onProgress) {
        const update = pending ?? (pending = await check());
        if (!update) return;
        if (downloaded) await update.install();
        else await update.downloadAndInstall(progress(onProgress));
        await relaunch();
      },
    },

    onOpenFiles(handler) {
      let disposed = false;
      let unlisten: (() => void) | null = null;
      const take = async () => {
        const list = await invoke<string[]>('take_pending_files');
        if (list.length && !disposed) handler(await readPaths(list));
      };
      void take();
      void listen<string[]>('open-files', () => void take()).then((u) => {
        if (disposed) u();
        else unlisten = u;
      });
      return () => {
        disposed = true;
        unlisten?.();
      };
    },

    inspectThumbnails() {
      return invoke<ThumbnailInspection>('inspect_thumbnails');
    },

    revealInFolder(path) {
      return invoke<void>('reveal_in_folder', { path });
    },

    openExternalUrl(url) {
      return invoke<void>('open_external_url', { url });
    },

    writeLogs(lines) {
      return invoke<void>('log_write', { lines });
    },

    logDir() {
      return invoke<string>('log_dir').catch(() => null);
    },

    windowControls: (() => {
      const win = getCurrentWindow();
      return {
        startDragging: () => win.startDragging(),
        minimize: () => win.minimize(),
        toggleMaximize: () => win.toggleMaximize(),
        close: () => win.close(),
        isMaximized: () => win.isMaximized(),
        onMaximizedChange(cb) {
          let disposed = false;
          let last: boolean | null = null;
          const sync = () => {
            void win.isMaximized().then((m) => {
              if (!disposed && m !== last) {
                last = m;
                cb(m);
              }
            });
          };
          sync();
          const unlistenPromise = win.onResized(sync);
          return () => {
            disposed = true;
            void unlistenPromise.then((u) => u());
          };
        },
      };
    })(),
  };
}
