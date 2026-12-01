/**
 * 共享插件（开发服务器和预览服务器都会加载）：
 *
 * - GET  /__shibalens/share           局域网地址、隧道状态、当前请求是不是来自主机本人
 * - POST /__shibalens/share/tunnel    {"on": true|false} 开关 cloudflared 临时隧道（trycloudflare.com，免注册）
 * - POST /__shibalens/share/model     上传当前模型（主机本人才能上传），返回可以直接打开它的路径
 * - GET  /__shibalens/shared/<id>/<文件名>   取回上传的模型文件
 * - GET  /__shibalens/presence?id=&name=  在线列表（SSE 长连接）：谁连着、从哪里连的
 * - POST /__shibalens/presence/update     {"id","name","model"} 更新自己的名字 / 正在看的模型
 * - POST /__shibalens/sync/state          {"enabled","snapshot"} 主机开关画面同步（只有主机能调用）
 * - POST /__shibalens/sync                {"from","patch"} 画面变化，转发给所有人（presence 连接上的 sync 事件）
 * - POST /__shibalens/presence/activity   {"id"} 有人在操作（头像亮起来）
 * - POST /__shibalens/auth                {"code"} 访客输入 6 位访问密码，通过后发一个 Cookie
 * - POST /__shibalens/share/access        {"required","regenerate"} 主机开关访问密码、换一个密码
 *
 * 外网访问用 cloudflared：电脑上没装时，第一次开启自动从 GitHub 官方发布页下载固定版本（校验 SHA256），
 * 放在 ~/.shibalens/bin（桌面版的内置服务也是同样的做法，见 src-tauri/src/share.rs）。
 *
 * 访问密码默认开启：每次服务启动随机生成 6 位数字。没通过的访客拿不到在线列表、画面同步和共享的模型；
 * 连续输错 5 次锁定 1 分钟。主机本人不需要密码。
 *
 * 在线列表里的 IP、设备、正在看的模型只发给主机本人；访客之间只能看到名字和头像。
 * 只有从本机直接访问（不经过隧道）的请求才能开关隧道、上传模型。
 */
import { execFile, spawn, type ChildProcess } from 'node:child_process';
import { createHash, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';
import { accessSync, constants as fsConstants, existsSync } from 'node:fs';
import { chmod, mkdir, rename, rm, writeFile } from 'node:fs/promises';
import { delimiter, join } from 'node:path';
import { homedir, tmpdir } from 'node:os';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { networkInterfaces } from 'node:os';
import { promisify } from 'node:util';
import type { Plugin, PreviewServer, ViteDevServer } from 'vite';

type TunnelState = 'off' | 'installing' | 'starting' | 'on' | 'error' | 'missing';

interface Tunnel {
  state: TunnelState;
  url?: string;
  error?: string;
  process?: ChildProcess;
  /** 自动安装 cloudflared 时的下载进度（字节） */
  received?: number;
  total?: number;
  /** cloudflared 最近一条警告 / 错误（启动时显示在面板上，失败时帮助判断原因） */
  detail?: string;
  /** 每次开启 / 关闭加一，旧的安装、旧进程的输出不再影响状态 */
  generation: number;
}

/** 固定版本的 cloudflared（和 src-tauri/src/share.rs 里的表一致；升级时两边一起改） */
const CLOUDFLARED_VERSION = '2026.11.2';
const CLOUDFLARED_DOWNLOADS: Record<string, { asset: string; sha256: string; size: number }> = {
  'darwin-arm64': { asset: 'cloudflared-darwin-arm64.tgz', sha256: 'f6d58eeec91ad1ec5fd1f7e4a587303772929b2625be5d24068033851c36ff55', size: 19_889_939 },
  'darwin-x64': { asset: 'cloudflared-darwin-amd64.tgz', sha256: '6153d9ec629174882a3adbff2f7dc5a24b4f3bdd7ccc38eaa84fba26eb890311', size: 21_885_875 },
  'win32-x64': { asset: 'cloudflared-windows-amd64.exe', sha256: '555b46c85582461d189cac30d14ad05480d612613801be9f110b8ce08c5b2113', size: 55_470_800 },
  'linux-x64': { asset: 'cloudflared-linux-amd64', sha256: '56f13335143ec0e22772963290683a84a04114a35ec64cbc794a4d39ff9bb8cf', size: 40_334_417 },
};
const BIN_DIR = join(homedir(), '.shibalens', 'bin');
const INSTALLED = join(BIN_DIR, `cloudflared-${CLOUDFLARED_VERSION}${process.platform === 'win32' ? '.exe' : ''}`);
const EXTRA_PATH = ['/usr/local/bin', '/opt/homebrew/bin'];
/** 这么久还没连上 Cloudflare 就算失败（网络拦截时 cloudflared 会一直重试，不会自己退出） */
const TUNNEL_TIMEOUT_MS = 90_000;

/** cloudflared 日志里的警告 / 错误（去掉时间和级别），其他行返回 null */
function logProblem(line: string): string | null {
  const m = /^\S+\s+(ERR|WRN)\s+(.+)$/.exec(line.trim());
  return m ? m[2].slice(0, 240) : null;
}

/** 在 PATH（加上 Homebrew 的位置）里找可执行文件 */
function findOnPath(name: string): string | null {
  const dirs = [...(process.env.PATH ?? '').split(delimiter), ...(process.platform === 'win32' ? [] : EXTRA_PATH)];
  const names = process.platform === 'win32' ? [`${name}.exe`, name] : [name];
  for (const dir of dirs) {
    for (const n of names) {
      const p = join(dir, n);
      try {
        accessSync(p, fsConstants.X_OK);
        return p;
      } catch {
        /* 下一个 */
      }
    }
  }
  return null;
}

/** 下载、校验、安装 cloudflared；onProgress 返回 false 表示取消 */
async function installCloudflared(onProgress: (received: number, total: number) => boolean): Promise<string> {
  const d = CLOUDFLARED_DOWNLOADS[`${process.platform}-${process.arch}`];
  if (!d) throw new Error('no prebuilt cloudflared for this platform');
  const res = await fetch(`https://github.com/cloudflare/cloudflared/releases/download/${CLOUDFLARED_VERSION}/${d.asset}`);
  if (!res.ok || !res.body) throw new Error(`download failed (${res.status})`);
  const total = Number(res.headers.get('content-length')) || d.size;
  const hash = createHash('sha256');
  const chunks: Uint8Array[] = [];
  let received = 0;
  let last = 0;
  for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
    hash.update(chunk);
    chunks.push(chunk);
    received += chunk.length;
    if (received - last >= 256 * 1024 || received === total) {
      last = received;
      if (!onProgress(received, total)) throw new Error('cancelled');
    }
  }
  const digest = hash.digest('hex');
  if (digest !== d.sha256) throw new Error(`checksum mismatch (${digest})`);
  await mkdir(BIN_DIR, { recursive: true });
  const data = Buffer.concat(chunks);
  const part = `${INSTALLED}.part`;
  if (d.asset.endsWith('.tgz')) {
    // macOS 的发布包是 .tgz，里面只有一个 cloudflared；用系统自带的 tar 解开
    const work = join(tmpdir(), `shibalens-cloudflared-${randomBytes(4).toString('hex')}`);
    await mkdir(work, { recursive: true });
    try {
      await writeFile(join(work, d.asset), data);
      await promisify(execFile)('tar', ['-xzf', join(work, d.asset), '-C', work, 'cloudflared']);
      await rename(join(work, 'cloudflared'), part);
    } finally {
      await rm(work, { recursive: true, force: true });
    }
  } else {
    await writeFile(part, data);
  }
  await chmod(part, 0o755);
  await rename(part, INSTALLED);
  return INSTALLED;
}

interface SharedModel {
  files: Map<string, { data: Buffer; type: string }>;
  main: string;
  createdAt: number;
}

interface PresenceClient {
  id: string;
  name: string;
  via: 'host' | 'lan' | 'public';
  ip: string;
  userAgent: string;
  connectedAt: number;
  model?: string;
}

interface PresenceConnection {
  client: PresenceClient;
  res: ServerResponse;
  isHost: boolean;
  /** 访问密码通过后发的令牌（主机没有） */
  token: string;
}

const COOKIE = 'shibalens_share';
const MAX_FAILURES = 5;
const LOCK_MS = 60_000;

const newCode = () => String(randomInt(0, 1_000_000)).padStart(6, '0');

function cookieToken(req: IncomingMessage): string {
  const header = String(req.headers.cookie ?? '');
  for (const part of header.split(';')) {
    const [k, ...v] = part.trim().split('=');
    if (k === COOKIE) return decodeURIComponent(v.join('='));
  }
  return '';
}

const MAX_SHARED_BYTES = 500 * 1024 * 1024;
const MAX_SHARED_MODELS = 4;

const VIRTUAL_NIC_RE =
  /tun|tap|utun|wg|wireguard|tailscale|zerotier|clash|singbox|mihomo|vethernet|wsl|hyper-v|docker|br-|veth|virbr|vbox|vmware|vmnet|npcap|loopback|hamachi|radmin/i;

function lanScore(name: string, ip: string): number {
  let score = 0;
  if (VIRTUAL_NIC_RE.test(name)) score += 100;
  if (ip.startsWith('192.168.')) score += 0;
  else if (ip.startsWith('10.')) score += 1;
  else if (/^172\.(1[6-9]|2\d|3[01])\./.test(ip)) score += 2;
  else if (/^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(ip)) score += 80;
  else score += 10;
  return score;
}

/** 对局域网 IPv4 地址按可用性排序：真实 Wi-Fi / 以太网优先，代理与虚拟网卡放后面 */
export function sortLanInterfaces(entries: { name: string; address: string }[]): string[] {
  const best = new Map<string, number>();
  for (const { name, address } of entries) {
    if (!address || address.startsWith('127.') || address.startsWith('169.254.')) continue;
    const score = lanScore(name, address);
    const prev = best.get(address);
    if (prev === undefined || score < prev) best.set(address, score);
  }
  return Array.from(best.entries())
    .sort((a, b) => a[1] - b[1])
    .map(([ip]) => ip);
}

function lanAddresses(): string[] {
  const entries: { name: string; address: string }[] = [];
  for (const [name, list] of Object.entries(networkInterfaces())) {
    for (const ni of list ?? []) {
      if (ni.family === 'IPv4' && !ni.internal) entries.push({ name, address: ni.address });
    }
  }
  return sortLanInterfaces(entries);
}

/** 请求是不是来自运行服务的这台电脑本身（经隧道转发进来的不算） */
function isHost(req: IncomingMessage): boolean {
  const forwarded = req.headers['x-forwarded-for'] || req.headers['cf-connecting-ip'] || req.headers['cf-ray'];
  const host = String(req.headers.host ?? '');
  if (forwarded || host.endsWith('.trycloudflare.com')) return false;
  const addr = (req.socket.remoteAddress ?? '').replace(/^::ffff:/, '');
  return addr === '127.0.0.1' || addr === '::1' || lanAddresses().includes(addr);
}

/** 访客的真实 IP：经隧道进来的看 Cloudflare 头，其余看连接地址 */
function clientIp(req: IncomingMessage): string {
  const cf = req.headers['cf-connecting-ip'];
  if (typeof cf === 'string' && cf) return cf;
  const fwd = req.headers['x-forwarded-for'];
  if (typeof fwd === 'string' && fwd) return fwd.split(',')[0].trim();
  return (req.socket.remoteAddress ?? '').replace(/^::ffff:/, '');
}

function viaOf(req: IncomingMessage): PresenceClient['via'] {
  if (isHost(req)) return 'host';
  const tunneled = req.headers['cf-connecting-ip'] || req.headers['cf-ray'] || String(req.headers.host ?? '').endsWith('.trycloudflare.com');
  return tunneled ? 'public' : 'lan';
}

function json(res: ServerResponse, status: number, body: unknown): void {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.end(JSON.stringify(body));
}

function readBody(req: IncomingMessage, limit: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on('data', (c: Buffer) => {
      size += c.length;
      if (size > limit) {
        reject(new Error('too large'));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

export function sharePlugin(): Plugin {
  const tunnel: Tunnel = { state: 'off', generation: 0 };
  const shared = new Map<string, SharedModel>();
  const connections = new Set<PresenceConnection>();
  /** 画面同步：开关和合并后的最新状态（后加入的人用它对齐） */
  const sync: { enabled: boolean; snapshot: Record<string, unknown> } = { enabled: false, snapshot: {} };
  const syncStateMsg = () => `event: syncState\ndata: ${JSON.stringify(sync)}\n\n`;
  /** 访问密码：默认需要；令牌在服务重启后作废 */
  const access = { required: true, code: newCode(), tokens: new Set<string>() };
  const failures = new Map<string, { count: number; until: number }>();
  const authorized = (req: IncomingMessage) => isHost(req) || !access.required || access.tokens.has(cookieToken(req));
  /** 密码要求变了：断开没有通过的访客（他们重连时会看到输入密码的界面） */
  const enforceAccess = () => {
    for (const c of connections) if (!c.isHost && access.required && !access.tokens.has(c.token)) c.res.end();
  };
  const broadcast = (msg: string) => {
    for (const c of connections) c.res.write(msg);
  };

  /** 同一个访客开多个标签页只算一个 */
  const presenceList = (): PresenceClient[] => {
    const byId = new Map<string, PresenceClient>();
    for (const c of connections) {
      const prev = byId.get(c.client.id);
      if (!prev || c.client.connectedAt < prev.connectedAt) byId.set(c.client.id, c.client);
    }
    return [...byId.values()].sort((a, b) => (a.via === 'host' ? -1 : b.via === 'host' ? 1 : a.connectedAt - b.connectedAt));
  };

  const broadcastPresence = () => {
    const full = presenceList();
    // 主机看到全部细节；访客只看到名字、头像和接入方式
    const limited = full.map(({ id, name, via, connectedAt }) => ({ id, name, via, connectedAt }));
    const fullMsg = `event: presence\ndata: ${JSON.stringify(full)}\n\n`;
    const limitedMsg = `event: presence\ndata: ${JSON.stringify(limited)}\n\n`;
    for (const c of connections) c.res.write(c.isHost ? fullMsg : limitedMsg);
  };

  const heartbeat = setInterval(() => {
    for (const c of connections) c.res.write(': ping\n\n');
  }, 20_000);
  heartbeat.unref?.();

  const stopTunnel = () => {
    tunnel.generation++;
    tunnel.process?.kill();
    tunnel.process = undefined;
    tunnel.state = 'off';
    tunnel.url = undefined;
    tunnel.error = undefined;
    tunnel.received = tunnel.total = undefined;
    tunnel.detail = undefined;
  };

  /** 用指定的 cloudflared 开一条临时隧道 */
  const spawnTunnel = (bin: string, port: number) => {
    const generation = ++tunnel.generation;
    tunnel.state = 'starting';
    tunnel.url = undefined;
    tunnel.error = undefined;
    tunnel.received = tunnel.total = undefined;
    tunnel.detail = undefined;
    // 用 http2（TCP）连 Cloudflare：默认的 QUIC 走 UDP，在国内和很多公司网络里会被拦截或限速
    const child = spawn(bin, ['tunnel', '--no-autoupdate', '--protocol', 'http2', '--url', `http://127.0.0.1:${port}`], {
      stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, PATH: `${process.env.PATH ?? ''}${delimiter}${EXTRA_PATH.join(delimiter)}` },
    });
    tunnel.process = child;
    const onOutput = (chunk: Buffer) => {
      if (tunnel.generation !== generation) return;
      const text = chunk.toString();
      const url = /https:\/\/[a-z0-9-]+\.trycloudflare\.com/.exec(text)?.[0];
      if (url && !tunnel.url && !url.startsWith('https://api.')) tunnel.url = url;
      // 地址出现后，还要等连接注册到 Cloudflare 边缘节点才真正能访问
      if (tunnel.url && /Registered tunnel connection|Connection [a-z0-9-]+ registered/i.test(text)) {
        tunnel.state = 'on';
        tunnel.detail = undefined;
      }
      if (tunnel.state === 'starting') {
        for (const line of text.split(/\r?\n/)) tunnel.detail = logProblem(line) ?? tunnel.detail;
      }
    };
    // 超时还没连上：结束 cloudflared，提示可能是网络问题
    setTimeout(() => {
      if (tunnel.generation !== generation || tunnel.state !== 'starting') return;
      tunnel.generation++;
      child.kill();
      tunnel.process = undefined;
      tunnel.state = 'error';
      tunnel.error = 'timeout';
    }, TUNNEL_TIMEOUT_MS).unref?.();
    child.stdout?.on('data', onOutput);
    child.stderr?.on('data', onOutput);
    child.on('error', (err: NodeJS.ErrnoException) => {
      if (tunnel.process !== child) return;
      tunnel.process = undefined;
      tunnel.state = 'error';
      tunnel.error = err.message;
    });
    child.on('exit', (code) => {
      if (tunnel.process !== child) return;
      tunnel.process = undefined;
      if (tunnel.state !== 'off') {
        tunnel.state = 'error';
        tunnel.error = `cloudflared exited (${code})`;
      }
    });
  };

  /** 先用自动安装过的，其次用电脑上装好的，都没有就自动下载安装 */
  const startTunnel = (port: number) => {
    if (tunnel.process || tunnel.state === 'installing') return;
    const bin = existsSync(INSTALLED) ? INSTALLED : findOnPath('cloudflared');
    if (bin) return spawnTunnel(bin, port);
    const d = CLOUDFLARED_DOWNLOADS[`${process.platform}-${process.arch}`];
    if (!d) {
      tunnel.state = 'missing';
      return;
    }
    const generation = ++tunnel.generation;
    tunnel.state = 'installing';
    tunnel.url = tunnel.error = undefined;
    tunnel.received = 0;
    tunnel.total = d.size;
    installCloudflared((received, total) => {
      if (tunnel.generation !== generation) return false;
      tunnel.received = received;
      tunnel.total = total;
      return true;
    }).then(
      (installed) => {
        if (tunnel.generation === generation) spawnTunnel(installed, port);
      },
      (err: unknown) => {
        if (tunnel.generation !== generation) return;
        tunnel.state = 'error';
        tunnel.error = err instanceof Error ? err.message : String(err);
      },
    );
  };

  const setup = (server: ViteDevServer | PreviewServer, mode: 'dev' | 'preview') => {
    const portOf = () => {
      const addr = server.httpServer?.address();
      return typeof addr === 'object' && addr ? addr.port : 0;
    };

    server.httpServer?.on('close', () => {
      stopTunnel();
      for (const c of connections) c.res.end();
      connections.clear();
    });
    process.once('exit', stopTunnel);

    server.middlewares.use(async (req, res, next) => {
      const url = new URL(req.url ?? '/', 'http://localhost');
      const path = url.pathname;
      if (!path.startsWith('/__shibalens/')) return next();

      if (path === '/__shibalens/auth' && req.method === 'POST') {
        const ip = clientIp(req);
        const now = Date.now();
        const fail = failures.get(ip);
        if (fail && fail.until > now) return json(res, 429, { error: 'locked', retryAfter: Math.ceil((fail.until - now) / 1000) });
        try {
          const body = JSON.parse((await readBody(req, 1024)).toString() || '{}') as { code?: string };
          const code = String(body.code ?? '').replace(/\D/g, '');
          const ok = !access.required || (code.length === 6 && timingSafeEqual(Buffer.from(code), Buffer.from(access.code)));
          if (!ok) {
            const count = (fail && fail.until > 0 && fail.until <= now ? 0 : (fail?.count ?? 0)) + 1;
            failures.set(ip, { count, until: count >= MAX_FAILURES ? now + LOCK_MS : 0 });
            if (count >= MAX_FAILURES) return json(res, 429, { error: 'locked', retryAfter: LOCK_MS / 1000 });
            return json(res, 401, { error: 'wrong', remaining: MAX_FAILURES - count });
          }
          failures.delete(ip);
          const token = randomBytes(18).toString('base64url');
          access.tokens.add(token);
          res.setHeader('Set-Cookie', `${COOKIE}=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=86400`);
          return json(res, 200, { ok: true });
        } catch {
          return json(res, 400, { error: 'bad request' });
        }
      }

      if (path === '/__shibalens/share/access' && req.method === 'POST') {
        if (!isHost(req)) return json(res, 403, { error: 'host only' });
        try {
          const body = JSON.parse((await readBody(req, 1024)).toString() || '{}') as { required?: boolean; regenerate?: boolean };
          if (typeof body.required === 'boolean') access.required = body.required;
          if (body.regenerate) access.code = newCode();
          enforceAccess();
          return json(res, 200, { ok: true });
        } catch {
          return json(res, 400, { error: 'bad request' });
        }
      }

      // 以下接口都要先通过访问密码（主机除外）
      const needsAuth = path === '/__shibalens/presence' || path.startsWith('/__shibalens/presence/') || path === '/__shibalens/sync' || path.startsWith('/__shibalens/shared/');
      if (needsAuth && !authorized(req)) return json(res, 401, { error: 'access code required' });

      if (path === '/__shibalens/presence/activity' && req.method === 'POST') {
        try {
          const body = JSON.parse((await readBody(req, 1024)).toString() || '{}') as { id?: string };
          if (body.id) broadcast(`event: activity\ndata: ${JSON.stringify({ id: String(body.id).slice(0, 64) })}\n\n`);
          return json(res, 200, { ok: true });
        } catch {
          return json(res, 400, { error: 'bad request' });
        }
      }

      if (path === '/__shibalens/presence' && req.method === 'GET') {
        const id = (url.searchParams.get('id') ?? '').slice(0, 64) || randomBytes(6).toString('hex');
        const name = (url.searchParams.get('name') ?? '').slice(0, 40) || '访客';
        res.writeHead(200, {
          'Content-Type': 'text/event-stream; charset=utf-8',
          'Cache-Control': 'no-cache, no-transform',
          Connection: 'keep-alive',
          'X-Accel-Buffering': 'no',
        });
        res.write('retry: 3000\n\n');
        const conn: PresenceConnection = {
          isHost: isHost(req),
          token: cookieToken(req),
          res,
          client: { id, name, via: viaOf(req), ip: clientIp(req), userAgent: String(req.headers['user-agent'] ?? '').slice(0, 300), connectedAt: Date.now() },
        };
        connections.add(conn);
        res.write(syncStateMsg());
        broadcastPresence();
        req.on('close', () => {
          connections.delete(conn);
          broadcastPresence();
        });
        return;
      }

      if (path === '/__shibalens/presence/update' && req.method === 'POST') {
        try {
          const body = JSON.parse((await readBody(req, 4096)).toString() || '{}') as { id?: string; name?: string; model?: string | null };
          for (const c of connections) {
            if (c.client.id !== body.id) continue;
            if (typeof body.name === 'string' && body.name.trim()) c.client.name = body.name.trim().slice(0, 40);
            if (body.model !== undefined) c.client.model = body.model ? String(body.model).slice(0, 120) : undefined;
          }
          broadcastPresence();
          return json(res, 200, { ok: true });
        } catch {
          return json(res, 400, { error: 'bad request' });
        }
      }

      if (path === '/__shibalens/sync/state' && req.method === 'POST') {
        if (!isHost(req)) return json(res, 403, { error: 'host only' });
        try {
          const body = JSON.parse((await readBody(req, 1024 * 1024)).toString() || '{}') as { enabled?: boolean; snapshot?: Record<string, unknown> };
          sync.enabled = !!body.enabled;
          sync.snapshot = sync.enabled && body.snapshot && typeof body.snapshot === 'object' ? body.snapshot : {};
          broadcast(syncStateMsg());
          return json(res, 200, { ok: true });
        } catch {
          return json(res, 400, { error: 'bad request' });
        }
      }

      if (path === '/__shibalens/sync' && req.method === 'POST') {
        try {
          const body = JSON.parse((await readBody(req, 256 * 1024)).toString() || '{}') as { from?: string; patch?: Record<string, unknown> };
          if (!sync.enabled) return json(res, 409, { error: 'sync off' });
          if (!body.patch || typeof body.patch !== 'object') return json(res, 400, { error: 'bad request' });
          // 访客不能换模型，模型只跟主机走
          if (!isHost(req)) delete body.patch.model;
          sync.snapshot = { ...sync.snapshot, ...body.patch };
          broadcast(`event: sync\ndata: ${JSON.stringify({ from: String(body.from ?? ''), patch: body.patch })}\n\n`);
          return json(res, 200, { ok: true });
        } catch {
          return json(res, 400, { error: 'bad request' });
        }
      }

      if (path === '/__shibalens/share' && req.method === 'GET') {
        const port = portOf();
        return json(res, 200, {
          mode,
          running: true,
          sync: sync.enabled,
          // 主机看得到密码；访客只知道要不要密码、自己通过了没有
          access: isHost(req) ? { required: access.required, code: access.code } : { required: access.required, ok: authorized(req) },
          port,
          lan: lanAddresses().map((ip) => `http://${ip}:${port}/`),
          isHost: isHost(req),
          tunnel: { state: tunnel.state, url: tunnel.url, error: tunnel.error, received: tunnel.received, total: tunnel.total, detail: tunnel.detail },
        });
      }

      if (path === '/__shibalens/share/tunnel' && req.method === 'POST') {
        if (!isHost(req)) return json(res, 403, { error: 'host only' });
        try {
          const body = JSON.parse((await readBody(req, 1024)).toString() || '{}') as { on?: boolean };
          if (body.on) startTunnel(portOf());
          else stopTunnel();
          return json(res, 200, { state: tunnel.state, url: tunnel.url });
        } catch {
          return json(res, 400, { error: 'bad request' });
        }
      }

      if (path === '/__shibalens/share/model' && req.method === 'POST') {
        if (!isHost(req)) return json(res, 403, { error: 'host only' });
        try {
          // 请求体：[4 字节 JSON 头长度][JSON 头：文件名、大小、类型][文件内容依次拼接]
          const body = await readBody(req, MAX_SHARED_BYTES);
          const headLen = body.readUInt32LE(0);
          const head = JSON.parse(body.subarray(4, 4 + headLen).toString()) as { main: string; files: { name: string; size: number; type: string }[] };
          const files = new Map<string, { data: Buffer; type: string }>();
          let offset = 4 + headLen;
          for (const f of head.files) {
            files.set(f.name, { data: body.subarray(offset, offset + f.size), type: f.type || 'application/octet-stream' });
            offset += f.size;
          }
          const id = randomBytes(9).toString('base64url');
          shared.set(id, { files, main: head.main, createdAt: Date.now() });
          // 只保留最近几个，避免占用太多内存
          while (shared.size > MAX_SHARED_MODELS) shared.delete(shared.keys().next().value as string);
          return json(res, 200, { path: `/__shibalens/shared/${id}/${encodeURIComponent(head.main)}` });
        } catch {
          return json(res, 400, { error: 'bad upload' });
        }
      }

      const m = /^\/__shibalens\/shared\/([\w-]+)\/(.+)$/.exec(path);
      if (m && req.method === 'GET') {
        const model = shared.get(m[1]);
        const file = model?.files.get(decodeURIComponent(m[2]));
        if (!file) {
          res.statusCode = 404;
          return res.end('not found');
        }
        res.setHeader('Content-Type', file.type);
        res.setHeader('Content-Length', String(file.data.length));
        res.setHeader('Cache-Control', 'no-store');
        return res.end(file.data);
      }

      return next();
    });
  };

  return {
    name: 'shibalens-share',
    configureServer: (server) => setup(server, 'dev'),
    configurePreviewServer: (server) => setup(server, 'preview'),
  };
}
