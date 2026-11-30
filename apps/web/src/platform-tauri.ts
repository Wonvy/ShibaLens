/**
 * 桌面端（Tauri）的平台实现：原生打开/保存对话框、按路径读文件、文件关联、在线更新。
 * 只在 Tauri 里动态加载，网页版不会打包进首屏。
 */
import { createLibraryStore, createRecentStore, isLibraryFile, safeLocalStorage, type LibraryFile, type Platform } from '@shibalens/platform';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { open, save } from '@tauri-apps/plugin-dialog';
import { readDir, readFile, writeFile } from '@tauri-apps/plugin-fs';
import { relaunch } from '@tauri-apps/plugin-process';
import { check, type Update } from '@tauri-apps/plugin-updater';

const baseName = (p: string) => p.split(/[\\/]/).pop() ?? p;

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

export function createTauriPlatform(): Platform {
  /** 从磁盘读进来的文件记住路径，「最近打开」只存路径不存内容 */
  const paths = new WeakMap<File, string>();

  const readPaths = (list: string[]) =>
    Promise.all(
      list.map(async (p) => {
        const file = new File([await readFile(p)], baseName(p));
        paths.set(file, p);
        return file;
      }),
    );

  let pending: Update | null = null;

  return {
    kind: 'desktop',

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
    }),

    updater: {
      async check() {
        pending = await check();
        return pending ? { version: pending.version, notes: pending.body, date: pending.date } : null;
      },
      async install(onProgress) {
        const update = pending ?? (await check());
        if (!update) return;
        let total = 0;
        let received = 0;
        await update.downloadAndInstall((ev) => {
          if (ev.event === 'Started') total = ev.data.contentLength ?? 0;
          else if (ev.event === 'Progress') {
            received += ev.data.chunkLength;
            onProgress?.(total ? received / total : null);
          }
        });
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
  };
}
