/**
 * 在线访客：连接共享插件的 /__shibalens/presence（SSE），实时拿到谁在看。
 * 只有页面由 ShibaLens 自己的服务提供时才有（桌面版、静态网站没有）。
 */
import { getPlatform } from '@shibalens/platform';

export interface PresenceClient {
  id: string;
  name: string;
  via: 'host' | 'lan' | 'public';
  connectedAt: number;
  /** 以下字段只有主机能收到 */
  ip?: string;
  userAgent?: string;
  model?: string;
}

const KEY = 'shibalens.client';
const NAMES = ['Mochi', 'Kiwi', 'Tofu', 'Nori', 'Coco', 'Luna', 'Biscuit', 'Pudding', 'Maple', 'Pepper', 'Hazel', 'Yuzu', 'Olive', 'Sesame', 'Bubbles', 'Ginger', 'Dumpling', 'Waffle', 'Peanut', 'Zest'];

export function getSelf(): { id: string; name: string } {
  const storage = getPlatform().storage;
  try {
    const saved = JSON.parse(storage.get(KEY) ?? 'null') as { id: string; name: string } | null;
    if (saved?.id && saved.name) return saved;
  } catch {
    /* 重新生成 */
  }
  const id = Array.from(crypto.getRandomValues(new Uint8Array(8)), (b) => b.toString(16).padStart(2, '0')).join('');
  const self = { id, name: NAMES[parseInt(id.slice(0, 6), 16) % NAMES.length] };
  storage.set(KEY, JSON.stringify(self));
  return self;
}

export function setSelfName(name: string): void {
  const self = { ...getSelf(), name: name.trim().slice(0, 40) || getSelf().name };
  getPlatform().storage.set(KEY, JSON.stringify(self));
  void postUpdate({ name: self.name });
}

async function postUpdate(patch: { name?: string; model?: string | null }): Promise<void> {
  try {
    await fetch('/__shibalens/presence/update', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: getSelf().id, ...patch }),
    });
  } catch {
    /* 离线时忽略 */
  }
}

export function reportModel(name: string | null): void {
  void postUpdate({ model: name });
}

export function startPresence(onUpdate: (list: PresenceClient[]) => void): () => void {
  const self = getSelf();
  const es = new EventSource(`/__shibalens/presence?id=${encodeURIComponent(self.id)}&name=${encodeURIComponent(self.name)}`);
  es.addEventListener('presence', (e) => {
    try {
      onUpdate(JSON.parse((e as MessageEvent<string>).data) as PresenceClient[]);
    } catch {
      /* ignore */
    }
  });
  return () => es.close();
}

/** 粗略识别设备和浏览器，用来在悬停卡片上显示（androidPhone / wechat 这类值由界面翻译） */
export function describeAgent(ua = ''): { device: string; browser: string } {
  const device = /iPhone/.test(ua)
    ? 'iPhone'
    : /iPad/.test(ua) || (/Macintosh/.test(ua) && /Mobile/.test(ua))
      ? 'iPad'
      : /Android/.test(ua)
        ? /Mobile/.test(ua) ? 'androidPhone' : 'androidTablet'
        : /HarmonyOS/.test(ua)
          ? 'HarmonyOS'
          : /Macintosh|Mac OS X/.test(ua)
            ? 'Mac'
            : /Windows/.test(ua)
              ? 'Windows'
              : /Linux/.test(ua)
                ? 'Linux'
                : '—';
  const browser = /MicroMessenger/.test(ua)
    ? 'wechat'
    : /QQBrowser|MQQBrowser/.test(ua)
      ? 'qq'
      : /EdgA?\//.test(ua)
        ? 'Edge'
        : /Firefox\//.test(ua)
          ? 'Firefox'
          : /Chrome\//.test(ua) || /CriOS/.test(ua)
            ? 'Chrome'
            : /Safari\//.test(ua)
              ? 'Safari'
              : '—';
  return { device, browser };
}
