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
export {
  clearLogs,
  createLogger,
  formatLogEntry,
  formatLogsText,
  formatTimestamp,
  getLogs,
  installGlobalErrorHandlers,
  LOG_LEVEL_WEIGHT,
  setLogSink,
  subscribeLogs,
  writeLog,
} from './logger';
export type { LogEntry, LogLevel, ScopedLogger } from './logger';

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

export type ThumbnailCategory = 'cad' | '3d';

export type ThumbnailHandlerSource =
  | 'extension'
  | 'userChoice'
  | 'progId'
  | 'systemAssoc'
  | 'openWith'
  | 'wildcard'
  | 'quicklook'
  | 'thumbnailer';

export interface ThumbnailHandlerInfo {
  program: string;
  description?: string;
  company?: string;
  binaryPath?: string;
  fileExists: boolean;
  clsid?: string;
  kind: string;
  source: ThumbnailHandlerSource;
  sourceDetail?: string;
}

export interface FormatThumbnailEntry {
  ext: string;
  label: string;
  category: ThumbnailCategory;
  supportedByApp: boolean;
  progId?: string;
  active: ThumbnailHandlerInfo | null;
  alternates: ThumbnailHandlerInfo[];
}

export interface ThumbnailInspection {
  platform: 'windows' | 'macos' | 'linux' | 'unsupported';
  entries: FormatThumbnailEntry[];
}

/** 在线更新（只有桌面端有） */
export interface Updater {
  check(): Promise<UpdateInfo | null>;
  /** 在后台下载刚才检查到的更新（不安装） */
  download(onProgress?: (ratio: number | null) => void): Promise<void>;
  /** 安装更新（没下载的话先下载），完成后重启应用 */
  install(onProgress?: (ratio: number | null) => void): Promise<void>;
}

// ───────────────────────── 共享（局域网 / 外网 / 画面同步） ─────────────────────────

/** installing：第一次开启外网访问，正在自动下载安装 cloudflared */
export type TunnelState = 'off' | 'installing' | 'starting' | 'on' | 'error' | 'missing';

export interface ShareInfo {
  /** dev / preview：网页版的开发、预览服务器；desktop：桌面版内置的共享服务 */
  mode: 'dev' | 'preview' | 'desktop';
  /** 共享服务是否在运行（网页版一直在运行；桌面版要手动开启） */
  running: boolean;
  port: number;
  /** 局域网地址（http://ip:port/） */
  lan: string[];
  /** 当前页面是不是主机本人（只有主机能开关外网、上传模型、开关画面同步） */
  isHost: boolean;
  /**
   * received / total：自动安装 cloudflared 的下载进度（字节）；
   * detail：cloudflared 最近一条警告 / 错误；error 为 'timeout' 表示一直连不上 Cloudflare
   */
  tunnel: { state: TunnelState; url?: string; error?: string; received?: number; total?: number; detail?: string };
  /** 画面同步是否开启 */
  sync: boolean;
  /**
   * 访问密码（6 位数字，默认需要）：主机拿到 code；访客拿到 ok（自己有没有通过）。
   * 老版本的服务没有这个字段，当作不需要密码。
   */
  access?: { required: boolean; code?: string; ok?: boolean };
}

/** 访客提交访问密码的结果 */
export type ShareAuthResult = { ok: true } | { ok: false; error: 'wrong'; remaining?: number } | { ok: false; error: 'locked'; retryAfter: number };

export interface SharePresence {
  id: string;
  name: string;
  via: 'host' | 'lan' | 'public';
  connectedAt: number;
  /** 以下字段只有主机能收到 */
  ip?: string;
  userAgent?: string;
  model?: string;
}

/** 画面同步的一条消息：from 是发送者的访客 id，patch 是变化的部分（相机、显示模式、模型…） */
export interface ShareSyncMessage {
  from: string;
  patch: Record<string, unknown>;
}

export interface ShareSyncState {
  enabled: boolean;
  /** 合并后的最新画面状态，后加入的人用它对齐 */
  snapshot: Record<string, unknown>;
}

export interface ShareHandlers {
  presence(list: SharePresence[]): void;
  sync(message: ShareSyncMessage): void;
  syncState(state: ShareSyncState): void;
  /** 有人在操作（访客 id），头像亮起来 */
  activity(id: string): void;
  /** 连接被服务端关掉了（例如主机打开了访问密码），需要重新检查状态 */
  closed?(): void;
}

/** 共享服务的通信方式：网页版走同源 HTTP + SSE，桌面版走 Tauri 命令和事件 */
export interface ShareTransport {
  /** 页面不是由 ShibaLens 自己的服务提供时返回 null */
  info(): Promise<ShareInfo | null>;
  /** 桌面版：开启 / 关闭共享服务 */
  setRunning?(on: boolean): Promise<void>;
  setTunnel(on: boolean): Promise<void>;
  /** 把当前模型交给共享服务，返回可以拼到 ?model= 后面的路径 */
  uploadModel(body: Blob): Promise<string | null>;
  /** 连接在线列表和画面同步，返回断开的函数 */
  connect(self: { id: string; name: string }, handlers: ShareHandlers): () => void;
  updatePresence(id: string, patch: { name?: string; model?: string | null }): Promise<void>;
  /** 开关画面同步（只有主机能调用），开启时带上当前的完整画面状态 */
  setSync(on: boolean, snapshot: Record<string, unknown>): Promise<void>;
  sendSync(message: ShareSyncMessage): Promise<void>;
  /** 主机：开关访问密码、换一个密码 */
  setAccess(patch: { required?: boolean; regenerate?: boolean }): Promise<void>;
  /** 访客：提交访问密码 */
  submitCode(code: string): Promise<ShareAuthResult>;
  /** 告诉大家「我在操作」 */
  sendActivity(id: string): Promise<void>;
}

/** 自定义标题栏的窗口控制（仅桌面端可用） */
export interface WindowControls {
  startDragging(): Promise<void>;
  minimize(): Promise<void>;
  toggleMaximize(): Promise<void>;
  close(): Promise<void>;
  isMaximized(): Promise<boolean>;
  onMaximizedChange(cb: (maximized: boolean) => void): () => void;
}

export interface Platform {
  readonly kind: 'web' | 'desktop';
  /** 桌面版内置的共享服务；网页版用开发服务器提供的接口（不在这里） */
  readonly share?: ShareTransport;
  pickFiles(options?: PickFilesOptions): Promise<File[]>;
  saveFile(fileName: string, data: Blob): Promise<void>;
  readonly storage: KeyValueStorage;
  readonly recent: RecentStore;
  /** 本地材质库（引用文件夹） */
  readonly libraries: LibraryStore;
  readonly updater?: Updater;
  /** 自定义标题栏的窗口控制（仅桌面端可用） */
  readonly windowControls?: WindowControls;
  /** 应用外部要求打开的文件（桌面端的文件关联、拖到程序图标上） */
  onOpenFiles?(handler: (files: File[]) => void): () => void;
  /** 查看本机 3D / CAD 格式引用的系统缩略图处理程序（仅桌面端可用） */
  inspectThumbnails?(): Promise<ThumbnailInspection>;
  /** 在系统文件管理器中定位文件（仅桌面端可用） */
  revealInFolder?(path: string): Promise<void>;
  /** 在系统默认浏览器中打开 http(s) 链接（桌面端走原生打开，网页端回退 window.open） */
  openExternalUrl?(url: string): Promise<void>;
  /** 将日志行追加写入本地日志文件（仅桌面端可用） */
  writeLogs?(lines: string[]): Promise<void>;
  /** 获取本地日志文件目录路径（仅桌面端可用） */
  logDir?(): Promise<string | null>;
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
