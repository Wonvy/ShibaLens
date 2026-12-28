import * as THREE from 'three';
import { createSharpEdgesGeometry } from './edges';
import { createEnvironment } from './environments';
import { forEachMesh, triangleCount } from './model';
import { alignMatrix, type PartFrame } from './parts';

/** 网格太大时缩略图不画边线（算边线太慢） */
const MAX_EDGE_TRIS = 80_000;

/**
 * 零件缩略图：用一个独立的小渲染器，把零件摆正（复杂的一面朝上）从右前上方看过去，
 * 输出透明背景的 PNG data URL。几何体和材质直接借用模型里的，不复制。
 * 一段时间不用就释放 WebGL 上下文（缩略图上下文里也存了一份几何体）。
 */
export class PartThumbnails {
  private renderer: THREE.WebGLRenderer | null = null;
  private readonly scene = new THREE.Scene();
  private readonly camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.01, 100);
  private readonly holder = new THREE.Group();
  private readonly edgeMaterial = new THREE.LineBasicMaterial({ color: 0x1e2430, transparent: true, opacity: 0.5 });
  private readonly edges = new Map<THREE.BufferGeometry, THREE.BufferGeometry>();
  private idleTimer = 0;

  constructor() {
    this.scene.environment = createEnvironment('neutral');
    this.scene.environmentIntensity = 0.95;
    const key = new THREE.DirectionalLight(0xffffff, 1.1);
    key.position.set(0.4, 1, 0.6);
    this.scene.add(key, this.holder);
  }

  render(part: THREE.Object3D, frame: PartFrame, width: number, height: number): string {
    const renderer = this.ensureRenderer(width, height);
    const align = alignMatrix(part, frame);
    const temp: THREE.Object3D[] = [];
    forEachMesh(part, (mesh) => {
      const matrix = align.clone().multiply(mesh.matrixWorld);
      const material = (mesh.userData.slOrig ?? mesh.material) as THREE.Material | THREE.Material[];
      const m = new THREE.Mesh(mesh.geometry, material);
      m.matrixAutoUpdate = false;
      m.matrix.copy(matrix);
      temp.push(m);
      if (triangleCount(mesh.geometry) <= MAX_EDGE_TRIS) {
        let eg = this.edges.get(mesh.geometry);
        if (!eg) {
          eg = createSharpEdgesGeometry(mesh.geometry, 30);
          this.edges.set(mesh.geometry, eg);
        }
        const line = new THREE.LineSegments(eg, this.edgeMaterial);
        line.matrixAutoUpdate = false;
        line.matrix.copy(matrix);
        temp.push(line);
      }
    });
    this.holder.add(...temp);
    this.holder.updateMatrixWorld(true);

    // 正交相机从右前上方看，按外接盒的 8 个角在屏幕上的范围取景
    const [L, W, T] = frame.size;
    const dir = new THREE.Vector3(0.55, 0.95, 1).normalize();
    const dist = Math.max(L, W, T) * 4 + 1e-6;
    this.camera.position.copy(dir).multiplyScalar(dist);
    this.camera.up.set(0, 1, 0);
    this.camera.lookAt(0, 0, 0);
    this.camera.near = dist * 0.01;
    this.camera.far = dist * 3;
    this.camera.updateMatrixWorld(true);
    const view = this.camera.matrixWorldInverse;
    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;
    const p = new THREE.Vector3();
    for (const sx of [-1, 1]) for (const sy of [-1, 1]) for (const sz of [-1, 1]) {
      p.set((sx * L) / 2, (sy * T) / 2, (sz * W) / 2).applyMatrix4(view);
      minX = Math.min(minX, p.x);
      maxX = Math.max(maxX, p.x);
      minY = Math.min(minY, p.y);
      maxY = Math.max(maxY, p.y);
    }
    const aspect = width / height;
    let w = (maxX - minX) * 1.12;
    let h = (maxY - minY) * 1.12;
    if (w / h > aspect) h = w / aspect;
    else w = h * aspect;
    const cx = (minX + maxX) / 2;
    const cy = (minY + maxY) / 2;
    Object.assign(this.camera, { left: cx - w / 2, right: cx + w / 2, top: cy + h / 2, bottom: cy - h / 2 });
    this.camera.updateProjectionMatrix();

    renderer.render(this.scene, this.camera);
    const url = renderer.domElement.toDataURL('image/png');
    this.holder.remove(...temp);
    this.scheduleRelease();
    return url;
  }

  /**
   * 渲染任意单个或多个对象（零件或分组）的等轴测透明缩略图，不依赖零件分析结果。
   * 可传入 worldCorrection 将动画旋转中的世界矩阵还原为静息姿态。
   */
  renderObjects(
    objects: THREE.Object3D[],
    width: number,
    height: number,
    worldCorrection?: THREE.Matrix4 | null,
  ): string {
    if (!objects.length) return '';
    const entries: { mesh: THREE.Mesh; matrix: THREE.Matrix4 }[] = [];
    const box = new THREE.Box3();
    const tmpBox = new THREE.Box3();

    for (const obj of objects) {
      forEachMesh(obj, (mesh) => {
        const g = mesh.geometry;
        if (!g.boundingBox) g.computeBoundingBox();
        if (!g.boundingBox) return;
        const m = worldCorrection ? worldCorrection.clone().multiply(mesh.matrixWorld) : mesh.matrixWorld.clone();
        tmpBox.copy(g.boundingBox).applyMatrix4(m);
        box.union(tmpBox);
        entries.push({ mesh, matrix: m });
      });
    }
    if (!entries.length || box.isEmpty()) return '';

    const renderer = this.ensureRenderer(width, height);
    const center = box.getCenter(new THREE.Vector3());
    const size = box.getSize(new THREE.Vector3());
    const shift = new THREE.Matrix4().makeTranslation(-center.x, -center.y, -center.z);
    const temp: THREE.Object3D[] = [];

    for (const { mesh, matrix } of entries) {
      const aligned = shift.clone().multiply(matrix);
      const material = (mesh.userData.slOrig ?? mesh.material) as THREE.Material | THREE.Material[];
      const m = new THREE.Mesh(mesh.geometry, material);
      m.matrixAutoUpdate = false;
      m.matrix.copy(aligned);
      temp.push(m);
      if (triangleCount(mesh.geometry) <= MAX_EDGE_TRIS) {
        let eg = this.edges.get(mesh.geometry);
        if (!eg) {
          eg = createSharpEdgesGeometry(mesh.geometry, 30);
          this.edges.set(mesh.geometry, eg);
        }
        const line = new THREE.LineSegments(eg, this.edgeMaterial);
        line.matrixAutoUpdate = false;
        line.matrix.copy(aligned);
        temp.push(line);
      }
    }

    this.holder.add(...temp);
    this.holder.updateMatrixWorld(true);

    const dir = new THREE.Vector3(0.75, 0.72, 1).normalize();
    const dist = Math.max(size.x, size.y, size.z) * 4 + 1e-6;
    this.camera.position.copy(dir).multiplyScalar(dist);
    this.camera.up.set(0, 1, 0);
    this.camera.lookAt(0, 0, 0);
    this.camera.near = dist * 0.01;
    this.camera.far = dist * 3;
    this.camera.updateMatrixWorld(true);
    const view = this.camera.matrixWorldInverse;
    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;
    const p = new THREE.Vector3();
    for (const sx of [-1, 1]) for (const sy of [-1, 1]) for (const sz of [-1, 1]) {
      p.set((sx * size.x) / 2, (sy * size.y) / 2, (sz * size.z) / 2).applyMatrix4(view);
      minX = Math.min(minX, p.x);
      maxX = Math.max(maxX, p.x);
      minY = Math.min(minY, p.y);
      maxY = Math.max(maxY, p.y);
    }
    const aspect = width / height;
    let w = Math.max((maxX - minX) * 1.16, 1e-5);
    let h = Math.max((maxY - minY) * 1.16, 1e-5);
    if (w / h > aspect) h = w / aspect;
    else w = h * aspect;
    const cx = (minX + maxX) / 2;
    const cy = (minY + maxY) / 2;
    Object.assign(this.camera, { left: cx - w / 2, right: cx + w / 2, top: cy + h / 2, bottom: cy - h / 2 });
    this.camera.updateProjectionMatrix();

    renderer.render(this.scene, this.camera);
    const url = renderer.domElement.toDataURL('image/png');
    this.holder.remove(...temp);
    this.scheduleRelease();
    return url;
  }

  private ensureRenderer(width: number, height: number): THREE.WebGLRenderer {
    if (!this.renderer) {
      this.renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, preserveDrawingBuffer: true });
      this.renderer.setClearColor(0x000000, 0);
      this.renderer.toneMapping = THREE.NeutralToneMapping;
    }
    const r = this.renderer;
    r.setPixelRatio(2);
    const size = r.getSize(new THREE.Vector2());
    if (size.x !== width || size.y !== height) r.setSize(width, height, false);
    return r;
  }

  /** 停用 3 秒后释放上下文和边线（下次要用时再建） */
  private scheduleRelease(): void {
    clearTimeout(this.idleTimer);
    this.idleTimer = window.setTimeout(() => this.release(), 3000);
  }

  private release(): void {
    for (const g of this.edges.values()) g.dispose();
    this.edges.clear();
    if (this.renderer) {
      this.renderer.dispose();
      this.renderer.forceContextLoss();
      this.renderer = null;
    }
  }

  dispose(): void {
    clearTimeout(this.idleTimer);
    this.release();
    this.edgeMaterial.dispose();
  }
}
