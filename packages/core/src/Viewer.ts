import * as THREE from 'three';
import CameraControls from 'camera-controls';
import { acceleratedRaycast, computeBoundsTree, disposeBoundsTree } from 'three-mesh-bvh';
import { Emitter } from './emitter';
import { ExplodeController } from './explode';
import { createEnvironment, loadEnvironmentFile } from './environments';
import { applyLibraryTextures, createPhysicalMaterial, ensureBoxUVs, hasTextures, updatePhysicalMaterial } from './materials';
import { MeasureController, type SnapPoint } from './measure';
import { MaterialPreview } from './preview';
import {
  areaAndVolume,
  boxOf,
  collectParts,
  contentChildren,
  disposeObject,
  forEachLine,
  forEachMesh,
  forEachRenderable,
  isAncestorOrSelf,
  isInternal,
  isLineObject,
  isPart,
  isRenderableMesh,
  normalizeModel,
  segmentCount,
  triangleCount,
} from './model';
import type {
  DisplayMode,
  ExplodeMode,
  MaterialDef,
  RenderImageOptions,
  RenderMode,
  RenderSettings,
  TextureResolver,
  MeasureFormatter,
  MeasureTool,
  Measurement,
  ModelInfo,
  ModelStats,
  ObjectInfo,
  Projection,
  StandardView,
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
}

function createModeMaterials(): ModeMaterials {
  const offset = { polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1 };
  return {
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
  /** 处理 Z 轴朝上的模型：整体旋转到 three.js 的 Y 轴朝上 */
  private readonly wrapper = new THREE.Group();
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
  private readonly mats = createModeMaterials();
  private readonly xrayCache = new Map<THREE.Material, THREE.Material>();
  private readonly edgesCache = new Map<THREE.BufferGeometry, THREE.EdgesGeometry>();
  private readonly explode = new ExplodeController();
  private readonly measure: MeasureController;
  private readonly raycaster = new THREE.Raycaster();
  private readonly resizeObserver: ResizeObserver;

  private model: THREE.Object3D | null = null;
  private info: ModelInfo | null = null;
  private theme: ViewerTheme = DEFAULT_VIEWER_THEME;
  private displayMode: DisplayMode = 'shaded';
  private projection: Projection = 'perspective';
  private selectedId: number | null = null;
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
    const canvas = this.renderer.domElement;
    Object.assign(canvas.style, { display: 'block', width: '100%', height: '100%', touchAction: 'none', outline: 'none' });
    container.appendChild(canvas);

    const { width, height } = this.size();
    this.perspCam = new THREE.PerspectiveCamera(40, width / height, 0.01, 1000);
    this.perspCam.position.set(3, 2.5, 3);
    this.orthoCam = new THREE.OrthographicCamera(-1, 1, 1, -1, -100, 100);
    this.scene.add(this.perspCam, this.orthoCam, this.wrapper);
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
    this.scene.add(this.measure.group);

    this.controls = new CameraControls(this.perspCam, canvas);
    this.controls.dollyToCursor = true;
    this.controls.smoothTime = 0.12;
    this.controls.draggingSmoothTime = 0.04;
    this.controls.addEventListener('update', () => {
      this.needsRender = true;
    });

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

  setModel(root: THREE.Object3D, info: ModelInfo): void {
    this.clearModel();
    const model = normalizeModel(root, info.name);
    if (!model.name) model.name = info.name;
    this.model = model;
    this.wrapper.rotation.set(info.upAxis === 'Z' ? -Math.PI / 2 : 0, 0, 0);
    this.wrapper.add(model);
    this.wrapper.updateMatrixWorld(true);
    this.measure.setModelSpace(this.wrapper.matrixWorld.clone().invert());

    forEachMesh(model, (mesh) => this.applyMaterials(mesh, false));
    this.applyAutoColors();

    const sphere = boxOf(model).getBoundingSphere(new THREE.Sphere());
    this.radius = Math.max(sphere.radius, 1e-6);
    this.orthoHeight = this.radius * 2.5;
    this.controls.maxDistance = this.radius * 60;
    this.updateOrthoFrustum();

    // 平面图纸（例如二维 DXF）：沿上方向几乎没有厚度，默认俯视
    const size = this.modelBox(model).getSize(new THREE.Vector3());
    const thickness = info.upAxis === 'Z' ? size.z : size.y;
    const flat = thickness <= Math.max(size.x, size.y, size.z) * 1e-6;
    this.info = { ...info, flat };
    this.updateGround();
    this.markSceneDirty();
    this.setView(flat ? 'top' : 'iso', false);

    this.events.emit('model', this.info);
    this.events.emit('tree', null);
    this.events.emit('explode', 0);
    this.needsRender = true;
  }

  clearModel(): void {
    if (!this.model) return;
    this.explode.reset();
    this.explodeAnim = null;
    this.explodeFactor = 0;
    this.measure.clear();
    this.events.emit('measure', []);
    this.events.emit('measurePending', 0);
    if (this.selectedId !== null) {
      this.selectedId = null;
      this.events.emit('selection', null);
    }
    this.wrapper.remove(this.model);
    disposeObject(this.model);
    for (const g of this.edgesCache.values()) g.dispose();
    this.edgesCache.clear();
    for (const m of this.xrayCache.values()) m.dispose();
    this.xrayCache.clear();
    this.model = null;
    this.info = null;
    this.events.emit('model', null);
    this.events.emit('tree', null);
    this.needsRender = true;
  }

  getModelInfo(): ModelInfo | null {
    return this.info;
  }

  /** 修改上方向（用户发现模型躺倒时可以手动切换） */
  setUpAxis(axis: 'Y' | 'Z'): void {
    if (!this.model || !this.info) return;
    const factor = this.explodeFactor;
    this.explode.reset();
    this.info = { ...this.info, upAxis: axis };
    this.wrapper.rotation.set(axis === 'Z' ? -Math.PI / 2 : 0, 0, 0);
    this.wrapper.updateMatrixWorld(true);
    this.measure.setModelSpace(this.wrapper.matrixWorld.clone().invert());
    if (factor > 0) this.applyExplode(factor);
    this.updateGround();
    this.markSceneDirty();
    this.events.emit('model', this.info);
    this.fitAll(true);
  }

  // ───────────────────────── 显示模式 ─────────────────────────

  setDisplayMode(mode: DisplayMode): void {
    if (mode === this.displayMode) return;
    this.displayMode = mode;
    this.refreshMaterials();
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
    this.mats.edgeSelected.color.copy(sel);
    this.mats.lineSelected.color.copy(sel);
    this.mats.selectOverlay.color.copy(sel);
    this.applyEnvironmentIntensity();
    this.measure.setColor(theme.measure);
    this.applyAutoColors();
    this.needsRender = true;
  }

  /** CAD 图纸里的 7 号色：亮色背景画黑线，暗色背景画白线 */
  private applyAutoColors(): void {
    this.model?.traverse((o) => {
      if (o.userData.slAutoColor !== true) return;
      const m = (o.userData.slOrig ?? (o as THREE.Mesh).material) as THREE.LineBasicMaterial | THREE.MeshBasicMaterial;
      m.color?.set(this.theme.lineOnBackground);
    });
  }

  private refreshMaterials(): void {
    if (!this.model) return;
    const selected = this.selectedId !== null ? this.model.getObjectById(this.selectedId) ?? null : null;
    const isSel = (o: THREE.Object3D) => selected !== null && isAncestorOrSelf(selected, o);
    forEachMesh(this.model, (mesh) => this.applyMaterials(mesh, isSel(mesh)));
    forEachLine(this.model, (line) => {
      line.material = isSel(line) ? this.mats.lineSelected : (line.userData.slOrig as THREE.Material);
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
            : this.mats.edgeXray;
    } else if (edges) {
      edges.visible = false;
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
    }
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

  private getEdges(geometry: THREE.BufferGeometry): THREE.EdgesGeometry {
    let edges = this.edgesCache.get(geometry);
    if (!edges) {
      edges = new THREE.EdgesGeometry(geometry, EDGE_THRESHOLD_DEG);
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
    this.needsRender = true;
  }

  getProjection(): Projection {
    return this.projection;
  }

  setView(view: StandardView, animate = true): void {
    const d = new THREE.Vector3(...VIEW_DIRECTIONS[view]).normalize();
    const azimuth = Math.atan2(d.x, d.z);
    const polar = Math.acos(THREE.MathUtils.clamp(d.y, -1, 1));
    void this.controls.rotateTo(azimuth, polar, animate);
    this.fitAll(animate);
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

  private fitBox(box: THREE.Box3, animate: boolean): void {
    if (box.isEmpty()) return;
    const sphere = box.getBoundingSphere(new THREE.Sphere());
    sphere.radius = Math.max(sphere.radius, this.radius * 1e-3);
    void this.controls.fitToSphere(sphere, animate);
  }

  // ───────────────────────── 爆炸图 ─────────────────────────

  setExplodeMode(mode: ExplodeMode): void {
    if (mode === this.explodeMode) return;
    this.explodeMode = mode;
    if (this.explodeFactor > 0) this.applyExplode(this.explodeFactor);
  }

  getExplodeMode(): ExplodeMode {
    return this.explodeMode;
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
    this.explode.apply(this.model, this.explodeMode, factor, this.wrapper.quaternion);
    this.explodeFactor = factor;
    this.markSceneDirty();
    this.needsRender = true;
    this.events.emit('explode', factor);
  }

  // ───────────────────────── 测量 ─────────────────────────

  /** 进入 / 退出测量模式；测量模式下点击模型是取点，不是选中 */
  setMeasureTool(tool: MeasureTool | null): void {
    this.measure.setTool(tool);
    this.renderer.domElement.style.cursor = tool ? 'crosshair' : '';
    this.events.emit('measurePending', 0);
    this.needsRender = true;
  }

  getMeasureTool(): MeasureTool | null {
    return this.measure.tool;
  }

  setMeasureFormatter(formatter: MeasureFormatter): void {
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

  /** 给对象（零件或组件下的所有网格）指定材质；同一次指定共用一个材质实例 */
  assignMaterial(id: number, def: MaterialDef): void {
    const target = this.getObject(id);
    if (!target) return;
    const material = createPhysicalMaterial(def, this.modelSize());
    this.attachTextures(material, def);
    forEachMesh(target, (mesh) => {
      if (!('slImported' in mesh.userData)) mesh.userData.slImported = mesh.userData.slOrig;
      // 几何体按面分了组（例如 STEP 的分色面）时，用同一个材质填满材质数组，光线追踪按组取材质
      const groups = mesh.geometry.groups.length;
      mesh.userData.slOrig = groups > 1 ? Array.from({ length: groups }, () => material) : material;
      mesh.userData.slMaterialDef = def;
      if (this.needsUVs(def)) ensureBoxUVs(mesh.geometry, this.modelSize() / 6);
    });
    this.refreshMaterials();
    this.markSceneDirty();
    this.events.emit('material', id);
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

  /** 材质球缩略图（data URL）；带材质库贴图的会先加载贴图 */
  materialThumbnail(def: MaterialDef): Promise<string> {
    this.preview ??= new MaterialPreview();
    return this.preview.thumbnailAsync(def, this.textureResolver);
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

    if (next.background === 'environment') {
      this.scene.background = this.envTexture;
      this.scene.backgroundBlurriness = 0.12;
    } else if (next.background === 'color') {
      this.scene.background = new THREE.Color(next.backgroundColor);
    } else {
      this.scene.background = null;
    }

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
    this.ground.visible = this.renderSettings.groundShadow && !this.info?.flat;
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
      this.refreshMaterials();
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
      this.refreshMaterials();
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
    if (this.renderMode !== 'pathtrace') return;
    this.ptSceneDirty = true;
    this.ptSceneChangedAt = performance.now();
  }

  // ───────────────────────── 选择 & 可见性 ─────────────────────────

  select(id: number | null): void {
    if (id === this.selectedId) return;
    this.selectedId = id;
    this.refreshMaterials();
    this.events.emit('selection', id);
  }

  getSelection(): number | null {
    return this.selectedId;
  }

  private getObject(id: number): THREE.Object3D | null {
    if (!this.model) return null;
    if (this.model.id === id) return this.model;
    return this.model.getObjectById(id) ?? null;
  }

  setVisible(id: number, visible: boolean): void {
    const o = this.getObject(id);
    if (!o) return;
    o.visible = visible;
    if (visible) for (let p = o.parent; p && p !== this.wrapper; p = p.parent) p.visible = true;
    this.markSceneDirty();
    this.needsRender = true;
    this.events.emit('tree', null);
  }

  /** 只显示这个对象（隔离） */
  isolate(id: number): void {
    const target = this.getObject(id);
    if (!target || !this.model) return;
    this.setAllVisible(true);
    for (const part of collectParts(this.model)) {
      if (!isAncestorOrSelf(target, part)) part.visible = false;
    }
    this.markSceneDirty();
    this.needsRender = true;
    this.events.emit('tree', null);
  }

  showAll(): void {
    this.setAllVisible(true);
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
        children: part ? [] : contentChildren(o).filter((c) => c.children.length > 0 || isRenderableMesh(c) || isLineObject(c)).map(build),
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
    forEachMesh(this.model, (m) => {
      meshes++;
      triangles += triangleCount(m.geometry);
    });
    forEachLine(this.model, (l) => {
      segments += segmentCount(l.geometry);
    });
    const size = this.modelBox(this.model).getSize(new THREE.Vector3());
    return { parts: collectParts(this.model).length, meshes, triangles, segments, size: [size.x, size.y, size.z] };
  }

  getObjectInfo(id: number): ObjectInfo | null {
    const o = this.getObject(id);
    if (!o || !this.model) return null;
    const path: string[] = [];
    for (let p = o.parent; p && p !== this.wrapper; p = p.parent) path.unshift(p.name);
    let triangles = 0;
    let segments = 0;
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
      size: [size.x, size.y, size.z],
      area: solid && triangles ? area : undefined,
      volume: solid && triangles ? Math.abs(volume) : undefined,
      materials: [...materials],
      properties: (o.userData.slProps as Record<string, string> | undefined) ?? {},
    };
  }

  // ───────────────────────── 截图 ─────────────────────────

  async screenshot(): Promise<Blob> {
    if (this.renderMode === 'pathtrace' && this.pathTracer) this.pathTracer.renderSample();
    else this.renderer.render(this.scene, this.camera);
    return this.captureCanvas();
  }

  /** 当前画面的小缩略图（JPEG data URL），用于「最近打开」 */
  thumbnail(width = 320): string {
    if (this.renderMode === 'pathtrace' && this.pathTracer) this.pathTracer.renderSample();
    else this.renderer.render(this.scene, this.camera);
    const src = this.renderer.domElement;
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = Math.max(1, Math.round((width * src.height) / src.width));
    const ctx = canvas.getContext('2d');
    if (!ctx) return '';
    ctx.fillStyle = this.theme.screenshotBackground;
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
    if (this.renderSettings.background === 'theme') {
      ctx.fillStyle = this.theme.screenshotBackground;
      ctx.fillRect(0, 0, canvas.width, canvas.height);
    }
    ctx.drawImage(src, 0, 0);
    return new Promise((resolve, reject) =>
      canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('toBlob failed'))), 'image/png'),
    );
  }

  // ───────────────────────── 内部：渲染循环、尺寸、拾取 ─────────────────────────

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

  /** 根据相机距离动态调整近/远裁剪面，放大到细节时也不会被切掉 */
  private updateClipping(): void {
    const dist = this.controls.distance;
    const r = this.radius;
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
    const moved = this.controls.update(delta);

    if (this.explodeAnim) {
      const { from, to, start, duration } = this.explodeAnim;
      const t = Math.min((now - start) / duration, 1);
      const eased = 1 - Math.pow(1 - t, 3);
      this.applyExplode(from + (to - from) * eased);
      if (t >= 1) this.explodeAnim = null;
    }

    if (this.renderMode === 'pathtrace' && this.pathTracer) {
      this.renderPathTraced(moved, now);
      return;
    }

    if (moved || this.needsRender) {
      this.updateClipping();
      if (this.measure.hasContent()) this.measure.update();
      this.renderer.render(this.scene, this.camera);
      this.measure.render(this.camera);
      this.needsRender = false;
    }
  };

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
    this.lastPointerType = e.pointerType;
    this.pointerDown = e.button === 0 && e.isPrimary ? { x: e.clientX, y: e.clientY } : null;
  };

  private readonly onPointerUp = (e: PointerEvent): void => {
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

    if (this.measure.tool) {
      const snap = this.snapAt(e, touch ? 2.2 : 1);
      if (!snap) return;
      const result = this.measure.addPoint(snap);
      this.events.emit('measurePending', this.measure.pendingCount);
      if (result) this.events.emit('measure', this.measure.list());
      this.needsRender = true;
      return;
    }
    this.select(this.pick(e));
  };

  /** 测量模式下：鼠标移动时显示吸附点（每帧最多算一次） */
  private readonly onPointerMove = (e: PointerEvent): void => {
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
    this.hoverPointer = null;
    if (this.measure.tool) {
      this.measure.setHover(null);
      this.needsRender = true;
    }
  };

  private readonly onDoubleClick = (e: MouseEvent): void => {
    // 触屏上浏览器也可能补发 dblclick，已经在 pointerup 里处理过了
    if (this.measure.tool || this.lastPointerType !== 'mouse') return;
    const id = this.pick(e);
    if (id !== null) this.fitObject(id);
    else this.fitAll();
  };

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
  private raycast(e: { clientX: number; clientY: number }, includeAnnotations: boolean, pxScale = 1): THREE.Intersection | null {
    if (!this.model) return null;
    const rect = this.renderer.domElement.getBoundingClientRect();
    const ndc = new THREE.Vector2(((e.clientX - rect.left) / rect.width) * 2 - 1, -((e.clientY - rect.top) / rect.height) * 2 + 1);
    this.raycaster.setFromCamera(ndc, this.camera);
    this.raycaster.firstHitOnly = true;
    const target = this.controls.getTarget(new THREE.Vector3());
    this.raycaster.params.Line = { threshold: this.worldPerPixel(target) * 5 * pxScale };
    const candidates: THREE.Object3D[] = [];
    forEachRenderable(
      this.model,
      (o) => {
        if (o.userData.slAnnotation === true && !includeAnnotations) return;
        if (isRenderableMesh(o) && !o.geometry.boundsTree) o.geometry.computeBoundsTree();
        candidates.push(o);
      },
      true,
    );
    const hits = this.raycaster.intersectObjects(candidates, false);
    return hits[0] ?? null;
  }

  /** 屏幕坐标 → 命中的零件 id */
  pick(e: { clientX: number; clientY: number }): number | null {
    const hit = this.raycast(e, true, this.lastPointerType === 'mouse' ? 1 : 2.2);
    if (!hit) return null;
    let o: THREE.Object3D | null = hit.object;
    while (o && !isPart(o) && o.parent && o.parent !== this.wrapper) o = o.parent;
    return o ? o.id : null;
  }

  /**
   * 测量取点：优先吸附到端点、中点，其次是边上的点，最后是面上的点。
   * 网格用特征边（和「着色 + 边线」显示的边一致），图纸用线段本身。
   */
  /** @param pxScale 吸附半径倍数（手指比鼠标粗，触屏用更大的半径） */
  private snapAt(e: { clientX: number; clientY: number }, pxScale = 1): SnapPoint | null {
    const hit = this.raycast(e, false, pxScale);
    if (!hit) return null;
    const obj = hit.object;
    const rect = this.renderer.domElement.getBoundingClientRect();
    const mouse = new THREE.Vector2(e.clientX - rect.left, e.clientY - rect.top);
    const anchorOf = (world: THREE.Vector3) => ({ object: obj, local: obj.worldToLocal(world.clone()) });
    const make = (world: THREE.Vector3, kind: SnapPoint['kind']): SnapPoint => ({ world, kind, anchor: anchorOf(world) });

    let a: THREE.Vector3 | null = null;
    let b: THREE.Vector3 | null = null;
    let onEdge: THREE.Vector3 | null = null;

    if (isLineObject(obj) && hit.index !== undefined) {
      const pos = obj.geometry.getAttribute('position');
      a = new THREE.Vector3().fromBufferAttribute(pos, hit.index).applyMatrix4(obj.matrixWorld);
      b = new THREE.Vector3().fromBufferAttribute(pos, Math.min(hit.index + 1, pos.count - 1)).applyMatrix4(obj.matrixWorld);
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
    this.clearModel();
    this.measure.dispose();
    this.pathTracer?.dispose();
    this.preview?.dispose();
    this.controls.dispose();
    Object.values(this.mats).forEach((m: THREE.Material) => m.dispose());
    this.envTexture.dispose();
    this.renderer.dispose();
    canvas.remove();
    this.events.clear();
  }
}
