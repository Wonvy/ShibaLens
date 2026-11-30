/**
 * 平台抽象层。
 *
 * UI 和核心只通过这个接口做文件读写、本地存储、最近文件和更新，
 * 网页端用浏览器 API 实现；桌面端（Tauri）在启动时用 setPlatform() 换成自己的实现，上层代码不用改。
 */
import { createLibraryStore, type LibraryStore } from './libraries';
import { createRecentStore, type RecentStore } from './recent';

export { createRecentStore } from './recent';
export type { RecentEntry, RecentStore, RecentStoreOptions } from './recent';
export { createLibraryStore, isLibraryFile, LIBRARY_EXTENSIONS } from './libraries';
export type { DesktopLibraryAccess, DetectedFolder, LibraryFile, LibraryStore, MaterialLibrary } from './libraries';

export interface PickFilesOptions {
  /** 例如 ['.step', '.skp']，为空表示不限 */
  accept?: string[];
  multiple?: boolean;
}

export interface KeyValueStorage {
  get(key: string): string | null;
  set(key: string, value: string): void;
  remove(key: string): void;
}

export interface UpdateInfo {
  version: string;
  notes?: string;
  date?: string;
}

/** 在线更新（只有桌面端有） */
export interface Updater {
  check(): Promise<UpdateInfo | null>;
  /** 在后台下载刚才检查到的更新（不安装） */
  download(onProgress?: (ratio: number | null) => void): Promise<void>;
  /** 安装更新（没下载的话先下载），完成后重启应用 */
  install(onProgress?: (ratio: number | null) => void): Promise<void>;
}

export interface Platform {
  readonly kind: 'web' | 'desktop';
  pickFiles(options?: PickFilesOptions): Promise<File[]>;
  saveFile(fileName: string, data: Blob): Promise<void>;
  readonly storage: KeyValueStorage;
  readonly recent: RecentStore;
  /** 本地材质库（引用文件夹） */
  readonly libraries: LibraryStore;
  readonly updater?: Updater;
  /** 应用外部要求打开的文件（桌面端的文件关联、拖到程序图标上） */
  onOpenFiles?(handler: (files: File[]) => void): () => void;
}

/** 浏览器存储可能被禁用（隐私模式、第三方嵌入等），所有读写都要容错 */
export const safeLocalStorage: KeyValueStorage = {
  get(key) {
    try {
      return window.localStorage.getItem(key);
    } catch {
      return null;
    }
  },
  set(key, value) {
    try {
      window.localStorage.setItem(key, value);
    } catch {
      /* 存不了就算了，不影响使用 */
    }
  },
  remove(key) {
    try {
      window.localStorage.removeItem(key);
    } catch {
      /* ignore */
    }
  },
};

/** iOS / iPadOS 的文件选择框不认识 .step 这类扩展名，会把文件置灰，触屏设备上就不限制类型 */
function acceptFor(accept: string[] | undefined): string {
  if (!accept?.length) return '';
  const touchApple = /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  return touchApple ? '' : accept.join(',');
}

export const webPlatform: Platform = {
  kind: 'web',

  pickFiles(options = {}) {
    return new Promise((resolve) => {
      const input = document.createElement('input');
      input.type = 'file';
      input.multiple = options.multiple ?? true;
      const accept = acceptFor(options.accept);
      if (accept) input.accept = accept;
      input.style.display = 'none';
      let settled = false;
      const finish = (files: File[]) => {
        if (settled) return;
        settled = true;
        input.remove();
        resolve(files);
      };
      input.addEventListener('change', () => finish(Array.from(input.files ?? [])));
      // 用户点了取消：现代浏览器会触发 cancel 事件
      input.addEventListener('cancel', () => finish([]));
      document.body.appendChild(input);
      input.click();
    });
  },

  async saveFile(fileName, data) {
    const url = URL.createObjectURL(data);
    const a = document.createElement('a');
    a.href = url;
    a.download = fileName;
    a.style.display = 'none';
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
  },

  storage: safeLocalStorage,
  recent: createRecentStore(),
  libraries: createLibraryStore(),
};

let current: Platform = webPlatform;

/** 桌面端启动时调用 setPlatform 注入自己的实现 */
export function setPlatform(platform: Platform): void {
  current = platform;
}

export function getPlatform(): Platform {
  return current;
}

export function isTauri(): boolean {
  return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
}
