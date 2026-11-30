/**
 * 在线访客：自己的身份（随机 id + 名字，存在本地），以及向共享服务报告名字和正在看的模型。
 * 连接本身在 sync.ts（在线列表和画面同步共用一条连接）。
 */
import { getPlatform, type SharePresence } from '@shibalens/platform';
import { getShare } from './share';

export type PresenceClient = SharePresence;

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
  void getShare().updatePresence(self.id, { name: self.name });
}

export function reportModel(name: string | null): void {
  void getShare().updatePresence(getSelf().id, { model: name });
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
