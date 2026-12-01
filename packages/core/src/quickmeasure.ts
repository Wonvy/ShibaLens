/**
 * 快速测量（和 AutoCAD 的「快速测量」一样）：鼠标在图纸上移动时，
 * - 悬停圆 / 圆弧（含多段线凸度弧、退化折线圆弧）：直接显示半径、直径、圆心距或弧长与圆心角；
 * - 悬停图形内部或线间：向左右、上下打射线，实时标出净距与夹角 / 直角符号；
 * - 悬停斜线或外轮廓边：直接标出线段总长与倾角。
 *
 * 点击可把当前显示的距离 / 圆弧半径 / 角度 / 线段长度固定成正式测量。
 */
import * as THREE from 'three';
import { circleFrom3 } from './measure';
import type { MeasureFormatter } from './types';

const SVG_NS = 'http://www.w3.org/2000/svg';
const GRID = 32;
const TAU = Math.PI * 2;
const ARC_HIT_PX = 10;
const SEG_HIT_PX = 7;
const CORNER_HIT_PX = 20;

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

export interface QuickCircleSource {
  center: THREE.Vector3;
  radius: number;
  uAxis: THREE.Vector3;
  vAxis: THREE.Vector3;
  normal: THREE.Vector3;
  startAngle?: number;
  endAngle?: number;
  object: THREE.Object3D;
}

export interface QuickArcHit {
  centerWorld: THREE.Vector3;
  centerScreen: [number, number];
  pointWorld: THREE.Vector3;
  pointScreen: [number, number];
  radius: number;
  normal: THREE.Vector3;
  uAxis: THREE.Vector3;
  vAxis: THREE.Vector3;
  startAngle?: number;
  endAngle?: number;
  sweepDeg: number;
  arcLength: number;
  curveScreen: [number, number][];
  object: THREE.Object3D;
}

export interface QuickAngleHit {
  vertexScreen: [number, number];
  vertexWorld: THREE.Vector3;
  dir1Screen: [number, number];
  dir2Screen: [number, number];
  p1World: THREE.Vector3;
  p2World: THREE.Vector3;
  angleDeg: number;
  rightAngle: boolean;
  directHover?: boolean;
  object: THREE.Object3D;
}

export interface QuickSegmentHit {
  aWorld: THREE.Vector3;
  bWorld: THREE.Vector3;
  aScreen: [number, number];
  bScreen: [number, number];
  length: number;
  tiltDeg: number;
  slanted: boolean;
  object: THREE.Object3D;
}

export interface QuickResult {
  left: QuickHit | null;
  right: QuickHit | null;
  up: QuickHit | null;
  down: QuickHit | null;
  arc?: QuickArcHit | null;
  angles?: QuickAngleHit[];
  segment?: QuickSegmentHit | null;
}

interface SegmentSource {
  /** 世界坐标线段，每 6 个数一段 */
  world: Float32Array;
  /** 每段属于哪个对象 */
  owners: THREE.Object3D[];
  /** 可见圆 / 圆弧元数据 */
  circles?: QuickCircleSource[];
}

function normPos(rad: number): number {
  return ((rad % TAU) + TAU) % TAU;
}

function projectPoint(x: number, y: number, z: number, e: number[], w: number, h: number): [number, number] | null {
  const cw = e[3] * x + e[7] * y + e[11] * z + e[15];
  if (!Number.isFinite(cw) || Math.abs(cw) < 1e-12) return null;
  const sx = (((e[0] * x + e[4] * y + e[8] * z + e[12]) / cw + 1) / 2) * w;
  const sy = ((1 - (e[1] * x + e[5] * y + e[9] * z + e[13]) / cw) / 2) * h;
  return Number.isFinite(sx) && Number.isFinite(sy) ? [sx, sy] : null;
}

function distToSegmentSq(px: number, py: number, x1: number, y1: number, x2: number, y2: number): { distSq: number; t: number; qx: number; qy: number } {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const lenSq = dx * dx + dy * dy;
  const t = lenSq > 1e-9 ? Math.max(0, Math.min(1, ((px - x1) * dx + (py - y1) * dy) / lenSq)) : 0;
  const qx = x1 + dx * t;
  const qy = y1 + dy * t;
  return { distSq: (px - qx) * (px - qx) + (py - qy) * (py - qy), t, qx, qy };
}

function readWorldSeg(src: Float32Array, segIdx: number): [THREE.Vector3, THREE.Vector3] {
  const k = segIdx * 6;
  return [new THREE.Vector3(src[k], src[k + 1], src[k + 2]), new THREE.Vector3(src[k + 3], src[k + 4], src[k + 5])];
}

export class QuickMeasure {
  readonly element: SVGSVGElement;
  private source: SegmentSource | null = null;
  private screen: Float32Array | null = null;
  private grid: number[][] | null = null;
  private visited: Uint32Array = new Uint32Array(0);
  private visitStamp = 1;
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
    this.grid = null;
  }

  hasSource(): boolean {
    return !!this.source && (this.source.world.length > 0 || (this.source.circles?.length ?? 0) > 0);
  }

  private nextStamp(): number {
    this.visitStamp = (this.visitStamp + 1) >>> 0;
    if (this.visitStamp === 0) {
      this.visited.fill(0);
      this.visitStamp = 1;
    }
    return this.visitStamp;
  }

  private project(camera: THREE.Camera, w: number, h: number): { screen: Float32Array; grid: number[][]; matrix: THREE.Matrix4 } {
    const m = new THREE.Matrix4().multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    if (this.screen && this.grid && m.equals(this.projectedFor) && this.projectedSize.w === w && this.projectedSize.h === h) {
      return { screen: this.screen, grid: this.grid, matrix: this.projectedFor };
    }
    const src = this.source!.world;
    const out = new Float32Array((src.length / 3) * 2);
    const e = m.elements;
    for (let i = 0, j = 0; i < src.length; i += 3, j += 2) {
      const x = src[i], y = src[i + 1], z = src[i + 2];
      const cw = e[3] * x + e[7] * y + e[11] * z + e[15];
      out[j] = (((e[0] * x + e[4] * y + e[8] * z + e[12]) / cw + 1) / 2) * w;
      out[j + 1] = ((1 - (e[1] * x + e[5] * y + e[9] * z + e[13]) / cw) / 2) * h;
    }

    const grid: number[][] = Array.from({ length: GRID * GRID }, () => []);
    const cw = Math.max(w, 1) / GRID;
    const ch = Math.max(h, 1) / GRID;
    const clampCell = (v: number) => (v < 0 ? 0 : v >= GRID ? GRID - 1 : v);

    const segCount = out.length / 4;
    if (this.visited.length < segCount) this.visited = new Uint32Array(segCount);

    for (let segIdx = 0; segIdx < segCount; segIdx++) {
      const i = segIdx * 4;
      const x1 = out[i], y1 = out[i + 1], x2 = out[i + 2], y2 = out[i + 3];
      if (!Number.isFinite(x1) || !Number.isFinite(y1) || !Number.isFinite(x2) || !Number.isFinite(y2)) continue;
      const minX = Math.min(x1, x2);
      const maxX = Math.max(x1, x2);
      const minY = Math.min(y1, y2);
      const maxY = Math.max(y1, y2);
      if (maxX < 0 || minX > w || maxY < 0 || minY > h) continue;

      const gx0 = clampCell(Math.floor(minX / cw));
      const gx1 = clampCell(Math.floor(maxX / cw));
      const dx = x2 - x1;

      if (Math.abs(dx) < 1e-6) {
        const gy0 = clampCell(Math.floor(minY / ch));
        const gy1 = clampCell(Math.floor(maxY / ch));
        for (let gy = gy0; gy <= gy1; gy++) grid[gy * GRID + gx0].push(segIdx);
      } else {
        for (let gx = gx0; gx <= gx1; gx++) {
          const xL = Math.max(minX, gx * cw);
          const xR = Math.min(maxX, (gx + 1) * cw);
          const ya = y1 + ((xL - x1) / dx) * (y2 - y1);
          const yb = y1 + ((xR - x1) / dx) * (y2 - y1);
          const gy0 = clampCell(Math.floor(Math.min(ya, yb) / ch));
          const gy1 = clampCell(Math.floor(Math.max(ya, yb) / ch));
          for (let gy = gy0; gy <= gy1; gy++) grid[gy * GRID + gx].push(segIdx);
        }
      }
    }

    this.screen = out;
    this.grid = grid;
    this.projectedFor.copy(m);
    this.projectedSize = { w, h };
    return { screen: out, grid, matrix: this.projectedFor };
  }

  private collectNearSegs(grid: number[][], cx: number, cy: number): number[] {
    if (!this.source || !this.source.world.length) return [];
    const stamp = this.nextStamp();
    const segs: number[] = [];
    for (let gy = Math.max(0, cy - 1); gy <= Math.min(GRID - 1, cy + 1); gy++) {
      for (let gx = Math.max(0, cx - 1); gx <= Math.min(GRID - 1, cx + 1); gx++) {
        const bucket = grid[gy * GRID + gx];
        for (let k = 0; k < bucket.length; k++) {
          const segIdx = bucket[k];
          if (this.visited[segIdx] === stamp) continue;
          this.visited[segIdx] = stamp;
          segs.push(segIdx);
        }
      }
    }
    return segs;
  }

  private detectExactArc(px: number, py: number, projElems: number[], w: number, h: number): QuickArcHit | null {
    const circles = this.source?.circles;
    if (!circles?.length) return null;

    let best: {
      c: QuickCircleSource;
      cs: [number, number];
      ux: number;
      uy: number;
      vx: number;
      vy: number;
      isPartial: boolean;
      hitAngle: number;
      qx: number;
      qy: number;
      dist: number;
    } | null = null;

    for (const c of circles) {
      if (c.radius <= 0) continue;
      const cs = projectPoint(c.center.x, c.center.y, c.center.z, projElems, w, h);
      if (!cs) continue;
      const uEnd = projectPoint(
        c.center.x + c.uAxis.x * c.radius,
        c.center.y + c.uAxis.y * c.radius,
        c.center.z + c.uAxis.z * c.radius,
        projElems,
        w,
        h,
      );
      const vEnd = projectPoint(
        c.center.x + c.vAxis.x * c.radius,
        c.center.y + c.vAxis.y * c.radius,
        c.center.z + c.vAxis.z * c.radius,
        projElems,
        w,
        h,
      );
      if (!uEnd || !vEnd) continue;

      const ux = uEnd[0] - cs[0];
      const uy = uEnd[1] - cs[1];
      const vx = vEnd[0] - cs[0];
      const vy = vEnd[1] - cs[1];
      const det = ux * vy - vx * uy;
      if (Math.abs(det) < 1e-4) continue;
      const ru = Math.hypot(ux, uy);
      const rv = Math.hypot(vx, vy);
      if (ru < 4 || rv < 4) continue;

      // 粗包围盒剔除，避免扫描远处圆
      const maxR = Math.max(ru, rv);
      if (px < cs[0] - maxR - ARC_HIT_PX || px > cs[0] + maxR + ARC_HIT_PX) continue;
      if (py < cs[1] - maxR - ARC_HIT_PX || py > cs[1] + maxR + ARC_HIT_PX) continue;

      const dx = px - cs[0];
      const dy = py - cs[1];
      const lx = (dx * vy - dy * vx) / det;
      const ly = (ux * dy - uy * dx) / det;
      const theta = Math.atan2(ly, lx);

      const hasSpan = c.startAngle !== undefined && c.endAngle !== undefined;
      const rawSpan = hasSpan ? c.endAngle! - c.startAngle! : TAU;
      const isPartial = hasSpan && rawSpan > 1e-4 && rawSpan < TAU - 1e-4;

      let hitAngle = theta;
      if (isPartial) {
        const sA = c.startAngle!;
        const eA = c.endAngle!;
        const rel = normPos(theta - sA);
        if (rel <= rawSpan) {
          hitAngle = sA + rel;
        } else {
          const sx = cs[0] + ux * Math.cos(sA) + vx * Math.sin(sA);
          const sy = cs[1] + uy * Math.cos(sA) + vy * Math.sin(sA);
          const ex = cs[0] + ux * Math.cos(eA) + vx * Math.sin(eA);
          const ey = cs[1] + uy * Math.cos(eA) + vy * Math.sin(eA);
          hitAngle = Math.hypot(px - sx, py - sy) <= Math.hypot(px - ex, py - ey) ? sA : eA;
        }
      }

      const qx = cs[0] + ux * Math.cos(hitAngle) + vx * Math.sin(hitAngle);
      const qy = cs[1] + uy * Math.cos(hitAngle) + vy * Math.sin(hitAngle);
      const dist = Math.hypot(px - qx, py - qy);
      if (dist > ARC_HIT_PX) continue;

      if (!best || dist < best.dist - 0.8 || (Math.abs(dist - best.dist) <= 0.8 && c.radius < best.c.radius)) {
        best = { c, cs, ux, uy, vx, vy, isPartial, hitAngle, qx, qy, dist };
      }
    }

    if (!best) return null;
    const { c, cs, ux, uy, vx, vy, isPartial, hitAngle, qx, qy } = best;
    const sampleStart = isPartial ? c.startAngle! : 0;
    const sampleSpan = isPartial ? c.endAngle! - c.startAngle! : TAU;
    const segs = Math.max(16, Math.min(72, Math.ceil((sampleSpan / TAU) * 64)));
    const curveScreen: [number, number][] = [];
    for (let i = 0; i <= segs; i++) {
      const a = sampleStart + (sampleSpan * i) / segs;
      const sx = cs[0] + ux * Math.cos(a) + vx * Math.sin(a);
      const sy = cs[1] + uy * Math.cos(a) + vy * Math.sin(a);
      if (Number.isFinite(sx) && Number.isFinite(sy)) curveScreen.push([sx, sy]);
    }
    const pointWorld = c.center
      .clone()
      .addScaledVector(c.uAxis, Math.cos(hitAngle) * c.radius)
      .addScaledVector(c.vAxis, Math.sin(hitAngle) * c.radius);

    return {
      centerWorld: c.center.clone(),
      centerScreen: cs,
      pointWorld,
      pointScreen: [qx, qy],
      radius: c.radius,
      normal: c.normal.clone(),
      uAxis: c.uAxis.clone(),
      vAxis: c.vAxis.clone(),
      ...(isPartial ? { startAngle: c.startAngle, endAngle: c.endAngle } : {}),
      sweepDeg: THREE.MathUtils.radToDeg(sampleSpan),
      arcLength: c.radius * sampleSpan,
      curveScreen,
      object: c.object,
    };
  }

  /** 对没有 DocCircle 元数据的折线逼近圆弧 / 炸开块圆弧做拟合 */
  private detectTessellatedArc(
    seedIdx: number,
    pointScreen: [number, number],
    tOnSeed: number,
    projElems: number[],
    w: number,
    h: number,
  ): QuickArcHit | null {
    const src = this.source!;
    const world = src.world;
    const owner = src.owners[seedIdx];
    const totalSegs = world.length / 6;
    if (totalSegs < 4) return null;

    const [seedA, seedB] = readWorldSeg(world, seedIdx);
    const pointWorld = seedA.clone().lerp(seedB, tOnSeed);

    const samePt = (a: THREE.Vector3, b: THREE.Vector3, scaleLen: number) =>
      a.distanceToSquared(b) <= Math.pow(1e-3 * Math.max(1, scaleLen), 2);

    // 向前/向后收集相邻首尾相连的折线段
    const chainVerts: THREE.Vector3[] = [seedA, seedB];
    let hitSegChainIdx = 0;

    let curIdx = seedIdx - 1;
    let steps = 0;
    while (curIdx >= 0 && steps < 128 && src.owners[curIdx] === owner) {
      const [pa, pb] = readWorldSeg(world, curIdx);
      const segLen = pa.distanceTo(pb);
      if (segLen < 1e-7) break;
      const head = chainVerts[0];
      if (samePt(pb, head, segLen)) {
        chainVerts.unshift(pa);
        hitSegChainIdx++;
      } else if (samePt(pa, head, segLen)) {
        chainVerts.unshift(pb);
        hitSegChainIdx++;
      } else break;
      curIdx--;
      steps++;
    }

    curIdx = seedIdx + 1;
    steps = 0;
    while (curIdx < totalSegs && steps < 128 && src.owners[curIdx] === owner) {
      const [pa, pb] = readWorldSeg(world, curIdx);
      const segLen = pa.distanceTo(pb);
      if (segLen < 1e-7) break;
      const tail = chainVerts[chainVerts.length - 1];
      if (samePt(pa, tail, segLen)) {
        chainVerts.push(pb);
      } else if (samePt(pb, tail, segLen)) {
        chainVerts.push(pa);
      } else break;
      curIdx++;
      steps++;
    }

    if (chainVerts.length < 5) return null;

    const segCount = chainVerts.length - 1;
    const vecs: THREE.Vector3[] = [];
    const lens: number[] = [];
    for (let i = 0; i < segCount; i++) {
      const d = chainVerts[i + 1].clone().sub(chainVerts[i]);
      const l = d.length();
      if (l < 1e-7) return null;
      vecs.push(d.divideScalar(l));
      lens.push(l);
    }

    // 找包含 hitSegChainIdx 的平滑同向转角最大连续段
    const minTurn = THREE.MathUtils.degToRad(0.5);
    const maxTurn = THREE.MathUtils.degToRad(35);
    let refNormal: THREE.Vector3 | null = null;
    const validTurn = (aIdx: number, bIdx: number): { angle: number; normal: THREE.Vector3 } | null => {
      const lMax = Math.max(lens[aIdx], lens[bIdx]);
      const lMin = Math.min(lens[aIdx], lens[bIdx]);
      if (lMax > lMin * 3) return null;
      const cross = new THREE.Vector3().crossVectors(vecs[aIdx], vecs[bIdx]);
      const crossLen = cross.length();
      if (crossLen < 1e-6) return null;
      const angle = Math.atan2(crossLen, vecs[aIdx].dot(vecs[bIdx]));
      if (angle < minTurn || angle > maxTurn) return null;
      cross.divideScalar(crossLen);
      if (refNormal && cross.dot(refNormal) < 0.9) return null;
      return { angle, normal: cross };
    };

    // 先利用相邻一个拐点确定参考法向
    if (hitSegChainIdx + 1 < segCount) {
      const t = validTurn(hitSegChainIdx, hitSegChainIdx + 1);
      if (t) refNormal = t.normal;
    }
    if (!refNormal && hitSegChainIdx > 0) {
      const t = validTurn(hitSegChainIdx - 1, hitSegChainIdx);
      if (t) refNormal = t.normal;
    }
    if (!refNormal) return null;

    let lo = hitSegChainIdx;
    while (lo > 0) {
      const t = validTurn(lo - 1, lo);
      if (!t) break;
      lo--;
    }
    let hi = hitSegChainIdx;
    while (hi + 1 < segCount) {
      const t = validTurn(hi, hi + 1);
      if (!t) break;
      hi++;
    }

    const subVerts = chainVerts.slice(lo, hi + 2);
    if (subVerts.length < 5) return null;

    const v0 = subVerts[0];
    const vLast = subVerts[subVerts.length - 1];
    const endsClose = v0.distanceTo(vLast) < 1e-3 * Math.max(1, v0.distanceTo(subVerts[Math.floor(subVerts.length / 2)]));
    const fitA = v0;
    const fitB = endsClose ? subVerts[Math.floor(subVerts.length / 3)] : subVerts[Math.floor(subVerts.length / 2)];
    const fitC = endsClose ? subVerts[Math.floor((2 * subVerts.length) / 3)] : vLast;
    const fit = circleFrom3(fitA, fitB, fitC);
    if (!fit || fit.radius <= 1e-6) return null;

    const tol = Math.max(fit.radius * 0.008, 1e-4);
    for (const v of subVerts) {
      if (Math.abs(v.distanceTo(fit.center) - fit.radius) > tol) return null;
    }

    // 用各折线端相对圆心的圆心角之和计算真实总扫掠角
    let sweepRad = 0;
    const ra = new THREE.Vector3();
    const rb = new THREE.Vector3();
    for (let i = 0; i + 1 < subVerts.length; i++) {
      ra.copy(subVerts[i]).sub(fit.center);
      rb.copy(subVerts[i + 1]).sub(fit.center);
      sweepRad += ra.angleTo(rb);
    }
    if (sweepRad < THREE.MathUtils.degToRad(10)) return null;

    const centerScreen = projectPoint(fit.center.x, fit.center.y, fit.center.z, projElems, w, h);
    if (!centerScreen) return null;
    if (Math.hypot(pointScreen[0] - centerScreen[0], pointScreen[1] - centerScreen[1]) < 4) return null;

    const uAxis = v0.clone().sub(fit.center).normalize();
    const normal = refNormal.clone().normalize();
    const vAxis = new THREE.Vector3().crossVectors(normal, uAxis).normalize();
    const isClosed = v0.distanceTo(vLast) <= Math.max(fit.radius * 1e-3, 1e-4) || sweepRad >= TAU - 0.05;
    const effectiveSweep = isClosed ? TAU : Math.min(TAU, sweepRad);

    const curveScreen: [number, number][] = [];
    const drawSegs = Math.max(16, Math.min(72, Math.ceil((effectiveSweep / TAU) * 64)));
    for (let i = 0; i <= drawSegs; i++) {
      const a = (effectiveSweep * i) / drawSegs;
      const wp = fit.center
        .clone()
        .addScaledVector(uAxis, Math.cos(a) * fit.radius)
        .addScaledVector(vAxis, Math.sin(a) * fit.radius);
      const sp = projectPoint(wp.x, wp.y, wp.z, projElems, w, h);
      if (sp) curveScreen.push(sp);
    }
    if (curveScreen.length < 2) return null;

    return {
      centerWorld: fit.center,
      centerScreen,
      pointWorld,
      pointScreen,
      radius: fit.radius,
      normal,
      uAxis,
      vAxis,
      ...(isClosed ? {} : { startAngle: 0, endAngle: effectiveSweep }),
      sweepDeg: THREE.MathUtils.radToDeg(effectiveSweep),
      arcLength: fit.radius * effectiveSweep,
      curveScreen,
      object: owner,
    };
  }

  /** 从屏幕点 (px, py) 检测圆/圆弧、四向净距、交角与直接线段长度 */
  measure(px: number, py: number, camera: THREE.Camera, w: number, h: number): QuickResult {
    const result: QuickResult = { left: null, right: null, up: null, down: null };
    if (!this.source || (!this.source.world.length && !this.source.circles?.length) || w <= 0 || h <= 0) return result;
    const { screen: s, grid, matrix } = this.project(camera, w, h);
    const projElems = matrix.elements;

    // 1. 优先识别精确圆 / 圆弧元数据
    const exactArc = this.detectExactArc(px, py, projElems, w, h);
    if (exactArc) {
      result.arc = exactArc;
      return result;
    }

    if (!this.source.world.length) return result;

    const cw = w / GRID;
    const ch = h / GRID;
    const cx = Math.max(0, Math.min(GRID - 1, Math.floor(px / cw)));
    const cy = Math.max(0, Math.min(GRID - 1, Math.floor(py / ch)));

    // 1b. 查找 3×3 邻域内最近线段，尝试拟合退化/炸开的多段线圆弧
    const nearSegs = this.collectNearSegs(grid, cx, cy);
    let closestSeg = -1;
    let closestDistSq = Infinity;
    let closestT = 0;
    let closestQx = 0;
    let closestQy = 0;
    for (let k = 0; k < nearSegs.length; k++) {
      const segIdx = nearSegs[k];
      const i = segIdx * 4;
      const d = distToSegmentSq(px, py, s[i], s[i + 1], s[i + 2], s[i + 3]);
      if (d.distSq < closestDistSq) {
        closestDistSq = d.distSq;
        closestSeg = segIdx;
        closestT = d.t;
        closestQx = d.qx;
        closestQy = d.qy;
      }
    }
    if (closestSeg >= 0 && closestDistSq <= 64) {
      const fittedArc = this.detectTessellatedArc(closestSeg, [closestQx, closestQy], closestT, projElems, w, h);
      if (fittedArc) {
        result.arc = fittedArc;
        return result;
      }
    }

    // 2. 四向射线求水平与竖直净距
    const best = { left: -Infinity, right: Infinity, up: -Infinity, down: Infinity };
    const idx = { left: -1, right: -1, up: -1, down: -1 };
    const par = { left: 0, right: 0, up: 0, down: 0 };

    const checkHorizontal = (segIdx: number) => {
      const i = segIdx * 4;
      const x1 = s[i], y1 = s[i + 1], x2 = s[i + 2], y2 = s[i + 3];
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
    };

    const checkVertical = (segIdx: number) => {
      const i = segIdx * 4;
      const x1 = s[i], y1 = s[i + 1], x2 = s[i + 2], y2 = s[i + 3];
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
    };

    // 向右扫描同行网格
    let stamp = this.nextStamp();
    for (let gx = cx; gx < GRID; gx++) {
      if (best.right <= gx * cw) break;
      const bucket = grid[cy * GRID + gx];
      for (let k = 0; k < bucket.length; k++) {
        const segIdx = bucket[k];
        if (this.visited[segIdx] === stamp) continue;
        this.visited[segIdx] = stamp;
        checkHorizontal(segIdx);
      }
    }

    // 向左扫描同行网格
    stamp = this.nextStamp();
    for (let gx = cx; gx >= 0; gx--) {
      if (best.left >= (gx + 1) * cw) break;
      const bucket = grid[cy * GRID + gx];
      for (let k = 0; k < bucket.length; k++) {
        const segIdx = bucket[k];
        if (this.visited[segIdx] === stamp) continue;
        this.visited[segIdx] = stamp;
        checkHorizontal(segIdx);
      }
    }

    // 向下扫描同列网格
    stamp = this.nextStamp();
    for (let gy = cy; gy < GRID; gy++) {
      if (best.down <= gy * ch) break;
      const bucket = grid[gy * GRID + cx];
      for (let k = 0; k < bucket.length; k++) {
        const segIdx = bucket[k];
        if (this.visited[segIdx] === stamp) continue;
        this.visited[segIdx] = stamp;
        checkVertical(segIdx);
      }
    }

    // 向上扫描同列网格
    stamp = this.nextStamp();
    for (let gy = cy; gy >= 0; gy--) {
      if (best.up >= (gy + 1) * ch) break;
      const bucket = grid[gy * GRID + cx];
      for (let k = 0; k < bucket.length; k++) {
        const segIdx = bucket[k];
        if (this.visited[segIdx] === stamp) continue;
        this.visited[segIdx] = stamp;
        checkVertical(segIdx);
      }
    }

    const src = this.source.world;
    const hit = (dir: 'left' | 'right' | 'up' | 'down', x: number, y: number): QuickHit | null => {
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

    // 3. 检测邻边夹角（射线对交角 + 拐角直接悬停）
    const angles: QuickAngleHit[] = [];
    const hitByDir: Record<'left' | 'right' | 'up' | 'down', { h: QuickHit | null; segIdx: number }> = {
      left: { h: result.left, segIdx: idx.left >= 0 ? idx.left / 4 : -1 },
      right: { h: result.right, segIdx: idx.right >= 0 ? idx.right / 4 : -1 },
      up: { h: result.up, segIdx: idx.up >= 0 ? idx.up / 4 : -1 },
      down: { h: result.down, segIdx: idx.down >= 0 ? idx.down / 4 : -1 },
    };
    const anglePairs: ['left' | 'right', 'up' | 'down'][] = [
      ['left', 'up'],
      ['right', 'up'],
      ['left', 'down'],
      ['right', 'down'],
    ];
    for (const [dA, dB] of anglePairs) {
      const eA = hitByDir[dA];
      const eB = hitByDir[dB];
      if (!eA.h || !eB.h || eA.segIdx < 0 || eB.segIdx < 0) continue;
      const [x1, y1, x2, y2] = eA.h.seg;
      const [x3, y3, x4, y4] = eB.h.seg;
      const denom = (x2 - x1) * (y4 - y3) - (y2 - y1) * (x4 - x3);
      if (Math.abs(denom) < 1e-5) continue;
      const t1 = ((x3 - x1) * (y4 - y3) - (y3 - y1) * (x4 - x3)) / denom;
      const t2 = ((x3 - x1) * (y2 - y1) - (y3 - y1) * (x2 - x1)) / denom;
      if (t1 < -0.15 || t1 > 1.15 || t2 < -0.15 || t2 > 1.15) continue;

      const vx = x1 + (x2 - x1) * t1;
      const vy = y1 + (y2 - y1) * t1;
      if (!Number.isFinite(vx) || !Number.isFinite(vy) || Math.hypot(vx - px, vy - py) > 160) continue;

      const d1 = Math.hypot(eA.h.x - vx, eA.h.y - vy);
      const d2 = Math.hypot(eB.h.x - vx, eB.h.y - vy);
      if (d1 < 6 || d2 < 6) continue;
      if (angles.some((a) => Math.hypot(a.vertexScreen[0] - vx, a.vertexScreen[1] - vy) < 8)) continue;

      const [a1, b1] = readWorldSeg(src, eA.segIdx);
      const vertexWorld = a1.lerp(b1, THREE.MathUtils.clamp(t1, -0.15, 1.15));
      const u1 = eA.h.world.clone().sub(vertexWorld);
      const u2 = eB.h.world.clone().sub(vertexWorld);
      if (u1.lengthSq() < 1e-12 || u2.lengthSq() < 1e-12) continue;
      const angleDeg = THREE.MathUtils.radToDeg(u1.angleTo(u2));
      if (angleDeg <= 1 || angleDeg >= 179) continue;

      angles.push({
        vertexScreen: [vx, vy],
        vertexWorld,
        dir1Screen: [(eA.h.x - vx) / d1, (eA.h.y - vy) / d1],
        dir2Screen: [(eB.h.x - vx) / d2, (eB.h.y - vy) / d2],
        p1World: eA.h.world.clone(),
        p2World: eB.h.world.clone(),
        angleDeg,
        rightAngle: Math.abs(angleDeg - 90) < 0.5,
        object: eA.h.object,
      });
    }

    // 光标直接悬停拐角时，从 3×3 邻域里找共点两线测夹角
    if (nearSegs.length >= 2) {
      const limit = Math.min(nearSegs.length, 150);
      let bestCorner: (QuickAngleHit & { dist: number }) | null = null;
      for (let i = 0; i < limit; i++) {
        const s1 = nearSegs[i];
        const [a1, b1] = readWorldSeg(src, s1);
        const l1 = a1.distanceTo(b1);
        if (l1 < 1e-7) continue;
        const i1 = s1 * 4;
        for (let j = i + 1; j < limit; j++) {
          const s2 = nearSegs[j];
          const [a2, b2] = readWorldSeg(src, s2);
          const l2 = a2.distanceTo(b2);
          if (l2 < 1e-7) continue;
          const tol = 1e-3 * Math.max(1, l1, l2);
          const tolSq = tol * tol;
          const i2 = s2 * 4;

          let vWorld: THREE.Vector3 | null = null;
          let far1W: THREE.Vector3 | null = null;
          let far2W: THREE.Vector3 | null = null;
          let vx = 0, vy = 0, f1x = 0, f1y = 0, f2x = 0, f2y = 0;

          if (a1.distanceToSquared(a2) <= tolSq) {
            vWorld = a1; far1W = b1; far2W = b2;
            vx = s[i1]; vy = s[i1 + 1]; f1x = s[i1 + 2]; f1y = s[i1 + 3]; f2x = s[i2 + 2]; f2y = s[i2 + 3];
          } else if (a1.distanceToSquared(b2) <= tolSq) {
            vWorld = a1; far1W = b1; far2W = a2;
            vx = s[i1]; vy = s[i1 + 1]; f1x = s[i1 + 2]; f1y = s[i1 + 3]; f2x = s[i2]; f2y = s[i2 + 1];
          } else if (b1.distanceToSquared(a2) <= tolSq) {
            vWorld = b1; far1W = a1; far2W = b2;
            vx = s[i1 + 2]; vy = s[i1 + 3]; f1x = s[i1]; f1y = s[i1 + 1]; f2x = s[i2 + 2]; f2y = s[i2 + 3];
          } else if (b1.distanceToSquared(b2) <= tolSq) {
            vWorld = b1; far1W = a1; far2W = a2;
            vx = s[i1 + 2]; vy = s[i1 + 3]; f1x = s[i1]; f1y = s[i1 + 1]; f2x = s[i2]; f2y = s[i2 + 1];
          }
          if (!vWorld || !far1W || !far2W) continue;

          const vDist = Math.hypot(vx - px, vy - py);
          if (vDist > CORNER_HIT_PX) continue;
          if (angles.some((a) => Math.hypot(a.vertexScreen[0] - vx, a.vertexScreen[1] - vy) < 8)) continue;

          const d1 = Math.hypot(f1x - vx, f1y - vy);
          const d2 = Math.hypot(f2x - vx, f2y - vy);
          if (d1 < 6 || d2 < 6) continue;

          const u1 = far1W.clone().sub(vWorld);
          const u2 = far2W.clone().sub(vWorld);
          const angleDeg = THREE.MathUtils.radToDeg(u1.angleTo(u2));
          if (angleDeg <= 5 || angleDeg >= 172) continue;

          if (!bestCorner || vDist < bestCorner.dist) {
            bestCorner = {
              vertexScreen: [vx, vy],
              vertexWorld: vWorld.clone(),
              dir1Screen: [(f1x - vx) / d1, (f1y - vy) / d1],
              dir2Screen: [(f2x - vx) / d2, (f2y - vy) / d2],
              p1World: far1W.clone(),
              p2World: far2W.clone(),
              angleDeg,
              rightAngle: Math.abs(angleDeg - 90) < 0.5,
              directHover: true,
              object: this.source.owners[s1],
              dist: vDist,
            };
          }
        }
      }
      if (bestCorner) {
        const { dist: _d, ...cornerHit } = bestCorner;
        angles.push(cornerHit);
      }
    }
    if (angles.length) result.angles = angles;

    // 4. 光标直接悬停线段时，沿共线相邻段合并后输出总长与倾角
    if (closestSeg >= 0 && closestDistSq <= SEG_HIT_PX * SEG_HIT_PX) {
      const owner = this.source.owners[closestSeg];
      const totalSegs = src.length / 6;
      let [aW, bW] = readWorldSeg(src, closestSeg);
      const baseDir = bW.clone().sub(aW);
      const baseLen = baseDir.length();
      if (baseLen > 1e-7) {
        baseDir.divideScalar(baseLen);
        const matchPt = (p: THREE.Vector3, q: THREE.Vector3, len: number) =>
          p.distanceToSquared(q) <= Math.pow(1e-4 * Math.max(1, len), 2);
        let lo = closestSeg - 1;
        while (lo >= 0 && this.source.owners[lo] === owner) {
          const [pa, pb] = readWorldSeg(src, lo);
          const d = pb.clone().sub(pa);
          const l = d.length();
          if (l < 1e-7) break;
          d.divideScalar(l);
          if (Math.abs(d.dot(baseDir)) > 0.9998 && matchPt(pb, aW, l)) {
            aW = pa;
            lo--;
          } else if (Math.abs(d.dot(baseDir)) > 0.9998 && matchPt(pa, aW, l)) {
            aW = pb;
            lo--;
          } else break;
        }
        let hi = closestSeg + 1;
        while (hi < totalSegs && this.source.owners[hi] === owner) {
          const [pa, pb] = readWorldSeg(src, hi);
          const d = pb.clone().sub(pa);
          const l = d.length();
          if (l < 1e-7) break;
          d.divideScalar(l);
          if (Math.abs(d.dot(baseDir)) > 0.9998 && matchPt(pa, bW, l)) {
            bW = pb;
            hi++;
          } else if (Math.abs(d.dot(baseDir)) > 0.9998 && matchPt(pb, bW, l)) {
            bW = pa;
            hi++;
          } else break;
        }

        const aS = projectPoint(aW.x, aW.y, aW.z, projElems, w, h);
        const bS = projectPoint(bW.x, bW.y, bW.z, projElems, w, h);
        if (aS && bS) {
          const dx = bS[0] - aS[0];
          const dy = bS[1] - aS[1];
          let tiltDeg = Math.abs(THREE.MathUtils.radToDeg(Math.atan2(dy, dx))) % 180;
          if (tiltDeg > 90) tiltDeg = 180 - tiltDeg;
          const slanted = tiltDeg > 2 && tiltDeg < 88;
          if (slanted || (!(result.left && result.right) && !(result.up && result.down))) {
            result.segment = {
              aWorld: aW,
              bWorld: bW,
              aScreen: aS,
              bScreen: bS,
              length: aW.distanceTo(bW),
              tiltDeg,
              slanted,
              object: owner,
            };
          }
        }
      }
    }

    return result;
  }

  /** 画出尺寸线和数值（自动避让几何图形、光标与已有标注，避免遮盖） */
  draw(px: number, py: number, r: QuickResult, formatter: MeasureFormatter | null, color: string): void {
    this.last = r;
    const svg = this.element;
    svg.replaceChildren();
    const fmt = (v: number) => (formatter ? formatter.length(v) : v.toFixed(2));
    const fmtAngle = (d: number) => (formatter ? formatter.angle(d) : `${d.toFixed(1)}°`);
    const add = (tag: string, attrs: Record<string, string | number>) => {
      const node = document.createElementNS(SVG_NS, tag);
      for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, String(v));
      svg.appendChild(node);
      return node;
    };

    type PillAlign = 'center' | 'left' | 'right';
    type Box = { x1: number; y1: number; x2: number; y2: number };
    const pillWidth = (text: string) => Math.ceil(text.length * 7.2 + 14);
    const makePillBox = (tx: number, ty: number, pw: number, align: PillAlign): Box => {
      const x1 = align === 'center' ? tx - pw / 2 : align === 'left' ? tx : tx - pw;
      return { x1, y1: ty - 10, x2: x1 + pw, y2: ty + 10 };
    };
    const overlaps = (a: Box, b: Box, pad = 4) =>
      !(a.x2 + pad <= b.x1 || b.x2 + pad <= a.x1 || a.y2 + pad <= b.y1 || b.y2 + pad <= a.y1);

    const vw = this.projectedSize.w > 0 ? this.projectedSize.w : Infinity;
    const vh = this.projectedSize.h > 0 ? this.projectedSize.h : Infinity;
    const occupied: Box[] = [{ x1: px - 12, y1: py - 12, x2: px + 12, y2: py + 12 }];

    const chooseBestPlacement = (
      candidates: { tx: number; ty: number; align: PillAlign; pref: number }[],
      pw: number,
      avoidBoxes: Box[] = [],
    ): { tx: number; ty: number; align: PillAlign } => {
      let best = candidates[0];
      let bestScore = Infinity;
      for (const c of candidates) {
        const box = makePillBox(c.tx, c.ty, pw, c.align);
        let score = c.pref;
        for (const ab of avoidBoxes) {
          if (overlaps(box, ab, 4)) score += 10000;
        }
        for (const ob of occupied) {
          if (overlaps(box, ob, 4)) score += 10000;
        }
        if (Number.isFinite(vw) && (box.x1 < 4 || box.x2 > vw - 4)) score += 2000;
        if (Number.isFinite(vh) && (box.y1 < 4 || box.y2 > vh - 4)) score += 2000;
        if (score < bestScore) {
          bestScore = score;
          best = c;
        }
      }
      return best;
    };

    const pill = (tx: number, ty: number, text: string, align: PillAlign = 'center'): Box => {
      const label = add('g', { class: 'sl-quick-label', transform: `translate(${tx} ${ty})` });
      const pw = pillWidth(text);
      const box = makePillBox(tx, ty, pw, align);
      const rectX = align === 'center' ? -pw / 2 : align === 'left' ? 0 : -pw;
      const textX = align === 'center' ? 0 : align === 'left' ? pw / 2 : -pw / 2;
      const rect = document.createElementNS(SVG_NS, 'rect');
      for (const [k, v] of Object.entries({ x: rectX, y: -10, width: pw, height: 20, rx: 6, fill: color, 'fill-opacity': 0.92 })) {
        rect.setAttribute(k, String(v));
      }
      const t = document.createElementNS(SVG_NS, 'text');
      for (const [k, v] of Object.entries({ x: textX, y: 4, 'text-anchor': 'middle', fill: '#fff' })) {
        t.setAttribute(k, String(v));
      }
      t.textContent = text;
      label.append(rect, t);
      occupied.push(box);
      return box;
    };

    if (r.arc) {
      const arc = r.arc;
      if (arc.curveScreen.length >= 2) {
        const pts = arc.curveScreen.map(([x, y]) => `${x.toFixed(2)},${y.toFixed(2)}`).join(' ');
        add('polyline', { points: pts, fill: 'none', stroke: color, 'stroke-width': 3.5, 'stroke-opacity': 0.45, 'stroke-linecap': 'round', 'stroke-linejoin': 'round' });
        add('polyline', { points: pts, fill: 'none', stroke: color, 'stroke-width': 1.5, 'stroke-linecap': 'round', 'stroke-linejoin': 'round' });
      }
      const [cxS, cyS] = arc.centerScreen;
      const [pxS, pyS] = arc.pointScreen;
      add('line', { x1: cxS - 5, y1: cyS, x2: cxS + 5, y2: cyS, stroke: color, 'stroke-width': 1.25 });
      add('line', { x1: cxS, y1: cyS - 5, x2: cxS, y2: cyS + 5, stroke: color, 'stroke-width': 1.25 });
      add('circle', { cx: cxS, cy: cyS, r: 2.5, fill: color });
      add('line', { x1: cxS, y1: cyS, x2: pxS, y2: pyS, stroke: color, 'stroke-width': 1.25, 'stroke-dasharray': '4 3' });
      add('circle', { cx: pxS, cy: pyS, r: 2.5, fill: color });
      if (arc.startAngle !== undefined && arc.curveScreen.length >= 2) {
        const sPt = arc.curveScreen[0];
        const ePt = arc.curveScreen[arc.curveScreen.length - 1];
        add('circle', { cx: sPt[0], cy: sPt[1], r: 2.5, fill: color });
        add('circle', { cx: ePt[0], cy: ePt[1], r: 2.5, fill: color });
      }
      const text =
        arc.startAngle !== undefined
          ? `R ${fmt(arc.radius)} · ${fmtAngle(arc.sweepDeg)} · L ${fmt(arc.arcLength)}`
          : `R ${fmt(arc.radius)} · Ø ${fmt(arc.radius * 2)}`;

      let arcMinX = cxS;
      let arcMinY = cyS;
      let arcMaxX = cxS;
      let arcMaxY = cyS;
      for (const [sx, sy] of arc.curveScreen) {
        if (sx < arcMinX) arcMinX = sx;
        if (sy < arcMinY) arcMinY = sy;
        if (sx > arcMaxX) arcMaxX = sx;
        if (sy > arcMaxY) arcMaxY = sy;
      }
      const arcBox: Box = { x1: arcMinX, y1: arcMinY, x2: arcMaxX, y2: arcMaxY };
      const midX = (arcMinX + arcMaxX) / 2;
      const rx = pxS - cxS;
      const ry = pyS - cyS;
      const rPx = Math.hypot(rx, ry);
      const ux = rPx > 1e-3 ? rx / rPx : 0.707;
      const uy = rPx > 1e-3 ? ry / rPx : -0.707;
      const gap = 14;
      const clampY = Math.max(arcMinY, Math.min(arcMaxY, pyS));
      const pw = pillWidth(text);
      const candidates: { tx: number; ty: number; align: PillAlign; pref: number }[] = [
        { tx: midX, ty: arcMinY - gap - 10, align: 'center', pref: uy < 0 ? 0 : 3 },
        { tx: arcMaxX + gap, ty: clampY, align: 'left', pref: ux >= 0 ? 1 : 4 },
        { tx: arcMinX - gap, ty: clampY, align: 'right', pref: ux < 0 ? 1 : 4 },
        { tx: midX, ty: arcMaxY + gap + 10, align: 'center', pref: uy > 0 ? 0 : 3 },
        { tx: arcMaxX + gap, ty: arcMinY - gap, align: 'left', pref: 2 },
        { tx: arcMinX - gap, ty: arcMinY - gap, align: 'right', pref: 2 },
      ];
      const chosen = chooseBestPlacement(candidates, pw, [arcBox]);
      const chosenBox = makePillBox(chosen.tx, chosen.ty, pw, chosen.align);
      const lx = Math.max(chosenBox.x1, Math.min(chosenBox.x2, pxS));
      const ly = Math.max(chosenBox.y1, Math.min(chosenBox.y2, pyS));
      add('line', { x1: pxS, y1: pyS, x2: lx, y2: ly, stroke: color, 'stroke-width': 1, 'stroke-opacity': 0.85 });
      pill(chosen.tx, chosen.ty, text, chosen.align);
      add('circle', { cx: px, cy: py, r: 3, fill: 'none', stroke: color, 'stroke-width': 1.25 });
      return;
    }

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
      const pw = pillWidth(text);
      const mx = (a.x + b.x) / 2;
      const my = (a.y + b.y) / 2;
      const candidates: { tx: number; ty: number; align: PillAlign; pref: number }[] = horizontal
        ? [
            { tx: mx, ty: py - 20, align: 'center', pref: 0 },
            { tx: mx, ty: py + 20, align: 'center', pref: 1 },
          ]
        : [
            { tx: px + 14, ty: my, align: 'left', pref: 0 },
            { tx: px - 14, ty: my, align: 'right', pref: 1 },
          ];
      const chosen = chooseBestPlacement(candidates, pw);
      pill(chosen.tx, chosen.ty, text, chosen.align);
    };
    if (r.left && r.right) dim(r.left, r.right, true);
    if (r.up && r.down) dim(r.up, r.down, false);

    const hasBothHV = !!(r.left && r.right) || !!(r.up && r.down);
    for (const ang of r.angles ?? []) {
      const [vx, vy] = ang.vertexScreen;
      const [u1x, u1y] = ang.dir1Screen;
      const [u2x, u2y] = ang.dir2Screen;
      if (ang.rightAngle) {
        const s = 10;
        const p1 = `${(vx + u1x * s).toFixed(2)},${(vy + u1y * s).toFixed(2)}`;
        const p2 = `${(vx + (u1x + u2x) * s).toFixed(2)},${(vy + (u1y + u2y) * s).toFixed(2)}`;
        const p3 = `${(vx + u2x * s).toFixed(2)},${(vy + u2y * s).toFixed(2)}`;
        add('polyline', { points: `${p1} ${p2} ${p3}`, fill: 'none', stroke: color, 'stroke-width': 1.25 });
        if (ang.directHover && !hasBothHV) {
          const bx = u1x + u2x;
          const by = u1y + u2y;
          const bl = Math.hypot(bx, by) || 1;
          const ux = bx / bl;
          const uy = by / bl;
          const align: PillAlign = ux > 0.35 ? 'left' : ux < -0.35 ? 'right' : 'center';
          pill(vx + ux * 34, vy + uy * 34, fmtAngle(ang.angleDeg), align);
        }
      } else {
        const ar = 22;
        const sx = vx + u1x * ar;
        const sy = vy + u1y * ar;
        const ex = vx + u2x * ar;
        const ey = vy + u2y * ar;
        const sweep = u1x * u2y - u1y * u2x > 0 ? 1 : 0;
        add('path', {
          d: `M ${sx.toFixed(2)} ${sy.toFixed(2)} A ${ar} ${ar} 0 0 ${sweep} ${ex.toFixed(2)} ${ey.toFixed(2)}`,
          fill: 'none',
          stroke: color,
          'stroke-width': 1.25,
        });
        const bx = u1x + u2x;
        const by = u1y + u2y;
        const bl = Math.hypot(bx, by) || 1;
        const ux = bx / bl;
        const uy = by / bl;
        const align: PillAlign = ux > 0.35 ? 'left' : ux < -0.35 ? 'right' : 'center';
        pill(vx + ux * 38, vy + uy * 38, fmtAngle(ang.angleDeg), align);
      }
    }

    if (r.segment) {
      const seg = r.segment;
      const [ax, ay] = seg.aScreen;
      const [bx, by] = seg.bScreen;
      add('line', { x1: ax, y1: ay, x2: bx, y2: by, stroke: color, 'stroke-width': 3.5, 'stroke-opacity': 0.45, 'stroke-linecap': 'round' });
      add('circle', { cx: ax, cy: ay, r: 2.5, fill: color });
      add('circle', { cx: bx, cy: by, r: 2.5, fill: color });
      const dx = bx - ax;
      const dy = by - ay;
      const len = Math.hypot(dx, dy) || 1;
      const nx = -dy / len;
      const ny = dx / len;
      const mx = (ax + bx) / 2;
      const my = (ay + by) / 2;
      const label = seg.slanted ? `${fmt(seg.length)} · ${fmtAngle(seg.tiltDeg)}` : fmt(seg.length);
      const pw = pillWidth(label);
      const segCandidates: { tx: number; ty: number; align: PillAlign; pref: number }[] =
        Math.abs(nx) > Math.abs(ny)
          ? [
              { tx: mx + 14, ty: my, align: 'left', pref: 0 },
              { tx: mx - 14, ty: my, align: 'right', pref: 1 },
            ]
          : [
              { tx: mx, ty: my - 20, align: 'center', pref: 0 },
              { tx: mx, ty: my + 20, align: 'center', pref: 1 },
            ];
      const chosen = chooseBestPlacement(segCandidates, pw);
      pill(chosen.tx, chosen.ty, label, chosen.align);
    }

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
