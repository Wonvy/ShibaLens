/**
 * 平台抽象层。
 *
 * UI 和核心只通过这个接口做文件读写和本地存储，
 * 网页端用浏览器 API 实现；以后的桌面端（Tauri）提供另一份实现即可，上层代码不用改。
 */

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

export interface Platform {
  readonly kind: 'web' | 'desktop';
  pickFiles(options?: PickFilesOptions): Promise<File[]>;
  saveFile(fileName: string, data: Blob): Promise<void>;
  readonly storage: KeyValueStorage;
}

/** 浏览器存储可能被禁用（隐私模式、第三方嵌入等），所有读写都要容错 */
const safeLocalStorage: KeyValueStorage = {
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

export const webPlatform: Platform = {
  kind: 'web',

  pickFiles(options = {}) {
    return new Promise((resolve) => {
      const input = document.createElement('input');
      input.type = 'file';
      input.multiple = options.multiple ?? true;
      if (options.accept?.length) input.accept = options.accept.join(',');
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
};

let current: Platform = webPlatform;

/** 桌面端启动时调用 setPlatform 注入自己的实现 */
export function setPlatform(platform: Platform): void {
  current = platform;
}

export function getPlatform(): Platform {
  return current;
}
