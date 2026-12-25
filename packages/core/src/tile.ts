import * as THREE from 'three';
import { CSS2DObject, CSS2DRenderer } from 'three/examples/jsm/renderers/CSS2DRenderer.js';
import { boxOf, forEachMesh } from './model';
import { alignMatrix, type PartFrame } from './parts';
import type { TileLabel, TileOptions } from './types';

/**
 * 零件平铺：把每个零件摆正（长边沿 X、复杂的一面朝上）平放在地面上，按清单顺序一排排摆开。
 *
 * 和爆炸图一样只改零件的局部变换，目标位置在开始时算一次，动画过程中只做插值；
 * 收回时恢复原来的变换。零件下面的编号 / 尺寸标注用 CSS2DRenderer 叠在画布上。
 */

export interface TileItem {
  obj: THREE.Object3D;
  /** 第几种零件（清单顺序） */
  group: number;
  frame: PartFrame;
}

interface Unit {
  obj: THREE.Object3D;
  pos0: THREE.Vector3;
  quat0: THREE.Quaternion;
  scale0: THREE.Vector3;
  pos1: THREE.Vector3;
  quat1: THREE.Quaternion;
  scale1: THREE.Vector3;
  /** 动画中途抬高的距离（父节点局部坐标），零件从上方越过别的零件，不会穿来穿去 */
  lift: THREE.Vector3;
}

interface Cell {
  /** 这一格放的零件（叠放时是一整种） */
  items: TileItem[];
  w: number;
  d: number;
  x: number;
  z: number;
}

const _pos = new THREE.Vector3();
const _quat = new THREE.Quaternion();
const _scale = new THREE.Vector3();

/** 摆正后的四种等价朝向（外接盒不变）：不动、绕上方向转 180°、绕长边翻面、绕宽边翻面 */
const ORIENTATIONS = [
  new THREE.Matrix4(),
  new THREE.Matrix4().makeRotationY(Math.PI),
  new THREE.Matrix4().makeRotationX(Math.PI),
  new THREE.Matrix4().makeRotationZ(Math.PI),
];

/** 零件摆正后的顶点采样（外接盒中心在原点） */
function alignedSamples(it: TileItem, max: number): Float64Array {
  const align = alignMatrix(it.obj, it.frame);
  const meshes: THREE.Mesh[] = [];
  forEachMesh(it.obj, (m) => meshes.push(m));
  let total = 0;
  for (const m of meshes) total += m.geometry.getAttribute('position')?.count ?? 0;
  const stride = Math.max(1, Math.ceil(total / max));
  const out: number[] = [];
  const v = new THREE.Vector3();
  const mat = new THREE.Matrix4();
  let k = 0;
  for (const m of meshes) {
    const pos = m.geometry.getAttribute('position');
    if (!pos) continue;
    m.updateWorldMatrix(true, false);
    mat.multiplyMatrices(align, m.matrixWorld);
    for (let i = 0; i < pos.count; i++, k++) {
      if (k % stride) continue;
      v.fromBufferAttribute(pos, i).applyMatrix4(mat);
      out.push(v.x, v.y, v.z);
    }
  }
  return Float64Array.from(out);
}

/** 候选点集（先做变换 R）到参考点集的平均最近距离 */
function matchScore(ref: Float64Array, cand: Float64Array, r: THREE.Matrix4): number {
  const e = r.elements;
  let sum = 0;
  const n = cand.length / 3;
  for (let i = 0; i < cand.length; i += 3) {
    const x0 = cand[i], y0 = cand[i + 1], z0 = cand[i + 2];
    const x = e[0] * x0 + e[4] * y0 + e[8] * z0;
    const y = e[1] * x0 + e[5] * y0 + e[9] * z0;
    const z = e[2] * x0 + e[6] * y0 + e[10] * z0;
    let best = Infinity;
    for (let j = 0; j < ref.length; j += 3) {
      const dx = ref[j] - x, dy = ref[j + 1] - y, dz = ref[j + 2] - z;
      const d = dx * dx + dy * dy + dz * dz;
      if (d < best) best = d;
    }
    sum += Math.sqrt(best);
  }
  return n ? sum / n : 0;
}

/**
 * 同一种零件按第一件的朝向统一：每件在 4 种等价朝向里挑和第一件最吻合的。
 * 优先不翻面（保持复杂面朝上），只有翻面明显更吻合时才翻。
 */
export function groupOrientationFixes(items: TileItem[]): Map<TileItem, THREE.Matrix4> {
  const fixes = new Map<TileItem, THREE.Matrix4>();
  const byGroup = new Map<number, TileItem[]>();
  for (const it of items) {
    const list = byGroup.get(it.group);
    if (list) list.push(it);
    else byGroup.set(it.group, [it]);
  }
  for (const list of byGroup.values()) {
    if (list.length < 2) continue;
    const ref = alignedSamples(list[0], 1500);
    if (!ref.length) continue;
    const diag = Math.hypot(...list[0].frame.size);
    for (let k = 1; k < list.length; k++) {
      const cand = alignedSamples(list[k], 160);
      if (!cand.length) continue;
      const scores = ORIENTATIONS.map((r) => matchScore(ref, cand, r));
      let best = scores[0] <= scores[1] ? 0 : 1;
      for (const i of [2, 3]) {
        if (scores[i] < scores[best] - Math.max(diag * 1e-3, scores[best] * 0.2)) best = i;
      }
      if (best !== 0) fixes.set(list[k], ORIENTATIONS[best]);
    }
  }
  return fixes;
}

export interface ProjectedTileAnchor {
  id: number;
  group: number;
  /** 归一化视口坐标 0..1（左上角为 0,0） */
  x: number;
  y: number;
  stacked: boolean;
}

export class TileController {
  readonly group = new THREE.Group();
  private readonly labelRenderer = new CSS2DRenderer();
  private units: Unit[] = [];
  /** 标注位置（世界坐标，格子前沿的中点）；叠放时一种零件一个 */
  private anchors: { id: number; group: number; position: THREE.Vector3 }[] = [];
  private stacked = false;
  private labels: { id: number; object: CSS2DObject }[] = [];
  private labelData: { parts: Map<number, TileLabel>; groups: Map<number, TileLabel> } | null = null;
  private labelsShown = false;
  /** 平铺后的范围、平铺前的范围（世界坐标），用来调整相机 */
  readonly target = new THREE.Box3();
  readonly rest = new THREE.Box3();

  constructor(
    container: HTMLElement,
    private readonly onLabelClick: (id: number) => void,
  ) {
    const dom = this.labelRenderer.domElement;
    Object.assign(dom.style, { position: 'absolute', inset: '0', pointerEvents: 'none', overflow: 'hidden' });
    dom.className = 'sl-tile-layer';
    container.appendChild(dom);
    this.group.name = 'tile-labels';
    this.group.userData.slInternal = true;
  }

  get active(): boolean {
    return this.units.length > 0;
  }

  /**
   * 计算平铺的目标位置。调用前零件必须处在原始位置（爆炸已经收回）。
   */
  prepare(items: TileItem[], options: TileOptions): void {
    this.reset();
    if (!items.length) return;

    this.rest.makeEmpty();
    for (const it of items) this.rest.union(boxOf(it.obj));
    const groundY = this.rest.min.y;
    const center = this.rest.getCenter(new THREE.Vector3());

    // 每一格：叠放时一种零件一格，否则一件一格（同一种挨着放）
    const sorted = [...items].sort((a, b) => a.group - b.group);
    const cells: Cell[] = [];
    for (const it of sorted) {
      const [L, W] = it.frame.size;
      const prev = cells[cells.length - 1];
      if (options.stack && prev && prev.items[0].group === it.group) prev.items.push(it);
      else cells.push({ items: [it], w: L, d: W, x: 0, z: 0 });
    }

    // 排成接近 16:10 的一块：每一排从左到右，放不下就换一排，同一排的前沿对齐
    const area = cells.reduce((s, c) => s + c.w * c.d, 0);
    const maxW = Math.max(...cells.map((c) => c.w));
    const rowWidth = Math.max(maxW, Math.sqrt(area * 1.6) * 1.25);
    const colGap = rowWidth * 0.035;
    // 排与排之间留出标注的位置
    const rowGap = rowWidth * 0.07;
    let x = 0;
    let z = 0;
    let rowDepth = 0;
    let row: Cell[] = [];
    let width = 0;
    const flush = () => {
      for (const c of row) c.z = z + rowDepth - c.d / 2;
      width = Math.max(width, x - colGap);
      z += rowDepth + rowGap;
      x = 0;
      rowDepth = 0;
      row = [];
    };
    for (const c of cells) {
      if (row.length && x + c.w > rowWidth) flush();
      c.x = x + c.w / 2;
      x += c.w + colGap;
      rowDepth = Math.max(rowDepth, c.d);
      row.push(c);
    }
    flush();
    const depth = z - rowGap;
    const ox = center.x - width / 2;
    const oz = center.z - depth / 2;

    const lift = Math.max(width, depth) * 0.12;
    const up = new THREE.Vector3(0, lift, 0);
    this.target.makeEmpty();
    // 同一种零件统一朝向：都跟第一件对齐（否则转了 180° / 翻面的同种件叠起来参差不齐）
    const fixes = groupOrientationFixes(sorted);
    for (const c of cells) {
      const cx = ox + c.x;
      const cz = oz + c.z;
      let y = groundY;
      for (const it of c.items) {
        const T = it.frame.size[2];
        const dest = new THREE.Vector3(cx, y + T / 2, cz);
        y += T * (options.stack ? 1.04 : 1);
        this.addUnit(it, dest, up, fixes.get(it));
      }
      this.target.expandByPoint(new THREE.Vector3(cx - c.w / 2, groundY, cz - c.d / 2));
      this.target.expandByPoint(new THREE.Vector3(cx + c.w / 2, y, cz + c.d / 2));
      // 标注放在格子前沿下方；叠放时整摞一个标注（挂在第一件上）
      const position = new THREE.Vector3(cx, groundY, cz + c.d / 2 + rowGap * 0.08);
      for (const it of options.stack ? c.items.slice(0, 1) : c.items) this.anchors.push({ id: it.obj.id, group: it.group, position });
    }
    this.stacked = options.stack;
    this.rebuildLabels();
  }

  private addUnit(it: TileItem, dest: THREE.Vector3, up: THREE.Vector3, fix?: THREE.Matrix4): void {
    const obj = it.obj;
    const parent = obj.parent;
    if (!parent) return;
    obj.updateWorldMatrix(true, false);
    // 目标世界矩阵 = 平移到格子 × 朝向修正 × 摆正 × 当前世界矩阵；再换算回父节点的局部坐标
    const world = new THREE.Matrix4().makeTranslation(dest.x, dest.y, dest.z);
    if (fix) world.multiply(fix);
    world.multiply(alignMatrix(obj, it.frame)).multiply(obj.matrixWorld);
    const parentInv = parent.matrixWorld.clone().invert();
    const local = parentInv.clone().multiply(world);
    const pos1 = new THREE.Vector3();
    const quat1 = new THREE.Quaternion();
    const scale1 = new THREE.Vector3();
    local.decompose(pos1, quat1, scale1);
    const lift = up.clone().applyMatrix3(new THREE.Matrix3().setFromMatrix4(parentInv));
    this.units.push({
      obj,
      pos0: obj.position.clone(),
      quat0: obj.quaternion.clone(),
      scale0: obj.scale.clone(),
      pos1,
      quat1,
      scale1,
      lift,
    });
  }

  /** factor：0 = 原始位置，1 = 平铺好 */
  apply(factor: number): void {
    const f = THREE.MathUtils.clamp(factor, 0, 1);
    const arc = Math.sin(Math.PI * f);
    for (const u of this.units) {
      _pos.lerpVectors(u.pos0, u.pos1, f).addScaledVector(u.lift, arc);
      _quat.slerpQuaternions(u.quat0, u.quat1, f);
      _scale.lerpVectors(u.scale0, u.scale1, f);
      u.obj.position.copy(_pos);
      u.obj.quaternion.copy(_quat);
      u.obj.scale.copy(_scale);
      u.obj.updateMatrixWorld(true);
    }
    this.labelsShown = f > 0.999;
    for (const l of this.labels) l.object.visible = this.labelsShown;
  }

  /** 恢复所有零件的原始变换 */
  reset(): void {
    for (const u of this.units) {
      u.obj.position.copy(u.pos0);
      u.obj.quaternion.copy(u.quat0);
      u.obj.scale.copy(u.scale0);
      u.obj.updateMatrixWorld(true);
    }
    this.units = [];
    this.anchors = [];
    this.clearLabels();
  }

  /** 设置标注文字：每件零件的（零件 id →）、叠放时每种零件的（种类序号 →）；传 null 不显示标注 */
  setLabels(data: { parts: Map<number, TileLabel>; groups: Map<number, TileLabel> } | null): void {
    this.labelData = data;
    this.rebuildLabels();
  }

  private clearLabels(): void {
    for (const l of this.labels) {
      l.object.element.remove();
      this.group.remove(l.object);
    }
    this.labels = [];
  }

  private rebuildLabels(): void {
    this.clearLabels();
    if (!this.labelData) return;
    for (const { id, group, position } of this.anchors) {
      const data = this.stacked ? this.labelData.groups.get(group) : this.labelData.parts.get(id);
      if (!data) continue;
      const el = document.createElement('div');
      el.className = 'sl-tile-label';
      const title = document.createElement('b');
      title.textContent = data.title;
      el.appendChild(title);
      if (data.detail) {
        const detail = document.createElement('span');
        detail.textContent = data.detail;
        el.appendChild(detail);
      }
      el.addEventListener('click', () => this.onLabelClick(id));
      const label = new CSS2DObject(el);
      label.center.set(0.5, 0);
      label.position.copy(position);
      label.visible = this.labelsShown;
      this.group.add(label);
      this.labels.push({ id, object: label });
    }
    this.applyHighlight();
  }

  private highlight = new Set<number>();

  /** 高亮这些零件的标注（选中的零件；叠放时传整种零件的 id） */
  setHighlight(ids: Set<number>): void {
    this.highlight = ids;
    this.applyHighlight();
  }

  private applyHighlight(): void {
    for (const l of this.labels) l.object.element.classList.toggle('selected', this.highlight.has(l.id));
  }

  setSize(width: number, height: number): void {
    this.labelRenderer.setSize(width, height);
  }

  render(camera: THREE.Camera): void {
    if (!this.labels.length) return;
    this.labelRenderer.render(this.group as unknown as THREE.Scene, camera);
    if (this.labelsShown) this.avoidOverlap();
  }

  /** 标注互相压住时只留一个：选中的优先，其次按清单顺序（大的板件在前） */
  private avoidOverlap(): void {
    const placed: DOMRect[] = [];
    const order = [...this.labels].sort((a, b) => Number(this.highlight.has(b.id)) - Number(this.highlight.has(a.id)));
    for (const l of order) {
      const el = l.object.element;
      el.style.visibility = '';
      if (el.style.display === 'none') continue;
      const r = el.getBoundingClientRect();
      const overlaps = placed.some((p) => r.left < p.right + 3 && r.right > p.left - 3 && r.top < p.bottom + 2 && r.bottom > p.top - 2);
      if (overlaps) el.style.visibility = 'hidden';
      else placed.push(r);
    }
  }

  /** 把平铺零件的标注锚点投影为归一化视口坐标（0..1），用于 BOM PDF 总览图绘制可选零件名称与编号 */
  getProjectedAnchors(camera: THREE.Camera): ProjectedTileAnchor[] {
    if (!this.anchors.length) return [];
    camera.updateMatrixWorld();
    const out: ProjectedTileAnchor[] = [];
    const p = new THREE.Vector3();
    for (const a of this.anchors) {
      p.copy(a.position).project(camera);
      if (p.z < -1 || p.z > 1) continue;
      const x = (p.x + 1) * 0.5;
      const y = (1 - p.y) * 0.5;
      if (x < -0.05 || x > 1.05 || y < -0.05 || y > 1.05) continue;
      out.push({ id: a.id, group: a.group, x, y, stacked: this.stacked });
    }
    return out;
  }

  dispose(): void {
    this.reset();
    this.labelRenderer.domElement.remove();
  }
}
