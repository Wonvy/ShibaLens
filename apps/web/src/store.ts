import { create } from 'zustand';
import { useMemo } from 'react';
import {
  clampAssemblySpeed,
  DEFAULT_ASSEMBLY_CONFIG,
  DEFAULT_CALLOUT_STYLE,
  DEFAULT_CLIP,
  DEFAULT_DIMENSION_AUTO,
  DEFAULT_DIMENSION_STYLE,
  DEFAULT_ILLUSTRATION,
  DEFAULT_RENDER_SETTINGS,
  IDLE_ASSEMBLY_STATE,
  IDLE_MODEL_ANIMATION_STATE,
  type AssemblyInsertMode,
  type AssemblyRotationAxis,
  type AssemblyState,
  type CalloutItem,
  type CalloutStyleConfig,
  type CameraState,
  type ClipState,
  type DimensionAutoConfig,
  type DimensionItem,
  type DimensionStyle,
  type DimensionTool,
  type DisplayMode,
  type DrawingBackground,
  type IllustrationSettings,
  type ManualExplodeState,
  type ModelAnimationState,
  type StandardView,
  type ExplodeMode,
  type MaterialDef,
  type MeasureTool,
  type Measurement,
  type ModelInfo,
  type ModelStats,
  type PartsReport,
  type Projection,
  type RenderMode,
  type RenderSettings,
  type ScreenAnchor,
  type TreeNode,
} from '@shibalens/core';
import type { AnimationExportFormat } from './export/animationExport';
import type { AssemblyTextStyle } from './export/assemblyOverlay';
import { DEFAULT_PDF_PREFS, type PdfExportPrefs } from './export/pdfTemplate';

export interface CameraBookmark {
  id: string;
  name: string;
  camera: CameraState;
  /** 场景视图页扩展快照（向下兼容旧版仅存相机的书签） */
  notes?: string;
  layout?: 'single' | 'quad';
  quadViews?: StandardView[];
  displayMode?: DisplayMode;
  explodeMode?: ExplodeMode;
  explodeFactor?: number;
  manualOffsets?: Record<string, [number, number, number]>;
  hiddenPaths?: string[];
  clip?: ClipState;
  dimensionsVisible?: boolean;
  dimensionAuto?: DimensionAutoConfig;
  calloutsVisible?: boolean;
  thumbnail?: string;
}

export type SceneViewPage = CameraBookmark;

export const IDLE_MANUAL_EXPLODE: ManualExplodeState = {
  active: false,
  tool: 'select',
  trails: true,
  movedCount: 0,
  selectedMovedCount: 0,
  selectionOffset: null,
};

export interface AssemblyPartItem {
  id: number;
  defaultName: string;
  nameKey?: string;
  /** 单件自定义名称（拆分组时可无损保留） */
  customName: string;
  /** 单件说明（拆分组时可无损保留） */
  description: string;
  /** 用于按模型名称持久化顺序与分组的稳定键 */
  persistKey: string;
  /** 模型树中直接父组件名称（位于根节点下时为空） */
  assemblyName: string;
  /** 零件世界 Y 中心（从下到上排序用） */
  centerY: number;
  /** 零件中心到模型中心距离（由内向外排序用） */
  radialDist: number;
}

export interface AssemblyStepItem {
  /** 步骤唯一标识（单件或分组） */
  stepId: string;
  /** 本步骤包含的零件列表（>= 2 个即分组，播放时同时出现） */
  parts: AssemblyPartItem[];
  /** 用户自定义显示名称（单件或分组；为空时自动生成默认名） */
  customName: string;
  /** 插入该零件或分组时展示的说明文本 */
  description: string;
  /** 是否参与动画播放与导出 */
  enabled: boolean;
}

export type AssemblyListView = 'list' | 'thumbs' | 'grid';

export interface AssemblyUiSettings {
  stepDuration: number;
  endHold: number;
  insertMode: AssemblyInsertMode;
  insertDistance: number;
  rotate: boolean;
  rotationAxis: AssemblyRotationAxis;
  rotationDegrees: number;
  rotationDirection: 1 | -1;
  /** 播放倍速（0.25..4，默认 1） */
  playbackSpeed: number;
  loop: boolean;
  showText: boolean;
  textStyle: AssemblyTextStyle;
  listView: AssemblyListView;
  exportFormat: AnimationExportFormat;
  exportWidth: number;
  exportFps: number;
}

export interface SavedAssemblyStepPreset {
  keys: string[];
  customName?: string;
  description?: string;
  enabled?: boolean;
}

export interface SavedAssemblyPreset {
  /** 新版：支持分组步骤 */
  steps?: SavedAssemblyStepPreset[];
  /** 旧版兼容字段 */
  order?: string[];
  items?: Record<string, { customName?: string; description?: string; enabled?: boolean }>;
}

export const DEFAULT_ASSEMBLY_SETTINGS: AssemblyUiSettings = {
  ...DEFAULT_ASSEMBLY_CONFIG,
  playbackSpeed: 1,
  loop: true,
  showText: true,
  textStyle: 'bottom',
  listView: 'thumbs',
  exportFormat: 'gif',
  exportWidth: 640,
  exportFps: 15,
};
import { navPreset, type NavPresetId } from './navigation';
import type { LoadProgress, MeshQuality } from '@shibalens/loaders';
import { getPlatform, type MaterialLibrary, type RecentEntry , type DetectedFolder } from '@shibalens/platform';
import type { ScanResult } from './materials/scan';
import { createT, detectLanguage, resolveMessages, type LanguagePack, type MessageKey, type MessageParams, type TFunction } from './i18n';
import { resolveTheme, type ResolvedTheme, type ThemePref } from './theme';
import type {
  CadSheetConfig,
  CadTool,
  CadWorkMode,
  CncFilletType,
  FilletBatchScope,
  FilletInteractionMode,
  NestingPlanCandidate,
  NestingProgress,
  PolarArrayOptions,
  RectArrayOptions,
} from './cad/types';

export type SettingsTab = 'general' | 'navigation' | 'shortcuts' | 'thumbnails' | 'logs' | 'about';

export interface Toast {
  id: number;
  kind: 'info' | 'success' | 'warn' | 'error';
  key: MessageKey;
  params?: MessageParams;
  /** 提示里的操作按钮，例如「立即更新」 */
  action?: { key: MessageKey; run: () => void };
}

export type UpdateStatus =
  | { state: 'idle' | 'checking' | 'none' }
  | { state: 'available'; version: string; notes?: string; date?: string; releaseUrl?: string }
  | { state: 'downloading'; version: string; progress: number | null; notes?: string; date?: string; releaseUrl?: string }
  /** 已经在后台下载好，重启就能完成更新 */
  | { state: 'ready'; version: string; notes?: string; date?: string; releaseUrl?: string }
  | { state: 'installing'; version: string; progress: number | null; notes?: string; date?: string; releaseUrl?: string }
  | { state: 'error'; error: string; version?: string; notes?: string; date?: string; releaseUrl?: string };

export interface LoadingState {
  fileName: string;
  stage: LoadProgress['stage'];
  ratio?: number;
}

export const DEFAULT_PANEL_WIDTHS = { left: 288, right: 300 } as const;

const clampWidth = (v: unknown, min: number, max: number, fallback: number) =>
  typeof v === 'number' && Number.isFinite(v) ? Math.min(max, Math.max(min, Math.round(v))) : fallback;

export interface AppState {
  // 偏好（持久化）
  themePref: ThemePref;
  resolvedTheme: ResolvedTheme;
  lang: string;
  customPacks: Record<string, LanguagePack>;
  quality: MeshQuality;
  /** parts：零件清单（同时进入平铺视图）；clip：剖切面；dimension：专业尺寸标注 */
  panels: { tree: boolean; info: boolean; explode: boolean; measure: boolean; dimension: boolean; parts: boolean; clip: boolean };
  /** 左右侧边栏宽度（px） */
  panelWidths: { left: number; right: number };
  /** 左侧面板显示哪个标签页（模型树 / 动画） */
  leftTab: 'tree' | 'animation';
  /** 右侧面板显示哪个标签页 */
  rightTab: 'info' | 'material' | 'render';
  customMaterials: MaterialDef[];
  renderSettings: RenderSettings;
  /** 说明书视图：填充和线宽 */
  illustration: IllustrationSettings;
  /** 单视图 / 四视图（主视图、左视图、俯视图 + 三维） */
  layout: 'single' | 'quad';
  /** 四视图里三个辅助视图的方向（左上、右上、左下） */
  quadViews: StandardView[];
  /** 视图操作方式（照搬哪个软件的鼠标 / 键盘习惯） */
  navPreset: NavPresetId;
  invertWheel: boolean;
  /** 桌面版：发现新版本时自动在后台下载，下好后提示重启 */
  autoUpdate: boolean;
  /** 用户选择「跳过此版本」的版本号（启动静默检查不重复弹窗） */
  skippedUpdateVersion: string | null;
  /** 更新弹窗开关（参考 ShibaFont 布局，顶部含 16:9 广告位与更新日志/进度条） */
  updateDialogOpen: boolean;
  /** 自动查找到的本机材质库；'web' 表示网页版不能自动查找 */
  detectedLibraries: DetectedFolder[] | 'web' | 'searching' | null;
  /** 欢迎页隐藏的示例模型文件名 */
  hiddenSamples: string[];
  /** 图纸背景模式（跟随主题 / 黑底 / 白底） */
  drawingBg: DrawingBackground;
  /** 二维图纸旋转锁定 */
  drawing2dLock: boolean;
  /** 图纸文字搜索框开关 */
  drawingSearchOpen: boolean;

  // CAD 编辑模式
  cadEditMode: boolean;
  cadSessionMode: 'edit' | 'nest';
  cadWorkMode: CadWorkMode;
  cadDirty: boolean;
  cadTool: CadTool;
  cadCmdBuffer: string;
  cadLastCommand: string | null;
  cadPolygonSides: number;
  cadChamferDist: number;
  cadSheet: CadSheetConfig;
  cadMillToolDia: number;
  cadShowMillability: boolean;
  cadMeasureResult: { dist: number; dx: number; dy: number; angleDeg: number } | null;
  cadSelectedNodes: { entityId: number; index: number }[];
  cadInspectorTab: 'props' | 'check';
  cadActiveLayer: string;
  cadSelectedIds: number[];
  cadDocVersion: number;
  cadCursor: [number, number] | null;
  cadSnapEnabled: boolean;
  cadOrtho: boolean;
  cadGridVisible: boolean;
  cadToolbarCols: 1 | 2;
  cadGridStep: number;
  cadNudgeStep: number;
  cadFilletType: CncFilletType;
  cadFilletMode: FilletInteractionMode;
  cadFilletScope: FilletBatchScope;
  cadFilletRadius: number;
  cadFilletClearance: number;
  cadFilletHint: string | null;
  cadOffsetDistance: number;
  cadShowOpenEndpoints: boolean;
  cadDuplicateHighlight: boolean;
  cadContextMenu: { x: number; y: number; cadX: number; cadY: number } | null;
  cadArrayPreview: { mode: 'rect' | 'polar'; rect: RectArrayOptions; polar: PolarArrayOptions };
  cadTextPrompt: { x: number; y: number } | null;
  cadNestingProgress: NestingProgress | null;
  cadNestingPlans: NestingPlanCandidate[];
  cadActiveNestingPlanId: string | null;

  // 视图
  displayMode: DisplayMode;
  projection: Projection;
  explodeMode: ExplodeMode;
  explode: number;
  manualExplode: ManualExplodeState;
  clip: ClipState;

  // 渲染
  renderMode: RenderMode;
  renderSamples: number;
  renderLoading: boolean;
  /** 正在渲染出图（0..1） */
  rendering: number | null;
  /** 选中对象的材质被修改时递增 */
  materialVersion: number;
  canUndo: boolean;
  canRedo: boolean;
  /** 按模型名称保存的场景视图页 / 视角书签 */
  bookmarks: Record<string, CameraBookmark[]>;
  /** 当前激活的场景视图页 id（新建引线标注时默认归属此页，null 表示全局工作态） */
  activeBookmarkId: string | null;
  /** 按模型名称自动持久化的引线标注与零件编号 */
  savedCallouts: Record<string, CalloutItem[]>;
  /** 按模型名称自动持久化的最新手动爆炸位移 */
  savedManualOffsets: Record<string, Record<string, [number, number, number]>>;

  // 零件清单 & 平铺
  partsReport: PartsReport | null;
  /** 正在分析零件（0..1） */
  partsAnalyzing: number | null;
  /** 平铺系数：0 = 装配状态，1 = 平铺 */
  tile: number;
  /** 平铺时相同零件叠成一摞 */
  tileStack: boolean;
  /** 平铺时显示编号和尺寸标注 */
  tileLabels: boolean;

  // 装配动画 & 模型自带动画
  assemblySettings: AssemblyUiSettings;
  assemblyPresets: Record<string, SavedAssemblyPreset>;
  assemblySteps: AssemblyStepItem[];
  assemblyState: AssemblyState;
  assemblyAnchor: ScreenAnchor | null;
  /** 正在导出动画（0..1） */
  assemblyExporting: number | null;
  /** 模型自带动画状态（glTF / FBX / Collada） */
  modelAnim: ModelAnimationState;
  /** 动画标签页当前视图：模型自带动画 / 装配动画 */
  animSubTab: 'model' | 'assembly';
  /** glTF KHR_materials_variants 当前材质变体下标（null = 默认） */
  materialVariant: number | null;
  /** 点云点大小（像素） */
  pointSize: number;

  // 测量
  measureTool: MeasureTool;
  measurements: Measurement[];
  measurePending: number;

  // 专业尺寸标注 & 三维引线标注
  annotationSubTab: 'dimension' | 'callout';
  dimensionsVisible: boolean;
  dimensionStyle: DimensionStyle;
  dimensionAuto: DimensionAutoConfig;
  dimensionTool: DimensionTool | null;
  dimensions: DimensionItem[];
  dimensionPending: number;
  dimensionSelected: string | null;
  calloutsVisible: boolean;
  calloutStyle: CalloutStyleConfig;
  calloutTool: 'point' | 'note' | null;
  callouts: CalloutItem[];
  calloutPending: boolean;
  calloutSelected: string | null;
  calloutEditingId: string | null;

  // 模型
  model: ModelInfo | null;
  stats: ModelStats | null;
  tree: TreeNode | null;
  /** 模型树内容或可见性变化时递增，供派生数据刷新 */
  treeVersion: number;
  selection: number | null;
  selections: number[];
  loading: LoadingState | null;

  recent: RecentEntry[];
  update: UpdateStatus;
  /** 引用的材质库 */
  libraries: MaterialLibrary[];
  /** 每个材质库的扫描结果 */
  libraryScans: Record<string, ScanResult | undefined>;
  /** 每个材质库能否读取（网页版刷新后需要重新授权） */
  libraryAccess: Record<string, boolean>;
  /** 正在扫描的材质库和进度 */
  libraryScanning: Record<string, number | undefined>;
  /** 在线访客（只有页面由 ShibaLens 服务提供时才有） */
  presence: import('./presence').PresenceClient[];
  /** 画面同步开着（主机在共享面板里开关） */
  sync: boolean;
  /** 访客自己是否跟随同步（可以暂停，自己随便看） */
  syncFollow: boolean;
  /** 访问密码：unknown = 还在检查；required = 访客要先输入密码；ok = 通过了（或不需要） */
  shareAuth: 'unknown' | 'required' | 'ok';
  /** 在线访客最近一次操作的时间（访客 id → Date.now()），用来点亮头像 */
  presenceActive: Record<string, number>;

  // 其他界面状态
  settingsOpen: boolean;
  settingsTab: SettingsTab;
  shareOpen: boolean;
  exportPageOpen: boolean;
  export3dOpen: boolean;
  exportStudioOpen: boolean;
  /** PDF 预览导出工作室模式：null = 关闭，'view' = 视图/线稿 PDF，'bom' = 零件清单 PDF */
  exportPdfMode: null | 'view' | 'bom';
  /** 持久化的 PDF 导出偏好（公司名、制图人、纸张、线宽与图框偏好） */
  pdfPrefs: PdfExportPrefs;
  toasts: Toast[];
}

/** 国标第一角画法：主视图在左上，左视图在右上，俯视图在左下 */
export const DEFAULT_QUAD_VIEWS: StandardView[] = ['front', 'left', 'top'];

const KEYS = {
  theme: 'shibalens.theme',
  lang: 'shibalens.lang',
  packs: 'shibalens.languagePacks',
  quality: 'shibalens.quality',
  panels: 'shibalens.panels',
  materials: 'shibalens.materials',
  render: 'shibalens.render',
  illustration: 'shibalens.illustration',
  layout: 'shibalens.layout',
  quadViews: 'shibalens.quadViews',
  navPreset: 'shibalens.navPreset',
  invertWheel: 'shibalens.invertWheel',
  autoUpdate: 'shibalens.autoUpdate',
  skippedUpdateVersion: 'shibalens.skippedUpdateVersion',
  tileStack: 'shibalens.tileStack',
  tileLabels: 'shibalens.tileLabels',
  hiddenSamples: 'shibalens.hiddenSamples',
  bookmarks: 'shibalens.bookmarks',
  panelWidths: 'shibalens.panelWidths',
  drawingBg: 'shibalens.drawingBg',
  cadToolbarCols: 'shibalens.cadToolbarCols',
  assembly: 'shibalens.assembly',
  assemblyPresets: 'shibalens.assemblyPresets',
  dimensionStyle: 'shibalens.dimensionStyle',
  calloutStyle: 'shibalens.calloutStyle',
  savedCallouts: 'shibalens.savedCallouts',
  savedManualOffsets: 'shibalens.savedManualOffsets',
  pdfPrefs: 'shibalens.pdfPrefs',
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
  // 爆炸 / 测量 / 剖切 / 尺寸标注面板不跨会话保留，避免一打开就处在编辑模式
  panels: { ...readJson(KEYS.panels, { tree: !narrow, info: !narrow }), explode: false, measure: false, dimension: false, parts: false, clip: false },
  panelWidths: (() => {
    const saved = readJson<{ left?: unknown; right?: unknown }>(KEYS.panelWidths, {});
    return {
      left: clampWidth(saved.left, 220, 520, DEFAULT_PANEL_WIDTHS.left),
      right: clampWidth(saved.right, 260, 560, DEFAULT_PANEL_WIDTHS.right),
    };
  })(),
  leftTab: 'tree',
  rightTab: 'info',
  customMaterials: readJson<MaterialDef[]>(KEYS.materials, []),
  illustration: { ...DEFAULT_ILLUSTRATION, ...readJson<Partial<IllustrationSettings>>(KEYS.illustration, {}) },
  layout: storage.get(KEYS.layout) === 'quad' ? 'quad' : 'single',
  quadViews: (() => {
    const v = readJson<StandardView[]>(KEYS.quadViews, []);
    return Array.isArray(v) && v.length === 3 ? v : [...DEFAULT_QUAD_VIEWS];
  })(),
  navPreset: navPreset(storage.get(KEYS.navPreset) ?? 'default').id,
  invertWheel: storage.get(KEYS.invertWheel) === '1',
  autoUpdate: storage.get(KEYS.autoUpdate) !== '0',
  skippedUpdateVersion: storage.get(KEYS.skippedUpdateVersion) || null,
  updateDialogOpen: false,
  detectedLibraries: null,
  hiddenSamples: readJson<string[]>(KEYS.hiddenSamples, []),
  drawingBg: (() => {
    const bg = storage.get(KEYS.drawingBg);
    return bg === 'dark' || bg === 'light' || bg === 'theme' ? bg : 'theme';
  })(),
  drawing2dLock: true,
  drawingSearchOpen: false,

  cadEditMode: false,
  cadSessionMode: 'edit',
  cadWorkMode: 'design',
  cadDirty: false,
  cadTool: 'select',
  cadCmdBuffer: '',
  cadLastCommand: null,
  cadPolygonSides: 6,
  cadChamferDist: 3,
  cadSheet: { enabled: false, width: 1220, height: 2440, margin: 10 },
  cadMillToolDia: 6,
  cadShowMillability: false,
  cadMeasureResult: null,
  cadSelectedNodes: [],
  cadInspectorTab: 'props',
  cadActiveLayer: '0',
  cadSelectedIds: [],
  cadDocVersion: 0,
  cadCursor: null,
  cadSnapEnabled: true,
  cadOrtho: false,
  cadGridVisible: false,
  cadToolbarCols: storage.get(KEYS.cadToolbarCols) === '2' ? 2 : 1,
  cadGridStep: 10,
  cadNudgeStep: 1,
  cadFilletType: 'dogbone',
  cadFilletMode: 'manual',
  cadFilletScope: 'innerRightAngles',
  cadFilletRadius: 3,
  cadFilletClearance: 0,
  cadFilletHint: null,
  cadOffsetDistance: 5,
  cadShowOpenEndpoints: false,
  cadDuplicateHighlight: false,
  cadContextMenu: null,
  cadArrayPreview: {
    mode: 'rect',
    rect: { rows: 2, cols: 3, spacingMode: 'gap', dx: 10, dy: 10, stagger: false },
    polar: { center: { x: 0, y: 0 }, count: 6, totalAngleDeg: 360, rotateItems: true },
  },
  cadTextPrompt: null,
  cadNestingProgress: null,
  cadNestingPlans: [],
  cadActiveNestingPlanId: null,
  renderSettings: { ...DEFAULT_RENDER_SETTINGS, ...readJson<Partial<RenderSettings>>(KEYS.render, {}), environment: (() => {
    // 自定义 HDR 不会保存，下次启动回到默认环境
    const env = readJson<Partial<RenderSettings>>(KEYS.render, {}).environment;
    return env && env !== 'custom' ? env : DEFAULT_RENDER_SETTINGS.environment;
  })() },

  renderMode: 'raster',
  renderSamples: 0,
  renderLoading: false,
  rendering: null,
  materialVersion: 0,
  canUndo: false,
  canRedo: false,
  bookmarks: readJson<Record<string, CameraBookmark[]>>(KEYS.bookmarks, {}),
  activeBookmarkId: null,
  savedCallouts: readJson<Record<string, CalloutItem[]>>(KEYS.savedCallouts, {}),
  savedManualOffsets: readJson<Record<string, Record<string, [number, number, number]>>>(KEYS.savedManualOffsets, {}),

  displayMode: 'illustration',
  projection: 'perspective',
  explodeMode: 'hierarchical',
  explode: 0,
  manualExplode: { ...IDLE_MANUAL_EXPLODE },
  clip: { ...DEFAULT_CLIP },

  partsReport: null,
  partsAnalyzing: null,
  tile: 0,
  tileStack: storage.get(KEYS.tileStack) === '1',
  tileLabels: storage.get(KEYS.tileLabels) !== '0',

  assemblySettings: (() => {
    const saved = readJson<Partial<AssemblyUiSettings>>(KEYS.assembly, {});
    return {
      ...DEFAULT_ASSEMBLY_SETTINGS,
      ...saved,
      playbackSpeed: clampAssemblySpeed(saved.playbackSpeed ?? DEFAULT_ASSEMBLY_SETTINGS.playbackSpeed),
    };
  })(),
  assemblyPresets: readJson<Record<string, SavedAssemblyPreset>>(KEYS.assemblyPresets, {}),
  assemblySteps: [],
  assemblyState: { ...IDLE_ASSEMBLY_STATE },
  assemblyAnchor: null,
  assemblyExporting: null,
  modelAnim: { ...IDLE_MODEL_ANIMATION_STATE },
  animSubTab: 'assembly',
  materialVariant: null,
  pointSize: 2.5,

  measureTool: 'distance',
  measurements: [],
  measurePending: 0,

  annotationSubTab: 'dimension',
  dimensionsVisible: false,
  dimensionStyle: { ...DEFAULT_DIMENSION_STYLE, ...readJson<Partial<DimensionStyle>>(KEYS.dimensionStyle, {}) },
  dimensionAuto: { ...DEFAULT_DIMENSION_AUTO, axisOffsets: { ...DEFAULT_DIMENSION_AUTO.axisOffsets } },
  dimensionTool: null,
  dimensions: [],
  dimensionPending: 0,
  dimensionSelected: null,
  calloutsVisible: true,
  calloutStyle: { ...DEFAULT_CALLOUT_STYLE, ...readJson<Partial<CalloutStyleConfig>>(KEYS.calloutStyle, {}) },
  calloutTool: null,
  callouts: [],
  calloutPending: false,
  calloutSelected: null,
  calloutEditingId: null,

  model: null,
  stats: null,
  tree: null,
  treeVersion: 0,
  selection: null,
  selections: [],
  loading: null,

  recent: [],
  update: { state: 'idle' },
  presence: [],
  sync: false,
  syncFollow: true,
  shareAuth: 'unknown',
  presenceActive: {},
  libraries: [],
  libraryScans: {},
  libraryAccess: {},
  libraryScanning: {},

  settingsOpen: false,
  settingsTab: 'general',
  shareOpen: false,
  exportPageOpen: false,
  export3dOpen: false,
  exportStudioOpen: false,
  exportPdfMode: null,
  pdfPrefs: { ...DEFAULT_PDF_PREFS, ...readJson<Partial<PdfExportPrefs>>(KEYS.pdfPrefs, {}) },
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
  if (s.panels !== prev.panels) storage.set(KEYS.panels, JSON.stringify({ tree: s.panels.tree, info: s.panels.info }));
  if (s.panelWidths !== prev.panelWidths) storage.set(KEYS.panelWidths, JSON.stringify(s.panelWidths));
  if (s.customMaterials !== prev.customMaterials) storage.set(KEYS.materials, JSON.stringify(s.customMaterials));
  if (s.renderSettings !== prev.renderSettings) storage.set(KEYS.render, JSON.stringify(s.renderSettings));
  if (s.illustration !== prev.illustration) storage.set(KEYS.illustration, JSON.stringify(s.illustration));
  if (s.layout !== prev.layout) storage.set(KEYS.layout, s.layout);
  if (s.quadViews !== prev.quadViews) storage.set(KEYS.quadViews, JSON.stringify(s.quadViews));
  if (s.navPreset !== prev.navPreset) storage.set(KEYS.navPreset, s.navPreset);
  if (s.invertWheel !== prev.invertWheel) storage.set(KEYS.invertWheel, s.invertWheel ? '1' : '0');
  if (s.autoUpdate !== prev.autoUpdate) storage.set(KEYS.autoUpdate, s.autoUpdate ? '1' : '0');
  if (s.skippedUpdateVersion !== prev.skippedUpdateVersion) {
    if (s.skippedUpdateVersion) storage.set(KEYS.skippedUpdateVersion, s.skippedUpdateVersion);
    else storage.remove(KEYS.skippedUpdateVersion);
  }
  if (s.tileStack !== prev.tileStack) storage.set(KEYS.tileStack, s.tileStack ? '1' : '0');
  if (s.tileLabels !== prev.tileLabels) storage.set(KEYS.tileLabels, s.tileLabels ? '1' : '0');
  if (s.hiddenSamples !== prev.hiddenSamples) storage.set(KEYS.hiddenSamples, JSON.stringify(s.hiddenSamples));
  if (s.bookmarks !== prev.bookmarks) storage.set(KEYS.bookmarks, JSON.stringify(s.bookmarks));
  if (s.drawingBg !== prev.drawingBg) storage.set(KEYS.drawingBg, s.drawingBg);
  if (s.cadToolbarCols !== prev.cadToolbarCols) storage.set(KEYS.cadToolbarCols, String(s.cadToolbarCols));
  if (s.assemblySettings !== prev.assemblySettings) storage.set(KEYS.assembly, JSON.stringify(s.assemblySettings));
  if (s.assemblyPresets !== prev.assemblyPresets) storage.set(KEYS.assemblyPresets, JSON.stringify(s.assemblyPresets));
  if (s.dimensionStyle !== prev.dimensionStyle) storage.set(KEYS.dimensionStyle, JSON.stringify(s.dimensionStyle));
  if (s.calloutStyle !== prev.calloutStyle) storage.set(KEYS.calloutStyle, JSON.stringify(s.calloutStyle));
  if (s.savedCallouts !== prev.savedCallouts) storage.set(KEYS.savedCallouts, JSON.stringify(s.savedCallouts));
  if (s.savedManualOffsets !== prev.savedManualOffsets) storage.set(KEYS.savedManualOffsets, JSON.stringify(s.savedManualOffsets));
  if (s.pdfPrefs !== prev.pdfPrefs) storage.set(KEYS.pdfPrefs, JSON.stringify(s.pdfPrefs));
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
export function toast(
  kind: Toast['kind'],
  key: MessageKey,
  params?: MessageParams,
  durationMs = kind === 'error' ? 7000 : 3500,
  action?: Toast['action'],
): void {
  const id = ++toastId;
  setState((s) => ({ toasts: [...s.toasts.slice(-3), { id, kind, key, params, action }] }));
  setTimeout(() => dismissToast(id), durationMs);
}

export function dismissToast(id: number): void {
  setState((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) }));
}
