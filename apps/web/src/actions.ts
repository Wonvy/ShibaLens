/**
 * 界面动作：连接 UI 状态（store）、3D 视口（Viewer）、解析器和平台层。
 * 组件只调用这里的函数，不直接碰 Viewer。
 */
import { Viewer, type DisplayMode, type ExplodeMode, type MaterialDef, type MeasureTool, type Projection, type RenderMode, type RenderSettings, type StandardView } from '@shibalens/core';
import { acceptExtensions, LoadError, loadFiles, loadUrl, type LoadOptions, type LoadResult, type MeshQuality } from '@shibalens/loaders';
import { getPlatform } from '@shibalens/platform';
import { measureFormatter } from './format';
import { exportPack, exportTemplate, PackError, parsePack } from './i18n';
import { getState, getT, setState, toast, useStore } from './store';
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
  v.setRenderSettings(s.renderSettings);

  const updateFormatter = () => {
    const st = getState();
    v.setMeasureFormatter(measureFormatter(st.model?.unit ?? 'unknown', st.lang));
  };

  const offs = [
    v.events.on('model', (info) => {
      setState({ model: info, stats: v.getStats(), selection: v.getSelection() });
      updateFormatter();
      // 平面图纸默认正交俯视
      if (info?.flat && getState().projection !== 'orthographic') setProjection('orthographic');
      if (info && getState().panels.measure) v.setMeasureTool(getState().measureTool);
    }),
    v.events.on('tree', () => setState((st) => ({ tree: v.getTree(), treeVersion: st.treeVersion + 1 }))),
    v.events.on('selection', (id) => setState({ selection: id })),
    v.events.on('explode', (f) => setState({ explode: f })),
    v.events.on('measure', (list) => setState({ measurements: list })),
    v.events.on('measurePending', (n) => setState({ measurePending: n })),
    v.events.on('material', () => setState((st) => ({ materialVersion: st.materialVersion + 1 }))),
    v.events.on('renderSamples', (n) => setState({ renderSamples: n })),
    v.events.on('renderMode', (m) => setState({ renderMode: m })),
  ];
  // 切换语言时，测量标签的数字格式也跟着变
  const unsubscribe = useStore.subscribe((st, prev) => {
    if (st.lang !== prev.lang) updateFormatter();
  });
  return () => {
    unsubscribe();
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
    viewer.setModel(result.root, { name: result.name, format: result.formatLabel, unit: result.unit, upAxis: result.upAxis, solid: result.solid });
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
  const files = await getPlatform().pickFiles({ accept: acceptExtensions(), multiple: true });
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

export function togglePanel(panel: 'tree' | 'info' | 'explode' | 'measure'): void {
  setPanel(panel, !getState().panels[panel]);
}

/** 爆炸图和测量面板都在底部，同一时间只开一个；测量面板开着时处于测量模式 */
export function setPanel(panel: 'tree' | 'info' | 'explode' | 'measure', open: boolean): void {
  const panels = { ...getState().panels, [panel]: open };
  if (open && panel === 'explode') panels.measure = false;
  if (open && panel === 'measure') panels.explode = false;
  setState({ panels });
  viewer?.setMeasureTool(panels.measure ? getState().measureTool : null);
}

// ───────────────────────── 测量 ─────────────────────────

export function setMeasureTool(tool: MeasureTool): void {
  setState({ measureTool: tool });
  if (getState().panels.measure) viewer?.setMeasureTool(tool);
}

export function removeMeasurement(id: number): void {
  viewer?.removeMeasurement(id);
}

export function clearMeasurements(): void {
  viewer?.clearMeasurements();
}

/** Esc：先取消正在进行的测量，没有的话取消选中 */
export function escape(): void {
  if (viewer?.cancelMeasure()) return;
  viewer?.select(null);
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

// ───────────────────────── 右侧面板 ─────────────────────────

/** 工具栏上的属性 / 材质 / 渲染按钮：同一个标签再点一次就收起面板 */
export function toggleRightTab(tab: 'info' | 'material' | 'render'): void {
  const { panels, rightTab } = getState();
  if (panels.info && rightTab === tab) setState({ panels: { ...panels, info: false } });
  else setState({ panels: { ...panels, info: true }, rightTab: tab });
}

// ───────────────────────── 材质 ─────────────────────────

export const MATERIAL_MIME = 'application/x-shibalens-material';
const MATERIAL_FORMAT = 'shibalens-material-library';

function materialLabel(def: MaterialDef): string {
  return def.name || (def.nameKey ? getT()(def.nameKey as never) : def.id);
}

export function materialThumbnail(def: MaterialDef): string {
  return viewer?.materialThumbnail(def) ?? '';
}

export function getSelectedMaterial(): MaterialDef | null {
  const id = getState().selection;
  return id !== null ? viewer?.getMaterial(id) ?? null : null;
}

function applyMaterialTo(id: number, def: MaterialDef): void {
  viewer?.assignMaterial(id, { ...def });
  const target = viewer?.getObjectInfo(id);
  toast('success', 'material.applied', { material: materialLabel(def), target: target?.name || '—' });
}

/** 点击材质库：应用到当前选中的对象 */
export function applyMaterialToSelection(def: MaterialDef): void {
  const id = getState().selection;
  if (id === null) {
    toast('info', 'material.needSelection');
    return;
  }
  applyMaterialTo(id, def);
}

/** 把材质拖到视口里：应用到鼠标下的零件 */
export function applyMaterialAt(point: { clientX: number; clientY: number }, def: MaterialDef): void {
  const id = viewer?.pick(point) ?? null;
  if (id === null) return;
  viewer?.select(id);
  applyMaterialTo(id, def);
}

/** 拖动经过视口时：选中鼠标下的零件，作为放下的目标提示 */
export function previewMaterialTarget(point: { clientX: number; clientY: number }): void {
  const id = viewer?.pick(point) ?? null;
  if (id !== null && id !== getState().selection) viewer?.select(id);
}

export function updateSelectedMaterial(def: MaterialDef): void {
  const id = getState().selection;
  if (id !== null) viewer?.updateMaterial(id, def);
}

export function resetSelectedMaterial(): void {
  const id = getState().selection;
  if (id !== null) viewer?.resetMaterial(id);
}

export function saveCustomMaterial(def: MaterialDef, name: string): void {
  const custom: MaterialDef = { ...def, id: `custom-${Date.now().toString(36)}`, name: name.trim() || materialLabel(def), nameKey: undefined, category: 'custom' };
  setState((s) => ({ customMaterials: [...s.customMaterials, custom] }));
  toast('success', 'material.saved', { name: custom.name ?? '' });
}

export function removeCustomMaterial(id: string): void {
  setState((s) => ({ customMaterials: s.customMaterials.filter((m) => m.id !== id) }));
}

export function exportMaterials(): Promise<void> {
  return saveJson('shibalens-materials.json', { format: MATERIAL_FORMAT, formatVersion: 1, materials: getState().customMaterials });
}

function isMaterialDef(x: unknown): x is MaterialDef {
  const m = x as MaterialDef;
  return !!m && typeof m === 'object' && typeof m.color === 'string' && /^#[0-9a-f]{6}$/i.test(m.color) &&
    typeof m.metalness === 'number' && typeof m.roughness === 'number';
}

export async function importMaterials(): Promise<void> {
  const [file] = await getPlatform().pickFiles({ accept: ['.json'], multiple: false });
  if (!file) return;
  try {
    if (file.size > 2_000_000) throw new Error('too large');
    const data = JSON.parse(await file.text()) as { format?: string; materials?: unknown[] };
    if (data.format !== MATERIAL_FORMAT || !Array.isArray(data.materials)) throw new Error('format');
    const list = data.materials.filter(isMaterialDef).map((m, i) => ({
      ...m,
      id: `custom-${Date.now().toString(36)}-${i}`,
      name: typeof m.name === 'string' ? m.name.slice(0, 60) : m.id,
      nameKey: undefined,
      category: 'custom' as const,
    }));
    if (!list.length) throw new Error('empty');
    setState((s) => ({ customMaterials: [...s.customMaterials, ...list] }));
    toast('success', 'material.imported', { count: list.length });
  } catch {
    toast('error', 'material.invalid');
  }
}

// ───────────────────────── 环境与渲染 ─────────────────────────

export function setRenderSettings(patch: Partial<RenderSettings>): void {
  setState((s) => ({ renderSettings: { ...s.renderSettings, ...patch } }));
  viewer?.setRenderSettings(patch);
}

export async function importEnvironment(): Promise<void> {
  const [file] = await getPlatform().pickFiles({ accept: ['.hdr', '.exr', '.jpg', '.jpeg', '.png', '.webp'], multiple: false });
  if (!file || !viewer) return;
  try {
    await viewer.loadEnvironment(file);
    setState((s) => ({ renderSettings: { ...s.renderSettings, environment: 'custom' } }));
    toast('success', 'render.envLoaded', { name: file.name });
  } catch (err) {
    toast('error', 'render.envFailed', { detail: err instanceof Error ? err.message : String(err) });
  }
}

export async function setRenderMode(mode: RenderMode): Promise<void> {
  try {
    await viewer?.setRenderMode(mode);
  } catch (err) {
    toast('error', 'render.failed', { detail: err instanceof Error ? err.message : String(err) });
  }
}

let renderAbort: AbortController | null = null;

export async function renderImage(scale: number, samples: number): Promise<void> {
  if (!viewer || getState().rendering !== null) return;
  renderAbort = new AbortController();
  setState({ rendering: 0 });
  try {
    const blob = await viewer.renderImage({ scale, samples, signal: renderAbort.signal, onProgress: (r) => setState({ rendering: r }) });
    const name = getState().model?.name ?? 'shibalens';
    const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-');
    await getPlatform().saveFile(`${name}-render-${stamp}.png`, blob);
    toast('success', 'render.saved');
  } catch (err) {
    if (!(err instanceof DOMException && err.name === 'AbortError')) {
      toast('error', 'render.failed', { detail: err instanceof Error ? err.message : String(err) });
    }
  } finally {
    renderAbort = null;
    setState({ rendering: null });
  }
}

export function cancelRender(): void {
  renderAbort?.abort();
}
