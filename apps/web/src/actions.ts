/**
 * 界面动作：连接 UI 状态（store）、3D 视口（Viewer）、解析器和平台层。
 * 组件只调用这里的函数，不直接碰 Viewer。
 */
import { clampAssemblySpeed, DEFAULT_CLIP, DEFAULT_DIMENSION_AUTO, DIMENSION_PRESETS, IDLE_ASSEMBLY_STATE, IDLE_MODEL_ANIMATION_STATE, optimizeLineArt, serializeShibaLensCadPayload, Viewer, type AssemblyConfig, type CalloutItem, type CalloutStyleConfig, type ClipState, type DimensionAutoConfig, type DimensionPreset, type DimensionStyle, type DimensionTool, type DisplayMode, type DrawingBackground, type DrawingTextHit, type GizmoHandle, type LineArt, type ExplodeMode, type Export3dOptions, type ExportQuality, type IllustrationSettings, type ManualExplodeTool, type MaterialDef, type PartGroup, type PartsReport, type ProjectedTileAnchor, type SceneCamera, type TileLabel, type ViewCube, type MeasureTool, type Projection, type RenderMode, type RenderSettings, type StandardView } from '@shibalens/core';
import { acceptExtensions, LoadError, loadFiles, loadUrl, pickMainFile, type LoadOptions, type LoadResult, type MeshQuality } from '@shibalens/loaders';
import { createLogger, getPlatform, type ShareInfo } from '@shibalens/platform';
import { clipboardAvailable, clipboardSupportsSvg, writeClipboard } from './export/clipboard';
import { bomCsv, bomPagesToPdf, renderBomPages, type BomPdfOptions, type RenderedBomPages } from './export/bom';
import { cadPayloadToDxf, lineArtToDxf } from './export/dxf';
import {
  compileFullBleedJpegPage,
  compileImagePdfPage,
  compileLineArtPdfPage,
  imageToPdf,
  lineArtToPdf,
  writeMultiPagePdf,
  type CompiledPdfPage,
  type ImagePdfOptions,
  type LineArtPdfOptions,
  type PdfPageMode,
  type PdfPartLabelItem,
} from './export/pdf';
import type { BomOverviewLabelMode, PdfExportPrefs, PdfLineConfig } from './export/pdfTemplate';
import {
  canvasToBlob,
  composeExportSheetCanvas,
  computeSheetOutputSize,
  presetMeta,
  printCanvasSheet,
  type CropRect,
  type ExportFramePreset,
  type ExportSheetBackground,
  type SheetHeaderConfig,
} from './export/sheet';
import { buildStaticPage, PLAYER_URL } from './export/page';
import { exportAssemblyBlob } from './export/animationExport';
import type { PlayerBookmark, PlayerFeatures } from './player/types';
import { lineArtToSvg } from './export/svg';
import { effectiveLineWidth, strokeWidthMap } from './export/lineStyle';
import { dimensionFormatter, formatLength, formatSize, groupLabel, materialName, measureFormatter, scaleOf } from './format';
import { navPreset, type ViewCommand } from './navigation';
import { readLibraryTexture, scanLibrary, clearArchiveCache } from './materials/scan';
import { exportPack, exportTemplate, PackError, parsePack } from './i18n';
import { reportModel } from './presence';
import { getShare } from './share';
import { DEFAULT_QUAD_VIEWS, getState, getT, IDLE_MANUAL_EXPLODE, setState, toast, useStore, type AssemblyPartItem, type AssemblyStepItem, type AssemblyUiSettings, type CameraBookmark, type SavedAssemblyPreset, type SavedAssemblyStepPreset } from './store';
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
  | { kind: 'material'; before: Map<number, MaterialDef | null>; after: Map<number, MaterialDef | null> }
  | { kind: 'transform'; before: Record<string, [number, number, number]>; after: Record<string, [number, number, number]> }
  | { kind: 'callouts'; before: CalloutItem[]; after: CalloutItem[] };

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
  if (viewer.getAssemblyState().active) viewer.stopAssembly();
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

function persistManualOffsetsForCurrentModel(offsets: Record<string, [number, number, number]>): void {
  const modelName = getState().model?.name;
  if (!modelName) return;
  setState((st) => {
    const next = { ...st.savedManualOffsets };
    if (Object.keys(offsets).length > 0) {
      next[modelName] = offsets;
      const keys = Object.keys(next);
      if (keys.length > 24) {
        for (const k of keys.slice(0, keys.length - 24)) delete next[k];
      }
    } else {
      delete next[modelName];
    }
    return { savedManualOffsets: next };
  });
}

function persistCalloutsForCurrentModel(list: CalloutItem[]): void {
  const modelName = getState().model?.name;
  if (!modelName) return;
  const serialized = list.map((c) => ({
    ...c,
    partId: undefined,
  }));
  setState((st) => {
    const next = { ...st.savedCallouts };
    if (serialized.length > 0) {
      next[modelName] = serialized;
      const keys = Object.keys(next);
      if (keys.length > 24) {
        for (const k of keys.slice(0, keys.length - 24)) delete next[k];
      }
    } else {
      delete next[modelName];
    }
    return { savedCallouts: next };
  });
}

function withTransformHistory(fn: () => void): void {
  if (!viewer) return;
  flushPendingMaterialEdit();
  const before = viewer.getManualOffsetsByPath();
  fn();
  const after = viewer.getManualOffsetsByPath();
  if (JSON.stringify(before) !== JSON.stringify(after)) {
    pushHistory({ kind: 'transform', before, after });
    persistManualOffsetsForCurrentModel(after);
  }
}

function withCalloutsHistory<T>(fn: () => T): T | undefined {
  if (!viewer) return undefined;
  flushPendingMaterialEdit();
  const before = viewer.getCallouts(false);
  const res = fn();
  const after = viewer.getCallouts(false);
  if (JSON.stringify(before) !== JSON.stringify(after)) {
    pushHistory({ kind: 'callouts', before, after });
    persistCalloutsForCurrentModel(after);
  }
  return res;
}

export function undo(): void {
  if (getState().cadEditMode) return cadUndo();
  flushPendingMaterialEdit();
  if (!viewer || !undoStack.length) return;
  const entry = undoStack.pop()!;
  redoStack.push(entry);
  if (entry.kind === 'visibility') {
    viewer.applyVisibilitySnapshot(entry.before);
  } else if (entry.kind === 'material') {
    viewer.applyMaterialSnapshot(entry.before);
  } else if (entry.kind === 'transform') {
    viewer.applyManualOffsetsByPath(entry.before);
    persistManualOffsetsForCurrentModel(entry.before);
  } else if (entry.kind === 'callouts') {
    viewer.setCallouts(entry.before);
    persistCalloutsForCurrentModel(entry.before);
  }
  syncHistoryFlags();
}

export function redo(): void {
  if (getState().cadEditMode) return cadRedo();
  flushPendingMaterialEdit();
  if (!viewer || !redoStack.length) return;
  const entry = redoStack.pop()!;
  undoStack.push(entry);
  if (entry.kind === 'visibility') {
    viewer.applyVisibilitySnapshot(entry.after);
  } else if (entry.kind === 'material') {
    viewer.applyMaterialSnapshot(entry.after);
  } else if (entry.kind === 'transform') {
    viewer.applyManualOffsetsByPath(entry.after);
    persistManualOffsetsForCurrentModel(entry.after);
  } else if (entry.kind === 'callouts') {
    viewer.setCallouts(entry.after);
    persistCalloutsForCurrentModel(entry.after);
  }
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
  v.setAssemblyLoop(s.assemblySettings.loop);
  v.setDimensionStyle(s.dimensionStyle);
  v.setDimensionAuto(s.dimensionAuto);
  v.setCalloutStyle(s.calloutStyle);
  v.setCalloutsVisible(s.calloutsVisible);
  // 材质库贴图：按引用从（引用的）文件夹或压缩包里读
  v.setTextureResolver((ref) => readLibraryTexture(ref, (lib, path) => getPlatform().libraries.read(lib, path)));

  const updateFormatter = () => {
    const st = getState();
    const unit = st.model?.unit ?? 'unknown';
    v.setMeasureFormatter(measureFormatter(unit, st.lang));
    v.setDimensionFormatter(dimensionFormatter(unit, st.lang, getT()));
    v.setGizmoDeltaFormatter((delta: [number, number, number], handle: GizmoHandle) => {
      if (handle === 'x' || handle === 'y' || handle === 'z') {
        const val = handle === 'x' ? delta[0] : handle === 'y' ? delta[1] : delta[2];
        const sign = val >= 0 ? '+' : '';
        return `${handle.toUpperCase()} ${sign}${formatLength(val, unit, st.lang)}`;
      }
      const dist = Math.hypot(delta[0], delta[1], delta[2]);
      return `Δ ${formatLength(dist, unit, st.lang)}`;
    });
  };

  const offs = [
    v.events.on('model', (info) => {
      // 换了模型：零件清单、装配动画和撤销栈作废，退出零件模式与剖切模式
      partsRequest++;
      cancelAssemblyExport();
      clearHistory();
      const freshAuto: DimensionAutoConfig = {
        ...DEFAULT_DIMENSION_AUTO,
        axisOffsets: { ...DEFAULT_DIMENSION_AUTO.axisOffsets },
      };
      const keepDimVisible = !!info && (getState().panels.dimension || getState().dimensionsVisible);
      v.setDimensionAuto(freshAuto);
      v.setDimensionTool(null);
      v.setDimensionsVisible(keepDimVisible);
      v.setCalloutTool(null);
      v.setActiveSceneViewId(null);
      const restoredCallouts = info && !info.flat ? (getState().savedCallouts[info.name] ?? []) : [];
      const restoredOffsets = info && !info.flat ? (getState().savedManualOffsets[info.name] ?? {}) : {};
      const hasRestoredManual = Object.keys(restoredOffsets).length > 0;
      if (info && !info.flat) {
        if (hasRestoredManual) {
          v.setExplodeMode('manual');
          v.applyManualOffsetsByPath(restoredOffsets);
        } else if (getState().explodeMode === 'manual') {
          v.setExplodeMode('manual');
        }
        if (restoredCallouts.length > 0) {
          v.setCallouts(restoredCallouts);
        }
      }
      v.setManualExplodeActive(!!info && !info.flat && getState().panels.explode && (hasRestoredManual || getState().explodeMode === 'manual'));
      setState((st) => ({
        model: info,
        stats: v.getStats(),
        selection: v.getSelection(),
        selections: v.getSelections(),
        explodeMode: hasRestoredManual ? 'manual' : st.explodeMode,
        manualExplode: info ? v.getManualExplodeState() : { ...IDLE_MANUAL_EXPLODE },
        activeBookmarkId: null,
        partsReport: null,
        partsAnalyzing: null,
        clip: { ...DEFAULT_CLIP },
        drawingSearchOpen: false,
        leftTab: !info || info.flat ? 'tree' : st.leftTab,
        animSubTab: info?.animations?.length ? 'model' : 'assembly',
        dimensionsVisible: keepDimVisible,
        dimensionAuto: freshAuto,
        dimensionTool: null,
        dimensionPending: 0,
        dimensionSelected: null,
        dimensions: v.getDimensions(),
        calloutTool: null,
        calloutPending: false,
        calloutSelected: null,
        calloutEditingId: null,
        callouts: v.getCallouts(false),
        exportStudioOpen: info ? st.exportStudioOpen : false,
        export3dOpen: info ? st.export3dOpen : false,
        exportPdfMode: info ? st.exportPdfMode : null,
        panels:
          st.panels.parts || st.panels.clip || (!info && st.panels.dimension)
            ? { ...st.panels, parts: false, clip: false, dimension: info ? st.panels.dimension : false }
            : st.panels,
      }));
      initAssemblyForModel(info);
      updateFormatter();
      // 点云模型默认切到着色背景（避免白纸模式看不清浅色扫描点）
      if (info?.pointCloud && getState().displayMode === 'illustration') setDisplayMode('shaded');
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
    v.events.on('selections', (ids) => setState({ selections: ids })),
    v.events.on('explode', (f) => setState({ explode: f })),
    v.events.on('manualExplode', (manualExplode) => setState({ manualExplode })),
    v.events.on('manualTransformCommit', ({ before, after }) => {
      pushHistory({ kind: 'transform', before, after });
      persistManualOffsetsForCurrentModel(after);
    }),
    v.events.on('measure', (list) => setState({ measurements: list })),
    v.events.on('measurePending', (n) => setState({ measurePending: n })),
    v.events.on('dimensions', (list) => setState({ dimensions: list })),
    v.events.on('dimensionPending', (n) => setState({ dimensionPending: n })),
    v.events.on('dimensionSelected', (id) => setState({ dimensionSelected: id })),
    v.events.on('dimensionAuto', (auto) => setState({ dimensionAuto: auto })),
    v.events.on('callouts', (list) => {
      setState({ callouts: list });
      persistCalloutsForCurrentModel(list);
    }),
    v.events.on('calloutSelected', (id) => setState({ calloutSelected: id })),
    v.events.on('calloutPending', (p) => setState({ calloutPending: p })),
    v.events.on('calloutEditRequest', (id) => {
      setPanel('dimension', true);
      setState({ annotationSubTab: 'callout', calloutSelected: id, calloutEditingId: id });
    }),
    v.events.on('material', () => setState((st) => ({ materialVersion: st.materialVersion + 1 }))),
    v.events.on('renderSamples', (n) => setState({ renderSamples: n })),
    v.events.on('renderMode', (m) => setState({ renderMode: m })),
    v.events.on('projection', (p) => setState({ projection: p })),
    v.events.on('drawing2dLock', (locked) => setState({ drawing2dLock: locked })),
    v.events.on('tile', (f) => setState({ tile: f })),
    v.events.on('assembly', (state) => {
      const settings = getState().assemblySettings;
      const anchor =
        state.active && state.activePartIds.length > 0 && settings.showText && settings.textStyle === 'callout'
          ? v.getPartsScreenAnchor(state.activePartIds)
          : null;
      setState({ assemblyState: state, assemblyAnchor: anchor });
    }),
    v.events.on('modelAnimation', (state) => setState({ modelAnim: state })),
    v.events.on('materialVariant', (idx) => setState({ materialVariant: idx })),
    v.events.on('camera', () => syncAssemblyAnchor()),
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
      renderer: viewer?.getRenderer(),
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
    viewer.setModel(
      result.root,
      {
        name: result.name,
        format: result.formatLabel,
        unit: result.unit,
        upAxis: result.upAxis,
        solid: result.solid,
        drawing: result.drawing,
        pointCloud: result.pointCloud,
      },
      {
        animations: result.animations,
        cameras: result.cameras,
        materialVariants: result.materialVariants,
      },
    );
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
  cancelAssemblyExport();
  if (getState().cadEditMode) void exitCadEditMode(false);
  viewer?.clearModel();
  setState({
    stats: null,
    explode: 0,
    drawingSearchOpen: false,
    leftTab: 'tree',
    assemblySteps: [],
    assemblyAnchor: null,
    modelAnim: { ...IDLE_MODEL_ANIMATION_STATE },
    materialVariant: null,
    export3dOpen: false,
  });
  document.title = 'ShibaLens';
}

// ───────────────────────── 视图 ─────────────────────────

export const DISPLAY_MODES: DisplayMode[] = ['illustration', 'shaded', 'shadedEdges', 'wireframe', 'hiddenLine', 'xray'];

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
  if (getState().explodeMode === 'manual') {
    viewer?.setExplodeMode('hierarchical');
    setState({ explodeMode: 'hierarchical' });
  }
  viewer?.setExplode(factor, animate);
  if (!animate) setState({ explode: factor });
}

export function setExplodeMode(mode: ExplodeMode): void {
  viewer?.setExplodeMode(mode);
  viewer?.setManualExplodeActive(getState().panels.explode && mode === 'manual');
  setState({ explodeMode: mode });
}

export function setManualExplodeTool(tool: ManualExplodeTool): void {
  viewer?.setManualExplodeTool(tool);
}

export function setManualExplodeTrails(enabled: boolean): void {
  viewer?.setManualExplodeTrails(enabled);
}

export function bakeAutoExplodeToManual(): void {
  if (!viewer) return;
  withTransformHistory(() => {
    viewer?.bakeAutoExplodeToManual();
    viewer?.setManualExplodeActive(getState().panels.explode);
  });
  setState({ explodeMode: 'manual', explode: 0 });
}

/** 按当前显示单位（如 mm / in）直接输入选中零件的绝对手动位移 */
export function setSelectedManualOffsetDisplay(displayVec: [number, number, number]): void {
  if (!viewer) return;
  const unit = getState().model?.unit ?? 'unknown';
  const invScale = 1 / (scaleOf(unit) || 1);
  withTransformHistory(() => {
    viewer?.setSelectedManualOffset([
      displayVec[0] * invScale,
      displayVec[1] * invScale,
      displayVec[2] * invScale,
    ]);
  });
}

/** 按当前显示单位沿指定坐标轴步进微调选中零件位移 */
export function nudgeSelectedManualOffsetDisplay(axis: 'x' | 'y' | 'z', deltaDisplay: number): void {
  if (!viewer || !Number.isFinite(deltaDisplay) || Math.abs(deltaDisplay) < 1e-9) return;
  const unit = getState().model?.unit ?? 'unknown';
  const d = deltaDisplay / (scaleOf(unit) || 1);
  withTransformHistory(() => {
    viewer?.nudgeSelectedManualOffset([axis === 'x' ? d : 0, axis === 'y' ? d : 0, axis === 'z' ? d : 0]);
  });
}

export function resetSelectedManualOffsets(): void {
  withTransformHistory(() => viewer?.resetSelectedManualOffsets());
}

export function resetAllManualOffsets(): void {
  withTransformHistory(() => viewer?.resetAllManualOffsets());
}

/** 一键选中与当前已选零件同规格（同一 PartGroup）的全部零件 */
export async function selectSameGroupParts(): Promise<void> {
  const st = getState();
  if (!viewer || !st.model || st.model.flat || !st.selections.length) return;
  const report = st.partsReport ?? (await ensurePartsReportForPdf());
  if (!report) return;
  const selSet = new Set<number>();
  for (const id of st.selections) selSet.add(id);
  // 也展开选中的父组件
  const matchedGroupIndices = new Set<number>();
  for (const g of report.groups) {
    if (g.ids.some((pid) => selSet.has(pid))) matchedGroupIndices.add(g.index);
  }
  const out = new Set<number>(st.selections);
  for (const gi of matchedGroupIndices) {
    for (const pid of report.groups[gi].ids) out.add(pid);
  }
  viewer.setSelections([...out]);
}

function isNarrow(): boolean {
  return window.innerWidth < 760;
}

export function togglePanel(panel: 'tree' | 'info' | 'explode' | 'measure' | 'dimension' | 'clip'): void {
  const { panels } = getState();
  // 零件清单占着左边：点模型树按钮就退出零件模式、回到模型树
  if (panel === 'tree' && panels.parts) {
    void setPartsMode(false);
    setPanel('tree', true);
    return;
  }
  setPanel(panel, !panels[panel]);
}

/** 爆炸图、测量、尺寸标注和剖切面板都在底部，同一时间只开一个；测量面板开着时处于测量模式 */
export function setPanel(panel: 'tree' | 'info' | 'explode' | 'measure' | 'dimension' | 'clip', open: boolean): void {
  const panels = { ...getState().panels, [panel]: open };
  if (open && panel === 'explode') {
    panels.measure = false;
    panels.dimension = false;
    panels.clip = false;
  }
  if (open && panel === 'measure') {
    panels.explode = false;
    panels.dimension = false;
    panels.clip = false;
  }
  if (open && panel === 'dimension') {
    panels.explode = false;
    panels.measure = false;
    panels.clip = false;
  }
  if (open && panel === 'clip') {
    panels.explode = false;
    panels.measure = false;
    panels.dimension = false;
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
  viewer?.setManualExplodeActive(panels.explode && getState().explodeMode === 'manual');
  if (open && panel === 'clip' && !getState().clip.enabled) setClip({ enabled: true });
  if (open && panel === 'dimension') {
    // 首次打开尺寸标注面板时（仅尺寸子标签）自动开启显示（默认已带长/宽/高）
    if (getState().annotationSubTab === 'dimension' && !getState().dimensionsVisible) setDimensionsVisible(true);
  } else if (!panels.dimension) {
    // 收起标注面板时退出手动取点模式，但保留画布上的尺寸线与引线标注方便导出/截图
    if (getState().dimensionTool) setDimensionTool(null);
    if (getState().calloutTool) setCalloutTool(null);
    setState({ calloutEditingId: null });
  }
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
  if (viewer.getAssemblyState().active) viewer.stopAssembly();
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

export function objectThumbnail(ids: number[], width = 128, height = 96): string {
  return viewer?.objectThumbnail(ids, width, height) ?? '';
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

export function exportBomPdf(): void {
  const report = getState().partsReport;
  if (!report || !viewer) return;
  openExportPdf('bom');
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

// ───────────────────────── 专业尺寸标注 ─────────────────────────

export function setDimensionsVisible(visible: boolean): void {
  viewer?.setDimensionsVisible(visible);
  if (!visible) {
    viewer?.setDimensionTool(null);
    setState({ dimensionsVisible: false, dimensionTool: null, dimensionPending: 0 });
  } else {
    setState({ dimensionsVisible: true, dimensions: viewer?.getDimensions() ?? getState().dimensions });
  }
}

export function setDimensionStyle(patch: Partial<DimensionStyle>): void {
  const next = { ...getState().dimensionStyle, ...patch };
  setState({ dimensionStyle: next });
  viewer?.setDimensionStyle(patch);
}

export function applyDimensionPreset(preset: DimensionPreset): void {
  const patch = DIMENSION_PRESETS[preset];
  setDimensionStyle({ ...patch, preset });
}

export function setDimensionAuto(patch: Partial<DimensionAutoConfig>): void {
  viewer?.setDimensionAuto(patch);
  setState((s) => ({
    dimensionAuto: viewer?.getDimensionAuto() ?? {
      ...s.dimensionAuto,
      ...patch,
      axisOffsets: patch.axisOffsets ? { ...s.dimensionAuto.axisOffsets, ...patch.axisOffsets } : s.dimensionAuto.axisOffsets,
    },
  }));
}

export function setDimensionTool(tool: DimensionTool | null): void {
  const next = getState().dimensionTool === tool ? null : tool;
  if (next && !getState().dimensionsVisible) {
    viewer?.setDimensionsVisible(true);
    setState({ dimensionsVisible: true });
  }
  viewer?.setDimensionTool(next);
  setState({ dimensionTool: next, dimensionPending: 0 });
}

export function updateDimension(id: string, patch: { label?: string; overrideText?: string; visible?: boolean; offset?: number }): void {
  viewer?.updateDimension(id, patch);
}

export function removeDimension(id: string): void {
  viewer?.removeDimension(id);
}

export function clearManualDimensions(): void {
  viewer?.clearManualDimensions();
}

export function resetAutoDimensionOffsets(): void {
  viewer?.resetAutoDimensionOffsets();
}

export function selectDimension(id: string | null): void {
  viewer?.selectDimension(id);
}

export function confirmDimensionPlacement(): boolean {
  return viewer?.confirmDimensionPlacement() ?? false;
}

// ───────────────────────── 三维引线标注与一键零件编号 ─────────────────────────

export function setAnnotationSubTab(tab: 'dimension' | 'callout'): void {
  if (tab === 'callout') {
    if (getState().dimensionTool) setDimensionTool(null);
    if (!getState().calloutsVisible) setCalloutsVisible(true);
  } else {
    if (getState().calloutTool) setCalloutTool(null);
    if (!getState().dimensionsVisible) setDimensionsVisible(true);
  }
  setState({ annotationSubTab: tab });
}

/** 从爆炸面板或快捷入口一键跳到「引线与零件细节」标注面板 */
export function openCalloutPanel(startTool?: 'point' | 'note'): void {
  setState({ annotationSubTab: 'callout' });
  setPanel('dimension', true);
  if (!getState().calloutsVisible) setCalloutsVisible(true);
  if (startTool) setCalloutTool(startTool);
}

export function setCalloutsVisible(visible: boolean): void {
  viewer?.setCalloutsVisible(visible);
  if (!visible && getState().calloutTool) {
    viewer?.setCalloutTool(null);
    setState({ calloutsVisible: false, calloutTool: null, calloutPending: false });
  } else {
    setState({ calloutsVisible: visible });
  }
}

export function setCalloutStyle(patch: Partial<CalloutStyleConfig>): void {
  const next = { ...getState().calloutStyle, ...patch };
  setState({ calloutStyle: next });
  viewer?.setCalloutStyle(patch);
}

export function setCalloutTool(tool: 'point' | 'note' | null): void {
  const next = getState().calloutTool === tool ? null : tool;
  if (next) {
    if (getState().dimensionTool) setDimensionTool(null);
    if (!getState().calloutsVisible) {
      viewer?.setCalloutsVisible(true);
      setState({ calloutsVisible: true });
    }
  }
  viewer?.setCalloutTool(next);
  setState({ calloutTool: next, calloutPending: false });
}

export function updateCallout(id: string, patch: Partial<Omit<CalloutItem, 'id'>>): void {
  withCalloutsHistory(() => viewer?.updateCallout(id, patch));
}

export function removeCallout(id: string): void {
  withCalloutsHistory(() => viewer?.removeCallout(id));
  if (getState().calloutEditingId === id) setState({ calloutEditingId: null });
}

export function clearActiveViewCallouts(): void {
  withCalloutsHistory(() => viewer?.clearActiveViewCallouts());
  setState({ calloutEditingId: null });
}

export function clearActiveViewAutoPartLabels(): number {
  return withCalloutsHistory(() => viewer?.clearActiveViewPartCallouts() ?? 0) ?? 0;
}

/** 一键开关当前视图的默认图层名（或指定来源）批量标签：已显示时点击即隐藏清除，未显示时秒级生成 */
export async function toggleAutoLayerCallouts(options?: {
  source?: 'layer' | 'name' | 'code';
  showLeader?: boolean;
}): Promise<void> {
  if (!viewer || !getState().model || getState().model?.flat) return;
  const st = getState();
  const activeBmId = st.activeBookmarkId;
  const hasActivePartLabels =
    st.calloutsVisible &&
    st.callouts.some((c) => {
      if (c.kind !== 'part' || !c.visible) return false;
      if (!c.viewId || c.viewId === '*' || !activeBmId) return true;
      return c.viewId === activeBmId;
    });

  if (hasActivePartLabels) {
    clearActiveViewAutoPartLabels();
    return;
  }

  await generateAutoPartCodes({
    source: options?.source ?? 'layer',
    scope: 'all',
    dedupe: 'each',
    showLeader: options?.showLeader ?? false,
  });
}

export function selectCallout(id: string | null): void {
  viewer?.selectCallout(id);
}

export function setCalloutEditingId(id: string | null): void {
  setState({ calloutEditingId: id });
  if (id) viewer?.selectCallout(id);
}

export function confirmCalloutPlacement(): boolean {
  const t = getT();
  const before = viewer?.getCallouts(false) ?? [];
  const ok = viewer?.confirmCalloutPlacement(t('tree.unnamedPart')) ?? false;
  if (ok && viewer) {
    const after = viewer.getCallouts(false);
    pushHistory({ kind: 'callouts', before, after });
    persistCalloutsForCurrentModel(after);
  }
  return ok;
}

export function alignCalloutsToColumns(): void {
  const count = withCalloutsHistory(() => viewer?.alignCalloutsToColumns() ?? 0) ?? 0;
  if (count > 0) toast('success', 'callout.alignedDone', { count });
}

export async function generateAutoPartCodes(options: {
  source?: 'layer' | 'name' | 'code';
  scope: 'all' | 'selected';
  dedupe: 'each' | 'group';
  showLeader: boolean;
  includeName?: boolean;
  useInstanceCode?: boolean;
}): Promise<void> {
  if (!viewer || !getState().model || getState().model?.flat) return;
  const source = options.source ?? 'layer';
  if (source === 'code' && !getState().partsReport) {
    await ensurePartsReportForPdf();
  }
  const t = getT();
  const report = getState().partsReport;
  const before = viewer.getCallouts(false);
  const count = await viewer.generatePartCodeCallouts({
    ...options,
    source,
    color: getState().calloutStyle.color !== 'auto' ? getState().calloutStyle.color : undefined,
    resolveGroupName: (gi) => (report?.groups[gi] ? groupLabel(report.groups[gi], t) : ''),
  });
  if (count > 0) {
    const after = viewer.getCallouts(false);
    pushHistory({ kind: 'callouts', before, after });
    persistCalloutsForCurrentModel(after);
    toast('success', 'callout.autoCodeDone', { count });
  } else {
    toast('info', 'callout.autoCodeEmpty');
  }
}

/** 读取某条引线所绑定零件的默认图层名、物件名称、尺寸、材质、同规格数量与可选 BOM 编号，供编辑面板一键点击填入 */
export function getCalloutPartTokens(item: CalloutItem): {
  layer?: string;
  name?: string;
  code?: string;
  size?: string;
  material?: string;
  qty?: number;
} | null {
  if (!viewer || !getState().model) return null;
  const st = getState();
  const t = getT();
  let pid = item.partId;
  if (pid === undefined && item.partPath) {
    pid = viewer.findObjectByPath(item.partPath) ?? undefined;
  }
  if (pid === undefined) return null;
  const hints = viewer.getPartLabelHints(pid);
  const info = viewer.getObjectInfo(pid);
  const report = st.partsReport;
  if (report) {
    const pEntry = report.parts.find((p) => p.id === pid);
    if (pEntry) {
      const grp = report.groups[pEntry.group];
      const resolvedName = hints?.objectName || pEntry.name || (grp ? groupLabel(grp, t) : info?.name);
      return {
        layer: hints?.layer,
        name: resolvedName && resolvedName !== hints?.layer ? resolvedName : undefined,
        code: grp?.code ?? pEntry.code,
        size: grp ? formatSize(grp.size, st.model!.unit, st.lang) : info ? formatSize(info.size, st.model!.unit, st.lang) : undefined,
        material: grp?.materials.length ? grp.materials.map((m) => materialName(m, t)).join(' / ') : info?.materials.join(' / '),
        qty: grp?.ids.length,
      };
    }
  }
  if (!info && !hints) return null;
  return {
    layer: hints?.layer,
    name: hints?.objectName && hints.objectName !== hints?.layer ? hints.objectName : info?.name && info.name !== hints?.layer ? info.name : undefined,
    size: info ? formatSize(info.size, st.model!.unit, st.lang) : undefined,
    material: info?.materials.length ? info.materials.map((m) => materialName(m, t)).join(' / ') : undefined,
  };
}

/** Esc：先关闭文字搜索或取消正在进行的测量/尺寸标注/引线标注，没有的话取消选中 */
export function escape(): void {
  if (getState().updateDialogOpen) {
    if (getState().update.state !== 'installing') setState({ updateDialogOpen: false });
    return;
  }
  if (getState().cadEditMode) return cadEscape();
  if (getState().exportPdfMode !== null) {
    setState({ exportPdfMode: null });
    return;
  }
  if (getState().exportStudioOpen) {
    setState({ exportStudioOpen: false });
    return;
  }
  if (getState().drawingSearchOpen) {
    setState({ drawingSearchOpen: false });
    return;
  }
  if (getState().calloutEditingId) {
    setState({ calloutEditingId: null });
    return;
  }
  if (viewer?.cancelCallout()) {
    setState({ calloutTool: viewer.getCalloutTool() });
    return;
  }
  if (viewer?.cancelDimension()) {
    setState({ dimensionTool: viewer.getDimensionTool() });
    return;
  }
  if (viewer?.cancelMeasure()) return;
  viewer?.select(null);
}

// ───────────────────────── 选择 & 可见性 ─────────────────────────

export function select(id: number | null): void {
  viewer?.select(id);
}

export function setSelections(ids: number[]): void {
  viewer?.setSelections(ids);
}

export function toggleSelect(id: number): void {
  viewer?.toggleSelection(id);
}

export function selectAllVisibleParts(): void {
  viewer?.selectAllVisibleParts();
}

export function focusObject(id: number): void {
  viewer?.fitObject(id);
}

export function focusObjects(ids: number[]): void {
  if (!ids.length) return;
  if (ids.length === 1) viewer?.fitObject(ids[0]);
  else viewer?.fitObjects(ids);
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
  const ids = getState().selections;
  if (!ids.length) return;
  withVisibilityHistory(() => {
    viewer?.setVisibleMany(ids, false);
    viewer?.select(null);
  });
}

export function isolateSelected(): void {
  const ids = getState().selections;
  if (!ids.length) return;
  withVisibilityHistory(() => {
    viewer?.isolateMany(ids);
    focusObjects(ids);
  });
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

async function copyTextToClipboard(text: string): Promise<void> {
  if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return;
    } catch {
      /* 尝试 execCommand 兜底（非 https 局域网访问或部分 WebView） */
    }
  }
  const ta = document.createElement('textarea');
  ta.value = text;
  ta.setAttribute('readonly', '');
  ta.style.position = 'fixed';
  ta.style.left = '-9999px';
  ta.style.opacity = '0';
  document.body.appendChild(ta);
  ta.select();
  const ok = document.execCommand('copy');
  ta.remove();
  if (!ok) throw new Error('Clipboard write unavailable');
}

/**
 * 复制 1:1 真实尺寸二维零件轮廓到系统剪贴板，可在 AutoCAD 的 ShibaCAD 插件中直接粘贴（SV / R_PASTE_SHIBALENS）。
 */
export async function copyToShibaCad(scope: 'selected' | 'all' | 'group' = 'selected', groupIndex?: number): Promise<void> {
  const s = getState();
  if (!viewer || !s.model || s.model.flat) return;
  try {
    const resolvedScope = scope === 'selected' && s.selection === null && s.panels.parts ? 'all' : scope;
    const payload = await viewer.extractPartsForCad({
      scope: resolvedScope,
      stacked: s.tileStack,
      groupIndex,
    });
    if (!payload || !payload.parts.length) {
      toast('info', 'export.cadNoPart');
      return;
    }
    const text = serializeShibaLensCadPayload(payload);
    await copyTextToClipboard(text);
    const totalQty = payload.parts.reduce((acc, p) => acc + Math.max(1, p.qty), 0);
    if (payload.parts.length === 1) {
      const p = payload.parts[0];
      const title = [p.code, p.name].filter(Boolean).join(' ').trim();
      toast('success', 'export.cadCopiedOne', {
        name: title || s.model.name,
        size: `${p.length}×${p.width}×${p.thickness}`,
        qty: totalQty,
      });
    } else {
      toast('success', 'export.cadCopiedMany', { kinds: payload.parts.length, count: totalQty });
    }
  } catch (err) {
    toast('error', 'export.copyFailed', { detail: errorDetail(err) });
  }
}

/** 导出 1:1 真实尺寸板件展开 DXF（外框、通孔、盲孔、挖槽分图层，可直接用于 AutoCAD / CNC 排料） */
export async function exportPartsDxf(scope: 'selected' | 'all' | 'group' = 'all', groupIndex?: number): Promise<void> {
  const s = getState();
  if (!viewer || !s.model || s.model.flat) return;
  try {
    const payload = await viewer.extractPartsForCad({
      scope,
      stacked: s.tileStack,
      groupIndex,
    });
    if (!payload || !payload.parts.length) {
      toast('info', 'export.cadNoPart');
      return;
    }
    const dxf = cadPayloadToDxf(payload);
    const suffix = scope === 'all' ? '-parts' : `-${payload.parts[0].code ?? 'part'}`;
    const fileName = `${exportName()}${suffix}.dxf`;
    await getPlatform().saveFile(fileName, new Blob([dxf], { type: 'application/dxf' }));
    toast('success', 'export.saved', { name: fileName });
  } catch (err) {
    toast('error', 'export.failed', { detail: errorDetail(err) });
  }
}

/** 导出当前三维视角的二维矢量线稿 DXF */
export async function exportViewDxf(): Promise<void> {
  try {
    const art = currentLineArt();
    if (!art) return;
    const dxf = lineArtToDxf(art);
    const fileName = `${exportName()}.dxf`;
    await getPlatform().saveFile(fileName, new Blob([dxf], { type: 'application/dxf' }));
    toast('success', 'export.saved', { name: fileName });
  } catch (err) {
    toast('error', 'export.failed', { detail: errorDetail(err) });
  }
}

export function setExportStudioOpen(open: boolean): void {
  if (open && !getState().model) return;
  if (open) {
    // 打开框选出图时关闭底部冲突面板，保留画布上的尺寸标注以便一起出图
    const p = getState().panels;
    if (p.explode || p.clip || p.measure || p.dimension) {
      setState({
        panels: { ...p, explode: false, clip: false, measure: false, dimension: false },
        exportStudioOpen: true,
      });
      viewer?.setMeasureTool(null);
      if (getState().dimensionTool) setDimensionTool(null);
      return;
    }
  }
  setState({ exportStudioOpen: open });
}

export interface ExportSheetRequest {
  crop: CropRect;
  preset: ExportFramePreset;
  scale: 1 | 2 | 3;
  customWidth: number;
  customHeight: number;
  background: ExportSheetBackground;
  header: SheetHeaderConfig;
  quadLabels?: string[];
}

function renderExportSheetCanvas(req: ExportSheetRequest, forceOpaque = false): HTMLCanvasElement {
  if (!viewer) throw new Error('Viewer not ready');
  const stage = viewer.getCaptureStageRect();
  const cropCssW = Math.max(8, req.crop.w * stage.width);
  const cropCssH = Math.max(8, req.crop.h * stage.height);
  const { width: outWidth, height: outHeight } = computeSheetOutputSize({
    preset: req.preset,
    cropCssW,
    cropCssH,
    scale: req.scale,
    customWidth: req.customWidth,
    customHeight: req.customHeight,
    dpr: window.devicePixelRatio || 1,
  });

  const effectiveBg: ExportSheetBackground = forceOpaque && req.background === 'transparent' ? 'white' : req.background;
  const transparent = effectiveBg === 'transparent';
  const themeBg = viewer.getEffectiveBackgroundColor();
  const canvasBg = effectiveBg === 'white' ? '#ffffff' : themeBg;

  const content = viewer.captureRegionCanvas({
    crop: req.crop,
    targetWidth: outWidth,
    targetHeight: outHeight,
    transparent,
    background: transparent ? undefined : canvasBg,
    quadLabels: req.quadLabels,
  });

  return composeExportSheetCanvas({
    content,
    outWidth,
    outHeight,
    background: effectiveBg,
    themeBackgroundColor: themeBg,
    header: req.header,
  });
}

export function copyExportSheetPng(req: ExportSheetRequest): void {
  if (!viewer || !getState().model) return;
  const pngPromise = Promise.resolve().then(() => canvasToBlob(renderExportSheetCanvas(req, false), 'image/png'));
  if (!clipboardAvailable()) {
    void pngPromise.then((b) => getPlatform().saveFile(`${exportName()}.png`, b));
    toast('info', 'export.clipboardFallback');
    return;
  }
  writeClipboard({ 'image/png': pngPromise }).then(
    () => toast('success', 'export.sheetCopied'),
    async (err) => {
      await getPlatform().saveFile(`${exportName()}.png`, await pngPromise);
      toast('info', 'export.copyFallback', { detail: errorDetail(err) });
    },
  );
}

export async function saveExportSheetPng(req: ExportSheetRequest): Promise<void> {
  if (!viewer || !getState().model) return;
  try {
    const canvas = renderExportSheetCanvas(req, false);
    const blob = await canvasToBlob(canvas, 'image/png');
    const name = `${exportName()}.png`;
    await getPlatform().saveFile(name, blob);
    toast('success', 'export.saved', { name });
  } catch (err) {
    toast('error', 'export.failed', { detail: errorDetail(err) });
  }
}

export async function saveExportSheetPdf(req: ExportSheetRequest): Promise<void> {
  if (!viewer || !getState().model) return;
  try {
    const canvas = renderExportSheetCanvas(req, true);
    const jpeg = await canvasToBlob(canvas, 'image/jpeg', 0.95);
    const pageMode: PdfPageMode = presetMeta(req.preset).pdfPageMode;
    const title = req.header.showTitle && req.header.title.trim() ? req.header.title.trim() : exportName();
    const pdf = await imageToPdf(jpeg, title, { pageMode, margin: 0 });
    const name = `${exportName()}.pdf`;
    await getPlatform().saveFile(name, pdf);
    toast('success', 'export.saved', { name });
  } catch (err) {
    toast('error', 'export.failed', { detail: errorDetail(err) });
  }
}

export async function printExportSheet(req: ExportSheetRequest): Promise<void> {
  if (!viewer || !getState().model) return;
  try {
    const canvas = renderExportSheetCanvas(req, true);
    const meta = presetMeta(req.preset);
    const orientation =
      meta.printOrientation !== 'auto'
        ? meta.printOrientation
        : canvas.width >= canvas.height
          ? 'landscape'
          : 'portrait';
    const title = req.header.showTitle && req.header.title.trim() ? req.header.title.trim() : exportName();
    await printCanvasSheet(canvas, orientation, title);
  } catch (err) {
    toast('error', 'export.printFailed', { detail: errorDetail(err) });
  }
}

/** 打开 PDF 实时预览与配置工作室（支持视图/线稿 PDF 与零件清单 PDF，可在窗口内随时切换） */
export function openExportPdf(mode: 'view' | 'bom'): void {
  const s = getState();
  if (!viewer || !s.model) return;
  if (mode === 'bom' && s.model.flat) return;
  setState({ exportPdfMode: mode });
  if (mode === 'bom' && !s.partsReport) {
    void ensurePartsReportForPdf();
  }
}

/** 在 PDF 预览窗口内切换到零件清单时按需分析零件（无需先退出去点左侧零件清单） */
export async function ensurePartsReportForPdf(): Promise<PartsReport | null> {
  const s = getState();
  if (!viewer || !s.model || s.model.flat) return null;
  if (s.partsReport) return s.partsReport;
  setState({ partsAnalyzing: 0 });
  try {
    const report = await viewer.getPartsReport((ratio) => setState({ partsAnalyzing: ratio }));
    setState({ partsReport: report, partsAnalyzing: null });
    return report;
  } catch (err) {
    setState({ partsAnalyzing: null });
    toast('error', 'parts.failed', { detail: errorDetail(err) });
    return null;
  }
}

export function closeExportPdf(): void {
  setState({ exportPdfMode: null });
}

export function setPdfPrefs(patch: Partial<PdfExportPrefs>): void {
  setState((s) => ({ pdfPrefs: { ...s.pdfPrefs, ...patch } }));
}

/** 菜单入口：打开视图/线稿 PDF 预览工作室 */
export function exportPdf(): void {
  openExportPdf('view');
}

/** 提取原始三维矢量线稿（传入目标纸张内容区宽高比，彻底消除视口比例不一致导致的画面裁切） */
export function extractRawLineArtForPdf(aspect?: number): LineArt | null {
  if (!viewer || !getState().model) return null;
  return viewer.exportLineArt({ tangentEdges: true, aspect });
}

/** 生成平铺视图下叠加在 PDF 矢量/图像页上的零件标注（编号 / 名称 / 尺寸 / 数量） */
export function getViewPartLabelsForPdf(labelMode: BomOverviewLabelMode, aspect?: number): PdfPartLabelItem[] {
  const s = getState();
  if (labelMode === 'none' || !viewer || !s.model || s.model.flat || s.tile <= 0.5 || !s.partsReport) return [];
  const anchors = viewer.getTileOverviewAnchors(aspect);
  if (!anchors.length) return [];
  const t = getT();
  const report = s.partsReport;
  const partById = new Map(report.parts.map((p) => [p.id, p]));
  const items: PdfPartLabelItem[] = [];
  for (const a of anchors) {
    const g = report.groups[a.group];
    if (!g) continue;
    const part = partById.get(a.id);
    const code = a.stacked ? g.code : (part?.code ?? g.code);
    const rawName = a.stacked ? groupLabel(g, t) : (part?.name || groupLabel(g, t));
    const countSuffix = a.stacked && g.ids.length > 1 ? ` ×${g.ids.length}` : '';
    const title = labelMode === 'code' ? `${code}${countSuffix}` : `${code} ${rawName}${countSuffix}`;
    const detail = labelMode === 'codeNameSize' ? formatSize(g.size, s.model.unit, s.lang) : undefined;
    items.push({ x: a.x, y: a.y, title, detail });
  }
  return items;
}

/** 按 PDF 预览设置优化线稿：精准模式零误吞，统一线宽模式自动拼接轮廓与折边为连续路径 */
export function optimizeLineArtForPdf(raw: LineArt, lineCfg: PdfLineConfig): LineArt {
  const factor = SIMPLIFY_STROKE_FACTOR[lineCfg.simplify];
  const baseCss = Math.max(0.45, (lineCfg.weightMode === 'uniform' ? lineCfg.lineWidthPt : lineCfg.silhouetteWidthPt) * 1.35);
  const lw = effectiveLineWidth(baseCss, raw.views.length);
  const strokeWidths =
    lineCfg.weightMode === 'uniform'
      ? { silhouette: lw, crease: lw, line: lw, tangent: lw * lineCfg.tangentWidthRatio }
      : strokeWidthMap(lw);
  const merge = factor > 0 ? lw * factor * 0.42 : 0;
  const minLength = factor <= 0 ? 0.25 : Math.max(0.45, strokeWidths.crease * factor * 0.9, lw * 0.35);
  return optimizeLineArt(raw, {
    mergeDistance: merge,
    minLength,
    strokeWidths,
    strokeMergeFactor: factor,
    unifyOutlines: lineCfg.weightMode === 'uniform',
  });
}

/** 截取当前视口白底高清图，供栅格 PDF 预览与导出（传入目标纸张宽高比防止裁切） */
export async function captureRasterForPdf(aspect?: number): Promise<{ blob: Blob; width: number; height: number } | null> {
  if (!viewer || !getState().model) return null;
  const blob = await viewer.captureImage({ scale: 2, background: '#ffffff', type: 'image/jpeg', aspect });
  const bmp = await createImageBitmap(blob);
  const width = bmp.width;
  const height = bmp.height;
  bmp.close();
  return { blob, width, height };
}

/** 截取零件平铺总览图及每个零件/分组的屏幕锚点，供 BOM PDF 叠加可选零件名称与编号 */
export async function captureBomOverviewForPdf(aspect?: number): Promise<{ blob: Blob | null; anchors: ProjectedTileAnchor[] }> {
  if (!viewer || !getState().model) return { blob: null, anchors: [] };
  if (getState().tile <= 0.5) return { blob: null, anchors: [] };
  const anchors = viewer.getTileOverviewAnchors(aspect);
  const blob = await viewer.captureImage({ scale: 2, background: '#ffffff', type: 'image/jpeg', aspect });
  return { blob, anchors };
}

/** 渲染 BOM PDF 页面画布（供多页预览或最终导出） */
export async function buildBomPdfPages(
  options: Omit<BomPdfOptions, 't' | 'lang' | 'unit' | 'name' | 'thumbnail'> & { title?: string },
): Promise<RenderedBomPages | null> {
  const report = getState().partsReport;
  if (!report || !viewer) return null;
  const ctx = bomContext();
  return renderBomPages(report, {
    ...ctx,
    name: options.title?.trim() || ctx.name,
    overview: options.overview,
    overviewAnchors: options.overviewAnchors,
    page: options.page,
    frame: options.frame,
    frameLabels: options.frameLabels,
    bom: options.bom,
    renderScale: options.renderScale,
    thumbnail: (g) => partThumbnail(g, 160, 120),
  });
}

export { compileFullBleedJpegPage, compileImagePdfPage, compileLineArtPdfPage, type CompiledPdfPage };

/** 保存多角度多页面混合（矢量线稿 + 高清渲染图 + BOM 零件清单）单文件 PDF 图册 */
export async function saveCompiledBookletPdf(
  pages: CompiledPdfPage[],
  fileBase: string,
  docTitle?: string,
): Promise<void> {
  try {
    const title = docTitle?.trim() || fileBase;
    const pdf = writeMultiPagePdf(pages, title);
    const name = `${fileBase}.pdf`;
    await getPlatform().saveFile(name, pdf);
    toast('success', 'export.saved', { name });
  } catch (err) {
    toast('error', 'export.failed', { detail: errorDetail(err) });
  }
}

/** 保存矢量线稿 PDF */
export async function saveVectorLineArtPdf(art: LineArt, lineWidth: number, fileBase: string, options: LineArtPdfOptions): Promise<void> {
  try {
    const title = options.frame?.enabled && options.frame.productName.trim() ? options.frame.productName.trim() : fileBase;
    const pdf = lineArtToPdf(art, lineWidth, title, options);
    const name = `${fileBase}.pdf`;
    await getPlatform().saveFile(name, pdf);
    toast('success', 'export.saved', { name });
  } catch (err) {
    toast('error', 'export.failed', { detail: errorDetail(err) });
  }
}

/** 保存高清图像 PDF */
export async function saveRasterImagePdf(jpeg: Blob, fileBase: string, options: ImagePdfOptions): Promise<void> {
  try {
    const title = options.frame?.enabled && options.frame.productName.trim() ? options.frame.productName.trim() : fileBase;
    const pdf = await imageToPdf(jpeg, title, options);
    const name = `${fileBase}.pdf`;
    await getPlatform().saveFile(name, pdf);
    toast('success', 'export.saved', { name });
  } catch (err) {
    toast('error', 'export.failed', { detail: errorDetail(err) });
  }
}

/** 保存多页零件清单 PDF */
export async function saveBomPdfFromOptions(
  options: Omit<BomPdfOptions, 't' | 'lang' | 'unit' | 'name' | 'thumbnail'> & { title?: string },
  fileBase: string,
): Promise<void> {
  try {
    const rendered = await buildBomPdfPages({ ...options, renderScale: 2.5 });
    if (!rendered) return;
    const docTitle = options.frame?.enabled && options.frame.productName.trim() ? options.frame.productName.trim() : fileBase;
    const pdf = await bomPagesToPdf(rendered, `${docTitle} · ${getT()('bom.title')}`);
    const name = `${fileBase}-BOM.pdf`;
    await getPlatform().saveFile(name, pdf);
    toast('success', 'export.saved', { name });
  } catch (err) {
    toast('error', 'export.failed', { detail: errorDetail(err) });
  }
}

/** PDF 预览里直接调整视角（无动画，立即生效） */
export function adjustPdfCamera(op: { rotate?: [number, number]; truck?: [number, number]; dolly?: number }): void {
  viewer?.adjustCamera(op);
}

/** PDF 预览里切换到标准视图（无动画，立即按纸张比例居中适应，零裁切） */
export function setPdfStandardView(view: StandardView, aspect?: number): void {
  if (!viewer) return;
  viewer.setView(view, false, aspect);
  viewer.settleCamera();
}

/** PDF 预览里切换投影方式 */
export function setPdfProjection(p: Projection): void {
  if (!viewer) return;
  setProjection(p);
  viewer.settleCamera();
}

/** PDF 预览里让模型按纸张比例精确居中适应 */
export function fitPdfView(aspect?: number): void {
  if (!viewer) return;
  viewer.fitForAspect(aspect, false);
  viewer.settleCamera();
}

/** PDF 预览里切换单视图 / 四视图 */
export function setPdfLayout(next: 'single' | 'quad'): void {
  if (getState().layout === next) return;
  setLayout(next);
}

/** PDF 预览里应用已保存的场景视图页 / 视角书签（完整恢复该页的手动爆炸、显隐、剖切与专属引线标注） */
export function applyPdfBookmark(bookmark: CameraBookmark): void {
  applySceneViewSnapshot(bookmark, false);
}

/** 主视口 CSS 尺寸（用来把纸面上的拖动距离换算成视口像素） */
export function getPdfViewportSize(): { width: number; height: number } {
  return viewer?.getViewportSize() ?? { width: 1, height: 1 };
}

/** 调视角时的低清实时快照（拖动过程中先显示，松开后再生成精确矢量预览） */
export async function captureLivePdfPreview(aspect?: number): Promise<{ blob: Blob; width: number; height: number } | null> {
  if (!viewer || !getState().model) return null;
  const blob = await viewer.captureImage({ scale: 0.75, background: '#ffffff', type: 'image/jpeg', aspect });
  const bmp = await createImageBitmap(blob);
  const res = { blob, width: bmp.width, height: bmp.height };
  bmp.close();
  return res;
}

/** 读取当前视口标准视图方向（用于自动填入 PDF 图框的视图栏） */
export function getCurrentViewKindForPdf(): StandardView | 'custom' {
  return viewer?.getCurrentViewKind() ?? 'iso';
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
      v.exportGlb({ resetExplode: !v.hasManualOffsets(), quality }),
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
      explodeMode: v.getExplodeMode() === 'manual' ? 'hierarchical' : v.getExplodeMode(),
      initialExplode: v.getExplodeMode() === 'manual' ? 0 : v.getExplode(),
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

// ───────────────────────── 场景视图页 / 视角书签 & 工程文件导入导出 ─────────────────────────

/** 捕获当前完整场景状态为视图页快照（含相机、单/四视图、显示风格、自动与手动爆炸位移、隐藏零件、剖切与标注开关） */
export function captureCurrentSceneViewSnapshot(
  name: string,
  existingId?: string,
  notes?: string,
): CameraBookmark | null {
  if (!viewer) return null;
  const st = getState();
  const id = existingId || Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
  return {
    id,
    name,
    notes,
    camera: viewer.getCameraState(),
    layout: st.layout,
    quadViews: [...st.quadViews],
    displayMode: st.displayMode,
    explodeMode: viewer.getExplodeMode(),
    explodeFactor: viewer.getExplode(),
    manualOffsets: viewer.getManualOffsetsByPath(),
    hiddenPaths: viewer.getHiddenObjectPaths(),
    clip: viewer.getClip(),
    dimensionsVisible: st.dimensionsVisible,
    dimensionAuto: viewer.getDimensionAuto(),
    calloutsVisible: st.calloutsVisible,
    thumbnail: viewer.thumbnail(220),
  };
}

/** 恢复一张场景视图页快照（animate = false 时立即同步到位，供多页 PDF 连续逐页渲染出图） */
export function applySceneViewSnapshot(bookmark: CameraBookmark, animate = true): void {
  if (!viewer) return;
  if (bookmark.layout && bookmark.layout !== getState().layout) {
    setLayout(bookmark.layout);
  }
  if (bookmark.quadViews && bookmark.quadViews.length === 3) {
    setState({ quadViews: [...bookmark.quadViews] });
    viewer.setAuxViewDirections(bookmark.quadViews);
  }
  if (bookmark.displayMode && bookmark.displayMode !== viewer.getDisplayMode()) {
    setDisplayMode(bookmark.displayMode);
  }
  if (bookmark.hiddenPaths !== undefined) {
    viewer.applyHiddenObjectPaths(bookmark.hiddenPaths);
  }
  if (bookmark.clip) {
    setClip(bookmark.clip);
  }
  if (bookmark.explodeMode !== undefined) {
    viewer.setExplodeMode(bookmark.explodeMode);
    setState({ explodeMode: bookmark.explodeMode });
    viewer.setManualExplodeActive(getState().panels.explode && bookmark.explodeMode === 'manual');
  }
  if (bookmark.manualOffsets !== undefined) {
    viewer.applyManualOffsetsByPath(bookmark.manualOffsets);
    persistManualOffsetsForCurrentModel(bookmark.manualOffsets);
  }
  if (bookmark.explodeFactor !== undefined) {
    viewer.setExplode(bookmark.explodeFactor, false);
    setState({ explode: bookmark.explodeFactor });
  }
  if (bookmark.dimensionAuto) {
    setDimensionAuto(bookmark.dimensionAuto);
  }
  if (bookmark.dimensionsVisible !== undefined) {
    setDimensionsVisible(bookmark.dimensionsVisible);
  }
  if (bookmark.calloutsVisible !== undefined) {
    setCalloutsVisible(bookmark.calloutsVisible);
  }
  viewer.setActiveSceneViewId(bookmark.id);
  setState({ activeBookmarkId: bookmark.id });
  viewer.setCameraState(bookmark.camera, animate);
  if (!animate) viewer.settleCamera();
}

export function saveBookmark(name?: string): CameraBookmark | null {
  const modelName = getState().model?.name;
  if (!viewer || !modelName) return null;
  const list = getState().bookmarks[modelName] ?? [];
  const label = name?.trim() || getT()('bookmark.defaultName', { index: list.length + 1 });
  const entry = captureCurrentSceneViewSnapshot(label);
  if (!entry) return null;

  // 若此前处于未命名全局工作态且已画了未归属的引线标注，自动归属到刚保存的这张视图页，防止切到下一页时串页混乱
  if (getState().activeBookmarkId === null) {
    const all = viewer.getCallouts(false);
    let migrated = false;
    const nextCallouts = all.map((c) => {
      if (!c.viewId) {
        migrated = true;
        return { ...c, viewId: entry.id };
      }
      return c;
    });
    if (migrated) {
      viewer.setCallouts(nextCallouts);
      persistCalloutsForCurrentModel(nextCallouts);
    }
  }

  viewer.setActiveSceneViewId(entry.id);
  setState((s) => ({
    activeBookmarkId: entry.id,
    bookmarks: { ...s.bookmarks, [modelName]: [...(s.bookmarks[modelName] ?? []), entry] },
  }));
  toast('success', 'bookmark.saved', { name: label });
  return entry;
}

/** 用当前最新视角、拆解位移与显隐状态覆盖更新指定场景视图页 */
export function updateBookmarkSnapshot(id: string): void {
  const modelName = getState().model?.name;
  if (!viewer || !modelName) return;
  const list = getState().bookmarks[modelName] ?? [];
  const existing = list.find((b) => b.id === id);
  if (!existing) return;
  const updated = captureCurrentSceneViewSnapshot(existing.name, existing.id, existing.notes);
  if (!updated) return;
  setState((s) => ({
    activeBookmarkId: id,
    bookmarks: {
      ...s.bookmarks,
      [modelName]: (s.bookmarks[modelName] ?? []).map((b) => (b.id === id ? updated : b)),
    },
  }));
  viewer.setActiveSceneViewId(id);
  toast('success', 'bookmark.updated', { name: existing.name });
}

export function renameBookmark(id: string, name: string, notes?: string): void {
  const modelName = getState().model?.name;
  if (!modelName) return;
  setState((s) => ({
    bookmarks: {
      ...s.bookmarks,
      [modelName]: (s.bookmarks[modelName] ?? []).map((b) =>
        b.id === id ? { ...b, name: name.trim() || b.name, ...(notes !== undefined ? { notes } : {}) } : b,
      ),
    },
  }));
}

export function applyBookmark(bookmark: CameraBookmark): void {
  applySceneViewSnapshot(bookmark, true);
}

export function removeBookmark(id: string): void {
  const modelName = getState().model?.name;
  if (!modelName) return;
  if (viewer && getState().activeBookmarkId === id) {
    viewer.setActiveSceneViewId(null);
  }
  setState((s) => {
    const next = (s.bookmarks[modelName] ?? []).filter((b) => b.id !== id);
    const bookmarks = { ...s.bookmarks };
    if (next.length) bookmarks[modelName] = next;
    else delete bookmarks[modelName];
    return {
      bookmarks,
      activeBookmarkId: s.activeBookmarkId === id ? null : s.activeBookmarkId,
    };
  });
}

const WORKSPACE_FORMAT = 'shibalens-workspace';

/** 导出当前模型的完整拆解位移、多角度场景视图页与引线标注配置为旁路 `.shibalens.json` 工程文件 */
export async function exportWorkspaceProject(): Promise<void> {
  const st = getState();
  if (!viewer || !st.model) return;
  const modelName = st.model.name;
  const payload = {
    format: WORKSPACE_FORMAT,
    version: 1,
    modelName,
    exportedAt: new Date().toISOString(),
    explodeMode: viewer.getExplodeMode(),
    explodeFactor: viewer.getExplode(),
    manualOffsets: viewer.getManualOffsetsByPath(),
    hiddenPaths: viewer.getHiddenObjectPaths(),
    bookmarks: st.bookmarks[modelName] ?? [],
    callouts: viewer.getCallouts(false).map((c) => ({ ...c, partId: undefined })),
    calloutStyle: st.calloutStyle,
    dimensionAuto: viewer.getDimensionAuto(),
  };
  const fileName = `${exportName()}.shibalens.json`;
  await saveJson(fileName, payload);
  toast('success', 'export.saved', { name: fileName });
}

/** 导入 `.shibalens.json` 旁路工程文件，一键恢复手动爆炸、多角度场景视图页与全部引线标注 */
export async function importWorkspaceProject(): Promise<void> {
  const st = getState();
  if (!viewer || !st.model) return;
  const [file] = await getPlatform().pickFiles({ accept: ['.json'], multiple: false });
  if (!file) return;
  try {
    if (file.size > 10_000_000) throw new Error('file too large');
    const data = JSON.parse(await file.text()) as {
      format?: string;
      explodeMode?: ExplodeMode;
      explodeFactor?: number;
      manualOffsets?: Record<string, [number, number, number]>;
      hiddenPaths?: string[];
      bookmarks?: CameraBookmark[];
      callouts?: CalloutItem[];
      calloutStyle?: Partial<CalloutStyleConfig>;
    };
    if (data.format !== WORKSPACE_FORMAT) throw new Error('invalid workspace format');
    const modelName = st.model.name;
    if (data.calloutStyle) setCalloutStyle(data.calloutStyle);
    if (Array.isArray(data.bookmarks)) {
      setState((s) => ({ bookmarks: { ...s.bookmarks, [modelName]: data.bookmarks! } }));
    }
    if (Array.isArray(data.callouts)) {
      viewer.setCallouts(data.callouts);
      persistCalloutsForCurrentModel(data.callouts);
    }
    if (data.hiddenPaths) viewer.applyHiddenObjectPaths(data.hiddenPaths);
    if (data.explodeMode) setExplodeMode(data.explodeMode);
    if (data.manualOffsets) {
      viewer.applyManualOffsetsByPath(data.manualOffsets);
      persistManualOffsetsForCurrentModel(data.manualOffsets);
    }
    if (typeof data.explodeFactor === 'number') setExplode(data.explodeFactor, false);
    if (Array.isArray(data.bookmarks) && data.bookmarks.length > 0) {
      applySceneViewSnapshot(data.bookmarks[0], true);
    }
    toast('success', 'workspace.imported');
  } catch {
    toast('error', 'workspace.invalid');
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

// ───────────────────────── 在线更新（桌面版 + 网页版检查） ─────────────────────────

const RELEASES_PAGE_URL = 'https://github.com/Wonvy/ShibaLens/releases/latest';
const RELEASES_API_URL = 'https://api.github.com/repos/Wonvy/ShibaLens/releases/latest';

/** 比较两个语义化版本号：a > b 返回 1，a < b 返回 -1，相等返回 0 */
export function compareSemver(a: string, b: string): number {
  const parse = (v: string) => {
    const clean = v.trim().replace(/^v/i, '');
    const [core, pre = ''] = clean.split('-', 2);
    const nums = core.split('.').map((n) => Number.parseInt(n, 10) || 0);
    return { nums, pre };
  };
  const pa = parse(a);
  const pb = parse(b);
  const len = Math.max(pa.nums.length, pb.nums.length);
  for (let i = 0; i < len; i++) {
    const da = pa.nums[i] ?? 0;
    const db = pb.nums[i] ?? 0;
    if (da !== db) return da > db ? 1 : -1;
  }
  if (pa.pre === pb.pre) return 0;
  if (!pa.pre) return 1;
  if (!pb.pre) return -1;
  return pa.pre > pb.pre ? 1 : -1;
}

let latestReleaseUrl = RELEASES_PAGE_URL;

export async function openExternalUrl(url: string): Promise<void> {
  const trimmed = url.trim();
  if (!/^https?:\/\//i.test(trimmed)) return;
  const opener = getPlatform().openExternalUrl;
  if (opener) {
    try {
      await opener(trimmed);
      return;
    } catch {
      /* 回退到 window.open */
    }
  }
  window.open(trimmed, '_blank', 'noopener,noreferrer');
}

export function openUpdateDialog(): void {
  setState({ settingsOpen: false, updateDialogOpen: true });
}

export function closeUpdateDialog(): void {
  if (getState().update.state === 'installing') return;
  setState({ updateDialogOpen: false });
}

export async function openUpdateReleasePage(): Promise<void> {
  const st = getState().update;
  const url =
    st.state === 'available' || st.state === 'downloading' || st.state === 'ready' || st.state === 'installing' || st.state === 'error'
      ? st.releaseUrl || latestReleaseUrl
      : latestReleaseUrl;
  await openExternalUrl(url);
}

export function skipUpdateVersion(version: string): void {
  setState({ skippedUpdateVersion: version, updateDialogOpen: false });
  toast('info', 'update.skippedNotice', { version });
}

export function clearSkippedUpdateVersion(): void {
  setState({ skippedUpdateVersion: null });
}

export async function checkForUpdates(silent = false): Promise<void> {
  const updater = getPlatform().updater;
  setState({ update: { state: 'checking' } });
  if (!updater) {
    // 网页版：通过 GitHub Releases API 检查是否有新版本，有新版本则弹出更新对话框
    try {
      const ctrl = new AbortController();
      const timer = window.setTimeout(() => ctrl.abort(), 8000);
      const res = await fetch(RELEASES_API_URL, {
        headers: { Accept: 'application/vnd.github+json' },
        signal: ctrl.signal,
      }).finally(() => window.clearTimeout(timer));
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = (await res.json()) as { tag_name?: string; body?: string; html_url?: string; published_at?: string };
      const remote = (data.tag_name ?? '').replace(/^v/i, '').trim();
      const current = typeof __APP_VERSION__ !== 'undefined' ? __APP_VERSION__ : '0.0.0';
      if (remote && compareSemver(remote, current) > 0) {
        latestReleaseUrl = data.html_url || RELEASES_PAGE_URL;
        const isSkipped = silent && getState().skippedUpdateVersion === remote;
        setState({
          update: { state: 'available', version: remote, notes: data.body, date: data.published_at, releaseUrl: latestReleaseUrl },
          ...(isSkipped ? {} : { settingsOpen: false, updateDialogOpen: true }),
        });
      } else {
        setState({ update: { state: 'none' } });
        if (!silent) toast('success', 'update.none');
      }
    } catch (err) {
      const detail = err instanceof Error ? err.message : String(err);
      setState({ update: { state: 'error', error: detail } });
      if (!silent) toast('error', 'update.error', { detail });
    }
    return;
  }
  try {
    const info = await updater.check();
    if (!info) {
      setState({ update: { state: 'none' } });
      if (!silent) toast('success', 'update.none');
      return;
    }
    const isSkipped = silent && getState().skippedUpdateVersion === info.version;
    const meta = { version: info.version, notes: info.notes, date: info.date, releaseUrl: RELEASES_PAGE_URL };
    setState({
      update: { state: 'available', ...meta },
      ...(isSkipped ? {} : { settingsOpen: false, updateDialogOpen: true }),
    });
    if (getState().autoUpdate && !isSkipped) {
      // 自动更新：在打开的更新弹窗内直接展示实时下载进度与广告位，下好后可一键重启生效
      await downloadUpdate(meta);
    }
  } catch (err) {
    setState({ update: { state: 'error', error: err instanceof Error ? err.message : String(err) } });
    if (!silent) toast('error', 'update.error', { detail: err instanceof Error ? err.message : String(err) });
  }
}

/** 主界面版本号徽章点击动作：已有更新或下载中则打开更新弹窗，否则立即检查更新 */
export async function triggerVersionUpdate(): Promise<void> {
  const st = getState().update;
  if (st.state === 'checking') return;
  if (st.state === 'available' || st.state === 'downloading' || st.state === 'ready' || st.state === 'installing') {
    openUpdateDialog();
    return;
  }
  await checkForUpdates(false);
}

async function downloadUpdate(meta: { version: string; notes?: string; date?: string; releaseUrl?: string }): Promise<void> {
  const updater = getPlatform().updater;
  if (!updater) return;
  setState({ update: { state: 'downloading', ...meta, progress: null } });
  try {
    await updater.download((p) => setState({ update: { state: 'downloading', ...meta, progress: p } }));
    setState({ update: { state: 'ready', ...meta } });
    if (!getState().updateDialogOpen) {
      toast('success', 'update.ready', { version: meta.version }, 60000, {
        key: 'update.restart',
        run: () => openUpdateDialog(),
      });
    }
  } catch (err) {
    // 后台下载失败回到「有新版本」，可以在更新弹窗里手动重新下载
    setState({ update: { state: 'available', ...meta } });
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
  if (on && st.state === 'available') {
    void downloadUpdate({ version: st.version, notes: st.notes, date: st.date, releaseUrl: st.releaseUrl });
  }
}

export async function installUpdate(): Promise<void> {
  const updater = getPlatform().updater;
  const st = getState().update;
  if (!updater) return;
  if (st.state !== 'available' && st.state !== 'ready' && !(st.state === 'error' && st.version)) return;
  const meta = {
    version: st.version!,
    notes: st.notes,
    date: st.date,
    releaseUrl: st.releaseUrl ?? RELEASES_PAGE_URL,
  };
  setState({ settingsOpen: false, updateDialogOpen: true, update: { state: 'installing', ...meta, progress: null } });
  try {
    // 下载完成后会自动重启应用
    await updater.install((p) => setState({ update: { state: 'installing', ...meta, progress: p } }));
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    setState({ update: { state: 'error', ...meta, error: detail } });
    toast('error', 'update.error', { detail });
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

// ───────────────────────── 装配动画 ─────────────────────────

let assemblyOriginalIds: number[] = [];
let assemblyExportAbort: AbortController | null = null;
let assemblyStepSeq = 1;

function nextStepId(): string {
  return `step-${assemblyStepSeq++}`;
}

function makeSingleStep(part: AssemblyPartItem, enabled = true): AssemblyStepItem {
  return {
    stepId: nextStepId(),
    parts: [part],
    customName: part.customName,
    description: part.description,
    enabled,
  };
}

function buildAssemblyConfig(steps: AssemblyStepItem[], settings: AssemblyUiSettings): AssemblyConfig {
  return {
    steps: steps.filter((s) => s.enabled && s.parts.length > 0).map((s) => s.parts.map((p) => p.id)),
    stepDuration: settings.stepDuration,
    endHold: settings.endHold,
    insertMode: settings.insertMode,
    insertDistance: settings.insertDistance,
    rotate: settings.rotate,
    rotationAxis: settings.rotationAxis,
    rotationDegrees: settings.rotationDegrees,
    rotationDirection: settings.rotationDirection,
  };
}

export function resolveAssemblyPartName(part: AssemblyPartItem, t = getT()): string {
  const custom = part.customName.trim();
  if (custom) return custom;
  if (part.defaultName) return part.defaultName;
  if (part.nameKey) return t(part.nameKey as never);
  return t('tree.unnamedPart');
}

/** 去掉尾部的编号后缀（例如 "Bolt 1" -> "Bolt"、"Bearing block A2" -> "Bearing block A"） */
export function similarNameGroupKey(name: string): string {
  const trimmed = name.trim();
  if (!trimmed) return '';
  const stripped = trimmed.replace(/[\s_-]*(?:#?\d+|\(\d+\))$/, '').trim();
  return stripped.length >= 2 ? stripped : '';
}

export function resolveAssemblyStepDefaultName(step: AssemblyStepItem, t = getT()): string {
  if (step.parts.length === 0) return t('tree.unnamedPart');
  if (step.parts.length === 1) {
    const p = step.parts[0];
    if (p.defaultName) return p.defaultName;
    if (p.nameKey) return t(p.nameKey as never);
    return t('tree.unnamedPart');
  }
  const assemblies = new Set(step.parts.map((p) => p.assemblyName.trim()).filter(Boolean));
  if (assemblies.size === 1 && step.parts.every((p) => p.assemblyName.trim() !== '')) {
    return [...assemblies][0];
  }
  const names = step.parts.map((p) => resolveAssemblyPartName(p, t));
  const keys = names.map(similarNameGroupKey);
  if (keys[0] && keys.every((k) => k.toLowerCase() === keys[0].toLowerCase())) {
    return keys[0];
  }
  return t('anim.groupDefaultName', { name: names[0], count: step.parts.length });
}

export function resolveAssemblyStepName(step: AssemblyStepItem, t = getT()): string {
  const custom = step.customName.trim();
  if (custom) return custom;
  return resolveAssemblyStepDefaultName(step, t);
}

function syncAssemblyAnchor(): void {
  if (!viewer) return;
  const { assemblyState, assemblySettings, assemblyAnchor } = getState();
  if (
    !assemblyState.active ||
    assemblyState.activePartIds.length === 0 ||
    !assemblySettings.showText ||
    assemblySettings.textStyle !== 'callout'
  ) {
    if (assemblyAnchor !== null) setState({ assemblyAnchor: null });
    return;
  }
  const next = viewer.getPartsScreenAnchor(assemblyState.activePartIds);
  if (
    next &&
    assemblyAnchor &&
    next.visible === assemblyAnchor.visible &&
    Math.abs(next.x - assemblyAnchor.x) < 0.0008 &&
    Math.abs(next.y - assemblyAnchor.y) < 0.0008
  ) {
    return;
  }
  setState({ assemblyAnchor: next });
}

function initAssemblyForModel(info: { name: string; flat?: boolean } | null): void {
  const settings = getState().assemblySettings;
  if (!viewer || !info || info.flat) {
    assemblyOriginalIds = [];
    setState({
      assemblySteps: [],
      assemblyState: { ...IDLE_ASSEMBLY_STATE, loop: settings.loop, speed: clampAssemblySpeed(settings.playbackSpeed) },
      assemblyAnchor: null,
    });
    return;
  }

  const parts = viewer.getAssemblyParts();
  assemblyOriginalIds = parts.map((p) => p.id);
  const counts = new Map<string, number>();
  const rawParts: AssemblyPartItem[] = parts.map((p) => {
    const base = p.name || p.nameKey || 'part';
    const seq = counts.get(base) ?? 0;
    counts.set(base, seq + 1);
    return {
      id: p.id,
      defaultName: p.name,
      nameKey: p.nameKey,
      customName: '',
      description: p.description,
      persistKey: `${base}#${seq}`,
      assemblyName: p.assemblyName,
      centerY: p.centerY,
      radialDist: p.radialDist,
    };
  });

  const saved = getState().assemblyPresets[info.name];
  let steps: AssemblyStepItem[] = rawParts.map((p) => makeSingleStep(p, true));

  if (saved) {
    const byKey = new Map(rawParts.map((p) => [p.persistKey, p]));
    const seen = new Set<string>();
    const restored: AssemblyStepItem[] = [];

    if (Array.isArray(saved.steps) && saved.steps.length > 0) {
      for (const entry of saved.steps) {
        const groupParts: AssemblyPartItem[] = [];
        for (const key of entry.keys ?? []) {
          const found = byKey.get(key);
          if (found && !seen.has(key)) {
            seen.add(key);
            groupParts.push(found);
          }
        }
        if (groupParts.length === 0) continue;
        const customName = typeof entry.customName === 'string' ? entry.customName : '';
        const description =
          typeof entry.description === 'string'
            ? entry.description
            : groupParts.length === 1
              ? groupParts[0].description
              : '';
        if (groupParts.length === 1) {
          groupParts[0] = { ...groupParts[0], customName, description };
        }
        restored.push({
          stepId: nextStepId(),
          parts: groupParts,
          customName,
          description,
          enabled: typeof entry.enabled === 'boolean' ? entry.enabled : true,
        });
      }
      for (const p of rawParts) {
        if (!seen.has(p.persistKey)) restored.push(makeSingleStep(p, true));
      }
      steps = restored;
    } else if (Array.isArray(saved.order)) {
      // 兼容旧版平铺预设格式
      for (const key of saved.order) {
        const found = byKey.get(key);
        if (!found || seen.has(key)) continue;
        seen.add(key);
        const meta = saved.items?.[key];
        const part: AssemblyPartItem = {
          ...found,
          customName: typeof meta?.customName === 'string' ? meta.customName : found.customName,
          description: typeof meta?.description === 'string' ? meta.description : found.description,
        };
        restored.push(makeSingleStep(part, typeof meta?.enabled === 'boolean' ? meta.enabled : true));
      }
      for (const p of rawParts) {
        if (!seen.has(p.persistKey)) restored.push(makeSingleStep(p, true));
      }
      steps = restored;
    }
  }

  setState({ assemblySteps: steps, assemblyAnchor: null });
  viewer.setAssemblyLoop(settings.loop);
  viewer.setAssemblySpeed(settings.playbackSpeed);
  viewer.setAssemblyConfig(buildAssemblyConfig(steps, settings));
}

function saveAssemblyPresetForCurrentModel(steps: AssemblyStepItem[]): void {
  const modelName = getState().model?.name;
  if (!modelName) return;
  const serialized: SavedAssemblyStepPreset[] = steps
    .filter((s) => s.parts.length > 0)
    .map((s) => ({
      keys: s.parts.map((p) => p.persistKey),
      ...(s.customName ? { customName: s.customName } : {}),
      ...(s.description ? { description: s.description } : {}),
      ...(!s.enabled ? { enabled: false } : {}),
    }));
  const preset: SavedAssemblyPreset = { steps: serialized };
  setState((st) => {
    const next = { ...st.assemblyPresets, [modelName]: preset };
    const keys = Object.keys(next);
    if (keys.length > 20) {
      for (const oldKey of keys.slice(0, keys.length - 20)) delete next[oldKey];
    }
    return { assemblyPresets: next };
  });
}

function applyStepsUpdate(steps: AssemblyStepItem[], persist = true): void {
  const cleaned = steps.filter((s) => s.parts.length > 0);
  const settings = getState().assemblySettings;
  setState({ assemblySteps: cleaned });
  if (persist) saveAssemblyPresetForCurrentModel(cleaned);
  viewer?.setAssemblyConfig(buildAssemblyConfig(cleaned, settings));
}

/** 工具栏上的模型树 / 动画按钮：同一个标签再点一次就收起左栏 */
export function toggleLeftTab(tab: 'tree' | 'animation'): void {
  const { panels, leftTab, model } = getState();
  if (tab === 'animation' && model?.flat) return;
  if (panels.parts) {
    void setPartsMode(false);
    setState({
      panels: {
        ...getState().panels,
        tree: true,
        parts: false,
        info: isNarrow() ? false : panels.info,
        ...(tab === 'animation' ? { explode: false, clip: false, measure: false } : {}),
      },
      leftTab: tab,
    });
    if (tab === 'animation') viewer?.setMeasureTool(null);
    return;
  }
  if (panels.tree && (model?.flat || leftTab === tab)) {
    setState({ panels: { ...panels, tree: false } });
    return;
  }
  setState({
    panels: {
      ...panels,
      tree: true,
      info: isNarrow() ? false : panels.info,
      ...(tab === 'animation' ? { explode: false, clip: false, measure: false } : {}),
    },
    leftTab: tab,
  });
  if (tab === 'animation') viewer?.setMeasureTool(null);
}

export function setLeftTab(tab: 'tree' | 'animation'): void {
  if (tab === 'animation' && getState().model?.flat) return;
  if (tab === 'animation') {
    const { panels } = getState();
    if (panels.explode || panels.clip || panels.measure) {
      setState({
        leftTab: tab,
        panels: { ...panels, explode: false, clip: false, measure: false },
      });
      viewer?.setMeasureTool(null);
      return;
    }
  }
  setState({ leftTab: tab });
}

export function reorderAssemblySteps(fromStepId: string, toStepId: string, position: 'before' | 'after'): void {
  if (fromStepId === toStepId) return;
  const prev = getState().assemblySteps;
  const fromIdx = prev.findIndex((s) => s.stepId === fromStepId);
  const toIdx = prev.findIndex((s) => s.stepId === toStepId);
  if (fromIdx < 0 || toIdx < 0) return;
  const next = [...prev];
  const [moved] = next.splice(fromIdx, 1);
  let insertIdx = next.findIndex((s) => s.stepId === toStepId);
  if (position === 'after') insertIdx += 1;
  next.splice(insertIdx, 0, moved);
  applyStepsUpdate(next, true);
}

/** 按用户点选顺序重排：已选步骤按点击顺序排在最前，其余未选步骤保持原有相对顺序接在后面 */
export function orderStepsByPick(prev: AssemblyStepItem[], orderedStepIds: string[]): AssemblyStepItem[] {
  if (!orderedStepIds.length) return prev;
  const byId = new Map(prev.map((s) => [s.stepId, s]));
  const pickedSet = new Set<string>();
  const picked: AssemblyStepItem[] = [];
  for (const id of orderedStepIds) {
    if (pickedSet.has(id)) continue;
    const found = byId.get(id);
    if (!found) continue;
    pickedSet.add(id);
    picked.push(found);
  }
  if (!picked.length) return prev;
  const rest = prev.filter((s) => !pickedSet.has(s.stepId));
  return [...picked, ...rest];
}

export function reorderAssemblyStepsByPickOrder(orderedStepIds: string[]): void {
  const prev = getState().assemblySteps;
  const next = orderStepsByPick(prev, orderedStepIds);
  if (next === prev) return;
  applyStepsUpdate(next, true);
}

/** 把多个选中的步骤合并为一个分组，同组零件播放时同时出现 */
export function groupAssemblySteps(stepIds: string[]): string | null {
  const selected = new Set(stepIds);
  if (selected.size < 2) return null;
  const prev = getState().assemblySteps;
  const matched = prev.filter((s) => selected.has(s.stepId));
  const mergedParts: AssemblyPartItem[] = [];
  for (const s of matched) {
    for (const p of s.parts) {
      mergedParts.push(
        s.parts.length === 1
          ? { ...p, customName: s.customName, description: s.description }
          : p,
      );
    }
  }
  if (mergedParts.length < 2) return null;

  const firstIdx = prev.findIndex((s) => selected.has(s.stepId));
  const groupDescriptions = [...new Set(matched.map((s) => s.description.trim()).filter(Boolean))];
  const existingGroupName = matched.find((s) => s.parts.length > 1 && s.customName.trim())?.customName ?? '';
  const groupStep: AssemblyStepItem = {
    stepId: nextStepId(),
    parts: mergedParts,
    customName: existingGroupName,
    description: groupDescriptions.join('；'),
    enabled: matched.some((s) => s.enabled),
  };

  const next: AssemblyStepItem[] = [];
  for (let i = 0; i < prev.length; i++) {
    if (i === firstIdx) next.push(groupStep);
    if (!selected.has(prev[i].stepId)) next.push(prev[i]);
  }
  applyStepsUpdate(next, true);
  return groupStep.stepId;
}

/** 将一个步骤拖拽并入另一个步骤/分组 */
export function mergeIntoAssemblyStep(fromStepId: string, targetStepId: string): void {
  if (fromStepId === targetStepId) return;
  const prev = getState().assemblySteps;
  const source = prev.find((s) => s.stepId === fromStepId);
  const target = prev.find((s) => s.stepId === targetStepId);
  if (!source || !target) return;

  const srcParts = source.parts.map((p) =>
    source.parts.length === 1 ? { ...p, customName: source.customName, description: source.description } : p,
  );
  const dstParts = target.parts.map((p) =>
    target.parts.length === 1 ? { ...p, customName: target.customName, description: target.description } : p,
  );
  const mergedDesc = [target.description.trim(), source.description.trim()]
    .filter((v, i, arr) => v && arr.indexOf(v) === i)
    .join('；');

  const next = prev
    .filter((s) => s.stepId !== fromStepId)
    .map((s) =>
      s.stepId === targetStepId
        ? {
            ...s,
            parts: [...dstParts, ...srcParts],
            customName: target.parts.length > 1 ? target.customName : '',
            description: mergedDesc,
          }
        : s,
    );
  applyStepsUpdate(next, true);
}

/** 拆散单个分组，恢复为多个单独零件步骤 */
export function ungroupAssemblyStep(stepId: string): void {
  const prev = getState().assemblySteps;
  const idx = prev.findIndex((s) => s.stepId === stepId);
  if (idx < 0 || prev[idx].parts.length <= 1) return;
  const group = prev[idx];
  const expanded = group.parts.map((p) => makeSingleStep(p, group.enabled));
  const next = [...prev];
  next.splice(idx, 1, ...expanded);
  applyStepsUpdate(next, true);
}

/** 拆散全部分组，所有零件恢复逐件出现 */
export function ungroupAllAssemblySteps(): void {
  const prev = getState().assemblySteps;
  if (!prev.some((s) => s.parts.length > 1)) return;
  const next: AssemblyStepItem[] = [];
  for (const s of prev) {
    if (s.parts.length <= 1) next.push(s);
    else {
      for (const p of s.parts) next.push(makeSingleStep(p, s.enabled));
    }
  }
  applyStepsUpdate(next, true);
}

/** 将单个零件从分组中移出，成为紧随其后的独立步骤 */
export function removePartFromAssemblyGroup(stepId: string, partId: number): void {
  const prev = getState().assemblySteps;
  const idx = prev.findIndex((s) => s.stepId === stepId);
  if (idx < 0) return;
  const group = prev[idx];
  if (group.parts.length <= 1) return;
  const part = group.parts.find((p) => p.id === partId);
  if (!part) return;
  const remaining = group.parts.filter((p) => p.id !== partId);
  const updatedGroup: AssemblyStepItem =
    remaining.length === 1
      ? makeSingleStep(remaining[0], group.enabled)
      : { ...group, parts: remaining };
  const popped = makeSingleStep(part, group.enabled);
  const next = [...prev];
  next.splice(idx, 1, updatedGroup, popped);
  applyStepsUpdate(next, true);
}

/** 从分组里拖出一个零件到目标位置（独立步骤或并入另一个分组） */
export function movePartFromAssemblyGroup(
  fromStepId: string,
  partId: number,
  targetStepId: string,
  pos: 'before' | 'after' | 'into',
): void {
  const prev = getState().assemblySteps;
  const fromStep = prev.find((s) => s.stepId === fromStepId);
  if (!fromStep) return;
  const part = fromStep.parts.find((p) => p.id === partId);
  if (!part) return;
  if (fromStepId === targetStepId && pos === 'into') return;

  const popped = makeSingleStep(part, fromStep.enabled);
  const withoutPart: AssemblyStepItem[] = [];
  for (const s of prev) {
    if (s.stepId !== fromStepId) {
      withoutPart.push(s);
      continue;
    }
    const rem = s.parts.filter((p) => p.id !== partId);
    if (rem.length === 1) {
      withoutPart.push({
        ...s,
        parts: rem,
        customName: rem[0].customName,
        description: rem[0].description,
      });
    } else if (rem.length > 1) {
      withoutPart.push({ ...s, parts: rem });
    }
  }

  const targetIdx = withoutPart.findIndex((s) => s.stepId === targetStepId);
  if (targetIdx < 0) {
    withoutPart.push(popped);
    applyStepsUpdate(withoutPart, true);
    return;
  }

  if (pos === 'into') {
    const target = withoutPart[targetIdx];
    const dstParts = target.parts.map((p) =>
      target.parts.length === 1 ? { ...p, customName: target.customName, description: target.description } : p,
    );
    withoutPart[targetIdx] = {
      ...target,
      parts: [...dstParts, part],
      customName: target.parts.length > 1 ? target.customName : '',
    };
  } else {
    withoutPart.splice(pos === 'after' ? targetIdx + 1 : targetIdx, 0, popped);
  }
  applyStepsUpdate(withoutPart, true);
}

/** 按指定分组键自动合并（仅将 >= 2 个零件的键合并为同组） */
export function autoGroupStepsByKey(
  prev: AssemblyStepItem[],
  keyOf: (part: AssemblyPartItem) => string,
): { steps: AssemblyStepItem[]; groupCount: number } {
  const flat: { part: AssemblyPartItem; enabled: boolean }[] = [];
  for (const s of prev) {
    for (const p of s.parts) {
      flat.push({
        part: s.parts.length === 1 ? { ...p, customName: s.customName, description: s.description } : p,
        enabled: s.enabled,
      });
    }
  }

  const buckets = new Map<string, { part: AssemblyPartItem; enabled: boolean }[]>();
  for (const entry of flat) {
    const rawKey = keyOf(entry.part).trim();
    const norm = rawKey.toLowerCase();
    if (!norm) continue;
    const list = buckets.get(norm) ?? [];
    list.push(entry);
    buckets.set(norm, list);
  }

  const emittedKeys = new Set<string>();
  const out: AssemblyStepItem[] = [];
  let groupCount = 0;

  for (const entry of flat) {
    const rawKey = keyOf(entry.part).trim();
    const norm = rawKey.toLowerCase();
    const bucket = norm ? buckets.get(norm) : undefined;
    if (bucket && bucket.length >= 2) {
      if (emittedKeys.has(norm)) continue;
      emittedKeys.add(norm);
      groupCount++;
      const descs = [...new Set(bucket.map((b) => b.part.description.trim()).filter(Boolean))];
      out.push({
        stepId: nextStepId(),
        parts: bucket.map((b) => b.part),
        customName: rawKey,
        description: descs.join('；'),
        enabled: bucket.some((b) => b.enabled),
      });
    } else {
      out.push(makeSingleStep(entry.part, entry.enabled));
    }
  }
  return { steps: out, groupCount };
}

export function groupAssemblyByModel(): void {
  const { steps, groupCount } = autoGroupStepsByKey(getState().assemblySteps, (p) => p.assemblyName);
  if (groupCount === 0) {
    toast('info', 'anim.noGroupsFound');
    return;
  }
  applyStepsUpdate(steps, true);
}

export function groupAssemblyBySimilarName(): void {
  const t = getT();
  const { steps, groupCount } = autoGroupStepsByKey(getState().assemblySteps, (p) =>
    similarNameGroupKey(resolveAssemblyPartName(p, t)),
  );
  if (groupCount === 0) {
    toast('info', 'anim.noGroupsFound');
    return;
  }
  applyStepsUpdate(steps, true);
}

export function sortAssemblySteps(mode: 'original' | 'bottomUp' | 'topDown' | 'insideOut' | 'reverse'): void {
  const prev = getState().assemblySteps;
  if (prev.length < 2) return;
  const meanY = (s: AssemblyStepItem) => s.parts.reduce((acc, p) => acc + p.centerY, 0) / Math.max(1, s.parts.length);
  const meanR = (s: AssemblyStepItem) => s.parts.reduce((acc, p) => acc + p.radialDist, 0) / Math.max(1, s.parts.length);
  const next = [...prev];
  if (mode === 'original') {
    const order = new Map(assemblyOriginalIds.map((id, i) => [id, i]));
    const minOrd = (s: AssemblyStepItem) => Math.min(...s.parts.map((p) => order.get(p.id) ?? Number.MAX_SAFE_INTEGER));
    next.sort((a, b) => minOrd(a) - minOrd(b));
  } else if (mode === 'bottomUp') {
    next.sort((a, b) => meanY(a) - meanY(b));
  } else if (mode === 'topDown') {
    next.sort((a, b) => meanY(b) - meanY(a));
  } else if (mode === 'insideOut') {
    next.sort((a, b) => meanR(a) - meanR(b));
  } else if (mode === 'reverse') {
    next.reverse();
  }
  applyStepsUpdate(next, true);
}

export function updateAssemblyStep(
  stepId: string,
  patch: Partial<Pick<AssemblyStepItem, 'customName' | 'description' | 'enabled'>>,
): void {
  const prev = getState().assemblySteps;
  let changed = false;
  const next = prev.map((s) => {
    if (s.stepId !== stepId) return s;
    changed = true;
    const updated = { ...s, ...patch };
    if (updated.parts.length === 1 && (patch.customName !== undefined || patch.description !== undefined)) {
      updated.parts = [
        {
          ...updated.parts[0],
          customName: updated.customName,
          description: updated.description,
        },
      ];
    }
    return updated;
  });
  if (!changed) return;
  applyStepsUpdate(next, true);
}

export function setAllAssemblyStepsEnabled(enabled: boolean): void {
  const prev = getState().assemblySteps;
  if (!prev.length) return;
  const next = prev.map((s) => (s.enabled === enabled ? s : { ...s, enabled }));
  applyStepsUpdate(next, true);
}

export function setAssemblySettings(patch: Partial<AssemblyUiSettings>): void {
  const prev = getState().assemblySettings;
  const sanitizedPatch: Partial<AssemblyUiSettings> =
    patch.playbackSpeed !== undefined
      ? { ...patch, playbackSpeed: clampAssemblySpeed(patch.playbackSpeed) }
      : patch;
  const next: AssemblyUiSettings = { ...prev, ...sanitizedPatch };
  setState({ assemblySettings: next });
  if (sanitizedPatch.loop !== undefined) viewer?.setAssemblyLoop(next.loop);
  if (sanitizedPatch.playbackSpeed !== undefined) viewer?.setAssemblySpeed(next.playbackSpeed);
  const configChanged =
    sanitizedPatch.stepDuration !== undefined ||
    sanitizedPatch.endHold !== undefined ||
    sanitizedPatch.insertMode !== undefined ||
    sanitizedPatch.insertDistance !== undefined ||
    sanitizedPatch.rotate !== undefined ||
    sanitizedPatch.rotationAxis !== undefined ||
    sanitizedPatch.rotationDegrees !== undefined ||
    sanitizedPatch.rotationDirection !== undefined;
  if (configChanged) {
    viewer?.setAssemblyConfig(buildAssemblyConfig(getState().assemblySteps, next));
  }
  if (sanitizedPatch.showText !== undefined || sanitizedPatch.textStyle !== undefined) {
    syncAssemblyAnchor();
  }
}

export function playAssembly(restart = false): void {
  const { assemblySteps, assemblySettings } = getState();
  if (!assemblySteps.some((s) => s.enabled && s.parts.length > 0)) {
    toast('warn', 'anim.noEnabled');
    return;
  }
  viewer?.setAssemblyConfig(buildAssemblyConfig(assemblySteps, assemblySettings));
  viewer?.playAssembly({ restart, loop: assemblySettings.loop, speed: assemblySettings.playbackSpeed });
}

export function pauseAssembly(): void {
  viewer?.pauseAssembly();
}

export function toggleAssemblyPlay(): void {
  if (getState().assemblyState.playing) pauseAssembly();
  else playAssembly(false);
}

export function stopAssembly(): void {
  viewer?.stopAssembly();
}

export function seekAssembly(progress: number): void {
  const { assemblySteps, assemblySettings } = getState();
  if (!assemblySteps.some((s) => s.enabled && s.parts.length > 0)) return;
  if (!getState().assemblyState.active) {
    viewer?.setAssemblyConfig(buildAssemblyConfig(assemblySteps, assemblySettings));
  }
  viewer?.seekAssembly(progress, true);
}

export function stepAssembly(delta: number): void {
  const { assemblySteps, assemblySettings } = getState();
  if (!assemblySteps.some((s) => s.enabled && s.parts.length > 0)) return;
  if (!getState().assemblyState.active) {
    viewer?.setAssemblyConfig(buildAssemblyConfig(assemblySteps, assemblySettings));
  }
  viewer?.stepAssembly(delta);
}

export function cancelAssemblyExport(): void {
  if (!assemblyExportAbort) return;
  assemblyExportAbort.abort();
  assemblyExportAbort = null;
  setState({ assemblyExporting: null });
}

export async function exportAssemblyAnimation(): Promise<void> {
  if (!viewer || getState().assemblyExporting !== null) return;
  const { assemblySteps, assemblySettings, model } = getState();
  const enabledSteps = assemblySteps.filter((s) => s.enabled && s.parts.length > 0);
  if (!model || !enabledSteps.length) {
    toast('warn', 'anim.noEnabled');
    return;
  }

  const controller = new AbortController();
  assemblyExportAbort = controller;
  setState({ assemblyExporting: 0 });
  const t = getT();
  const totalParts = enabledSteps.reduce((acc, s) => acc + s.parts.length, 0);

  try {
    const config = buildAssemblyConfig(assemblySteps, assemblySettings);
    const blob = await exportAssemblyBlob({
      viewer,
      config,
      steps: enabledSteps.map((s) => {
        const baseName = resolveAssemblyStepName(s, t);
        return {
          name: s.parts.length > 1 ? `${baseName} ×${s.parts.length}` : baseName,
          description: s.description,
        };
      }),
      format: assemblySettings.exportFormat,
      width: assemblySettings.exportWidth,
      fps: assemblySettings.exportFps,
      speed: assemblySettings.playbackSpeed,
      loop: assemblySettings.loop,
      showText: assemblySettings.showText,
      textStyle: assemblySettings.textStyle,
      completedTitle: `${model.name} · ${t('anim.completed')}`,
      completedDescription: t('anim.completedSummary', { count: totalParts }),
      signal: controller.signal,
      onProgress: (ratio) => {
        if (assemblyExportAbort === controller) setState({ assemblyExporting: ratio });
      },
    });
    if (controller.signal.aborted) return;
    const ext = assemblySettings.exportFormat === 'webm' ? 'webm' : 'gif';
    const fileName = `${exportName()}-assembly.${ext}`;
    await getPlatform().saveFile(fileName, blob);
    toast('success', 'export.saved', { name: fileName });
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') {
      toast('info', 'anim.exportCancelled');
    } else {
      toast('error', 'export.failed', { detail: errorDetail(err) });
      console.error(err);
    }
  } finally {
    if (assemblyExportAbort === controller) {
      assemblyExportAbort = null;
      setState({ assemblyExporting: null });
    }
  }
}

// ───────────────────────── 模型自带动画 / 场景视角 / 变体 / 点云 / 3D 转换导出 ─────────────────────────

export function applySceneCamera(cam: SceneCamera): void {
  viewer?.applySceneCamera(cam, true);
}

export function setMaterialVariant(index: number | null): void {
  viewer?.setMaterialVariant(index);
}

export function setPointSize(size: number): void {
  viewer?.setPointSize(size);
  setState({ pointSize: viewer?.getPointSize() ?? size });
}

export function selectModelAnimation(index: number, autoPlay = false): void {
  viewer?.selectModelAnimation(index, autoPlay);
}

export function playModelAnimation(): void {
  viewer?.playModelAnimation();
}

export function pauseModelAnimation(): void {
  viewer?.pauseModelAnimation();
}

export function stopModelAnimation(): void {
  viewer?.stopModelAnimation();
}

export function toggleModelAnimationPlay(): void {
  if (getState().modelAnim.playing) viewer?.pauseModelAnimation();
  else viewer?.playModelAnimation();
}

export function seekModelAnimation(value: number, normalized = true): void {
  viewer?.seekModelAnimation(value, normalized);
}

export function setModelAnimationLoop(loop: boolean): void {
  viewer?.setModelAnimationLoop(loop);
}

export function setModelAnimationSpeed(speed: number): void {
  viewer?.setModelAnimationSpeed(speed);
}

export async function export3dModel(options: Export3dOptions): Promise<boolean> {
  if (!viewer || !getState().model) return false;
  try {
    const res = await viewer.export3d(options);
    const suffix = options.scope === 'selected' ? '-selected' : '';
    const fileName = `${exportName()}${suffix}.${res.ext}`;
    await getPlatform().saveFile(fileName, res.blob);
    toast('success', 'export.saved', { name: fileName });
    return true;
  } catch (err) {
    toast('error', 'export.failed', { detail: errorDetail(err) });
    console.error(err);
    return false;
  }
}
