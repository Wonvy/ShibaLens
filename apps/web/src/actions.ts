/**
 * 界面动作：连接 UI 状态（store）、3D 视口（Viewer）、解析器和平台层。
 * 组件只调用这里的函数，不直接碰 Viewer。
 */
import { DEFAULT_CLIP, optimizeLineArt, Viewer, type ClipState, type DisplayMode, type DrawingBackground, type DrawingTextHit, type LineArt, type ExplodeMode, type ExportQuality, type IllustrationSettings, type MaterialDef, type PartGroup, type PartsReport, type TileLabel, type ViewCube, type MeasureTool, type Projection, type RenderMode, type RenderSettings, type StandardView } from '@shibalens/core';
import { acceptExtensions, LoadError, loadFiles, loadUrl, pickMainFile, type LoadOptions, type LoadResult, type MeshQuality } from '@shibalens/loaders';
import { createLogger, getPlatform, type ShareInfo } from '@shibalens/platform';
import { clipboardAvailable, clipboardSupportsSvg, writeClipboard } from './export/clipboard';
import { bomCsv, bomPdf } from './export/bom';
import { imageToPdf, lineArtToPdf } from './export/pdf';
import { buildStaticPage, PLAYER_URL } from './export/page';
import type { PlayerBookmark, PlayerFeatures } from './player/types';
import { lineArtToSvg } from './export/svg';
import { effectiveLineWidth, strokeWidthMap } from './export/lineStyle';
import { formatSize, groupLabel, measureFormatter } from './format';
import { navPreset, type ViewCommand } from './navigation';
import { readLibraryTexture, scanLibrary, clearArchiveCache } from './materials/scan';
import { exportPack, exportTemplate, PackError, parsePack } from './i18n';
import { reportModel } from './presence';
import { getShare } from './share';
import { DEFAULT_QUAD_VIEWS, getState, getT, setState, toast, useStore, type CameraBookmark } from './store';
import { applyTheme, readViewCubeColors, readViewerTheme, resolveTheme, type ThemePref } from './theme';
import { cadEscape, cadFitAll, cadRedo, cadUndo, exitCadEditMode, getCadController } from './cad/cadActions';

let viewer: Viewer | null = null;
let viewCube: ViewCube | null = null;
let currentLoad: AbortController | null = null;
/** 当前模型的来源（共享时用） */
let currentSource: { files?: File[]; url?: string; sharedPath?: string } = {};
const loadLog = createLogger('loader');

// ───────────────────────── 撤销 / 重做历史栈 ─────────────────────────

const MAX_HISTORY = 50;
type HistoryEntry =
  | { kind: 'visibility'; before: Map<number, boolean>; after: Map<number, boolean> }
  | { kind: 'material'; before: Map<number, MaterialDef | null>; after: Map<number, MaterialDef | null> };

let undoStack: HistoryEntry[] = [];
let redoStack: HistoryEntry[] = [];
let pendingMatEdit: { before: Map<number, MaterialDef | null>; timer: number } | null = null;

function syncHistoryFlags(): void {
  setState({ canUndo: undoStack.length > 0, canRedo: redoStack.length > 0 });
}

export function syncHistoryFlagsExternal(): void {
  syncHistoryFlags();
}

function mapsEqual<T>(a: Map<number, T>, b: Map<number, T>, eq: (x: T, y: T) => boolean): boolean {
  if (a.size !== b.size) return false;
  for (const [k, v] of a) {
    if (!b.has(k) || !eq(v, b.get(k)!)) return false;
  }
  return true;
}

function pushHistory(entry: HistoryEntry): void {
  undoStack.push(entry);
  if (undoStack.length > MAX_HISTORY) undoStack.shift();
  redoStack = [];
  syncHistoryFlags();
}

function flushPendingMaterialEdit(): void {
  if (!pendingMatEdit) return;
  window.clearTimeout(pendingMatEdit.timer);
  const before = pendingMatEdit.before;
  pendingMatEdit = null;
  if (!viewer) return;
  const after = viewer.getMaterialSnapshot();
  if (!mapsEqual(before, after, (x, y) => JSON.stringify(x) === JSON.stringify(y))) {
    pushHistory({ kind: 'material', before, after });
  }
}

function clearHistory(): void {
  if (pendingMatEdit) {
    window.clearTimeout(pendingMatEdit.timer);
    pendingMatEdit = null;
  }
  undoStack = [];
  redoStack = [];
  syncHistoryFlags();
}

function withVisibilityHistory(fn: () => void): void {
  if (!viewer) return;
  flushPendingMaterialEdit();
  const before = viewer.getVisibilitySnapshot();
  fn();
  const after = viewer.getVisibilitySnapshot();
  if (!mapsEqual(before, after, (x, y) => x === y)) {
    pushHistory({ kind: 'visibility', before, after });
  }
}

function withMaterialHistory<T>(fn: () => T): T | undefined {
  if (!viewer) return undefined;
  flushPendingMaterialEdit();
  const before = viewer.getMaterialSnapshot();
  const res = fn();
  const after = viewer.getMaterialSnapshot();
  if (!mapsEqual(before, after, (x, y) => JSON.stringify(x) === JSON.stringify(y))) {
    pushHistory({ kind: 'material', before, after });
  }
  return res;
}

export function undo(): void {
  if (getState().cadEditMode) return cadUndo();
  flushPendingMaterialEdit();
  if (!viewer || !undoStack.length) return;
  const entry = undoStack.pop()!;
  redoStack.push(entry);
  if (entry.kind === 'visibility') viewer.applyVisibilitySnapshot(entry.before);
  else viewer.applyMaterialSnapshot(entry.before);
  syncHistoryFlags();
}

export function redo(): void {
  if (getState().cadEditMode) return cadRedo();
  flushPendingMaterialEdit();
  if (!viewer || !redoStack.length) return;
  const entry = redoStack.pop()!;
  undoStack.push(entry);
  if (entry.kind === 'visibility') viewer.applyVisibilitySnapshot(entry.after);
  else viewer.applyMaterialSnapshot(entry.after);
  syncHistoryFlags();
}

export function getViewer(): Viewer | null {
  return viewer;
}

// ───────────────────────── 视口 ─────────────────────────

function viewCubeLabels() {
  const t = getT();
  return {
    front: t('viewcube.front'),
    back: t('viewcube.back'),
    left: t('viewcube.left'),
    right: t('viewcube.right'),
    top: t('viewcube.top'),
    bottom: t('viewcube.bottom'),
  };
}

export function mountViewer(container: HTMLElement, cubeHost?: HTMLElement): () => void {
  const v = new Viewer(container);
  viewer = v;
  const s = getState();
  v.setTheme(readViewerTheme());
  v.setIllustration(s.illustration);
  v.setNavigation(navPreset(s.navPreset).mouse, { invertWheel: s.invertWheel });
  v.setDisplayMode(s.displayMode);
  if (cubeHost) {
    const cube = v.createViewCube(cubeHost, window.innerWidth < 760 ? 84 : 104);
    cube.setColors(readViewCubeColors());
    cube.setLabels(viewCubeLabels());
    viewCube = cube;
  }
  v.setProjection(s.projection);
  v.setExplodeMode(s.explodeMode);
  v.setTileOptions({ stack: s.tileStack });
  v.setRenderSettings(s.renderSettings);
  v.setDrawingBackground(s.drawingBg);
  // 材质库贴图：按引用从（引用的）文件夹或压缩包里读
  v.setTextureResolver((ref) => readLibraryTexture(ref, (lib, path) => getPlatform().libraries.read(lib, path)));

  const updateFormatter = () => {
    const st = getState();
    v.setMeasureFormatter(measureFormatter(st.model?.unit ?? 'unknown', st.lang));
  };

  const offs = [
    v.events.on('model', (info) => {
      // 换了模型：零件清单和撤销栈作废，退出零件模式与剖切模式
      partsRequest++;
      clearHistory();
      setState((st) => ({
        model: info,
        stats: v.getStats(),
        selection: v.getSelection(),
        partsReport: null,
        partsAnalyzing: null,
        clip: { ...DEFAULT_CLIP },
        drawingSearchOpen: false,
        panels: st.panels.parts || st.panels.clip ? { ...st.panels, parts: false, clip: false } : st.panels,
      }));
      updateFormatter();
      // 平面图纸默认正交俯视
      if (info?.flat && getState().projection !== 'orthographic') setProjection('orthographic');
      // 图纸默认用快速测量；三维模型没有快速测量
      if (info) {
        const tool = getState().measureTool;
        if (info.flat && tool === 'distance') setState({ measureTool: 'quick' });
        if (!info.flat && tool === 'quick') setState({ measureTool: 'distance' });
      }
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
    v.events.on('projection', (p) => setState({ projection: p })),
    v.events.on('drawing2dLock', (locked) => setState({ drawing2dLock: locked })),
    v.events.on('tile', (f) => setState({ tile: f })),
    // 改了材质，相同零件的分组可能变了：重新取清单，已经平铺的话按新清单重新摆
    v.events.on('parts', () => {
      if (!getState().panels.parts) return setState({ partsReport: null });
      void loadPartsReport().then((report) => {
        if (report && v.getTile() > 0) v.setTileOptions({});
      });
    }),
  ];
  // 切换语言时，测量标签的数字格式也跟着变
  const unsubscribe = useStore.subscribe((st, prev) => {
    if (st.lang !== prev.lang || st.customPacks !== prev.customPacks) {
      updateFormatter();
      viewCube?.setLabels(viewCubeLabels());
      updateTileLabels();
    }
  });
  return () => {
    unsubscribe();
    offs.forEach((off) => off());
    v.dispose();
    if (viewer === v) {
      viewer = null;
      viewCube = null;
    }
  };
}

// ───────────────────────── 打开文件 ─────────────────────────

async function runLoad(fileName: string, load: (opts: LoadOptions) => Promise<LoadResult>, sourceFiles?: File[], sourceUrl?: string): Promise<void> {
  currentLoad?.abort();
  const controller = new AbortController();
  currentLoad = controller;
  setState({ loading: { fileName, stage: 'reading' } });
  const started = performance.now();
  let lastStage: string = 'reading';
  const totalBytes = sourceFiles?.reduce((sum, f) => sum + f.size, 0);
  loadLog.info(`Loading started: ${fileName}`, {
    files: sourceFiles?.length ?? (sourceUrl ? 1 : 0),
    bytes: totalBytes,
    url: sourceUrl,
    quality: getState().quality,
  });
  try {
    const result = await load({
      signal: controller.signal,
      quality: getState().quality,
      onProgress: (p) => {
        if (p.stage !== lastStage) {
          lastStage = p.stage;
          loadLog.debug(`Loading stage: ${fileName} -> ${p.stage}`, p.ratio !== undefined ? { ratio: p.ratio } : undefined);
        }
        if (currentLoad === controller) setState({ loading: { fileName, stage: p.stage, ratio: p.ratio } });
      },
    });
    if (controller.signal.aborted || !viewer) return;
    if (getState().cadEditMode) await exitCadEditMode(false);
    viewer.setModel(result.root, { name: result.name, format: result.formatLabel, unit: result.unit, upAxis: result.upAxis, solid: result.solid, drawing: result.drawing });
    const elapsedMs = Math.round(performance.now() - started);
    const seconds = (elapsedMs / 1000).toFixed(1);
    loadLog.info(`Loaded: ${result.name}`, {
      format: result.format,
      unit: result.unit,
      drawing: !!result.drawing,
      elapsedMs,
      warnings: result.warnings.length,
    });
    for (const w of result.warnings) {
      loadLog.warn(`Load warning (${result.name}): ${w.key}`, w.params);
    }
    toast('success', 'toast.loaded', { name: result.name, time: seconds });
    for (const w of result.warnings) toast('warn', w.key as never, w.params, 8000);
    document.title = `${result.name} · ShibaLens`;
    if (sourceFiles) void rememberRecent(sourceFiles, result.name, result.formatLabel);
    currentSource = sourceFiles ? { files: sourceFiles } : sourceUrl ? { url: sourceUrl } : {};
  } catch (err) {
    if (controller.signal.aborted) {
      loadLog.info(`Loading aborted: ${fileName}`);
      return;
    }
    const e = err instanceof LoadError ? err : new LoadError('parse', err instanceof Error ? err.message : String(err));
    if (e.code !== 'aborted') {
      loadLog.error(`Loading failed (${e.code}): ${fileName}`, {
        error: err instanceof Error ? err : e,
        stage: lastStage,
        elapsedMs: Math.round(performance.now() - started),
      });
      const key = ({ unsupported: 'error.unsupported', parse: 'error.parse', empty: 'error.empty', network: 'error.network' } as const)[e.code];
      toast('error', key, { detail: e.detail || fileName }, 8000, {
        key: 'logs.view',
        run: () => setState({ settingsOpen: true, settingsTab: 'logs' }),
      });
    }
  } finally {
    if (currentLoad === controller) {
      currentLoad = null;
      setState({ loading: null });
    }
  }
}

export function openFiles(files: File[]): Promise<void> {
  if (!files.length) return Promise.resolve();
  return runLoad(files[0].name, (opts) => loadFiles(files, opts), files);
}

// ───────────────────────── 最近打开 ─────────────────────────

export async function refreshRecent(): Promise<void> {
  setState({ recent: await getPlatform().recent.list() });
}

/** 记入最近打开，等相机动画结束后再截一张缩略图 */
async function rememberRecent(files: File[], name: string, format: string): Promise<void> {
  const recent = getPlatform().recent;
  const entry = await recent.add(files, { name, format });
  await refreshRecent();
  if (!entry) return;
  setTimeout(async () => {
    const thumb = viewer?.thumbnail(320);
    if (!thumb) return;
    await recent.setThumbnail(entry.id, thumb);
    await refreshRecent();
  }, 900);
}

export async function openRecent(id: string): Promise<void> {
  const files = await getPlatform().recent.open(id);
  if (!files?.length) {
    toast('warn', 'recent.notCached');
    return;
  }
  await openFiles(files);
}

export async function removeRecent(id: string): Promise<void> {
  await getPlatform().recent.remove(id);
  await refreshRecent();
}

export async function clearRecent(): Promise<void> {
  await getPlatform().recent.clear();
  await refreshRecent();
}

export function openUrl(url: string): Promise<void> {
  const name = decodeURIComponent(url.split('/').pop() ?? url);
  return runLoad(name, (opts) => loadUrl(url, opts), undefined, url);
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
  if (getState().cadEditMode) void exitCadEditMode(false);
  viewer?.clearModel();
  setState({ stats: null, explode: 0, drawingSearchOpen: false });
  document.title = 'ShibaLens';
}

// ───────────────────────── 视图 ─────────────────────────

export const DISPLAY_MODES: DisplayMode[] = ['shaded', 'shadedEdges', 'wireframe', 'hiddenLine', 'xray', 'illustration'];

export function setIllustration(patch: Partial<IllustrationSettings>): void {
  setState((s) => ({ illustration: { ...s.illustration, ...patch } }));
  viewer?.setIllustration(patch);
}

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
  if (getState().cadEditMode) return cadFitAll();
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

function isNarrow(): boolean {
  return window.innerWidth < 760;
}

export function togglePanel(panel: 'tree' | 'info' | 'explode' | 'measure' | 'clip'): void {
  const { panels } = getState();
  // 零件清单占着左边：点模型树按钮就退出零件模式、回到模型树
  if (panel === 'tree' && panels.parts) {
    void setPartsMode(false);
    setPanel('tree', true);
    return;
  }
  setPanel(panel, !panels[panel]);
}

/** 爆炸图、测量和剖切面板都在底部，同一时间只开一个；测量面板开着时处于测量模式 */
export function setPanel(panel: 'tree' | 'info' | 'explode' | 'measure' | 'clip', open: boolean): void {
  const panels = { ...getState().panels, [panel]: open };
  if (open && panel === 'explode') {
    panels.measure = false;
    panels.clip = false;
  }
  if (open && panel === 'measure') {
    panels.explode = false;
    panels.clip = false;
  }
  if (open && panel === 'clip') {
    panels.explode = false;
    panels.measure = false;
  }
  // 爆炸 / 剖切和平铺不能同时进行
  if (open && (panel === 'explode' || panel === 'clip') && panels.parts) {
    panels.parts = false;
    viewer?.setTiled(false);
  }
  if (open && isNarrow() && panel === 'info' && panels.parts) {
    panels.parts = false;
    viewer?.setTiled(false);
  }
  // 手机竖屏放不下两个侧边面板，同一时间只开一个
  if (open && isNarrow() && panel === 'tree') panels.info = false;
  if (open && isNarrow() && panel === 'info') panels.tree = false;
  setState({ panels });
  if (open && panel === 'clip' && !getState().clip.enabled) setClip({ enabled: true });
  viewer?.setMeasureTool(panels.measure ? getState().measureTool : null);
}

export function setClip(patch: Partial<ClipState>): void {
  viewer?.setClip(patch);
  setState((s) => ({ clip: viewer?.getClip() ?? { ...s.clip, ...patch } }));
}

export function resetClip(): void {
  setClip({ ...DEFAULT_CLIP, enabled: true });
}

// ───────────────────────── 零件清单 & 平铺 ─────────────────────────

let partsRequest = 0;

export function togglePartsMode(): void {
  void setPartsMode(!getState().panels.parts);
}

/** 打开零件清单时零件平铺开，关闭时收回到装配状态 */
export async function setPartsMode(on: boolean): Promise<void> {
  const st = getState();
  if (!viewer || !st.model || st.model.flat) return;
  if (!on) {
    setState({ panels: { ...st.panels, parts: false } });
    viewer.setTiled(false);
    return;
  }
  const panels = { ...st.panels, parts: true, explode: false };
  if (isNarrow()) panels.info = false;
  setState({ panels });
  const report = await loadPartsReport();
  if (report && getState().panels.parts) viewer?.setTiled(true);
}

async function loadPartsReport(): Promise<PartsReport | null> {
  const v = viewer;
  if (!v) return null;
  const req = ++partsRequest;
  setState({ partsAnalyzing: 0 });
  try {
    const report = await v.getPartsReport((ratio) => {
      if (req === partsRequest) setState({ partsAnalyzing: ratio });
    });
    if (req !== partsRequest) return null;
    setState({ partsReport: report, partsAnalyzing: null });
    updateTileLabels();
    return report;
  } catch (err) {
    if (req === partsRequest) setState({ partsAnalyzing: null });
    toast('error', 'parts.failed', { detail: errorDetail(err) });
    console.error(err);
    return null;
  }
}

/** 平铺时零件下方的编号、名称、尺寸 */
function updateTileLabels(): void {
  const v = viewer;
  if (!v) return;
  const st = getState();
  const report = st.partsReport;
  if (!report || !st.tileLabels) {
    v.setTileLabels(null);
    return;
  }
  const t = getT();
  const unit = st.model?.unit ?? 'unknown';
  const sizes = report.groups.map((g) => formatSize(g.size, unit, st.lang));
  const groups = new Map<number, TileLabel>();
  for (const g of report.groups) {
    const count = g.ids.length > 1 ? `  ×${g.ids.length}` : '';
    groups.set(g.index, { title: `${g.code}  ${groupLabel(g, t)}${count}`, detail: sizes[g.index] });
  }
  const parts = new Map<number, TileLabel>();
  for (const p of report.parts) {
    const name = p.name || groupLabel(report.groups[p.group], t);
    parts.set(p.id, { title: `${p.code}  ${name}`, detail: sizes[p.group] });
  }
  v.setTileLabels({ parts, groups });
}

/** 播放平铺 / 收回动画（底部控制条的按钮） */
export function playTile(on: boolean): void {
  viewer?.setTiled(on);
}

/** 拖动平铺滑块 */
export function setTileFactor(factor: number): void {
  viewer?.setTileFactor(factor);
}

export function setTileStack(stack: boolean): void {
  setState({ tileStack: stack });
  viewer?.setTileOptions({ stack });
}

export function setTileLabelsVisible(on: boolean): void {
  setState({ tileLabels: on });
  updateTileLabels();
}

/** 点清单里的一种零件：选中它；已经选中这一种时，依次切到下一件 */
export function selectGroup(group: PartGroup): void {
  const current = getState().selection;
  const at = current === null ? -1 : group.ids.indexOf(current);
  viewer?.select(group.ids[(at + 1) % group.ids.length]);
}

export function partThumbnail(group: number, width?: number, height?: number): string {
  return viewer?.partThumbnail(group, width, height) ?? '';
}

function bomContext() {
  const st = getState();
  return { t: getT(), lang: st.lang, unit: st.model?.unit ?? 'unknown', name: exportName() } as const;
}

export async function exportBomCsv(): Promise<void> {
  const report = getState().partsReport;
  if (!report) return;
  try {
    const name = `${exportName()}-BOM.csv`;
    await getPlatform().saveFile(name, bomCsv(report, bomContext()));
    toast('success', 'export.saved', { name });
  } catch (err) {
    toast('error', 'export.failed', { detail: errorDetail(err) });
  }
}

export async function exportBomPdf(): Promise<void> {
  const report = getState().partsReport;
  if (!report || !viewer) return;
  try {
    // 平铺好的时候把平铺总览图放在第一页
    const overview = getState().tile > 0.99 ? await viewer.captureImage({ scale: 2, background: '#ffffff', type: 'image/jpeg' }) : null;
    const pdf = await bomPdf(report, { ...bomContext(), overview, thumbnail: (g) => partThumbnail(g, 160, 120) });
    const name = `${exportName()}-BOM.pdf`;
    await getPlatform().saveFile(name, pdf);
    toast('success', 'export.saved', { name });
  } catch (err) {
    toast('error', 'export.failed', { detail: errorDetail(err) });
  }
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

/** Esc：先关闭文字搜索或取消正在进行的测量，没有的话取消选中 */
export function escape(): void {
  if (getState().cadEditMode) return cadEscape();
  if (getState().drawingSearchOpen) {
    setState({ drawingSearchOpen: false });
    return;
  }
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
  withVisibilityHistory(() => viewer?.setVisible(id, visible));
}

export function isolate(id: number): void {
  withVisibilityHistory(() => {
    viewer?.isolate(id);
    viewer?.fitObject(id);
  });
}

export function showAll(): void {
  withVisibilityHistory(() => viewer?.showAll());
}

export function hideAll(): void {
  withVisibilityHistory(() => viewer?.hideAll());
}

export function invertVisibility(): void {
  withVisibilityHistory(() => viewer?.invertVisibility());
}

export function setDrawingBackground(mode: DrawingBackground): void {
  setState({ drawingBg: mode });
  viewer?.setDrawingBackground(mode);
  if (getState().cadEditMode) getCadController()?.scheduleDraw();
}

export function toggleDrawing2dLock(): void {
  const next = !(viewer?.getDrawing2dLock() ?? getState().drawing2dLock);
  viewer?.setDrawing2dLock(next);
}

export function setDrawingLayout(name: string): void {
  viewer?.setDrawingLayout(name);
}

export function toggleDrawingSearch(open?: boolean): void {
  setState((s) => ({ drawingSearchOpen: open ?? !s.drawingSearchOpen }));
}

export function searchDrawingTexts(query: string): DrawingTextHit[] {
  return viewer?.searchDrawingTexts(query) ?? [];
}

export function focusDrawingText(hit: DrawingTextHit): void {
  viewer?.focusDrawingText(hit);
}

export function hideSelected(): void {
  const id = getState().selection;
  if (id === null) return;
  withVisibilityHistory(() => {
    viewer?.setVisible(id, false);
    viewer?.select(null);
  });
}

export function isolateSelected(): void {
  const id = getState().selection;
  if (id !== null) isolate(id);
}

// ───────────────────────── 截图 ─────────────────────────

// ───────────────────────── 导出 ─────────────────────────

function exportName(): string {
  return getState().model?.name ?? 'shibalens';
}

function errorDetail(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/** 复制当前画面（透明背景、2 倍分辨率）到剪贴板；不能用剪贴板时改成下载 */
export function copyImage(): void {
  if (!viewer || !getState().model) return;
  // 必须在点击的同一时刻创建剪贴板内容（Safari 的要求），图片稍后生成
  const png = viewer.captureImage({ scale: 2, transparent: true });
  if (!clipboardAvailable()) {
    void png.then((b) => getPlatform().saveFile(`${exportName()}.png`, b));
    toast('info', 'export.clipboardFallback');
    return;
  }
  writeClipboard({ 'image/png': png }).then(
    () => toast('success', 'export.pngCopied'),
    // 浏览器拒绝写剪贴板（权限、嵌入页面等）：改成下载，不让用户白点一次
    async (err) => {
      await getPlatform().saveFile(`${exportName()}.png`, await png);
      toast('info', 'export.copyFallback', { detail: errorDetail(err) });
    },
  );
}

/** 线稿简化程度 → 视觉描边重叠合并倍率。「自动」按两条线的实际描边宽度合并：凡是视觉上糊在一起的重合线只留一条 */
const SIMPLIFY_STROKE_FACTOR = { off: 0, auto: 0.95, more: 1.7, max: 3.2 } as const;

/** 取当前视图的线稿，并按设置合并重叠的线、去掉碎点 */
function currentLineArt(): LineArt | null {
  const { illustration } = getState();
  const art = viewer?.exportLineArt({ tangentEdges: illustration.tangentEdges });
  if (!art) return null;
  const lw = effectiveLineWidth(illustration.lineWidth, art.views.length);
  const factor = SIMPLIFY_STROKE_FACTOR[illustration.simplify ?? 'auto'];
  const strokeWidths = strokeWidthMap(lw);
  const merge = factor > 0 ? lw * factor * 0.45 : 0;
  const minLength = factor <= 0 ? Math.max(0.45, lw * 0.35) : Math.max(0.6, strokeWidths.crease * factor * 1.1, lw * 0.45);
  return optimizeLineArt(art, {
    mergeDistance: merge,
    minLength,
    strokeWidths,
    strokeMergeFactor: factor,
  });
}

function buildSvg(): string | null {
  const art = currentLineArt();
  return art ? lineArtToSvg(art, getState().illustration.lineWidth, exportName()) : null;
}

/** 复制矢量线稿（SVG）：支持的浏览器同时放图片和源码，粘贴到 Figma / Illustrator / PPT 都可以 */
export function copySvg(): void {
  let svg: string | null;
  try {
    svg = buildSvg();
  } catch (err) {
    toast('error', 'export.failed', { detail: errorDetail(err) });
    return;
  }
  if (!svg) return;
  if (!clipboardAvailable()) {
    void getPlatform().saveFile(`${exportName()}.svg`, new Blob([svg], { type: 'image/svg+xml' }));
    toast('info', 'export.clipboardFallback');
    return;
  }
  const items: Record<string, Blob> = { 'text/plain': new Blob([svg], { type: 'text/plain' }) };
  if (clipboardSupportsSvg()) items['image/svg+xml'] = new Blob([svg], { type: 'image/svg+xml' });
  writeClipboard(items).then(
    () => toast('success', 'export.svgCopied'),
    async (err) => {
      await getPlatform().saveFile(`${exportName()}.svg`, new Blob([svg], { type: 'image/svg+xml' }));
      toast('info', 'export.copyFallback', { detail: errorDetail(err) });
    },
  );
}

export async function saveSvg(): Promise<void> {
  try {
    const svg = buildSvg();
    if (!svg) return;
    await getPlatform().saveFile(`${exportName()}.svg`, new Blob([svg], { type: 'image/svg+xml' }));
    toast('success', 'export.saved', { name: `${exportName()}.svg` });
  } catch (err) {
    toast('error', 'export.failed', { detail: errorDetail(err) });
  }
}

/** PDF：说明书 / 消隐线是矢量线稿，其他显示模式嵌入高清图片 */
export async function exportPdf(): Promise<void> {
  if (!viewer || !getState().model) return;
  const { displayMode, illustration, renderMode } = getState();
  try {
    let pdf: Blob;
    if (renderMode === 'raster' && (displayMode === 'illustration' || displayMode === 'hiddenLine')) {
      const art = currentLineArt();
      if (!art) return;
      pdf = lineArtToPdf(art, illustration.lineWidth, exportName());
    } else {
      const jpeg = await viewer.captureImage({ scale: 2, background: '#ffffff', type: 'image/jpeg' });
      pdf = await imageToPdf(jpeg, exportName());
    }
    await getPlatform().saveFile(`${exportName()}.pdf`, pdf);
    toast('success', 'export.saved', { name: `${exportName()}.pdf` });
  } catch (err) {
    toast('error', 'export.failed', { detail: errorDetail(err) });
  }
}

/** 展示页面超过这个大小时提醒（手机打开会比较慢） */
const LARGE_PAGE = 60 * 1024 * 1024;

export interface ExportPageOptions {
  title?: string;
  subtitle?: string;
  includeBookmarks?: boolean;
  features?: PlayerFeatures;
  quality?: ExportQuality;
  onStage?: (stage: 'geometry' | 'pack') => void;
}

/**
 * 生成可离线打开的交互式 HTML Blob：保留当前显示风格、相机投影、爆炸比例、书签与模型。
 */
export async function buildExportPageBlob(options: ExportPageOptions = {}): Promise<{ blob: Blob; name: string } | null> {
  const v = viewer;
  const st = getState();
  if (!v || !st.model) return null;
  toast('info', 'page.exporting');
  const quality: ExportQuality = options.quality ?? 'balanced';
  try {
    options.onStage?.('geometry');
    await new Promise<void>((r) => requestAnimationFrame(() => r()));
    const [glb, player] = await Promise.all([
      v.exportGlb({ resetExplode: true, quality }),
      fetch(PLAYER_URL, { cache: 'no-store' }).then((r) => {
        if (!r.ok) throw new Error(`player ${r.status}`);
        return r.text();
      }),
    ]);
    options.onStage?.('pack');
    await new Promise<void>((r) => requestAnimationFrame(() => r()));
    const t = getT();
    const rawBookmarks = options.includeBookmarks === false ? [] : st.bookmarks[st.model.name] ?? [];
    const bookmarks: PlayerBookmark[] = rawBookmarks.map((b) => ({
      id: b.id,
      name: b.name,
      camera: b.camera,
      explode: v.getExplode(),
      displayMode: v.getDisplayMode(),
    }));
    const blob = await buildStaticPage({
      name: options.title?.trim() || st.model.name,
      subtitle: options.subtitle?.trim() || undefined,
      lang: st.lang,
      glb,
      compressLevel: quality === 'compact' ? 9 : 6,
      player,
      camera: v.getCameraState(),
      axesQuaternion: v.getAxesQuaternion(),
      displayMode: v.getDisplayMode(),
      illustration: v.getIllustration(),
      theme: st.resolvedTheme === 'dark' ? 'dark' : 'light',
      environment: st.renderSettings.environment === 'custom' ? 'neutral' : st.renderSettings.environment,
      environmentIntensity: st.renderSettings.environmentIntensity,
      explodeMode: v.getExplodeMode(),
      initialExplode: v.getExplode(),
      features: options.features,
      bookmarks,
      labels: {
        loading: t('page.loading'),
        decompressing: t('page.decompressing'),
        failed: t('page.failed'),
        hint: t('page.hint'),
        hintTouch: t('page.hintTouch'),
        iso: t('view.iso'),
        front: t('view.front'),
        top: t('view.top'),
        right: t('view.right'),
        fit: t('page.fit'),
        edges: t('page.edges'),
        fullscreen: t('page.fullscreen'),
        madeWith: t('page.madeWith'),
        perspective: t('view.perspective'),
        orthographic: t('view.orthographic'),
        vcFront: t('viewcube.front'),
        vcBack: t('viewcube.back'),
        vcLeft: t('viewcube.left'),
        vcRight: t('viewcube.right'),
        vcTop: t('viewcube.top'),
        vcBottom: t('viewcube.bottom'),
        vcHome: t('viewcube.home'),
        explode: t('toolbar.explode'),
        explodePlay: t('page.explodePlay'),
        explodePause: t('page.explodePause'),
        explodeReset: t('explode.collapse'),
        explodeHierarchical: t('explode.hierarchical'),
        explodeRadial: t('explode.radial'),
        explodeAxisX: t('explode.axisX'),
        explodeAxisY: t('explode.axisY'),
        explodeAxisZ: t('explode.axisZ'),
        style: t('page.style'),
        modeShaded: t('mode.shaded'),
        modeShadedEdges: t('mode.shadedEdges'),
        modeIllustration: t('mode.illustration'),
        modeHiddenLine: t('mode.hiddenLine'),
        modeXray: t('mode.xray'),
        modeWireframe: t('mode.wireframe'),
        screenshot: t('toolbar.screenshot'),
        copyPng: t('export.copyPng'),
        savePng: t('export.savePng'),
        includePins: t('page.includePins'),
        copied: t('page.copied'),
        copyFallback: t('page.copyFallback'),
        annotations: t('page.annotations'),
        addPin: t('page.addPin'),
        pinHint: t('page.pinHint'),
        pinTitle: t('page.pinTitle'),
        pinTitlePh: t('page.pinTitlePh'),
        pinBody: t('page.pinBody'),
        pinBodyPh: t('page.pinBodyPh'),
        pinSave: t('page.pinSave'),
        pinCancel: t('page.pinCancel'),
        pinDelete: t('page.pinDelete'),
        pinEmpty: t('page.pinEmpty'),
        kindNote: t('page.kindNote'),
        kindChange: t('page.kindChange'),
        kindApproved: t('page.kindApproved'),
        exportReport: t('page.exportReport'),
        exportReportBtn: t('page.exportReportBtn'),
        exportPdf: t('page.exportPdf'),
        exportHtml: t('page.exportHtml'),
        exportMd: t('page.exportMd'),
        copyMd: t('page.copyMd'),
        collapseDrawer: t('page.collapseDrawer'),
        reportExporting: t('page.reportExporting'),
        reportReady: t('page.reportReady'),
        pdfOverview: t('page.pdfOverview'),
        pdfPage: t('page.pdfPage'),
        pdfPart: t('page.pdfPart'),
        pdfExplode: t('page.pdfExplode'),
        pdfNoPins: t('page.pdfNoPins'),
        tourPrev: t('page.tourPrev'),
        tourNext: t('page.tourNext'),
        tourPlay: t('page.tourPlay'),
        tourPause: t('page.tourPause'),
        tourStep: t('page.tourStep'),
        parts: t('parts.title'),
        partsSearch: t('parts.search'),
        focusPart: t('tree.focus'),
        hidePart: t('tree.hide'),
        pinPart: t('page.pinPart'),
        showAllHidden: t('tree.showAll'),
        resetView: t('page.resetView'),
        guideTitle: t('page.guideTitle'),
        guideSkip: t('page.guideSkip'),
        guideNext: t('page.guideNext'),
        guidePrev: t('page.guidePrev'),
        guideDone: t('page.guideDone'),
        guideHelp: t('page.guideHelp'),
        guideStep1Title: t('page.guideStep1Title'),
        guideStep1Body: t('page.guideStep1Body'),
        guideStep1Touch: t('page.guideStep1Touch'),
        guideStep2Title: t('page.guideStep2Title'),
        guideStep2Body: t('page.guideStep2Body'),
        guideStep3Title: t('page.guideStep3Title'),
        guideStep3Body: t('page.guideStep3Body'),
        guideStep4Title: t('page.guideStep4Title'),
        guideStep4Body: t('page.guideStep4Body'),
      },
    });
    return { blob, name: `${exportName()}.html` };
  } catch (err) {
    toast('error', 'export.failed', { detail: errorDetail(err) });
    console.error(err);
    return null;
  }
}

export async function saveExportedPage(blob: Blob, name: string): Promise<void> {
  try {
    await getPlatform().saveFile(name, blob);
    const mb = (blob.size / 1048576).toFixed(1);
    toast('success', 'page.saved', { name, size: mb });
    if (blob.size > LARGE_PAGE) toast('warn', 'page.large', { size: mb }, 8000);
  } catch (err) {
    toast('error', 'export.failed', { detail: errorDetail(err) });
    console.error(err);
  }
}

export async function exportStaticPage(options: ExportPageOptions = {}): Promise<void> {
  const built = await buildExportPageBlob(options);
  if (built) await saveExportedPage(built.blob, built.name);
}

// ───────────────────────── 四视图 ─────────────────────────

export function setLayout(layout: 'single' | 'quad'): void {
  setState({ layout });
}

export function toggleLayout(): void {
  setLayout(getState().layout === 'quad' ? 'single' : 'quad');
}

/** 四视图的三个辅助视图挂上去；返回的函数用来拆掉 */
export function attachQuadViews(hosts: HTMLElement[]): () => void {
  const views = getState().quadViews;
  viewer?.setAuxViews(hosts.map((host, i) => ({ host, view: views[i] ?? DEFAULT_QUAD_VIEWS[i] })));
  return () => viewer?.setAuxViews(null);
}

/** 切换四视图里某一格显示的方向 */
export function setQuadView(index: number, view: StandardView): void {
  const views = [...getState().quadViews];
  views[index] = view;
  setState({ quadViews: views });
  viewer?.setAuxViewDirections(views);
}

export function resetQuadViews(): void {
  setState({ quadViews: [...DEFAULT_QUAD_VIEWS] });
  viewer?.setAuxViewDirections(DEFAULT_QUAD_VIEWS);
}

// ───────────────────────── 视图操作方式 ─────────────────────────

export function setNavPreset(id: string): void {
  const preset = navPreset(id);
  setState({ navPreset: preset.id });
  viewer?.setNavigation(preset.mouse, { invertWheel: getState().invertWheel });
}

export function setInvertWheel(invert: boolean): void {
  setState({ invertWheel: invert });
  viewer?.setNavigation(navPreset(getState().navPreset).mouse, { invertWheel: invert });
}

const ORBIT_STEP = Math.PI / 12; // 15°

/** 执行一个视图命令（来自当前操作方式的快捷键） */
export function runViewCommand(cmd: ViewCommand): void {
  if (!viewer) return;
  switch (cmd) {
    case 'fitAll':
      return viewer.fitAll();
    case 'fitSelection': {
      const id = getState().selection;
      return id === null ? viewer.fitAll() : viewer.fitObject(id);
    }
    case 'toggleProjection':
      return toggleProjection();
    case 'toggleQuad':
      return toggleLayout();
    case 'orbitLeft':
      return viewer.orbit(ORBIT_STEP, 0, true);
    case 'orbitRight':
      return viewer.orbit(-ORBIT_STEP, 0, true);
    case 'orbitUp':
      return viewer.orbit(0, ORBIT_STEP, true);
    case 'orbitDown':
      return viewer.orbit(0, -ORBIT_STEP, true);
    case 'zoomIn':
      return viewer.zoomStep(1);
    case 'zoomOut':
      return viewer.zoomStep(-1);
    default:
      return viewer.setView(cmd);
  }
}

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
  viewCube?.setColors(readViewCubeColors());
  if (getState().cadEditMode) getCadController()?.scheduleDraw();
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
  else {
    // 手机竖屏放不下两个侧边面板
    if (isNarrow() && panels.parts) viewer?.setTiled(false);
    setState({ panels: { ...panels, info: true, tree: isNarrow() ? false : panels.tree, parts: isNarrow() ? false : panels.parts }, rightTab: tab });
  }
}

// ───────────────────────── 材质 ─────────────────────────

export const MATERIAL_MIME = 'application/x-shibalens-material';
const MATERIAL_FORMAT = 'shibalens-material-library';

function materialLabel(def: MaterialDef): string {
  return def.name || (def.nameKey ? getT()(def.nameKey as never) : def.id);
}

export function peekMaterialThumbnail(def: MaterialDef): string | null {
  return viewer?.peekMaterialThumbnail(def) ?? null;
}

export function materialThumbnail(def: MaterialDef): Promise<string> {
  return viewer?.materialThumbnail(def) ?? Promise.resolve('');
}

export function getSelectedMaterial(): MaterialDef | null {
  const id = getState().selection;
  return id !== null ? viewer?.getMaterial(id) ?? null : null;
}

function applyMaterialTo(id: number, def: MaterialDef): void {
  withMaterialHistory(() => viewer?.assignMaterial(id, { ...def }));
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

/** 点击材质库（批量）：应用到与当前选中对象同材质的所有零件 */
export function applyMaterialToMatchingSelection(def: MaterialDef): void {
  const id = getState().selection;
  if (id === null) {
    toast('info', 'material.needSelection');
    return;
  }
  const count = withMaterialHistory(() => viewer?.assignMaterialToMatching(id, { ...def }) ?? 0) ?? 0;
  if (count <= 1) {
    const target = viewer?.getObjectInfo(id);
    toast('success', 'material.applied', { material: materialLabel(def), target: target?.name || '—' });
  } else {
    toast('success', 'material.appliedBatch', { material: materialLabel(def), count });
  }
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
  if (id === null || !viewer) return;
  if (!pendingMatEdit) pendingMatEdit = { before: viewer.getMaterialSnapshot(), timer: 0 };
  window.clearTimeout(pendingMatEdit.timer);
  viewer.updateMaterial(id, def);
  pendingMatEdit.timer = window.setTimeout(flushPendingMaterialEdit, 450);
}

export function resetSelectedMaterial(): void {
  const id = getState().selection;
  if (id !== null) withMaterialHistory(() => viewer?.resetMaterial(id));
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
  const loading = mode === 'pathtrace' && getState().renderMode !== 'pathtrace';
  if (loading) {
    setState({ renderLoading: true });
    await new Promise<void>((r) => requestAnimationFrame(() => r()));
  }
  try {
    await viewer?.setRenderMode(mode);
  } catch (err) {
    toast('error', 'render.failed', { detail: err instanceof Error ? err.message : String(err) });
  } finally {
    if (loading) setState({ renderLoading: false });
  }
}

// ───────────────────────── 视角书签 ─────────────────────────

export function saveBookmark(name?: string): void {
  const modelName = getState().model?.name;
  if (!viewer || !modelName) return;
  const camera = viewer.getCameraState();
  const list = getState().bookmarks[modelName] ?? [];
  const label = name?.trim() || getT()('bookmark.defaultName', { index: list.length + 1 });
  const entry: CameraBookmark = {
    id: Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
    name: label,
    camera,
  };
  setState((s) => ({ bookmarks: { ...s.bookmarks, [modelName]: [...(s.bookmarks[modelName] ?? []), entry] } }));
  toast('success', 'bookmark.saved', { name: label });
}

export function applyBookmark(bookmark: CameraBookmark): void {
  viewer?.setCameraState(bookmark.camera, true);
}

export function removeBookmark(id: string): void {
  const modelName = getState().model?.name;
  if (!modelName) return;
  setState((s) => {
    const next = (s.bookmarks[modelName] ?? []).filter((b) => b.id !== id);
    const bookmarks = { ...s.bookmarks };
    if (next.length) bookmarks[modelName] = next;
    else delete bookmarks[modelName];
    return { bookmarks };
  });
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

// ───────────────────────── 共享（局域网 / 外网） ─────────────────────────

export type { ShareInfo } from '@shibalens/platform';

/** 页面不是由 ShibaLens 自己的服务提供时（静态托管）返回 null；桌面版返回内置共享服务的状态 */
export function fetchShareInfo(): Promise<ShareInfo | null> {
  return getShare().info();
}

export async function setTunnel(on: boolean): Promise<void> {
  await getShare().setTunnel(on);
}

/** 桌面版：开启 / 关闭内置的共享服务（关闭 ShibaLens 时也会自动结束） */
export async function setShareRunning(on: boolean): Promise<void> {
  await getShare().setRunning?.(on);
  // 刚开启时让主机自己出现在在线列表里
  if (on) reportModel(getState().model?.name ?? null);
}

/** 主机：开关访问密码、换一个密码 */
export async function setShareAccess(patch: { required?: boolean; regenerate?: boolean }): Promise<void> {
  await getShare().setAccess(patch);
}

/** 当前模型的来源路径（画面同步时判断对方是不是已经打开了同一个模型） */
export function currentModelSource(): string | null {
  return currentSource.url ?? currentSource.sharedPath ?? null;
}

/**
 * 当前模型的共享路径（拼到 ?model= 后面）。
 * 从 URL 打开的直接复用 URL；本地文件先交给共享服务，内容只存在内存里。
 */
export async function shareCurrentModel(): Promise<string | null> {
  if (currentSource.url) return currentSource.url;
  if (currentSource.sharedPath) return currentSource.sharedPath;
  const source = currentSource;
  const files = source.files;
  if (!files?.length) return null;
  const main = pickMainFile(files)?.file ?? files[0];
  const head = new TextEncoder().encode(JSON.stringify({ main: main.name, files: files.map((f) => ({ name: f.name, size: f.size, type: f.type })) }));
  const len = new Uint8Array(4);
  new DataView(len.buffer).setUint32(0, head.length, true);
  const path = await getShare().uploadModel(new Blob([len, head, ...files]));
  // 上传期间换了模型：结果作废
  if (!path || currentSource !== source) return null;
  source.sharedPath = path;
  return path;
}

/** 复制到剪贴板；局域网 http 页面没有 clipboard API，退回到老办法 */
export async function copyText(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    /* fall through */
  }
  const ta = document.createElement('textarea');
  ta.value = text;
  ta.style.position = 'fixed';
  ta.style.opacity = '0';
  document.body.appendChild(ta);
  ta.select();
  const ok = document.execCommand('copy');
  ta.remove();
  return ok;
}

// ───────────────────────── 在线更新（桌面版） ─────────────────────────

export async function checkForUpdates(silent = false): Promise<void> {
  const updater = getPlatform().updater;
  if (!updater) return;
  setState({ update: { state: 'checking' } });
  try {
    const info = await updater.check();
    if (!info) {
      setState({ update: { state: 'none' } });
      if (!silent) toast('success', 'update.none');
      return;
    }
    setState({ update: { state: 'available', version: info.version, notes: info.notes } });
    if (getState().autoUpdate) {
      // 自动更新：先在后台下载，下好后再提示重启，不打断正在看的模型
      await downloadUpdate(info.version);
      return;
    }
    toast('info', 'update.available', { version: info.version }, 20000, { key: 'update.install', run: () => void installUpdate() });
  } catch (err) {
    setState({ update: { state: 'error', error: err instanceof Error ? err.message : String(err) } });
    if (!silent) toast('error', 'update.error', { detail: err instanceof Error ? err.message : String(err) });
  }
}

async function downloadUpdate(version: string): Promise<void> {
  const updater = getPlatform().updater;
  if (!updater) return;
  setState({ update: { state: 'downloading', version, progress: null } });
  try {
    await updater.download((p) => setState({ update: { state: 'downloading', version, progress: p } }));
    setState({ update: { state: 'ready', version } });
    toast('success', 'update.ready', { version }, 60000, { key: 'update.restart', run: () => void installUpdate() });
  } catch (err) {
    // 后台下载失败不打扰用户，回到「有新版本」，可以在设置里手动更新
    setState({ update: { state: 'available', version } });
    console.warn('Update download failed', err);
  }
}

/** 运行期间每隔几小时再检查一次（桌面版常常一开就是一整天） */
export function startUpdateSchedule(): () => void {
  if (!getPlatform().updater) return () => {};
  const first = setTimeout(() => void checkForUpdates(true), 4000);
  const timer = setInterval(() => {
    const st = getState().update.state;
    if (st === 'idle' || st === 'none' || st === 'error') void checkForUpdates(true);
  }, 6 * 3600 * 1000);
  return () => {
    clearTimeout(first);
    clearInterval(timer);
  };
}

export function setAutoUpdate(on: boolean): void {
  setState({ autoUpdate: on });
  const st = getState().update;
  if (on && st.state === 'available') void downloadUpdate(st.version);
}

export async function installUpdate(): Promise<void> {
  const updater = getPlatform().updater;
  const st = getState().update;
  if (!updater || (st.state !== 'available' && st.state !== 'ready')) return;
  const version = st.version;
  setState({ update: { state: 'installing', version, progress: null } });
  try {
    // 下载完成后会自动重启应用
    await updater.install((p) => setState({ update: { state: 'installing', version, progress: p } }));
  } catch (err) {
    setState({ update: { state: 'error', error: err instanceof Error ? err.message : String(err) } });
    toast('error', 'update.error', { detail: err instanceof Error ? err.message : String(err) });
  }
}

export function renameCustomMaterial(id: string, name: string): void {
  setState((s) => ({ customMaterials: s.customMaterials.map((m) => (m.id === id ? { ...m, name: name.trim() || m.name } : m)) }));
}

// ───────────────────────── 材质库（引用本地材质文件夹） ─────────────────────────

/** 读取材质库列表、访问权限，以及上次的扫描结果 */
export async function refreshLibraries(): Promise<void> {
  const store = getPlatform().libraries;
  const libraries = await store.list();
  const access: Record<string, boolean> = {};
  const scans = { ...getState().libraryScans };
  for (const lib of libraries) {
    access[lib.id] = await store.hasAccess(lib.id);
    scans[lib.id] ??= (await store.getCache<import('./materials/scan').ScanResult>(lib.id)) ?? undefined;
  }
  setState({ libraries, libraryAccess: access, libraryScans: scans });
}

export async function addLibrary(): Promise<string | null> {
  try {
    const lib = await getPlatform().libraries.add();
    if (!lib) return null;
    await refreshLibraries();
    toast('success', 'lib.added', { name: lib.name });
    void rescanLibrary(lib.id);
    return lib.id;
  } catch (err) {
    toast('error', 'lib.addFailed', { detail: errorDetail(err) });
    return null;
  }
}

/** 查找本机 KeyShot、SketchUp、Blender 等软件的材质文件夹（只有桌面版能做） */
export async function detectLibraries(): Promise<void> {
  const store = getPlatform().libraries;
  if (!store.detect) {
    setState({ detectedLibraries: 'web' });
    return;
  }
  setState({ detectedLibraries: 'searching' });
  try {
    setState({ detectedLibraries: await store.detect() });
  } catch (err) {
    setState({ detectedLibraries: [] });
    toast('error', 'lib.scanFailed', { detail: errorDetail(err) });
  }
}

export async function addDetectedLibrary(path: string, name: string): Promise<string | null> {
  const store = getPlatform().libraries;
  try {
    const lib = await store.addPath?.(path, name);
    if (!lib) {
      toast('info', 'lib.alreadyAdded');
      return null;
    }
    await refreshLibraries();
    toast('success', 'lib.added', { name: lib.name });
    void rescanLibrary(lib.id);
    return lib.id;
  } catch (err) {
    toast('error', 'lib.addFailed', { detail: errorDetail(err) });
    return null;
  }
}

export async function rescanLibrary(id: string): Promise<void> {
  const store = getPlatform().libraries;
  if (getState().libraryScanning[id] !== undefined) return;
  clearArchiveCache(id);
  viewer?.clearMaterialCaches(id);
  setState((s) => ({ libraryScanning: { ...s.libraryScanning, [id]: 0 } }));
  try {
    const files = await store.files(id);
    const result = await scanLibrary(id, files, (path) => store.read(id, path), (r) =>
      setState((s) => ({ libraryScanning: { ...s.libraryScanning, [id]: r } })),
    );
    await store.setCache(id, result);
    setState((s) => ({ libraryScans: { ...s.libraryScans, [id]: result } }));
  } catch (err) {
    toast('error', 'lib.scanFailed', { detail: errorDetail(err) });
  } finally {
    setState((s) => {
      const next = { ...s.libraryScanning };
      delete next[id];
      return { libraryScanning: next };
    });
  }
}

/** 网页版刷新后重新授权读取文件夹（必须由点击触发） */
export async function grantLibraryAccess(id: string): Promise<void> {
  const ok = await getPlatform().libraries.requestAccess(id);
  if (ok) {
    clearArchiveCache(id);
    viewer?.clearMaterialCaches(id);
  }
  setState((s) => ({ libraryAccess: { ...s.libraryAccess, [id]: ok } }));
  if (ok && !getState().libraryScans[id]) await rescanLibrary(id);
}

export async function removeLibrary(id: string): Promise<void> {
  clearArchiveCache(id);
  viewer?.clearMaterialCaches(id);
  await getPlatform().libraries.remove(id);
  setState((s) => {
    const scans = { ...s.libraryScans };
    delete scans[id];
    return { libraryScans: scans };
  });
  await refreshLibraries();
}

export async function renameLibrary(id: string, name: string): Promise<void> {
  await getPlatform().libraries.rename(id, name);
  await refreshLibraries();
}
