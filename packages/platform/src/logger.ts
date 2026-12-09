/**
 * 轻量结构化日志系统：
 * - 内存环形缓冲（默认保留最近 2000 条），支持 UI 实时订阅查看、过滤、复制、导出
 * - 按模块划分 scope（如 app / loader / dxf / viewer / cad / window）
 * - 自动提取 Error 的 message / stack / cause，安全序列化上下文对象
 * - 支持挂载持久化 sink（桌面端 Tauri 自动落盘到系统日志目录）
 * - 支持捕获全局未处理异常与 Promise 拒绝
 */

export type LogLevel = 'debug' | 'info' | 'warn' | 'error';

export interface LogEntry {
  id: number;
  ts: number;
  level: LogLevel;
  scope: string;
  message: string;
  detail?: string;
  stack?: string;
}

export interface ScopedLogger {
  debug(message: string, data?: unknown): void;
  info(message: string, data?: unknown): void;
  warn(message: string, data?: unknown): void;
  error(message: string, data?: unknown): void;
}

export const LOG_LEVEL_WEIGHT: Record<LogLevel, number> = {
  debug: 10,
  info: 20,
  warn: 30,
  error: 40,
};

const MAX_ENTRIES = 2000;
const MAX_DETAIL_LEN = 4000;

let nextId = 1;
let entries: LogEntry[] = [];
let snapshot: readonly LogEntry[] = entries;
const listeners = new Set<() => void>();

type LogSink = (lines: string[]) => void | Promise<void>;
let sink: LogSink | null = null;
let pendingLines: string[] = [];
let flushTimer: ReturnType<typeof setTimeout> | null = null;

function notify(): void {
  snapshot = entries.slice();
  for (const fn of listeners) {
    try {
      fn();
    } catch {
      /* 忽略订阅者异常，避免递归日志死循环 */
    }
  }
}

function pad2(n: number): string {
  return n < 10 ? `0${n}` : `${n}`;
}

function pad3(n: number): string {
  return n < 10 ? `00${n}` : n < 100 ? `0${n}` : `${n}`;
}

export function formatTimestamp(ts: number): string {
  const d = new Date(ts);
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}.${pad3(d.getMilliseconds())}`;
}

export function formatLogEntry(e: LogEntry): string {
  const head = `[${formatTimestamp(e.ts)}] [${e.level.toUpperCase().padEnd(5)}] [${e.scope}] ${e.message}`;
  const parts = [head];
  if (e.detail) parts.push(`  detail: ${e.detail}`);
  if (e.stack) {
    const indented = e.stack
      .split('\n')
      .map((line) => `  ${line}`)
      .join('\n');
    parts.push(indented);
  }
  return parts.join('\n');
}

function safeStringify(value: unknown): string {
  const seen = new WeakSet<object>();
  try {
    const text = JSON.stringify(value, (_key, val) => {
      if (typeof val === 'bigint') return `${val}n`;
      if (val instanceof Error) {
        return { name: val.name, message: val.message, stack: val.stack };
      }
      if (ArrayBuffer.isView(val)) {
        return `[${val.constructor.name} length=${(val as Uint8Array).byteLength}B]`;
      }
      if (val instanceof ArrayBuffer) {
        return `[ArrayBuffer byteLength=${val.byteLength}B]`;
      }
      if (val && typeof val === 'object') {
        if (seen.has(val)) return '[Circular]';
        seen.add(val);
      }
      return val;
    });
    if (text === undefined) return String(value);
    return text.length > MAX_DETAIL_LEN ? `${text.slice(0, MAX_DETAIL_LEN)}…(truncated)` : text;
  } catch {
    return String(value);
  }
}

function extractDetailAndStack(data: unknown): { detail?: string; stack?: string } {
  if (data === undefined || data === null) return {};
  if (data instanceof Error) {
    const cause = (data as { cause?: unknown }).cause;
    const causeText = cause ? ` | cause: ${cause instanceof Error ? cause.message : safeStringify(cause)}` : '';
    const detail = `${data.name}: ${data.message}${causeText}`;
    const stack = data.stack ? data.stack.trim() : undefined;
    return { detail, stack };
  }
  if (typeof data === 'string') {
    return { detail: data.length > MAX_DETAIL_LEN ? `${data.slice(0, MAX_DETAIL_LEN)}…` : data };
  }
  // 支持 { error, ...rest } 这种结构化上下文，自动把里面的 Error 堆栈提出来
  if (typeof data === 'object') {
    const rec = data as Record<string, unknown>;
    const err = rec.error instanceof Error ? rec.error : rec.err instanceof Error ? rec.err : undefined;
    if (err) {
      const rest: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(rec)) {
        if (v !== err) rest[k] = v;
      }
      const restStr = Object.keys(rest).length ? ` | ${safeStringify(rest)}` : '';
      return {
        detail: `${err.name}: ${err.message}${restStr}`,
        stack: err.stack?.trim(),
      };
    }
  }
  return { detail: safeStringify(data) };
}

function flushSinkNow(): void {
  if (flushTimer !== null) {
    clearTimeout(flushTimer);
    flushTimer = null;
  }
  if (!sink || !pendingLines.length) return;
  const batch = pendingLines;
  pendingLines = [];
  try {
    void sink(batch);
  } catch {
    /* 写盘失败不影响主流程 */
  }
}

function scheduleSinkFlush(immediate: boolean): void {
  if (!sink) return;
  if (immediate) {
    flushSinkNow();
    return;
  }
  if (flushTimer !== null) return;
  flushTimer = setTimeout(flushSinkNow, 500);
}

/** 挂载外部持久化输出（例如 Tauri 后端写日志文件） */
export function setLogSink(nextSink: LogSink | null): void {
  sink = nextSink;
  if (sink && entries.length) {
    // 把挂载前启动阶段已经产生的日志也补写进去
    pendingLines.push(...entries.map(formatLogEntry));
    scheduleSinkFlush(true);
  }
}

export function writeLog(level: LogLevel, scope: string, message: string, data?: unknown): LogEntry {
  const { detail, stack } = extractDetailAndStack(data);
  const entry: LogEntry = {
    id: nextId++,
    ts: Date.now(),
    level,
    scope,
    message,
    detail,
    stack,
  };
  entries.push(entry);
  if (entries.length > MAX_ENTRIES) {
    entries.splice(0, entries.length - MAX_ENTRIES);
  }
  notify();

  // 同步输出到浏览器控制台，方便开发者工具排查
  const prefix = `[ShibaLens:${scope}]`;
  if (typeof console !== 'undefined') {
    const fn = level === 'error' ? console.error : level === 'warn' ? console.warn : level === 'debug' ? console.debug : console.info;
    if (data !== undefined) fn(prefix, message, data);
    else fn(prefix, message);
  }

  if (sink) {
    pendingLines.push(formatLogEntry(entry));
    scheduleSinkFlush(level === 'error' || pendingLines.length >= 20);
  }

  return entry;
}

export function createLogger(scope: string): ScopedLogger {
  return {
    debug: (message, data) => void writeLog('debug', scope, message, data),
    info: (message, data) => void writeLog('info', scope, message, data),
    warn: (message, data) => void writeLog('warn', scope, message, data),
    error: (message, data) => void writeLog('error', scope, message, data),
  };
}

export function getLogs(): readonly LogEntry[] {
  return snapshot;
}

export function clearLogs(): void {
  entries = [];
  notify();
}

export function subscribeLogs(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function formatLogsText(list: readonly LogEntry[] = snapshot, meta?: Record<string, string>): string {
  const headerLines = [
    `ShibaLens Diagnostic Log`,
    `Exported: ${formatTimestamp(Date.now())}`,
    `Entries: ${list.length}`,
  ];
  if (meta) {
    for (const [k, v] of Object.entries(meta)) {
      headerLines.push(`${k}: ${v}`);
    }
  }
  if (typeof navigator !== 'undefined') {
    headerLines.push(`UserAgent: ${navigator.userAgent}`);
  }
  headerLines.push('─'.repeat(60));
  return `${headerLines.join('\n')}\n${list.map(formatLogEntry).join('\n')}\n`;
}

let globalHandlersInstalled = false;

/** 捕获未处理的运行时错误和未处理的 Promise 拒绝 */
export function installGlobalErrorHandlers(): void {
  if (globalHandlersInstalled || typeof window === 'undefined') return;
  globalHandlersInstalled = true;
  const winLog = createLogger('window');

  window.addEventListener('error', (event) => {
    const err = event.error instanceof Error ? event.error : undefined;
    const loc = event.filename ? `${event.filename}:${event.lineno}:${event.colno}` : undefined;
    winLog.error(event.message || 'Uncaught error', err ? { error: err, location: loc } : { location: loc });
  });

  window.addEventListener('unhandledrejection', (event) => {
    const reason = event.reason;
    const msg = reason instanceof Error ? reason.message : typeof reason === 'string' ? reason : 'Unhandled promise rejection';
    winLog.error(`Unhandled rejection: ${msg}`, reason);
  });

  window.addEventListener('beforeunload', () => {
    flushSinkNow();
  });
}
