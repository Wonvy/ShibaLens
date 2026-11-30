/**
 * 快速测量（和 AutoCAD 的「快速测量」一样）：鼠标在图纸上移动时，
 * 从光标向左右、上下各打一条射线，找到最近的线，实时标出水平和竖直方向的净距。
 *
 * - 在屏幕空间里求交（每次相机变化重新投影一遍线段，鼠标移动时只做 O(n) 的求交）
 * - 距离按命中线段上的世界坐标算，所以和缩放无关、单位正确
 * - 用一层 SVG 叠在画布上画尺寸线，不影响 3D 场景和截图
 */
import * as THREE from 'three';
import type { MeasureFormatter } from './types';

const SVG_NS = 'http://www.w3.org/2000/svg';

export interface QuickHit {
  /** 屏幕坐标（容器内 CSS 像素） */
  x: number;
  y: number;
  /** 命中点的世界坐标 */
  world: THREE.Vector3;
  /** 命中的线（用于固定成正式测量时做锚点） */
  object: THREE.Object3D;
  /** 命中线段在屏幕上的两个端点 */
  seg: [number, number, number, number];
}

export interface QuickResult {
  left: QuickHit | null;
  right: QuickHit | null;
  up: QuickHit | null;
  down: QuickHit | null;
}

interface SegmentSource {
  /** 世界坐标线段，每 6 个数一段 */
  world: Float32Array;
  /** 每段属于哪个对象 */
  owners: THREE.Object3D[];
}

export class QuickMeasure {
  readonly element: SVGSVGElement;
  private source: SegmentSource | null = null;
  private screen: Float32Array | null = null;
  private projectedFor = new THREE.Matrix4();
  private projectedSize = { w: 0, h: 0 };
  private last: QuickResult | null = null;

  constructor(container: HTMLElement) {
    this.element = document.createElementNS(SVG_NS, 'svg');
    this.element.setAttribute('class', 'sl-quick');
    Object.assign(this.element.style, { position: 'absolute', inset: '0', width: '100%', height: '100%', pointerEvents: 'none', overflow: 'visible' });
    container.appendChild(this.element);
  }

  /** 模型变了（加载、显隐、爆炸）时重新收集线段 */
  setSource(source: SegmentSource | null): void {
    this.source = source;
    this.screen = null;
  }

  hasSource(): boolean {
    return !!this.source && this.source.world.length > 0;
  }

  private project(camera: THREE.Camera, w: number, h: number): Float32Array {
    const m = new THREE.Matrix4().multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    if (this.screen && m.equals(this.projectedFor) && this.projectedSize.w === w && this.projectedSize.h === h) return this.screen;
    const src = this.source!.world;
    const out = new Float32Array((src.length / 3) * 2);
    const e = m.elements;
    for (let i = 0, j = 0; i < src.length; i += 3, j += 2) {
      const x = src[i], y = src[i + 1], z = src[i + 2];
      const cw = e[3] * x + e[7] * y + e[11] * z + e[15];
      out[j] = (((e[0] * x + e[4] * y + e[8] * z + e[12]) / cw + 1) / 2) * w;
      out[j + 1] = ((1 - (e[1] * x + e[5] * y + e[9] * z + e[13]) / cw) / 2) * h;
    }
    this.screen = out;
    this.projectedFor.copy(m);
    this.projectedSize = { w, h };
    return out;
  }

  /** 从屏幕点 (px, py) 向四个方向找最近的线 */
  measure(px: number, py: number, camera: THREE.Camera, w: number, h: number): QuickResult {
    const result: QuickResult = { left: null, right: null, up: null, down: null };
    if (!this.source || !this.source.world.length) return result;
    const s = this.project(camera, w, h);
    let best = { left: -Infinity, right: Infinity, up: -Infinity, down: Infinity };
    const idx = { left: -1, right: -1, up: -1, down: -1 };
    const par = { left: 0, right: 0, up: 0, down: 0 };
    for (let i = 0; i < s.length; i += 4) {
      const x1 = s[i], y1 = s[i + 1], x2 = s[i + 2], y2 = s[i + 3];
      // 水平射线 y = py
      if ((y1 - py) * (y2 - py) <= 0 && y1 !== y2) {
        const t = (py - y1) / (y2 - y1);
        const x = x1 + (x2 - x1) * t;
        if (x > px + 0.5 && x < best.right) {
          best.right = x;
          idx.right = i;
          par.right = t;
        } else if (x < px - 0.5 && x > best.left) {
          best.left = x;
          idx.left = i;
          par.left = t;
        }
      }
      // 竖直射线 x = px
      if ((x1 - px) * (x2 - px) <= 0 && x1 !== x2) {
        const t = (px - x1) / (x2 - x1);
        const y = y1 + (y2 - y1) * t;
        if (y > py + 0.5 && y < best.down) {
          best.down = y;
          idx.down = i;
          par.down = t;
        } else if (y < py - 0.5 && y > best.up) {
          best.up = y;
          idx.up = i;
          par.up = t;
        }
      }
    }
    const src = this.source.world;
    const hit = (dir: keyof QuickResult, x: number, y: number): QuickHit | null => {
      const i = idx[dir];
      if (i < 0) return null;
      const k = (i / 4) * 6;
      const t = par[dir];
      const world = new THREE.Vector3(
        src[k] + (src[k + 3] - src[k]) * t,
        src[k + 1] + (src[k + 4] - src[k + 1]) * t,
        src[k + 2] + (src[k + 5] - src[k + 2]) * t,
      );
      return { x, y, world, object: this.source!.owners[i / 4], seg: [s[i], s[i + 1], s[i + 2], s[i + 3]] };
    };
    result.left = hit('left', best.left, py);
    result.right = hit('right', best.right, py);
    result.up = hit('up', px, best.up);
    result.down = hit('down', px, best.down);
    return result;
  }

  /** 画出尺寸线和数值 */
  draw(px: number, py: number, r: QuickResult, formatter: MeasureFormatter | null, color: string): void {
    this.last = r;
    const svg = this.element;
    svg.replaceChildren();
    const fmt = (v: number) => (formatter ? formatter.length(v) : v.toFixed(2));
    const add = (tag: string, attrs: Record<string, string | number>) => {
      const node = document.createElementNS(SVG_NS, tag);
      for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, String(v));
      svg.appendChild(node);
      return node;
    };
    // 命中的线高亮
    for (const h of [r.left, r.right, r.up, r.down]) {
      if (!h) continue;
      add('line', { x1: h.seg[0], y1: h.seg[1], x2: h.seg[2], y2: h.seg[3], stroke: color, 'stroke-width': 3, 'stroke-opacity': 0.35, 'stroke-linecap': 'round' });
    }
    const dim = (a: QuickHit, b: QuickHit, horizontal: boolean) => {
      add('line', { x1: a.x, y1: a.y, x2: b.x, y2: b.y, stroke: color, 'stroke-width': 1.25 });
      // 两端的短竖线（尺寸界线）
      for (const p of [a, b]) {
        if (horizontal) add('line', { x1: p.x, y1: p.y - 5, x2: p.x, y2: p.y + 5, stroke: color, 'stroke-width': 1.25 });
        else add('line', { x1: p.x - 5, y1: p.y, x2: p.x + 5, y2: p.y, stroke: color, 'stroke-width': 1.25 });
        add('circle', { cx: p.x, cy: p.y, r: 2.5, fill: color });
      }
      const text = fmt(a.world.distanceTo(b.world));
      const mx = (a.x + b.x) / 2;
      const my = (a.y + b.y) / 2;
      const tx = horizontal ? mx : px + 10;
      const ty = horizontal ? py - 10 : my;
      const label = add('g', { class: 'sl-quick-label', transform: `translate(${tx} ${ty})` });
      const w = text.length * 7 + 12;
      const rect = document.createElementNS(SVG_NS, 'rect');
      for (const [k, v] of Object.entries({ x: horizontal ? -w / 2 : 0, y: -10, width: w, height: 20, rx: 6, fill: color })) rect.setAttribute(k, String(v));
      const t = document.createElementNS(SVG_NS, 'text');
      for (const [k, v] of Object.entries({ x: horizontal ? 0 : w / 2, y: 4, 'text-anchor': 'middle', fill: '#fff' })) t.setAttribute(k, String(v));
      t.textContent = text;
      label.append(rect, t);
    };
    if (r.left && r.right) dim(r.left, r.right, true);
    if (r.up && r.down) dim(r.up, r.down, false);
    // 光标处的小十字
    add('circle', { cx: px, cy: py, r: 3, fill: 'none', stroke: color, 'stroke-width': 1.25 });
  }

  /** 最近一次的结果（点击时固定成正式测量用） */
  lastResult(): QuickResult | null {
    return this.last;
  }

  clear(): void {
    this.last = null;
    this.element.replaceChildren();
  }

  dispose(): void {
    this.element.remove();
  }
}
