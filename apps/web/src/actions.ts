/**
 * 界面动作：连接 UI 状态（store）、3D 视口（Viewer）、解析器和平台层。
 * 组件只调用这里的函数，不直接碰 Viewer。
 */
import { Viewer, type DisplayMode, type ExplodeMode, type Projection, type StandardView } from '@shibalens/core';
import { ACCEPT_EXTENSIONS, LoadError, loadFiles, loadUrl, type LoadOptions, type LoadResult, type MeshQuality } from '@shibalens/loaders';
import { getPlatform } from '@shibalens/platform';
import { exportPack, exportTemplate, PackError, parsePack } from './i18n';
import { getState, getT, setState, toast } from './store';
import { applyTheme, readViewerTheme, resolveTheme, type ThemePref } from './theme';

let viewer: Viewer | null = null;
let currentLoad: AbortController | null = null;

export function getViewer(): Viewer | null {
  return viewer;
}

// ───────────────────────── 视口 ─────────────────────────

export function mountViewer(container: HTMLElement): () => void {
  const v = new Viewer(container);
  viewer = v;
  const s = getState();
  v.setTheme(readViewerTheme());
  v.setDisplayMode(s.displayMode);
  v.setProjection(s.projection);
  v.setExplodeMode(s.explodeMode);

  const offs = [
    v.events.on('model', (info) => setState({ model: info, stats: v.getStats(), selection: v.getSelection() })),
    v.events.on('tree', () => setState((st) => ({ tree: v.getTree(), treeVersion: st.treeVersion + 1 }))),
    v.events.on('selection', (id) => setState({ selection: id })),
    v.events.on('explode', (f) => setState({ explode: f })),
  ];
  return () => {
    offs.forEach((off) => off());
    v.dispose();
    if (viewer === v) viewer = null;
  };
}

// ───────────────────────── 打开文件 ─────────────────────────

async function runLoad(fileName: string, load: (opts: LoadOptions) => Promise<LoadResult>): Promise<void> {
  currentLoad?.abort();
  const controller = new AbortController();
  currentLoad = controller;
  setState({ loading: { fileName, stage: 'reading' } });
  const started = performance.now();
  try {
    const result = await load({
      signal: controller.signal,
      quality: getState().quality,
      onProgress: (p) => {
        if (currentLoad === controller) setState({ loading: { fileName, stage: p.stage, ratio: p.ratio } });
      },
    });
    if (controller.signal.aborted || !viewer) return;
    viewer.setModel(result.root, { name: result.name, format: result.formatLabel, unit: result.unit, upAxis: result.upAxis });
    const seconds = ((performance.now() - started) / 1000).toFixed(1);
    toast('success', 'toast.loaded', { name: result.name, time: seconds });
    for (const w of result.warnings) toast('warn', w.key as never, w.params, 8000);
    document.title = `${result.name} · ShibaLens`;
  } catch (err) {
    if (controller.signal.aborted) return;
    const e = err instanceof LoadError ? err : new LoadError('parse', err instanceof Error ? err.message : String(err));
    if (e.code !== 'aborted') {
      const key = ({ unsupported: 'error.unsupported', parse: 'error.parse', empty: 'error.empty', network: 'error.network' } as const)[e.code];
      toast('error', key, { detail: e.detail || fileName });
    }
    console.error(err);
  } finally {
    if (currentLoad === controller) {
      currentLoad = null;
      setState({ loading: null });
    }
  }
}

export function openFiles(files: File[]): Promise<void> {
  if (!files.length) return Promise.resolve();
  return runLoad(files[0].name, (opts) => loadFiles(files, opts));
}

export function openUrl(url: string): Promise<void> {
  const name = decodeURIComponent(url.split('/').pop() ?? url);
  return runLoad(name, (opts) => loadUrl(url, opts));
}

export async function pickAndOpen(): Promise<void> {
  const files = await getPlatform().pickFiles({ accept: ACCEPT_EXTENSIONS, multiple: true });
  await openFiles(files);
}

export function cancelLoading(): void {
  currentLoad?.abort();
  currentLoad = null;
  setState({ loading: null });
}

export function closeModel(): void {
  viewer?.clearModel();
  setState({ stats: null, explode: 0 });
  document.title = 'ShibaLens';
}

// ───────────────────────── 视图 ─────────────────────────

export const DISPLAY_MODES: DisplayMode[] = ['shaded', 'shadedEdges', 'wireframe', 'hiddenLine', 'xray'];

export function setDisplayMode(mode: DisplayMode): void {
  viewer?.setDisplayMode(mode);
  setState({ displayMode: mode });
}

export function setProjection(p: Projection): void {
  viewer?.setProjection(p);
  setState({ projection: p });
}

export function toggleProjection(): void {
  setProjection(getState().projection === 'perspective' ? 'orthographic' : 'perspective');
}

export function setView(view: StandardView): void {
  viewer?.setView(view);
}

export function fitAll(): void {
  viewer?.fitAll();
}

export function setUpAxis(axis: 'Y' | 'Z'): void {
  viewer?.setUpAxis(axis);
}

export function setExplode(factor: number, animate = false): void {
  viewer?.setExplode(factor, animate);
  if (!animate) setState({ explode: factor });
}

export function setExplodeMode(mode: ExplodeMode): void {
  viewer?.setExplodeMode(mode);
  setState({ explodeMode: mode });
}

export function togglePanel(panel: 'tree' | 'info' | 'explode'): void {
  setState((s) => ({ panels: { ...s.panels, [panel]: !s.panels[panel] } }));
}

// ───────────────────────── 选择 & 可见性 ─────────────────────────

export function select(id: number | null): void {
  viewer?.select(id);
}

export function focusObject(id: number): void {
  viewer?.fitObject(id);
}

export function setVisible(id: number, visible: boolean): void {
  viewer?.setVisible(id, visible);
}

export function isolate(id: number): void {
  viewer?.isolate(id);
  viewer?.fitObject(id);
}

export function showAll(): void {
  viewer?.showAll();
}

export function hideSelected(): void {
  const id = getState().selection;
  if (id === null) return;
  viewer?.setVisible(id, false);
  viewer?.select(null);
}

export function isolateSelected(): void {
  const id = getState().selection;
  if (id !== null) isolate(id);
}

// ───────────────────────── 截图 ─────────────────────────

export async function screenshot(): Promise<void> {
  if (!viewer) return;
  const blob = await viewer.screenshot();
  const name = getState().model?.name ?? 'shibalens';
  const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-');
  await getPlatform().saveFile(`${name}-${stamp}.png`, blob);
  toast('success', 'toast.screenshotSaved');
}

// ───────────────────────── 主题 ─────────────────────────

export function setThemePref(pref: ThemePref): void {
  const resolved = resolveTheme(pref);
  applyTheme(resolved);
  setState({ themePref: pref, resolvedTheme: resolved });
  viewer?.setTheme(readViewerTheme());
}

/** 系统深浅色变化时，如果用户选的是「跟随系统」就跟着变 */
export function syncSystemTheme(): void {
  const { themePref } = getState();
  if (themePref === 'system') setThemePref('system');
}

// ───────────────────────── 语言 ─────────────────────────

export function setLanguage(code: string): void {
  setState({ lang: code });
  document.documentElement.lang = code;
}

export async function importLanguagePack(): Promise<void> {
  const [file] = await getPlatform().pickFiles({ accept: ['.json'], multiple: false });
  if (!file) return;
  try {
    const { pack, stats } = parsePack(await file.text());
    setState((s) => ({ customPacks: { ...s.customPacks, [pack.code]: pack } }));
    setLanguage(pack.code);
    toast('success', 'lang.imported', { name: pack.name, translated: stats.translated, total: stats.total });
    if (stats.missing > 0) toast('info', 'lang.importedMissing', { missing: stats.missing });
  } catch (err) {
    if (err instanceof PackError) {
      toast('error', 'lang.invalid', { reason: getT()(err.reason) });
    } else {
      throw err;
    }
  }
}

function saveJson(fileName: string, data: unknown): Promise<void> {
  const blob = new Blob([JSON.stringify(data, null, 2) + '\n'], { type: 'application/json' });
  return getPlatform().saveFile(fileName, blob);
}

export function exportCurrentLanguage(): Promise<void> {
  const { lang, customPacks } = getState();
  return saveJson(`shibalens-${lang}.json`, exportPack(lang, customPacks));
}

export function exportLanguageTemplate(): Promise<void> {
  return saveJson('shibalens-language-template.json', exportTemplate());
}

export function removeLanguagePack(code: string): void {
  const { customPacks, lang } = getState();
  const pack = customPacks[code];
  if (!pack) return;
  const next = { ...customPacks };
  delete next[code];
  setState({ customPacks: next });
  // 删掉的是非内置语言且正在使用，退回到中文/英文
  if (lang === code && !['zh-CN', 'en-US'].includes(code)) setLanguage(code.startsWith('zh') ? 'zh-CN' : 'en-US');
  toast('info', 'lang.removed', { name: pack.name });
}

export function setQuality(q: MeshQuality): void {
  setState({ quality: q });
}
