import * as THREE from 'three';
import CameraControls from 'camera-controls';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import { acceleratedRaycast, computeBoundsTree, disposeBoundsTree } from 'three-mesh-bvh';
import { Emitter } from './emitter';
import { ExplodeController } from './explode';
import {
  boxOf,
  collectParts,
  contentChildren,
  disposeObject,
  forEachMesh,
  isAncestorOrSelf,
  isInternal,
  isPart,
  isRenderableMesh,
  normalizeModel,
  triangleCount,
} from './model';
import type {
  DisplayMode,
  ExplodeMode,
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

export const DEFAULT_VIEWER_THEME: ViewerTheme = {
  edgeOnSurface: '#1c2230',
  lineOnBackground: '#2a3346',
  hiddenLineFill: '#f4f6f9',
  selection: '#ff8a1f',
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
  private readonly envTexture: THREE.Texture;
  private readonly mats = createModeMaterials();
  private readonly xrayCache = new Map<THREE.Material, THREE.Material>();
  private readonly edgesCache = new Map<THREE.BufferGeometry, THREE.EdgesGeometry>();
  private readonly explode = new ExplodeController();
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

    const pmrem = new THREE.PMREMGenerator(this.renderer);
    this.envTexture = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
    pmrem.dispose();
    this.scene.environment = this.envTexture;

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
    canvas.addEventListener('dblclick', this.onDoubleClick);

    this.raf = requestAnimationFrame(this.loop);
  }

  // ───────────────────────── 模型 ─────────────────────────

  setModel(root: THREE.Object3D, info: ModelInfo): void {
    this.clearModel();
    const model = normalizeModel(root, info.name);
    if (!model.name) model.name = info.name;
    this.model = model;
    this.info = info;
    this.wrapper.rotation.set(info.upAxis === 'Z' ? -Math.PI / 2 : 0, 0, 0);
    this.wrapper.add(model);
    this.wrapper.updateMatrixWorld(true);

    forEachMesh(model, (mesh) => this.applyMaterials(mesh, false));

    const sphere = boxOf(model).getBoundingSphere(new THREE.Sphere());
    this.radius = Math.max(sphere.radius, 1e-6);
    this.orthoHeight = this.radius * 2.5;
    this.controls.maxDistance = this.radius * 60;
    this.updateOrthoFrustum();
    this.setView('iso', false);

    this.events.emit('model', info);
    this.events.emit('tree', null);
    this.events.emit('explode', 0);
    this.needsRender = true;
  }

  clearModel(): void {
    if (!this.model) return;
    this.explode.reset();
    this.explodeAnim = null;
    this.explodeFactor = 0;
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
    if (factor > 0) this.applyExplode(factor);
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
    this.scene.environmentIntensity = theme.environmentIntensity;
    this.needsRender = true;
  }

  private refreshMaterials(): void {
    if (!this.model) return;
    const selected = this.selectedId !== null ? this.model.getObjectById(this.selectedId) ?? null : null;
    forEachMesh(this.model, (mesh) => this.applyMaterials(mesh, selected !== null && isAncestorOrSelf(selected, mesh)));
    this.needsRender = true;
  }

  private applyMaterials(mesh: THREE.Mesh, selected: boolean): void {
    const orig = mesh.userData.slOrig as THREE.Material | THREE.Material[];
    const pick = (m: THREE.Material) => this.materialFor(m, selected);
    mesh.material = Array.isArray(orig) ? orig.map(pick) : pick(orig);

    const mode = this.displayMode;
    const needEdges = mode === 'shadedEdges' || mode === 'hiddenLine' || mode === 'xray';
    let edges = mesh.userData.slEdges as THREE.LineSegments | undefined;
    if (needEdges) {
      edges ??= this.createEdges(mesh);
      edges.visible = true;
      edges.material =
        mode === 'shadedEdges'
          ? this.mats.edgeSurface
          : selected
            ? this.mats.edgeSelected
            : mode === 'hiddenLine'
              ? this.mats.edgeLine
              : this.mats.edgeXray;
    } else if (edges) {
      edges.visible = false;
    }
  }

  private materialFor(m: THREE.Material, selected: boolean): THREE.Material {
    switch (this.displayMode) {
      case 'shaded':
      case 'shadedEdges':
        return selected ? this.mats.selected : m;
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
      });
      this.xrayCache.set(m, x);
    }
    return x;
  }

  private createEdges(mesh: THREE.Mesh): THREE.LineSegments {
    let geometry = this.edgesCache.get(mesh.geometry);
    if (!geometry) {
      geometry = new THREE.EdgesGeometry(mesh.geometry, EDGE_THRESHOLD_DEG);
      this.edgesCache.set(mesh.geometry, geometry);
    }
    const lines = new THREE.LineSegments(geometry, this.mats.edgeSurface);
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
    this.needsRender = true;
    this.events.emit('explode', factor);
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
    this.needsRender = true;
    this.events.emit('tree', null);
  }

  showAll(): void {
    this.setAllVisible(true);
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
        children: part ? [] : contentChildren(o).filter((c) => c.children.length > 0 || isRenderableMesh(c)).map(build),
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
    forEachMesh(this.model, (m) => {
      meshes++;
      triangles += triangleCount(m.geometry);
    });
    const size = this.modelBox(this.model).getSize(new THREE.Vector3());
    return { parts: collectParts(this.model).length, meshes, triangles, size: [size.x, size.y, size.z] };
  }

  getObjectInfo(id: number): ObjectInfo | null {
    const o = this.getObject(id);
    if (!o || !this.model) return null;
    const path: string[] = [];
    for (let p = o.parent; p && p !== this.wrapper; p = p.parent) path.unshift(p.name);
    let triangles = 0;
    const materials = new Set<string>();
    forEachMesh(o, (m) => {
      triangles += triangleCount(m.geometry);
      const orig = m.userData.slOrig as THREE.Material | THREE.Material[];
      for (const mat of Array.isArray(orig) ? orig : [orig]) if (mat.name) materials.add(mat.name);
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
      size: [size.x, size.y, size.z],
      materials: [...materials],
      properties: (o.userData.slProps as Record<string, string> | undefined) ?? {},
    };
  }

  // ───────────────────────── 截图 ─────────────────────────

  async screenshot(): Promise<Blob> {
    this.renderer.render(this.scene, this.camera);
    const src = this.renderer.domElement;
    const canvas = document.createElement('canvas');
    canvas.width = src.width;
    canvas.height = src.height;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Canvas 2D context unavailable');
    ctx.fillStyle = this.theme.screenshotBackground;
    ctx.fillRect(0, 0, canvas.width, canvas.height);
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

    if (moved || this.needsRender) {
      this.updateClipping();
      this.renderer.render(this.scene, this.camera);
      this.needsRender = false;
    }
  };

  private readonly onPointerDown = (e: PointerEvent): void => {
    this.pointerDown = e.button === 0 ? { x: e.clientX, y: e.clientY } : null;
  };

  private readonly onPointerUp = (e: PointerEvent): void => {
    const down = this.pointerDown;
    this.pointerDown = null;
    if (!down || e.button !== 0) return;
    // 拖动旋转不算点击
    if (Math.hypot(e.clientX - down.x, e.clientY - down.y) > 4) return;
    this.select(this.pick(e));
  };

  private readonly onDoubleClick = (e: MouseEvent): void => {
    const id = this.pick(e);
    if (id !== null) this.fitObject(id);
    else this.fitAll();
  };

  /** 屏幕坐标 → 命中的零件 id */
  pick(e: { clientX: number; clientY: number }): number | null {
    if (!this.model) return null;
    const rect = this.renderer.domElement.getBoundingClientRect();
    const ndc = new THREE.Vector2(
      ((e.clientX - rect.left) / rect.width) * 2 - 1,
      -((e.clientY - rect.top) / rect.height) * 2 + 1,
    );
    this.raycaster.setFromCamera(ndc, this.camera);
    this.raycaster.firstHitOnly = true;
    const candidates: THREE.Mesh[] = [];
    forEachMesh(
      this.model,
      (m) => {
        if (!m.geometry.boundsTree) m.geometry.computeBoundsTree();
        candidates.push(m);
      },
      true,
    );
    const hits = this.raycaster.intersectObjects(candidates, false);
    if (!hits.length) return null;
    let o: THREE.Object3D | null = hits[0].object;
    while (o && !isPart(o) && o.parent && o.parent !== this.wrapper) o = o.parent;
    return o ? o.id : null;
  }

  dispose(): void {
    this.disposed = true;
    cancelAnimationFrame(this.raf);
    this.resizeObserver.disconnect();
    const canvas = this.renderer.domElement;
    canvas.removeEventListener('pointerdown', this.onPointerDown);
    canvas.removeEventListener('pointerup', this.onPointerUp);
    canvas.removeEventListener('dblclick', this.onDoubleClick);
    this.clearModel();
    this.controls.dispose();
    Object.values(this.mats).forEach((m: THREE.Material) => m.dispose());
    this.envTexture.dispose();
    this.renderer.dispose();
    canvas.remove();
    this.events.clear();
  }
}
