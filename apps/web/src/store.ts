import { create } from 'zustand';
import { useMemo } from 'react';
import type { DisplayMode, ExplodeMode, ModelInfo, ModelStats, Projection, TreeNode } from '@shibalens/core';
import type { LoadProgress, MeshQuality } from '@shibalens/loaders';
import { getPlatform } from '@shibalens/platform';
import { createT, detectLanguage, resolveMessages, type LanguagePack, type MessageKey, type MessageParams, type TFunction } from './i18n';
import { resolveTheme, type ResolvedTheme, type ThemePref } from './theme';

export interface Toast {
  id: number;
  kind: 'info' | 'success' | 'warn' | 'error';
  key: MessageKey;
  params?: MessageParams;
}

export interface LoadingState {
  fileName: string;
  stage: LoadProgress['stage'];
  ratio?: number;
}

export interface AppState {
  // 偏好（持久化）
  themePref: ThemePref;
  resolvedTheme: ResolvedTheme;
  lang: string;
  customPacks: Record<string, LanguagePack>;
  quality: MeshQuality;
  panels: { tree: boolean; info: boolean; explode: boolean };

  // 视图
  displayMode: DisplayMode;
  projection: Projection;
  explodeMode: ExplodeMode;
  explode: number;

  // 模型
  model: ModelInfo | null;
  stats: ModelStats | null;
  tree: TreeNode | null;
  /** 模型树内容或可见性变化时递增，供派生数据刷新 */
  treeVersion: number;
  selection: number | null;
  loading: LoadingState | null;

  // 其他界面状态
  settingsOpen: boolean;
  toasts: Toast[];
}

const KEYS = {
  theme: 'shibalens.theme',
  lang: 'shibalens.lang',
  packs: 'shibalens.languagePacks',
  quality: 'shibalens.quality',
  panels: 'shibalens.panels',
} as const;

const storage = getPlatform().storage;

function readJson<T>(key: string, fallback: T): T {
  const raw = storage.get(key);
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

const initialThemePref = (storage.get(KEYS.theme) as ThemePref | null) ?? 'system';
const narrow = typeof window !== 'undefined' && window.innerWidth < 760;

export const useStore = create<AppState>()(() => ({
  themePref: initialThemePref,
  resolvedTheme: resolveTheme(initialThemePref),
  lang: storage.get(KEYS.lang) ?? detectLanguage(),
  customPacks: readJson<Record<string, LanguagePack>>(KEYS.packs, {}),
  quality: (storage.get(KEYS.quality) as MeshQuality | null) ?? 'normal',
  panels: readJson(KEYS.panels, { tree: !narrow, info: !narrow, explode: false }),

  displayMode: 'shaded',
  projection: 'perspective',
  explodeMode: 'hierarchical',
  explode: 0,

  model: null,
  stats: null,
  tree: null,
  treeVersion: 0,
  selection: null,
  loading: null,

  settingsOpen: false,
  toasts: [],
}));

export const setState = useStore.setState;
export const getState = useStore.getState;

/** 偏好变化时写入本地存储 */
useStore.subscribe((s, prev) => {
  if (s.themePref !== prev.themePref) storage.set(KEYS.theme, s.themePref);
  if (s.lang !== prev.lang) storage.set(KEYS.lang, s.lang);
  if (s.customPacks !== prev.customPacks) storage.set(KEYS.packs, JSON.stringify(s.customPacks));
  if (s.quality !== prev.quality) storage.set(KEYS.quality, s.quality);
  if (s.panels !== prev.panels) storage.set(KEYS.panels, JSON.stringify(s.panels));
});

export function useT(): TFunction {
  const lang = useStore((s) => s.lang);
  const packs = useStore((s) => s.customPacks);
  return useMemo(() => createT(resolveMessages(lang, packs)), [lang, packs]);
}

/** 非 React 代码里取翻译函数 */
export function getT(): TFunction {
  const s = getState();
  return createT(resolveMessages(s.lang, s.customPacks));
}

let toastId = 0;
export function toast(kind: Toast['kind'], key: MessageKey, params?: MessageParams, durationMs = kind === 'error' ? 7000 : 3500): void {
  const id = ++toastId;
  setState((s) => ({ toasts: [...s.toasts.slice(-3), { id, kind, key, params }] }));
  setTimeout(() => dismissToast(id), durationMs);
}

export function dismissToast(id: number): void {
  setState((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) }));
}
