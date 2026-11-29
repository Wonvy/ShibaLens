import zhCN from './locales/zh-CN.json';
import enUS from './locales/en-US.json';

/**
 * 语言包 = 一个 JSON 文件：
 * {
 *   "format": "shibalens-language-pack", "formatVersion": 1,
 *   "code": "ja-JP", "name": "日本語", "author": "...",
 *   "messages": { "toolbar.open": "開く", ... }
 * }
 * 内置语言包和用户导入/导出的是同一种格式。缺少的条目回退到英文。
 */

export const PACK_FORMAT = 'shibalens-language-pack';

export type MessageKey = keyof typeof zhCN.messages;
export type MessageParams = Record<string, string | number>;
export type TFunction = (key: MessageKey, params?: MessageParams) => string;

export interface LanguagePack {
  format: typeof PACK_FORMAT;
  formatVersion: number;
  code: string;
  name: string;
  author?: string;
  messages: Partial<Record<MessageKey, string>>;
}

export const BUILTIN_PACKS: LanguagePack[] = [zhCN as LanguagePack, enUS as LanguagePack];

/** 以中文包的键为准，作为完整的键列表 */
export const ALL_KEYS = Object.keys(zhCN.messages) as MessageKey[];
const KNOWN_KEYS = new Set<string>(ALL_KEYS);
const FALLBACK = enUS.messages as Record<MessageKey, string>;

export function resolveMessages(code: string, custom: Record<string, LanguagePack>): Record<MessageKey, string> {
  const builtin = BUILTIN_PACKS.find((p) => p.code === code);
  return { ...FALLBACK, ...builtin?.messages, ...custom[code]?.messages } as Record<MessageKey, string>;
}

export function createT(messages: Record<MessageKey, string>): TFunction {
  return (key, params) => {
    let s = messages[key] ?? key;
    if (params) s = s.replace(/\{(\w+)\}/g, (m, k: string) => (k in params ? String(params[k]) : m));
    return s;
  };
}

export interface LanguageEntry {
  code: string;
  name: string;
  builtin: boolean;
  imported: boolean;
}

export function listLanguages(custom: Record<string, LanguagePack>): LanguageEntry[] {
  const entries: LanguageEntry[] = BUILTIN_PACKS.map((p) => ({
    code: p.code,
    name: custom[p.code]?.name ?? p.name,
    builtin: true,
    imported: !!custom[p.code],
  }));
  for (const p of Object.values(custom)) {
    if (!entries.some((e) => e.code === p.code)) entries.push({ code: p.code, name: p.name, builtin: false, imported: true });
  }
  return entries;
}

export class PackError extends Error {
  constructor(readonly reason: MessageKey) {
    super(reason);
  }
}

export interface PackStats {
  total: number;
  translated: number;
  missing: number;
  unknown: number;
}

/** 解析并校验用户导入的语言包。不认识的键忽略，非字符串值视为无效。 */
export function parsePack(text: string): { pack: LanguagePack; stats: PackStats } {
  if (text.length > 1_000_000) throw new PackError('lang.reasonTooLarge');
  let data: unknown;
  try {
    data = JSON.parse(text.replace(/^﻿/, ''));
  } catch {
    throw new PackError('lang.reasonJson');
  }
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw new PackError('lang.reasonJson');
  const d = data as Record<string, unknown>;
  if (d.format !== PACK_FORMAT) throw new PackError('lang.reasonFormat');
  if (typeof d.code !== 'string' || !/^[A-Za-z]{2,3}(-[A-Za-z0-9]{2,8})*$/.test(d.code)) throw new PackError('lang.reasonCode');
  if (typeof d.name !== 'string' || !d.name.trim()) throw new PackError('lang.reasonName');
  const raw = d.messages;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new PackError('lang.reasonMessages');

  const messages: Partial<Record<MessageKey, string>> = {};
  let unknown = 0;
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (typeof v !== 'string') throw new PackError('lang.reasonMessages');
    if (!KNOWN_KEYS.has(k)) {
      unknown++;
      continue;
    }
    if (v.trim()) messages[k as MessageKey] = v.slice(0, 2000);
  }
  const translated = Object.keys(messages).length;
  return {
    pack: {
      format: PACK_FORMAT,
      formatVersion: 1,
      code: d.code,
      name: d.name.trim().slice(0, 60),
      author: typeof d.author === 'string' ? d.author.slice(0, 100) : undefined,
      messages,
    },
    stats: { total: ALL_KEYS.length, translated, missing: ALL_KEYS.length - translated, unknown },
  };
}

/** 导出当前语言：包含全部键（缺的用回退文字补齐），拿去改就能直接再导入 */
export function exportPack(code: string, custom: Record<string, LanguagePack>): LanguagePack {
  const resolved = resolveMessages(code, custom);
  const entry = listLanguages(custom).find((l) => l.code === code);
  const messages: Partial<Record<MessageKey, string>> = {};
  for (const k of ALL_KEYS) messages[k] = resolved[k];
  return { format: PACK_FORMAT, formatVersion: 1, code, name: entry?.name ?? code, author: custom[code]?.author ?? 'ShibaLens', messages };
}

/** 翻译模板：英文原文 + 说明，翻译者只需要改 code、name 和 messages 的值 */
export function exportTemplate(): LanguagePack & { notes: string } {
  return {
    format: PACK_FORMAT,
    formatVersion: 1,
    code: 'xx-XX',
    name: 'New language',
    author: '',
    notes:
      'Change "code" (e.g. ja-JP) and "name", then translate every value in "messages". Keep the keys and {placeholders} unchanged. Missing entries fall back to English.',
    messages: { ...FALLBACK },
  };
}

export function detectLanguage(): string {
  const langs = typeof navigator !== 'undefined' ? navigator.languages ?? [navigator.language] : [];
  return langs.some((l) => l?.toLowerCase().startsWith('zh')) ? 'zh-CN' : 'en-US';
}
