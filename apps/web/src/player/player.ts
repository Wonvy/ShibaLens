/**
 * 独立展示页面查看器（打包进导出的单文件 HTML）：
 * - 完整保留设计师当前的显示风格（含说明书视图）、真实正交/透视、环境光、爆炸图、视角书签
 * - 支持 ViewCube（点面/棱/角切正交视图）、爆炸滑块与自动拆装演示、截图（复制/保存 PNG）
 * - 支持三维锚点标注、分步导览、互动新手引导、客户修改后导出 PDF 图文说明 / 带标注 HTML / Markdown
 */
import * as THREE from 'three';
import CameraControls from 'camera-controls';
import { gunzipSync } from 'fflate';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { createEnvironment } from '../../../../packages/core/src/environments';
import { ExplodeController } from '../../../../packages/core/src/explode';
import { collectParts } from '../../../../packages/core/src/model';
import { ViewCube } from '../../../../packages/core/src/viewcube';
import type { CameraState, DisplayMode, ExplodeMode, IllustrationSettings, Projection } from '../../../../packages/core/src/types';
import { PlayerDisplayController } from './displayStyle';
import { annotationsToMarkdown, buildAnnotationReportPdf, buildUpdatedHtml } from './pdfExport';
import type { PlayerAnnotation, PlayerConfig, PlayerLabel } from './types';
import css from './player.css?inline';

CameraControls.install({
  THREE: {
    Vector2: THREE.Vector2,
    Vector3: THREE.Vector3,
    Vector4: THREE.Vector4,
    Quaternion: THREE.Quaternion,
    Matrix4: THREE.Matrix4,
    Spherical: THREE.Spherical,
    Box3: THREE.Box3,
    Sphere: THREE.Sphere,
    Raycaster: THREE.Raycaster,
  },
});

const VIEWS = { iso: [1, 0.8, 1], front: [0, 0, 1], top: [0, 1, 0], right: [1, 0, 0] } as const;

const ICONS: Record<string, string> = {
  cube: '<path d="M12 3 4 7.5v9L12 21l8-4.5v-9L12 3Z"/><path d="M4 7.5 12 12l8-4.5M12 12v9"/>',
  fit: '<path d="M4 9V5a1 1 0 0 1 1-1h4M15 4h4a1 1 0 0 1 1 1v4M20 15v4a1 1 0 0 1-1 1h-4M9 20H5a1 1 0 0 1-1-1v-4"/>',
  explode: '<path d="M12 3v5M12 16v5M3 12h5M16 12h5M6 6l3 3M15 15l3 3M18 6l-3 3M9 15l-3 3"/>',
  style: '<circle cx="12" cy="12" r="8"/><path d="M12 4a8 8 0 0 0 0 16Z" fill="currentColor" opacity=".3"/>',
  camera: '<path d="M4 8a2 2 0 0 1 2-2h2l2-2h4l2 2h2a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2Z"/><circle cx="12" cy="13" r="3.5"/>',
  pin: '<path d="M12 21s6-5.2 6-10.5a6 6 0 1 0-12 0C6 15.8 12 21 12 21Z"/><circle cx="12" cy="10.5" r="2.2"/>',
  crop: '<path d="M6 2v14a2 2 0 0 0 2 2h14"/><path d="M18 22V8a2 2 0 0 0-2-2H2"/>',
  download: '<path d="M12 3v12M7 10l5 5 5-5M5 20h14"/>',
  collapse: '<path d="M9 6l6 6-6 6"/>',
  parts: '<path d="M4 6h16M4 12h16M4 18h10"/>',
  help: '<circle cx="12" cy="12" r="9"/><path d="M9.5 9.5a2.5 2.5 0 1 1 3.7 2.2c-.8.4-1.2 1-1.2 1.8v.5"/><circle cx="12" cy="17.2" r=".7" fill="currentColor"/>',
  fullscreen: '<path d="M8 3H5a2 2 0 0 0-2 2v3M21 8V5a2 2 0 0 0-2-2h-3M3 16v3a2 2 0 0 0 2 2h3M16 21h3a2 2 0 0 0 2-2v-3"/>',
  home: '<path d="M3 10.5 12 3l9 7.5V20a1 1 0 0 1-1 1h-5v-6H9v6H4a1 1 0 0 1-1-1Z"/>',
  play: '<polygon points="7,5 19,12 7,19" fill="currentColor"/>',
  pause: '<rect x="6" y="5" width="4" height="14" fill="currentColor"/><rect x="14" y="5" width="4" height="14" fill="currentColor"/>',
  prev: '<path d="M15 6 9 12l6 6"/>',
  next: '<path d="M9 6l6 6-6 6"/>',
  eye: '<path d="M2 12s3.5-6 10-6 10 6 10 6-3.5 6-10 6-10-6-10-6Z"/><circle cx="12" cy="12" r="2.5"/>',
  hide: '<path d="M3 3l18 18M10.6 10.6a2.5 2.5 0 0 0 3.5 3.5M9.9 5.2A10.6 10.6 0 0 1 12 5c6.5 0 10 7 10 7a17 17 0 0 1-3.2 4.3M6.6 6.6C4 8.3 2 12 2 12s3.5 7 10 7c1.6 0 3-.4 4.3-1"/>',
  trash: '<path d="M4 7h16M9 7V4h6v3M7 7l1 13h8l1-13"/>',
  edit: '<path d="M15 4l5 5L8 21H3v-5L15 4Z"/>',
  close: '<path d="M6 6l12 12M18 6 6 18"/>',
  reset: '<path d="M3 12a9 9 0 1 0 3-6.7L3 8"/><path d="M3 3v5h5"/>',
};

const svg = (name: string, size = 17) =>
  `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICONS[name] ?? ''}</svg>`;

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className = '', html = ''): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (className) e.className = className;
  if (html) e.innerHTML = html;
  return e;
}

function nearestAngle(current: number, target: number): number {
  const twoPi = Math.PI * 2;
  let d = (((target - current) % twoPi) + twoPi) % twoPi;
  if (d > Math.PI) d -= twoPi;
  return current + d;
}

function readStorage(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function writeStorage(key: string, val: string): void {
  try {
    localStorage.setItem(key, val);
  } catch {
    /* file:// 下部分浏览器禁用 localStorage */
  }
}

function downloadBlob(filename: string, blob: Blob): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}

function readModelBase64(): string {
  return document.getElementById('sl-model')?.textContent?.trim() ?? '';
}

async function decodeModel(b64: string, onDecompress?: () => void): Promise<ArrayBuffer> {
  const res = await fetch(`data:application/octet-stream;base64,${b64}`);
  const buf = await res.arrayBuffer();
  const raw = new Uint8Array(buf);
  if (raw.length >= 2 && raw[0] === 0x1f && raw[1] === 0x8b) {
    onDecompress?.();
    await new Promise<void>((r) => requestAnimationFrame(() => r()));
    const unzipped = gunzipSync(raw);
    return unzipped.buffer.slice(unzipped.byteOffset, unzipped.byteOffset + unzipped.byteLength);
  }
  return buf;
}

function partNameOf(mesh: THREE.Object3D, stopAt: THREE.Object3D): string {
  let o: THREE.Object3D | null = mesh;
  while (o && o !== stopAt) {
    const n = o.userData?.name || o.name;
    if (n) return String(n);
    o = o.parent;
  }
  return '';
}

function partRootOf(mesh: THREE.Object3D, stopAt: THREE.Object3D): THREE.Object3D {
  let o: THREE.Object3D | null = mesh;
  while (o && o !== stopAt) {
    if (o.userData?.slPart === true) return o;
    o = o.parent;
  }
  return mesh;
}

function start(): void {
  const config = JSON.parse(document.getElementById('sl-config')?.textContent ?? '{}') as PlayerConfig;
  const L = (k: PlayerLabel) => config.labels?.[k] ?? k;
  const features = {
    explode: config.features?.explode !== false,
    viewCube: config.features?.viewCube !== false,
    screenshot: config.features?.screenshot !== false,
    annotations: config.features?.annotations !== false,
    partsList: config.features?.partsList !== false,
    guide: config.features?.guide !== false,
  };

  const style = document.createElement('style');
  style.textContent = css;
  document.head.appendChild(style);
  document.title = config.name || 'ShibaLens';

  const b64Model = readModelBase64();
  const storageKey = `sl.pins.${config.name || 'model'}.${b64Model.length}`;
  const touch = matchMedia('(pointer: coarse)').matches;

  // ── 根容器与主题
  const baseTheme: 'light' | 'dark' = config.theme ?? (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');
  let displayMode: DisplayMode = config.displayMode ?? 'shaded';
  const illustration: IllustrationSettings = {
    fill: config.illustration?.fill ?? 'shaded',
    lineWidth: config.illustration?.lineWidth ?? 1.5,
    tangentEdges: config.illustration?.tangentEdges ?? true,
    simplify: config.illustration?.simplify ?? 'auto',
  };

  const root = el('div', 'sl-root');
  const syncThemeAttr = () => {
    root.dataset.theme = displayMode === 'illustration' ? 'illustration' : baseTheme;
  };
  syncThemeAttr();

  const viewport = el('div', 'sl-viewport');
  const pinsLayer = el('div', 'sl-pins');
  const titleBox = el('div', 'sl-title');
  const titleB = el('b');
  titleB.textContent = config.name || 'ShibaLens';
  const titleSpan = el('span');
  titleSpan.textContent = config.subtitle || L('madeWith');
  titleBox.append(titleB, titleSpan);

  // 选中的零件快捷条
  const pickedBar = el('div', 'sl-picked');
  const pickedName = el('span', 'sl-picked-name');
  const pickedFocusBtn = el('button', 'sl-pill-btn', L('focusPart'));
  pickedFocusBtn.type = 'button';
  const pickedHideBtn = el('button', 'sl-pill-btn', L('hidePart'));
  pickedHideBtn.type = 'button';
  const pickedPinBtn = el('button', 'sl-pill-btn', L('pinPart'));
  pickedPinBtn.type = 'button';
  if (!features.annotations) pickedPinBtn.style.display = 'none';
  pickedBar.append(pickedName, pickedFocusBtn, pickedHideBtn, pickedPinBtn);

  // 顶部动作提示条（放置标注 / 恢复隐藏零件）
  const banner = el('div', 'sl-banner');
  banner.style.display = 'none';

  // 左下角投影状态按钮
  const statusBar = el('div', 'sl-status');
  const projChip = el('button', 'sl-proj-chip');
  projChip.type = 'button';
  statusBar.append(projChip);

  const toolbar = el('div', 'sl-toolbar');
  const toastEl = el('div', 'sl-toast');
  const loading = el('div', 'sl-loading', '<div class="sl-spinner"></div><span></span>');
  (loading.lastChild as HTMLElement).textContent = L('loading');

  root.append(viewport, pinsLayer, titleBox, pickedBar, banner, statusBar, toolbar, toastEl, loading);
  document.body.appendChild(root);

  let toastTimer = 0;
  const showToast = (msg: string) => {
    toastEl.textContent = msg;
    toastEl.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = window.setTimeout(() => toastEl.classList.remove('show'), 2600);
  };

  // ── 3D 场景与双相机
  const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, preserveDrawingBuffer: true });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
  renderer.toneMapping = THREE.NeutralToneMapping;
  const canvas = renderer.domElement;
  const maskBackdrop = el('div', 'sl-mask-backdrop');
  maskBackdrop.style.display = 'none';
  const marquee = el('div', 'sl-marquee');
  marquee.style.display = 'none';
  viewport.append(canvas);
  root.append(maskBackdrop, marquee);

  const scene = new THREE.Scene();
  scene.environment = createEnvironment(config.environment ?? 'neutral');
  scene.environmentIntensity = config.environmentIntensity ?? 0.85;

  const perspCam = new THREE.PerspectiveCamera(40, 1, 0.01, 1000);
  const orthoCam = new THREE.OrthographicCamera(-1, 1, 1, -1, -100, 100);
  let projection: Projection = 'perspective';
  let orthoHeight = 2;
  let radius = 1;

  const headlight = new THREE.DirectionalLight(0xffffff, 1.4);
  headlight.position.set(0.4, 0.6, 0);
  headlight.target.position.set(0, 0, -1);
  perspCam.add(headlight, headlight.target);
  scene.add(perspCam, orthoCam);

  const activeCamera = (): THREE.PerspectiveCamera | THREE.OrthographicCamera => (projection === 'perspective' ? perspCam : orthoCam);

  const controls = new CameraControls(perspCam, canvas);
  controls.dollyToCursor = !touch;
  controls.smoothTime = 0.12;
  controls.draggingSmoothTime = 0.04;
  controls.mouseButtons.right = CameraControls.ACTION.TRUCK;
  controls.mouseButtons.middle = CameraControls.ACTION.ROTATE;
  controls.touches.one = CameraControls.ACTION.TOUCH_ROTATE;
  controls.touches.two = CameraControls.ACTION.TOUCH_DOLLY_TRUCK;
  controls.touches.three = CameraControls.ACTION.TOUCH_TRUCK;
  if (touch) {
    controls.azimuthRotateSpeed = 1.15;
    controls.polarRotateSpeed = 1.15;
  }

  let needsRender = true;
  let userInteracted = false;
  let modelReady = false;
  let resizeFitRaf = 0;
  controls.addEventListener('update', () => (needsRender = true));
  controls.addEventListener('controlstart', () => {
    userInteracted = true;
  });

  const updateOrthoFrustum = () => {
    const w = Math.max(1, viewport.clientWidth);
    const h = Math.max(1, viewport.clientHeight);
    const half = orthoHeight / 2;
    const halfW = half * (w / h);
    orthoCam.left = -halfW;
    orthoCam.right = halfW;
    orthoCam.top = half;
    orthoCam.bottom = -half;
    orthoCam.near = -Math.max(radius * 20, 100);
    orthoCam.far = Math.max(radius * 60, 1000);
    orthoCam.updateProjectionMatrix();
  };

  const syncProjUi = () => {
    projChip.textContent = projection === 'orthographic' ? L('orthographic') : L('perspective');
  };
  syncProjUi();

  const setProjection = (next: Projection) => {
    if (next === projection) return;
    const target = controls.getTarget(new THREE.Vector3());
    const position = controls.getPosition(new THREE.Vector3());
    const fovRad = THREE.MathUtils.degToRad(perspCam.fov);
    const dir = position.clone().sub(target);
    if (dir.lengthSq() < 1e-12) dir.set(1, 0.8, 1);
    dir.normalize();

    if (next === 'orthographic') {
      const dist = Math.max(position.distanceTo(target), radius * 0.1);
      orthoHeight = 2 * dist * Math.tan(fovRad / 2);
      orthoCam.zoom = 1;
      orthoCam.up.copy(perspCam.up);
      projection = 'orthographic';
      updateOrthoFrustum();
      orthoCam.add(headlight, headlight.target);
      controls.camera = orthoCam;
      controls.mouseButtons.wheel = CameraControls.ACTION.ZOOM;
      controls.touches.two = CameraControls.ACTION.TOUCH_ZOOM_TRUCK;
      controls.touches.three = CameraControls.ACTION.TOUCH_TRUCK;
      const safeDist = Math.max(dist, radius * 4);
      const p = target.clone().addScaledVector(dir, safeDist);
      void controls.setLookAt(p.x, p.y, p.z, target.x, target.y, target.z, false);
    } else {
      const visibleH = orthoHeight / Math.max(orthoCam.zoom, 1e-4);
      const dist = visibleH / 2 / Math.tan(fovRad / 2);
      perspCam.up.copy(orthoCam.up);
      projection = 'perspective';
      perspCam.add(headlight, headlight.target);
      controls.camera = perspCam;
      controls.mouseButtons.wheel = CameraControls.ACTION.DOLLY;
      controls.touches.two = CameraControls.ACTION.TOUCH_DOLLY_TRUCK;
      controls.touches.three = CameraControls.ACTION.TOUCH_TRUCK;
      const p = target.clone().addScaledVector(dir, Math.max(dist, radius * 0.05));
      void controls.setLookAt(p.x, p.y, p.z, target.x, target.y, target.z, false);
    }
    syncProjUi();
    needsRender = true;
  };

  projChip.addEventListener('click', () => setProjection(projection === 'perspective' ? 'orthographic' : 'perspective'));

  const getCameraState = (): CameraState => {
    const p = controls.getPosition(new THREE.Vector3());
    const t = controls.getTarget(new THREE.Vector3());
    const state: CameraState = { position: [p.x, p.y, p.z], target: [t.x, t.y, t.z], projection };
    if (projection === 'orthographic') {
      state.zoom = orthoCam.zoom;
      state.orthoHeight = orthoHeight;
    }
    return state;
  };

  const applyCameraState = (state: CameraState, animate = true) => {
    if (state.projection !== projection) setProjection(state.projection);
    if (state.projection === 'orthographic' && state.orthoHeight && state.zoom) {
      orthoHeight = state.orthoHeight;
      updateOrthoFrustum();
      void controls.zoomTo(state.zoom, animate);
    }
    const [px, py, pz] = state.position;
    const [tx, ty, tz] = state.target;
    void controls.setLookAt(px, py, pz, tx, ty, tz, animate);
    needsRender = true;
  };

  const lookFrom = (d: THREE.Vector3, animate = true) => {
    const dir = d.clone().normalize();
    const azimuth = Math.hypot(dir.x, dir.z) < 1e-6 ? 0 : Math.atan2(dir.x, dir.z);
    const polar = Math.acos(THREE.MathUtils.clamp(dir.y, -1, 1));
    void controls.rotateTo(nearestAngle(controls.azimuthAngle, azimuth), polar, animate);
  };

  let viewCube: ViewCube | null = null;

  const resize = () => {
    const w = Math.max(1, viewport.clientWidth);
    const h = Math.max(1, viewport.clientHeight);
    renderer.setSize(w, h, false);
    perspCam.aspect = w / h;
    perspCam.updateProjectionMatrix();
    updateOrthoFrustum();
    viewCube?.setSize(w <= 760 ? 74 : touch ? 84 : 104);
    needsRender = true;
    if (modelReady && !userInteracted && !resizeFitRaf) {
      resizeFitRaf = requestAnimationFrame(() => {
        resizeFitRaf = 0;
        if (modelReady && !userInteracted) fitBox(visibleBox(), false, visibleCorners());
      });
    }
  };
  new ResizeObserver(resize).observe(viewport);
  window.addEventListener('orientationchange', () => setTimeout(resize, 120));
  resize();

  // ── 模型、显示风格、爆炸
  const model = new THREE.Group();
  scene.add(model);
  const displayStyle = new PlayerDisplayController();
  const explodeCtrl = new ExplodeController();
  const axesQ = new THREE.Quaternion();
  if (config.axesQuaternion) axesQ.fromArray(config.axesQuaternion);

  let modelRoot: THREE.Object3D = model;
  let explodeMode: ExplodeMode = config.explodeMode ?? 'hierarchical';
  let explodeFactor = 0;
  let meshes: THREE.Mesh[] = [];
  let selected: THREE.Mesh | null = null;
  const hiddenRoots = new Set<THREE.Object3D>();

  const boxCorners = (box: THREE.Box3, out: THREE.Vector3[] = []): THREE.Vector3[] => {
    for (let i = 0; i < 8; i++) {
      out.push(new THREE.Vector3(i & 1 ? box.max.x : box.min.x, i & 2 ? box.max.y : box.min.y, i & 4 ? box.max.z : box.min.z));
    }
    return out;
  };

  const visibleBox = () => {
    const box = new THREE.Box3();
    for (const m of meshes) {
      let vis = m.visible;
      for (let p = m.parent; p && vis; p = p.parent) if (!p.visible) vis = false;
      if (vis) box.expandByObject(m);
    }
    return box.isEmpty() ? new THREE.Box3().setFromObject(model) : box;
  };

  const visibleCorners = (): THREE.Vector3[] => {
    const pts: THREE.Vector3[] = [];
    const tmp = new THREE.Box3();
    for (const m of meshes) {
      let vis = m.visible;
      for (let p = m.parent; p && vis; p = p.parent) if (!p.visible) vis = false;
      if (!vis) continue;
      tmp.setFromObject(m);
      if (!tmp.isEmpty()) boxCorners(tmp, pts);
    }
    return pts.length ? pts : boxCorners(visibleBox());
  };

  /**
   * 按当前相机朝向精确投影包围角点，让产品尽量填满顶部与底部 HUD 之间的可视区域，
   * 兼顾桌面横屏与手机竖屏，开屏即处于最清晰的最大化构图。
   */
  const fitBox = (box: THREE.Box3, animate = true, corners?: THREE.Vector3[], viewDir?: THREE.Vector3) => {
    if (box.isEmpty()) return;
    const pts = corners?.length ? corners : boxCorners(box);
    const curTarget = controls.getTarget(new THREE.Vector3());
    const curPos = controls.getPosition(new THREE.Vector3());
    const dir = (viewDir ? viewDir.clone() : curPos.sub(curTarget));
    if (dir.lengthSq() < 1e-12) dir.set(...VIEWS.iso);
    dir.normalize();

    const upHint = activeCamera().up;
    const right = new THREE.Vector3().crossVectors(upHint, dir);
    if (right.lengthSq() < 1e-8) {
      const az = controls.azimuthAngle;
      right.set(Math.cos(az), 0, -Math.sin(az));
    }
    right.normalize();
    const up = new THREE.Vector3().crossVectors(dir, right).normalize();

    let minR = Infinity;
    let maxR = -Infinity;
    let minU = Infinity;
    let maxU = -Infinity;
    let minD = Infinity;
    let maxD = -Infinity;
    for (const p of pts) {
      const r = p.dot(right);
      const u = p.dot(up);
      const d = p.dot(dir);
      if (r < minR) minR = r;
      if (r > maxR) maxR = r;
      if (u < minU) minU = u;
      if (u > maxU) maxU = u;
      if (d < minD) minD = d;
      if (d > maxD) maxD = d;
    }

    const center = new THREE.Vector3()
      .addScaledVector(right, (minR + maxR) * 0.5)
      .addScaledVector(up, (minU + maxU) * 0.5)
      .addScaledVector(dir, (minD + maxD) * 0.5);

    const w = Math.max(1, viewport.clientWidth);
    const h = Math.max(1, viewport.clientHeight);
    const aspect = w / h;
    const mobile = w <= 760;
    const topHud = mobile ? 52 : 64;
    const bottomHud = mobile ? 124 : 68;
    const sideHud = mobile ? 14 : 24;
    const availW = Math.max(w * 0.65, w - sideHud * 2);
    const availH = Math.max(h * 0.55, h - topHud - bottomHud);
    const fillW = (availW / w) * 0.92;
    const fillH = (availH / h) * 0.92;
    const vShiftPx = (bottomHud - topHud) * 0.5;

    if (projection === 'perspective') {
      const tanV = Math.tan(THREE.MathUtils.degToRad(perspCam.fov) * 0.5);
      const tanH = tanV * aspect;
      const tmp = new THREE.Vector3();
      let dist = Math.max(radius * 0.2, (maxD - minD) * 0.55);
      for (const p of pts) {
        tmp.subVectors(p, center);
        const rx = Math.abs(tmp.dot(right));
        const uy = Math.abs(tmp.dot(up));
        const dz = tmp.dot(dir);
        dist = Math.max(dist, rx / (tanH * fillW) + dz, uy / (tanV * fillH) + dz);
      }
      const worldShift = (vShiftPx / h) * (2 * dist * tanV);
      const aim = center.clone().addScaledVector(up, -worldShift);
      void controls.setLookAt(aim.x + dir.x * dist, aim.y + dir.y * dist, aim.z + dir.z * dist, aim.x, aim.y, aim.z, animate);
    } else {
      const spanW = Math.max(maxR - minR, 1e-4);
      const spanH = Math.max(maxU - minU, 1e-4);
      const neededH = Math.max(spanH / fillH, spanW / (aspect * fillW), radius * 0.05);
      const targetZoom = orthoHeight / neededH;
      const worldShift = (vShiftPx / h) * neededH;
      const aim = center.clone().addScaledVector(up, -worldShift);
      const safeDist = Math.max(controls.distance, radius * 4);
      void controls.setLookAt(
        aim.x + dir.x * safeDist,
        aim.y + dir.y * safeDist,
        aim.z + dir.z * safeDist,
        aim.x,
        aim.y,
        aim.z,
        animate,
      );
      void controls.zoomTo(targetZoom, animate);
    }
    needsRender = true;
  };

  const refreshMaterials = () => {
    syncThemeAttr();
    displayStyle.apply(model, displayMode, illustration, baseTheme, selected, renderer);
    syncViewCubeTheme();
    needsRender = true;
  };

  // ── ViewCube
  const vcWrap = el('div', 'sl-viewcube');
  const vcHost = el('div');
  const vcHome = el('button', 'sl-vc-home', svg('home', 13));
  vcHome.type = 'button';
  vcHome.title = L('vcHome');
  vcHome.setAttribute('aria-label', L('vcHome'));
  const syncViewCubeTheme = () => {
    if (!viewCube) return;
    const darkUi = baseTheme === 'dark' && displayMode !== 'illustration';
    viewCube.setColors(
      darkUi
        ? { face: '#2b303a', edge: '#60697a', text: '#e7eaf0', hover: '#6b97ff' }
        : { face: '#f7f8fa', edge: '#9aa3b5', text: '#2a3346', hover: '#2f6bff' },
    );
  };
  if (features.viewCube) {
    vcWrap.append(vcHost, vcHome);
    root.appendChild(vcWrap);
    viewCube = new ViewCube(
      {
        camera: activeCamera,
        lookFrom: (d) => {
          setProjection('orthographic');
          lookFrom(d);
        },
        orbit: (az, polar) => void controls.rotate(az, polar, false),
      },
      viewport.clientWidth <= 760 ? 74 : touch ? 84 : 104,
    );
    vcHost.appendChild(viewCube.element);
    viewCube.setLabels({
      front: L('vcFront'),
      back: L('vcBack'),
      left: L('vcLeft'),
      right: L('vcRight'),
      top: L('vcTop'),
      bottom: L('vcBottom'),
    });
    viewCube.setAxesRotation(axesQ);
    syncViewCubeTheme();
  }

  // ── 状态管理：批注、工具栏弹窗、抽屉、导览、新手引导
  let annotations: PlayerAnnotation[] = (() => {
    const raw = readStorage(storageKey);
    if (raw) {
      try {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) return parsed as PlayerAnnotation[];
      } catch {
        /* 忽略损坏数据 */
      }
    }
    return [...(config.annotations ?? [])];
  })();
  const saveAnnotations = () => {
    try {
      localStorage.setItem(storageKey, JSON.stringify(annotations));
    } catch {
      // 缩略图较多触发配额上限时，降级保存不含缩略图的标注元数据，内存里仍保留缩略图供导出
      writeStorage(
        storageKey,
        JSON.stringify(annotations.map(({ thumbnail: _t, ...rest }) => rest)),
      );
    }
  };

  let activePinId: string | null = null;
  let placing = false;
  let boxDrag: { id: number; sx: number; sy: number; cx: number; cy: number } | null = null;
  let explodePlaying = false;
  let tourIndex = 0;
  let tourPlaying = false;
  let tourTimer = 0;

  const cropThumbnailFromRect = (rect: { x: number; y: number; w: number; h: number }): string => {
    renderNow();
    const vw = Math.max(1, viewport.clientWidth);
    const vh = Math.max(1, viewport.clientHeight);
    const dprX = canvas.width / vw;
    const dprY = canvas.height / vh;
    const sx = Math.max(0, Math.round(rect.x * dprX));
    const sy = Math.max(0, Math.round(rect.y * dprY));
    const sw = Math.max(8, Math.min(canvas.width - sx, Math.round(rect.w * dprX)));
    const sh = Math.max(8, Math.min(canvas.height - sy, Math.round(rect.h * dprY)));
    const scale = Math.min(1, 360 / Math.max(sw, sh));
    const tw = Math.max(48, Math.round(sw * scale));
    const th = Math.max(48, Math.round(sh * scale));
    const out = document.createElement('canvas');
    out.width = tw;
    out.height = th;
    const ctx = out.getContext('2d')!;
    const bg = getComputedStyle(root).getPropertyValue('--shot-bg').trim() || (displayMode === 'illustration' ? '#ffffff' : '#edf0f5');
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, tw, th);
    ctx.drawImage(canvas, sx, sy, sw, sh, 0, 0, tw, th);
    return out.toDataURL('image/jpeg', 0.82);
  };

  const clampCssRect = (x: number, y: number, w: number, h: number) => {
    const vw = Math.max(1, viewport.clientWidth);
    const vh = Math.max(1, viewport.clientHeight);
    const cx = Math.max(0, Math.min(vw - 16, x));
    const cy = Math.max(0, Math.min(vh - 16, y));
    return {
      x: cx,
      y: cy,
      w: Math.max(16, Math.min(vw - cx, w)),
      h: Math.max(16, Math.min(vh - cy, h)),
      vw,
      vh,
    };
  };

  const normBox = (r: { x: number; y: number; w: number; h: number; vw: number; vh: number }): [number, number, number, number] => [
    r.x / r.vw,
    r.y / r.vh,
    r.w / r.vw,
    r.h / r.vh,
  ];

  const rectAroundPoint = (cx: number, cy: number, size = 180) => clampCssRect(cx - size / 2, cy - size / 2, size, size);

  const rectForBox3 = (b: THREE.Box3) => {
    const vw = Math.max(1, viewport.clientWidth);
    const vh = Math.max(1, viewport.clientHeight);
    const cam = activeCamera();
    const corner = new THREE.Vector3();
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (let i = 0; i < 8; i++) {
      corner.set(i & 1 ? b.max.x : b.min.x, i & 2 ? b.max.y : b.min.y, i & 4 ? b.max.z : b.min.z).project(cam);
      const sx = (corner.x * 0.5 + 0.5) * vw;
      const sy = (-corner.y * 0.5 + 0.5) * vh;
      minX = Math.min(minX, sx);
      minY = Math.min(minY, sy);
      maxX = Math.max(maxX, sx);
      maxY = Math.max(maxY, sy);
    }
    const pad = 16;
    if (!Number.isFinite(minX) || maxX - minX < 24 || maxY - minY < 24) {
      return rectAroundPoint(vw / 2, vh / 2, 200);
    }
    return clampCssRect(minX - pad, minY - pad, maxX - minX + pad * 2, maxY - minY + pad * 2);
  };

  const setExplode = (f: number) => {
    explodeFactor = THREE.MathUtils.clamp(f, 0, 1);
    explodeCtrl.apply(modelRoot, explodeMode, explodeFactor, axesQ);
    updateExplodeUi();
    needsRender = true;
  };

  const resetInitialState = () => {
    for (const obj of hiddenRoots) obj.visible = true;
    hiddenRoots.clear();
    syncBanner();
    displayMode = config.displayMode ?? 'shaded';
    explodeMode = config.explodeMode ?? 'hierarchical';
    setExplode(config.initialExplode ?? 0);
    refreshMaterials();
    userInteracted = false;
    if (config.camera) {
      setProjection(config.camera.projection);
      const d = new THREE.Vector3(...config.camera.position).sub(new THREE.Vector3(...config.camera.target));
      fitBox(visibleBox(), true, visibleCorners(), d);
    } else {
      setProjection('perspective');
      fitBox(visibleBox(), true, visibleCorners(), new THREE.Vector3(...VIEWS.iso));
    }
    updateStyleUi();
    refreshPartsUi();
  };
  vcHome.addEventListener('click', resetInitialState);

  // ── 选区与隐藏零件
  const select = (mesh: THREE.Mesh | null) => {
    selected = mesh;
    refreshMaterials();
    if (mesh) {
      pickedName.textContent = partNameOf(mesh, model) || L('parts');
      pickedBar.classList.add('show');
    } else {
      pickedBar.classList.remove('show');
    }
  };

  pickedFocusBtn.addEventListener('click', () => {
    if (selected) fitBox(new THREE.Box3().setFromObject(partRootOf(selected, model)));
  });
  pickedHideBtn.addEventListener('click', () => {
    if (!selected) return;
    const partObj = partRootOf(selected, model);
    partObj.visible = false;
    hiddenRoots.add(partObj);
    select(null);
    syncBanner();
    refreshPartsUi();
  });
  pickedPinBtn.addEventListener('click', () => {
    if (!selected) return;
    const box3 = new THREE.Box3().setFromObject(partRootOf(selected, model));
    const center = box3.getCenter(new THREE.Vector3());
    const r = rectForBox3(box3);
    openPinEditor({ mesh: selected, point: center, anchorRect: r, box: normBox(r), thumbnail: cropThumbnailFromRect(r) });
  });

  // ── 顶部提示条（放置标注 / 恢复隐藏零件）
  const syncBanner = () => {
    banner.innerHTML = '';
    if (placing && !editorEl) {
      banner.style.display = 'flex';
      const txt = el('span');
      txt.textContent = L('pinHint');
      const cancelBtn = el('button', 'sl-pill-btn', L('pinCancel'));
      cancelBtn.type = 'button';
      cancelBtn.onclick = () => setPlacing(false);
      banner.append(txt, cancelBtn);
    } else if (hiddenRoots.size > 0) {
      banner.style.display = 'flex';
      const showBtn = el('button', 'sl-pill-btn', `${L('showAllHidden')} (${hiddenRoots.size})`);
      showBtn.type = 'button';
      showBtn.onclick = () => {
        for (const obj of hiddenRoots) obj.visible = true;
        hiddenRoots.clear();
        syncBanner();
        refreshPartsUi();
        needsRender = true;
      };
      banner.append(showBtn);
    } else {
      banner.style.display = 'none';
    }
  };

  // ── 3D 锚点投影 & 悬停气泡卡片
  let pinCard: HTMLElement | null = null;
  let pinCardLocked = false;
  let pinHoverTimer = 0;
  const pinEls = new Map<string, HTMLButtonElement>();
  const _proj = new THREE.Vector3();

  const hidePinCard = (force = false) => {
    clearTimeout(pinHoverTimer);
    if (!force && pinCardLocked) return;
    pinCard?.remove();
    pinCard = null;
    pinCardLocked = false;
  };

  const pinWorldPos = (ann: PlayerAnnotation, out: THREE.Vector3): THREE.Vector3 => {
    if (ann.partIndex !== undefined && ann.localPos && meshes[ann.partIndex]) {
      out.set(ann.localPos[0], ann.localPos[1], ann.localPos[2]);
      return meshes[ann.partIndex].localToWorld(out);
    }
    return out.set(ann.worldPos[0], ann.worldPos[1], ann.worldPos[2]);
  };

  const applySnapshot = (cam: CameraState, exp: number, mode: DisplayMode) => {
    if (mode !== displayMode) {
      displayMode = mode;
      updateStyleUi();
    }
    if (Math.abs(exp - explodeFactor) > 1e-3) setExplode(exp);
    refreshMaterials();
    applyCameraState(cam, true);
  };

  const showPinCard = (ann: PlayerAnnotation, idx: number, x: number, y: number, locked: boolean) => {
    clearTimeout(pinHoverTimer);
    pinCard?.remove();
    pinCardLocked = locked;
    const card = el('div', 'sl-pin-card');
    card.style.visibility = 'hidden';

    const kindText = ann.kind === 'change' ? L('kindChange') : ann.kind === 'approved' ? L('kindApproved') : L('kindNote');
    const head = el('div', 'sl-ann-top');
    const num = el('span', `sl-ann-num ${ann.kind}`);
    num.textContent = String(idx + 1);
    const pill = el('span', `sl-kind-pill ${ann.kind}`);
    pill.textContent = kindText;
    const ttl = el('span', 'sl-ann-title');
    ttl.textContent = ann.title.trim() || `#${idx + 1}`;
    const close = el('button', 'sl-icon-sm', svg('close', 14));
    close.type = 'button';
    close.onclick = () => {
      activePinId = null;
      hidePinCard(true);
      renderPinsDom();
    };
    head.append(num, pill, ttl, close);

    let thumbEl: HTMLImageElement | null = null;
    if (ann.thumbnail) {
      thumbEl = el('img', 'sl-ann-thumb');
      thumbEl.src = ann.thumbnail;
      thumbEl.alt = '';
    }
    const body = el('div', 'sl-ann-body');
    body.textContent = ann.body || '-';
    const meta = el('div', 'sl-ann-meta');
    const info = el('span');
    info.textContent = [ann.partName, `${Math.round(ann.explode * 100)}%`].filter(Boolean).join(' · ');
    const acts = el('div', 'sl-ann-actions');
    const editBtn = el('button', 'sl-icon-sm', svg('edit', 13));
    editBtn.type = 'button';
    editBtn.onclick = () => {
      hidePinCard(true);
      openPinEditor({ existing: ann });
    };
    const delBtn = el('button', 'sl-icon-sm danger', svg('trash', 13));
    delBtn.type = 'button';
    delBtn.onclick = () => {
      annotations = annotations.filter((a) => a.id !== ann.id);
      if (activePinId === ann.id) activePinId = null;
      hidePinCard(true);
      saveAnnotations();
      rebuildPins();
      renderAnnotationsList();
      renderTour();
    };
    acts.append(editBtn, delBtn);
    meta.append(info, acts);

    if (thumbEl) card.append(head, thumbEl, body, meta);
    else card.append(head, body, meta);
    card.addEventListener('pointerenter', () => clearTimeout(pinHoverTimer));
    card.addEventListener('pointerleave', () => {
      if (!pinCardLocked) {
        clearTimeout(pinHoverTimer);
        pinHoverTimer = window.setTimeout(() => hidePinCard(false), 180);
      }
    });
    root.appendChild(card);

    const vw = viewport.clientWidth;
    const vh = viewport.clientHeight;
    if (vw <= 760) {
      card.classList.add('mobile-sheet');
      card.style.visibility = '';
      pinCard = card;
      return;
    }
    const cw = card.offsetWidth || 248;
    const ch = card.offsetHeight || 180;
    const left =
      x + 18 + cw <= vw - 12
        ? x + 18
        : x - 18 - cw >= 12
          ? x - 18 - cw
          : Math.min(Math.max(12, x - cw / 2), Math.max(12, vw - cw - 12));
    const top = Math.min(Math.max(64, y - 24), Math.max(64, vh - ch - 70));
    card.style.left = `${left}px`;
    card.style.top = `${top}px`;
    card.style.visibility = '';
    pinCard = card;
  };

  const focusAnnotation = (ann: PlayerAnnotation) => {
    activePinId = ann.id;
    selected = ann.partIndex !== undefined && meshes[ann.partIndex] ? meshes[ann.partIndex] : null;
    applySnapshot(ann.camera, ann.explode, ann.displayMode);
    renderPinsDom();
    renderAnnotationsList();
  };

  const rebuildPins = () => {
    pinsLayer.innerHTML = '';
    pinEls.clear();
    if (!features.annotations) return;
    annotations.forEach((ann, idx) => {
      const btn = el('button', `sl-pin ${ann.kind}`);
      btn.type = 'button';
      if (ann.thumbnail) {
        btn.classList.add('has-thumb');
        const img = el('img', 'sl-pin-img');
        img.src = ann.thumbnail;
        img.alt = ann.title || `#${idx + 1}`;
        const badge = el('span', `sl-pin-num ${ann.kind}`);
        badge.textContent = String(idx + 1);
        btn.append(img, badge);
      } else {
        btn.textContent = String(idx + 1);
      }
      btn.addEventListener('pointerenter', () => {
        clearTimeout(pinHoverTimer);
        if (placing || editorEl) return;
        if (!pinCardLocked || activePinId === ann.id) {
          const px = parseFloat(btn.style.left) || 0;
          const py = parseFloat(btn.style.top) || 0;
          showPinCard(ann, idx, px, py, pinCardLocked && activePinId === ann.id);
        }
      });
      btn.addEventListener('pointerleave', () => {
        if (!pinCardLocked) {
          clearTimeout(pinHoverTimer);
          pinHoverTimer = window.setTimeout(() => hidePinCard(false), 200);
        }
      });
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        focusAnnotation(ann);
        const w = pinWorldPos(ann, _proj).project(activeCamera());
        const px = (w.x * 0.5 + 0.5) * viewport.clientWidth;
        const py = (-w.y * 0.5 + 0.5) * viewport.clientHeight;
        showPinCard(ann, idx, px, py, true);
      });
      pinsLayer.appendChild(btn);
      pinEls.set(ann.id, btn);
    });
    updatePinsBadge();
    renderPinsDom();
  };

  const renderPinsDom = () => {
    const cam = activeCamera();
    const w = viewport.clientWidth;
    const h = viewport.clientHeight;
    for (const ann of annotations) {
      const b = pinEls.get(ann.id);
      if (!b) continue;
      pinWorldPos(ann, _proj).project(cam);
      const visible = _proj.z >= -1 && _proj.z <= 1;
      b.style.display = visible ? 'block' : 'none';
      if (visible) {
        b.style.left = `${(_proj.x * 0.5 + 0.5) * w}px`;
        b.style.top = `${(-_proj.y * 0.5 + 0.5) * h}px`;
      }
      b.classList.toggle('active', activePinId === ann.id);
    }
  };

  // ── 框选位置就地输入批注（极简：四周聚光遮罩 + 贴边单行扩展输入条）
  let editorEl: HTMLElement | null = null;
  let closeEditor: (() => void) | null = null;
  const openPinEditor = (opts: {
    mesh?: THREE.Mesh;
    point?: THREE.Vector3;
    anchorRect?: { x: number; y: number; w: number; h: number };
    box?: [number, number, number, number];
    thumbnail?: string;
    existing?: PlayerAnnotation;
  }) => {
    closeEditor?.();
    hidePinCard(true);
    const existing = opts.existing;
    const box = el('div', 'sl-pin-editor');
    box.style.visibility = 'hidden';

    const detectedPart = existing?.partName ?? (opts.mesh ? partNameOf(opts.mesh, model) : '');

    const bodyInput = el('textarea', 'sl-pin-input');
    bodyInput.rows = 1;
    bodyInput.placeholder = L('pinBodyPh');
    bodyInput.value = existing?.body ?? '';
    const autoGrow = () => {
      bodyInput.style.height = 'auto';
      bodyInput.style.height = `${Math.min(84, bodyInput.scrollHeight)}px`;
    };
    bodyInput.addEventListener('input', autoGrow);

    const cancelBtn = el('button', 'sl-icon-sm', svg('close', 14));
    cancelBtn.type = 'button';
    cancelBtn.title = L('pinCancel');
    cancelBtn.setAttribute('aria-label', L('pinCancel'));

    const saveBtn = el('button', 'sl-pin-save', L('pinSave'));
    saveBtn.type = 'button';

    box.append(bodyInput, cancelBtn, saveBtn);

    maskBackdrop.style.display = 'block';
    maskBackdrop.classList.toggle('dim', !opts.anchorRect);

    if (opts.anchorRect) {
      marquee.classList.add('locked');
      marquee.style.display = 'block';
      marquee.style.left = `${opts.anchorRect.x}px`;
      marquee.style.top = `${opts.anchorRect.y}px`;
      marquee.style.width = `${opts.anchorRect.w}px`;
      marquee.style.height = `${opts.anchorRect.h}px`;
    }

    let detachVv: (() => void) | null = null;
    const close = () => {
      detachVv?.();
      detachVv = null;
      box.remove();
      editorEl = null;
      closeEditor = null;
      maskBackdrop.onclick = null;
      maskBackdrop.style.display = 'none';
      maskBackdrop.classList.remove('dim');
      marquee.classList.remove('locked');
      marquee.style.display = 'none';
      syncBanner();
    };
    closeEditor = close;
    const dismiss = () => {
      close();
      setPlacing(false);
    };
    cancelBtn.onclick = dismiss;
    maskBackdrop.onclick = dismiss;

    const shortTitle = (text: string) => {
      const s = text.replace(/\s+/g, ' ').trim();
      return s.length > 18 ? `${s.slice(0, 18)}…` : s;
    };

    const doSave = () => {
      const text = bodyInput.value.trim();
      if (existing) {
        existing.body = text;
        existing.title = detectedPart || shortTitle(text) || existing.title;
      } else if (opts.point) {
        const partIndex = opts.mesh ? meshes.indexOf(opts.mesh) : -1;
        const localVec = partIndex >= 0 ? meshes[partIndex].worldToLocal(opts.point.clone()) : null;
        const item: PlayerAnnotation = {
          id: `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
          title: detectedPart || shortTitle(text) || `#${annotations.length + 1}`,
          body: text,
          kind: 'change',
          partIndex: partIndex >= 0 ? partIndex : undefined,
          localPos: localVec ? [localVec.x, localVec.y, localVec.z] : undefined,
          worldPos: [opts.point.x, opts.point.y, opts.point.z],
          partName: detectedPart || undefined,
          box: opts.box,
          thumbnail: opts.thumbnail,
          camera: getCameraState(),
          explode: explodeFactor,
          displayMode,
        };
        annotations.push(item);
        activePinId = item.id;
      }
      saveAnnotations();
      rebuildPins();
      renderAnnotationsList();
      renderTour();
      close();
      setPlacing(false);
    };
    saveBtn.onclick = doSave;
    bodyInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && (!e.shiftKey || e.ctrlKey || e.metaKey)) {
        e.preventDefault();
        doSave();
      }
    });

    root.appendChild(box);
    autoGrow();

    // 紧贴框选聚光区正下方放置（空间不足则翻到上方），兼容移动端软键盘弹出不被遮挡
    const repositionEditor = () => {
      const vw = viewport.clientWidth;
      const vh = viewport.clientHeight;
      const vv = window.visualViewport;
      const maxBottom = vv ? Math.min(vh - 10, vv.offsetTop + vv.height - 10) : vh - 12;
      const ew = box.offsetWidth || 320;
      const eh = box.offsetHeight || 44;
      let left: number;
      let top: number;
      if (opts.anchorRect) {
        const ar = opts.anchorRect;
        left = Math.min(Math.max(12, ar.x), Math.max(12, vw - ew - 12));
        top = ar.y + ar.h + 10 + eh <= maxBottom ? ar.y + ar.h + 10 : Math.max(12, ar.y - eh - 10);
        top = Math.min(Math.max(12, top), Math.max(12, maxBottom - eh));
      } else {
        left = Math.max(12, Math.round((vw - ew) / 2));
        top = Math.max(12, Math.round((maxBottom - eh) / 2));
      }
      box.style.left = `${left}px`;
      box.style.top = `${top}px`;
    };
    repositionEditor();
    if (window.visualViewport) {
      const vv = window.visualViewport;
      vv.addEventListener('resize', repositionEditor);
      vv.addEventListener('scroll', repositionEditor);
      detachVv = () => {
        vv.removeEventListener('resize', repositionEditor);
        vv.removeEventListener('scroll', repositionEditor);
      };
    }
    box.style.visibility = '';
    editorEl = box;
    syncBanner();
    setTimeout(() => {
      bodyInput.focus();
      repositionEditor();
    }, 20);
  };

  // ── 截图合成（支持是否包含标注气泡 + 复制/保存）
  const captureShotCanvas = (includePins: boolean, highlightOne?: number): HTMLCanvasElement => {
    renderNow();
    const out = document.createElement('canvas');
    out.width = canvas.width;
    out.height = canvas.height;
    const ctx = out.getContext('2d')!;
    const bg = getComputedStyle(root).getPropertyValue('--shot-bg').trim() || (displayMode === 'illustration' ? '#ffffff' : '#edf0f5');
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, out.width, out.height);
    ctx.drawImage(canvas, 0, 0);

    if (includePins && annotations.length) {
      const cam = activeCamera();
      const dpr = out.width / Math.max(1, viewport.clientWidth);
      const r = 13 * dpr;
      annotations.forEach((ann, i) => {
        if (highlightOne !== undefined && highlightOne !== i + 1) return;
        pinWorldPos(ann, _proj).project(cam);
        if (_proj.z < -1 || _proj.z > 1) return;
        const x = (_proj.x * 0.5 + 0.5) * out.width;
        const y = (-_proj.y * 0.5 + 0.5) * out.height;
        const fill = ann.kind === 'change' ? '#e06d00' : ann.kind === 'approved' ? '#12944b' : '#2f6bff';
        if (highlightOne !== undefined && ann.box) {
          const [bx, by, bw, bh] = ann.box;
          ctx.save();
          ctx.strokeStyle = fill;
          ctx.lineWidth = 2.5 * dpr;
          ctx.setLineDash([7 * dpr, 4 * dpr]);
          ctx.strokeRect(bx * out.width, by * out.height, bw * out.width, bh * out.height);
          ctx.restore();
        }
        if (highlightOne !== undefined) {
          ctx.strokeStyle = fill;
          ctx.globalAlpha = 0.35;
          ctx.lineWidth = 6 * dpr;
          ctx.beginPath();
          ctx.arc(x, y, r * 1.45, 0, Math.PI * 2);
          ctx.stroke();
          ctx.globalAlpha = 1;
        }
        ctx.fillStyle = fill;
        ctx.beginPath();
        ctx.arc(x, y, r, 0, Math.PI * 2);
        ctx.fill();
        ctx.strokeStyle = '#ffffff';
        ctx.lineWidth = 2.5 * dpr;
        ctx.stroke();
        ctx.fillStyle = '#ffffff';
        ctx.font = `700 ${Math.round(12 * dpr)}px sans-serif`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(String(i + 1), x, y + dpr);
      });
    }
    return out;
  };

  // ── 弹窗 / 抽屉互斥管理
  let openPop: HTMLElement | null = null;
  let openPopBtn: HTMLButtonElement | null = null;
  let openDrawer: 'annotations' | 'parts' | null = null;

  const closePop = () => {
    if (openPop) openPop.style.display = 'none';
    openPopBtn?.classList.remove('active');
    openPop = null;
    openPopBtn = null;
    root.classList.remove('sl-pop-open');
  };

  const togglePop = (pop: HTMLElement, btn: HTMLButtonElement) => {
    if (openPop === pop) {
      closePop();
      return;
    }
    closePop();
    pop.style.display = 'block';
    pop.style.transform = 'none';
    const rootRect = root.getBoundingClientRect();
    const btnRect = btn.getBoundingClientRect();
    const popW = pop.offsetWidth || 180;
    const left = Math.min(
      Math.max(12, btnRect.left - rootRect.left + btnRect.width / 2 - popW / 2),
      Math.max(12, rootRect.width - popW - 12),
    );
    pop.style.left = `${left}px`;
    btn.classList.add('active');
    openPop = pop;
    openPopBtn = btn;
    root.classList.add('sl-pop-open');
  };

  document.addEventListener(
    'pointerdown',
    (e) => {
      if (openPop && !openPop.contains(e.target as Node) && !openPopBtn?.contains(e.target as Node)) {
        closePop();
      }
    },
    true,
  );

  // ── 工具栏构建
  const mkBtn = (iconName: string, label: string, onClick: () => void, text = '') => {
    const b = el('button', 'sl-btn', svg(iconName) + (text ? `<span>${text}</span>` : ''));
    b.type = 'button';
    b.title = label;
    b.setAttribute('aria-label', label);
    b.addEventListener('click', onClick);
    toolbar.appendChild(b);
    return b;
  };

  // 1) 工具栏直接内嵌爆炸进度条（拖滑块 / 播放 / 归零）
  let explodeInline: HTMLElement | null = null;
  let explodeSlider: HTMLInputElement | null = null;
  let explodePctEl: HTMLElement | null = null;
  let explodePlayBtn: HTMLButtonElement | null = null;
  let resetExBtn: HTMLButtonElement | null = null;

  const updateExplodeUi = () => {
    if (explodeSlider) explodeSlider.value = String(Math.round(explodeFactor * 100));
    if (explodePctEl) explodePctEl.textContent = `${Math.round(explodeFactor * 100)}%`;
    if (explodePlayBtn) {
      explodePlayBtn.innerHTML = svg(explodePlaying ? 'pause' : 'play', 13);
      explodePlayBtn.title = explodePlaying ? L('explodePause') : L('explodePlay');
      explodePlayBtn.setAttribute('aria-label', explodePlayBtn.title);
    }
    if (resetExBtn) resetExBtn.style.display = explodeFactor > 0.001 ? 'grid' : 'none';
  };

  if (features.explode) {
    explodeInline = el('div', 'sl-explode-inline');
    explodePlayBtn = el('button', 'sl-icon-sm', svg('play', 13));
    explodePlayBtn.type = 'button';
    explodePlayBtn.title = L('explodePlay');
    explodePlayBtn.setAttribute('aria-label', L('explodePlay'));
    explodePlayBtn.onclick = () => {
      explodePlaying = !explodePlaying;
      updateExplodeUi();
    };

    explodeSlider = el('input', 'sl-slider sl-explode-slider');
    explodeSlider.type = 'range';
    explodeSlider.min = '0';
    explodeSlider.max = '100';
    explodeSlider.value = String(Math.round(explodeFactor * 100));
    explodeSlider.title = L('explode');
    explodeSlider.setAttribute('aria-label', L('explode'));
    explodeSlider.addEventListener('input', () => {
      explodePlaying = false;
      setExplode(Number(explodeSlider!.value) / 100);
    });

    explodePctEl = el('span', 'sl-explode-pct');
    explodePctEl.textContent = `${Math.round(explodeFactor * 100)}%`;

    resetExBtn = el('button', 'sl-icon-sm', svg('reset', 13));
    resetExBtn.type = 'button';
    resetExBtn.title = L('explodeReset');
    resetExBtn.setAttribute('aria-label', L('explodeReset'));
    resetExBtn.style.display = 'none';
    resetExBtn.onclick = () => {
      explodePlaying = false;
      setExplode(0);
    };

    explodeInline.append(explodePlayBtn, explodeSlider, explodePctEl, resetExBtn);
    toolbar.append(explodeInline, el('span', 'sl-sep'));
  }

  // 2) 显示风格弹出菜单（支持 着色 / 边线 / 说明书 / 消隐线 / 透视 / 线框 全模式切换）
  const STYLE_MODES: { mode: DisplayMode; labelKey: PlayerLabel }[] = [
    { mode: 'shaded', labelKey: 'modeShaded' },
    { mode: 'shadedEdges', labelKey: 'modeShadedEdges' },
    { mode: 'illustration', labelKey: 'modeIllustration' },
    { mode: 'hiddenLine', labelKey: 'modeHiddenLine' },
    { mode: 'xray', labelKey: 'modeXray' },
    { mode: 'wireframe', labelKey: 'modeWireframe' },
  ];
  const modeLabel = (m: DisplayMode) => {
    const found = STYLE_MODES.find((item) => item.mode === m);
    return found ? L(found.labelKey) : L('style');
  };
  const stylePop = el('div', 'sl-pop sl-style-pop');
  stylePop.style.display = 'none';
  root.appendChild(stylePop);

  const styleItemBtns = new Map<DisplayMode, HTMLButtonElement>();
  let styleBtn: HTMLButtonElement | null = null;

  const updateStyleUi = () => {
    const span = styleBtn?.querySelector('span');
    if (span) span.textContent = modeLabel(displayMode);
    for (const [m, b] of styleItemBtns) {
      const active = m === displayMode;
      b.classList.toggle('active', active);
      b.setAttribute('aria-checked', String(active));
    }
  };

  for (const item of STYLE_MODES) {
    const btn = el('button', 'sl-menu-btn', L(item.labelKey));
    btn.type = 'button';
    btn.setAttribute('role', 'menuitemradio');
    btn.onclick = () => {
      displayMode = item.mode;
      refreshMaterials();
      updateStyleUi();
      closePop();
    };
    stylePop.appendChild(btn);
    styleItemBtns.set(item.mode, btn);
  }
  styleBtn = mkBtn('style', L('style'), () => togglePop(stylePop, styleBtn!), modeLabel(displayMode));
  styleBtn.classList.add('sl-style-btn');
  updateStyleUi();

  // 3) 适配全部（最大化构图）
  mkBtn('fit', L('fit'), () => fitBox(visibleBox(), true, visibleCorners()));

  // 4) 截图弹出层（极简：直接复制或保存 PNG）
  const shotPop = el('div', 'sl-pop');
  shotPop.style.display = 'none';
  root.appendChild(shotPop);
  let shotBtn: HTMLButtonElement | null = null;
  if (features.screenshot) {
    const copyBtn = el('button', 'sl-menu-btn', L('copyPng'));
    copyBtn.type = 'button';
    copyBtn.onclick = async () => {
      closePop();
      const shot = captureShotCanvas(true);
      const blob = await new Promise<Blob | null>((r) => shot.toBlob(r, 'image/png'));
      if (!blob) return;
      try {
        await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]);
        showToast(L('copied'));
      } catch {
        downloadBlob(`${config.name || 'model'}.png`, blob);
        showToast(L('copyFallback'));
      }
    };

    const saveBtn = el('button', 'sl-menu-btn', L('savePng'));
    saveBtn.type = 'button';
    saveBtn.onclick = async () => {
      closePop();
      const shot = captureShotCanvas(true);
      const blob = await new Promise<Blob | null>((r) => shot.toBlob(r, 'image/png'));
      if (blob) downloadBlob(`${config.name || 'model'}.png`, blob);
    };

    shotPop.append(copyBtn, saveBtn);
    shotBtn = mkBtn('camera', L('screenshot'), () => togglePop(shotPop, shotBtn!));
  }

  // ── 可折叠侧边抽屉：批注与导出 / 零件清单（默认收起，保持画面清爽）
  const drawer = el('aside', 'sl-drawer');
  drawer.style.display = 'none';
  root.appendChild(drawer);
  const drawerTitle = el('span');
  const drawerHead = el('div', 'sl-drawer-head');
  const drawerClose = el('button', 'sl-icon-sm', svg('collapse', 15));
  drawerClose.type = 'button';
  drawerClose.title = L('collapseDrawer');
  drawerClose.setAttribute('aria-label', L('collapseDrawer'));
  const drawerBody = el('div', 'sl-drawer-body');
  const drawerFoot = el('div', 'sl-drawer-foot');
  drawerHead.append(drawerTitle, drawerClose);
  drawer.append(drawerHead, drawerBody, drawerFoot);

  let primaryBar: HTMLElement | null = null;
  let primaryAddBtn: HTMLButtonElement | null = null;
  let primaryExportBtn: HTMLButtonElement | null = null;
  let annBtn: HTMLButtonElement | null = null;
  let annBadge: HTMLElement | null = null;
  let partsBtn: HTMLButtonElement | null = null;

  const updatePinsBadge = () => {
    if (!annBadge) return;
    annBadge.textContent = String(annotations.length);
    annBadge.style.display = annotations.length > 0 ? 'inline-block' : 'none';
  };

  const closeDrawer = () => {
    openDrawer = null;
    drawer.style.display = 'none';
    vcWrap.classList.remove('shifted');
    annBtn?.classList.remove('active');
    partsBtn?.classList.remove('active');
  };
  drawerClose.onclick = closeDrawer;

  const setPlacing = (on: boolean) => {
    if (on) {
      closePop();
      hidePinCard(true);
    }
    placing = on;
    controls.enabled = !on;
    if (!on) {
      boxDrag = null;
      marquee.classList.remove('locked');
      marquee.style.display = 'none';
      maskBackdrop.style.display = 'none';
      maskBackdrop.classList.remove('dim');
    }
    primaryAddBtn?.classList.toggle('active', on);
    if (primaryAddBtn) {
      const span = primaryAddBtn.querySelector('span');
      if (span) span.textContent = on ? L('pinCancel') : L('addPin');
    }
    viewport.classList.toggle('placing', on);
    syncBanner();
  };

  const runExportPdf = async (trigger?: HTMLButtonElement) => {
    const prevText = trigger?.textContent ?? '';
    if (trigger) {
      trigger.disabled = true;
      trigger.textContent = L('reportExporting');
    }
    const savedCam = getCameraState();
    const savedExplode = explodeFactor;
    const savedMode = displayMode;
    const savedSel = selected;
    try {
      const blob = await buildAnnotationReportPdf({
        config,
        annotations,
        captureOverview: async () => captureShotCanvas(true),
        captureAnnotation: async (ann, num) => {
          selected = null;
          displayMode = ann.displayMode;
          syncThemeAttr();
          explodeMode = config.explodeMode ?? explodeMode;
          explodeFactor = THREE.MathUtils.clamp(ann.explode ?? 0, 0, 1);
          explodeCtrl.apply(modelRoot, explodeMode, explodeFactor, axesQ);
          displayStyle.apply(model, displayMode, illustration, baseTheme, null, renderer);
          applyCameraState(ann.camera, false);
          controls.update(0);
          activeCamera().updateMatrixWorld(true);
          return captureShotCanvas(true, num);
        },
      });
      downloadBlob(`${config.name || 'model'}-report.pdf`, blob);
      showToast(L('reportReady'));
    } finally {
      selected = savedSel;
      displayMode = savedMode;
      explodeFactor = savedExplode;
      explodeCtrl.apply(modelRoot, explodeMode, explodeFactor, axesQ);
      refreshMaterials();
      applyCameraState(savedCam, false);
      controls.update(0);
      renderNow();
      if (trigger) {
        trigger.disabled = false;
        trigger.textContent = prevText;
      }
    }
  };

  const runExportHtml = () => {
    const scriptEl = document.getElementById('sl-player') ?? Array.from(document.querySelectorAll('script')).find((s) => !s.id && !s.src);
    const blob = buildUpdatedHtml(config, annotations, b64Model, scriptEl?.textContent ?? '');
    downloadBlob(`${config.name || 'model'}-annotated.html`, blob);
    showToast(L('reportReady'));
  };

  const runExportMd = () => {
    const md = annotationsToMarkdown(config, annotations);
    downloadBlob(`${config.name || 'model'}-notes.md`, new Blob([md], { type: 'text/markdown' }));
    showToast(L('reportReady'));
  };

  const renderAnnotationsList = () => {
    if (openDrawer !== 'annotations') return;
    drawerTitle.textContent = `${L('annotations')} (${annotations.length})`;
    drawerBody.innerHTML = '';
    drawerFoot.innerHTML = '';
    drawerFoot.style.display = 'flex';

    if (!annotations.length) {
      const empty = el('div', 'sl-empty');
      empty.textContent = L('pinEmpty');
      drawerBody.appendChild(empty);
    } else {
      annotations.forEach((ann, idx) => {
        const item = el('div', 'sl-ann-item');
        if (activePinId === ann.id) item.classList.add('active');
        item.onclick = () => focusAnnotation(ann);
        const top = el('div', 'sl-ann-top');
        const num = el('span', `sl-ann-num ${ann.kind}`);
        num.textContent = String(idx + 1);
        const kind = el('span', `sl-kind-pill ${ann.kind}`);
        kind.textContent = ann.kind === 'change' ? L('kindChange') : ann.kind === 'approved' ? L('kindApproved') : L('kindNote');
        const title = el('span', 'sl-ann-title');
        title.textContent = ann.title || `#${idx + 1}`;
        top.append(num, kind, title);

        let thumbEl: HTMLImageElement | null = null;
        if (ann.thumbnail) {
          thumbEl = el('img', 'sl-ann-thumb');
          thumbEl.src = ann.thumbnail;
          thumbEl.alt = '';
        }

        const body = el('div', 'sl-ann-body');
        body.textContent = ann.body || '-';

        const meta = el('div', 'sl-ann-meta');
        const info = el('span');
        info.textContent = [ann.partName, `${Math.round(ann.explode * 100)}%`].filter(Boolean).join(' · ');
        const acts = el('div', 'sl-ann-actions');
        const ed = el('button', 'sl-icon-sm', svg('edit', 13));
        ed.type = 'button';
        ed.onclick = (e) => {
          e.stopPropagation();
          openPinEditor({ existing: ann });
        };
        const del = el('button', 'sl-icon-sm danger', svg('trash', 13));
        del.type = 'button';
        del.onclick = (e) => {
          e.stopPropagation();
          annotations = annotations.filter((a) => a.id !== ann.id);
          if (activePinId === ann.id) activePinId = null;
          saveAnnotations();
          rebuildPins();
          renderAnnotationsList();
          renderTour();
        };
        acts.append(ed, del);
        meta.append(info, acts);
        if (thumbEl) item.append(top, thumbEl, body, meta);
        else item.append(top, body, meta);
        drawerBody.appendChild(item);
      });
    }

    const footTitle = el('div', 'sl-ann-meta');
    footTitle.style.marginTop = '0';
    footTitle.textContent = L('exportReport');

    const pdfBtn = el('button', 'sl-menu-btn primary', L('exportPdf'));
    pdfBtn.type = 'button';
    pdfBtn.onclick = () => void runExportPdf(pdfBtn);

    const grid = el('div', 'sl-foot-grid');
    const htmlBtn = el('button', 'sl-chip', L('exportHtml'));
    htmlBtn.type = 'button';
    htmlBtn.onclick = runExportHtml;

    const mdBtn = el('button', 'sl-chip', L('exportMd'));
    mdBtn.type = 'button';
    mdBtn.onclick = runExportMd;
    grid.append(htmlBtn, mdBtn);
    drawerFoot.append(footTitle, pdfBtn, grid);
  };

  let partSearchQuery = '';
  const refreshPartsUi = () => {
    if (openDrawer !== 'parts') return;
    drawerTitle.textContent = L('parts');
    drawerBody.innerHTML = '';
    drawerFoot.style.display = 'none';

    const input = el('input', 'sl-input');
    input.placeholder = L('partsSearch');
    input.value = partSearchQuery;
    input.oninput = () => {
      partSearchQuery = input.value;
      renderPartRows();
    };
    const rowsWrap = el('div');
    rowsWrap.style.display = 'flex';
    rowsWrap.style.flexDirection = 'column';
    rowsWrap.style.gap = '3px';

    const renderPartRows = () => {
      rowsWrap.innerHTML = '';
      const q = partSearchQuery.trim().toLowerCase();
      const seen = new Set<THREE.Object3D>();
      for (const mesh of meshes) {
        const pRoot = partRootOf(mesh, model);
        if (seen.has(pRoot)) continue;
        seen.add(pRoot);
        const name = partNameOf(mesh, model) || `#${seen.size}`;
        if (q && !name.toLowerCase().includes(q)) continue;
        const row = el('div', 'sl-part-row');
        if (!pRoot.visible) row.classList.add('hidden-part');
        const label = el('span');
        label.textContent = name;
        row.onclick = () => {
          select(mesh);
          fitBox(new THREE.Box3().setFromObject(pRoot));
        };
        const eyeBtn = el('button', 'sl-icon-sm', svg(pRoot.visible ? 'eye' : 'hide', 14));
        eyeBtn.type = 'button';
        eyeBtn.onclick = (e) => {
          e.stopPropagation();
          pRoot.visible = !pRoot.visible;
          if (!pRoot.visible) hiddenRoots.add(pRoot);
          else hiddenRoots.delete(pRoot);
          syncBanner();
          renderPartRows();
          needsRender = true;
        };
        row.append(label, eyeBtn);
        rowsWrap.appendChild(row);
      }
    };
    renderPartRows();
    drawerBody.append(input, rowsWrap);
    setTimeout(() => input.focus(), 20);
  };

  const openDrawerKind = (kind: 'annotations' | 'parts') => {
    closePop();
    if (openDrawer === kind) {
      closeDrawer();
      return;
    }
    openDrawer = kind;
    drawer.style.display = 'flex';
    vcWrap.classList.add('shifted');
    annBtn?.classList.toggle('active', kind === 'annotations');
    partsBtn?.classList.toggle('active', kind === 'parts');
    if (kind === 'annotations') renderAnnotationsList();
    else refreshPartsUi();
  };

  // ── 顶部显眼主操作栏：框选标注 + 导出说明 + 折叠批注列表
  const exportPop = el('div', 'sl-export-pop');
  exportPop.style.display = 'none';
  root.appendChild(exportPop);

  if (features.annotations) {
    primaryBar = el('div', 'sl-primary-bar');
    primaryAddBtn = el('button', 'sl-cta primary', `${svg('crop', 15)}<span>${L('addPin')}</span>`);
    primaryAddBtn.type = 'button';
    primaryAddBtn.onclick = () => {
      closeEditor?.();
      setPlacing(!placing);
    };

    const popPdfBtn = el('button', 'sl-menu-btn primary', L('exportPdf'));
    popPdfBtn.type = 'button';
    popPdfBtn.onclick = () => {
      closePop();
      void runExportPdf(popPdfBtn);
    };
    const popHtmlBtn = el('button', 'sl-menu-btn', L('exportHtml'));
    popHtmlBtn.type = 'button';
    popHtmlBtn.onclick = () => {
      closePop();
      runExportHtml();
    };
    const popMdBtn = el('button', 'sl-menu-btn', L('exportMd'));
    popMdBtn.type = 'button';
    popMdBtn.onclick = () => {
      closePop();
      runExportMd();
    };
    exportPop.append(popPdfBtn, popHtmlBtn, popMdBtn);

    primaryExportBtn = el('button', 'sl-cta', `${svg('download', 15)}<span>${L('exportReportBtn')}</span>`);
    primaryExportBtn.type = 'button';
    primaryExportBtn.onclick = () => togglePop(exportPop, primaryExportBtn!);

    annBtn = el('button', 'sl-cta subtle', `${svg('pin', 14)}<span>${L('annotations')}</span>`);
    annBtn.type = 'button';
    annBadge = el('span', 'sl-btn-badge');
    annBadge.style.display = 'none';
    annBtn.appendChild(annBadge);
    annBtn.onclick = () => openDrawerKind('annotations');
    updatePinsBadge();

    primaryBar.append(primaryAddBtn, primaryExportBtn, annBtn);
    root.appendChild(primaryBar);
  }

  if (features.partsList) {
    partsBtn = mkBtn('parts', L('parts'), () => openDrawerKind('parts'));
  }

  toolbar.appendChild(el('span', 'sl-sep'));

  // ── 互动新手引导（4 步）
  const guideCard = el('div', 'sl-guide');
  guideCard.style.display = 'none';
  root.appendChild(guideCard);
  let guideStep = 0;

  interface GuideStepDef {
    title: string;
    body: string;
    target?: HTMLElement | null;
  }
  const guideSteps = (): GuideStepDef[] => {
    const list: GuideStepDef[] = [
      { title: L('guideStep1Title'), body: touch ? L('guideStep1Touch') : L('guideStep1Body'), target: null },
    ];
    if (features.viewCube) list.push({ title: L('guideStep2Title'), body: L('guideStep2Body'), target: vcWrap });
    if (features.explode && explodeInline) list.push({ title: L('guideStep3Title'), body: L('guideStep3Body'), target: explodeInline });
    if (primaryBar || shotBtn) list.push({ title: L('guideStep4Title'), body: L('guideStep4Body'), target: primaryBar ?? shotBtn });
    return list;
  };

  let highlightedTarget: HTMLElement | null = null;
  const clearGuideRing = () => {
    highlightedTarget?.classList.remove('sl-guide-ring');
    highlightedTarget = null;
  };

  const renderGuide = (open: boolean) => {
    clearGuideRing();
    if (!open) {
      guideCard.style.display = 'none';
      return;
    }
    const steps = guideSteps();
    guideStep = Math.min(Math.max(0, guideStep), steps.length - 1);
    const cur = steps[guideStep];
    if (cur.target) {
      cur.target.classList.add('sl-guide-ring');
      highlightedTarget = cur.target;
    }
    guideCard.style.display = 'flex';
    guideCard.innerHTML = '';

    const head = el('div', 'sl-guide-head');
    const stepTag = el('span');
    stepTag.textContent = `${L('guideTitle')} · ${guideStep + 1} / ${steps.length}`;
    const skip = el('button', 'sl-pill-btn', L('guideSkip'));
    skip.type = 'button';
    skip.onclick = () => {
      writeStorage('sl.guide.done', '1');
      renderGuide(false);
    };
    head.append(stepTag, skip);

    const gTitle = el('div', 'sl-guide-title');
    gTitle.textContent = cur.title;
    const gBody = el('div', 'sl-guide-body');
    gBody.textContent = cur.body;

    const foot = el('div', 'sl-guide-foot');
    const prev = el('button', 'sl-chip', L('guidePrev'));
    prev.type = 'button';
    prev.style.visibility = guideStep > 0 ? 'visible' : 'hidden';
    prev.onclick = () => {
      guideStep--;
      renderGuide(true);
    };
    const next = el('button', 'sl-menu-btn primary', guideStep === steps.length - 1 ? L('guideDone') : L('guideNext'));
    next.type = 'button';
    next.style.width = 'auto';
    next.style.padding = '6px 14px';
    next.onclick = () => {
      if (guideStep < steps.length - 1) {
        guideStep++;
        renderGuide(true);
      } else {
        writeStorage('sl.guide.done', '1');
        renderGuide(false);
      }
    };
    foot.append(prev, next);
    guideCard.append(head, gTitle, gBody, foot);
  };

  if (features.guide) {
    mkBtn('help', L('guideHelp'), () => {
      guideStep = 0;
      renderGuide(guideCard.style.display === 'none');
    });
  }

  if (document.fullscreenEnabled) {
    mkBtn('fullscreen', L('fullscreen'), () => {
      if (document.fullscreenElement) void document.exitFullscreen();
      else void root.requestFullscreen();
    });
  }

  // ── 分步导览条（书签 + 标注）
  const tourBar = el('div', 'sl-tour');
  tourBar.style.display = 'none';
  root.appendChild(tourBar);

  const tourSteps = () => {
    const out: { title: string; camera: CameraState; explode: number; displayMode: DisplayMode; pin?: PlayerAnnotation }[] = [];
    for (const bm of config.bookmarks ?? []) {
      out.push({ title: bm.name, camera: bm.camera, explode: bm.explode ?? explodeFactor, displayMode: bm.displayMode ?? displayMode });
    }
    annotations.forEach((ann, i) => {
      out.push({ title: ann.title || `#${i + 1}`, camera: ann.camera, explode: ann.explode, displayMode: ann.displayMode, pin: ann });
    });
    return out;
  };

  const gotoTour = (idx: number) => {
    const steps = tourSteps();
    if (!steps.length) return;
    tourIndex = ((idx % steps.length) + steps.length) % steps.length;
    const s = steps[tourIndex];
    if (s.pin) focusAnnotation(s.pin);
    else applySnapshot(s.camera, s.explode, s.displayMode);
    renderTour();
  };

  const renderTour = () => {
    const steps = tourSteps();
    if (!steps.length) {
      tourBar.style.display = 'none';
      clearInterval(tourTimer);
      tourPlaying = false;
      return;
    }
    tourIndex = Math.min(tourIndex, steps.length - 1);
    tourBar.style.display = 'flex';
    tourBar.innerHTML = '';

    const prev = el('button', 'sl-icon-sm', svg('prev', 14));
    prev.type = 'button';
    prev.title = L('tourPrev');
    prev.onclick = () => gotoTour(tourIndex - 1);

    const lbl = el('span', 'sl-tour-label');
    lbl.textContent = `${tourIndex + 1}/${steps.length} · ${steps[tourIndex].title}`;

    const next = el('button', 'sl-icon-sm', svg('next', 14));
    next.type = 'button';
    next.title = L('tourNext');
    next.onclick = () => gotoTour(tourIndex + 1);

    const play = el('button', 'sl-icon-sm', svg(tourPlaying ? 'pause' : 'play', 13));
    play.type = 'button';
    play.title = tourPlaying ? L('tourPause') : L('tourPlay');
    play.onclick = () => {
      tourPlaying = !tourPlaying;
      clearInterval(tourTimer);
      if (tourPlaying) tourTimer = window.setInterval(() => gotoTour(tourIndex + 1), 3800);
      renderTour();
    };
    tourBar.append(prev, lbl, next, play);
  };

  // ── 拾取与框选标注
  const raycaster = new THREE.Raycaster();
  const pickAtCss = (cx: number, cy: number) => {
    const rect = canvas.getBoundingClientRect();
    const w = Math.max(1, rect.width);
    const h = Math.max(1, rect.height);
    const p = new THREE.Vector2((cx / w) * 2 - 1, -(cy / h) * 2 + 1);
    raycaster.setFromCamera(p, activeCamera());
    return (
      raycaster.intersectObjects(meshes, false).find((hit) => {
        for (let o: THREE.Object3D | null = hit.object; o; o = o.parent) if (!o.visible) return false;
        return true;
      }) ?? null
    );
  };

  const pickHit = (e: PointerEvent | MouseEvent) => {
    const rect = canvas.getBoundingClientRect();
    return pickAtCss(e.clientX - rect.left, e.clientY - rect.top);
  };

  const pickInBox = (x: number, y: number, w: number, h: number) => {
    const samples = [0.5, 0.25, 0.75];
    for (const fy of samples) {
      for (const fx of samples) {
        const hit = pickAtCss(x + w * fx, y + h * fy);
        if (hit) return hit;
      }
    }
    return null;
  };

  const unprojectAtTarget = (cx: number, cy: number): THREE.Vector3 => {
    const rect = canvas.getBoundingClientRect();
    const p = new THREE.Vector2((cx / Math.max(1, rect.width)) * 2 - 1, -(cy / Math.max(1, rect.height)) * 2 + 1);
    const cam = activeCamera();
    raycaster.setFromCamera(p, cam);
    const target = controls.getTarget(new THREE.Vector3());
    const normal = cam.position.clone().sub(target).normalize();
    if (normal.lengthSq() < 1e-8) normal.set(0, 0, 1);
    const plane = new THREE.Plane().setFromNormalAndCoplanarPoint(normal, target);
    const out = new THREE.Vector3();
    return raycaster.ray.intersectPlane(plane, out) ?? target;
  };

  let down: { x: number; y: number } | null = null;
  canvas.addEventListener('pointerdown', (e) => {
    if (openPop && !openPop.contains(e.target as Node)) closePop();
    if (pinCardLocked) hidePinCard(true);
    if (placing && (e.pointerType !== 'mouse' || e.button === 0)) {
      e.preventDefault();
      canvas.setPointerCapture(e.pointerId);
      const rect = viewport.getBoundingClientRect();
      const sx = Math.max(0, Math.min(rect.width, e.clientX - rect.left));
      const sy = Math.max(0, Math.min(rect.height, e.clientY - rect.top));
      boxDrag = { id: e.pointerId, sx, sy, cx: sx, cy: sy };
      marquee.classList.remove('locked');
      marquee.style.display = 'block';
      marquee.style.left = `${sx}px`;
      marquee.style.top = `${sy}px`;
      marquee.style.width = '0px';
      marquee.style.height = '0px';
      return;
    }
    down = { x: e.clientX, y: e.clientY };
  });
  canvas.addEventListener('pointermove', (e) => {
    if (!boxDrag || e.pointerId !== boxDrag.id) return;
    const rect = viewport.getBoundingClientRect();
    const cx = Math.max(0, Math.min(rect.width, e.clientX - rect.left));
    const cy = Math.max(0, Math.min(rect.height, e.clientY - rect.top));
    boxDrag.cx = cx;
    boxDrag.cy = cy;
    marquee.style.left = `${Math.min(boxDrag.sx, cx)}px`;
    marquee.style.top = `${Math.min(boxDrag.sy, cy)}px`;
    marquee.style.width = `${Math.abs(cx - boxDrag.sx)}px`;
    marquee.style.height = `${Math.abs(cy - boxDrag.sy)}px`;
  });
  canvas.addEventListener('pointercancel', (e) => {
    if (!boxDrag || e.pointerId !== boxDrag.id) return;
    boxDrag = null;
    marquee.style.display = 'none';
  });
  canvas.addEventListener('pointerup', (e) => {
    if (boxDrag && e.pointerId === boxDrag.id) {
      const { sx, sy, cx, cy } = boxDrag;
      boxDrag = null;
      marquee.style.display = 'none';
      const rx = Math.min(sx, cx);
      const ry = Math.min(sy, cy);
      const rw = Math.abs(cx - sx);
      const rh = Math.abs(cy - sy);
      if (Math.max(rw, rh) >= 14) {
        const r = clampCssRect(rx, ry, rw, rh);
        const hit = pickInBox(r.x, r.y, r.w, r.h);
        const point = hit ? hit.point : unprojectAtTarget(r.x + r.w / 2, r.y + r.h / 2);
        openPinEditor({ mesh: hit?.object as THREE.Mesh | undefined, point, anchorRect: r, box: normBox(r), thumbnail: cropThumbnailFromRect(r) });
      } else {
        const hit = pickAtCss(cx, cy);
        if (hit) {
          const r = rectAroundPoint(cx, cy, 180);
          openPinEditor({ mesh: hit.object as THREE.Mesh, point: hit.point, anchorRect: r, box: normBox(r), thumbnail: cropThumbnailFromRect(r) });
        }
      }
      return;
    }
    const moved = !down || Math.hypot(e.clientX - down.x, e.clientY - down.y) >= (e.pointerType === 'mouse' ? 4 : 10);
    down = null;
    if (moved) {
      if (features.guide && guideCard.style.display === 'flex' && guideStep === 0) {
        guideStep = 1;
        renderGuide(true);
      }
      return;
    }
    const hit = pickHit(e);
    select((hit?.object as THREE.Mesh | undefined) ?? null);
  });
  canvas.addEventListener('dblclick', (e) => {
    if (placing) return;
    const hit = pickHit(e);
    if (hit) fitBox(new THREE.Box3().setFromObject(partRootOf(hit.object, model)));
    else fitBox(visibleBox(), true, visibleCorners());
  });

  window.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      if (editorEl) {
        closeEditor?.();
        setPlacing(false);
      } else if (placing) {
        setPlacing(false);
      } else {
        closePop();
        hidePinCard(true);
      }
    }
  });

  // ── 渲染循环
  const renderNow = () => {
    const cam = activeCamera();
    const dist = controls.distance;
    if (cam === perspCam) {
      perspCam.near = Math.max(dist * 0.002, radius * 1e-5);
      perspCam.far = dist + radius * 30;
      perspCam.updateProjectionMatrix();
    }
    displayStyle.render(renderer, scene, cam);
    viewCube?.update();
    renderPinsDom();
  };

  let last = performance.now();
  let autoExplodePhase = 0;
  const loop = () => {
    requestAnimationFrame(loop);
    const now = performance.now();
    const dt = Math.min((now - last) / 1000, 0.1);
    last = now;
    if (explodePlaying) {
      autoExplodePhase += dt * 1.4;
      const val = 0.5 - 0.5 * Math.cos(autoExplodePhase);
      setExplode(val);
    }
    const moved = controls.update(dt);
    if (moved || needsRender) {
      renderNow();
      needsRender = false;
    }
  };
  loop();

  // ── 加载模型并恢复设计态
  const loadingTextEl = loading.lastChild as HTMLElement;
  decodeModel(b64Model, () => {
    loadingTextEl.textContent = L('decompressing');
  })
    .then((buffer) => {
      loadingTextEl.textContent = L('loading');
      return new GLTFLoader().parseAsync(buffer, '');
    })
    .then((gltf) => {
      modelRoot = gltf.scene;
      model.add(modelRoot);
      model.updateMatrixWorld(true);
      displayStyle.initModel(modelRoot);

      meshes = [];
      modelRoot.traverse((o) => {
        if ((o as THREE.Mesh).isMesh) meshes.push(o as THREE.Mesh);
      });
      if (collectParts(modelRoot).length === 0) {
        for (const m of meshes) m.userData.slPart = true;
      }

      const box = visibleBox();
      radius = Math.max(box.getBoundingSphere(new THREE.Sphere()).radius, 1e-6);
      controls.maxDistance = radius * 60;

      setExplode(config.initialExplode ?? 0);
      refreshMaterials();

      if (config.camera) {
        setProjection(config.camera.projection);
        const initDir = new THREE.Vector3(...config.camera.position).sub(new THREE.Vector3(...config.camera.target));
        fitBox(visibleBox(), false, visibleCorners(), initDir);
      } else {
        fitBox(visibleBox(), false, visibleCorners(), new THREE.Vector3(...VIEWS.iso));
      }
      modelReady = true;

      rebuildPins();
      renderTour();
      updateStyleUi();
      loading.classList.add('hide');
      needsRender = true;

      if (features.guide && readStorage('sl.guide.done') !== '1') {
        setTimeout(() => renderGuide(true), 450);
      }
    })
    .catch((err: unknown) => {
      (loading.lastChild as HTMLElement).textContent = `${L('failed')} ${err instanceof Error ? err.message : String(err)}`;
      loading.classList.add('error');
    });
}

window.addEventListener('contextmenu', (e) => {
  e.preventDefault();
});

window.addEventListener('keydown', (e) => {
  const el = e.target as HTMLElement | null;
  const typing = !!el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT' || el.isContentEditable);
  if (!typing && (e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'a') {
    e.preventDefault();
  }
});

if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start);
else start();
