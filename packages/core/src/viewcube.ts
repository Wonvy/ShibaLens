/**
 * 视图立方体（ViewCube）：右上角的小立方体，跟着主相机一起转。
 *
 * - 点面、棱、角：转到对应的 26 个方向（6 个正视图 + 12 个棱方向 + 8 个等轴测方向）
 * - 在立方体上拖动：旋转视图（手指也好操作）
 * - 角上的彩色坐标轴是模型自己的 X / Y / Z（Z 轴朝上的模型也会正确显示）
 *
 * 用独立的小画布渲染，不会出现在截图里。
 */
import * as THREE from 'three';

export interface ViewCubeLabels {
  front: string;
  back: string;
  left: string;
  right: string;
  top: string;
  bottom: string;
}

export interface ViewCubeColors {
  face: string;
  edge: string;
  text: string;
  hover: string;
}

export interface ViewCubeHost {
  /** 主相机（取它的朝向） */
  camera(): THREE.Camera;
  /** 从这个方向看向目标（世界坐标，指向相机） */
  lookFrom(direction: THREE.Vector3): void;
  /** 按屏幕拖动量旋转（弧度） */
  orbit(azimuth: number, polar: number): void;
}

const EDGE = 0.22; // 面上靠近棱的这一圈算作「棱 / 角」
const FACE_ORDER: (keyof ViewCubeLabels)[] = ['right', 'left', 'top', 'bottom', 'front', 'back'];
const FACE_SHADE = [0.93, 0.93, 1, 0.86, 0.97, 0.9];
const AXIS_COLORS = ['#e5484d', '#30a46c', '#3e7bfa'];

export class ViewCube {
  readonly element: HTMLCanvasElement;
  private readonly renderer: THREE.WebGLRenderer;
  private readonly scene = new THREE.Scene();
  private readonly camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.1, 10);
  private readonly cube: THREE.Mesh<THREE.BoxGeometry, THREE.MeshBasicMaterial[]>;
  private readonly edges: THREE.LineSegments<THREE.EdgesGeometry, THREE.LineBasicMaterial>;
  private readonly highlight: THREE.Mesh<THREE.BoxGeometry, THREE.MeshBasicMaterial>;
  private readonly axes = new THREE.Group();
  private readonly raycaster = new THREE.Raycaster();
  private labels: ViewCubeLabels = { front: 'FRONT', back: 'BACK', left: 'LEFT', right: 'RIGHT', top: 'TOP', bottom: 'BOTTOM' };
  private colors: ViewCubeColors = { face: '#f4f6f9', edge: '#8a93a6', text: '#2a3346', hover: '#0d7cff' };
  private hovered: THREE.Vector3 | null = null;
  private drag: { id: number; x: number; y: number; moved: boolean } | null = null;
  private dirty = true;
  private disposed = false;

  constructor(
    private readonly host: ViewCubeHost,
    private cssSize = 104,
  ) {
    this.renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.renderer.setSize(cssSize, cssSize, false);
    this.renderer.setClearColor(0x000000, 0);
    this.element = this.renderer.domElement;
    Object.assign(this.element.style, { width: `${cssSize}px`, height: `${cssSize}px`, display: 'block', touchAction: 'none', cursor: 'grab' });

    const materials = FACE_ORDER.map(() => new THREE.MeshBasicMaterial({ polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1 }));
    this.cube = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), materials);
    this.edges = new THREE.LineSegments(new THREE.EdgesGeometry(this.cube.geometry), new THREE.LineBasicMaterial());
    this.highlight = new THREE.Mesh(
      new THREE.BoxGeometry(1, 1, 1),
      new THREE.MeshBasicMaterial({ transparent: true, opacity: 0.55, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 }),
    );
    this.highlight.visible = false;
    this.scene.add(this.cube, this.edges, this.highlight, this.axes);
    this.camera.zoom = 0.86;

    this.element.addEventListener('pointerdown', this.onDown);
    this.element.addEventListener('pointermove', this.onMove);
    this.element.addEventListener('pointerup', this.onUp);
    this.element.addEventListener('pointercancel', this.onCancel);
    this.element.addEventListener('pointerleave', this.onLeave);
    this.element.addEventListener('contextmenu', (e) => e.preventDefault());

    this.buildFaces();
    this.setAxesRotation(new THREE.Quaternion());
  }

  setLabels(labels: ViewCubeLabels): void {
    this.labels = labels;
    this.buildFaces();
  }

  setColors(colors: ViewCubeColors): void {
    this.colors = colors;
    this.buildFaces();
  }

  /** 动态调整 ViewCube 尺寸（用于手机/桌面预览或横竖屏切换） */
  setSize(cssSize: number): void {
    if (this.disposed || cssSize === this.cssSize) return;
    this.cssSize = cssSize;
    this.renderer.setSize(cssSize, cssSize, false);
    this.element.style.width = `${cssSize}px`;
    this.element.style.height = `${cssSize}px`;
    this.dirty = true;
  }

  /** 模型坐标轴在世界里的朝向（Z 轴朝上的模型整体转过 -90°） */
  setAxesRotation(q: THREE.Quaternion): void {
    for (const child of [...this.axes.children]) {
      this.axes.remove(child);
      disposeObject(child);
    }
    const origin = new THREE.Vector3(-0.5, -0.5, 0.5).addScaledVector(new THREE.Vector3(-1, -1, 1).normalize(), 0.07);
    ['X', 'Y', 'Z'].forEach((name, i) => {
      const dir = new THREE.Vector3().setComponent(i, 1).applyQuaternion(q);
      // 朝向屏幕外（+Z）的那根轴伸出立方体，另外两根沿着棱
      const length = dir.z > 0.5 ? 0.42 : 1.04;
      const end = origin.clone().addScaledVector(dir, length);
      const line = new THREE.Line(
        new THREE.BufferGeometry().setFromPoints([origin, end]),
        new THREE.LineBasicMaterial({ color: AXIS_COLORS[i] }),
      );
      const sprite = new THREE.Sprite(new THREE.SpriteMaterial({ map: textTexture(name, AXIS_COLORS[i], 64, 46, true), depthTest: false }));
      sprite.position.copy(end).addScaledVector(dir, 0.13);
      sprite.scale.setScalar(0.26);
      sprite.renderOrder = 2;
      this.axes.add(line, sprite);
    });
    this.dirty = true;
    this.render();
  }

  /** 主相机动了就调用（只有朝向变了才会真正重画） */
  update(): void {
    const q = this.host.camera().quaternion;
    if (!this.dirty && q.equals(this.camera.quaternion)) return;
    this.dirty = true;
    this.render();
  }

  private render(): void {
    if (this.disposed || !this.dirty) return;
    this.dirty = false;
    this.camera.quaternion.copy(this.host.camera().quaternion);
    this.camera.position.set(0, 0, 3).applyQuaternion(this.camera.quaternion);
    this.camera.updateMatrixWorld();
    this.camera.updateProjectionMatrix();
    this.renderer.render(this.scene, this.camera);
  }

  private buildFaces(): void {
    FACE_ORDER.forEach((key, i) => {
      const m = this.cube.material[i];
      m.map?.dispose();
      const shade = new THREE.Color(this.colors.face).multiplyScalar(FACE_SHADE[i]);
      m.map = faceTexture(this.labels[key], `#${shade.getHexString()}`, this.colors.text, this.colors.edge);
      m.needsUpdate = true;
    });
    this.edges.material.color.set(this.colors.edge);
    this.highlight.material.color.set(this.colors.hover);
    this.dirty = true;
    this.render();
  }

  // ───────────────────────── 交互 ─────────────────────────

  /** 屏幕点 → 立方体上的区域方向（每个分量 -1/0/1）；没点中返回 null */
  private regionAt(e: PointerEvent): THREE.Vector3 | null {
    const rect = this.element.getBoundingClientRect();
    const ndc = new THREE.Vector2(((e.clientX - rect.left) / rect.width) * 2 - 1, -((e.clientY - rect.top) / rect.height) * 2 + 1);
    this.raycaster.setFromCamera(ndc, this.camera);
    const hit = this.raycaster.intersectObject(this.cube, false)[0];
    if (!hit) return null;
    const p = hit.point;
    const region = new THREE.Vector3();
    for (let i = 0; i < 3; i++) {
      const v = p.getComponent(i);
      region.setComponent(i, Math.abs(v) > 0.5 - EDGE ? Math.sign(v) : 0);
    }
    return region;
  }

  private setHover(region: THREE.Vector3 | null): void {
    if (region === this.hovered || (region && this.hovered?.equals(region))) return;
    this.hovered = region;
    if (region) {
      // 高亮块：区域所在的那一片（面中间 / 棱 / 角），稍微凸出立方体表面
      const size = new THREE.Vector3();
      const center = new THREE.Vector3();
      for (let i = 0; i < 3; i++) {
        const r = region.getComponent(i);
        size.setComponent(i, r === 0 ? 1 - 2 * EDGE : EDGE);
        center.setComponent(i, r === 0 ? 0 : r * (0.5 - EDGE / 2));
      }
      this.highlight.scale.copy(size).multiplyScalar(1.004).addScalar(0.002);
      this.highlight.position.copy(center).multiplyScalar(1.004);
      this.highlight.visible = true;
    } else {
      this.highlight.visible = false;
    }
    this.dirty = true;
    this.render();
  }

  private readonly onDown = (e: PointerEvent): void => {
    if (e.button !== 0 || this.drag) return;
    this.element.setPointerCapture(e.pointerId);
    this.drag = { id: e.pointerId, x: e.clientX, y: e.clientY, moved: false };
    this.setHover(this.regionAt(e));
  };

  private readonly onMove = (e: PointerEvent): void => {
    const d = this.drag;
    if (!d) {
      if (e.pointerType === 'mouse') this.setHover(this.regionAt(e));
      return;
    }
    if (e.pointerId !== d.id) return;
    const dx = e.clientX - d.x;
    const dy = e.clientY - d.y;
    if (!d.moved && Math.hypot(dx, dy) < 4) return;
    if (!d.moved) {
      d.moved = true;
      this.element.style.cursor = 'grabbing';
      this.setHover(null);
    }
    d.x = e.clientX;
    d.y = e.clientY;
    // 拖满整个立方体宽度 ≈ 转 180°，方向和在主视口里拖动一致
    const k = Math.PI / this.cssSize;
    this.host.orbit(-dx * k, -dy * k);
  };

  private readonly onUp = (e: PointerEvent): void => {
    const d = this.drag;
    if (!d || e.pointerId !== d.id) return;
    this.drag = null;
    this.element.style.cursor = 'grab';
    if (!d.moved) {
      const region = this.regionAt(e);
      if (region) this.host.lookFrom(region.clone().normalize());
    }
    this.setHover(e.pointerType === 'mouse' ? this.regionAt(e) : null);
  };

  private readonly onCancel = (): void => {
    this.drag = null;
    this.element.style.cursor = 'grab';
    this.setHover(null);
  };

  private readonly onLeave = (): void => {
    if (!this.drag) this.setHover(null);
  };

  dispose(): void {
    this.disposed = true;
    this.element.removeEventListener('pointerdown', this.onDown);
    this.element.removeEventListener('pointermove', this.onMove);
    this.element.removeEventListener('pointerup', this.onUp);
    this.element.removeEventListener('pointercancel', this.onCancel);
    this.element.removeEventListener('pointerleave', this.onLeave);
    disposeObject(this.scene);
    this.renderer.dispose();
    this.element.remove();
  }
}

function disposeObject(root: THREE.Object3D): void {
  root.traverse((o) => {
    const m = o as THREE.Mesh;
    m.geometry?.dispose();
    const mats = Array.isArray(m.material) ? m.material : m.material ? [m.material] : [];
    for (const mat of mats) {
      (mat as THREE.MeshBasicMaterial).map?.dispose();
      mat.dispose();
    }
  });
}

function faceTexture(label: string, fill: string, text: string, border: string): THREE.CanvasTexture {
  const size = 256;
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = fill;
  ctx.fillRect(0, 0, size, size);
  // 面中间的区域淡淡画个框，提示点哪里是「这个面」
  ctx.strokeStyle = border;
  ctx.globalAlpha = 0.28;
  ctx.lineWidth = 3;
  const inset = size * EDGE;
  ctx.strokeRect(inset, inset, size - inset * 2, size - inset * 2);
  ctx.globalAlpha = 1;
  ctx.fillStyle = text;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  const cjk = /[　-鿿]/.test(label);
  let fontSize = cjk ? 96 : 64;
  const font = (s: number) => `600 ${s}px system-ui, -apple-system, "PingFang SC", "Microsoft YaHei", sans-serif`;
  ctx.font = font(fontSize);
  while (ctx.measureText(label).width > size * 0.86 && fontSize > 20) ctx.font = font((fontSize -= 4));
  ctx.fillText(label, size / 2, size / 2 + (cjk ? 4 : 2));
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  return tex;
}

function textTexture(label: string, color: string, size: number, fontSize: number, bold: boolean): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = color;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.font = `${bold ? 700 : 500} ${fontSize}px system-ui, -apple-system, sans-serif`;
  ctx.fillText(label, size / 2, size / 2 + 2);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}
