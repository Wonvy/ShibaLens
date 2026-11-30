/**
 * 共享服务的通信：网页版走开发 / 预览服务器提供的同源接口（share-plugin.ts），
 * 桌面版走平台层的 Tauri 命令（platform-tauri.ts，内置服务在 src-tauri/src/share.rs）。
 */
import { getPlatform, type ShareAuthResult, type ShareInfo, type SharePresence, type ShareSyncMessage, type ShareSyncState, type ShareTransport } from '@shibalens/platform';

const API = '/__shibalens';

async function postJson(path: string, body: unknown): Promise<Response> {
  return fetch(`${API}${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
}

const webShare: ShareTransport = {
  async info() {
    try {
      const res = await fetch(`${API}/share`, { cache: 'no-store' });
      if (!res.ok || !res.headers.get('content-type')?.includes('json')) return null;
      const info = (await res.json()) as Partial<ShareInfo>;
      return { running: true, sync: false, ...info } as ShareInfo;
    } catch {
      return null;
    }
  },

  async setTunnel(on) {
    await postJson('/share/tunnel', { on });
  },

  async uploadModel(body) {
    const res = await fetch(`${API}/share/model`, { method: 'POST', body });
    if (!res.ok) return null;
    return ((await res.json()) as { path: string }).path;
  },

  connect(self, handlers) {
    const es = new EventSource(`${API}/presence?id=${encodeURIComponent(self.id)}&name=${encodeURIComponent(self.name)}`);
    const parse = <T>(e: Event, fn: (v: T) => void) => {
      try {
        fn(JSON.parse((e as MessageEvent<string>).data) as T);
      } catch {
        /* 坏数据忽略 */
      }
    };
    es.addEventListener('presence', (e) => parse<SharePresence[]>(e, handlers.presence));
    es.addEventListener('sync', (e) => parse<ShareSyncMessage>(e, handlers.sync));
    es.addEventListener('syncState', (e) => parse<ShareSyncState>(e, handlers.syncState));
    es.addEventListener('activity', (e) => parse<{ id: string }>(e, (v) => handlers.activity(v.id)));
    // 服务端拒绝（没通过访问密码）时 EventSource 不会再重连
    es.onerror = () => {
      if (es.readyState === EventSource.CLOSED) handlers.closed?.();
      // 断线重连中（例如主机停止了共享）：先清空在线列表和同步状态，连上后服务会重新发
      else {
        handlers.presence([]);
        handlers.syncState({ enabled: false, snapshot: {} });
      }
    };
    return () => es.close();
  },

  async updatePresence(id, patch) {
    try {
      await postJson('/presence/update', { id, ...patch });
    } catch {
      /* 离线时忽略 */
    }
  },

  async setSync(on, snapshot) {
    await postJson('/sync/state', { enabled: on, snapshot });
  },

  async sendSync(message) {
    try {
      await postJson('/sync', message);
    } catch {
      /* 断线时丢掉这一帧，下一次变化会再发 */
    }
  },

  async setAccess(patch) {
    await postJson('/share/access', patch);
  },

  async submitCode(code) {
    const res = await postJson('/auth', { code });
    const body = (await res.json().catch(() => ({}))) as { error?: string; remaining?: number; retryAfter?: number };
    if (res.ok) return { ok: true };
    if (res.status === 429) return { ok: false, error: 'locked', retryAfter: body.retryAfter ?? 60 };
    return { ok: false, error: 'wrong', remaining: body.remaining } as ShareAuthResult;
  },

  async sendActivity(id) {
    try {
      await postJson('/presence/activity', { id });
    } catch {
      /* ignore */
    }
  },
};

/** 当前环境用的共享通信方式 */
export function getShare(): ShareTransport {
  return getPlatform().share ?? webShare;
}
