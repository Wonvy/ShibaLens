/**
 * 共享插件（开发服务器和预览服务器都会加载）：
 *
 * - GET  /__shibalens/share           局域网地址、隧道状态、当前请求是不是来自主机本人
 * - POST /__shibalens/share/tunnel    {"on": true|false} 开关 cloudflared 临时隧道（trycloudflare.com，免注册）
 * - POST /__shibalens/share/model     上传当前模型（主机本人才能上传），返回可以直接打开它的路径
 * - GET  /__shibalens/shared/<id>/<文件名>   取回上传的模型文件
 * - GET  /__shibalens/presence?id=&name=  在线列表（SSE 长连接）：谁连着、从哪里连的
 * - POST /__shibalens/presence/update     {"id","name","model"} 更新自己的名字 / 正在看的模型
 *
 * 在线列表里的 IP、设备、正在看的模型只发给主机本人；访客之间只能看到名字和头像。
 * 只有从本机直接访问（不经过隧道）的请求才能开关隧道、上传模型。
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { networkInterfaces } from 'node:os';
import type { Plugin, PreviewServer, ViteDevServer } from 'vite';

type TunnelState = 'off' | 'starting' | 'on' | 'error' | 'missing';

interface Tunnel {
  state: TunnelState;
  url?: string;
  error?: string;
  process?: ChildProcess;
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
}

const MAX_SHARED_BYTES = 500 * 1024 * 1024;
const MAX_SHARED_MODELS = 4;

function lanAddresses(): string[] {
  const out: string[] = [];
  for (const list of Object.values(networkInterfaces())) {
    for (const ni of list ?? []) {
      if (ni.family === 'IPv4' && !ni.internal) out.push(ni.address);
    }
  }
  return out;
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
  const tunnel: Tunnel = { state: 'off' };
  const shared = new Map<string, SharedModel>();
  const connections = new Set<PresenceConnection>();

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
    tunnel.process?.kill();
    tunnel.process = undefined;
    tunnel.state = 'off';
    tunnel.url = undefined;
    tunnel.error = undefined;
  };

  const startTunnel = (port: number) => {
    if (tunnel.process) return;
    tunnel.state = 'starting';
    tunnel.url = undefined;
    tunnel.error = undefined;
    const bin = process.platform === 'win32' ? 'cloudflared.exe' : 'cloudflared';
    const child = spawn(bin, ['tunnel', '--no-autoupdate', '--url', `http://127.0.0.1:${port}`], {
      stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, PATH: `${process.env.PATH ?? ''}:/usr/local/bin:/opt/homebrew/bin` },
    });
    tunnel.process = child;
    const onOutput = (chunk: Buffer) => {
      const text = chunk.toString();
      const url = /https:\/\/[a-z0-9-]+\.trycloudflare\.com/.exec(text)?.[0];
      if (url && !tunnel.url) tunnel.url = url;
      // 地址出现后，还要等连接注册到 Cloudflare 边缘节点才真正能访问
      if (tunnel.url && /Registered tunnel connection|Connection [a-z0-9-]+ registered/i.test(text)) tunnel.state = 'on';
    };
    child.stdout?.on('data', onOutput);
    child.stderr?.on('data', onOutput);
    child.on('error', (err: NodeJS.ErrnoException) => {
      tunnel.process = undefined;
      tunnel.state = err.code === 'ENOENT' ? 'missing' : 'error';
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
          res,
          client: { id, name, via: viaOf(req), ip: clientIp(req), userAgent: String(req.headers['user-agent'] ?? '').slice(0, 300), connectedAt: Date.now() },
        };
        connections.add(conn);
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

      if (path === '/__shibalens/share' && req.method === 'GET') {
        const port = portOf();
        return json(res, 200, {
          mode,
          port,
          lan: lanAddresses().map((ip) => `http://${ip}:${port}/`),
          isHost: isHost(req),
          tunnel: { state: tunnel.state, url: tunnel.url, error: tunnel.error },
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
