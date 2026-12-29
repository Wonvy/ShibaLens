import * as THREE from 'three';
import CameraControls from 'camera-controls';
import { acceleratedRaycast, computeBoundsTree, disposeBoundsTree } from 'three-mesh-bvh';
import { Emitter } from './emitter';
import {
  advanceAssemblyTime,
  AssemblyController,
  clampAssemblySpeed,
  collectAssemblyPartsMeta,
  computeAssemblyDuration,
  IDLE_ASSEMBLY_STATE,
} from './assembly';
import { IDLE_MODEL_ANIMATION_STATE, ModelAnimationController } from './clipAnimation';
import { exportObject3D, type Export3dResult } from './exporters';
import { ExplodeController } from './explode';
import { analyzeParts, type PartFrame } from './parts';
import {
  extractPartContours2D,
  layoutCadParts2D,
  type CadPart2D,
  type ShibaLensCadPayload,
} from './part2d';
import { PartThumbnails } from './partpreview';
import { groupOrientationFixes, TileController, type TileItem } from './tile';
import { createEnvironment, loadEnvironmentFile } from './environments';
import { applyLibraryTextures, clearLibraryTextureCache, createPhysicalMaterial, ensureBoxUVs, hasTextures, updatePhysicalMaterial } from './materials';
import { MeasureController, type SnapPoint } from './measure';
import { DimensionController, DIM_FONT_FAMILY, drawDimensionsToCanvas, projectWorldPoint, renderDimensionsToSvg, type DimensionColorContext } from './dimensions';
import {
  CalloutController,
  computePartTopLocalAnchor,
  drawCalloutsToCanvas,
  renderCalloutsToSvg,
  resolvePartDefaultLayerName,
  resolvePartObjectName,
} from './callouts';
import { MoveGizmoController, selectPartsInScreenRect, type GizmoDragSession, type GizmoHandle } from './gizmo';
import { QuickMeasure, type QuickCircleSource, type QuickHit } from './quickmeasure';
import { AuxView } from './auxview';
import { createSharpEdgesGeometry } from './edges';
import { extractLineArt, type LineArt, type LineArtOptions } from './lineart';
import { OUTLINE_LAYER, OutlinePass, resolveIllustrationPreviewStyle, type OutlineOptions } from './outline';
import { MaterialPreview } from './preview';
import { ViewCube } from './viewcube';
import {
  areaAndVolume,
  boxOf,
  cloneForExport,
  collectParts,
  contentChildren,
  disposeObject,
  forEachLine,
  forEachMesh,
  forEachPoints,
  forEachRenderable,
  isAncestorOrSelf,
  isInternal,
  isLineObject,
  isPart,
  isPointsObject,
  isRenderableMesh,
  normalizeModel,
  pointCount,
  segmentCount,
  triangleCount,
} from './model';
import type {
  AssemblyConfig,
  AssemblyPartMeta,
  AssemblyState,
  CalloutItem,
  CalloutLabelSource,
  CalloutStyleConfig,
  CameraState,
  ClipState,
  DisplayMode,
  DrawingBackground,
  DrawingTextHit,
  ExplodeMode,
  Export3dOptions,
  ExportQuality,
  IllustrationSettings,
  ManualExplodeState,
  ManualExplodeTool,
  MaterialDef,
  ModelAnimationClipInfo,
  ModelAnimationState,
  NavBinding,
  NavModifier,
  PartsReport,
  ProjectedCallout2D,
  RenderImageOptions,
  RenderMode,
  RenderSettings,
  SceneCamera,
  ScreenAnchor,
  TextureResolver,
  MeasureFormatter,
  MeasureTool,
  Measurement,
  DimensionAutoConfig,
  DimensionFormatter,
  DimensionItem,
  DimensionStyle,
  DimensionTool,
  ProjectedDimension2D,
  ModelInfo,
  ModelStats,
  ObjectInfo,
  Projection,
  StandardView,
  TileLabel,
  TileOptions,
  TreeNode,
  ViewerEventMap,
  ViewerTheme,
} from './types';

CameraControls.install({ THREE });
THREE.BufferGeometry.prototype.computeBoundsTree = computeBoundsTree;
THREE.BufferGeometry.prototype.disposeBoundsTree = disposeBoundsTree;
THREE.Mesh.prototype.raycast = acceleratedRaycast;

type PathTracer = import('three-gpu-pathtracer').WebGLPathTracer;

export const DEFAULT_RENDER_SETTINGS: RenderSettings = {
  environment: 'neutral',
  environmentIntensity: 1,
  environmentRotation: 0,
  background: 'theme',
  backgroundColor: '#20232a',
  groundShadow: false,
  headlight: true,
  toneMapping: 'neutral',
  exposure: 1,
};

const TONE_MAPPING: Record<RenderSettings['toneMapping'], THREE.ToneMapping> = {
  neutral: THREE.NeutralToneMapping,
  aces: THREE.ACESFilmicToneMapping,
  agx: THREE.AgXToneMapping,
};

export const DEFAULT_VIEWER_THEME: ViewerTheme = {
  edgeOnSurface: '#1c2230',
  lineOnBackground: '#2a3346',
  hiddenLineFill: '#f4f6f9',
  selection: '#ff8a1f',
  measure: '#0d7cff',
  screenshotBackground: '#eef1f5',
  environmentIntensity: 0.85,
};

export const DEFAULT_ILLUSTRATION: IllustrationSettings = { fill: 'shaded', lineWidth: 1.5, tangentEdges: true, simplify: 'auto' };
export const DEFAULT_CLIP: ClipState = { enabled: false, axis: 'y', position: 0.5, flip: false, showPlane: true };

/** 说明书视图：白纸、黑线，不跟随界面主题（看到的就是打印出来的） */
const PAPER = '#ffffff';
const INK = '#17191e';

export type ResolvedViewportBackground =
  | { kind: 'transparent' }
  | { kind: 'clear'; color: number | string; hex: string }
  | { kind: 'environment' }
  | { kind: 'color'; hex: string };

/** 解析 WebGL 视口背景：无模型与平面图纸不受 3D 渲染背景或说明书模式污染 */
export function resolveViewportBackground(params: {
  hasModel: boolean;
  isDrawing: boolean;
  displayMode: DisplayMode;
  renderMode: RenderMode;
  drawingBg: DrawingBackground;
  renderBg: RenderSettings['background'];
  renderBgColor: string;
}): ResolvedViewportBackground {
  if (!params.hasModel) return { kind: 'transparent' };
  if (params.isDrawing) {
    if (params.drawingBg === 'dark') return { kind: 'clear', color: 0x16181d, hex: '#16181d' };
    if (params.drawingBg === 'light') return { kind: 'clear', color: 0xffffff, hex: '#ffffff' };
    return { kind: 'transparent' };
  }
  if (params.displayMode === 'illustration' && params.renderMode === 'raster') {
    return { kind: 'clear', color: PAPER, hex: PAPER };
  }
  if (params.renderBg === 'environment') return { kind: 'environment' };
  if (params.renderBg === 'color') return { kind: 'color', hex: params.renderBgColor };
  return { kind: 'transparent' };
}

/** 说明书视图用的 matcap：左上方亮、边缘淡淡的灰，不依赖灯光 */
function createMatcap(): THREE.Texture {
  const size = 256;
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  const g = ctx.createRadialGradient(size * 0.4, size * 0.34, size * 0.04, size * 0.5, size * 0.5, size * 0.52);
  g.addColorStop(0, '#ffffff');
  g.addColorStop(0.55, '#f3f4f6');
  g.addColorStop(0.85, '#dcdfe4');
  g.addColorStop(1, '#c9cdd4');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, size, size);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

/** 默认的视图操作：左键 / 中键旋转，右键平移，Shift + 拖动平移，Ctrl + 中键缩放，滚轮缩放 */
export const DEFAULT_NAVIGATION: NavBinding[] = [
  { button: 'left', action: 'rotate' },
  { button: 'middle', action: 'rotate' },
  { button: 'right', action: 'pan' },
  { button: 'left', modifier: 'shift', action: 'pan' },
  { button: 'middle', modifier: 'shift', action: 'pan' },
  { button: 'middle', modifier: 'ctrl', action: 'zoom' },
];

/** 方位角取最短路径（camera-controls 的方位角是累加的，直接转过去可能多绕一圈） */
function nearestAngle(current: number, target: number): number {
  const twoPi = Math.PI * 2;
  let d = (target - current) % twoPi;
  if (d > Math.PI) d -= twoPi;
  if (d < -Math.PI) d += twoPi;
  return current + d;
}

/** 标准视图对应的相机方向（世界坐标，Y 轴朝上；Z 轴朝上的模型已在加载时转正） */
const VIEW_DIRECTIONS: Record<StandardView, [number, number, number]> = {
  front: [0, 0, 1],
  back: [0, 0, -1],
  right: [1, 0, 0],
  left: [-1, 0, 0],
  top: [0, 1, 0],
  bottom: [0, -1, 0],
  iso: [1, 0.8, 1],
};

/** 边线角度阈值：相邻面夹角超过这个值才画边 */
const EDGE_THRESHOLD_DEG = 25;

/** 1 个模型单位是多少毫米 */
const MM_PER_UNIT: Record<ModelInfo['unit'], number | null> = { mm: 1, cm: 10, m: 1000, inch: 25.4, unknown: null };

/** 吸附半径（屏幕像素） */
const SNAP_POINT_PX = 11;
const SNAP_EDGE_PX = 7;

interface ModeMaterials {
  selected: THREE.MeshStandardMaterial;
  wire: THREE.MeshBasicMaterial;
  wireSelected: THREE.MeshBasicMaterial;
  hiddenFill: THREE.MeshBasicMaterial;
  hiddenFillSelected: THREE.MeshBasicMaterial;
  edgeSurface: THREE.LineBasicMaterial;
  edgeLine: THREE.LineBasicMaterial;
  edgeXray: THREE.LineBasicMaterial;
  edgeSelected: THREE.LineBasicMaterial;
  lineSelected: THREE.LineBasicMaterial;
  /** 着色模式下的选中效果：半透明叠色，不遮挡零件本身的材质 */
  selectOverlay: THREE.MeshBasicMaterial;
  illusWhite: THREE.MeshBasicMaterial;
  illusShaded: THREE.MeshMatcapMaterial;
  illusSelected: THREE.MeshMatcapMaterial;
  edgeInk: THREE.LineBasicMaterial;
  /** 相切边：比折边淡一些，和 CAD 工程图的习惯一致 */
  tangentInk: THREE.LineBasicMaterial;
  tangentLine: THREE.LineBasicMaterial;
}

function createModeMaterials(matcap: THREE.Texture): ModeMaterials {
  const offset = { polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1 };
  return {
    illusWhite: new THREE.MeshBasicMaterial({ color: PAPER, side: THREE.DoubleSide, ...offset }),
    illusShaded: new THREE.MeshMatcapMaterial({ matcap, side: THREE.DoubleSide, ...offset }),
    illusSelected: new THREE.MeshMatcapMaterial({ matcap, side: THREE.DoubleSide, ...offset }),
    edgeInk: new THREE.LineBasicMaterial({ color: INK, transparent: true, opacity: 1, depthWrite: false }),
    tangentInk: new THREE.LineBasicMaterial({ color: INK, transparent: true, opacity: 0.3, depthWrite: false }),
    tangentLine: new THREE.LineBasicMaterial({ transparent: true, opacity: 0.5 }),
    selected: new THREE.MeshStandardMaterial({ roughness: 0.45, metalness: 0.05, side: THREE.DoubleSide, ...offset }),
    wire: new THREE.MeshBasicMaterial({ wireframe: true }),
    wireSelected: new THREE.MeshBasicMaterial({ wireframe: true }),
    hiddenFill: new THREE.MeshBasicMaterial({ side: THREE.DoubleSide, ...offset }),
    hiddenFillSelected: new THREE.MeshBasicMaterial({ side: THREE.DoubleSide, ...offset }),
    edgeSurface: new THREE.LineBasicMaterial(),
    edgeLine: new THREE.LineBasicMaterial(),
    edgeXray: new THREE.LineBasicMaterial({ transparent: true, opacity: 0.45, depthWrite: false }),
    edgeSelected: new THREE.LineBasicMaterial(),
    lineSelected: new THREE.LineBasicMaterial(),
    selectOverlay: new THREE.MeshBasicMaterial({
      transparent: true,
      opacity: 0.22,
      depthWrite: false,
      side: THREE.DoubleSide,
      polygonOffset: true,
      polygonOffsetFactor: -1,
      polygonOffsetUnits: -1,
    }),
  };
}

/**
 * 3D 视口。不依赖任何 UI 框架：React / Vue / 桌面端外壳都只通过这个类的方法和事件交互。
 */
export class Viewer {
  readonly events = new Emitter<ViewerEventMap>();

  private readonly renderer: THREE.WebGLRenderer;
  private readonly scene = new THREE.Scene();
  private readonly perspCam: THREE.PerspectiveCamera;
  private readonly orthoCam: THREE.OrthographicCamera;
  private readonly controls: CameraControls;
  private readonly headlight = new THREE.DirectionalLight(0xffffff, 1.4);
  /** 装配动画绕模型中心旋转用的枢轴（未开启动画时保持单位变换） */
  private readonly animPivot = new THREE.Group();
  /** 处理 Z 轴朝上的模型：整体旋转到 three.js 的 Y 轴朝上 */
  private readonly wrapper = new THREE.Group();
  private readonly assembly = new AssemblyController();
  private assemblyConfig: AssemblyConfig | null = null;
  private assemblyState: AssemblyState = { ...IDLE_ASSEMBLY_STATE };
  private assemblyLoop = true;
  private assemblySpeed = 1;
  private assemblyCapturing = false;
  private readonly clipAnim = new ModelAnimationController();
  private lastModelAnimEmit = 0;
  private activeMaterialVariant: number | null = null;
  private pointSize = 2.5;
  private envTexture: THREE.Texture;
  private customEnvironment: THREE.Texture | null = null;
  private renderSettings: RenderSettings = { ...DEFAULT_RENDER_SETTINGS };
  /** 地面：实时渲染用 ShadowMaterial 接收阴影，光线追踪用 matte 材质当阴影接收面 */
  private readonly ground: THREE.Mesh;
  private readonly groundShadowMaterial = new THREE.ShadowMaterial({ opacity: 0.3 });
  private readonly groundMatteMaterial = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 1 });
  private readonly shadowLight = new THREE.DirectionalLight(0xffffff, 0);
  private preview: MaterialPreview | null = null;
  private textureResolver: TextureResolver | null = null;
  private pathTracer: PathTracer | null = null;
  private renderMode: RenderMode = 'raster';
  private ptSceneDirty = false;
  private ptMaterialsDirty = false;
  private ptSceneChangedAt = 0;
  private ptMaxSamples = 2000;
  private lastSampleEmit = 0;
  private offline: { target: number; resolve: (b: Blob) => void; reject: (e: unknown) => void; onProgress?: (r: number) => void; restore: () => void } | null = null;
  private displayModeBeforeRender: DisplayMode | null = null;
  private readonly matcap = createMatcap();
  private readonly mats = createModeMaterials(this.matcap);
  private readonly xrayCache = new Map<THREE.Material, THREE.Material>();
  private readonly illusCache = new Map<THREE.Material, THREE.Material>();
  private illustration: IllustrationSettings = { ...DEFAULT_ILLUSTRATION };
  private outline: OutlinePass | null = null;
  private viewCube: ViewCube | null = null;
  /** 四视图里的辅助视图（主视图 / 左视图 / 俯视图） */
  private auxViews: AuxView[] = [];
  private auxPending = false;
  private auxFitDirty = true;
  private navBindings: NavBinding[] = DEFAULT_NAVIGATION;
  /** 快速测量（图纸）：悬停显示水平 / 竖直净距 */
  private readonly quick: QuickMeasure;
  private quickActive = false;
  private quickDirty = true;
  private quickPointer: { x: number; y: number } | null = null;
  private measureFormatter: MeasureFormatter | null = null;
  private readonly edgesCache = new Map<THREE.BufferGeometry, THREE.BufferGeometry>();
  private readonly tangentCache = new Map<THREE.BufferGeometry, THREE.BufferGeometry>();
  private readonly explode = new ExplodeController();
  /** 零件分析结果（打开零件清单时才算，换模型时清掉） */
  private parts: { report: PartsReport; frames: Map<number, PartFrame> } | null = null;
  private partsTask: { model: THREE.Object3D; promise: Promise<PartsReport | null> } | null = null;
  private partThumbs: PartThumbnails | null = null;
  private readonly thumbCache = new Map<string, string>();
  private readonly tile: TileController;
  private tileOptions: TileOptions = { stack: false };
  private tileFactor = 0;
  private tileAnim: { from: number; to: number; start: number; duration: number } | null = null;
  private readonly measure: MeasureController;
  private readonly dimensions: DimensionController;
  private readonly callouts: CalloutController;
  private readonly gizmo: MoveGizmoController;
  private dimBoxCache: THREE.Box3 | null = null;
  private dimBoxDirty = true;
  private dimDrag: {
    dim: ProjectedDimension2D;
    startX: number;
    startY: number;
    startOffset: number;
    moved: boolean;
  } | null = null;
  private calloutDrag: {
    callout: ProjectedCallout2D;
    startX: number;
    startY: number;
    startOffset: [number, number];
    moved: boolean;
  } | null = null;
  private gizmoDrag: {
    session: GizmoDragSession;
    leafIds: number[];
    baseOffsets: Map<number, [number, number, number]>;
    beforeByPath: Record<string, [number, number, number]>;
    moved: boolean;
  } | null = null;
  private marqueeDrag: {
    startX: number;
    startY: number;
    additive: boolean;
  } | null = null;
  private gizmoDeltaFormatter: ((delta: [number, number, number], handle: GizmoHandle) => string) | null = null;
  private clip: ClipState = { ...DEFAULT_CLIP };
  private readonly clipPlane = new THREE.Plane(new THREE.Vector3(0, -1, 0), 0);
  private clipHelper: { group: THREE.Group; fill: THREE.Mesh; frame: THREE.LineLoop } | null = null;
  private readonly raycaster = new THREE.Raycaster();
  private readonly resizeObserver: ResizeObserver;

  private model: THREE.Object3D | null = null;
  private info: ModelInfo | null = null;
  private editMode = false;
  private drawing2dLock = true;
  private drawingBg: DrawingBackground = 'theme';
  private drawingLayouts: { name: string; root: THREE.Object3D; normalized?: boolean }[] = [];
  private drawingHighlight: THREE.LineLoop | null = null;
  private drawingHighlightTimer: ReturnType<typeof setTimeout> | null = null;
  private theme: ViewerTheme = DEFAULT_VIEWER_THEME;
  private displayMode: DisplayMode = 'illustration';
  private projection: Projection = 'perspective';
  private selectedId: number | null = null;
  private selectedIds: number[] = [];
  private manualExplodeActive = false;
  private manualExplodeTool: ManualExplodeTool = 'select';
  private explodeMode: ExplodeMode = 'hierarchical';
  private explodeFactor = 0;
  private explodeAnim: { from: number; to: number; start: number; duration: number } | null = null;
  private radius = 1;
  private orthoHeight = 2;
  private needsRender = true;
  private lastTime = performance.now();
  private raf = 0;
  private disposed = false;
  private pointerDown: { x: number; y: number } | null = null;
  /** 上一次轻点（触屏双击判断用） */
  private lastTap: { t: number; x: number; y: number } | null = null;
  private lastPointerType = 'mouse';
  private hoverPointer: { clientX: number; clientY: number } | null = null;
  private hoverQueued = false;

  constructor(private readonly container: HTMLElement) {
    this.renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.renderer.setClearColor(0x000000, 0);
    this.renderer.toneMapping = THREE.NeutralToneMapping;
    this.renderer.localClippingEnabled = true;
    const canvas = this.renderer.domElement;
    Object.assign(canvas.style, { display: 'block', width: '100%', height: '100%', touchAction: 'none', outline: 'none' });
    container.appendChild(canvas);

    const { width, height } = this.size();
    this.perspCam = new THREE.PerspectiveCamera(40, width / height, 0.01, 1000);
    this.perspCam.position.set(3, 2.5, 3);
    this.orthoCam = new THREE.OrthographicCamera(-1, 1, 1, -1, -100, 100);
    this.animPivot.add(this.wrapper);
    this.scene.add(this.perspCam, this.orthoCam, this.animPivot);
    this.attachHeadlight(this.perspCam);

    this.envTexture = createEnvironment(DEFAULT_RENDER_SETTINGS.environment as 'neutral');
    this.scene.environment = this.envTexture;

    this.renderer.shadowMap.type = THREE.VSMShadowMap;
    this.shadowLight.castShadow = true;
    this.shadowLight.shadow.mapSize.set(2048, 2048);
    this.shadowLight.shadow.radius = 10;
    this.shadowLight.shadow.blurSamples = 16;
    this.shadowLight.shadow.bias = -0.0005;
    this.scene.add(this.shadowLight, this.shadowLight.target);
    (this.groundMatteMaterial as THREE.MeshStandardMaterial & { matte: boolean }).matte = true;
    this.ground = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), this.groundShadowMaterial);
    this.ground.rotation.x = -Math.PI / 2;
    this.ground.receiveShadow = true;
    this.ground.visible = false;
    this.ground.userData.slInternal = true;
    this.ground.raycast = () => {};
    this.scene.add(this.ground);

    this.measure = new MeasureController(container);
    this.scene.add(this.measure.group, this.explode.trailGroup);
    this.dimensions = new DimensionController(container);
    this.callouts = new CalloutController(container);
    this.gizmo = new MoveGizmoController(container);
    this.quick = new QuickMeasure(container);
    this.tile = new TileController(container, (id) => this.select(id));
    this.scene.add(this.tile.group);

    this.controls = new CameraControls(this.perspCam, canvas);
    this.controls.dollyToCursor = true;
    this.controls.smoothTime = 0.12;
    this.controls.draggingSmoothTime = 0.04;
    this.controls.addEventListener('update', () => {
      this.needsRender = true;
      this.events.emit('camera', null);
    });
    // 在 camera-controls 处理按下之前，按当前的修饰键决定这次拖动做什么
    container.addEventListener('pointerdown', this.onNavPointerDown, { capture: true });
    this.applyNavigation();

    this.setTheme(DEFAULT_VIEWER_THEME);

    this.resizeObserver = new ResizeObserver(() => this.onResize());
    this.resizeObserver.observe(container);
    this.onResize();

    canvas.addEventListener('pointerdown', this.onPointerDown);
    canvas.addEventListener('pointerup', this.onPointerUp);
    canvas.addEventListener('pointermove', this.onPointerMove);
    canvas.addEventListener('pointerleave', this.onPointerLeave);
    canvas.addEventListener('dblclick', this.onDoubleClick);

    this.raf = requestAnimationFrame(this.loop);
  }

  // ───────────────────────── 模型 ─────────────────────────

  getRenderer(): THREE.WebGLRenderer {
    return this.renderer;
  }

  setModel(
    root: THREE.Object3D,
    info: ModelInfo,
    extras?: {
      animations?: THREE.AnimationClip[];
      cameras?: SceneCamera[];
      materialVariants?: string[];
    },
  ): void {
    this.clearModel();
    const rawLayouts = root.userData.slLayouts as { name: string; root: THREE.Object3D }[] | undefined;
    const activeLayout = (root.userData.slActiveLayout as string | undefined) ?? rawLayouts?.[0]?.name;
    this.drawingLayouts = rawLayouts ? rawLayouts.map((l) => ({ name: l.name, root: l.root, normalized: l.root === root })) : [];
    const hasAnims = Boolean(extras?.animations?.length);
    const model = normalizeModel(root, info.name, { preserveHierarchy: hasAnims });
    if (!model.name) model.name = info.name;
    if (this.drawingLayouts.length) {
      const first = this.drawingLayouts.find((l) => l.root === root);
      if (first) {
        first.root = model;
        first.normalized = true;
      }
    }
    const animState = this.clipAnim.setClips(model, extras?.animations ?? []);
    this.activeMaterialVariant = null;
    this.activateModelRoot(model, {
      ...info,
      layouts: this.drawingLayouts.length > 1 ? this.drawingLayouts.map((l) => l.name) : undefined,
      activeLayout: this.drawingLayouts.length > 1 ? activeLayout : undefined,
      cameras: extras?.cameras?.length ? extras.cameras : info.cameras,
      materialVariants: extras?.materialVariants?.length ? extras.materialVariants : info.materialVariants,
      animations: animState.clips.length ? animState.clips : undefined,
    });
    this.events.emit('modelAnimation', animState);
    this.events.emit('materialVariant', null);
  }

  private activateModelRoot(model: THREE.Object3D, info: ModelInfo): void {
    this.model = model;
    this.wrapper.rotation.set(info.upAxis === 'Z' ? -Math.PI / 2 : 0, 0, 0);
    this.wrapper.add(model);
    this.wrapper.updateMatrixWorld(true);
    this.measure.setModelSpace(this.wrapper.matrixWorld.clone().invert());
    this.measure.setOriginOffset(model.userData.slOriginOffset as [number, number, number] | undefined);
    this.dimensions.setOriginOffset(model.userData.slOriginOffset as [number, number, number] | undefined);
    this.dimBoxDirty = true;
    this.dimensions.setModelSpace(this.wrapper.matrixWorld);
    this.dimensions.setOriginOffset(model.userData.slOriginOffset as [number, number, number] | undefined);
    this.dimBoxDirty = true;

    forEachMesh(model, (mesh) => {
      mesh.layers.enable(OUTLINE_LAYER);
      this.applyMaterials(mesh, false);
    });
    forEachPoints(model, (pts) => {
      const mat = pts.material as THREE.PointsMaterial;
      if (mat?.isPointsMaterial) {
        mat.size = this.pointSize;
        mat.sizeAttenuation = false;
      }
    });
    this.viewCube?.setAxesRotation(this.wrapper.quaternion);

    const sphere = boxOf(model).getBoundingSphere(new THREE.Sphere());
    this.radius = Math.max(sphere.radius, 1e-6);
    this.orthoHeight = this.radius * 2.5;
    this.controls.maxDistance = this.radius * 60;
    this.updateOrthoFrustum();

    // 平面图纸（例如二维 DXF / DWG）：沿上方向几乎没有厚度，默认俯视且锁定 2D 平移
    const size = this.modelBox(model).getSize(new THREE.Vector3());
    const thickness = info.upAxis === 'Z' ? size.z : size.y;
    const flatRatio = info.drawing ? 1e-3 : 1e-6;
    const flat = thickness <= Math.max(size.x, size.y, size.z) * flatRatio;
    this.info = { ...info, flat };
    this.drawing2dLock = flat;
    if (flat && this.renderMode === 'pathtrace') void this.setRenderMode('raster');
    this.applyBackground();
    this.applyAutoColors();
    this.applyDrawingColorContrast();
    this.applyNavigation();
    this.updateGround();
    this.markSceneDirty();
    this.auxFitDirty = true;
    this.quick.clear();
    this.setView(flat ? 'top' : 'iso', false);

    this.events.emit('model', this.info);
    this.events.emit('drawing2dLock', this.drawing2dLock);
    this.events.emit('tree', null);
    this.events.emit('explode', 0);
    this.emitManualExplodeState();
    this.syncDimensionItems();
    this.needsRender = true;
  }

  getDrawingLayouts(): string[] {
    return this.drawingLayouts.map((l) => l.name);
  }

  getActiveDrawingLayout(): string | null {
    return this.info?.activeLayout ?? null;
  }

  setDrawingLayout(name: string): void {
    if (!this.model || !this.info || this.info.activeLayout === name) return;
    const entry = this.drawingLayouts.find((l) => l.name === name);
    if (!entry) return;
    this.measure.clear();
    this.events.emit('measure', []);
    this.events.emit('measurePending', 0);
    this.dimensions.clearManual();
    this.dimBoxDirty = true;
    this.events.emit('dimensionPending', 0);
    this.events.emit('dimensionSelected', null);
    this.clearDrawingHighlight();
    if (this.assembly.active || this.assemblyState.playing) this.stopAssembly();
    if (this.selectedId !== null || this.selectedIds.length > 0) {
      this.selectedId = null;
      this.selectedIds = [];
      this.events.emit('selection', null);
      this.events.emit('selections', []);
    }
    this.wrapper.remove(this.model);
    if (!entry.normalized) {
      entry.root = normalizeModel(entry.root, this.info.name);
      if (!entry.root.name) entry.root.name = this.info.name;
      entry.normalized = true;
    }
    this.activateModelRoot(entry.root, { ...this.info, activeLayout: name });
  }

  clearModel(): void {
    if (!this.model) return;
    this.clearDrawingHighlight();
    this.clipAnim.dispose();
    this.activeMaterialVariant = null;
    this.assembly.reset();
    this.assemblyConfig = null;
    this.assemblyState = { ...IDLE_ASSEMBLY_STATE, loop: this.assemblyLoop, speed: this.assemblySpeed };
    this.clip = { ...DEFAULT_CLIP };
    this.tile.reset();
    this.tileAnim = null;
    if (this.tileFactor !== 0) {
      this.tileFactor = 0;
      this.events.emit('tile', 0);
    }
    this.parts = null;
    this.partsTask = null;
    this.thumbCache.clear();
    this.explode.reset();
    this.explodeAnim = null;
    this.explodeFactor = 0;
    this.measure.clear();
    this.measure.setOriginOffset(undefined);
    this.events.emit('measure', []);
    this.events.emit('measurePending', 0);
    this.dimensions.clearAll();
    this.dimensions.setOriginOffset(undefined);
    this.dimBoxCache = null;
    this.dimBoxDirty = true;
    this.events.emit('dimensions', []);
    this.events.emit('dimensionPending', 0);
    this.events.emit('dimensionSelected', null);
    this.callouts.clearAll();
    this.events.emit('callouts', []);
    this.events.emit('calloutSelected', null);
    this.events.emit('calloutPending', false);
    this.gizmo.setActive(false);
    this.gizmo.setMarquee(null);
    if (this.selectedId !== null || this.selectedIds.length > 0) {
      this.selectedId = null;
      this.selectedIds = [];
      this.events.emit('selection', null);
      this.events.emit('selections', []);
    }
    this.wrapper.remove(this.model);
    const disposedRoots = new Set<THREE.Object3D>([this.model]);
    disposeObject(this.model);
    for (const l of this.drawingLayouts) {
      if (!disposedRoots.has(l.root)) {
        disposedRoots.add(l.root);
        disposeObject(l.root);
      }
    }
    this.drawingLayouts = [];
    for (const g of this.edgesCache.values()) g.dispose();
    this.edgesCache.clear();
    for (const g of this.tangentCache.values()) g.dispose();
    this.tangentCache.clear();
    for (const m of this.xrayCache.values()) m.dispose();
    this.xrayCache.clear();
    for (const m of this.illusCache.values()) m.dispose();
    this.illusCache.clear();
    this.model = null;
    this.info = null;
    this.editMode = false;
    this.drawing2dLock = false;
    this.applyBackground();
    this.applyNavigation();
    this.updateClipPlane();
    this.events.emit('model', null);
    this.events.emit('tree', null);
    this.events.emit('assembly', { ...this.assemblyState });
    this.events.emit('modelAnimation', { ...IDLE_MODEL_ANIMATION_STATE });
    this.events.emit('materialVariant', null);
    this.needsRender = true;
  }

  getModelInfo(): ModelInfo | null {
    return this.info;
  }

  /** 修改上方向（用户发现模型躺倒时可以手动切换） */
  setUpAxis(axis: 'Y' | 'Z'): void {
    if (!this.model || !this.info) return;
    if (this.assembly.active) this.stopAssembly();
    const factor = this.explodeFactor;
    const savedManual = this.explode.getManualOffsetsSnapshot();
    this.explode.reset(true);
    const tiled = this.tile.active;
    this.tile.reset();
    this.info = { ...this.info, upAxis: axis };
    this.thumbCache.clear();
    this.wrapper.rotation.set(axis === 'Z' ? -Math.PI / 2 : 0, 0, 0);
    this.wrapper.updateMatrixWorld(true);
    this.explode.ensureRestParts(this.model);
    this.explode.setManualOffsetsSnapshot(savedManual);
    // 平铺是按世界坐标摆的：换了上方向要重新摆
    if (tiled) {
      this.prepareTile();
      this.tile.apply(this.tileFactor);
    }
    this.measure.setModelSpace(this.wrapper.matrixWorld.clone().invert());
    this.dimensions.setModelSpace(this.wrapper.matrixWorld);
    this.dimBoxDirty = true;
    this.viewCube?.setAxesRotation(this.wrapper.quaternion);
    if (factor > 0 || savedManual.size > 0) this.applyExplode(factor);
    this.updateGround();
    if (this.clip.enabled) this.updateClipPlane();
    this.markSceneDirty();
    this.syncDimensionItems();
    this.events.emit('model', this.info);
    this.fitAll(true);
  }

  // ───────────────────────── 显示模式 ─────────────────────────

  setDisplayMode(mode: DisplayMode): void {
    if (mode === this.displayMode) return;
    this.displayMode = mode;
    this.onDisplayModeChanged();
  }

  /** 显示模式变了：材质、背景、地面、图纸线颜色都要跟着变 */
  private onDisplayModeChanged(): void {
    this.refreshMaterials();
    this.applyBackground();
    this.applyAutoColors();
    this.applyDrawingColorContrast();
    this.updateGround();
  }

  getIllustration(): IllustrationSettings {
    return { ...this.illustration };
  }

  setIllustration(patch: Partial<IllustrationSettings>): void {
    const prev = this.illustration;
    this.illustration = { ...prev, ...patch };
    if (this.displayMode === 'illustration' && (this.illustration.fill !== prev.fill || this.illustration.tangentEdges !== prev.tangentEdges)) {
      this.refreshMaterials();
    }
    this.needsRender = true;
  }

  getDisplayMode(): DisplayMode {
    return this.displayMode;
  }

  setTheme(theme: ViewerTheme): void {
    this.theme = theme;
    const sel = new THREE.Color(theme.selection);
    this.mats.selected.color.copy(sel);
    this.mats.selected.emissive.copy(sel).multiplyScalar(0.25);
    this.mats.wire.color.set(theme.lineOnBackground);
    this.mats.wireSelected.color.copy(sel);
    this.mats.hiddenFill.color.set(theme.hiddenLineFill);
    this.mats.hiddenFillSelected.color.set(theme.hiddenLineFill).lerp(sel, 0.35);
    this.mats.edgeSurface.color.set(theme.edgeOnSurface);
    this.mats.edgeLine.color.set(theme.lineOnBackground);
    this.mats.edgeXray.color.set(theme.lineOnBackground);
    this.mats.tangentLine.color.set(theme.lineOnBackground);
    this.mats.edgeSelected.color.copy(sel);
    this.mats.lineSelected.color.copy(sel);
    this.mats.selectOverlay.color.copy(sel);
    this.mats.illusSelected.color.set(PAPER).lerp(sel, 0.4);
    if (this.clipHelper) {
      (this.clipHelper.fill.material as THREE.MeshBasicMaterial).color.copy(sel);
      (this.clipHelper.frame.material as THREE.LineBasicMaterial).color.copy(sel);
    }
    this.applyEnvironmentIntensity();
    this.measure.setColor(theme.measure);
    this.applyBackground();
    this.applyAutoColors();
    this.applyDrawingColorContrast();
    this.needsRender = true;
  }

  setDrawingBackground(mode: DrawingBackground): void {
    if (mode === this.drawingBg) return;
    this.drawingBg = mode;
    this.applyBackground();
    this.applyAutoColors();
    this.applyDrawingColorContrast();
    this.needsRender = true;
  }

  getDrawingBackground(): DrawingBackground {
    return this.drawingBg;
  }

  private isDrawingModel(): boolean {
    return !!(this.info?.drawing || this.info?.flat);
  }

  private isLightDrawingBackground(): boolean {
    if (this.isDrawingModel()) {
      if (this.drawingBg === 'dark') return false;
      if (this.drawingBg === 'light') return true;
    } else if (this.displayMode === 'illustration' && this.renderMode === 'raster') {
      return true;
    }
    const bg = new THREE.Color(this.theme.screenshotBackground);
    return 0.2126 * bg.r + 0.7152 * bg.g + 0.0722 * bg.b > 0.45;
  }

  /** CAD 图纸里的 7 号色：亮色背景画黑线，暗色背景画白线 */
  private applyAutoColors(): void {
    const isDrawing = this.isDrawingModel();
    const autoHex = isDrawing
      ? this.drawingBg === 'dark'
        ? '#f2f4f8'
        : this.drawingBg === 'light'
          ? '#1a1d24'
          : this.theme.lineOnBackground
      : this.displayMode === 'illustration' && this.renderMode === 'raster'
        ? INK
        : this.theme.lineOnBackground;
    this.model?.traverse((o) => {
      if (o.userData.slAutoColor !== true) return;
      const m = (o.userData.slOrig ?? (o as THREE.Mesh).material) as THREE.LineBasicMaterial | THREE.MeshBasicMaterial;
      m.color?.set(autoHex);
    });
  }

  /** 亮色背景下把高明度 CAD 色（黄、青、荧光绿等）适度压暗以保持可读性，切回暗底时无损恢复 */
  private applyDrawingColorContrast(): void {
    if (!this.model) return;
    const light = this.isLightDrawingBackground();
    const c = new THREE.Color();
    const hsl = { h: 0, s: 0, l: 0 };
    this.model.traverse((o) => {
      const g = (o as THREE.Mesh | THREE.LineSegments).geometry;
      if (!g) return;
      const srgb = g.userData.slSrgbColors as Float32Array | undefined;
      const attr = g.getAttribute('color') as THREE.BufferAttribute | undefined;
      if (!srgb || !attr) return;
      const out = attr.array as Float32Array;
      for (let i = 0; i + 2 < srgb.length; i += 3) {
        const r = srgb[i], gCol = srgb[i + 1], b = srgb[i + 2];
        if (light) {
          const lum = 0.2126 * r + 0.7152 * gCol + 0.0722 * b;
          if (lum > 0.52) {
            c.setRGB(r, gCol, b, THREE.SRGBColorSpace);
            c.getHSL(hsl, THREE.SRGBColorSpace);
            hsl.l = Math.min(hsl.l, 0.4);
            c.setHSL(hsl.h, hsl.s, hsl.l, THREE.SRGBColorSpace);
          } else {
            c.setRGB(r, gCol, b, THREE.SRGBColorSpace);
          }
        } else {
          c.setRGB(r, gCol, b, THREE.SRGBColorSpace);
        }
        out[i] = c.r;
        out[i + 1] = c.g;
        out[i + 2] = c.b;
      }
      attr.needsUpdate = true;
    });
    this.needsRender = true;
  }

  private refreshMaterials(): void {
    if (!this.model) return;
    const selectedRoots: THREE.Object3D[] = [];
    for (const id of this.selectedIds) {
      const obj = id === this.model.id ? this.model : this.model.getObjectById(id);
      if (obj) selectedRoots.push(obj);
    }
    const isSel = (o: THREE.Object3D) => selectedRoots.some((sel) => isAncestorOrSelf(sel, o));
    forEachMesh(this.model, (mesh) => this.applyMaterials(mesh, isSel(mesh)));
    forEachLine(this.model, (line) => {
      line.material = isSel(line) ? this.mats.lineSelected : (line.userData.slOrig as THREE.Material);
    });
    forEachPoints(this.model, (pts) => {
      const mat = pts.material as THREE.PointsMaterial;
      if (mat?.isPointsMaterial) {
        mat.size = isSel(pts) ? this.pointSize + 1 : this.pointSize;
      }
    });
    this.ptMaterialsDirty = true;
    this.needsRender = true;
  }

  private applyMaterials(mesh: THREE.Mesh, selected: boolean): void {
    const orig = mesh.userData.slOrig as THREE.Material | THREE.Material[];
    const pick = (m: THREE.Material) => this.materialFor(m, selected);
    mesh.material = Array.isArray(orig) ? orig.map(pick) : pick(orig);

    const mode = this.displayMode;
    const shadedMode = mode === 'shaded' || mode === 'shadedEdges';
    const needEdges = mode !== 'wireframe' && (mode !== 'shaded' || selected) && this.renderMode === 'raster';
    let edges = mesh.userData.slEdges as THREE.LineSegments | undefined;
    if (needEdges) {
      edges ??= this.createEdges(mesh);
      edges.visible = true;
      edges.material = selected
        ? this.mats.edgeSelected
        : mode === 'shadedEdges'
          ? this.mats.edgeSurface
          : mode === 'hiddenLine'
            ? this.mats.edgeLine
            : mode === 'illustration'
              ? this.mats.edgeInk
              : this.mats.edgeXray;
    } else if (edges) {
      edges.visible = false;
    }

    // 相切边（只有 STEP / IGES 有）：说明书和消隐线模式里画出来，不然倒圆角的零件只剩一圈外轮廓
    const tangentData = mesh.geometry.userData.slTangentEdges as Float32Array | undefined;
    const needTangent =
      !!tangentData &&
      this.renderMode === 'raster' &&
      (mode === 'hiddenLine' || (mode === 'illustration' && this.illustration.tangentEdges));
    let tangent = mesh.userData.slTangent as THREE.LineSegments | undefined;
    if (needTangent) {
      if (!tangent) {
        let g = this.tangentCache.get(mesh.geometry);
        if (!g) {
          g = new THREE.BufferGeometry();
          g.setAttribute('position', new THREE.BufferAttribute(tangentData!, 3));
          this.tangentCache.set(mesh.geometry, g);
        }
        tangent = new THREE.LineSegments(g, this.mats.tangentInk);
        tangent.userData.slInternal = true;
        tangent.raycast = () => {};
        mesh.add(tangent);
        mesh.userData.slTangent = tangent;
      }
      tangent.visible = true;
      tangent.material = selected ? this.mats.edgeSelected : mode === 'illustration' ? this.mats.tangentInk : this.mats.tangentLine;
    } else if (tangent) {
      tangent.visible = false;
    }

    // 着色模式下选中：叠一层半透明高亮，零件自己的材质仍然看得见
    let overlay = mesh.userData.slSelectOverlay as THREE.Mesh | undefined;
    if (selected && shadedMode && this.renderMode === 'raster') {
      if (!overlay) {
        overlay = new THREE.Mesh(mesh.geometry, this.mats.selectOverlay);
        overlay.userData.slInternal = true;
        overlay.raycast = () => {};
        overlay.renderOrder = 1;
        mesh.add(overlay);
        mesh.userData.slSelectOverlay = overlay;
      }
      overlay.visible = true;
    } else if (overlay) {
      overlay.visible = false;
    }
  }

  private materialFor(m: THREE.Material, selected: boolean): THREE.Material {
    switch (this.displayMode) {
      case 'shaded':
      case 'shadedEdges':
        return m;
      case 'wireframe':
        return selected ? this.mats.wireSelected : this.mats.wire;
      case 'hiddenLine':
        return selected ? this.mats.hiddenFillSelected : this.mats.hiddenFill;
      case 'xray':
        return selected ? this.mats.selected : this.xrayMaterial(m);
      case 'illustration':
        if (selected) return this.mats.illusSelected;
        if (this.illustration.fill === 'white') return this.mats.illusWhite;
        if (this.illustration.fill === 'shaded') return this.mats.illusShaded;
        return this.illustrationColorMaterial(m);
    }
  }

  /** 说明书视图「原色」填充：保留零件颜色和贴图，用 matcap 做柔和的明暗 */
  private illustrationColorMaterial(m: THREE.Material): THREE.Material {
    let x = this.illusCache.get(m);
    if (!x) {
      const src = m as THREE.MeshStandardMaterial;
      const color = (src.color ?? new THREE.Color('#d0d4da')).clone().lerp(new THREE.Color(1, 1, 1), 0.12);
      x = new THREE.MeshMatcapMaterial({
        matcap: this.matcap,
        color,
        map: src.map ?? null,
        vertexColors: src.vertexColors,
        side: THREE.DoubleSide,
        polygonOffset: true,
        polygonOffsetFactor: 1,
        polygonOffsetUnits: 1,
      });
      this.illusCache.set(m, x);
    }
    return x;
  }

  private xrayMaterial(m: THREE.Material): THREE.Material {
    let x = this.xrayCache.get(m);
    if (!x) {
      const color = (m as THREE.MeshStandardMaterial).color ?? new THREE.Color('#b8bec9');
      x = new THREE.MeshStandardMaterial({
        color: color.clone(),
        transparent: true,
        opacity: 0.16,
        depthWrite: false,
        side: THREE.DoubleSide,
        roughness: 0.4,
        metalness: 0,
        vertexColors: (m as THREE.MeshStandardMaterial).vertexColors,
      });
      this.xrayCache.set(m, x);
    }
    return x;
  }

  /**
   * 零件的边线。STEP / IGES 用加载时从 B-rep 算好的折边（CAD 模型真正的边）；
   * 其他格式按相邻三角形的夹角找。
   */
  private getEdges(geometry: THREE.BufferGeometry): THREE.BufferGeometry {
    let edges = this.edgesCache.get(geometry);
    if (!edges) {
      const sharp = geometry.userData.slSharpEdges as Float32Array | undefined;
      if (sharp) {
        edges = new THREE.BufferGeometry();
        edges.setAttribute('position', new THREE.BufferAttribute(sharp, 3));
      } else {
        edges = createSharpEdgesGeometry(geometry, EDGE_THRESHOLD_DEG);
      }
      this.edgesCache.set(geometry, edges);
    }
    return edges;
  }

  private createEdges(mesh: THREE.Mesh): THREE.LineSegments {
    const lines = new THREE.LineSegments(this.getEdges(mesh.geometry), this.mats.edgeSurface);
    lines.userData.slInternal = true;
    lines.raycast = () => {};
    mesh.add(lines);
    mesh.userData.slEdges = lines;
    return lines;
  }

  // ───────────────────────── 相机 ─────────────────────────

  private get camera(): THREE.PerspectiveCamera | THREE.OrthographicCamera {
    return this.projection === 'perspective' ? this.perspCam : this.orthoCam;
  }

  private attachHeadlight(cam: THREE.Camera): void {
    // 跟随相机的「头灯」：从相机右上方照向视线方向
    cam.add(this.headlight);
    cam.add(this.headlight.target);
    this.headlight.position.set(0.4, 0.6, 0);
    this.headlight.target.position.set(0, 0, -1);
  }

  setProjection(projection: Projection): void {
    if (projection === this.projection) return;
    const target = this.controls.getTarget(new THREE.Vector3());
    const position = this.controls.getPosition(new THREE.Vector3());
    const fovRad = THREE.MathUtils.degToRad(this.perspCam.fov);

    if (projection === 'orthographic') {
      // 让切换前后画面大小基本一致
      const dist = position.distanceTo(target);
      this.orthoHeight = 2 * dist * Math.tan(fovRad / 2);
      this.orthoCam.zoom = 1;
      this.orthoCam.up.copy(this.perspCam.up);
      this.projection = projection;
      this.updateOrthoFrustum();
      this.attachHeadlight(this.orthoCam);
      this.controls.camera = this.orthoCam;
      // 正交相机离目标稍远一些，避免近裁剪面切到模型
      const dir = position.clone().sub(target).normalize();
      const safeDist = Math.max(dist, this.radius * 4);
      const p = target.clone().addScaledVector(dir, safeDist);
      this.controls.setLookAt(p.x, p.y, p.z, target.x, target.y, target.z, false);
    } else {
      const visibleHeight = this.orthoHeight / this.orthoCam.zoom;
      const dist = visibleHeight / 2 / Math.tan(fovRad / 2);
      const dir = position.clone().sub(target).normalize();
      const p = target.clone().addScaledVector(dir, dist);
      this.perspCam.up.copy(this.orthoCam.up);
      this.projection = projection;
      this.attachHeadlight(this.perspCam);
      this.controls.camera = this.perspCam;
      this.controls.setLookAt(p.x, p.y, p.z, target.x, target.y, target.z, false);
    }
    this.updateClipping();
    this.pathTracer?.setCamera(this.camera);
    this.applyNavigation();
    this.needsRender = true;
    this.events.emit('projection', projection);
  }

  getProjection(): Projection {
    return this.projection;
  }

  setView(view: StandardView, animate = true, aspect?: number): void {
    this.lookFrom(new THREE.Vector3(...VIEW_DIRECTIONS[view]), animate);
    if (aspect) this.fitForAspect(aspect, animate);
    else this.fitAll(animate);
  }

  /** 从某个方向（世界坐标，指向相机）看向当前目标，不改变缩放 */
  lookFrom(direction: THREE.Vector3, animate = true): void {
    const d = direction.clone().normalize();
    // 正上方 / 正下方：方位角取 0，保证「前」在屏幕下方
    const azimuth = Math.hypot(d.x, d.z) < 1e-6 ? 0 : Math.atan2(d.x, d.z);
    const polar = Math.acos(THREE.MathUtils.clamp(d.y, -1, 1));
    void this.controls.rotateTo(nearestAngle(this.controls.azimuthAngle, azimuth), polar, animate);
  }

  /** 切换到模型自带的预设相机 / 场景页（SketchUp Scenes、glTF Cameras、Rhino Named Views） */
  applySceneCamera(cam: SceneCamera, animate = true): void {
    if (!this.model) return;
    this.wrapper.updateMatrixWorld(true);
    const pos = new THREE.Vector3(...cam.position).applyMatrix4(this.wrapper.matrixWorld);
    const target = new THREE.Vector3(...cam.target).applyMatrix4(this.wrapper.matrixWorld);
    if (cam.projection !== this.projection) this.setProjection(cam.projection);
    if (cam.projection === 'perspective' && cam.fov && Number.isFinite(cam.fov) && cam.fov >= 5 && cam.fov <= 120) {
      this.perspCam.fov = cam.fov;
      this.perspCam.updateProjectionMatrix();
    } else if (cam.projection === 'orthographic' && cam.orthoHeight && Number.isFinite(cam.orthoHeight) && cam.orthoHeight > 1e-6) {
      this.orthoHeight = cam.orthoHeight;
      this.orthoCam.zoom = 1;
      this.updateOrthoFrustum();
    }
    if (cam.hiddenLayers) {
      const hiddenSet = new Set(cam.hiddenLayers);
      this.model.traverse((o) => {
        if (isInternal(o)) return;
        const layer = (o.userData.slProps as Record<string, string> | undefined)?.['@layer'];
        if (layer !== undefined) o.visible = !hiddenSet.has(layer);
      });
      this.markSceneDirty();
      this.events.emit('tree', null);
    }
    void this.controls.setLookAt(pos.x, pos.y, pos.z, target.x, target.y, target.z, animate);
    this.updateClipping();
    this.needsRender = true;
  }

  /** 点云点径控制（像素） */
  getPointSize(): number {
    return this.pointSize;
  }

  setPointSize(size: number): void {
    this.pointSize = THREE.MathUtils.clamp(size, 1, 12);
    if (!this.model) return;
    forEachPoints(this.model, (pts) => {
      const mat = pts.material as THREE.PointsMaterial;
      if (mat?.isPointsMaterial) {
        mat.size = this.pointSize;
        mat.needsUpdate = true;
      }
    });
    this.needsRender = true;
  }

  /** glTF KHR_materials_variants 材质变体列表与切换 */
  getMaterialVariants(): string[] {
    return this.info?.materialVariants ?? [];
  }

  getActiveMaterialVariant(): number | null {
    return this.activeMaterialVariant;
  }

  setMaterialVariant(index: number | null): void {
    if (!this.model || !this.info?.materialVariants?.length) return;
    const next = index !== null && index >= 0 && index < this.info.materialVariants.length ? index : null;
    if (next === this.activeMaterialVariant) return;
    this.activeMaterialVariant = next;
    forEachMesh(this.model, (mesh) => {
      const variants = mesh.userData.slVariantMaterials as Record<number, THREE.Material> | undefined;
      const defMat = mesh.userData.slDefaultVariantMaterial as THREE.Material | THREE.Material[] | undefined;
      if (!variants || !defMat) return;
      mesh.userData.slOrig = next !== null && variants[next] ? variants[next] : defMat;
    });
    this.refreshMaterials();
    this.events.emit('materialVariant', next);
    this.events.emit('material', this.selectedId ?? 0);
  }

  /** 当前相机状态（画面同步用） */
  getCameraState(): CameraState {
    const p = this.controls.getPosition(new THREE.Vector3());
    const t = this.controls.getTarget(new THREE.Vector3());
    const state: CameraState = { position: [p.x, p.y, p.z], target: [t.x, t.y, t.z], projection: this.projection };
    if (this.projection === 'orthographic') {
      state.zoom = this.orthoCam.zoom;
      state.orthoHeight = this.orthoHeight;
    }
    return state;
  }

  /** 把相机移到指定状态（画面同步时跟随别人的视角） */
  setCameraState(state: CameraState, animate = true): void {
    if (state.projection !== this.projection) this.setProjection(state.projection);
    if (state.projection === 'orthographic' && state.orthoHeight && state.zoom) {
      if (Math.abs(this.orthoHeight - state.orthoHeight) > 1e-9) {
        this.orthoHeight = state.orthoHeight;
        this.updateOrthoFrustum();
      }
      void this.controls.zoomTo(state.zoom, animate);
    }
    const [px, py, pz] = state.position;
    const [tx, ty, tz] = state.target;
    void this.controls.setLookAt(px, py, pz, tx, ty, tz, animate);
    this.needsRender = true;
  }

  /** 按角度旋转视图（弧度），和在视口里拖动的效果一样 */
  orbit(azimuth: number, polar: number, animate = false): void {
    void this.controls.rotate(azimuth, polar, animate);
  }

  /**
   * 无动画地直接调整相机（PDF 导出预览里拖动调视角用），调用后相机矩阵立即生效，可马上提取线稿或截图。
   * - rotate：方位角 / 极角增量（弧度）
   * - truck：按视口 CSS 像素平移
   * - dolly：缩放倍数（> 1 放大，< 1 缩小）
   */
  adjustCamera(op: { rotate?: [number, number]; truck?: [number, number]; dolly?: number }): void {
    if (op.rotate) void this.controls.rotate(op.rotate[0], op.rotate[1], false);
    if (op.truck) {
      const { height } = this.size();
      const worldPerPx =
        this.projection === 'orthographic'
          ? this.orthoHeight / Math.max(1e-6, this.orthoCam.zoom) / height
          : (2 * this.controls.distance * Math.tan(THREE.MathUtils.degToRad(this.perspCam.fov) / 2)) / height;
      void this.controls.truck(op.truck[0] * worldPerPx, op.truck[1] * worldPerPx, false);
    }
    if (op.dolly && op.dolly > 0 && Math.abs(op.dolly - 1) > 1e-6) {
      if (this.projection === 'orthographic') void this.controls.zoomTo(this.orthoCam.zoom * op.dolly, false);
      else void this.controls.dolly(this.controls.distance * (1 - 1 / op.dolly), false);
    }
    this.settleCamera();
  }

  /** 立即结束相机过渡动画，让相机矩阵马上处于目标位置 */
  settleCamera(): void {
    this.controls.update(10);
    this.controls.update(10);
    this.updateClipping();
    this.camera.updateMatrixWorld();
    for (const v of this.auxViews) v.camera.updateMatrixWorld();
    this.auxFitDirty = true;
    this.needsRender = true;
    this.events.emit('camera', null);
  }

  /**
   * 构造与目标纸张内容区宽高比一致的虚拟投影相机（单视图 PDF 预览/导出专用）。
   * 始终扩展较短一侧的视锥，绝不裁切视口内可见的几何体，彻底消除宽屏视口与 A4/竖版纸张比例不一致导致的上下/左右裁切。
   */
  private cameraForAspect(aspect?: number): {
    camera: THREE.PerspectiveCamera | THREE.OrthographicCamera;
    width: number;
    height: number;
    custom: boolean;
  } {
    const vp = this.size();
    if (!aspect || !Number.isFinite(aspect) || aspect <= 0 || this.auxViews.length > 0) {
      return { camera: this.camera, width: vp.width, height: vp.height, custom: false };
    }
    const vpAspect = vp.width / Math.max(1, vp.height);
    const base = Math.max(800, Math.min(1800, Math.max(vp.width, vp.height)));
    const width = aspect >= 1 ? Math.round(base) : Math.max(320, Math.round(base * aspect));
    const height = aspect >= 1 ? Math.max(320, Math.round(base / aspect)) : Math.round(base);
    this.camera.updateMatrixWorld();

    if (this.camera instanceof THREE.OrthographicCamera) {
      const cam = this.camera.clone();
      const halfH = (this.camera.top - this.camera.bottom) * 0.5;
      const halfW = halfH * vpAspect;
      let newHalfW = halfW;
      let newHalfH = halfH;
      if (aspect < vpAspect) newHalfH = halfW / aspect;
      else newHalfW = halfH * aspect;
      cam.left = -newHalfW;
      cam.right = newHalfW;
      cam.top = newHalfH;
      cam.bottom = -newHalfH;
      cam.zoom = this.camera.zoom;
      cam.updateProjectionMatrix();
      cam.updateMatrixWorld();
      return { camera: cam, width, height, custom: true };
    }

    const cam = this.camera.clone();
    cam.aspect = aspect;
    if (aspect < vpAspect) {
      const tanHalf = Math.tan(THREE.MathUtils.degToRad(this.camera.fov * 0.5)) * (vpAspect / aspect);
      cam.fov = Math.min(120, THREE.MathUtils.radToDeg(2 * Math.atan(tanHalf)));
    }
    cam.updateProjectionMatrix();
    cam.updateMatrixWorld();
    return { camera: cam, width, height, custom: true };
  }

  /** 按目标纸张内容区宽高比精确居中适应所有可见几何体（投影包围盒 8 个角点，保证四周零裁切） */
  fitForAspect(aspect?: number, animate = false): void {
    if (!this.model) return;
    if (!animate) this.settleCamera();
    const box = boxOf(this.model, true);
    if (box.isEmpty()) return;

    const center = box.getCenter(new THREE.Vector3());
    const right = new THREE.Vector3();
    const up = new THREE.Vector3();
    const forward = new THREE.Vector3();
    this.camera.updateMatrixWorld();
    this.camera.matrixWorld.extractBasis(right, up, forward);

    let halfX = 0;
    let halfY = 0;
    let halfZ = 0;
    const corner = new THREE.Vector3();
    for (let i = 0; i < 8; i++) {
      corner
        .set(i & 1 ? box.max.x : box.min.x, i & 2 ? box.max.y : box.min.y, i & 4 ? box.max.z : box.min.z)
        .sub(center);
      halfX = Math.max(halfX, Math.abs(corner.dot(right)));
      halfY = Math.max(halfY, Math.abs(corner.dot(up)));
      halfZ = Math.max(halfZ, Math.abs(corner.dot(forward)));
    }

    const margin = this.dimensions.visible ? 1.24 : this.tileFactor > 0.5 ? 1.14 : 1.08;
    const targetHalfX = Math.max(halfX * margin, this.radius * 1e-3);
    const targetHalfY = Math.max(halfY * margin, this.radius * 1e-3);

    const vp = this.size();
    const vpAspect = vp.width / Math.max(1, vp.height);
    const a = aspect && Number.isFinite(aspect) && aspect > 0 && this.auxViews.length === 0 ? aspect : vpAspect;

    if (this.projection === 'orthographic') {
      const halfH = (this.orthoCam.top - this.orthoCam.bottom) * 0.5;
      const halfW = halfH * vpAspect;
      const effHalfW = a < vpAspect ? halfW : halfH * a;
      const effHalfH = a < vpAspect ? halfW / a : halfH;
      const nextZoom = Math.min(effHalfW / targetHalfX, effHalfH / targetHalfY);
      const safeDist = Math.max(this.controls.distance, halfZ * 2 + this.radius * 2);
      const p = center.clone().addScaledVector(forward, safeDist);
      void this.controls.setLookAt(p.x, p.y, p.z, center.x, center.y, center.z, animate);
      void this.controls.zoomTo(Math.max(1e-4, nextZoom), animate);
    } else {
      const baseTanV = Math.tan(THREE.MathUtils.degToRad(this.perspCam.fov * 0.5));
      const effTanV = a < vpAspect ? baseTanV * (vpAspect / a) : baseTanV;
      const effTanH = effTanV * a;
      const dist = Math.max(targetHalfY / effTanV, targetHalfX / effTanH) + halfZ;
      const p = center.clone().addScaledVector(forward, Math.max(dist, this.radius * 0.05));
      void this.controls.setLookAt(p.x, p.y, p.z, center.x, center.y, center.z, animate);
    }
    if (!animate) this.settleCamera();
  }

  /** 主视口 CSS 尺寸 */
  getViewportSize(): { width: number; height: number } {
    return this.size();
  }

  /** 设置鼠标操作方式（例如 Blender、Rhino 的习惯）；invertWheel 反转滚轮缩放方向 */
  setNavigation(bindings: NavBinding[], options: { invertWheel?: boolean } = {}): void {
    this.navBindings = bindings;
    this.controls.dollySpeed = options.invertWheel ? -1 : 1;
    this.applyNavigation();
  }

  private readonly onNavPointerDown = (e: PointerEvent): void => {
    // 优先响应三轴平移手柄、引线标注拖动、尺寸线拖动与矩形框选（必须在 camera-controls 接管前拦截，防止视口跟着旋转）
    if (
      !this.editMode &&
      !this.measure.tool &&
      !this.quickActive &&
      !this.dimensions.tool &&
      !this.callouts.tool &&
      e.button === 0 &&
      e.isPrimary &&
      (e.target === this.renderer.domElement || e.target === this.container)
    ) {
      const rect = this.renderer.domElement.getBoundingClientRect();
      const lx = e.clientX - rect.left;
      const ly = e.clientY - rect.top;

      if (this.shouldShowMoveGizmo()) {
        const gHit = this.gizmo.hitTest(lx, ly);
        if (gHit) {
          e.stopPropagation();
          e.preventDefault();
          this.startGizmoDrag(gHit, e.clientX, e.clientY, rect);
          return;
        }
      }

      if (this.callouts.visible) {
        const cHit = this.callouts.hitTest(lx, ly);
        if (cHit) {
          e.stopPropagation();
          e.preventDefault();
          this.startCalloutDrag(cHit, e.clientX, e.clientY);
          return;
        }
      }

      if (this.dimensions.visible) {
        const hit = this.dimensions.hitTest(lx, ly);
        if (hit) {
          e.stopPropagation();
          e.preventDefault();
          this.startDimensionDrag(hit, e.clientX, e.clientY);
          return;
        }
      }

      const wantMarquee =
        !this.isDrawingModel() &&
        ((this.manualExplodeActive && this.manualExplodeTool === 'box') || e.altKey);
      if (wantMarquee) {
        e.stopPropagation();
        e.preventDefault();
        this.startMarqueeDrag(lx, ly, e.ctrlKey || e.metaKey || e.shiftKey);
        return;
      }
    }
    if (e.pointerType === 'touch') return;
    // 中键按下时阻止浏览器的「自动滚动」
    if (e.button === 1) e.preventDefault();
    const mods: NavModifier[] = [];
    if (e.ctrlKey || e.metaKey) mods.push('ctrl');
    if (e.shiftKey) mods.push('shift');
    if (e.altKey) mods.push('alt');
    this.applyNavigation(mods);
  };

  setDrawing2dLock(locked: boolean): void {
    this.drawing2dLock = locked;
    this.applyNavigation();
    if (locked && this.info?.flat) {
      if (this.projection !== 'orthographic') this.setProjection('orthographic');
      this.lookFrom(new THREE.Vector3(...VIEW_DIRECTIONS.top), true);
    }
    this.events.emit('drawing2dLock', locked);
  }

  getDrawing2dLock(): boolean {
    return this.drawing2dLock;
  }

  private applyNavigation(mods: NavModifier[] = []): void {
    const A = CameraControls.ACTION;
    const ortho = this.projection === 'orthographic';
    if (this.editMode) {
      this.controls.mouseButtons.left = A.NONE as typeof A.ROTATE;
      this.controls.mouseButtons.middle = A.TRUCK as typeof A.ROTATE;
      this.controls.mouseButtons.right = A.TRUCK as typeof A.ROTATE;
      this.controls.mouseButtons.wheel = ortho ? A.ZOOM : A.DOLLY;
      this.controls.touches.one = A.TOUCH_TRUCK;
      return;
    }
    if (this.info?.flat && this.drawing2dLock) {
      this.controls.mouseButtons.left = A.TRUCK as typeof A.ROTATE;
      this.controls.mouseButtons.middle = A.TRUCK as typeof A.ROTATE;
      this.controls.mouseButtons.right = A.TRUCK as typeof A.ROTATE;
      this.controls.mouseButtons.wheel = ortho ? A.ZOOM : A.DOLLY;
      this.controls.touches.one = A.TOUCH_TRUCK;
      return;
    }
    this.controls.touches.one = A.TOUCH_ROTATE;
    const toAction = (a: NavBinding['action'] | undefined) =>
      a === 'rotate' ? A.ROTATE : a === 'pan' ? A.TRUCK : a === 'zoom' ? (ortho ? A.ZOOM : A.DOLLY) : A.NONE;
    for (const button of ['left', 'middle', 'right'] as const) {
      // 先找「修饰键 + 这个键」的绑定，没有就用不带修饰键的
      const exact = mods.map((m) => this.navBindings.find((b) => b.button === button && b.modifier === m)).find(Boolean);
      const base = this.navBindings.find((b) => b.button === button && !b.modifier);
      this.controls.mouseButtons[button] = toAction((exact ?? base)?.action) as typeof A.ROTATE;
    }
    this.controls.mouseButtons.wheel = ortho ? A.ZOOM : A.DOLLY;
  }

  /** 键盘缩放一步（>0 放大） */
  zoomStep(direction: number): void {
    if (this.projection === 'orthographic') void this.controls.zoom(this.orthoCam.zoom * 0.2 * Math.sign(direction), true);
    else void this.controls.dolly(this.controls.distance * 0.2 * Math.sign(direction), true);
  }

  /** 在 parent 里放一个视图立方体，跟着相机转；点面 / 棱 / 角转到对应方向 */
  createViewCube(parent: HTMLElement, size?: number): ViewCube {
    this.viewCube?.dispose();
    const cube = new ViewCube(
      {
        camera: () => this.camera,
        lookFrom: (d) => {
          this.setProjection('orthographic');
          this.lookFrom(d);
        },
        orbit: (az, polar) => this.orbit(az, polar),
      },
      size,
    );
    parent.appendChild(cube.element);
    cube.setAxesRotation(this.wrapper.quaternion);
    cube.update();
    this.viewCube = cube;
    return cube;
  }

  /** 让所有可见内容充满视口 */
  fitAll(animate = true): void {
    if (!this.model) return;
    this.fitBox(boxOf(this.model, true), animate);
  }

  fitObject(id: number, animate = true): void {
    const o = this.getObject(id);
    if (o) this.fitBox(boxOf(o, true), animate);
  }

  fitObjects(ids: number[], animate = true): void {
    const combined = new THREE.Box3();
    for (const id of ids) {
      const o = this.getObject(id);
      if (o) combined.union(boxOf(o, false));
    }
    if (!combined.isEmpty()) this.fitBox(combined, animate);
  }

  private fitBox(box: THREE.Box3, animate: boolean): void {
    if (box.isEmpty()) return;
    const sphere = box.getBoundingSphere(new THREE.Sphere());
    // 留一点边距：工具栏和面板浮在视口上，开启尺寸标注时再多留白以便完整显示外围长宽高
    const margin = this.dimensions.visible ? 1.32 : 1.08;
    sphere.radius = Math.max(sphere.radius * margin, this.radius * 1e-3);
    void this.controls.fitToSphere(sphere, animate);
  }

  // ───────────────────────── 爆炸图（自动 + 手动拆解） ─────────────────────────

  setExplodeMode(mode: ExplodeMode): void {
    if (mode === this.explodeMode) return;
    this.explodeMode = mode;
    if (mode === 'manual') {
      this.explodeAnim = null;
      this.applyExplode(0);
    } else if (this.explodeFactor > 0 || this.explode.hasManualOffsets()) {
      this.applyExplode(this.explodeFactor);
    }
    this.emitManualExplodeState();
    this.needsRender = true;
  }

  getExplodeMode(): ExplodeMode {
    return this.explodeMode;
  }

  /** 开启/关闭手动拆解交互状态（开启且选中零件时在视口内渲染三轴平移手柄） */
  setManualExplodeActive(active: boolean): void {
    if (this.manualExplodeActive === active) return;
    this.manualExplodeActive = active;
    if (!active) {
      this.manualExplodeTool = 'select';
      this.gizmo.setActive(false);
    }
    this.emitManualExplodeState();
    this.needsRender = true;
  }

  getManualExplodeActive(): boolean {
    return this.manualExplodeActive;
  }

  setManualExplodeTool(tool: ManualExplodeTool): void {
    if (this.manualExplodeTool === tool) return;
    this.manualExplodeTool = tool;
    this.renderer.domElement.style.cursor = tool === 'box' && this.manualExplodeActive ? 'crosshair' : '';
    this.emitManualExplodeState();
  }

  getManualExplodeTool(): ManualExplodeTool {
    return this.manualExplodeTool;
  }

  setManualExplodeTrails(enabled: boolean): void {
    this.explode.setTrailsEnabled(enabled);
    this.emitManualExplodeState();
    this.needsRender = true;
    this.auxPending = true;
  }

  getManualExplodeTrails(): boolean {
    return this.explode.getTrailsEnabled();
  }

  setGizmoDeltaFormatter(fn: ((delta: [number, number, number], handle: GizmoHandle) => string) | null): void {
    this.gizmoDeltaFormatter = fn;
  }

  hasManualOffsets(): boolean {
    return this.explode.hasManualOffsets();
  }

  getManualExplodeState(): ManualExplodeState {
    const leafIds = this.selectedLeafPartIds();
    return {
      active: this.manualExplodeActive,
      tool: this.manualExplodeTool,
      trails: this.explode.getTrailsEnabled(),
      movedCount: this.explode.getMovedPartCount(),
      selectedMovedCount: this.explode.getMovedCountFor(leafIds),
      selectionOffset: leafIds.length ? this.explode.getAverageManualOffset(leafIds) : null,
    };
  }

  private emitManualExplodeState(): void {
    this.events.emit('manualExplode', this.getManualExplodeState());
  }

  /** 把当前选中对象（零件或父组件）展开为去重后的叶子零件 ID 列表 */
  private selectedLeafPartIds(): number[] {
    if (!this.model || !this.selectedIds.length) return [];
    const out = new Set<number>();
    for (const id of this.selectedIds) {
      const obj = this.getObject(id);
      if (!obj) continue;
      if (isPart(obj)) out.add(obj.id);
      else {
        for (const p of collectParts(obj)) out.add(p.id);
      }
    }
    return [...out];
  }

  private shouldShowMoveGizmo(): boolean {
    return (
      !this.editMode &&
      !this.isDrawingModel() &&
      !this.assembly.active &&
      this.tileFactor <= 0.01 &&
      (this.manualExplodeActive || this.explodeMode === 'manual') &&
      this.selectedIds.length > 0
    );
  }

  private selectedWorldBox(): THREE.Box3 | null {
    if (!this.model || !this.selectedIds.length) return null;
    const combined = new THREE.Box3();
    for (const id of this.selectedIds) {
      const obj = this.getObject(id);
      if (obj) combined.union(boxOf(obj, false));
    }
    return combined.isEmpty() ? null : combined;
  }

  /** 将当前自动爆炸位置固化为手动位移，切入手动模式微调 */
  bakeAutoExplodeToManual(): void {
    if (!this.model) return;
    if (this.assembly.active) this.stopAssembly();
    if (this.tile.active) this.stopTile();
    this.explodeAnim = null;
    this.explode.bakeCurrentToManual(this.model, this.explodeMode, this.explodeFactor, this.wrapper.quaternion);
    this.explodeMode = 'manual';
    this.explodeFactor = 0;
    this.explode.apply(this.model, 'manual', 0, this.wrapper.quaternion, this.radius, this.trailLineHex());
    if (this.clip.enabled) this.updateClipPlane();
    this.markSceneDirty();
    this.needsRender = true;
    this.events.emit('explode', 0);
    this.emitManualExplodeState();
  }

  /** 直接设置当前选中零件的绝对世界手动位移（供面板输入精确数值） */
  setSelectedManualOffset(offsetWorld: [number, number, number]): void {
    if (!this.model) return;
    const leafIds = this.selectedLeafPartIds();
    if (!leafIds.length) return;
    this.explode.ensureRestParts(this.model);
    this.explode.setManualOffsetForParts(leafIds, new THREE.Vector3(...offsetWorld));
    this.applyExplode(this.explodeFactor);
  }

  /** 对当前选中零件叠加一段世界位移增量 */
  nudgeSelectedManualOffset(deltaWorld: [number, number, number]): void {
    if (!this.model) return;
    const leafIds = this.selectedLeafPartIds();
    if (!leafIds.length) return;
    this.explode.ensureRestParts(this.model);
    this.explode.addManualDelta(leafIds, new THREE.Vector3(...deltaWorld));
    this.applyExplode(this.explodeFactor);
  }

  /** 将当前选中零件恢复到未手动移开的装配原位 */
  resetSelectedManualOffsets(): void {
    if (!this.model) return;
    const leafIds = this.selectedLeafPartIds();
    if (!leafIds.length) return;
    this.explode.clearManualOffsets(leafIds);
    this.applyExplode(this.explodeFactor);
  }

  /** 将全部零件的手动位移清零 */
  resetAllManualOffsets(): void {
    if (!this.model) return;
    this.explode.clearManualOffsets();
    this.applyExplode(this.explodeFactor);
  }

  /** 导出基于稳定树路径的手动位移记录（供撤销栈、场景视图页与工程 JSON 序列化使用） */
  getManualOffsetsByPath(): Record<string, [number, number, number]> {
    const out: Record<string, [number, number, number]> = {};
    if (!this.model) return out;
    for (const [id, vec] of this.explode.getManualOffsetsSnapshot()) {
      const path = this.getObjectPath(id);
      if (path !== null) {
        out[path] = [
          Math.round(vec[0] * 1e5) / 1e5,
          Math.round(vec[1] * 1e5) / 1e5,
          Math.round(vec[2] * 1e5) / 1e5,
        ];
      }
    }
    return out;
  }

  /** 按稳定树路径恢复手动位移记录 */
  applyManualOffsetsByPath(record: Record<string, [number, number, number]>): void {
    if (!this.model) return;
    this.explode.ensureRestParts(this.model);
    const snap = new Map<number, [number, number, number]>();
    for (const [path, vec] of Object.entries(record)) {
      const id = this.findObjectByPath(path);
      if (id !== null && Array.isArray(vec) && vec.length === 3) {
        snap.set(id, [vec[0], vec[1], vec[2]]);
      }
    }
    this.explode.setManualOffsetsSnapshot(snap);
    this.applyExplode(this.explodeFactor);
  }

  /** 导出当前被隐藏的对象树路径列表（供场景视图页快照记录局部隔离/隐藏状态） */
  getHiddenObjectPaths(): string[] {
    if (!this.model) return [];
    const paths: string[] = [];
    const visit = (o: THREE.Object3D) => {
      if (isInternal(o)) return;
      if (!o.visible) {
        const p = this.getObjectPath(o.id);
        if (p !== null) paths.push(p);
        return;
      }
      for (const c of o.children) visit(c);
    };
    visit(this.model);
    return paths;
  }

  /** 按对象树路径列表恢复显隐状态（传空数组则全部显示） */
  applyHiddenObjectPaths(paths: string[] | undefined): void {
    if (!this.model) return;
    this.setAllVisible(true);
    if (paths?.length) {
      for (const p of paths) {
        const id = this.findObjectByPath(p);
        const o = id !== null ? this.getObject(id) : null;
        if (o) o.visible = false;
      }
    }
    this.markSceneDirty();
    this.needsRender = true;
    this.events.emit('tree', null);
  }

  private trailLineHex(): string {
    return this.isLightDrawingBackground() ? '#64748b' : '#94a3b8';
  }

  /** 模型整体朝向（例如 Z-up 模型转成 Y-up 的旋转四元数） */
  getAxesQuaternion(): [number, number, number, number] {
    const q = this.wrapper.quaternion;
    return [q.x, q.y, q.z, q.w];
  }

  /** factor: 0 = 未爆炸，1 = 完全展开 */
  setExplode(factor: number, animate = false): void {
    const f = THREE.MathUtils.clamp(factor, 0, 1);
    if (animate) {
      this.explodeAnim = { from: this.explodeFactor, to: f, start: performance.now(), duration: 650 };
    } else {
      this.explodeAnim = null;
      this.applyExplode(f);
    }
  }

  getExplode(): number {
    return this.explodeFactor;
  }

  private applyExplode(factor: number): void {
    if (!this.model) return;
    const hasWork = factor > 0 || this.explode.hasManualOffsets();
    // 爆炸、平铺和装配动画都要从原始位置开始算，不能同时进行
    if (hasWork && this.assembly.active) this.stopAssembly();
    if (hasWork && this.tile.active) this.stopTile();
    this.explode.apply(
      this.model,
      this.explodeMode,
      factor,
      this.wrapper.quaternion,
      this.radius,
      this.trailLineHex(),
    );
    this.explodeFactor = factor;
    if (this.clip.enabled) this.updateClipPlane();
    this.markSceneDirty();
    this.needsRender = true;
    this.events.emit('explode', factor);
    this.emitManualExplodeState();
  }

  private startGizmoDrag(handle: GizmoHandle, clientX: number, clientY: number, rect: DOMRect): void {
    if (!this.model) return;
    const box = this.selectedWorldBox();
    const leafIds = this.selectedLeafPartIds();
    if (!box || !leafIds.length) return;
    if (this.assembly.active) this.stopAssembly();
    if (this.tile.active) this.stopTile();
    this.explode.ensureRestParts(this.model);

    const originWorld = box.getCenter(new THREE.Vector3());
    const session = this.gizmo.beginDrag(handle, originWorld, clientX, clientY, rect, this.camera);
    if (!session) return;

    const beforeByPath = this.getManualOffsetsByPath();
    const curMap = this.explode.getManualOffsetsSnapshot();
    const baseOffsets = new Map<number, [number, number, number]>();
    for (const id of leafIds) {
      baseOffsets.set(id, curMap.get(id) ?? [0, 0, 0]);
    }

    this.gizmoDrag = { session, leafIds, baseOffsets, beforeByPath, moved: false };
    this.gizmo.setDragState(handle, null);
    this.renderer.domElement.style.cursor = 'grabbing';

    const onMove = (ev: PointerEvent) => {
      if (!this.gizmoDrag || !this.model) return;
      const curRect = this.renderer.domElement.getBoundingClientRect();
      // 按住 Shift 时按模型半径的 2% 或友好十进制步长吸附
      const snapStep = ev.shiftKey ? this.niceSnapStep() : 0;
      const delta = this.gizmo.updateDrag(
        this.gizmoDrag.session,
        ev.clientX,
        ev.clientY,
        curRect,
        this.camera,
        snapStep,
        this.radius * 12,
      );
      if (!this.gizmoDrag.moved && delta.length() > this.radius * 1e-4) {
        this.gizmoDrag.moved = true;
      }
      const fullSnap = this.explode.getManualOffsetsSnapshot();
      for (const id of this.gizmoDrag.leafIds) {
        const base = this.gizmoDrag.baseOffsets.get(id) ?? [0, 0, 0];
        fullSnap.set(id, [base[0] + delta.x, base[1] + delta.y, base[2] + delta.z]);
      }
      this.explode.setManualOffsetsSnapshot(fullSnap);
      const badge = this.gizmoDeltaFormatter
        ? this.gizmoDeltaFormatter([delta.x, delta.y, delta.z], handle)
        : `${handle.toUpperCase()} ${delta.length().toFixed(1)}`;
      this.gizmo.setDragState(handle, badge);
      this.applyExplode(this.explodeFactor);
    };

    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
      const drag = this.gizmoDrag;
      this.gizmoDrag = null;
      this.gizmo.setDragState(null, null);
      this.renderer.domElement.style.cursor = this.gizmo.getHovered() ? 'grab' : '';
      this.needsRender = true;
      if (drag && drag.moved) {
        const afterByPath = this.getManualOffsetsByPath();
        if (JSON.stringify(drag.beforeByPath) !== JSON.stringify(afterByPath)) {
          this.events.emit('manualTransformCommit', { before: drag.beforeByPath, after: afterByPath });
        }
      }
    };

    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
  }

  private niceSnapStep(): number {
    const raw = Math.max(this.radius * 0.025, 1e-3);
    const pow = Math.pow(10, Math.floor(Math.log10(raw)));
    const norm = raw / pow;
    const mult = norm < 1.5 ? 1 : norm < 3.5 ? 2 : norm < 7.5 ? 5 : 10;
    return mult * pow;
  }

  private startMarqueeDrag(startX: number, startY: number, additive: boolean): void {
    this.marqueeDrag = { startX, startY, additive };
    this.gizmo.setMarquee({ x0: startX, y0: startY, x1: startX, y1: startY });
    this.renderer.domElement.style.cursor = 'crosshair';
    this.needsRender = true;

    let lastX = startX;
    let lastY = startY;

    const onMove = (ev: PointerEvent) => {
      if (!this.marqueeDrag) return;
      const curRect = this.renderer.domElement.getBoundingClientRect();
      lastX = ev.clientX - curRect.left;
      lastY = ev.clientY - curRect.top;
      this.gizmo.setMarquee({ x0: startX, y0: startY, x1: lastX, y1: lastY });
      this.needsRender = true;
    };

    const onUp = (ev: PointerEvent) => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
      const drag = this.marqueeDrag;
      this.marqueeDrag = null;
      this.gizmo.setMarquee(null);
      this.renderer.domElement.style.cursor =
        this.manualExplodeActive && this.manualExplodeTool === 'box' ? 'crosshair' : '';
      this.needsRender = true;

      if (!drag || !this.model) return;
      const span = Math.hypot(lastX - drag.startX, lastY - drag.startY);
      if (span < 4) {
        // 极短点击退化为普通点选
        const picked = this.pick(ev);
        if (drag.additive && picked !== null) this.toggleSelection(picked);
        else if (!drag.additive) this.select(picked);
        return;
      }

      const { width, height } = this.size();
      const crossing = lastX < drag.startX;
      const hits = selectPartsInScreenRect({
        parts: collectParts(this.model),
        camera: this.camera,
        width,
        height,
        x0: drag.startX,
        y0: drag.startY,
        x1: lastX,
        y1: lastY,
        crossing,
      });

      if (drag.additive) {
        const merged = new Set(this.selectedIds);
        for (const id of hits) merged.add(id);
        this.setSelections([...merged]);
      } else {
        this.setSelections(hits);
      }
    };

    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
  }

  // ───────────────────────── 零件清单 & 平铺 ─────────────────────────

  /**
   * 零件清单：第一次调用时分析所有零件（分批计算，不卡界面），结果缓存到换模型或改材质为止。
   * 平面图纸没有零件清单，返回 null。
   */
  getPartsReport(onProgress?: (ratio: number) => void): Promise<PartsReport | null> {
    const model = this.model;
    if (!model || !this.info || this.info.flat) return Promise.resolve(null);
    if (this.parts) return Promise.resolve(this.parts.report);
    if (this.partsTask?.model === model) return this.partsTask.promise;
    const promise = analyzeParts(model, { mmPerUnit: MM_PER_UNIT[this.info.unit], onProgress }).then(
      (result) => {
        if (this.model !== model || this.partsTask?.promise !== promise) return this.parts?.report ?? null;
        this.parts = result;
        this.partsTask = null;
        this.thumbCache.clear();
        return result.report;
      },
      (err: unknown) => {
        if (this.partsTask?.promise === promise) this.partsTask = null;
        throw err;
      },
    );
    this.partsTask = { model, promise };
    return promise;
  }

  /** 零件缩略图（透明背景 PNG data URL），零件摆正、复杂的一面朝上；还没分析时返回空字符串 */
  partThumbnail(group: number, width = 128, height = 96): string {
    const parts = this.parts;
    const g = parts?.report.groups[group];
    if (!parts || !g) return '';
    const key = `${group}:${width}x${height}`;
    const hit = this.thumbCache.get(key);
    if (hit) return hit;
    const obj = this.getObject(g.ids[0]);
    const frame = parts.frames.get(g.ids[0]);
    if (!obj || !frame) return '';
    const url = (this.partThumbs ??= new PartThumbnails()).render(obj, frame, width, height);
    this.thumbCache.set(key, url);
    return url;
  }

  /** 渲染任意零件或零件分组的透明背景 PNG 缩略图（供动画选项卡使用） */
  objectThumbnail(ids: number[], width = 128, height = 96): string {
    if (!this.model || !ids.length) return '';
    const key = `obj:${ids.join(',')}:${width}x${height}`;
    const hit = this.thumbCache.get(key);
    if (hit) return hit;
    const objects: THREE.Object3D[] = [];
    for (const id of ids) {
      const obj = this.getObject(id);
      if (obj) objects.push(obj);
    }
    if (!objects.length) return '';
    const url = this.assembly.withRestPose(ids, (corr) =>
      (this.partThumbs ??= new PartThumbnails()).renderObjects(objects, width, height, corr),
    );
    if (url) this.thumbCache.set(key, url);
    return url;
  }

  /** 材质变了：相同零件的分组可能也变了，清单和缩略图缓存都要清掉 */
  private invalidateParts(): void {
    this.thumbCache.clear();
    if (!this.parts && !this.partsTask) return;
    this.parts = null;
    this.partsTask = null;
    this.events.emit('parts', null);
  }

  /** 平铺零件（true）或收回到装配状态（false），相机同时转到合适的角度 */
  setTiled(on: boolean, animate = true): void {
    if (!this.model || !this.parts) return;
    if (on && !this.tile.active) this.prepareTile();
    if (!this.tile.active) return;
    const to = on ? 1 : 0;
    if (animate) {
      this.tileAnim = { from: this.tileFactor, to, start: performance.now(), duration: 900 };
    } else {
      this.tileAnim = null;
      this.applyTile(to);
    }
    if (on) {
      this.lookFrom(new THREE.Vector3(0, 1.6, 1), animate);
      this.fitBox(this.tile.target, animate);
    } else {
      this.lookFrom(new THREE.Vector3(...VIEW_DIRECTIONS.iso), animate);
      this.fitBox(this.tile.rest, animate);
    }
  }

  /** 拖动滑块：直接设置平铺系数（0 = 装配状态，1 = 完全平铺） */
  setTileFactor(factor: number): void {
    if (!this.model || !this.parts) return;
    const f = THREE.MathUtils.clamp(factor, 0, 1);
    if (!this.tile.active) {
      if (f <= 0) return;
      this.prepareTile();
    }
    this.tileAnim = null;
    this.applyTile(f);
  }

  getTile(): number {
    return this.tileFactor;
  }

  getTileOptions(): TileOptions {
    return { ...this.tileOptions };
  }

  /** 修改平铺选项；已经平铺时按新选项重新摆 */
  setTileOptions(options: Partial<TileOptions>): void {
    this.tileOptions = { ...this.tileOptions, ...options };
    if (!this.tile.active) return;
    const f = this.tileFactor;
    this.tile.reset();
    this.prepareTile();
    this.tile.apply(f);
    if (f > 0.5) this.fitBox(this.tile.target, true);
    this.markSceneDirty();
    this.needsRender = true;
  }

  /** 平铺时零件下方的标注（编号、名称、尺寸由界面按语言和单位排好）；null 不显示 */
  setTileLabels(data: { parts: Map<number, TileLabel>; groups: Map<number, TileLabel> } | null): void {
    this.tile.setLabels(data);
    this.needsRender = true;
  }

  /** 返回当前主视口（或指定纸张宽高比虚拟相机）下平铺零件的标注锚点（归一化坐标 0..1），供 PDF 叠加零件编号与名称 */
  getTileOverviewAnchors(aspect?: number) {
    if (!this.tile.active || this.tileFactor < 0.5) return [];
    const { camera } = this.cameraForAspect(aspect);
    return this.tile.getProjectedAnchors(camera);
  }

  /**
   * 提取选中零件 / 指定分组 / 全部零件的 1:1 真实毫米二维轮廓（外框、通孔、盲孔、挖槽），
   * 用于「复制到 ShibaCAD」和「导出 1:1 DXF」。
   */
  async extractPartsForCad(options: {
    scope: 'selected' | 'all' | 'group';
    stacked?: boolean;
    groupIndex?: number;
  }): Promise<ShibaLensCadPayload | null> {
    if (!this.model || !this.info || this.info.flat) return null;
    const report = await this.getPartsReport();
    if (!report || !this.parts) return null;

    const mmPerUnit = MM_PER_UNIT[this.info.unit] ?? 1;
    const stacked = options.stacked ?? this.tileOptions.stack;
    const partById = new Map(report.parts.map((p) => [p.id, p]));
    const extracted: CadPart2D[] = [];

    // 计算同种零件与平铺视图一致的朝向修正，使展开复制 / 导出 DXF 时每件方向统一整齐
    const fixById = new Map<number, THREE.Matrix4>();
    const ensureGroupFixes = (groupIndices: Iterable<number>) => {
      const items: TileItem[] = [];
      for (const gi of groupIndices) {
        const g = report.groups[gi];
        if (!g || g.ids.length < 2) continue;
        for (const id of g.ids) {
          const obj = this.getObject(id);
          const frame = this.parts?.frames.get(id);
          if (obj && frame) items.push({ obj, group: gi, frame });
        }
      }
      if (!items.length) return;
      const fixes = groupOrientationFixes(items);
      for (const [it, mat] of fixes) fixById.set(it.obj.id, mat);
    };

    const pushGroup = (g: (typeof report.groups)[number], useStacked: boolean) => {
      if (useStacked) {
        const repId = g.ids[0];
        const obj = this.getObject(repId);
        const frame = this.parts?.frames.get(repId);
        if (!obj || !frame) return;
        const geo = extractPartContours2D(obj, frame, mmPerUnit, fixById.get(repId));
        if (!geo.contours.length) return;
        extracted.push({
          code: g.code,
          name: g.name || g.names[0] || g.code,
          length: geo.length,
          width: geo.width,
          thickness: geo.thickness,
          qty: g.ids.length,
          material: g.materials[0],
          x: 0,
          y: 0,
          contours: geo.contours,
        });
      } else {
        for (const id of g.ids) {
          const obj = this.getObject(id);
          const frame = this.parts?.frames.get(id);
          const entry = partById.get(id);
          if (!obj || !frame) continue;
          const geo = extractPartContours2D(obj, frame, mmPerUnit, fixById.get(id));
          if (!geo.contours.length) continue;
          extracted.push({
            code: entry?.code ?? g.code,
            name: entry?.name || g.name || g.code,
            length: geo.length,
            width: geo.width,
            thickness: geo.thickness,
            qty: 1,
            material: g.materials[0],
            x: 0,
            y: 0,
            contours: geo.contours,
          });
        }
      }
    };

    if (options.scope === 'group' && options.groupIndex !== undefined) {
      const g = report.groups[options.groupIndex];
      if (!g) return null;
      if (!stacked) ensureGroupFixes([g.index]);
      pushGroup(g, stacked);
    } else if (options.scope === 'selected') {
      if (this.selectedId === null) return null;
      const selObj = this.getObject(this.selectedId);
      if (!selObj) return null;

      // 优先精确匹配单个零件；若选中的是装配父节点，收集其下所有子零件
      const directFrame = this.parts.frames.get(this.selectedId);
      if (directFrame) {
        const entry = partById.get(this.selectedId);
        const g = entry ? report.groups[entry.group] : undefined;
        // 叠放模式下选到某一种零件时，若整组数量 > 1，保留叠放语义（1 份轮廓 + qty = 同种数量）
        if (g && stacked && this.tileFactor > 0.5) {
          pushGroup(g, true);
        } else {
          if (g) ensureGroupFixes([g.index]);
          const geo = extractPartContours2D(selObj, directFrame, mmPerUnit, fixById.get(this.selectedId));
          if (geo.contours.length) {
            extracted.push({
              code: entry?.code ?? g?.code,
              name: entry?.name || g?.name || selObj.name || 'Part',
              length: geo.length,
              width: geo.width,
              thickness: geo.thickness,
              qty: 1,
              material: g?.materials[0],
              x: 0,
              y: 0,
              contours: geo.contours,
            });
          }
        }
      } else {
        const touchedGroups = new Set<number>();
        const matchedParts: typeof report.parts = [];
        for (const p of report.parts) {
          const obj = this.getObject(p.id);
          const frame = this.parts.frames.get(p.id);
          if (!obj || !frame || !isAncestorOrSelf(selObj, obj)) continue;
          touchedGroups.add(p.group);
          matchedParts.push(p);
        }
        ensureGroupFixes(touchedGroups);
        for (const p of matchedParts) {
          const obj = this.getObject(p.id);
          const frame = this.parts.frames.get(p.id);
          if (!obj || !frame) continue;
          const g = report.groups[p.group];
          const geo = extractPartContours2D(obj, frame, mmPerUnit, fixById.get(p.id));
          if (!geo.contours.length) continue;
          extracted.push({
            code: p.code,
            name: p.name || g?.name || obj.name || p.code,
            length: geo.length,
            width: geo.width,
            thickness: geo.thickness,
            qty: 1,
            material: g?.materials[0],
            x: 0,
            y: 0,
            contours: geo.contours,
          });
        }
      }
    } else {
      if (!stacked) ensureGroupFixes(report.groups.map((g) => g.index));
      for (const g of report.groups) pushGroup(g, stacked);
    }

    if (!extracted.length) return null;
    layoutCadParts2D(extracted);

    return {
      protocol: 'shibalens-cad',
      version: 1,
      source: 'ShibaLens',
      unit: 'mm',
      modelName: this.info.name,
      mode: 'parts',
      stacked,
      parts: extracted,
    };
  }

  private prepareTile(): void {
    if (!this.model || !this.parts) return;
    if (this.assembly.active) this.stopAssembly();
    // 平铺要从原始位置开始算：先收回爆炸
    if (this.explodeFactor > 0 || this.explodeAnim || this.explode.hasManualOffsets()) {
      this.explodeAnim = null;
      this.explode.reset(false);
      this.explodeFactor = 0;
      this.events.emit('explode', 0);
    }
    const groupOf = new Map<number, number>();
    for (const p of this.parts.report.parts) groupOf.set(p.id, p.group);
    const items: TileItem[] = [];
    for (const [id, frame] of this.parts.frames) {
      const obj = this.getObject(id);
      const group = groupOf.get(id);
      if (obj && group !== undefined) items.push({ obj, group, frame });
    }
    this.tile.prepare(items, this.tileOptions);
    this.tile.setHighlight(this.tileHighlight());
  }

  private applyTile(factor: number): void {
    this.tile.apply(factor);
    this.tileFactor = factor;
    // 完全收回：恢复原始变换，释放平铺状态
    if (factor <= 0 && !this.tileAnim) this.tile.reset();
    if (this.clip.enabled) this.updateClipPlane();
    this.markSceneDirty();
    this.needsRender = true;
    this.events.emit('tile', factor);
  }

  /** 先停掉平铺（立即回到原始位置） */
  private stopTile(): void {
    this.tileAnim = null;
    this.tile.reset();
    this.tileFactor = 0;
    this.events.emit('tile', 0);
  }

  /** 标注高亮：选中的零件；叠放时整种零件一起高亮 */
  private tileHighlight(): Set<number> {
    if (!this.selectedIds.length || !this.parts) return new Set();
    const out = new Set<number>();
    for (const id of this.selectedLeafPartIds()) {
      const entry = this.parts.report.parts.find((p) => p.id === id);
      if (entry && this.tileOptions.stack) {
        for (const gid of this.parts.report.groups[entry.group].ids) out.add(gid);
      } else {
        out.add(id);
      }
    }
    return out;
  }

  // ───────────────────────── 装配动画 ─────────────────────────

  /** 返回当前模型所有零件的基础信息（用于动画选项卡初始化顺序与说明） */
  getAssemblyParts(): AssemblyPartMeta[] {
    if (!this.model || this.info?.flat) return [];
    return collectAssemblyPartsMeta(this.model);
  }

  getAssemblyState(): AssemblyState {
    return { ...this.assemblyState };
  }

  /** 更新装配动画配置（零件分组与顺序、旋转参数、插入方式等）；正在预览时立即生效 */
  setAssemblyConfig(config: AssemblyConfig): void {
    const normalizedSteps = config.steps.map((g) => [...g]).filter((g) => g.length > 0);
    this.assemblyConfig = { ...config, steps: normalizedSteps };
    const totalSteps = normalizedSteps.length;
    const totalParts = normalizedSteps.reduce((sum, g) => sum + g.length, 0);
    const duration = computeAssemblyDuration(totalSteps, config.stepDuration, config.endHold);

    if (this.assembly.active && this.model) {
      if (totalSteps === 0) {
        this.stopAssembly();
        return;
      }
      const prevProgress = this.assemblyState.progress;
      const wasPlaying = this.assemblyState.playing;
      this.assembly.prepare(this.model, this.wrapper, this.animPivot, this.radius, this.assemblyConfig);
      const nextTime = prevProgress * this.assembly.duration;
      this.assemblyState = this.assembly.apply(nextTime, wasPlaying, this.assemblyLoop, this.assemblySpeed);
      if (this.clip.enabled) this.updateClipPlane();
      this.markSceneDirty();
      this.needsRender = true;
      this.events.emit('assembly', { ...this.assemblyState });
      return;
    }

    this.assemblyState = {
      ...IDLE_ASSEMBLY_STATE,
      loop: this.assemblyLoop,
      speed: this.assemblySpeed,
      duration,
      totalSteps,
      totalParts,
    };
    this.events.emit('assembly', { ...this.assemblyState });
  }

  private ensureAssemblyReady(): boolean {
    if (!this.model || this.info?.flat || !this.assemblyConfig || this.assemblyConfig.steps.length === 0) return false;
    if (this.renderMode === 'pathtrace') void this.setRenderMode('raster');
    if (this.explodeFactor > 0 || this.explodeAnim || this.explode.hasManualOffsets()) {
      this.explodeAnim = null;
      this.explode.reset(false);
      this.explodeFactor = 0;
      this.events.emit('explode', 0);
    }
    if (this.tile.active) this.stopTile();
    if (!this.assembly.active) {
      this.assembly.prepare(this.model, this.wrapper, this.animPivot, this.radius, this.assemblyConfig);
    }
    return this.assembly.active;
  }

  playAssembly(options: { restart?: boolean; loop?: boolean; speed?: number } = {}): void {
    if (this.clipAnim.isPlaying) this.pauseModelAnimation();
    if (options.loop !== undefined) this.assemblyLoop = options.loop;
    if (options.speed !== undefined) this.assemblySpeed = clampAssemblySpeed(options.speed);
    if (!this.ensureAssemblyReady()) return;
    if (this.selectedId !== null) this.select(null);
    const dur = this.assembly.duration;
    const startTime =
      options.restart || !this.assemblyState.active || this.assemblyState.time >= dur - 1e-4 ? 0 : this.assemblyState.time;
    this.assemblyState = this.assembly.apply(startTime, true, this.assemblyLoop, this.assemblySpeed);
    if (this.clip.enabled) this.updateClipPlane();
    this.markSceneDirty();
    this.needsRender = true;
    this.events.emit('assembly', { ...this.assemblyState });
  }

  pauseAssembly(): void {
    if (!this.assemblyState.playing) return;
    this.assemblyState = { ...this.assemblyState, playing: false };
    this.events.emit('assembly', { ...this.assemblyState });
  }

  setAssemblyLoop(loop: boolean): void {
    this.assemblyLoop = loop;
    this.assemblyState = { ...this.assemblyState, loop };
    this.events.emit('assembly', { ...this.assemblyState });
  }

  setAssemblySpeed(speed: number): void {
    this.assemblySpeed = clampAssemblySpeed(speed);
    this.assemblyState = { ...this.assemblyState, speed: this.assemblySpeed };
    this.events.emit('assembly', { ...this.assemblyState });
  }

  /** 拖动时间轴：normalized=true 时 value 为 0..1，否则为秒 */
  seekAssembly(value: number, normalized = true): void {
    if (!this.ensureAssemblyReady()) return;
    const dur = this.assembly.duration;
    const time = normalized ? THREE.MathUtils.clamp(value, 0, 1) * dur : THREE.MathUtils.clamp(value, 0, dur);
    this.assemblyState = this.assembly.apply(time, this.assemblyState.playing, this.assemblyLoop, this.assemblySpeed);
    if (this.clip.enabled) this.updateClipPlane();
    this.markSceneDirty();
    this.needsRender = true;
    this.events.emit('assembly', { ...this.assemblyState });
  }

  /** 单步切换上/下一个零件（暂停并定位到该零件到位瞬间，方便查看说明） */
  stepAssembly(deltaSteps: number): void {
    if (!this.ensureAssemblyReady() || !this.assemblyConfig) return;
    const total = this.assembly.totalSteps;
    if (total <= 0) return;
    const cur = !this.assemblyState.active
      ? deltaSteps > 0
        ? -1
        : total
      : this.assemblyState.completed
        ? total
        : this.assemblyState.stepIndex;
    const next = THREE.MathUtils.clamp(cur + deltaSteps, 0, total - 1);
    const stepDur = Math.max(0.05, this.assemblyConfig.stepDuration);
    const time = (next + 0.82) * stepDur;
    this.assemblyState = this.assembly.apply(time, false, this.assemblyLoop, this.assemblySpeed);
    if (this.clip.enabled) this.updateClipPlane();
    this.markSceneDirty();
    this.needsRender = true;
    this.events.emit('assembly', { ...this.assemblyState });
  }

  /** 停止装配动画，无损恢复所有零件的位置、显隐和旋转姿态 */
  stopAssembly(): void {
    const hadActive = this.assembly.active || this.assemblyState.active || this.assemblyState.playing;
    this.assembly.reset();
    const totalSteps = this.assemblyConfig?.steps.length ?? 0;
    const totalParts = this.assemblyConfig?.steps.reduce((sum, g) => sum + g.length, 0) ?? 0;
    const duration = this.assemblyConfig
      ? computeAssemblyDuration(totalSteps, this.assemblyConfig.stepDuration, this.assemblyConfig.endHold)
      : 0;
    this.assemblyState = {
      ...IDLE_ASSEMBLY_STATE,
      loop: this.assemblyLoop,
      speed: this.assemblySpeed,
      duration,
      totalSteps,
      totalParts,
    };
    if (hadActive) {
      if (this.clip.enabled) this.updateClipPlane();
      this.markSceneDirty();
      this.needsRender = true;
      this.events.emit('tree', null);
    }
    this.events.emit('assembly', { ...this.assemblyState });
  }

  /** 把单个零件或分组当前的目标装配中心投影到视口归一化坐标（0..1），用于 3D 跟随说明标注 */
  getPartsScreenAnchor(partIds: number[]): ScreenAnchor | null {
    if (!this.model || !partIds.length) return null;
    let world: THREE.Vector3 | null = null;
    if (this.assembly.active) {
      world = this.assembly.getPartsWorldAnchor(partIds);
    } else {
      const box = new THREE.Box3();
      for (const id of partIds) {
        const obj = this.getObject(id);
        if (obj) box.union(boxOf(obj, false));
      }
      if (!box.isEmpty()) world = box.getCenter(new THREE.Vector3());
    }
    if (!world) return null;
    this.camera.updateMatrixWorld();
    const p = world.clone().project(this.camera);
    return {
      x: (p.x + 1) * 0.5,
      y: (1 - p.y) * 0.5,
      visible: p.z >= -1 && p.z <= 1,
    };
  }

  /**
   * 离线逐帧渲染装配动画会话（供 GIF / WebM 导出器使用）。
   * 期间锁定实时渲染循环、按需调整分辨率、逐帧同步渲染，finish() 时完整恢复现场。
   */
  beginAssemblyCapture(config: AssemblyConfig, targetWidth: number): {
    width: number;
    height: number;
    duration: number;
    background: string;
    renderAt: (time: number, ctx: CanvasRenderingContext2D) => { state: AssemblyState; anchor: ScreenAnchor | null };
    finish: () => void;
  } | null {
    if (!this.model || this.info?.flat || !config.steps.length) return null;

    const prevActive = this.assembly.active;
    const prevState = { ...this.assemblyState };
    const prevConfig = this.assemblyConfig
      ? { ...this.assemblyConfig, steps: this.assemblyConfig.steps.map((g) => [...g]) }
      : null;
    const prevSelection = this.selectedId;
    const prevExplode = this.explodeFactor;
    const prevDpr = this.renderer.getPixelRatio();
    const vpSize = this.size();

    const width = Math.max(160, Math.round(targetWidth / 2) * 2);
    const height = Math.max(120, Math.round((width * vpSize.height) / Math.max(1, vpSize.width) / 2) * 2);

    if (this.explodeFactor > 0 || this.explodeAnim) {
      this.explodeAnim = null;
      this.explode.reset();
      this.explodeFactor = 0;
    }
    if (this.tile.active) this.stopTile();
    if (this.selectedId !== null) this.select(null);

    this.assemblyCapturing = true;
    this.assemblyState = { ...this.assemblyState, playing: false };
    this.assembly.prepare(this.model, this.wrapper, this.animPivot, this.radius, config);

    const needResize = this.renderer.domElement.width < width || this.renderer.domElement.height < height;
    if (needResize) {
      this.renderer.setPixelRatio(1);
      this.renderer.setSize(width, height, false);
    }

    const background =
      this.renderSettings.background === 'color' && !(this.displayMode === 'illustration' && this.renderMode === 'raster')
        ? this.renderSettings.backgroundColor
        : this.effectiveScreenshotBackground();

    let finished = false;
    return {
      width,
      height,
      duration: this.assembly.duration,
      background,
      renderAt: (time: number, ctx: CanvasRenderingContext2D) => {
        const state = this.assembly.apply(time, false, this.assemblyLoop, this.assemblySpeed);
        if (this.clip.enabled) this.updateClipPlane();
        this.updateClipping();
        this.renderFrame();
        ctx.fillStyle = background;
        ctx.fillRect(0, 0, width, height);
        ctx.imageSmoothingEnabled = true;
        ctx.imageSmoothingQuality = 'high';
        ctx.drawImage(this.renderer.domElement, 0, 0, width, height);
        const anchor = state.activePartIds.length ? this.getPartsScreenAnchor(state.activePartIds) : null;
        return { state, anchor };
      },
      finish: () => {
        if (finished) return;
        finished = true;
        if (needResize) {
          this.renderer.setPixelRatio(prevDpr);
          this.renderer.setSize(vpSize.width, vpSize.height, false);
        }
        this.assembly.reset();
        this.assemblyConfig = prevConfig;
        if (prevActive && prevConfig && this.model) {
          this.assembly.prepare(this.model, this.wrapper, this.animPivot, this.radius, prevConfig);
          this.assemblyState = this.assembly.apply(prevState.time, false, this.assemblyLoop, this.assemblySpeed);
        } else {
          const totalSteps = prevConfig?.steps.length ?? 0;
          const totalParts = prevConfig?.steps.reduce((sum, g) => sum + g.length, 0) ?? 0;
          const duration = prevConfig
            ? computeAssemblyDuration(totalSteps, prevConfig.stepDuration, prevConfig.endHold)
            : 0;
          this.assemblyState = { ...IDLE_ASSEMBLY_STATE, loop: this.assemblyLoop, speed: this.assemblySpeed, duration, totalSteps, totalParts };
        }
        if (prevExplode > 0 && !prevActive) this.applyExplode(prevExplode);
        if (prevSelection !== null) this.select(prevSelection);
        if (this.clip.enabled) this.updateClipPlane();
        this.assemblyCapturing = false;
        this.markSceneDirty();
        this.needsRender = true;
        this.auxPending = true;
        this.events.emit('assembly', { ...this.assemblyState });
      },
    };
  }

  // ───────────────────────── 模型自带动画（骨骼 / 关键帧 / Morph） ─────────────────────────

  getModelAnimations(): ModelAnimationClipInfo[] {
    return this.clipAnim.getClips();
  }

  getModelAnimationState(): ModelAnimationState {
    return this.clipAnim.getState();
  }

  selectModelAnimation(index: number, autoPlay = false): void {
    if (!this.clipAnim.hasClips) return;
    if (autoPlay && this.assembly.active) this.stopAssembly();
    const state = this.clipAnim.select(index, autoPlay);
    this.markSceneDirty();
    this.needsRender = true;
    this.events.emit('modelAnimation', state);
  }

  playModelAnimation(): void {
    if (!this.clipAnim.hasClips) return;
    if (this.assembly.active) this.stopAssembly();
    const state = this.clipAnim.play();
    this.needsRender = true;
    this.events.emit('modelAnimation', state);
  }

  pauseModelAnimation(): void {
    if (!this.clipAnim.hasClips) return;
    const state = this.clipAnim.pause();
    this.events.emit('modelAnimation', state);
  }

  stopModelAnimation(): void {
    if (!this.clipAnim.hasClips) return;
    const state = this.clipAnim.stop();
    this.markSceneDirty();
    this.needsRender = true;
    this.events.emit('modelAnimation', state);
  }

  seekModelAnimation(value: number, normalized = true): void {
    if (!this.clipAnim.hasClips) return;
    if (this.assembly.active) this.stopAssembly();
    const state = this.clipAnim.seek(value, normalized);
    this.markSceneDirty();
    this.needsRender = true;
    this.events.emit('modelAnimation', state);
  }

  setModelAnimationLoop(loop: boolean): void {
    const state = this.clipAnim.setLoop(loop);
    this.events.emit('modelAnimation', state);
  }

  setModelAnimationSpeed(speed: number): void {
    const state = this.clipAnim.setSpeed(speed);
    this.events.emit('modelAnimation', state);
  }

  // ───────────────────────── 测量 ─────────────────────────

  /** 进入 / 退出测量模式；测量模式下点击模型是取点，不是选中 */
  setMeasureTool(tool: MeasureTool | null): void {
    this.quickActive = tool === 'quick';
    this.measure.setTool(tool === 'quick' ? null : tool);
    if (!this.quickActive) this.quick.clear();
    this.renderer.domElement.style.cursor = tool ? 'crosshair' : '';
    this.events.emit('measurePending', 0);
    this.needsRender = true;
  }

  getMeasureTool(): MeasureTool | null {
    return this.quickActive ? 'quick' : this.measure.tool;
  }

  setMeasureFormatter(formatter: MeasureFormatter): void {
    this.measureFormatter = formatter;
    this.measure.setFormatter(formatter);
    this.needsRender = true;
  }

  /** 取消正在进行的测量（已点的点作废） */
  cancelMeasure(): boolean {
    const had = this.measure.pendingCount > 0;
    this.measure.cancelPending();
    this.events.emit('measurePending', 0);
    this.needsRender = true;
    return had;
  }

  getMeasurements(): Measurement[] {
    return this.measure.list();
  }

  removeMeasurement(id: number): void {
    this.measure.remove(id);
    this.events.emit('measure', this.measure.list());
    this.needsRender = true;
  }

  clearMeasurements(): void {
    this.measure.clear();
    this.events.emit('measure', []);
    this.events.emit('measurePending', 0);
    this.needsRender = true;
  }

  // ───────────────────────── 专业尺寸标注 ─────────────────────────

  setDimensionsVisible(visible: boolean): void {
    const wasVisible = this.dimensions.visible;
    this.dimensions.setVisible(visible);
    if (visible) {
      this.syncDimensionItems();
      // 刚开启标注时，若自动长宽高落到了视口边缘或被底部控制条遮挡，平滑拉远一点留出标注留白
      if (!wasVisible && this.model && !this.editMode && !this.auxViews.length) {
        const { width, height } = this.size();
        const preview = this.dimensions.projectForCamera({
          box: this.dimensionTargetBox(false),
          camera: this.camera,
          width,
          height,
          colorCtx: this.dimensionColorContext(),
          includePending: false,
          interactive: false,
        });
        const cramped = preview.some(
          (d) =>
            d.label.y > height - 150 ||
            d.label.y < 72 ||
            d.label.x < 48 ||
            d.label.x > width - 48,
        );
        if (cramped) this.fitAll(true);
      }
    } else {
      this.renderer.domElement.style.cursor = this.measure.tool || this.quickActive ? 'crosshair' : '';
      for (const v of this.auxViews) v.dimOverlay.replaceChildren();
    }
    this.auxFitDirty = true;
    this.needsRender = true;
    this.auxPending = true;
  }

  getDimensionsVisible(): boolean {
    return this.dimensions.visible;
  }

  setDimensionStyle(patch: Partial<DimensionStyle>): void {
    this.dimensions.setStyle(patch);
    this.needsRender = true;
    this.auxPending = true;
  }

  getDimensionStyle(): DimensionStyle {
    return { ...this.dimensions.style };
  }

  setDimensionAuto(patch: Partial<DimensionAutoConfig>): void {
    const scopeChanged = patch.scope !== undefined && patch.scope !== this.dimensions.auto.scope;
    this.dimensions.setAuto(patch);
    if (scopeChanged) this.dimBoxDirty = true;
    this.syncDimensionItems();
    this.events.emit('dimensionAuto', {
      ...this.dimensions.auto,
      axisOffsets: { ...this.dimensions.auto.axisOffsets },
    });
    this.needsRender = true;
    this.auxPending = true;
  }

  getDimensionAuto(): DimensionAutoConfig {
    return {
      ...this.dimensions.auto,
      axisOffsets: { ...this.dimensions.auto.axisOffsets },
    };
  }

  setDimensionTool(tool: DimensionTool | null): void {
    this.dimensions.setTool(tool);
    if (this.dimensions.tool) {
      this.callouts.setTool(null);
      this.events.emit('calloutPending', false);
      if (!this.dimensions.visible) this.dimensions.setVisible(true);
      this.renderer.domElement.style.cursor = 'crosshair';
    } else {
      this.renderer.domElement.style.cursor = this.measure.tool || this.quickActive || this.callouts.tool ? 'crosshair' : '';
    }
    this.events.emit('dimensionPending', 0);
    this.needsRender = true;
  }

  getDimensionTool(): DimensionTool | null {
    return this.dimensions.tool;
  }

  setDimensionFormatter(formatter: DimensionFormatter): void {
    this.dimensions.setFormatter(formatter);
    this.needsRender = true;
    this.auxPending = true;
  }

  getDimensions(): DimensionItem[] {
    this.dimensionTargetBox();
    return this.dimensions.list();
  }

  updateDimension(id: string, patch: { label?: string; overrideText?: string; visible?: boolean; offset?: number }): void {
    if (!this.dimensions.updateItem(id, patch)) return;
    this.syncDimensionItems();
    if (id.startsWith('auto-')) {
      this.events.emit('dimensionAuto', this.getDimensionAuto());
    }
    this.needsRender = true;
    this.auxPending = true;
  }

  removeDimension(id: string): void {
    if (id.startsWith('auto-')) {
      this.updateDimension(id, { visible: false });
      return;
    }
    if (!this.dimensions.removeManual(id)) return;
    this.events.emit('dimensions', this.dimensions.list());
    this.events.emit('dimensionSelected', this.dimensions.getSelectedId());
    this.needsRender = true;
    this.auxPending = true;
  }

  clearManualDimensions(): void {
    this.dimensions.clearManual();
    this.events.emit('dimensions', this.dimensions.list());
    this.events.emit('dimensionPending', 0);
    this.events.emit('dimensionSelected', this.dimensions.getSelectedId());
    this.needsRender = true;
    this.auxPending = true;
  }

  resetAutoDimensionOffsets(): void {
    this.dimensions.resetAutoOffsets();
    this.syncDimensionItems();
    this.events.emit('dimensionAuto', this.getDimensionAuto());
    this.needsRender = true;
    this.auxPending = true;
  }

  selectDimension(id: string | null): void {
    if (!this.dimensions.setSelectedId(id)) return;
    this.events.emit('dimensionSelected', id);
    this.needsRender = true;
  }

  /** 取消正在进行的手动尺寸标注（第 1~3 步）；若无进行中操作，则取消选中的尺寸标注 */
  cancelDimension(): boolean {
    if (this.dimensions.cancelPending()) {
      this.events.emit('dimensionPending', 0);
      this.needsRender = true;
      return true;
    }
    if (this.dimensions.tool) {
      this.setDimensionTool(null);
      return true;
    }
    if (this.dimensions.getSelectedId()) {
      this.selectDimension(null);
      return true;
    }
    return false;
  }

  /** 在第 3 步拉出偏移预览时按 Enter 立即确认放置 */
  confirmDimensionPlacement(): boolean {
    if (!this.dimensions.isPlacingOffset()) return false;
    const added = this.dimensions.confirmOffsetPlacement();
    this.events.emit('dimensionPending', 0);
    if (added) {
      this.events.emit('dimensions', this.dimensions.list());
      this.events.emit('dimensionSelected', added.id);
      this.needsRender = true;
      this.auxPending = true;
      return true;
    }
    return false;
  }

  private dimensionTargetBox(emitIfChanged = true): THREE.Box3 | null {
    if (!this.model) return null;
    if (this.dimBoxDirty) {
      const prevSize = this.dimBoxCache ? this.dimBoxCache.getSize(new THREE.Vector3()) : null;
      let b: THREE.Box3;
      if (this.dimensions.auto.scope === 'selection' && this.selectedIds.length > 0) {
        b = new THREE.Box3();
        for (const id of this.selectedIds) {
          const obj = this.getObject(id);
          if (obj) b.union(boxOf(obj, true));
        }
        if (b.isEmpty()) b = boxOf(this.model, true);
      } else {
        b = boxOf(this.model, true);
      }
      this.dimBoxCache = b.isEmpty() ? null : b;
      this.dimBoxDirty = false;
      this.dimensions.syncAutoItems(this.dimBoxCache);
      if (emitIfChanged) {
        const nextSize = this.dimBoxCache ? this.dimBoxCache.getSize(new THREE.Vector3()) : null;
        const changed =
          !prevSize !== !nextSize ||
          (!!prevSize && !!nextSize && prevSize.distanceToSquared(nextSize) > 1e-10);
        if (changed) this.events.emit('dimensions', this.dimensions.list());
      }
    }
    return this.dimBoxCache;
  }

  private syncDimensionItems(): void {
    this.dimBoxDirty = true;
    this.dimensionTargetBox(false);
    this.events.emit('dimensions', this.dimensions.list());
  }

  private dimensionColorContext(paper = false): DimensionColorContext {
    if (paper) return { lightBackground: true, paper: true, accentColor: this.theme.measure };
    if (!this.isDrawingModel() && this.displayMode === 'illustration' && this.renderMode === 'raster') {
      return { lightBackground: true, paper: true, accentColor: this.theme.measure };
    }
    if (this.isDrawingModel()) {
      return { lightBackground: this.isLightDrawingBackground(), accentColor: this.theme.measure };
    }
    if (this.renderSettings.background === 'color') {
      const c = new THREE.Color(this.renderSettings.backgroundColor);
      const lum = 0.2126 * c.r + 0.7152 * c.g + 0.0722 * c.b;
      return { lightBackground: lum > 0.48, accentColor: this.theme.measure };
    }
    if (this.renderSettings.background === 'environment') {
      return { lightBackground: this.renderSettings.environment !== 'dark', accentColor: this.theme.measure };
    }
    return { lightBackground: this.isLightDrawingBackground(), accentColor: this.theme.measure };
  }

  private renderDimensions(): void {
    if (this.editMode) return;
    const { width, height } = this.size();
    const colorCtx = this.dimensionColorContext();
    if (this.dimensions.visible || this.dimensions.tool) {
      this.dimensions.render({
        box: this.dimensionTargetBox(),
        camera: this.camera,
        width,
        height,
        colorCtx,
      });
    }
    if (this.callouts.visible || this.callouts.tool) {
      this.callouts.render({
        resolveObject: this.resolveCalloutObject,
        camera: this.camera,
        width,
        height,
        colorCtx,
      });
    } else {
      this.callouts.element.replaceChildren();
    }
    const showGizmo = this.shouldShowMoveGizmo();
    this.gizmo.setActive(showGizmo);
    if (showGizmo || this.marqueeDrag) {
      const selBox = showGizmo ? this.selectedWorldBox() : null;
      this.gizmo.render({
        originWorld: selBox ? selBox.getCenter(new THREE.Vector3()) : null,
        camera: this.camera,
        width,
        height,
        worldRadius: this.radius,
      });
    }
  }

  // ───────────────────────── 三维引线标注与零件编号 ─────────────────────────

  private readonly resolveCalloutObject = (item: CalloutItem): THREE.Object3D | null => {
    if (!this.model) return null;
    if (item.partId !== undefined) {
      const direct = this.getObject(item.partId);
      if (direct) return direct;
    }
    if (item.partPath) {
      const byPath = this.findObjectByPath(item.partPath);
      if (byPath !== null) {
        item.partId = byPath;
        return this.getObject(byPath);
      }
    }
    return null;
  };

  setCalloutsVisible(visible: boolean): void {
    this.callouts.setVisible(visible);
    if (!visible) {
      for (const v of this.auxViews) v.calloutOverlay.replaceChildren();
    }
    this.needsRender = true;
    this.auxPending = true;
  }

  getCalloutsVisible(): boolean {
    return this.callouts.visible;
  }

  setCalloutStyle(patch: Partial<CalloutStyleConfig>): void {
    this.callouts.setStyle(patch);
    this.needsRender = true;
    this.auxPending = true;
  }

  getCalloutStyle(): CalloutStyleConfig {
    return { ...this.callouts.style };
  }

  setCalloutTool(tool: 'point' | 'note' | null): void {
    if (tool) {
      if (this.dimensions.tool) {
        this.dimensions.setTool(null);
        this.events.emit('dimensionPending', 0);
      }
      if (!this.callouts.visible) this.callouts.setVisible(true);
      this.renderer.domElement.style.cursor = 'crosshair';
    } else {
      this.renderer.domElement.style.cursor = this.measure.tool || this.quickActive || this.dimensions.tool ? 'crosshair' : '';
    }
    this.callouts.setTool(tool);
    this.events.emit('calloutPending', false);
    this.needsRender = true;
  }

  getCalloutTool(): 'point' | 'note' | null {
    return this.callouts.tool;
  }

  setActiveSceneViewId(viewId: string | null): void {
    this.callouts.setActiveViewId(viewId);
    this.events.emit('callouts', this.callouts.list());
    this.needsRender = true;
    this.auxPending = true;
  }

  getActiveSceneViewId(): string | null {
    return this.callouts.getActiveViewId();
  }

  getCallouts(onlyActiveView = false): CalloutItem[] {
    return this.callouts.list(onlyActiveView);
  }

  setCallouts(items: CalloutItem[]): void {
    this.callouts.setAllItems(items);
    this.events.emit('callouts', this.callouts.list());
    this.events.emit('calloutSelected', this.callouts.getSelectedId());
    this.needsRender = true;
    this.auxPending = true;
  }

  updateCallout(id: string, patch: Partial<Omit<CalloutItem, 'id'>>): void {
    if (!this.callouts.updateItem(id, patch)) return;
    this.events.emit('callouts', this.callouts.list());
    this.needsRender = true;
    this.auxPending = true;
  }

  removeCallout(id: string): void {
    if (!this.callouts.removeItem(id)) return;
    this.events.emit('callouts', this.callouts.list());
    this.events.emit('calloutSelected', this.callouts.getSelectedId());
    this.needsRender = true;
    this.auxPending = true;
  }

  clearActiveViewCallouts(): void {
    this.callouts.clearActiveViewItems();
    this.events.emit('callouts', this.callouts.list());
    this.events.emit('calloutSelected', null);
    this.needsRender = true;
    this.auxPending = true;
  }

  clearActiveViewPartCallouts(): number {
    const removed = this.callouts.clearActiveViewAutoItems();
    if (removed > 0) {
      this.events.emit('callouts', this.callouts.list());
      this.events.emit('calloutSelected', this.callouts.getSelectedId());
      this.needsRender = true;
      this.auxPending = true;
    }
    return removed;
  }

  selectCallout(id: string | null): void {
    if (!this.callouts.setSelectedId(id)) return;
    this.events.emit('calloutSelected', id);
    this.needsRender = true;
  }

  cancelCallout(): boolean {
    if (this.callouts.cancelPending()) {
      this.events.emit('calloutPending', false);
      this.needsRender = true;
      return true;
    }
    if (this.callouts.tool) {
      this.setCalloutTool(null);
      return true;
    }
    if (this.callouts.getSelectedId()) {
      this.selectCallout(null);
      return true;
    }
    return false;
  }

  confirmCalloutPlacement(defaultLabel = 'Part'): boolean {
    if (!this.callouts.isPlacingLeader()) return false;
    const { width, height } = this.size();
    const added = this.callouts.confirmPointCallout(this.camera, width, height, defaultLabel);
    this.events.emit('calloutPending', false);
    if (added) {
      this.events.emit('callouts', this.callouts.list());
      this.events.emit('calloutSelected', added.id);
      this.events.emit('calloutEditRequest', added.id);
      this.needsRender = true;
      this.auxPending = true;
      return true;
    }
    return false;
  }

  /** 将当前视图所有可见带引线标注自动整理到模型左右两侧对齐成列 */
  alignCalloutsToColumns(): number {
    if (!this.model) return 0;
    const { width, height } = this.size();
    const count = this.callouts.alignVisibleToColumns({
      resolveObject: this.resolveCalloutObject,
      camera: this.camera,
      width,
      height,
      modelBox: boxOf(this.model, true),
    });
    if (count > 0) {
      this.events.emit('callouts', this.callouts.list());
      this.needsRender = true;
      this.auxPending = true;
    }
    return count;
  }

  /** 查询指定零件的默认图层名称与物件名称（供引线快捷填入芯片与面板使用） */
  getPartLabelHints(partId: number): { layer?: string; objectName?: string } | null {
    if (!this.model) return null;
    const obj = this.getObject(partId);
    if (!obj) return null;
    const layer = resolvePartDefaultLayerName(obj, this.model) || undefined;
    const objectName = resolvePartObjectName(obj, this.model) || undefined;
    return { layer, objectName };
  }

  /**
   * 一键批量生成零件图层名称 / 物件名称 / BOM 编号标注：
   * - 默认 `source = 'layer'`：直接读取模型各构件所属的默认图层名称（如 Rhino / CAD / FBX 图层 A, B, C, D, E, F, G, H, L），无需等待零件几何去重分析，0 延迟秒出；
   * - `source = 'name'`：优先读取构件显式物件名称（未命名构件自动回退图层名）；
   * - `source = 'code'`：按几何规格自动生成 BOM 零件编号；
   * - `showLeader = false` 时：直接在每个构件顶部偏上位置标出简洁图层名/名称；
   * - `showLeader = true` 时：从构件表面向模型外围放射状拉出短引线与标签。
   */
  async generatePartCodeCallouts(options: {
    source?: CalloutLabelSource;
    scope: 'all' | 'selected';
    dedupe: 'each' | 'group';
    showLeader: boolean;
    includeName?: boolean;
    useInstanceCode?: boolean;
    color?: string;
    fallbackLabel?: string;
    resolveGroupName?: (groupIndex: number) => string;
  }): Promise<number> {
    if (!this.model || this.isDrawingModel()) return 0;
    const source: CalloutLabelSource = options.source ?? 'layer';
    const selectedSet = options.scope === 'selected' ? new Set(this.selectedLeafPartIds()) : null;
    const { width, height } = this.size();
    const refSpan = Math.max(240, Math.min(width, height));

    this.camera.updateMatrixWorld();
    const vp = new THREE.Matrix4().multiplyMatrices(this.camera.projectionMatrix, this.camera.matrixWorldInverse);
    const isPersp = (this.camera as THREE.PerspectiveCamera).isPerspectiveCamera === true;
    const modelCenter2d =
      projectWorldPoint(boxOf(this.model, true).getCenter(new THREE.Vector3()), vp.elements, width, height, isPersp) ??
      ([width * 0.5, height * 0.5] as [number, number]);

    const computeOffset2d = (obj: THREE.Object3D, localAnchor: [number, number, number]): [number, number] => {
      if (!options.showLeader) return [0, -18];
      const wPos = new THREE.Vector3(...localAnchor).applyMatrix4(obj.matrixWorld);
      const a2 = projectWorldPoint(wPos, vp.elements, width, height, isPersp);
      if (a2) {
        const rx = a2[0] - modelCenter2d[0];
        const ry = a2[1] - modelCenter2d[1];
        const rLen = Math.hypot(rx, ry);
        if (rLen > 8) {
          return [Math.round((rx / rLen) * 52), Math.round((ry / rLen) * 44 - 16)];
        }
        return [48, -42];
      }
      return [0, -18];
    };

    const isVisibleChain = (obj: THREE.Object3D): boolean => {
      for (let cur: THREE.Object3D | null = obj; cur; cur = cur.parent) {
        if (!cur.visible) return false;
      }
      return true;
    };

    const drafts: Omit<CalloutItem, 'id'>[] = [];
    const activeViewId = this.callouts.getActiveViewId() ?? undefined;

    if (source !== 'code') {
      const seenLabels = new Set<string>();
      const parts = collectParts(this.model);
      for (const obj of parts) {
        if (selectedSet && !selectedSet.has(obj.id)) continue;
        if (!isVisibleChain(obj)) continue;

        const layerName = resolvePartDefaultLayerName(obj, this.model);
        const objectName = resolvePartObjectName(obj, this.model);
        const primary = (source === 'name' ? objectName : layerName) || options.fallbackLabel || '';
        if (!primary) continue;

        if (options.dedupe === 'group') {
          const key = primary.toLowerCase();
          if (seenLabels.has(key)) continue;
          seenLabels.add(key);
        }

        const localAnchor = computePartTopLocalAnchor(obj);
        const partPath = this.getObjectPath(obj.id) ?? undefined;
        const offset2d = computeOffset2d(obj, localAnchor);
        const attachDistinctObjName =
          Boolean(options.includeName) && source === 'layer' && Boolean(objectName) && objectName !== primary;

        drafts.push({
          kind: 'part',
          partId: obj.id,
          partPath,
          localAnchor,
          code: attachDistinctObjName ? primary : undefined,
          title: attachDistinctObjName ? objectName : primary,
          style: attachDistinctObjName || options.showLeader ? 'leader' : 'balloon',
          color: options.color,
          offset2d,
          refSpan,
          showLeader: options.showLeader,
          visible: true,
          viewId: activeViewId,
        });
      }
    } else {
      const report = await this.getPartsReport();
      if (!report) return 0;
      const seenGroups = new Set<number>();

      for (const entry of report.parts) {
        if (selectedSet && !selectedSet.has(entry.id)) continue;
        const obj = this.getObject(entry.id);
        if (!obj || !isVisibleChain(obj)) continue;
        if (options.dedupe === 'group') {
          if (seenGroups.has(entry.group)) continue;
          seenGroups.add(entry.group);
        }

        const grp = report.groups[entry.group];
        const code = options.useInstanceCode ? entry.code : (grp?.code ?? entry.code);
        const partName = options.resolveGroupName
          ? options.resolveGroupName(entry.group)
          : (entry.name || grp?.name || resolvePartDefaultLayerName(obj, this.model));
        const localAnchor = computePartTopLocalAnchor(obj);
        const partPath = this.getObjectPath(obj.id) ?? undefined;
        const offset2d = computeOffset2d(obj, localAnchor);

        drafts.push({
          kind: 'part',
          partId: obj.id,
          partPath,
          localAnchor,
          code: options.includeName ? code : undefined,
          title: options.includeName ? (partName || code) : code,
          style: options.includeName ? 'leader' : 'balloon',
          color: options.color,
          offset2d,
          refSpan,
          showLeader: options.showLeader,
          visible: true,
          viewId: activeViewId,
        });
      }
    }

    if (!drafts.length) return 0;
    if (!this.callouts.visible) this.callouts.setVisible(true);
    this.callouts.addItems(drafts, true);
    this.events.emit('callouts', this.callouts.list());
    this.needsRender = true;
    this.auxPending = true;
    return drafts.length;
  }

  private startCalloutDrag(cal: ProjectedCallout2D, clientX: number, clientY: number): void {
    const item = this.callouts.getItem(cal.id);
    if (!item) return;
    this.calloutDrag = {
      callout: cal,
      startX: clientX,
      startY: clientY,
      startOffset: [item.offset2d[0], item.offset2d[1]],
      moved: false,
    };
    this.selectCallout(cal.id);
    this.renderer.domElement.style.cursor = 'grabbing';

    const onMove = (ev: PointerEvent) => {
      if (!this.calloutDrag) return;
      const dx = ev.clientX - this.calloutDrag.startX;
      const dy = ev.clientY - this.calloutDrag.startY;
      if (!this.calloutDrag.moved && Math.hypot(dx, dy) > 3) this.calloutDrag.moved = true;
      if (!this.calloutDrag.moved) return;
      const { width, height } = this.size();
      this.callouts.applyDragDelta(this.calloutDrag.callout.id, dx, dy, this.calloutDrag.startOffset, width, height);
      this.needsRender = true;
      this.auxPending = true;
    };

    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
      const drag = this.calloutDrag;
      this.calloutDrag = null;
      this.renderer.domElement.style.cursor = this.callouts.getHoveredId() ? 'grab' : '';
      if (drag && drag.moved) {
        this.events.emit('callouts', this.callouts.list());
      }
    };

    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
  }

  private startDimensionDrag(dim: ProjectedDimension2D, clientX: number, clientY: number): void {
    const startOffset = this.dimensions.getOffsetFor(dim.id);
    this.dimDrag = { dim, startX: clientX, startY: clientY, startOffset, moved: false };
    this.renderer.domElement.style.cursor = 'grabbing';

    const onMove = (ev: PointerEvent) => {
      if (!this.dimDrag) return;
      const dx = ev.clientX - this.dimDrag.startX;
      const dy = ev.clientY - this.dimDrag.startY;
      if (!this.dimDrag.moved && Math.hypot(dx, dy) > 3) this.dimDrag.moved = true;
      if (!this.dimDrag.moved) return;
      this.dimensions.applyDragDelta(this.dimDrag.dim, dx, dy, this.dimDrag.startOffset);
      this.needsRender = true;
      this.auxPending = true;
    };

    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
      const drag = this.dimDrag;
      this.dimDrag = null;
      this.renderer.domElement.style.cursor = this.dimensions.getHoveredId() ? 'grab' : '';
      if (!drag) return;
      if (!drag.moved) {
        this.selectDimension(drag.dim.id);
      } else {
        this.syncDimensionItems();
        if (drag.dim.id.startsWith('auto-')) this.events.emit('dimensionAuto', this.getDimensionAuto());
      }
    };

    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
  }

  // ───────────────────────── 材质 ─────────────────────────

  private modelSize(): number {
    return this.radius * 2;
  }

  /** 材质库贴图的读取方式（网页 / 桌面版不同，由 UI 提供） */
  setTextureResolver(resolver: TextureResolver | null): void {
    this.textureResolver = resolver;
  }

  /** 异步挂上材质库贴图，挂好后重新渲染 */
  private attachTextures(material: THREE.MeshPhysicalMaterial, def: MaterialDef): void {
    if (!hasTextures(def) || !this.textureResolver) return;
    void applyLibraryTextures(material, def, this.textureResolver).then((ok) => {
      if (!ok) return;
      this.ptMaterialsDirty = true;
      this.needsRender = true;
    });
  }

  private needsUVs(def: MaterialDef): boolean {
    return (!!def.pattern && def.pattern !== 'none') || hasTextures(def);
  }

  private setObjectMaterial(target: THREE.Object3D, def: MaterialDef | null, sharedMat?: THREE.MeshPhysicalMaterial): void {
    if (def === null) {
      forEachMesh(target, (mesh) => {
        if (!('slImported' in mesh.userData)) return;
        mesh.userData.slOrig = mesh.userData.slImported;
        delete mesh.userData.slImported;
        delete mesh.userData.slMaterialDef;
      });
      return;
    }
    const material = sharedMat ?? createPhysicalMaterial(def, this.modelSize());
    if (!sharedMat) this.attachTextures(material, def);
    forEachMesh(target, (mesh) => {
      if (!('slImported' in mesh.userData)) mesh.userData.slImported = mesh.userData.slOrig;
      // 几何体按面分了组（例如 STEP 的分色面）时，用同一个材质填满材质数组，光线追踪按组取材质
      const groups = mesh.geometry.groups.length;
      mesh.userData.slOrig = groups > 1 ? Array.from({ length: groups }, () => material) : material;
      mesh.userData.slMaterialDef = { ...def };
      if (this.needsUVs(def)) ensureBoxUVs(mesh.geometry, this.modelSize() / 6);
    });
  }

  /** 给对象（零件或组件下的所有网格）指定材质；同一次指定共用一个材质实例 */
  assignMaterial(id: number, def: MaterialDef): void {
    const target = this.getObject(id);
    if (!target) return;
    this.setObjectMaterial(target, def);
    this.refreshMaterials();
    this.markSceneDirty();
    this.events.emit('material', id);
    this.invalidateParts();
  }

  /** 把材质应用到所有和目标对象使用相同材质的零件，返回受影响的零件数 */
  assignMaterialToMatching(id: number, def: MaterialDef): number {
    const target = this.getObject(id);
    if (!target || !this.model) return 0;
    const refDef = this.getMaterial(id);
    const sigOf = (o: THREE.Object3D) => {
      const refs = new Set<THREE.Material>();
      const keys = new Set<string>();
      forEachMesh(o, (m) => {
        const orig = m.userData.slOrig as THREE.Material | THREE.Material[];
        for (const mat of Array.isArray(orig) ? orig : [orig]) {
          refs.add(mat);
          const color = (mat as THREE.MeshStandardMaterial).color?.getHexString?.() ?? '';
          if (mat.name || color) keys.add(`${mat.name}|${color}`);
        }
      });
      return { refs, keys };
    };
    const targetSig = refDef ? null : sigOf(target);
    const matches = collectParts(this.model).filter((part) => {
      if (part === target || isAncestorOrSelf(target, part)) return true;
      if (refDef) return this.getMaterial(part.id)?.id === refDef.id;
      const sig = sigOf(part);
      for (const r of sig.refs) if (targetSig!.refs.has(r)) return true;
      for (const k of sig.keys) if (targetSig!.keys.has(k)) return true;
      return false;
    });
    const targets = matches.length ? matches : [target];
    const material = createPhysicalMaterial(def, this.modelSize());
    this.attachTextures(material, def);
    for (const part of targets) this.setObjectMaterial(part, def, material);
    this.refreshMaterials();
    this.markSceneDirty();
    this.events.emit('material', id);
    this.invalidateParts();
    return targets.length;
  }

  getMaterialSnapshot(): Map<number, MaterialDef | null> {
    const snap = new Map<number, MaterialDef | null>();
    if (!this.model) return snap;
    for (const part of collectParts(this.model)) {
      const def = this.getMaterial(part.id);
      snap.set(part.id, def ? { ...def } : null);
    }
    return snap;
  }

  applyMaterialSnapshot(snap: Map<number, MaterialDef | null>): void {
    if (!this.model) return;
    let changed = false;
    for (const [id, def] of snap) {
      const target = this.getObject(id);
      if (!target) continue;
      const cur = this.getMaterial(id);
      if (JSON.stringify(cur) === JSON.stringify(def)) continue;
      this.setObjectMaterial(target, def);
      changed = true;
    }
    if (!changed) return;
    this.refreshMaterials();
    this.markSceneDirty();
    this.events.emit('material', this.selectedId ?? 0);
    this.invalidateParts();
  }

  // ───────────────────────── 剖切面 ─────────────────────────

  getClip(): ClipState {
    return { ...this.clip };
  }

  setClip(patch: Partial<ClipState>): void {
    this.clip = { ...this.clip, ...patch };
    if (patch.position !== undefined) this.clip.position = THREE.MathUtils.clamp(this.clip.position, 0, 1);
    this.updateClipPlane();
    this.needsRender = true;
  }

  private ensureClipHelper() {
    if (this.clipHelper) return this.clipHelper;
    const group = new THREE.Group();
    group.userData.slInternal = true;
    const fill = new THREE.Mesh(
      new THREE.PlaneGeometry(1, 1),
      new THREE.MeshBasicMaterial({
        color: this.theme.selection,
        transparent: true,
        opacity: 0.1,
        depthWrite: false,
        side: THREE.DoubleSide,
      }),
    );
    fill.userData.slInternal = true;
    fill.raycast = () => {};
    const pts = new Float32Array([-0.5, -0.5, 0, 0.5, -0.5, 0, 0.5, 0.5, 0, -0.5, 0.5, 0]);
    const frameGeo = new THREE.BufferGeometry();
    frameGeo.setAttribute('position', new THREE.BufferAttribute(pts, 3));
    const frame = new THREE.LineLoop(frameGeo, new THREE.LineBasicMaterial({ color: this.theme.selection, transparent: true, opacity: 0.75 }));
    frame.userData.slInternal = true;
    frame.raycast = () => {};
    group.add(fill, frame);
    group.visible = false;
    this.scene.add(group);
    this.clipHelper = { group, fill, frame };
    return this.clipHelper;
  }

  private updateClipPlane(): void {
    if (!this.clip.enabled || !this.model) {
      this.renderer.clippingPlanes = [];
      if (this.clipHelper) this.clipHelper.group.visible = false;
      this.auxPending = true;
      return;
    }
    const box = boxOf(this.model);
    if (box.isEmpty()) {
      this.renderer.clippingPlanes = [];
      if (this.clipHelper) this.clipHelper.group.visible = false;
      return;
    }
    const axis = this.clip.axis;
    const minVal = box.min[axis];
    const maxVal = box.max[axis];
    const span = Math.max(maxVal - minVal, 1e-4);
    const margin = Math.max(span * 0.02, 1e-4);
    const coord = THREE.MathUtils.lerp(minVal - margin, maxVal + margin, this.clip.position);
    const sign = this.clip.flip ? 1 : -1;
    const normal = this.clipPlane.normal.set(axis === 'x' ? sign : 0, axis === 'y' ? sign : 0, axis === 'z' ? sign : 0);
    const point = box.getCenter(new THREE.Vector3());
    point[axis] = coord;
    this.clipPlane.constant = -normal.dot(point);
    this.renderer.clippingPlanes = [this.clipPlane];

    const helper = this.ensureClipHelper();
    helper.group.visible = this.clip.showPlane;
    if (this.clip.showPlane) {
      const size = box.getSize(new THREE.Vector3());
      const eps = Math.max(this.radius * 0.001, 1e-4);
      helper.group.position.copy(point).addScaledVector(normal, eps);
      if (axis === 'x') {
        helper.group.rotation.set(0, Math.PI / 2, 0);
        helper.group.scale.set(Math.max(size.z * 1.15, 1e-3), Math.max(size.y * 1.15, 1e-3), 1);
      } else if (axis === 'y') {
        helper.group.rotation.set(-Math.PI / 2, 0, 0);
        helper.group.scale.set(Math.max(size.x * 1.15, 1e-3), Math.max(size.z * 1.15, 1e-3), 1);
      } else {
        helper.group.rotation.set(0, 0, 0);
        helper.group.scale.set(Math.max(size.x * 1.15, 1e-3), Math.max(size.y * 1.15, 1e-3), 1);
      }
    }
    this.auxPending = true;
  }

  /** 实时修改已指定的材质（材质编辑器拖滑块时调用） */
  updateMaterial(id: number, def: MaterialDef): void {
    const target = this.getObject(id);
    if (!target) return;
    const touched = new Set<THREE.MeshPhysicalMaterial>();
    forEachMesh(target, (mesh) => {
      const orig = mesh.userData.slOrig as THREE.Material | THREE.Material[];
      const m = Array.isArray(orig) ? orig[0] : orig;
      if (mesh.userData.slMaterialDef && (m as THREE.MeshPhysicalMaterial).isMeshPhysicalMaterial) {
        touched.add(m as THREE.MeshPhysicalMaterial);
        mesh.userData.slMaterialDef = def;
        if (this.needsUVs(def)) ensureBoxUVs(mesh.geometry, this.modelSize() / 6);
      }
    });
    if (!touched.size) return this.assignMaterial(id, def);
    for (const m of touched) {
      updatePhysicalMaterial(m, def, this.modelSize());
      this.attachTextures(m, def);
      this.xrayCache.get(m)?.dispose();
      this.xrayCache.delete(m);
      this.illusCache.get(m)?.dispose();
      this.illusCache.delete(m);
    }
    this.refreshMaterials();
    this.events.emit('material', id);
  }

  /** 恢复文件里的原始材质 */
  resetMaterial(id: number): void {
    const target = this.getObject(id);
    if (!target) return;
    forEachMesh(target, (mesh) => {
      if (!('slImported' in mesh.userData)) return;
      mesh.userData.slOrig = mesh.userData.slImported;
      delete mesh.userData.slImported;
      delete mesh.userData.slMaterialDef;
    });
    this.refreshMaterials();
    this.markSceneDirty();
    this.events.emit('material', id);
    this.invalidateParts();
  }

  /** 对象当前指定的材质；用的是文件原始材质时返回 null */
  getMaterial(id: number): MaterialDef | null {
    const target = this.getObject(id);
    if (!target) return null;
    let def: MaterialDef | null = null;
    forEachMesh(target, (mesh) => {
      def ??= (mesh.userData.slMaterialDef as MaterialDef | undefined) ?? null;
    });
    return def;
  }

  /** 读取已缓存的材质球缩略图（同步，不触发渲染） */
  peekMaterialThumbnail(def: MaterialDef): string | null {
    return this.preview?.peek(def) ?? null;
  }

  /** 材质球缩略图（data URL）；带材质库贴图的会先加载贴图 */
  materialThumbnail(def: MaterialDef): Promise<string> {
    this.preview ??= new MaterialPreview();
    return this.preview.thumbnailAsync(def, this.textureResolver);
  }

  /** 清理材质库贴图和缩略图缓存（重新授权或重扫后用） */
  clearMaterialCaches(libraryId?: string): void {
    clearLibraryTextureCache(libraryId);
    this.preview?.clearCache(libraryId);
  }

  // ───────────────────────── 环境与渲染 ─────────────────────────

  getRenderSettings(): RenderSettings {
    return { ...this.renderSettings };
  }

  setRenderSettings(patch: Partial<RenderSettings>): void {
    const prev = this.renderSettings;
    const next = { ...prev, ...patch };
    this.renderSettings = next;

    if (next.environment !== prev.environment || patch.environment) {
      if (next.environment === 'custom') {
        if (this.customEnvironment) this.envTexture = this.customEnvironment;
      } else {
        this.envTexture = createEnvironment(next.environment);
      }
      this.scene.environment = this.envTexture;
    }
    const rot = THREE.MathUtils.degToRad(next.environmentRotation);
    this.scene.environmentRotation.set(0, rot, 0);
    this.scene.backgroundRotation.set(0, rot, 0);
    this.applyEnvironmentIntensity();

    this.applyBackground();

    this.headlight.intensity = next.headlight && this.renderMode === 'raster' ? 1.4 : 0;
    this.renderer.toneMapping = TONE_MAPPING[next.toneMapping];
    this.renderer.toneMappingExposure = next.exposure;

    if (next.groundShadow !== prev.groundShadow) {
      this.renderer.shadowMap.enabled = next.groundShadow;
      this.applyShadowCasting();
      this.updateGround();
      this.markSceneDirty();
    }
    this.pathTracer?.updateEnvironment();
    this.pathTracer?.updateLights();
    this.needsRender = true;
  }

  /** 导入 HDR / EXR / 普通全景图作为环境 */
  async loadEnvironment(file: File): Promise<void> {
    const tex = await loadEnvironmentFile(file);
    this.customEnvironment?.dispose();
    this.customEnvironment = tex;
    this.setRenderSettings({ environment: 'custom' });
  }

  private applyBackground(): void {
    const s = this.renderSettings;
    const resolved = resolveViewportBackground({
      hasModel: !!(this.model && this.info),
      isDrawing: this.isDrawingModel(),
      displayMode: this.displayMode,
      renderMode: this.renderMode,
      drawingBg: this.drawingBg,
      renderBg: s.background,
      renderBgColor: s.backgroundColor,
    });
    if (resolved.kind === 'transparent') {
      this.scene.background = null;
      this.renderer.setClearColor(0x000000, 0);
    } else if (resolved.kind === 'clear') {
      this.scene.background = null;
      this.renderer.setClearColor(resolved.color, 1);
    } else if (resolved.kind === 'environment') {
      this.renderer.setClearColor(0x000000, 0);
      this.scene.background = this.envTexture;
      this.scene.backgroundBlurriness = 0.12;
    } else {
      this.renderer.setClearColor(0x000000, 0);
      this.scene.background = new THREE.Color(resolved.hex);
    }
    this.needsRender = true;
  }

  private applyEnvironmentIntensity(): void {
    const k = this.renderSettings.environmentIntensity * this.theme.environmentIntensity;
    this.scene.environmentIntensity = k;
    this.scene.backgroundIntensity = this.renderSettings.environmentIntensity;
  }

  private applyShadowCasting(): void {
    const on = this.renderSettings.groundShadow;
    if (this.model) {
      forEachMesh(this.model, (m) => {
        m.castShadow = on;
        m.receiveShadow = on;
      });
    }
  }

  /** 地面放在模型（未爆炸时）的底部，阴影灯从上方照下来 */
  private updateGround(): void {
    if (!this.model) {
      this.ground.visible = false;
      return;
    }
    const box = boxOf(this.model);
    if (box.isEmpty()) return;
    const center = box.getCenter(new THREE.Vector3());
    const r = this.radius;
    this.ground.position.set(center.x, box.min.y - r * 0.002, center.z);
    this.ground.scale.setScalar(r * 24);
    this.ground.visible = this.renderSettings.groundShadow && !this.info?.flat && this.displayMode !== 'illustration';
    this.shadowLight.position.set(center.x + r * 0.6, center.y + r * 4, center.z + r * 0.9);
    this.shadowLight.target.position.copy(center);
    const cam = this.shadowLight.shadow.camera;
    cam.left = cam.bottom = -r * 1.8;
    cam.right = cam.top = r * 1.8;
    cam.near = r * 0.5;
    cam.far = r * 8;
    cam.updateProjectionMatrix();
    this.shadowLight.shadow.needsUpdate = true;
    this.applyShadowCasting();
  }

  getRenderMode(): RenderMode {
    return this.renderMode;
  }

  /** 光线追踪：第一次开启时才加载 three-gpu-pathtracer */
  async setRenderMode(mode: RenderMode): Promise<void> {
    if (mode === this.renderMode) return;
    if (mode === 'pathtrace') {
      const { WebGLPathTracer } = await import('three-gpu-pathtracer');
      if (!this.pathTracer) {
        const pt = new WebGLPathTracer(this.renderer);
        pt.bounces = 6;
        pt.transmissiveBounces = 10;
        pt.filterGlossyFactor = 0.4;
        pt.minSamples = 1;
        pt.renderDelay = 60;
        pt.fadeDuration = 250;
        pt.dynamicLowRes = true;
        pt.lowResScale = 0.35;
        this.pathTracer = pt;
      }
      this.renderMode = 'pathtrace';
      // 光线追踪只算网格：辅助线、测量线先藏起来，显示模式切回着色
      this.displayModeBeforeRender = this.displayMode;
      this.displayMode = 'shaded';
      this.measure.group.visible = false;
      this.ground.material = this.groundMatteMaterial;
      this.headlight.intensity = 0;
      this.onDisplayModeChanged();
      this.pathTracer.setScene(this.scene, this.camera);
      this.ptSceneDirty = false;
    } else {
      this.offline?.reject(new Error('cancelled'));
      this.offline = null;
      this.renderMode = 'raster';
      if (this.displayModeBeforeRender) this.displayMode = this.displayModeBeforeRender;
      this.displayModeBeforeRender = null;
      this.measure.group.visible = true;
      this.ground.material = this.groundShadowMaterial;
      this.headlight.intensity = this.renderSettings.headlight ? 1.4 : 0;
      this.onDisplayModeChanged();
    }
    this.events.emit('renderMode', this.renderMode);
    this.events.emit('renderSamples', 0);
    this.needsRender = true;
  }

  /**
   * 渲染出图：用光线追踪累积指定的采样数，可以放大分辨率。
   * 过程中会临时提高画布分辨率，完成后恢复。
   */
  async renderImage(options: RenderImageOptions): Promise<Blob> {
    const wasRaster = this.renderMode === 'raster';
    await this.setRenderMode('pathtrace');
    const pt = this.pathTracer!;
    const ratio = this.renderer.getPixelRatio();
    const { width, height } = this.size();
    const maxSize = this.renderer.capabilities.maxTextureSize;
    const scale = Math.min(options.scale, maxSize / (Math.max(width, height) * ratio));
    this.renderer.setPixelRatio(ratio * scale);
    this.renderer.setSize(width, height, false);
    pt.dynamicLowRes = false;
    pt.renderDelay = 0;
    pt.fadeDuration = 0;
    pt.updateCamera();
    pt.reset();
    this.controls.enabled = false;

    const restore = () => {
      this.renderer.setPixelRatio(ratio);
      this.renderer.setSize(width, height, false);
      pt.dynamicLowRes = true;
      pt.renderDelay = 60;
      pt.fadeDuration = 250;
      this.controls.enabled = true;
      pt.updateCamera();
      pt.reset();
      if (wasRaster) void this.setRenderMode('raster');
    };

    return new Promise<Blob>((resolve, reject) => {
      this.offline = { target: Math.max(1, options.samples), resolve, reject, onProgress: options.onProgress, restore };
      options.signal?.addEventListener('abort', () => {
        if (!this.offline || this.offline.resolve !== resolve) return;
        this.offline = null;
        restore();
        reject(new DOMException('Aborted', 'AbortError'));
      });
    });
  }

  private markSceneDirty(): void {
    this.auxFitDirty = true;
    this.quickDirty = true;
    this.dimBoxDirty = true;
    if (this.renderMode !== 'pathtrace') return;
    this.ptSceneDirty = true;
    this.ptSceneChangedAt = performance.now();
  }

  // ───────────────────────── 选择 & 可见性（支持单选 / 多选 / 框选） ─────────────────────────

  select(id: number | null): void {
    this.setSelections(id === null ? [] : [id]);
  }

  setSelections(ids: number[]): void {
    const valid: number[] = [];
    const seen = new Set<number>();
    if (this.model) {
      for (const id of ids) {
        if (!seen.has(id) && this.getObject(id)) {
          seen.add(id);
          valid.push(id);
        }
      }
    }
    const nextPrimary = valid.length ? valid[valid.length - 1] : null;
    const sameList =
      valid.length === this.selectedIds.length && valid.every((v, idx) => v === this.selectedIds[idx]);
    if (sameList && nextPrimary === this.selectedId) return;

    this.selectedIds = valid;
    this.selectedId = nextPrimary;
    this.tile.setHighlight(this.tileHighlight());
    this.refreshMaterials();
    if (this.dimensions.auto.scope === 'selection') {
      this.syncDimensionItems();
      this.auxPending = true;
    }
    this.events.emit('selection', this.selectedId);
    this.events.emit('selections', [...this.selectedIds]);
    this.emitManualExplodeState();
  }

  toggleSelection(id: number): void {
    if (!this.model || !this.getObject(id)) return;
    const idx = this.selectedIds.indexOf(id);
    if (idx >= 0) {
      const next = [...this.selectedIds];
      next.splice(idx, 1);
      this.setSelections(next);
    } else {
      this.setSelections([...this.selectedIds, id]);
    }
  }

  selectAllVisibleParts(): void {
    if (!this.model) return;
    const ids: number[] = [];
    for (const part of collectParts(this.model)) {
      let vis = true;
      for (let cur: THREE.Object3D | null = part; cur; cur = cur.parent) {
        if (!cur.visible) {
          vis = false;
          break;
        }
      }
      if (vis) ids.push(part.id);
    }
    this.setSelections(ids);
  }

  getSelection(): number | null {
    return this.selectedId;
  }

  getSelections(): number[] {
    return [...this.selectedIds];
  }

  /**
   * 对象在模型树里的位置（例如 "0/3/1"）。对象 id 每次打开都不一样，
   * 同一个文件在不同设备上打开时，用这个路径找到同一个零件（画面同步用）。
   */
  getObjectPath(id: number): string | null {
    const o = this.getObject(id);
    if (!o || !this.model) return null;
    const steps: number[] = [];
    for (let cur: THREE.Object3D = o; cur !== this.model; ) {
      const parent = cur.parent;
      if (!parent) return null;
      steps.unshift(contentChildren(parent).indexOf(cur));
      cur = parent;
    }
    return steps.join('/');
  }

  /** getObjectPath 的反向：按路径找对象 id */
  findObjectByPath(path: string): number | null {
    if (!this.model) return null;
    let cur: THREE.Object3D | undefined = this.model;
    for (const step of path ? path.split('/') : []) {
      cur = cur ? contentChildren(cur)[Number(step)] : undefined;
      if (!cur) return null;
    }
    return cur ? cur.id : null;
  }

  private getObject(id: number): THREE.Object3D | null {
    if (!this.model) return null;
    if (this.model.id === id) return this.model;
    return this.model.getObjectById(id) ?? null;
  }

  setVisible(id: number, visible: boolean): void {
    if (this.assembly.active) this.stopAssembly();
    const o = this.getObject(id);
    if (!o) return;
    o.visible = visible;
    if (visible) for (let p = o.parent; p && p !== this.wrapper; p = p.parent) p.visible = true;
    this.markSceneDirty();
    this.needsRender = true;
    this.events.emit('tree', null);
  }

  /** 只显示这一个或多个对象（隔离） */
  isolate(id: number): void {
    this.isolateMany([id]);
  }

  isolateMany(ids: number[]): void {
    if (this.assembly.active) this.stopAssembly();
    if (!this.model || !ids.length) return;
    const targets = ids.map((id) => this.getObject(id)).filter((o): o is THREE.Object3D => !!o);
    if (!targets.length) return;
    this.setAllVisible(true);
    for (const part of collectParts(this.model)) {
      if (!targets.some((t) => isAncestorOrSelf(t, part))) part.visible = false;
    }
    this.markSceneDirty();
    this.needsRender = true;
    this.events.emit('tree', null);
  }

  setVisibleMany(ids: number[], visible: boolean): void {
    if (this.assembly.active) this.stopAssembly();
    if (!this.model || !ids.length) return;
    for (const id of ids) {
      const o = this.getObject(id);
      if (!o) continue;
      o.visible = visible;
      if (visible) {
        for (let p = o.parent; p && p !== this.wrapper; p = p.parent) p.visible = true;
      }
    }
    this.markSceneDirty();
    this.needsRender = true;
    this.events.emit('tree', null);
  }

  showAll(): void {
    if (this.assembly.active) this.stopAssembly();
    this.setAllVisible(true);
    this.markSceneDirty();
    this.needsRender = true;
    this.events.emit('tree', null);
  }

  hideAll(): void {
    if (this.assembly.active) this.stopAssembly();
    if (!this.model) return;
    for (const part of collectParts(this.model)) part.visible = false;
    this.markSceneDirty();
    this.needsRender = true;
    this.events.emit('tree', null);
  }

  invertVisibility(): void {
    if (this.assembly.active) this.stopAssembly();
    if (!this.model) return;
    for (const part of collectParts(this.model)) {
      part.visible = !part.visible;
      if (part.visible) {
        for (let p = part.parent; p && p !== this.wrapper; p = p.parent) p.visible = true;
      }
    }
    this.markSceneDirty();
    this.needsRender = true;
    this.events.emit('tree', null);
  }

  searchDrawingTexts(query: string): DrawingTextHit[] {
    if (!this.model) return [];
    const list = this.model.userData.slTexts as DrawingTextHit[] | undefined;
    if (!list?.length) return [];
    const q = query.trim().toLowerCase();
    if (!q) return [];
    const hits: DrawingTextHit[] = [];
    for (const item of list) {
      if (item.text.toLowerCase().includes(q)) hits.push(item);
      if (hits.length >= 200) break;
    }
    return hits;
  }

  focusDrawingText(hit: DrawingTextHit): void {
    if (!this.model) return;
    const world = new THREE.Vector3(...hit.position).applyMatrix4(this.wrapper.matrixWorld);
    const pad = Math.max(hit.height * 10, this.radius * 0.04);
    const box = new THREE.Box3().setFromCenterAndSize(world, new THREE.Vector3(pad, pad, pad));
    this.fitBox(box, true);
    this.showDrawingHighlight(world, Math.max(hit.height * 1.8, pad * 0.18));
  }

  private showDrawingHighlight(center: THREE.Vector3, half: number): void {
    this.clearDrawingHighlight();
    const pts = [
      new THREE.Vector3(-half, 0, -half),
      new THREE.Vector3(half, 0, -half),
      new THREE.Vector3(half, 0, half),
      new THREE.Vector3(-half, 0, half),
    ];
    const g = new THREE.BufferGeometry().setFromPoints(pts);
    const m = new THREE.LineBasicMaterial({ color: this.theme.selection, depthTest: false });
    const loop = new THREE.LineLoop(g, m);
    loop.position.copy(center);
    loop.userData.slInternal = true;
    loop.renderOrder = 999;
    this.scene.add(loop);
    this.drawingHighlight = loop;
    this.needsRender = true;
    this.drawingHighlightTimer = setTimeout(() => this.clearDrawingHighlight(), 2200);
  }

  private clearDrawingHighlight(): void {
    if (this.drawingHighlightTimer) {
      clearTimeout(this.drawingHighlightTimer);
      this.drawingHighlightTimer = null;
    }
    if (this.drawingHighlight) {
      this.scene.remove(this.drawingHighlight);
      this.drawingHighlight.geometry.dispose();
      (this.drawingHighlight.material as THREE.Material).dispose();
      this.drawingHighlight = null;
      this.needsRender = true;
    }
  }

  // ───────────────────────── CAD 编辑模式接口 ─────────────────────────

  isEditMode(): boolean {
    return this.editMode;
  }

  setEditMode(enabled: boolean): void {
    if (enabled === this.editMode) return;
    this.editMode = enabled;
    if (enabled) {
      this.drawing2dLock = true;
      if (this.projection !== 'orthographic') this.setProjection('orthographic');
      this.lookFrom(new THREE.Vector3(...VIEW_DIRECTIONS.top), false);
      this.controls.update(0);
      this.quick.clear();
      this.measure.setHover(null);
      this.dimensions.cancelPending();
      this.dimensions.element.style.display = 'none';
      this.callouts.cancelPending();
      this.callouts.element.style.display = 'none';
      this.gizmo.element.style.display = 'none';
      if (this.model) this.model.visible = false;
      this.events.emit('drawing2dLock', true);
    } else {
      this.dimensions.element.style.display = '';
      this.callouts.element.style.display = '';
      this.gizmo.element.style.display = '';
      if (this.model) this.model.visible = true;
    }
    this.applyNavigation();
    this.applyBackground();
    this.needsRender = true;
  }

  getContainer(): HTMLElement {
    return this.container;
  }

  getOriginOffset(): [number, number, number] {
    const off = this.model?.userData.slOriginOffset as [number, number, number] | undefined;
    return off ? [off[0], off[1], off[2]] : [0, 0, 0];
  }

  getDrawingData(): unknown {
    return this.model?.userData.slDrawingData ?? null;
  }

  isLightDrawingBg(): boolean {
    return this.isLightDrawingBackground();
  }

  /** 屏幕坐标（clientX/Y）→ 原始 CAD 二维坐标（含 originOffset） */
  screenToCad2D(clientX: number, clientY: number): [number, number] | null {
    const rect = this.container.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return null;
    const ndc = new THREE.Vector2(
      ((clientX - rect.left) / rect.width) * 2 - 1,
      -(((clientY - rect.top) / rect.height) * 2 - 1),
    );
    this.camera.updateMatrixWorld();
    this.wrapper.updateMatrixWorld();
    this.raycaster.setFromCamera(ndc, this.camera);
    const inv = this.wrapper.matrixWorld.clone().invert();
    const orig = this.raycaster.ray.origin.clone().applyMatrix4(inv);
    const dir = this.raycaster.ray.direction.clone().transformDirection(inv);
    if (Math.abs(dir.z) < 1e-8) return null;
    const t = -orig.z / dir.z;
    const lx = orig.x + dir.x * t;
    const ly = orig.y + dir.y * t;
    const [ox, oy] = this.getOriginOffset();
    return [lx + ox, ly + oy];
  }

  /** 原始 CAD 二维坐标 → 容器内 CSS 像素坐标 */
  cad2DToScreen(x: number, y: number): [number, number] {
    const { width, height } = this.size();
    const [ox, oy] = this.getOriginOffset();
    const v = new THREE.Vector3(x - ox, y - oy, 0).applyMatrix4(this.wrapper.matrixWorld).project(this.camera);
    return [((v.x + 1) / 2) * width, ((1 - v.y) / 2) * height];
  }

  /** 当前缩放下每 1 个 CAD 单位对应的 CSS 像素数 */
  cadPixelsPerUnit(): number {
    const [ox, oy] = this.getOriginOffset();
    const [x0, y0] = this.cad2DToScreen(ox, oy);
    const [x1, y1] = this.cad2DToScreen(ox + 1, oy);
    const ppu = Math.hypot(x1 - x0, y1 - y0);
    return Number.isFinite(ppu) && ppu > 1e-9 ? ppu : 1;
  }

  /** 以屏幕 CSS 像素增量平移画布（如 Space + 左键拖动） */
  panByScreenDelta(dxPx: number, dyPx: number): void {
    const ppu = this.cadPixelsPerUnit();
    void this.controls.truck(-dxPx / ppu, -dyPx / ppu, false);
    this.needsRender = true;
  }

  /** 聚焦到指定 CAD 2D 包围盒 */
  fitCadBounds(minX: number, minY: number, maxX: number, maxY: number, animate = true): void {
    const [ox, oy] = this.getOriginOffset();
    this.wrapper.updateMatrixWorld();
    const a = new THREE.Vector3(minX - ox, minY - oy, 0).applyMatrix4(this.wrapper.matrixWorld);
    const b = new THREE.Vector3(maxX - ox, maxY - oy, 0).applyMatrix4(this.wrapper.matrixWorld);
    const box = new THREE.Box3().expandByPoint(a).expandByPoint(b);
    this.fitBox(box, animate);
  }

  /** 编辑完成后用新构建的对象树替换当前图纸模型，尽量保持相机位置不动 */
  replaceDrawingRoot(newRoot: THREE.Object3D, drawingData?: unknown): void {
    if (!this.model || !this.info) return;
    const cam = this.getCameraState();
    const prevModel = this.model;
    this.clearDrawingHighlight();
    if (this.assembly.active || this.assemblyState.playing) this.stopAssembly();
    if (this.selectedId !== null || this.selectedIds.length > 0) {
      this.selectedId = null;
      this.selectedIds = [];
      this.events.emit('selection', null);
      this.events.emit('selections', []);
    }
    this.wrapper.remove(prevModel);
    disposeObject(prevModel);

    if (drawingData !== undefined) newRoot.userData.slDrawingData = drawingData;
    const model = normalizeModel(newRoot, this.info.name);
    if (!model.name) model.name = this.info.name;
    this.model = model;
    model.visible = !this.editMode;
    this.wrapper.add(model);
    this.wrapper.updateMatrixWorld(true);
    this.measure.setOriginOffset(model.userData.slOriginOffset as [number, number, number] | undefined);
    this.dimensions.setOriginOffset(model.userData.slOriginOffset as [number, number, number] | undefined);
    this.dimBoxDirty = true;

    forEachMesh(model, (mesh) => {
      mesh.layers.enable(OUTLINE_LAYER);
      this.applyMaterials(mesh, false);
    });
    forEachPoints(model, (pts) => {
      const mat = pts.material as THREE.PointsMaterial;
      if (mat?.isPointsMaterial) {
        mat.size = this.pointSize;
        mat.sizeAttenuation = false;
      }
    });
    this.applyAutoColors();
    this.applyDrawingColorContrast();

    const sphere = boxOf(model).getBoundingSphere(new THREE.Sphere());
    this.radius = Math.max(sphere.radius, 1e-6);
    this.controls.maxDistance = this.radius * 60;
    this.setCameraState(cam, false);
    this.markSceneDirty();
    this.events.emit('tree', null);
    this.needsRender = true;
  }

  getVisibilitySnapshot(): Map<number, boolean> {
    const snap = new Map<number, boolean>();
    if (!this.model) return snap;
    const visit = (o: THREE.Object3D) => {
      if (isInternal(o)) return;
      snap.set(o.id, o.visible);
      for (const c of o.children) visit(c);
    };
    visit(this.model);
    return snap;
  }

  applyVisibilitySnapshot(snap: Map<number, boolean>): void {
    if (!this.model) return;
    const visit = (o: THREE.Object3D) => {
      if (isInternal(o)) return;
      const v = snap.get(o.id);
      if (v !== undefined) o.visible = v;
      for (const c of o.children) visit(c);
    };
    visit(this.model);
    this.markSceneDirty();
    this.needsRender = true;
    this.events.emit('tree', null);
  }

  private setAllVisible(visible: boolean): void {
    if (!this.model) return;
    const visit = (o: THREE.Object3D) => {
      if (isInternal(o)) return;
      o.visible = visible;
      o.children.forEach(visit);
    };
    visit(this.model);
  }

  // ───────────────────────── 信息查询 ─────────────────────────

  getTree(): TreeNode | null {
    if (!this.model) return null;
    const build = (o: THREE.Object3D): TreeNode => {
      const part = isPart(o);
      return {
        id: o.id,
        name: o.name,
        nameKey: o.userData.slNameKey as string | undefined,
        kind: part ? 'part' : 'assembly',
        visible: o.visible,
        color: o.userData.slColor as string | undefined,
        children: part ? [] : contentChildren(o).filter((c) => c.children.length > 0 || isRenderableMesh(c) || isLineObject(c) || isPointsObject(c)).map(build),
      };
    };
    return build(this.model);
  }

  /** 模型坐标系下的包围盒（Z 轴朝上的模型不受显示旋转影响） */
  private modelBox(o: THREE.Object3D): THREE.Box3 {
    const inv = this.wrapper.matrixWorld.clone().invert();
    return boxOf(o, false, inv);
  }

  getStats(): ModelStats | null {
    if (!this.model) return null;
    let meshes = 0;
    let triangles = 0;
    let segments = 0;
    let points = 0;
    forEachMesh(this.model, (m) => {
      meshes++;
      triangles += triangleCount(m.geometry);
    });
    forEachLine(this.model, (l) => {
      segments += segmentCount(l.geometry);
    });
    forEachPoints(this.model, (p) => {
      points += pointCount(p.geometry);
    });
    const size = this.modelBox(this.model).getSize(new THREE.Vector3());
    return { parts: collectParts(this.model).length, meshes, triangles, segments, points, size: [size.x, size.y, size.z] };
  }

  getObjectInfo(id: number): ObjectInfo | null {
    const o = this.getObject(id);
    if (!o || !this.model) return null;
    const path: string[] = [];
    for (let p = o.parent; p && p !== this.wrapper; p = p.parent) path.unshift(p.name);
    let triangles = 0;
    let segments = 0;
    let points = 0;
    let area = 0;
    let volume = 0;
    const solid = this.info?.solid === true;
    const materials = new Set<string>();
    forEachMesh(o, (m) => {
      triangles += triangleCount(m.geometry);
      if (solid) {
        const av = areaAndVolume(m);
        area += av.area;
        volume += av.volume;
      }
      const orig = m.userData.slOrig as THREE.Material | THREE.Material[];
      for (const mat of Array.isArray(orig) ? orig : [orig]) if (mat.name) materials.add(mat.name);
    });
    forEachLine(o, (l) => {
      segments += segmentCount(l.geometry);
    });
    forEachPoints(o, (p) => {
      points += pointCount(p.geometry);
    });
    const size = this.modelBox(o).getSize(new THREE.Vector3());
    return {
      id,
      name: o.name,
      nameKey: o.userData.slNameKey as string | undefined,
      kind: isPart(o) ? 'part' : 'assembly',
      path,
      parts: collectParts(o).length,
      triangles,
      segments,
      points,
      size: [size.x, size.y, size.z],
      area: solid && triangles ? area : undefined,
      volume: solid && triangles ? Math.abs(volume) : undefined,
      materials: [...materials],
      properties: (o.userData.slProps as Record<string, string> | undefined) ?? {},
    };
  }

  // ───────────────────────── 截图 ─────────────────────────

  private effectiveScreenshotBackground(): string {
    if (this.isDrawingModel()) {
      if (this.drawingBg === 'dark') return '#16181d';
      if (this.drawingBg === 'light') return '#ffffff';
      return this.theme.screenshotBackground;
    }
    if (this.displayMode === 'illustration' && this.renderMode === 'raster') {
      return PAPER;
    }
    return this.theme.screenshotBackground;
  }

  getEffectiveBackgroundColor(): string {
    if (
      this.renderSettings.background === 'color' &&
      !this.isDrawingModel() &&
      !(this.displayMode === 'illustration' && this.renderMode === 'raster')
    ) {
      return this.renderSettings.backgroundColor;
    }
    return this.effectiveScreenshotBackground();
  }

  async screenshot(): Promise<Blob> {
    const useEffectiveBg =
      this.isDrawingModel() ||
      this.renderSettings.background === 'theme' ||
      (this.displayMode === 'illustration' && this.renderMode === 'raster');
    return this.captureImage({ background: useEffectiveBg ? this.effectiveScreenshotBackground() : undefined });
  }

  /**
   * 截取当前画面（四视图时把四个视图拼在一起）。
   * - scale：分辨率倍数（光线追踪时忽略，直接取当前累积的结果）
   * - transparent：透明背景（说明书视图的白纸、环境背景都去掉）
   * - background：给透明的地方铺底色
   */
  captureImage(options: { scale?: number; transparent?: boolean; background?: string; type?: 'image/png' | 'image/jpeg'; aspect?: number } = {}): Promise<Blob> {
    const transparent = options.transparent === true;
    const customCam = this.renderMode === 'raster' ? this.cameraForAspect(options.aspect) : null;
    const useCustom = !!customCam?.custom;
    const views: {
      element: HTMLElement;
      renderer: THREE.WebGLRenderer;
      camera: THREE.Camera;
      draw: () => void;
      resizable: boolean;
      size: () => { width: number; height: number };
      customSize?: { width: number; height: number };
    }[] = [
      {
        element: this.container,
        renderer: this.renderer,
        camera: useCustom ? customCam!.camera : this.camera,
        size: () => (useCustom ? { width: customCam!.width, height: customCam!.height } : this.size()),
        customSize: useCustom ? { width: customCam!.width, height: customCam!.height } : undefined,
        resizable: this.renderMode === 'raster',
        draw: () => {
          if (this.renderMode === 'pathtrace' && this.pathTracer) this.pathTracer.renderSample();
          else this.renderFrame(useCustom ? customCam!.camera : this.camera);
        },
      },
      ...this.auxViews.map((v) => ({
        element: v.host,
        renderer: v.renderer,
        camera: v.camera,
        size: () => v.size(),
        resizable: true,
        draw: () => this.renderAuxView(v, transparent),
      })),
    ];
    const rects = views.map((v) =>
      v.customSize
        ? ({ left: 0, top: 0, right: v.customSize.width, bottom: v.customSize.height, width: v.customSize.width, height: v.customSize.height } as DOMRect)
        : v.element.getBoundingClientRect(),
    );
    const left = Math.min(...rects.map((r) => r.left));
    const top = Math.min(...rects.map((r) => r.top));
    const right = Math.max(...rects.map((r) => r.right));
    const bottom = Math.max(...rects.map((r) => r.bottom));
    const ratio = this.renderer.getPixelRatio();
    const limit = Math.min(this.renderer.capabilities.maxTextureSize, 16384);
    const s = Math.max(0.1, Math.min(options.scale ?? 1, limit / (Math.max(right - left, bottom - top) * ratio)));

    const out = document.createElement('canvas');
    out.width = Math.max(1, Math.round((right - left) * ratio * s));
    out.height = Math.max(1, Math.round((bottom - top) * ratio * s));
    const ctx = out.getContext('2d');
    if (!ctx) return Promise.reject(new Error('Canvas 2D context unavailable'));
    if (options.background) {
      ctx.fillStyle = options.background;
      ctx.fillRect(0, 0, out.width, out.height);
    }

    const prevBackground = this.scene.background;
    const prevClear = this.renderer.getClearColor(new THREE.Color());
    const prevAlpha = this.renderer.getClearAlpha();
    if (transparent) {
      this.scene.background = null;
      this.renderer.setClearColor(prevClear, 0);
    }
    try {
      views.forEach((v, i) => {
        const r = v.renderer;
        const pr = r.getPixelRatio();
        const origSize = i === 0 ? this.size() : v.size();
        const { width, height } = v.size();
        const needResize = v.resizable && (s !== 1 || !!v.customSize);
        if (needResize) {
          r.setPixelRatio(pr * s);
          r.setSize(width, height, false);
        }
        // 必须在同一帧里画完就读（画布没有开 preserveDrawingBuffer）
        v.draw();
        const rect = rects[i];
        const drawX = (rect.left - left) * ratio * s;
        const drawY = (rect.top - top) * ratio * s;
        ctx.drawImage(r.domElement, drawX, drawY, rect.width * ratio * s, rect.height * ratio * s);
        if (this.dimensions.visible && !this.editMode) {
          const dimPaper = options.background === '#ffffff' || options.background === PAPER;
          const dims = this.dimensions.projectForCamera({
            box: this.dimensionTargetBox(),
            camera: v.camera,
            width,
            height,
            colorCtx: this.dimensionColorContext(dimPaper),
            includePending: false,
            interactive: false,
          });
          drawDimensionsToCanvas(ctx, dims, drawX, drawY, ratio * s);
        }
        if (this.callouts.visible && !this.editMode) {
          const dimPaper = options.background === '#ffffff' || options.background === PAPER;
          const cals = this.callouts.projectForCamera({
            resolveObject: this.resolveCalloutObject,
            camera: v.camera,
            width,
            height,
            colorCtx: this.dimensionColorContext(dimPaper),
            includePending: false,
            interactive: false,
          });
          drawCalloutsToCanvas(ctx, cals, drawX, drawY, ratio * s);
        }
        if (needResize) {
          r.setPixelRatio(pr);
          r.setSize(origSize.width, origSize.height, false);
        }
      });
    } finally {
      this.scene.background = prevBackground;
      this.renderer.setClearColor(prevClear, prevAlpha);
      this.needsRender = true;
      this.auxPending = true;
    }
    const type = options.type ?? 'image/png';
    return new Promise((resolve, reject) => out.toBlob((b) => (b ? resolve(b) : reject(new Error('toBlob failed'))), type, 0.92));
  }

  /** 返回主视口与辅助四视图共同占据的屏幕区域（CSS 像素） */
  getCaptureStageRect(): { left: number; top: number; width: number; height: number } {
    const els = [this.container, ...this.auxViews.map((v) => v.host)];
    const rects = els.map((el) => el.getBoundingClientRect());
    const left = Math.min(...rects.map((r) => r.left));
    const top = Math.min(...rects.map((r) => r.top));
    const right = Math.max(...rects.map((r) => r.right));
    const bottom = Math.max(...rects.map((r) => r.bottom));
    return { left, top, width: Math.max(1, right - left), height: Math.max(1, bottom - top) };
  }

  /** 识别当前主相机所处标准视角（用于导出视图信息标签） */
  getCurrentViewKind(): StandardView | 'custom' {
    const target = this.controls.getTarget(new THREE.Vector3());
    const pos = this.controls.getPosition(new THREE.Vector3());
    const dir = pos.sub(target);
    if (dir.lengthSq() < 1e-10) return 'custom';
    dir.normalize();
    const cardinals: StandardView[] = ['front', 'back', 'left', 'right', 'top', 'bottom'];
    for (const v of cardinals) {
      const ref = new THREE.Vector3(...VIEW_DIRECTIONS[v]).normalize();
      if (dir.dot(ref) > 0.975) return v;
    }
    const isoRef = new THREE.Vector3(...VIEW_DIRECTIONS.iso).normalize();
    if (dir.dot(isoRef) > 0.92) return 'iso';
    return 'custom';
  }

  /**
   * 计算当前可见产品（及可见尺寸标注）在画面中占用的紧密 2D 范围（归一化 0..1 坐标）。
   * 供框选导出「贴合产品」使用，避免导出大面积空白背景。
   */
  getVisibleScreenBounds(): {
    stage: { left: number; top: number; width: number; height: number };
    x: number;
    y: number;
    w: number;
    h: number;
  } | null {
    if (!this.model) return null;
    if (this.auxFitDirty && this.auxViews.length) this.fitAuxViews();
    const stage = this.getCaptureStageRect();
    const views = [
      { element: this.container, camera: this.camera, size: this.size() },
      ...this.auxViews.map((v) => ({ element: v.host, camera: v.camera, size: v.size() })),
    ];

    let minX = Infinity,
      minY = Infinity,
      maxX = -Infinity,
      maxY = -Infinity;
    const expand = (sx: number, sy: number) => {
      if (!Number.isFinite(sx) || !Number.isFinite(sy)) return;
      if (sx < minX) minX = sx;
      if (sy < minY) minY = sy;
      if (sx > maxX) maxX = sx;
      if (sy > maxY) maxY = sy;
    };

    const tmp = new THREE.Vector3();
    const vp = new THREE.Matrix4();
    const dimBox = this.dimensions.visible ? this.dimensionTargetBox(false) : null;

    for (const v of views) {
      const rect = v.element.getBoundingClientRect();
      const ox = rect.left - stage.left;
      const oy = rect.top - stage.top;
      v.camera.updateMatrixWorld();
      vp.multiplyMatrices(v.camera.projectionMatrix, v.camera.matrixWorldInverse);
      const vpE = vp.elements;
      const isPersp = (v.camera as THREE.PerspectiveCamera).isPerspectiveCamera === true;

      forEachRenderable(
        this.model,
        (o) => {
          const g = (o as THREE.Mesh | THREE.Line).geometry;
          if (!g) return;
          if (!g.boundingBox) g.computeBoundingBox();
          const b = g.boundingBox;
          if (!b || b.isEmpty()) return;
          for (let i = 0; i < 8; i++) {
            tmp.set(i & 1 ? b.max.x : b.min.x, i & 2 ? b.max.y : b.min.y, i & 4 ? b.max.z : b.min.z);
            tmp.applyMatrix4(o.matrixWorld);
            const pt = projectWorldPoint(tmp, vpE, v.size.width, v.size.height, isPersp);
            if (pt) expand(ox + pt[0], oy + pt[1]);
          }
        },
        true,
      );

      // 同时包住可见的专业尺寸标注线与文字框，防止裁切掉尺寸文字
      if (this.dimensions.visible && !this.editMode && dimBox) {
        const dims = this.dimensions.projectForCamera({
          box: dimBox,
          camera: v.camera,
          width: v.size.width,
          height: v.size.height,
          colorCtx: this.dimensionColorContext(),
          includePending: false,
          interactive: false,
        });
        for (const d of dims) {
          for (const seg of d.segments) {
            expand(ox + seg.x1, oy + seg.y1);
            expand(ox + seg.x2, oy + seg.y2);
          }
          const l = d.label;
          const cos = Math.abs(Math.cos(l.angle));
          const sin = Math.abs(Math.sin(l.angle));
          const hw = (l.boxW * cos + l.boxH * sin) * 0.5;
          const hh = (l.boxW * sin + l.boxH * cos) * 0.5;
          expand(ox + l.x - hw, oy + l.y - hh);
          expand(ox + l.x + hw, oy + l.y + hh);
        }
      }
      if (this.callouts.visible && !this.editMode) {
        const cals = this.callouts.projectForCamera({
          resolveObject: this.resolveCalloutObject,
          camera: v.camera,
          width: v.size.width,
          height: v.size.height,
          colorCtx: this.dimensionColorContext(),
          includePending: false,
          interactive: false,
        });
        for (const c of cals) {
          if (c.anchor2d) expand(ox + c.anchor2d[0], oy + c.anchor2d[1]);
          expand(ox + c.box.cx - c.box.w * 0.5, oy + c.box.cy - c.box.h * 0.5);
          expand(ox + c.box.cx + c.box.w * 0.5, oy + c.box.cy + c.box.h * 0.5);
        }
      }
    }

    if (!Number.isFinite(minX) || maxX <= minX || maxY <= minY) return null;
    const x1 = Math.max(0, Math.min(stage.width, minX));
    const y1 = Math.max(0, Math.min(stage.height, minY));
    const x2 = Math.max(x1 + 1, Math.min(stage.width, maxX));
    const y2 = Math.max(y1 + 1, Math.min(stage.height, maxY));
    return {
      stage,
      x: x1 / stage.width,
      y: y1 / stage.height,
      w: (x2 - x1) / stage.width,
      h: (y2 - y1) / stage.height,
    };
  }

  /**
   * 按指定框选区域（归一化 0..1）高分辨率渲染 3D 视口内容（含四视图与尺寸标注），返回离屏 Canvas。
   * 供框选导出 PNG / PDF / 打印排版使用。
   */
  captureRegionCanvas(options: {
    crop?: { x: number; y: number; w: number; h: number };
    targetWidth?: number;
    targetHeight?: number;
    scale?: number;
    transparent?: boolean;
    background?: string;
    /** 四视图每个子视图的角标文字（顺序为 [三维主视图, 左上, 右上, 左下]），传空则不绘制 */
    quadLabels?: string[];
  } = {}): HTMLCanvasElement {
    const transparent = options.transparent === true;
    if (this.auxFitDirty && this.auxViews.length) this.fitAuxViews();
    const views = [
      {
        element: this.container,
        renderer: this.renderer,
        camera: this.camera,
        size: () => this.size(),
        resizable: this.renderMode === 'raster',
        draw: () => {
          if (this.renderMode === 'pathtrace' && this.pathTracer) this.pathTracer.renderSample();
          else this.renderFrame();
        },
      },
      ...this.auxViews.map((v) => ({
        element: v.host,
        renderer: v.renderer,
        camera: v.camera,
        size: () => v.size(),
        resizable: true,
        draw: () => this.renderAuxView(v, transparent),
      })),
    ];

    const rects = views.map((v) => v.element.getBoundingClientRect());
    const left = Math.min(...rects.map((r) => r.left));
    const top = Math.min(...rects.map((r) => r.top));
    const right = Math.max(...rects.map((r) => r.right));
    const bottom = Math.max(...rects.map((r) => r.bottom));
    const stageW = Math.max(1, right - left);
    const stageH = Math.max(1, bottom - top);

    const crop = options.crop ?? { x: 0, y: 0, w: 1, h: 1 };
    const cropCssX = crop.x * stageW;
    const cropCssY = crop.y * stageH;
    const cropCssW = Math.max(8, crop.w * stageW);
    const cropCssH = Math.max(8, crop.h * stageH);

    const baseRatio = this.renderer.getPixelRatio();
    const limit = Math.min(this.renderer.capabilities.maxTextureSize, 8192);

    let outW: number;
    let outH: number;
    let pixelScale: number;
    let contentOx = 0;
    let contentOy = 0;
    if (options.targetWidth && options.targetHeight) {
      outW = Math.max(16, Math.round(options.targetWidth));
      outH = Math.max(16, Math.round(options.targetHeight));
      pixelScale = Math.min(outW / cropCssW, outH / cropCssH);
      contentOx = (outW - cropCssW * pixelScale) * 0.5;
      contentOy = (outH - cropCssH * pixelScale) * 0.5;
    } else {
      pixelScale = Math.max(0.25, baseRatio * (options.scale ?? 2));
      const maxEdge = Math.max(cropCssW * pixelScale, cropCssH * pixelScale);
      if (maxEdge > 4096) pixelScale *= 4096 / maxEdge;
      outW = Math.max(16, Math.round(cropCssW * pixelScale));
      outH = Math.max(16, Math.round(cropCssH * pixelScale));
    }

    const out = document.createElement('canvas');
    out.width = outW;
    out.height = outH;
    const ctx = out.getContext('2d');
    if (!ctx) throw new Error('Canvas 2D context unavailable');

    if (!transparent && options.background) {
      ctx.fillStyle = options.background;
      ctx.fillRect(0, 0, outW, outH);
    }

    const prevBackground = this.scene.background;
    const prevClear = this.renderer.getClearColor(new THREE.Color());
    const prevAlpha = this.renderer.getClearAlpha();
    if (transparent) {
      this.scene.background = null;
      this.renderer.setClearColor(prevClear, 0);
    }

    const dimPaper = !transparent && (options.background === '#ffffff' || options.background === PAPER);
    try {
      views.forEach((v, i) => {
        const rect = rects[i];
        const vx = rect.left - left;
        const vy = rect.top - top;
        if (vx + rect.width < cropCssX || vx > cropCssX + cropCssW || vy + rect.height < cropCssY || vy > cropCssY + cropCssH) {
          return;
        }
        const r = v.renderer;
        const pr = r.getPixelRatio();
        const { width, height } = v.size();
        const targetPr = Math.min(pixelScale, limit / Math.max(width, height));
        const resized = v.resizable && Math.abs(targetPr - pr) > 0.02;
        if (resized) {
          r.setPixelRatio(targetPr);
          r.setSize(width, height, false);
        }
        v.draw();

        const drawX = contentOx + (vx - cropCssX) * pixelScale;
        const drawY = contentOy + (vy - cropCssY) * pixelScale;
        const drawW = rect.width * pixelScale;
        const drawH = rect.height * pixelScale;

        ctx.save();
        ctx.beginPath();
        ctx.rect(drawX, drawY, drawW, drawH);
        ctx.clip();
        ctx.imageSmoothingEnabled = true;
        ctx.imageSmoothingQuality = 'high';
        ctx.drawImage(r.domElement, drawX, drawY, drawW, drawH);

        if (this.dimensions.visible && !this.editMode) {
          const dims = this.dimensions.projectForCamera({
            box: this.dimensionTargetBox(false),
            camera: v.camera,
            width,
            height,
            colorCtx: this.dimensionColorContext(dimPaper),
            includePending: false,
            interactive: false,
          });
          drawDimensionsToCanvas(ctx, dims, drawX, drawY, pixelScale);
        }
        if (this.callouts.visible && !this.editMode) {
          const cals = this.callouts.projectForCamera({
            resolveObject: this.resolveCalloutObject,
            camera: v.camera,
            width,
            height,
            colorCtx: this.dimensionColorContext(dimPaper),
            includePending: false,
            interactive: false,
          });
          drawCalloutsToCanvas(ctx, cals, drawX, drawY, pixelScale);
        }

        // 四视图可选显示每个子视图的角标与细腻分隔边框
        if (this.auxViews.length > 0 && options.quadLabels?.[i]) {
          const label = options.quadLabels[i];
          const fs = Math.max(11, Math.round(12 * pixelScale));
          ctx.font = `600 ${fs}px ${DIM_FONT_FAMILY}`;
          const tw = ctx.measureText(label).width;
          const padX = Math.round(8 * pixelScale);
          const bh = Math.round(22 * pixelScale);
          const bw = tw + padX * 2;
          const bx = drawX + Math.round(10 * pixelScale);
          const by = drawY + Math.round(10 * pixelScale);
          ctx.fillStyle = dimPaper ? 'rgba(23, 25, 30, 0.78)' : 'rgba(18, 22, 30, 0.72)';
          ctx.beginPath();
          ctx.roundRect(bx, by, bw, bh, Math.round(6 * pixelScale));
          ctx.fill();
          ctx.fillStyle = '#ffffff';
          ctx.textAlign = 'left';
          ctx.textBaseline = 'middle';
          ctx.fillText(label, bx + padX, by + bh * 0.5 + 0.5);
        }
        if (this.auxViews.length > 0) {
          ctx.strokeStyle = dimPaper ? 'rgba(23, 25, 30, 0.14)' : 'rgba(255, 255, 255, 0.16)';
          ctx.lineWidth = Math.max(1, pixelScale);
          ctx.strokeRect(drawX + 0.5, drawY + 0.5, drawW - 1, drawH - 1);
        }
        ctx.restore();

        if (resized) {
          r.setPixelRatio(pr);
          r.setSize(width, height, false);
        }
      });
    } finally {
      this.scene.background = prevBackground;
      this.renderer.setClearColor(prevClear, prevAlpha);
      this.needsRender = true;
      this.auxPending = true;
    }

    return out;
  }

  /**
   * 当前看到的模型导出成 GLB（展示页面用）：只要看得见的零件，用文件本身 / 指定的材质，
   * 保留当前的爆炸 / 平铺位置（传入 resetExplode 时会导出未爆炸装配体，配合配置中的 initialExplode 实现可还原拆解）。
   */
  async exportGlb(options?: { resetExplode?: boolean; quality?: ExportQuality }): Promise<ArrayBuffer> {
    if (!this.model || !this.info) throw new Error('no model');
    const { GLTFExporter } = await import('three/examples/jsm/exporters/GLTFExporter.js');
    const restoreExplode = options?.resetExplode && this.explodeFactor > 0 ? this.explodeFactor : null;
    if (restoreExplode !== null) {
      this.explode.apply(this.model, this.explodeMode, 0, this.wrapper.quaternion);
    }
    const owned: THREE.BufferGeometry[] = [];
    const cache = new Map<string, THREE.BufferGeometry>();
    const quality = options?.quality;
    const root = new THREE.Group();
    try {
      root.name = this.info.name;
      root.quaternion.copy(this.wrapper.quaternion);
      root.add(cloneForExport(this.model, quality ? { quality, cache, owned } : undefined));
      root.updateMatrixWorld(true);
    } finally {
      if (restoreExplode !== null) {
        this.explode.apply(this.model, this.explodeMode, restoreExplode, this.wrapper.quaternion);
      }
    }
    const maxTextureSize = quality === 'compact' ? 512 : quality === 'balanced' ? 1024 : quality === 'high' ? 2048 : Infinity;
    try {
      const out = await new GLTFExporter().parseAsync(root, { binary: true, onlyVisible: true, maxTextureSize });
      if (!(out instanceof ArrayBuffer)) throw new Error('GLB export failed');
      return out;
    } finally {
      for (const g of owned) g.dispose();
    }
  }

  /**
   * 多格式 3D 模型导出转换（GLB / glTF / STL / OBJ+MTL / PLY / 3MF / USDZ）。
   * 支持导出全部可见零件或仅当前选中零件、压缩质量档位、还原爆炸态及目标上方向转换。
   */
  async export3d(options: Export3dOptions): Promise<Export3dResult> {
    if (!this.model || !this.info) throw new Error('no model');
    const sourceObj =
      options.scope === 'selected' && this.selectedId !== null ? this.getObject(this.selectedId) ?? this.model : this.model;
    const restoreExplode = options.resetExplode !== false && this.explodeFactor > 0 ? this.explodeFactor : null;
    if (restoreExplode !== null) {
      this.explode.apply(this.model, this.explodeMode, 0, this.wrapper.quaternion);
    }
    const owned: THREE.BufferGeometry[] = [];
    const cache = new Map<string, THREE.BufferGeometry>();
    const quantQuality =
      (options.format === 'glb' || options.format === 'gltf') && options.quality && options.quality !== 'original'
        ? options.quality
        : undefined;

    const exportRoot = new THREE.Group();
    try {
      exportRoot.name = this.info.name;
      // 保留模型到世界的变换（仅选中子对象时补上父链变换，使导出的零件姿态与视口一致）
      this.wrapper.updateMatrixWorld(true);
      if (sourceObj === this.model) {
        exportRoot.quaternion.copy(this.wrapper.quaternion);
      } else if (sourceObj.parent) {
        const parentWorld = sourceObj.parent.matrixWorld.clone();
        parentWorld.decompose(exportRoot.position, exportRoot.quaternion, exportRoot.scale);
      }
      const cloned = cloneForExport(sourceObj, quantQuality ? { quality: quantQuality, cache, owned } : undefined);
      cloned.visible = true;
      exportRoot.add(cloned);

      // 根据目标格式上方向：世界空间当前为 Y-up；若目标要 Z-up（例如 STL / 3MF 给切片软件），绕 X 轴旋转 +90°
      const targetUp = options.upAxis ?? (options.format === 'stl' || options.format === '3mf' ? 'Z' : 'Y');
      const wrapped = new THREE.Group();
      wrapped.name = this.info.name;
      wrapped.add(exportRoot);
      if (targetUp === 'Z') {
        wrapped.rotation.x = Math.PI / 2;
      }
      wrapped.updateMatrixWorld(true);

      const baseName =
        options.scope === 'selected' && sourceObj !== this.model && sourceObj.name
          ? `${this.info.name}-${sourceObj.name}`
          : this.info.name;
      return await exportObject3D(wrapped, baseName, this.info.unit, options);
    } finally {
      if (restoreExplode !== null) {
        this.explode.apply(this.model, this.explodeMode, restoreExplode, this.wrapper.quaternion);
      }
      for (const g of owned) g.dispose();
    }
  }

  private projectExplodeTrails2D(camera: THREE.Camera, width: number, height: number): [number, number, number, number][] | undefined {
    const pairs = this.explode.getVisibleTrailSegments();
    if (!pairs.length) return undefined;
    camera.updateMatrixWorld();
    const vp = new THREE.Matrix4().multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    const vpE = vp.elements;
    const isPersp = (camera as THREE.PerspectiveCamera).isPerspectiveCamera === true;
    const out: [number, number, number, number][] = [];
    for (const [a, b] of pairs) {
      const p1 = projectWorldPoint(a, vpE, width, height, isPersp);
      const p2 = projectWorldPoint(b, vpE, width, height, isPersp);
      if (p1 && p2 && Math.hypot(p2[0] - p1[0], p2[1] - p1[1]) > 3) {
        out.push([p1[0], p1[1], p2[0], p2[1]]);
      }
    }
    return out.length ? out : undefined;
  }

  /**
   * 矢量线稿（只有看得见的线），用来导出 SVG / PDF。四视图时每个视图一组，按屏幕上的位置排好。
   * 传入 aspect（单视图 PDF 内容区宽高比）时，自动按纸张比例扩展视锥，彻底避免宽屏视口裁切纸张内的图形。
   */
  exportLineArt(options: Omit<LineArtOptions, 'autoLineColor'> & { aspect?: number } = {}): LineArt | null {
    if (!this.model) return null;
    const { aspect, ...lineOpts } = options;
    const main = this.cameraForAspect(aspect);
    if (main.custom && this.auxViews.length === 0) {
      return {
        width: main.width,
        height: main.height,
        views: [
          {
            x: 0,
            y: 0,
            width: main.width,
            height: main.height,
            paths: extractLineArt(this.renderer, this.scene, this.model, main.camera, main.width, main.height, { ...lineOpts, autoLineColor: INK }),
            trails: this.projectExplodeTrails2D(main.camera, main.width, main.height),
            dimensions:
              this.dimensions.visible && !this.editMode
                ? this.dimensions.projectForCamera({
                    box: this.dimensionTargetBox(),
                    camera: main.camera,
                    width: main.width,
                    height: main.height,
                    colorCtx: this.dimensionColorContext(true),
                    includePending: false,
                    interactive: false,
                  })
                : undefined,
            callouts:
              this.callouts.visible && !this.editMode
                ? this.callouts.projectForCamera({
                    resolveObject: this.resolveCalloutObject,
                    camera: main.camera,
                    width: main.width,
                    height: main.height,
                    colorCtx: this.dimensionColorContext(true),
                    includePending: false,
                    interactive: false,
                  })
                : undefined,
          },
        ],
      };
    }

    const views: { element: HTMLElement; camera: THREE.PerspectiveCamera | THREE.OrthographicCamera; size: { width: number; height: number } }[] = [
      { element: this.container, camera: this.camera, size: this.size() },
      ...this.auxViews.map((v) => ({ element: v.host, camera: v.camera, size: v.size() })),
    ];
    if (this.auxFitDirty) this.fitAuxViews();
    const rects = views.map((v) => v.element.getBoundingClientRect());
    const left = Math.min(...rects.map((r) => r.left));
    const top = Math.min(...rects.map((r) => r.top));
    const right = Math.max(...rects.map((r) => r.right));
    const bottom = Math.max(...rects.map((r) => r.bottom));
    return {
      width: right - left,
      height: bottom - top,
      views: views.map((v, i) => ({
        x: rects[i].left - left,
        y: rects[i].top - top,
        width: v.size.width,
        height: v.size.height,
        paths: extractLineArt(this.renderer, this.scene, this.model!, v.camera, v.size.width, v.size.height, { ...lineOpts, autoLineColor: INK }),
        trails: this.projectExplodeTrails2D(v.camera, v.size.width, v.size.height),
        dimensions:
          this.dimensions.visible && !this.editMode
            ? this.dimensions.projectForCamera({
                box: this.dimensionTargetBox(),
                camera: v.camera,
                width: v.size.width,
                height: v.size.height,
                colorCtx: this.dimensionColorContext(true),
                includePending: false,
                interactive: false,
              })
            : undefined,
        callouts:
          this.callouts.visible && !this.editMode
            ? this.callouts.projectForCamera({
                resolveObject: this.resolveCalloutObject,
                camera: v.camera,
                width: v.size.width,
                height: v.size.height,
                colorCtx: this.dimensionColorContext(true),
                includePending: false,
                interactive: false,
              })
            : undefined,
      })),
    };
  }

  /** 当前画面的小缩略图（JPEG data URL），用于「最近打开」 */
  thumbnail(width = 320): string {
    if (this.renderMode === 'pathtrace' && this.pathTracer) this.pathTracer.renderSample();
    else this.renderFrame();
    const src = this.renderer.domElement;
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = Math.max(1, Math.round((width * src.height) / src.width));
    const ctx = canvas.getContext('2d');
    if (!ctx) return '';
    ctx.fillStyle = this.effectiveScreenshotBackground();
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(src, 0, 0, canvas.width, canvas.height);
    return canvas.toDataURL('image/jpeg', 0.82);
  }

  private captureCanvas(): Promise<Blob> {
    const src = this.renderer.domElement;
    const canvas = document.createElement('canvas');
    canvas.width = src.width;
    canvas.height = src.height;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Canvas 2D context unavailable');
    if (this.isDrawingModel() || this.renderSettings.background === 'theme') {
      ctx.fillStyle = this.effectiveScreenshotBackground();
      ctx.fillRect(0, 0, canvas.width, canvas.height);
    }
    ctx.drawImage(src, 0, 0);
    return new Promise((resolve, reject) =>
      canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('toBlob failed'))), 'image/png'),
    );
  }

  // ───────────────────────── 内部：渲染循环、尺寸、拾取 ─────────────────────────

  /** 哪些显示模式要补画曲面轮廓线 */
  private outlineOptions(dpr = this.renderer.getPixelRatio()): OutlineOptions | null {
    if (this.renderMode !== 'raster' || !this.model || this.isDrawingModel() || this.editMode) return null;
    switch (this.displayMode) {
      case 'illustration': {
        const s = resolveIllustrationPreviewStyle(this.illustration.lineWidth, this.auxViews.length > 0, dpr);
        return { width: s.innerWidth, outerWidth: s.outerWidth, color: INK, creases: s.creases, creaseAngle: 35 };
      }
      case 'hiddenLine':
        return { width: 0.5, outerWidth: 0.75, color: this.theme.lineOnBackground, creases: false, creaseAngle: 35 };
      case 'shadedEdges':
        return { width: 0.5, outerWidth: 0.75, color: this.theme.edgeOnSurface, creases: false, creaseAngle: 35 };
      default:
        return null;
    }
  }

  /** 按当前渲染器的像素密度同步说明书硬边/相切边的光学笔重 */
  private syncIllustrationInk(dpr: number): void {
    if (this.displayMode !== 'illustration' || this.renderMode !== 'raster') return;
    const s = resolveIllustrationPreviewStyle(this.illustration.lineWidth, this.auxViews.length > 0, dpr);
    this.mats.edgeInk.opacity = s.edgeOpacity;
    this.mats.tangentInk.opacity = s.tangentOpacity;
  }

  private renderFrame(cam: THREE.PerspectiveCamera | THREE.OrthographicCamera = this.camera): void {
    const dpr = this.renderer.getPixelRatio();
    this.syncIllustrationInk(dpr);
    this.renderer.render(this.scene, cam);
    const options = this.outlineOptions(dpr);
    if (options) (this.outline ??= new OutlinePass()).render(this.renderer, this.scene, cam, options);
  }

  private size(): { width: number; height: number } {
    return {
      width: Math.max(1, this.container.clientWidth),
      height: Math.max(1, this.container.clientHeight),
    };
  }

  private onResize(): void {
    const { width, height } = this.size();
    this.renderer.setSize(width, height, false);
    this.measure.setSize(width, height);
    this.tile.setSize(width, height);
    this.perspCam.aspect = width / height;
    this.perspCam.updateProjectionMatrix();
    this.updateOrthoFrustum();
    this.needsRender = true;
  }

  private updateOrthoFrustum(): void {
    const { width, height } = this.size();
    const half = this.orthoHeight / 2;
    const aspect = width / height;
    this.orthoCam.left = -half * aspect;
    this.orthoCam.right = half * aspect;
    this.orthoCam.top = half;
    this.orthoCam.bottom = -half;
    this.orthoCam.updateProjectionMatrix();
  }

  /** 根据相机距离动态调整近/远裁剪面，放大到细节或平铺放大范围时也不会被切掉 */
  private updateClipping(): void {
    const dist = this.controls.distance;
    const tileRadius = this.tile.active && !this.tile.target.isEmpty() ? this.tile.target.getBoundingSphere(new THREE.Sphere()).radius : 0;
    const r = Math.max(this.radius, tileRadius);
    if (this.projection === 'perspective') {
      const near = Math.max(dist * 0.002, r * 1e-5);
      const far = dist + r * 30;
      if (Math.abs(this.perspCam.near - near) > near * 0.01 || Math.abs(this.perspCam.far - far) > far * 0.01) {
        this.perspCam.near = near;
        this.perspCam.far = far;
        this.perspCam.updateProjectionMatrix();
      }
    } else {
      this.orthoCam.near = -r * 30;
      this.orthoCam.far = dist + r * 30;
      this.orthoCam.updateProjectionMatrix();
    }
  }

  private readonly loop = (): void => {
    if (this.disposed) return;
    this.raf = requestAnimationFrame(this.loop);
    const now = performance.now();
    const delta = Math.min((now - this.lastTime) / 1000, 0.1);
    this.lastTime = now;
    if (this.assemblyCapturing) return;
    const moved = this.controls.update(delta);
    this.viewCube?.update();

    if (this.clipAnim.isPlaying) {
      if (this.clipAnim.tick(delta)) {
        if (this.clip.enabled) this.updateClipPlane();
        this.needsRender = true;
        if (now - this.lastModelAnimEmit >= 33 || !this.clipAnim.isPlaying) {
          this.lastModelAnimEmit = now;
          this.events.emit('modelAnimation', this.clipAnim.getState());
        }
      }
    }

    if (this.assembly.active && this.assemblyState.playing) {
      const dur = this.assembly.duration;
      if (dur <= 0) {
        this.assemblyState = { ...this.assemblyState, playing: false };
        this.events.emit('assembly', { ...this.assemblyState });
      } else {
        const advanced = advanceAssemblyTime(this.assemblyState.time, delta, dur, this.assemblySpeed, this.assemblyLoop);
        this.assemblyState = this.assembly.apply(advanced.time, advanced.playing, this.assemblyLoop, this.assemblySpeed);
        if (this.clip.enabled) this.updateClipPlane();
        this.needsRender = true;
        this.events.emit('assembly', { ...this.assemblyState });
      }
    }

    if (this.explodeAnim) {
      const { from, to, start, duration } = this.explodeAnim;
      const t = Math.min((now - start) / duration, 1);
      const eased = 1 - Math.pow(1 - t, 3);
      this.applyExplode(from + (to - from) * eased);
      if (t >= 1) this.explodeAnim = null;
    }

    if (this.tileAnim) {
      const { from, to, start, duration } = this.tileAnim;
      const t = Math.min((now - start) / duration, 1);
      const eased = t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
      if (t >= 1) this.tileAnim = null;
      this.applyTile(from + (to - from) * eased);
      if (t >= 1) this.updateGround();
    }

    // 辅助视图不跟着主相机动：主视口在转的时候先不画，停下来再补一帧
    if (this.needsRender) this.auxPending = true;

    if (this.renderMode === 'pathtrace' && this.pathTracer) {
      if (moved || this.needsRender) this.renderDimensions();
      this.renderPathTraced(moved, now);
    } else if (moved || this.needsRender) {
      this.updateClipping();
      if (this.measure.hasContent()) this.measure.update();
      this.renderFrame();
      this.measure.render(this.camera);
      this.tile.render(this.camera);
      this.renderDimensions();
      this.needsRender = false;
    }

    // 平移、缩放时快速测量的尺寸跟着走
    if (moved && this.quickActive && this.quickPointer) this.updateQuick();

    if (this.auxPending && !moved && this.auxViews.length) {
      this.auxPending = false;
      for (const v of this.auxViews) this.renderAuxView(v);
    }
  };

  // ───────────────────────── 四视图 ─────────────────────────

  /** 打开四视图：传入三个辅助视图的容器和方向；传 null 关闭 */
  setAuxViews(list: { host: HTMLElement; view: StandardView }[] | null): void {
    for (const v of this.auxViews) v.dispose();
    this.auxViews = (list ?? []).map(({ host, view }) => {
      const aux = new AuxView(host, view, {
        onResize: () => {
          this.auxFitDirty = true;
          this.auxPending = true;
        },
        onClick: (v, e) => {
          if (this.measure.tool || this.dimensions.tool || this.callouts.tool) return;
          const picked = this.pickIn(e, v.camera, v.renderer.domElement);
          if ((e.ctrlKey || e.metaKey || e.shiftKey) && picked !== null) this.toggleSelection(picked);
          else this.select(picked);
        },
        onDoubleClick: (v) => this.setView(v.view),
      });
      this.scene.add(aux.camera);
      return aux;
    });
    this.auxFitDirty = true;
    this.auxPending = true;
  }

  /** 改变四视图里各辅助视图的方向（不重建画布） */
  setAuxViewDirections(views: StandardView[]): void {
    this.auxViews.forEach((v, i) => {
      if (views[i]) v.view = views[i];
    });
    this.auxFitDirty = true;
    this.auxPending = true;
  }

  /** 三个辅助视图用同一个比例（和工程图一样），都对准模型中心，所以视图之间是对齐的 */
  private fitAuxViews(): void {
    this.auxFitDirty = false;
    if (!this.model || !this.auxViews.length) return;
    const box = boxOf(this.model, true);
    if (box.isEmpty()) return;
    const center = box.getCenter(new THREE.Vector3());
    const r = Math.max(box.getSize(new THREE.Vector3()).length() / 2, 1e-6);
    const corners: THREE.Vector3[] = [];
    for (let i = 0; i < 8; i++) {
      corners.push(new THREE.Vector3(i & 1 ? box.max.x : box.min.x, i & 2 ? box.max.y : box.min.y, i & 4 ? box.max.z : box.min.z));
    }
    let half = 0;
    const p = new THREE.Vector3();
    for (const v of this.auxViews) {
      const cam = v.camera;
      const dir = new THREE.Vector3(...VIEW_DIRECTIONS[v.view]).normalize();
      if (v.view === 'top') cam.up.set(0, 0, -1);
      else if (v.view === 'bottom') cam.up.set(0, 0, 1);
      else cam.up.set(0, 1, 0);
      cam.position.copy(center).addScaledVector(dir, r * 4);
      cam.lookAt(center);
      cam.updateMatrixWorld();
      const { width, height } = v.size();
      const aspect = width / height;
      for (const c of corners) {
        p.copy(c).applyMatrix4(cam.matrixWorldInverse);
        half = Math.max(half, Math.abs(p.y), Math.abs(p.x) / aspect);
      }
    }
    half *= this.dimensions.visible ? 1.38 : 1.1;
    for (const v of this.auxViews) {
      const { width, height } = v.size();
      const aspect = width / height;
      const cam = v.camera;
      cam.left = -half * aspect;
      cam.right = half * aspect;
      cam.top = half;
      cam.bottom = -half;
      cam.near = r * 0.01;
      cam.far = r * 10;
      cam.zoom = 1;
      cam.updateProjectionMatrix();
    }
  }

  private renderAuxView(v: AuxView, transparent = false): void {
    if (this.auxFitDirty) this.fitAuxViews();
    const r = v.renderer;
    r.toneMapping = this.renderer.toneMapping;
    r.toneMappingExposure = this.renderer.toneMappingExposure;
    r.shadowMap.enabled = this.renderer.shadowMap.enabled;
    r.shadowMap.type = this.renderer.shadowMap.type;
    r.localClippingEnabled = true;
    r.clippingPlanes = this.renderer.clippingPlanes;
    const paper = !this.isDrawingModel() && this.displayMode === 'illustration' && this.renderMode === 'raster';
    r.setClearColor(paper ? PAPER : 0x000000, paper && !transparent ? 1 : 0);
    // 头灯临时挂到这个视图的相机上，光照不跟着主视口变
    this.attachHeadlight(v.camera);
    try {
      const dpr = r.getPixelRatio();
      this.syncIllustrationInk(dpr);
      r.render(this.scene, v.camera);
      const options = this.displayMode === 'shaded' || this.renderMode !== 'raster' ? null : this.outlineOptions(dpr);
      if (options) (v.outline ??= new OutlinePass()).render(r, this.scene, v.camera, options);
      if (this.dimensions.visible && !this.editMode) {
        const { width, height } = v.size();
        const dims = this.dimensions.projectForCamera({
          box: this.dimensionTargetBox(),
          camera: v.camera,
          width,
          height,
          colorCtx: this.dimensionColorContext(),
          includePending: false,
          interactive: false,
        });
        renderDimensionsToSvg(v.dimOverlay, dims, false);
      } else {
        v.dimOverlay.replaceChildren();
      }
      if (this.callouts.visible && !this.editMode) {
        const { width, height } = v.size();
        const cals = this.callouts.projectForCamera({
          resolveObject: this.resolveCalloutObject,
          camera: v.camera,
          width,
          height,
          colorCtx: this.dimensionColorContext(),
          includePending: false,
          interactive: false,
        });
        renderCalloutsToSvg(v.calloutOverlay, cals, false);
      } else {
        v.calloutOverlay.replaceChildren();
      }
    } finally {
      this.attachHeadlight(this.camera);
    }
  }

  private renderPathTraced(moved: boolean, now: number): void {
    const pt = this.pathTracer!;
    if (moved) {
      this.updateClipping();
      pt.updateCamera();
    }
    // 几何体变了（爆炸、显隐）：停顿一会儿再重建，避免拖动滑块时反复重建
    if (this.ptSceneDirty && now - this.ptSceneChangedAt > 250 && !this.explodeAnim) {
      this.ptSceneDirty = false;
      pt.setScene(this.scene, this.camera);
    }
    if (this.ptMaterialsDirty) {
      this.ptMaterialsDirty = false;
      pt.updateMaterials();
      pt.reset();
    }
    this.needsRender = false;
    const target = this.offline?.target ?? this.ptMaxSamples;
    if (pt.samples < target) pt.renderSample();
    if (now - this.lastSampleEmit > 200) {
      this.lastSampleEmit = now;
      this.events.emit('renderSamples', Math.floor(pt.samples));
    }
    const off = this.offline;
    if (off) {
      off.onProgress?.(Math.min(1, pt.samples / off.target));
      if (pt.samples >= off.target) {
        this.offline = null;
        // 必须在同一帧里读画布（没有开启 preserveDrawingBuffer）
        this.captureCanvas().then(
          (blob) => {
            off.restore();
            off.resolve(blob);
          },
          (err) => {
            off.restore();
            off.reject(err);
          },
        );
      }
    }
  }

  private readonly onPointerDown = (e: PointerEvent): void => {
    if (this.editMode) return;
    this.lastPointerType = e.pointerType;
    this.pointerDown = e.button === 0 && e.isPrimary ? { x: e.clientX, y: e.clientY } : null;
  };

  private readonly onPointerUp = (e: PointerEvent): void => {
    if (this.editMode) return;
    const down = this.pointerDown;
    this.pointerDown = null;
    if (!down || e.button !== 0) return;
    // 拖动旋转不算点击（手指按下时会有几像素抖动）
    const touch = e.pointerType !== 'mouse';
    if (Math.hypot(e.clientX - down.x, e.clientY - down.y) > (touch ? 10 : 4)) return;

    // 触屏双击：聚焦到零件（鼠标双击走 dblclick 事件）
    if (touch && !this.measure.tool) {
      const now = performance.now();
      const last = this.lastTap;
      if (last && now - last.t < 320 && Math.hypot(e.clientX - last.x, e.clientY - last.y) < 30) {
        this.lastTap = null;
        const id = this.pick(e);
        if (id !== null) this.fitObject(id);
        else this.fitAll();
        return;
      }
      this.lastTap = { t: now, x: e.clientX, y: e.clientY };
    }

    if (this.quickActive) {
      this.pinQuick();
      return;
    }
    if (this.callouts.tool) {
      const rect = this.renderer.domElement.getBoundingClientRect();
      const lx = e.clientX - rect.left;
      const ly = e.clientY - rect.top;
      if (this.callouts.tool === 'note') {
        const added = this.callouts.addNoteCallout(
          lx / Math.max(1, rect.width),
          ly / Math.max(1, rect.height),
          this.info?.name || 'Note',
        );
        this.events.emit('callouts', this.callouts.list());
        this.events.emit('calloutSelected', added.id);
        this.events.emit('calloutEditRequest', added.id);
        this.needsRender = true;
        this.auxPending = true;
        return;
      }
      if (this.callouts.isPlacingLeader()) {
        this.callouts.updatePendingCursor(lx, ly);
        this.confirmCalloutPlacement();
        return;
      }
      const pxScale = touch ? 2.2 : 1;
      const snap = this.snapAt(e, pxScale);
      if (!snap) return;
      let partObj: THREE.Object3D | null = snap.anchor.object;
      while (partObj && !isPart(partObj) && partObj.parent && partObj.parent !== this.wrapper) {
        partObj = partObj.parent;
      }
      if (!partObj) return;
      const local = partObj.worldToLocal(snap.world.clone());
      const partPath = this.getObjectPath(partObj.id) ?? '';
      const defaultTitle =
        resolvePartObjectName(partObj, this.model) ||
        resolvePartDefaultLayerName(partObj, this.model) ||
        'Part';
      this.callouts.beginPointCallout({
        partId: partObj.id,
        partPath,
        localAnchor: [local.x, local.y, local.z],
        worldAnchor: snap.world.clone(),
        defaultTitle,
        cursor2d: [lx + 42, ly - 36],
      });
      this.events.emit('calloutPending', true);
      this.needsRender = true;
      return;
    }
    if (this.dimensions.tool) {
      if (this.dimensions.isPlacingOffset()) {
        this.confirmDimensionPlacement();
        return;
      }
      const pxScale = touch ? 2.2 : 1;
      const box = this.dimensionTargetBox();
      const center = box ? box.getCenter(new THREE.Vector3()) : new THREE.Vector3();
      if (this.dimensions.tool === 'diameter' || this.dimensions.tool === 'radius') {
        const hitCircle = this.findDrawingCircleAt(e, pxScale);
        if (hitCircle) {
          const added = this.dimensions.addCircleDimension(
            this.dimensions.tool,
            hitCircle.centerWorld,
            hitCircle.radius,
            hitCircle.normalWorld,
            hitCircle.object,
            center,
          );
          this.events.emit('dimensionPending', 0);
          this.events.emit('dimensions', this.dimensions.list());
          this.events.emit('dimensionSelected', added.id);
          this.needsRender = true;
          this.auxPending = true;
          return;
        }
      }
      const snap = this.snapAt(e, pxScale);
      if (!snap) return;
      const added = this.dimensions.addPoint(snap, center, this.radius);
      this.events.emit('dimensionPending', this.dimensions.pendingCount);
      if (added) {
        this.events.emit('dimensions', this.dimensions.list());
        this.events.emit('dimensionSelected', added.id);
        this.auxPending = true;
      }
      this.needsRender = true;
      return;
    }
    if (this.measure.tool) {
      const pxScale = touch ? 2.2 : 1;
      if (this.measure.tool === 'radius') {
        const hitCircle = this.findDrawingCircleAt(e, pxScale);
        if (hitCircle) {
          const arcMeta =
            hitCircle.startAngle !== undefined && hitCircle.endAngle !== undefined
              ? { startAngle: hitCircle.startAngle, endAngle: hitCircle.endAngle, uAxis: hitCircle.uAxis, vAxis: hitCircle.vAxis }
              : undefined;
          this.measure.addCircleMeasurement(hitCircle.centerWorld, hitCircle.radius, hitCircle.normalWorld, hitCircle.object, arcMeta);
          this.events.emit('measurePending', 0);
          this.events.emit('measure', this.measure.list());
          this.needsRender = true;
          return;
        }
      }
      const snap = this.snapAt(e, pxScale);
      if (!snap) return;
      const result = this.measure.addPoint(snap);
      this.events.emit('measurePending', this.measure.pendingCount);
      if (result) this.events.emit('measure', this.measure.list());
      this.needsRender = true;
      return;
    }
    const picked = this.pick(e);
    if ((e.ctrlKey || e.metaKey || e.shiftKey) && picked !== null) {
      this.toggleSelection(picked);
    } else if ((e.ctrlKey || e.metaKey) && picked === null) {
      // 按住修饰键点空白处不清空已有多选
    } else {
      this.select(picked);
    }
  };

  /** 测量 / 标注 / 三轴手柄模式下：鼠标移动时显示吸附点与悬停反馈（每帧最多算一次） */
  private readonly onPointerMove = (e: PointerEvent): void => {
    if (this.editMode) return;
    if (this.quickActive) {
      if (e.buttons !== 0) return;
      const rect = this.renderer.domElement.getBoundingClientRect();
      this.quickPointer = { x: e.clientX - rect.left, y: e.clientY - rect.top };
      if (this.hoverQueued) return;
      this.hoverQueued = true;
      requestAnimationFrame(() => {
        this.hoverQueued = false;
        this.updateQuick();
      });
      return;
    }
    if (this.callouts.tool && e.buttons === 0) {
      const rect = this.renderer.domElement.getBoundingClientRect();
      if (this.callouts.isPlacingLeader()) {
        this.callouts.updatePendingCursor(e.clientX - rect.left, e.clientY - rect.top);
        this.needsRender = true;
        return;
      }
      if (this.callouts.tool === 'point') {
        this.hoverPointer = { clientX: e.clientX, clientY: e.clientY };
        if (this.hoverQueued) return;
        this.hoverQueued = true;
        requestAnimationFrame(() => {
          this.hoverQueued = false;
          if (this.callouts.tool !== 'point' || !this.hoverPointer || this.callouts.isPlacingLeader()) return;
          this.callouts.setHoverSnap(this.snapAt(this.hoverPointer));
          this.needsRender = true;
        });
      }
      return;
    }
    if (this.dimensions.tool && e.buttons === 0) {
      if (this.dimensions.isPlacingOffset()) {
        const rect = this.renderer.domElement.getBoundingClientRect();
        this.dimensions.setPlacementPointer({ x: e.clientX - rect.left, y: e.clientY - rect.top });
        if (this.hoverQueued) return;
        this.hoverQueued = true;
        requestAnimationFrame(() => {
          this.hoverQueued = false;
          if (!this.dimensions.isPlacingOffset()) return;
          const { width, height } = this.size();
          this.dimensions.updateOffsetPreview(this.camera, width, height);
          this.needsRender = true;
        });
        return;
      }
      this.hoverPointer = { clientX: e.clientX, clientY: e.clientY };
      if (this.hoverQueued) return;
      this.hoverQueued = true;
      requestAnimationFrame(() => {
        this.hoverQueued = false;
        if (!this.dimensions.tool || !this.hoverPointer || this.dimensions.isPlacingOffset()) return;
        this.dimensions.setHover(this.snapAt(this.hoverPointer));
        this.needsRender = true;
      });
      return;
    }
    if (!this.measure.tool && !this.quickActive && !this.dimDrag && !this.calloutDrag && !this.gizmoDrag && !this.marqueeDrag && e.buttons === 0) {
      const rect = this.renderer.domElement.getBoundingClientRect();
      const lx = e.clientX - rect.left;
      const ly = e.clientY - rect.top;
      let anyChanged = false;
      let cursor = this.manualExplodeActive && this.manualExplodeTool === 'box' ? 'crosshair' : '';

      const gHit = this.shouldShowMoveGizmo() ? this.gizmo.hitTest(lx, ly) : null;
      if (this.gizmo.setHovered(gHit)) anyChanged = true;
      if (gHit) {
        cursor = 'grab';
        if (this.callouts.setHoveredId(null)) anyChanged = true;
        if (this.dimensions.setHoveredId(null)) anyChanged = true;
      } else {
        const cHit = this.callouts.visible ? this.callouts.hitTest(lx, ly) : null;
        if (this.callouts.setHoveredId(cHit?.id ?? null)) anyChanged = true;
        if (cHit) {
          cursor = 'grab';
          if (this.dimensions.setHoveredId(null)) anyChanged = true;
        } else if (this.dimensions.visible) {
          const dHit = this.dimensions.hitTest(lx, ly);
          if (this.dimensions.setHoveredId(dHit?.id ?? null)) anyChanged = true;
          if (dHit) cursor = 'grab';
        }
      }
      this.renderer.domElement.style.cursor = cursor;
      if (anyChanged) this.needsRender = true;
      return;
    }
    if (!this.measure.tool || e.buttons !== 0) return;
    this.hoverPointer = { clientX: e.clientX, clientY: e.clientY };
    if (this.hoverQueued) return;
    this.hoverQueued = true;
    requestAnimationFrame(() => {
      this.hoverQueued = false;
      if (!this.measure.tool || !this.hoverPointer) return;
      this.measure.setHover(this.snapAt(this.hoverPointer));
      this.needsRender = true;
    });
  };

  private readonly onPointerLeave = (): void => {
    if (this.editMode) return;
    this.hoverPointer = null;
    this.quickPointer = null;
    this.quick.clear();
    if (this.measure.tool) {
      this.measure.setHover(null);
      this.needsRender = true;
    }
    if (this.callouts.tool) {
      this.callouts.setHoverSnap(null);
      this.needsRender = true;
    } else if (this.callouts.setHoveredId(null)) {
      this.needsRender = true;
    }
    if (this.gizmo.setHovered(null)) {
      this.needsRender = true;
    }
    if (this.dimensions.tool) {
      this.dimensions.setHover(null);
      this.needsRender = true;
    } else if (this.dimensions.setHoveredId(null)) {
      if (!this.dimDrag && !this.calloutDrag && !this.gizmoDrag) {
        this.renderer.domElement.style.cursor = this.manualExplodeActive && this.manualExplodeTool === 'box' ? 'crosshair' : '';
      }
      this.needsRender = true;
    }
  };

  private readonly onDoubleClick = (e: MouseEvent): void => {
    if (this.editMode) return;
    // 触屏上浏览器也可能补发 dblclick，已经在 pointerup 里处理过了
    if (this.measure.tool || this.dimensions.tool || this.callouts.tool || this.lastPointerType !== 'mouse') return;
    if (this.callouts.visible) {
      const rect = this.renderer.domElement.getBoundingClientRect();
      const cHit = this.callouts.hitTest(e.clientX - rect.left, e.clientY - rect.top);
      if (cHit) {
        this.selectCallout(cHit.id);
        this.events.emit('calloutEditRequest', cHit.id);
        return;
      }
    }
    const id = this.pick(e);
    if (id !== null) this.fitObject(id);
    else this.fitAll();
  };

  // ───────────────────────── 快速测量 ─────────────────────────

  /** 收集当前可见的图纸线段与圆弧元数据（世界坐标） */
  private collectQuickSegments(): void {
    this.quickDirty = false;
    if (!this.model) return this.quick.setSource(null);
    const world: number[] = [];
    const owners: THREE.Object3D[] = [];
    const a = new THREE.Vector3();
    const b = new THREE.Vector3();
    forEachRenderable(
      this.model,
      (o) => {
        if (!isLineObject(o) || o.userData.slHatch === true) return;
        const pos = o.geometry.getAttribute('position');
        if (!pos) return;
        const segs = (o as THREE.LineSegments).isLineSegments === true;
        for (let i = 0; i + 1 < pos.count; i += segs ? 2 : 1) {
          a.fromBufferAttribute(pos, i).applyMatrix4(o.matrixWorld);
          b.fromBufferAttribute(pos, i + 1).applyMatrix4(o.matrixWorld);
          world.push(a.x, a.y, a.z, b.x, b.y, b.z);
          owners.push(o);
        }
      },
      true,
    );
    const circles = this.visibleDrawingCircles();
    this.quick.setSource({ world: Float32Array.from(world), owners, circles });
  }

  private updateQuick(): void {
    if (!this.quickActive || !this.quickPointer || !this.model) {
      this.quick.clear();
      return;
    }
    if (this.quickDirty) this.collectQuickSegments();
    const { width, height } = this.size();
    this.camera.updateMatrixWorld();
    const { x, y } = this.quickPointer;
    const r = this.quick.measure(x, y, this.camera, width, height);
    this.quick.draw(x, y, r, this.measureFormatter, this.theme.measure);
  }

  /** 点击：把当前快速测量到的圆弧、斜线、夹角或水平/竖直净距固定成正式测量 */
  private pinQuick(): void {
    const r = this.quick.lastResult();
    if (!r) return;
    const anchorSnap = (world: THREE.Vector3, object: THREE.Object3D, kind: SnapPoint['kind']): SnapPoint => ({
      world: world.clone(),
      kind,
      anchor: { object, local: object.worldToLocal(world.clone()) },
    });

    if (r.arc) {
      const arcMeta =
        r.arc.startAngle !== undefined && r.arc.endAngle !== undefined
          ? { startAngle: r.arc.startAngle, endAngle: r.arc.endAngle, uAxis: r.arc.uAxis, vAxis: r.arc.vAxis }
          : undefined;
      this.measure.addCircleMeasurement(r.arc.centerWorld, r.arc.radius, r.arc.normal, r.arc.object, arcMeta);
      this.events.emit('measure', this.measure.list());
      this.needsRender = true;
      return;
    }

    const hasHV = !!(r.left && r.right) || !!(r.up && r.down);
    if (r.segment && (r.segment.slanted || !hasHV)) {
      this.measure.setTool('distance');
      this.measure.addPoint(anchorSnap(r.segment.aWorld, r.segment.object, 'vertex'));
      const added = this.measure.addPoint(anchorSnap(r.segment.bWorld, r.segment.object, 'vertex'));
      this.measure.setTool(null);
      if (added) {
        this.events.emit('measure', this.measure.list());
        this.needsRender = true;
      }
      return;
    }

    if (!hasHV && r.angles?.length) {
      const ang = r.angles[0];
      this.measure.setTool('angle');
      this.measure.addPoint(anchorSnap(ang.p1World, ang.object, 'edge'));
      this.measure.addPoint(anchorSnap(ang.vertexWorld, ang.object, 'vertex'));
      const added = this.measure.addPoint(anchorSnap(ang.p2World, ang.object, 'edge'));
      this.measure.setTool(null);
      if (added) {
        this.events.emit('measure', this.measure.list());
        this.needsRender = true;
      }
      return;
    }

    const snap = (h: QuickHit): SnapPoint => anchorSnap(h.world, h.object, 'edge');
    let added = false;
    this.measure.setTool('distance');
    for (const [p, q] of [
      [r.left, r.right],
      [r.up, r.down],
    ] as const) {
      if (!p || !q) continue;
      this.measure.addPoint(snap(p));
      if (this.measure.addPoint(snap(q))) added = true;
    }
    this.measure.setTool(null);
    if (added) {
      this.events.emit('measure', this.measure.list());
      this.needsRender = true;
    }
  }

  /** 一个屏幕像素在某点处对应的世界长度 */
  private worldPerPixel(at: THREE.Vector3): number {
    const h = this.renderer.domElement.clientHeight || 1;
    if (this.projection === 'orthographic') return (this.orthoCam.top - this.orthoCam.bottom) / this.orthoCam.zoom / h;
    const dist = this.camera.position.distanceTo(at);
    return (2 * dist * Math.tan(THREE.MathUtils.degToRad(this.perspCam.fov) / 2)) / h;
  }

  private toScreen(world: THREE.Vector3, rect: DOMRect): THREE.Vector2 {
    const p = world.clone().project(this.camera);
    return new THREE.Vector2(((p.x + 1) / 2) * rect.width, ((1 - p.y) / 2) * rect.height);
  }

  /** 射线检测：网格、线条，以及（可选）图纸文字 */
  private raycast(
    e: { clientX: number; clientY: number },
    includeAnnotations: boolean,
    pxScale = 1,
    camera: THREE.Camera = this.camera,
    element: HTMLElement = this.renderer.domElement,
  ): THREE.Intersection | null {
    if (!this.model) return null;
    this.model.updateMatrixWorld(false);
    const rect = element.getBoundingClientRect();
    const ndc = new THREE.Vector2(((e.clientX - rect.left) / rect.width) * 2 - 1, -((e.clientY - rect.top) / rect.height) * 2 + 1);
    this.raycaster.setFromCamera(ndc, camera);
    this.raycaster.firstHitOnly = true;
    const target = this.controls.getTarget(new THREE.Vector3());
    const pxWorld = this.worldPerPixel(target);
    this.raycaster.params.Line = { threshold: pxWorld * 5 * pxScale };
    this.raycaster.params.Points = { threshold: pxWorld * Math.max(5, this.pointSize * 2) * pxScale };
    const candidates: THREE.Object3D[] = [];
    const ray = this.raycaster.ray;
    const worldSphere = new THREE.Sphere();
    const invMatrix = new THREE.Matrix4();
    const localRay = new THREE.Ray();
    forEachRenderable(
      this.model,
      (o) => {
        if (o.userData.slAnnotation === true && !includeAnnotations) return;
        if (isRenderableMesh(o)) {
          const isInstanced = (o as THREE.InstancedMesh).isInstancedMesh === true;
          const isSkinned = (o as THREE.SkinnedMesh).isSkinnedMesh === true;
          if (!isInstanced && !isSkinned) {
            if (Math.abs(o.matrixWorld.determinant()) < 1e-18) return;
            const g = o.geometry;
            if (!g.boundingSphere) g.computeBoundingSphere();
            if (g.boundingSphere) {
              worldSphere.copy(g.boundingSphere).applyMatrix4(o.matrixWorld);
              if (!ray.intersectsSphere(worldSphere)) return;
            }
            if (!g.boundingBox) g.computeBoundingBox();
            if (g.boundingBox) {
              invMatrix.copy(o.matrixWorld).invert();
              localRay.copy(ray).applyMatrix4(invMatrix);
              if (!localRay.intersectsBox(g.boundingBox)) return;
            }
          }
          // 仅对射线真正穿过包围盒且面数较多的网格按需构建 BVH，避免首次点击遍历整个装配体造成卡顿
          if (!o.geometry.boundsTree && triangleCount(o.geometry) >= 256) {
            o.geometry.computeBoundsTree();
          }
        }
        candidates.push(o);
      },
      true,
    );
    const hits = this.raycaster.intersectObjects(candidates, false);
    return hits[0] ?? null;
  }

  /** 屏幕坐标 → 命中的零件 id */
  pick(e: { clientX: number; clientY: number }): number | null {
    return this.pickIn(e, this.camera, this.renderer.domElement);
  }

  private pickIn(e: { clientX: number; clientY: number }, camera: THREE.Camera, element: HTMLElement): number | null {
    const hit = this.raycast(e, true, this.lastPointerType === 'mouse' ? 1 : 2.2, camera, element);
    if (!hit) return null;
    let o: THREE.Object3D | null = hit.object;
    while (o && !isPart(o) && o.parent && o.parent !== this.wrapper) o = o.parent;
    return o ? o.id : null;
  }

  private findLayerObject(layerName: string): THREE.Object3D | null {
    if (!this.model) return null;
    if (this.model.name === layerName) return this.model;
    return this.model.children.find((c) => c.name === layerName) ?? null;
  }

  private isLayerVisible(layerName: string): boolean {
    if (!this.model) return false;
    const layer = this.findLayerObject(layerName);
    return layer ? layer.visible : this.model.visible;
  }

  private visibleDrawingCircles(): QuickCircleSource[] {
    if (!this.model || !(this.info?.drawing || this.info?.flat)) return [];
    const circles = this.model.userData.slCircles as
      | { center: [number, number, number]; radius: number; startAngle?: number; endAngle?: number; layer: string }[]
      | undefined;
    if (!circles?.length) return [];
    this.model.updateMatrixWorld(true);
    const q = new THREE.Quaternion();
    const scale = new THREE.Vector3();
    this.model.matrixWorld.decompose(new THREE.Vector3(), q, scale);
    const uAxis = new THREE.Vector3(1, 0, 0).applyQuaternion(q).normalize();
    const vAxis = new THREE.Vector3(0, 1, 0).applyQuaternion(q).normalize();
    const normal = new THREE.Vector3(0, 0, 1).applyQuaternion(q).normalize();
    const s = Math.abs(scale.x) || 1;

    const out: QuickCircleSource[] = [];
    for (const c of circles) {
      if (c.radius <= 0 || !this.isLayerVisible(c.layer)) continue;
      const center = new THREE.Vector3(...c.center).applyMatrix4(this.model.matrixWorld);
      out.push({
        center,
        radius: c.radius * s,
        uAxis,
        vAxis,
        normal,
        startAngle: c.startAngle,
        endAngle: c.endAngle,
        object: this.findLayerObject(c.layer) ?? this.model,
      });
    }
    return out;
  }

  private findDrawingCircleAt(
    e: { clientX: number; clientY: number },
    pxScale = 1,
  ): {
    centerWorld: THREE.Vector3;
    radius: number;
    normalWorld: THREE.Vector3;
    uAxis: THREE.Vector3;
    vAxis: THREE.Vector3;
    startAngle?: number;
    endAngle?: number;
    object: THREE.Object3D;
  } | null {
    const circles = this.visibleDrawingCircles();
    if (!circles.length) return null;
    const rect = this.renderer.domElement.getBoundingClientRect();
    const mouse = new THREE.Vector2(e.clientX - rect.left, e.clientY - rect.top);
    const hitPx = SNAP_EDGE_PX * pxScale;
    const tau = Math.PI * 2;
    let best: { c: QuickCircleSource; dist: number } | null = null;

    for (const c of circles) {
      const cs = this.toScreen(c.center, rect);
      const us = this.toScreen(c.center.clone().addScaledVector(c.uAxis, c.radius), rect);
      const vs = this.toScreen(c.center.clone().addScaledVector(c.vAxis, c.radius), rect);
      const ux = us.x - cs.x;
      const uy = us.y - cs.y;
      const vx = vs.x - cs.x;
      const vy = vs.y - cs.y;
      const det = ux * vy - vx * uy;
      if (Math.abs(det) < 1e-4) continue;
      if (Math.hypot(ux, uy) < 3 || Math.hypot(vx, vy) < 3) continue;

      const dx = mouse.x - cs.x;
      const dy = mouse.y - cs.y;
      const theta = Math.atan2((ux * dy - uy * dx) / det, (dx * vy - dy * vx) / det);

      let hitAngle = theta;
      if (c.startAngle !== undefined && c.endAngle !== undefined) {
        const span = c.endAngle - c.startAngle;
        if (span > 1e-4 && span < tau - 1e-4) {
          const rel = (((theta - c.startAngle) % tau) + tau) % tau;
          if (rel <= span) {
            hitAngle = c.startAngle + rel;
          } else {
            const sx = cs.x + ux * Math.cos(c.startAngle) + vx * Math.sin(c.startAngle);
            const sy = cs.y + uy * Math.cos(c.startAngle) + vy * Math.sin(c.startAngle);
            const ex = cs.x + ux * Math.cos(c.endAngle) + vx * Math.sin(c.endAngle);
            const ey = cs.y + uy * Math.cos(c.endAngle) + vy * Math.sin(c.endAngle);
            hitAngle = Math.hypot(mouse.x - sx, mouse.y - sy) <= Math.hypot(mouse.x - ex, mouse.y - ey) ? c.startAngle : c.endAngle;
          }
        }
      }

      const qx = cs.x + ux * Math.cos(hitAngle) + vx * Math.sin(hitAngle);
      const qy = cs.y + uy * Math.cos(hitAngle) + vy * Math.sin(hitAngle);
      const dist = Math.hypot(mouse.x - qx, mouse.y - qy);
      if (dist <= hitPx && (!best || dist < best.dist - 0.8 || (Math.abs(dist - best.dist) <= 0.8 && c.radius < best.c.radius))) {
        best = { c, dist };
      }
    }
    if (!best) return null;
    return {
      centerWorld: best.c.center,
      radius: best.c.radius,
      normalWorld: best.c.normal,
      uAxis: best.c.uAxis,
      vAxis: best.c.vAxis,
      startAngle: best.c.startAngle,
      endAngle: best.c.endAngle,
      object: best.c.object,
    };
  }

  private snapCirclePoint(mouse: THREE.Vector2, rect: DOMRect, pxScale: number): SnapPoint | null {
    const circles = this.visibleDrawingCircles();
    if (!circles.length) return null;
    const maxPx = SNAP_POINT_PX * pxScale;
    const tau = Math.PI * 2;
    let best: { world: THREE.Vector3; kind: 'center' | 'quadrant'; dist: number; object: THREE.Object3D } | null = null;
    for (const c of circles) {
      const dc = this.toScreen(c.center, rect).distanceTo(mouse);
      if (dc <= maxPx && (!best || dc < best.dist)) {
        best = { world: c.center, kind: 'center', dist: dc, object: c.object };
      }
      const isPartial = c.startAngle !== undefined && c.endAngle !== undefined && c.endAngle - c.startAngle > 1e-4 && c.endAngle - c.startAngle < tau - 1e-4;
      for (const ang of [0, Math.PI / 2, Math.PI, (Math.PI * 3) / 2]) {
        if (isPartial) {
          const rel = (((ang - c.startAngle!) % tau) + tau) % tau;
          if (rel > c.endAngle! - c.startAngle! + 1e-4) continue;
        }
        const qw = c.center
          .clone()
          .addScaledVector(c.uAxis, Math.cos(ang) * c.radius)
          .addScaledVector(c.vAxis, Math.sin(ang) * c.radius);
        const dq = this.toScreen(qw, rect).distanceTo(mouse);
        if (dq <= maxPx && (!best || dq < best.dist)) {
          best = { world: qw, kind: 'quadrant', dist: dq, object: c.object };
        }
      }
    }
    if (!best) return null;
    return {
      world: best.world,
      kind: best.kind,
      anchor: { object: best.object, local: best.object.worldToLocal(best.world.clone()) },
    };
  }

  private snapLineIntersection(
    a: THREE.Vector3,
    b: THREE.Vector3,
    hitObj: THREE.Object3D,
    hitSegIdx: number,
    mouse: THREE.Vector2,
    rect: DOMRect,
    pxScale: number,
  ): THREE.Vector3 | null {
    if (!this.model || !(this.info?.drawing || this.info?.flat)) return null;
    const sa = this.toScreen(a, rect);
    const sb = this.toScreen(b, rect);
    const dx1 = sb.x - sa.x;
    const dy1 = sb.y - sa.y;
    const maxPx = SNAP_POINT_PX * pxScale;
    const p1 = new THREE.Vector3();
    const p2 = new THREE.Vector3();
    let bestWorld: THREE.Vector3 | null = null;
    let bestDist = maxPx;
    let checked = 0;

    forEachRenderable(
      this.model,
      (o) => {
        if (checked > 15000 || !isLineObject(o) || o.userData.slHatch === true) return;
        const pos = o.geometry.getAttribute('position');
        if (!pos) return;
        const segs = (o as THREE.LineSegments).isLineSegments === true;
        const step = segs ? 2 : 1;
        for (let i = 0; i + 1 < pos.count; i += step) {
          if (o === hitObj && Math.abs(i - hitSegIdx) < step) continue;
          checked++;
          if (checked > 15000) return;
          p1.fromBufferAttribute(pos, i).applyMatrix4(o.matrixWorld);
          p2.fromBufferAttribute(pos, i + 1).applyMatrix4(o.matrixWorld);
          const sc = this.toScreen(p1, rect);
          const sd = this.toScreen(p2, rect);
          if (Math.max(sc.x, sd.x) < mouse.x - maxPx || Math.min(sc.x, sd.x) > mouse.x + maxPx) continue;
          if (Math.max(sc.y, sd.y) < mouse.y - maxPx || Math.min(sc.y, sd.y) > mouse.y + maxPx) continue;
          const dx2 = sd.x - sc.x;
          const dy2 = sd.y - sc.y;
          const denom = dx1 * dy2 - dy1 * dx2;
          if (Math.abs(denom) < 1e-6) continue;
          const u = ((sc.x - sa.x) * dy2 - (sc.y - sa.y) * dx2) / denom;
          const v = ((sc.x - sa.x) * dy1 - (sc.y - sa.y) * dx1) / denom;
          if (u < -0.001 || u > 1.001 || v < -0.001 || v > 1.001) continue;
          const ix = sa.x + dx1 * u;
          const iy = sa.y + dy1 * u;
          const dist = Math.hypot(ix - mouse.x, iy - mouse.y);
          if (dist <= bestDist) {
            bestDist = dist;
            bestWorld = a.clone().lerp(b, THREE.MathUtils.clamp(u, 0, 1));
          }
        }
      },
      true,
    );
    return bestWorld;
  }

  /**
   * 测量取点：优先吸附到圆心/象限点/端点/交点/中点，其次是边上的点，最后是面上的点。
   * 网格用特征边（和「着色 + 边线」显示的边一致），图纸用线段本身。
   */
  /** @param pxScale 吸附半径倍数（手指比鼠标粗，触屏用更大的半径） */
  private snapAt(e: { clientX: number; clientY: number }, pxScale = 1): SnapPoint | null {
    const rect = this.renderer.domElement.getBoundingClientRect();
    const mouse = new THREE.Vector2(e.clientX - rect.left, e.clientY - rect.top);
    const circleSnap = this.snapCirclePoint(mouse, rect, pxScale);
    if (circleSnap) return circleSnap;

    const hit = this.raycast(e, false, pxScale);
    if (!hit) return null;
    const obj = hit.object;
    const anchorOf = (world: THREE.Vector3) => ({ object: obj, local: obj.worldToLocal(world.clone()) });
    const make = (world: THREE.Vector3, kind: SnapPoint['kind']): SnapPoint => ({ world, kind, anchor: anchorOf(world) });

    let a: THREE.Vector3 | null = null;
    let b: THREE.Vector3 | null = null;
    let onEdge: THREE.Vector3 | null = null;

    if (isLineObject(obj) && hit.index !== undefined) {
      const pos = obj.geometry.getAttribute('position');
      const segStartIdx = (obj as THREE.LineSegments).isLineSegments ? hit.index - (hit.index % 2) : hit.index;
      a = new THREE.Vector3().fromBufferAttribute(pos, segStartIdx).applyMatrix4(obj.matrixWorld);
      b = new THREE.Vector3().fromBufferAttribute(pos, Math.min(segStartIdx + 1, pos.count - 1)).applyMatrix4(obj.matrixWorld);
      onEdge = hit.point.clone();
    } else if (isRenderableMesh(obj)) {
      const edges = this.getEdges(obj.geometry).getAttribute('position');
      if (edges && edges.count <= 400_000) {
        const local = obj.worldToLocal(hit.point.clone());
        const seg = new THREE.Line3();
        const tmp = new THREE.Vector3();
        let best = Infinity;
        let bestIndex = -1;
        const closest = new THREE.Vector3();
        for (let i = 0; i + 1 < edges.count; i += 2) {
          seg.start.fromBufferAttribute(edges, i);
          seg.end.fromBufferAttribute(edges, i + 1);
          seg.closestPointToPoint(local, true, tmp);
          const d = tmp.distanceToSquared(local);
          if (d < best) {
            best = d;
            bestIndex = i;
            closest.copy(tmp);
          }
        }
        if (bestIndex >= 0) {
          a = new THREE.Vector3().fromBufferAttribute(edges, bestIndex).applyMatrix4(obj.matrixWorld);
          b = new THREE.Vector3().fromBufferAttribute(edges, bestIndex + 1).applyMatrix4(obj.matrixWorld);
          onEdge = closest.applyMatrix4(obj.matrixWorld);
        }
      }
    }

    if (a && b) {
      const da = this.toScreen(a, rect).distanceTo(mouse);
      const db = this.toScreen(b, rect).distanceTo(mouse);
      if (Math.min(da, db) <= SNAP_POINT_PX * pxScale) return make(da <= db ? a : b, 'vertex');
      if (isLineObject(obj) && hit.index !== undefined) {
        const inter = this.snapLineIntersection(a, b, obj, hit.index, mouse, rect, pxScale);
        if (inter) return make(inter, 'intersection');
      }
      const mid = a.clone().lerp(b, 0.5);
      if (this.toScreen(mid, rect).distanceTo(mouse) <= SNAP_POINT_PX * pxScale) return make(mid, 'midpoint');
      if (onEdge && this.toScreen(onEdge, rect).distanceTo(mouse) <= SNAP_EDGE_PX * pxScale) return make(onEdge, 'edge');
    }
    // 线条只能吸附在线上；网格可以取面上的任意点
    if (isLineObject(obj)) return onEdge ? make(onEdge, 'edge') : null;
    return make(hit.point.clone(), 'face');
  }

  dispose(): void {
    this.disposed = true;
    cancelAnimationFrame(this.raf);
    this.resizeObserver.disconnect();
    const canvas = this.renderer.domElement;
    canvas.removeEventListener('pointerdown', this.onPointerDown);
    canvas.removeEventListener('pointerup', this.onPointerUp);
    canvas.removeEventListener('pointermove', this.onPointerMove);
    canvas.removeEventListener('pointerleave', this.onPointerLeave);
    canvas.removeEventListener('dblclick', this.onDoubleClick);
    this.container.removeEventListener('pointerdown', this.onNavPointerDown, { capture: true });
    this.clearModel();
    this.explode.dispose();
    this.measure.dispose();
    this.dimensions.dispose();
    this.callouts.dispose();
    this.gizmo.dispose();
    this.tile.dispose();
    this.partThumbs?.dispose();
    this.pathTracer?.dispose();
    this.preview?.dispose();
    this.viewCube?.dispose();
    this.outline?.dispose();
    this.quick.dispose();
    if (this.clipHelper) {
      this.scene.remove(this.clipHelper.group);
      this.clipHelper.fill.geometry.dispose();
      (this.clipHelper.fill.material as THREE.Material).dispose();
      this.clipHelper.frame.geometry.dispose();
      (this.clipHelper.frame.material as THREE.Material).dispose();
      this.clipHelper = null;
    }
    this.setAuxViews(null);
    this.controls.dispose();
    Object.values(this.mats).forEach((m: THREE.Material) => m.dispose());
    this.matcap.dispose();
    this.envTexture.dispose();
    this.renderer.dispose();
    canvas.remove();
    this.events.clear();
  }
}
