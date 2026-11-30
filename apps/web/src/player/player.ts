/**
 * 展示页面的查看器：导出的 HTML 里只有这一段脚本和嵌入的模型（GLB），离线双击就能打开。
 * 只能操作视图：旋转、平移、缩放、切换标准视图、点零件看名字、双击聚焦、显示边线。
 *
 * 单独打包成一个 IIFE 文件（player-plugin.ts），不依赖主程序的界面和 Viewer。
 */
import * as THREE from 'three';
import CameraControls from 'camera-controls';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { createEnvironment } from '../../../../packages/core/src/environments';
import css from './player.css?inline';

// 只把 camera-controls 用到的几个类交给它（整个 THREE 命名空间传进去的话打包时没法去掉用不到的部分）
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

/** 导出时写进页面的配置（见 src/export/page.ts） */
export interface PlayerConfig {
  name: string;
  lang: string;
  labels: Record<PlayerLabel, string>;
  camera?: {
    position: [number, number, number];
    target: [number, number, number];
    projection: 'perspective' | 'orthographic';
    zoom?: number;
    orthoHeight?: number;
  };
  generator?: string;
}

export type PlayerLabel = 'loading' | 'failed' | 'hint' | 'hintTouch' | 'iso' | 'front' | 'top' | 'right' | 'fit' | 'edges' | 'fullscreen' | 'madeWith';

const VIEWS = {
  iso: [1, 0.8, 1],
  front: [0, 0, 1],
  top: [0, 1, 0],
  right: [1, 0, 0],
} as const;

const ICONS: Record<string, string> = {
  iso: '<path d="M12 3 4 7.5v9L12 21l8-4.5v-9L12 3Z"/><path d="M4 7.5 12 12l8-4.5M12 12v9"/>',
  front: '<rect x="5" y="5" width="14" height="14" rx="2"/><path d="M5 15h14"/>',
  top: '<path d="M4 9 12 5l8 4-8 4-8-4Z"/><path d="M4 9v6l8 4 8-4V9" opacity=".35"/>',
  right: '<path d="M8 4v16l8-3V7L8 4Z"/><path d="M8 4 4 6v14l4-0" opacity=".35"/>',
  fit: '<path d="M4 9V5a1 1 0 0 1 1-1h4M15 4h4a1 1 0 0 1 1 1v4M20 15v4a1 1 0 0 1-1 1h-4M9 20H5a1 1 0 0 1-1-1v-4"/>',
  edges: '<path d="M12 3 4 7.5v9L12 21l8-4.5v-9L12 3Z"/><path d="M4 7.5 12 12l8-4.5M12 12v9" stroke-dasharray="2 2"/>',
  fullscreen: '<path d="M8 3H5a2 2 0 0 0-2 2v3M21 8V5a2 2 0 0 0-2-2h-3M3 16v3a2 2 0 0 0 2 2h3M16 21h3a2 2 0 0 0 2-2v-3"/>',
};

const svg = (name: string) =>
  `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICONS[name]}</svg>`;

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className: string, html = ''): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  e.className = className;
  if (html) e.innerHTML = html;
  return e;
}

/** 模型数据：页面里一段 base64（用 data: URL 交给浏览器解码，比 atob 省内存） */
async function readModel(): Promise<ArrayBuffer> {
  const b64 = document.getElementById('sl-model')?.textContent?.trim() ?? '';
  const res = await fetch(`data:model/gltf-binary;base64,${b64}`);
  return res.arrayBuffer();
}

function start(): void {
  const config = JSON.parse(document.getElementById('sl-config')?.textContent ?? '{}') as PlayerConfig;
  const L = (k: PlayerLabel) => config.labels?.[k] ?? k;
  const style = document.createElement('style');
  style.textContent = css;
  document.head.appendChild(style);
  document.title = config.name || 'ShibaLens';

  // ── 界面
  const root = el('div', 'sl-root');
  const viewport = el('div', 'sl-viewport');
  const title = el('div', 'sl-title');
  title.append(el('b', '', ''), el('span', '', ''));
  (title.firstChild as HTMLElement).textContent = config.name;
  (title.lastChild as HTMLElement).textContent = L('madeWith');
  const picked = el('div', 'sl-picked');
  const loading = el('div', 'sl-loading', `<div class="sl-spinner"></div><span></span>`);
  (loading.lastChild as HTMLElement).textContent = L('loading');
  const touch = matchMedia('(pointer: coarse)').matches;
  const hint = el('div', 'sl-hint');
  hint.textContent = touch ? L('hintTouch') : L('hint');
  const toolbar = el('div', 'sl-toolbar');
  root.append(viewport, title, picked, toolbar, hint, loading);
  document.body.appendChild(root);

  const button = (name: string, label: string, onClick: () => void) => {
    const b = el('button', 'sl-btn', svg(name));
    b.type = 'button';
    b.title = label;
    b.setAttribute('aria-label', label);
    b.addEventListener('click', onClick);
    toolbar.appendChild(b);
    return b;
  };

  // ── 三维场景
  const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
  renderer.toneMapping = THREE.NeutralToneMapping;
  renderer.setClearColor(0x000000, 0);
  const canvas = renderer.domElement;
  viewport.appendChild(canvas);

  const scene = new THREE.Scene();
  scene.environment = createEnvironment('neutral');
  scene.environmentIntensity = 0.85;
  const camera = new THREE.PerspectiveCamera(40, 1, 0.01, 1000);
  // 跟随相机的补光，和主程序一样
  const headlight = new THREE.DirectionalLight(0xffffff, 1.4);
  headlight.position.set(0.4, 0.6, 0);
  camera.add(headlight, headlight.target);
  headlight.target.position.set(0, 0, -1);
  scene.add(camera);

  const controls = new CameraControls(camera, canvas);
  controls.dollyToCursor = true;
  controls.smoothTime = 0.12;
  controls.draggingSmoothTime = 0.04;
  controls.mouseButtons.right = CameraControls.ACTION.TRUCK;
  controls.mouseButtons.middle = CameraControls.ACTION.ROTATE;
  let needsRender = true;
  controls.addEventListener('update', () => (needsRender = true));

  const model = new THREE.Group();
  scene.add(model);
  let radius = 1;
  const meshes: THREE.Mesh[] = [];

  const resize = () => {
    const w = Math.max(1, viewport.clientWidth);
    const h = Math.max(1, viewport.clientHeight);
    renderer.setSize(w, h, false);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
    needsRender = true;
  };
  new ResizeObserver(resize).observe(viewport);
  resize();

  const fitBox = (box: THREE.Box3, animate = true) => {
    if (box.isEmpty()) return;
    const sphere = box.getBoundingSphere(new THREE.Sphere());
    sphere.radius = Math.max(sphere.radius * 1.08, radius * 1e-3);
    void controls.fitToSphere(sphere, animate);
  };
  const visibleBox = () => new THREE.Box3().setFromObject(model);

  const setView = (dir: readonly number[], animate = true) => {
    const d = new THREE.Vector3(dir[0], dir[1], dir[2]).normalize();
    const azimuth = Math.hypot(d.x, d.z) < 1e-6 ? 0 : Math.atan2(d.x, d.z);
    void controls.rotateTo(azimuth, Math.acos(THREE.MathUtils.clamp(d.y, -1, 1)), animate);
    fitBox(visibleBox(), animate);
  };

  // ── 点选：显示零件名字，高亮；双击聚焦
  const raycaster = new THREE.Raycaster();
  let selected: THREE.Mesh | null = null;
  const highlight = new Map<THREE.Material, THREE.Material>();
  const highlighted = (m: THREE.Material) => {
    let h = highlight.get(m);
    if (!h) {
      h = m.clone();
      const e = h as THREE.MeshStandardMaterial;
      if (e.emissive) {
        e.emissive.set('#ff7a1a');
        e.emissiveIntensity = 0.45;
      }
      highlight.set(m, h);
    }
    return h;
  };
  const select = (mesh: THREE.Mesh | null) => {
    if (selected) selected.material = selected.userData.slMaterial as THREE.Material | THREE.Material[];
    selected = mesh;
    if (mesh) {
      mesh.userData.slMaterial ??= mesh.material;
      const m = mesh.material;
      mesh.material = Array.isArray(m) ? m.map(highlighted) : highlighted(m);
      // 零件原样的名字在 extras 里（glTF 加载时会把名字里的空格换成下划线）；
      // 多材质的零件加载后是「零件组 + 每种材质一个子网格」，往上找到带名字的那一级
      let o: THREE.Object3D | null = mesh;
      while (o && !o.userData.name && o.parent && o.parent !== model) o = o.parent;
      picked.textContent = String(o?.userData.name ?? '');
      picked.classList.toggle('show', !!picked.textContent);
    } else {
      picked.classList.remove('show');
    }
    needsRender = true;
  };
  const pick = (e: PointerEvent | MouseEvent): THREE.Mesh | null => {
    const rect = canvas.getBoundingClientRect();
    const p = new THREE.Vector2(((e.clientX - rect.left) / rect.width) * 2 - 1, -((e.clientY - rect.top) / rect.height) * 2 + 1);
    raycaster.setFromCamera(p, camera);
    const hit = raycaster.intersectObjects(meshes, false).find((h) => h.object.visible);
    return (hit?.object as THREE.Mesh | undefined) ?? null;
  };
  let down: { x: number; y: number } | null = null;
  canvas.addEventListener('pointerdown', (e) => (down = { x: e.clientX, y: e.clientY }));
  canvas.addEventListener('pointerup', (e) => {
    if (down && Math.hypot(e.clientX - down.x, e.clientY - down.y) < (e.pointerType === 'mouse' ? 4 : 10)) select(pick(e));
    down = null;
  });
  canvas.addEventListener('dblclick', (e) => {
    const mesh = pick(e);
    fitBox(mesh ? new THREE.Box3().setFromObject(mesh) : visibleBox());
  });

  // ── 边线（第一次打开时才算）
  let edges: THREE.LineSegments[] | null = null;
  const edgeMaterial = new THREE.LineBasicMaterial({ color: 0x1c2230, transparent: true, opacity: 0.55 });
  const toggleEdges = (btn: HTMLButtonElement) => {
    if (!edges) {
      edges = [];
      for (const mesh of meshes) {
        const g = mesh.geometry;
        const tris = g.index ? g.index.count / 3 : g.getAttribute('position').count / 3;
        if (tris > 300_000) continue;
        const line = new THREE.LineSegments(new THREE.EdgesGeometry(g, 30), edgeMaterial);
        line.raycast = () => {};
        mesh.add(line);
        edges.push(line);
      }
    } else {
      const on = !edges[0]?.visible;
      for (const l of edges) l.visible = on;
    }
    btn.classList.toggle('active', !!edges[0]?.visible);
    needsRender = true;
  };

  // ── 工具栏
  button('iso', L('iso'), () => setView(VIEWS.iso));
  button('front', L('front'), () => setView(VIEWS.front));
  button('top', L('top'), () => setView(VIEWS.top));
  button('right', L('right'), () => setView(VIEWS.right));
  toolbar.appendChild(el('span', 'sl-sep'));
  button('fit', L('fit'), () => fitBox(visibleBox()));
  const edgesBtn = button('edges', L('edges'), () => toggleEdges(edgesBtn));
  if (document.fullscreenEnabled) {
    button('fullscreen', L('fullscreen'), () => {
      if (document.fullscreenElement) void document.exitFullscreen();
      else void root.requestFullscreen();
    });
  }
  // 提示几秒后淡出
  setTimeout(() => hint.classList.add('hide'), 6000);
  canvas.addEventListener('pointerdown', () => hint.classList.add('hide'), { once: true });

  // ── 渲染循环：只在画面变化时重画
  let last = performance.now();
  const loop = () => {
    requestAnimationFrame(loop);
    const now = performance.now();
    const moved = controls.update(Math.min((now - last) / 1000, 0.1));
    last = now;
    if (moved || needsRender) {
      const dist = controls.distance;
      camera.near = Math.max(dist * 0.002, radius * 1e-5);
      camera.far = dist + radius * 30;
      camera.updateProjectionMatrix();
      renderer.render(scene, camera);
      needsRender = false;
    }
  };
  loop();

  // ── 加载模型
  readModel()
    .then((buffer) => new GLTFLoader().parseAsync(buffer, ''))
    .then((gltf) => {
      model.add(gltf.scene);
      model.updateMatrixWorld(true);
      model.traverse((o) => {
        if ((o as THREE.Mesh).isMesh) meshes.push(o as THREE.Mesh);
      });
      const box = visibleBox();
      radius = Math.max(box.getBoundingSphere(new THREE.Sphere()).radius, 1e-6);
      controls.maxDistance = radius * 60;
      const cam = config.camera;
      if (cam) {
        const pos = new THREE.Vector3(...cam.position);
        const target = new THREE.Vector3(...cam.target);
        if (cam.projection === 'orthographic' && cam.orthoHeight && cam.zoom) {
          // 主程序是正交视图：换算成看起来一样大的透视距离
          const dist = cam.orthoHeight / cam.zoom / 2 / Math.tan(THREE.MathUtils.degToRad(camera.fov) / 2);
          pos.sub(target).setLength(dist).add(target);
        }
        void controls.setLookAt(pos.x, pos.y, pos.z, target.x, target.y, target.z, false);
      } else {
        setView(VIEWS.iso, false);
      }
      loading.classList.add('hide');
      needsRender = true;
    })
    .catch((err: unknown) => {
      (loading.lastChild as HTMLElement).textContent = `${L('failed')} ${err instanceof Error ? err.message : String(err)}`;
      loading.classList.add('error');
    });
}

if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start);
else start();
