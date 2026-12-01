import * as THREE from 'three';
import { CSS2DObject, CSS2DRenderer } from 'three/examples/jsm/renderers/CSS2DRenderer.js';
import { LineMaterial } from 'three/examples/jsm/lines/LineMaterial.js';
import { LineSegments2 } from 'three/examples/jsm/lines/LineSegments2.js';
import { LineSegmentsGeometry } from 'three/examples/jsm/lines/LineSegmentsGeometry.js';
import type { MeasureFormatter, MeasureTool, Measurement, SnapKind } from './types';

/**
 * 测量：距离、角度、三点定圆（半径/直径）、点坐标。
 *
 * 测量点「挂」在被点中的零件上（保存零件局部坐标），爆炸、改变上方向时测量线跟着零件走；
 * 数值在创建时按模型坐标计算并固定下来。
 * 文字标签用 CSS2DRenderer 叠加在画布上，跟随 UI 主题样式。
 */

export interface MeasureAnchor {
  object: THREE.Object3D;
  local: THREE.Vector3;
}

export interface SnapPoint {
  world: THREE.Vector3;
  kind: SnapKind;
  anchor: MeasureAnchor;
}

const REQUIRED: Record<MeasureTool, number> = { distance: 2, angle: 3, radius: 3, point: 1, quick: 0 };

interface Item {
  data: Measurement;
  anchors: MeasureAnchor[];
  line: LineSegments2 | null;
  label: CSS2DObject;
  dots: CSS2DObject[];
}

const DEFAULT_FORMATTER: MeasureFormatter = {
  length: (v) => v.toFixed(2),
  angle: (d) => `${d.toFixed(1)}°`,
  point: (p) => p.map((v) => v.toFixed(2)).join(', '),
};

function el(className: string, text = ''): HTMLDivElement {
  const div = document.createElement('div');
  div.className = className;
  div.textContent = text;
  return div;
}

function worldOf(a: MeasureAnchor, out = new THREE.Vector3()): THREE.Vector3 {
  return out.copy(a.local).applyMatrix4(a.object.matrixWorld);
}

/** 三点确定的圆：返回圆心、半径和法向；三点共线时返回 null */
export function circleFrom3(a: THREE.Vector3, b: THREE.Vector3, c: THREE.Vector3) {
  const ac = a.clone().sub(c);
  const bc = b.clone().sub(c);
  const n = ac.clone().cross(bc);
  const n2 = n.lengthSq();
  // 三点（几乎）共线：两向量夹角的正弦平方小于 1e-12
  if (n2 <= 1e-12 * ac.lengthSq() * bc.lengthSq()) return null;
  const term = bc.clone().multiplyScalar(ac.lengthSq()).sub(ac.clone().multiplyScalar(bc.lengthSq())).cross(n);
  const center = c.clone().add(term.divideScalar(2 * n2));
  return { center, radius: center.distanceTo(a), normal: n.normalize() };
}

export class MeasureController {
  readonly group = new THREE.Group();
  private readonly labelRenderer = new CSS2DRenderer();
  private readonly material = new LineMaterial({ linewidth: 2, depthTest: false, transparent: true, worldUnits: false });
  private readonly pendingMaterial = new LineMaterial({ linewidth: 1.5, depthTest: false, transparent: true, opacity: 0.75, worldUnits: false });
  private items: Item[] = [];
  private pending: MeasureAnchor[] = [];
  private pendingLine: LineSegments2;
  private pendingLabel: CSS2DObject;
  private pendingDots: CSS2DObject[] = [];
  private hover: SnapPoint | null = null;
  private readonly hoverMarker: CSS2DObject;
  private readonly toModel = new THREE.Matrix4();
  private originOffset: [number, number, number] = [0, 0, 0];
  private nextId = 1;
  private formatter: MeasureFormatter = DEFAULT_FORMATTER;
  tool: MeasureTool | null = null;

  constructor(container: HTMLElement) {
    const dom = this.labelRenderer.domElement;
    Object.assign(dom.style, { position: 'absolute', inset: '0', pointerEvents: 'none', overflow: 'hidden' });
    dom.className = 'sl-measure-layer';
    container.appendChild(dom);

    this.group.name = 'measurements';
    this.group.userData.slInternal = true;
    this.group.renderOrder = 1000;

    this.pendingLine = new LineSegments2(new LineSegmentsGeometry(), this.pendingMaterial);
    this.pendingLine.renderOrder = 1000;
    this.pendingLine.frustumCulled = false;
    this.pendingLine.visible = false;
    this.group.add(this.pendingLine);

    this.pendingLabel = new CSS2DObject(el('sl-measure-label pending'));
    this.pendingLabel.visible = false;
    this.group.add(this.pendingLabel);

    this.hoverMarker = new CSS2DObject(el('sl-snap'));
    this.hoverMarker.visible = false;
    this.group.add(this.hoverMarker);
  }

  setSize(width: number, height: number): void {
    this.labelRenderer.setSize(width, height);
    this.material.resolution.set(width, height);
    this.pendingMaterial.resolution.set(width, height);
  }

  setColor(color: string): void {
    this.material.color.set(color);
    this.pendingMaterial.color.set(color);
  }

  /** 世界坐标 → 模型坐标（去掉 Z 轴朝上的显示旋转） */
  setModelSpace(worldToModel: THREE.Matrix4): void {
    this.toModel.copy(worldToModel);
  }

  /** 大坐标图纸的中心化偏移（测量坐标输出时自动加回） */
  setOriginOffset(offset?: [number, number, number]): void {
    this.originOffset = offset ? [offset[0], offset[1], offset[2]] : [0, 0, 0];
  }

  setFormatter(formatter: MeasureFormatter): void {
    this.formatter = formatter;
    for (const item of this.items) item.label.element.textContent = this.labelText(item.data);
  }

  setTool(tool: MeasureTool | null): void {
    if (tool === this.tool) return;
    this.tool = tool;
    this.cancelPending();
    this.setHover(null);
  }

  get pendingCount(): number {
    return this.pending.length;
  }

  hasContent(): boolean {
    return this.items.length > 0 || this.pending.length > 0 || this.hover !== null;
  }

  setHover(snap: SnapPoint | null): void {
    this.hover = snap;
    const marker = this.hoverMarker;
    marker.visible = !!snap;
    if (snap) {
      marker.position.copy(snap.world);
      marker.element.className = `sl-snap sl-snap-${snap.kind}`;
    }
  }

  /** 添加一个测量点；凑齐所需点数时返回新建的测量结果 */
  addPoint(snap: SnapPoint): Measurement | null {
    if (!this.tool) return null;
    this.pending.push(snap.anchor);
    const dot = new CSS2DObject(el('sl-measure-dot'));
    this.pendingDots.push(dot);
    this.group.add(dot);
    if (this.pending.length < REQUIRED[this.tool]) return null;

    const anchors = this.pending;
    const data = this.compute(this.tool, anchors);
    this.cancelPending();
    if (!data) return null;
    this.items.push(this.createItem(data, anchors));
    return data;
  }

  /** 直接对已知圆/弧生成半径测量（点选 DXF/DWG 圆弧或快速测量固定圆弧用） */
  addCircleMeasurement(
    centerWorld: THREE.Vector3,
    radius: number,
    normal: THREE.Vector3,
    object: THREE.Object3D,
    arc?: { startAngle: number; endAngle: number; uAxis: THREE.Vector3; vAxis: THREE.Vector3 },
  ): Measurement {
    this.cancelPending();
    const n = normal.clone().normalize();
    let u: THREE.Vector3;
    let v: THREE.Vector3;
    if (arc) {
      u = arc.uAxis.clone().normalize();
      v = arc.vAxis.clone().normalize();
    } else {
      const ref = Math.abs(n.x) < 0.9 ? new THREE.Vector3(1, 0, 0) : new THREE.Vector3(0, 1, 0);
      u = new THREE.Vector3().crossVectors(n, ref).normalize();
      v = new THREE.Vector3().crossVectors(n, u).normalize();
    }
    const sweep = arc ? arc.endAngle - arc.startAngle : Math.PI * 2;
    const isPartial = !!arc && sweep > 1e-4 && sweep < Math.PI * 2 - 1e-4;
    const ptAt = (ang: number) =>
      centerWorld.clone().addScaledVector(u, Math.cos(ang) * radius).addScaledVector(v, Math.sin(ang) * radius);
    const p0 = isPartial ? ptAt(arc.startAngle) : centerWorld.clone().addScaledVector(u, radius);
    const p1 = isPartial ? ptAt(arc.startAngle + sweep * 0.5) : centerWorld.clone().addScaledVector(v, radius);
    const p2 = isPartial ? ptAt(arc.endAngle) : centerWorld.clone().addScaledVector(u, -radius);
    const anchorOf = (w: THREE.Vector3): MeasureAnchor => ({ object, local: object.worldToLocal(w.clone()) });
    const anchors = [anchorOf(p0), anchorOf(p1), anchorOf(p2)];
    const id = this.nextId++;
    const data: Measurement = {
      id,
      tool: 'radius',
      points: [this.modelPoint(p0), this.modelPoint(p1), this.modelPoint(p2)],
      radius,
      center: this.modelPoint(centerWorld),
      ...(isPartial ? { arcLength: radius * sweep, sweepAngle: THREE.MathUtils.radToDeg(sweep) } : {}),
    };
    this.items.push(this.createItem(data, anchors));
    return data;
  }

  cancelPending(): void {
    this.pending = [];
    for (const d of this.pendingDots) this.group.remove(d);
    this.pendingDots = [];
    this.pendingLine.visible = false;
    this.pendingLabel.visible = false;
  }

  list(): Measurement[] {
    return this.items.map((i) => i.data);
  }

  remove(id: number): void {
    const idx = this.items.findIndex((i) => i.data.id === id);
    if (idx < 0) return;
    this.disposeItem(this.items[idx]);
    this.items.splice(idx, 1);
  }

  clear(): void {
    for (const item of this.items) this.disposeItem(item);
    this.items = [];
    this.cancelPending();
    this.setHover(null);
  }

  private disposeItem(item: Item): void {
    if (item.line) {
      this.group.remove(item.line);
      item.line.geometry.dispose();
    }
    this.group.remove(item.label);
    for (const d of item.dots) this.group.remove(d);
  }

  private modelPoint(world: THREE.Vector3): [number, number, number] {
    const p = world.clone().applyMatrix4(this.toModel);
    return [p.x + this.originOffset[0], p.y + this.originOffset[1], p.z + this.originOffset[2]];
  }

  private compute(tool: MeasureTool, anchors: MeasureAnchor[]): Measurement | null {
    const w = anchors.map((a) => worldOf(a));
    const points = w.map((p) => this.modelPoint(p));
    const id = this.nextId++;
    switch (tool) {
      case 'distance': {
        const [a, b] = points;
        const delta: [number, number, number] = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
        return { id, tool, points, distance: Math.hypot(...delta), delta };
      }
      case 'angle': {
        const v1 = w[0].clone().sub(w[1]);
        const v2 = w[2].clone().sub(w[1]);
        if (v1.lengthSq() === 0 || v2.lengthSq() === 0) return null;
        return { id, tool, points, angle: THREE.MathUtils.radToDeg(v1.angleTo(v2)) };
      }
      case 'radius': {
        const c = circleFrom3(w[0], w[1], w[2]);
        if (!c) return null;
        return { id, tool, points, radius: c.radius, center: this.modelPoint(c.center) };
      }
      case 'point':
        return { id, tool, points };
      case 'quick':
        return null; // 快速测量不直接产生结果，点击时转成距离测量
    }
  }

  private labelText(m: Measurement): string {
    const f = this.formatter;
    switch (m.tool) {
      case 'distance':
        return f.length(m.distance ?? 0);
      case 'angle':
        return f.angle(m.angle ?? 0);
      case 'radius':
        if (m.arcLength !== undefined && m.sweepAngle !== undefined) {
          return `R ${f.length(m.radius ?? 0)} · ${f.angle(m.sweepAngle)} · L ${f.length(m.arcLength)}`;
        }
        return `R ${f.length(m.radius ?? 0)} · Ø ${f.length((m.radius ?? 0) * 2)}`;
      case 'point':
        return f.point(m.points[0]);
      case 'quick':
        return '';
    }
  }

  private createItem(data: Measurement, anchors: MeasureAnchor[]): Item {
    const line = data.tool === 'point' ? null : new LineSegments2(new LineSegmentsGeometry(), this.material);
    if (line) {
      line.renderOrder = 1000;
      line.frustumCulled = false;
      this.group.add(line);
    }
    const label = new CSS2DObject(el(`sl-measure-label tool-${data.tool}`, this.labelText(data)));
    this.group.add(label);
    const dotCount = data.tool === 'radius' ? 4 : anchors.length;
    const dots = Array.from({ length: dotCount }, (_, i) => new CSS2DObject(el(i === 3 ? 'sl-measure-dot center' : 'sl-measure-dot')));
    dots.forEach((d) => this.group.add(d));
    const item: Item = { data, anchors, line, label, dots };
    this.layout(item);
    return item;
  }

  /** 根据锚点当前的世界坐标摆放线和标签（零件移动后调用） */
  private layout(item: Item): void {
    const w = item.anchors.map((a) => worldOf(a));
    item.dots.forEach((d, i) => w[i] && d.position.copy(w[i]));
    const positions: number[] = [];
    switch (item.data.tool) {
      case 'distance':
        positions.push(...w[0].toArray(), ...w[1].toArray());
        item.label.position.copy(w[0]).lerp(w[1], 0.5);
        break;
      case 'angle':
        positions.push(...w[1].toArray(), ...w[0].toArray(), ...w[1].toArray(), ...w[2].toArray());
        item.label.position.copy(w[1]);
        break;
      case 'radius': {
        const c = circleFrom3(w[0], w[1], w[2]);
        if (!c) break;
        const u = w[0].clone().sub(c.center).normalize();
        const v = c.normal.clone().cross(u);
        const sweepDeg = item.data.sweepAngle;
        if (sweepDeg !== undefined && sweepDeg < 359.5) {
          const sweepRad = THREE.MathUtils.degToRad(sweepDeg);
          const midVec = w[1].clone().sub(c.center);
          const tau = Math.PI * 2;
          const t1Pos = (((Math.atan2(v.dot(midVec), u.dot(midVec)) % tau) + tau) % tau);
          const t1Neg = tau - t1Pos;
          if (Math.abs(t1Neg - sweepRad * 0.5) < Math.abs(t1Pos - sweepRad * 0.5)) v.negate();
          const seg = Math.max(12, Math.round((sweepRad / tau) * 96));
          let prev = w[0].clone();
          for (let i = 1; i <= seg; i++) {
            const t = (i / seg) * sweepRad;
            const p = c.center.clone().addScaledVector(u, Math.cos(t) * c.radius).addScaledVector(v, Math.sin(t) * c.radius);
            positions.push(...prev.toArray(), ...p.toArray());
            prev = p;
          }
          positions.push(...c.center.toArray(), ...w[1].toArray());
          item.label.position.copy(w[1]);
          item.dots[3]?.position.copy(c.center);
        } else {
          const seg = 96;
          let prev = w[0].clone();
          for (let i = 1; i <= seg; i++) {
            const t = (i / seg) * Math.PI * 2;
            const p = c.center.clone().addScaledVector(u, Math.cos(t) * c.radius).addScaledVector(v, Math.sin(t) * c.radius);
            positions.push(...prev.toArray(), ...p.toArray());
            prev = p;
          }
          positions.push(...c.center.toArray(), ...w[0].toArray());
          item.label.position.copy(w[0]);
          item.dots[3]?.position.copy(c.center);
        }
        break;
      }
      case 'point':
        item.label.position.copy(w[0]);
        break;
    }
    if (item.line && positions.length) item.line.geometry.setPositions(positions);
  }

  /** 每帧渲染前调用：跟随零件位置、更新待完成测量的橡皮筋线 */
  update(): void {
    for (const item of this.items) this.layout(item);
    this.pending.forEach((a, i) => this.pendingDots[i]?.position.copy(worldOf(a)));

    const tool = this.tool;
    const last = this.pending[this.pending.length - 1];
    if (tool && last && this.hover && tool !== 'point') {
      const from = worldOf(last);
      const to = this.hover.world;
      const positions = [...from.toArray(), ...to.toArray()];
      if (tool !== 'distance' && this.pending.length === 2) {
        positions.push(...worldOf(this.pending[0]).toArray(), ...from.toArray());
      }
      this.pendingLine.geometry.setPositions(positions);
      this.pendingLine.visible = true;
      if (tool === 'distance') {
        const a = this.modelPoint(from);
        const b = this.modelPoint(to);
        this.pendingLabel.element.textContent = this.formatter.length(Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]));
        this.pendingLabel.position.copy(from).lerp(to, 0.5);
        this.pendingLabel.visible = true;
      } else {
        this.pendingLabel.visible = false;
      }
    } else {
      this.pendingLine.visible = false;
      this.pendingLabel.visible = false;
    }
  }

  render(camera: THREE.Camera): void {
    this.labelRenderer.render(this.group as unknown as THREE.Scene, camera);
  }

  dispose(): void {
    this.clear();
    this.pendingLine.geometry.dispose();
    this.material.dispose();
    this.pendingMaterial.dispose();
    this.labelRenderer.domElement.remove();
  }
}
