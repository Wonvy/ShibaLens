/**
 * 三轴平移控制器（3D Move Gizmo）与 CAD 矩形框选叠加层：
 *
 * - 采用屏幕空间矢量 SVG 实时投影渲染（与 DimensionController 一致）：
 *   任意缩放距离下手柄始终保持恒定清晰尺寸，绝不污染 OutlinePass、光线追踪、截图或矢量 PDF 导出。
 * - 支持 X / Y / Z 单轴锁定平移、XY / YZ / XZ 双轴平面平移、中心圆环屏幕平面自由平移，
 *   基于精确三维射线-平面交点解算，鼠标拖拽与零件三维运动 1:1 刚体跟手，支持 Shift 步进吸附与实时距离胶囊显示。
 * - 矩形框选严格区分 CAD 标准：
 *   • 左 → 右（蓝色实线框）：Window 包含选（零件全部采样顶点均落在框内才选中）
 *   • 右 → 左（绿色虚线框）：Crossing 碰触选（零件任意顶点在框内或特征边与选框相交即选中）
 */
import * as THREE from 'three';
import { cameraViewDirection, DIM_FONT_FAMILY, projectWorldPoint } from './dimensions';
import { boxOf, forEachLine, forEachMesh, forEachPoints } from './model';

const SVG_NS = 'http://www.w3.org/2000/svg';

export type GizmoHandle = 'x' | 'y' | 'z' | 'xy' | 'yz' | 'xz' | 'screen';

const AXIS_VEC: Record<'x' | 'y' | 'z', THREE.Vector3> = {
  x: new THREE.Vector3(1, 0, 0),
  y: new THREE.Vector3(0, 1, 0),
  z: new THREE.Vector3(0, 0, 1),
};

const AXIS_COLORS: Record<'x' | 'y' | 'z', { main: string; hover: string; soft: string }> = {
  x: { main: '#ef4444', hover: '#ff6b6b', soft: 'rgba(239, 68, 68, 0.22)' },
  y: { main: '#16a34a', hover: '#22c55e', soft: 'rgba(22, 163, 74, 0.22)' },
  z: { main: '#2563eb', hover: '#3b82f6', soft: 'rgba(37, 99, 235, 0.22)' },
};

const PLANE_META: Record<'xy' | 'yz' | 'xz', { a: 'x' | 'y' | 'z'; b: 'x' | 'y' | 'z'; normal: THREE.Vector3; stroke: string; fill: string }> = {
  xy: { a: 'x', b: 'y', normal: new THREE.Vector3(0, 0, 1), stroke: '#2563eb', fill: 'rgba(37, 99, 235, 0.2)' },
  yz: { a: 'y', b: 'z', normal: new THREE.Vector3(1, 0, 0), stroke: '#ef4444', fill: 'rgba(239, 68, 68, 0.2)' },
  xz: { a: 'x', b: 'z', normal: new THREE.Vector3(0, 1, 0), stroke: '#16a34a', fill: 'rgba(22, 163, 74, 0.2)' },
};

function f2(v: number): string {
  return (Math.round(v * 100) / 100).toString();
}

function svgEl<K extends keyof SVGElementTagNameMap>(tag: K, attrs: Record<string, string | number> = {}): SVGElementTagNameMap[K] {
  const el = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, String(v));
  return el;
}

function pointToSegmentDist(px: number, py: number, x1: number, y1: number, x2: number, y2: number): number {
  const vx = x2 - x1;
  const vy = y2 - y1;
  const lenSq = vx * vx + vy * vy;
  if (lenSq < 1e-6) return Math.hypot(px - x1, py - y1);
  const t = Math.max(0, Math.min(1, ((px - x1) * vx + (py - y1) * vy) / lenSq));
  return Math.hypot(px - (x1 + vx * t), py - (y1 + vy * t));
}

function pointInQuad(px: number, py: number, poly: [number, number][]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i];
    const [xj, yj] = poly[j];
    const intersect = yi > py !== yj > py && px < ((xj - xi) * (py - yi)) / (yj - yi + 1e-12) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

/** 二维线段与轴对齐矩形是否相交（或包含） */
export function segmentIntersectsRect(
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  minX: number,
  minY: number,
  maxX: number,
  maxY: number,
): boolean {
  if ((x1 >= minX && x1 <= maxX && y1 >= minY && y1 <= maxY) || (x2 >= minX && x2 <= maxX && y2 >= minY && y2 <= maxY)) {
    return true;
  }
  if ((x1 < minX && x2 < minX) || (x1 > maxX && x2 > maxX) || (y1 < minY && y2 < minY) || (y1 > maxY && y2 > maxY)) {
    return false;
  }
  let t0 = 0;
  let t1 = 1;
  const dx = x2 - x1;
  const dy = y2 - y1;
  const checks: [number, number][] = [
    [-dx, x1 - minX],
    [dx, maxX - x1],
    [-dy, y1 - minY],
    [dy, maxY - y1],
  ];
  for (const [p, q] of checks) {
    if (Math.abs(p) < 1e-9) {
      if (q < 0) return false;
    } else {
      const r = q / p;
      if (p < 0) {
        if (r > t1) return false;
        if (r > t0) t0 = r;
      } else {
        if (r < t0) return false;
        if (r < t1) t1 = r;
      }
    }
  }
  return t0 <= t1;
}

/**
 * 在屏幕矩形内执行 CAD 级零件框选检测：
 * - crossing = false（左 → 右，Window 包含选）：零件全部采样顶点必须完全落在选框内部
 * - crossing = true（右 → 左，Crossing 碰触选）：任意采样顶点落入框内或任意采样三角形边穿过选框即选中
 * 直接采样真实网格顶点而非粗略外包围盒角点，避免弧形横梁（弦向包围盒很大）误选或漏选。
 */
export function selectPartsInScreenRect(params: {
  parts: THREE.Object3D[];
  camera: THREE.Camera;
  width: number;
  height: number;
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  crossing: boolean;
}): number[] {
  const { parts, camera, width, height, crossing } = params;
  const minX = Math.min(params.x0, params.x1);
  const maxX = Math.max(params.x0, params.x1);
  const minY = Math.min(params.y0, params.y1);
  const maxY = Math.max(params.y0, params.y1);
  if (maxX - minX < 3 && maxY - minY < 3) return [];

  camera.updateMatrixWorld();
  const vp = new THREE.Matrix4().multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
  const vpE = vp.elements;
  const isPersp = (camera as THREE.PerspectiveCamera).isPerspectiveCamera === true;
  const proj = (v: THREE.Vector3) => projectWorldPoint(v, vpE, width, height, isPersp);

  const selected: number[] = [];
  const tmpA = new THREE.Vector3();
  const tmpB = new THREE.Vector3();
  const tmpC = new THREE.Vector3();

  for (const part of parts) {
    // 跳过隐藏的零件（含祖先被隐藏的情况）
    let vis = true;
    for (let cur: THREE.Object3D | null = part; cur; cur = cur.parent) {
      if (!cur.visible) {
        vis = false;
        break;
      }
    }
    if (!vis) continue;

    // 先用零件世界包围盒投影快速排除完全不相交的零件
    const wb = boxOf(part, false);
    if (wb.isEmpty()) continue;
    let bMinX = Infinity,
      bMinY = Infinity,
      bMaxX = -Infinity,
      bMaxY = -Infinity;
    let anyCornerBehind = false;
    for (let c = 0; c < 8; c++) {
      tmpA.set(c & 1 ? wb.max.x : wb.min.x, c & 2 ? wb.max.y : wb.min.y, c & 4 ? wb.max.z : wb.min.z);
      const sc = proj(tmpA);
      if (!sc) {
        anyCornerBehind = true;
        continue;
      }
      if (sc[0] < bMinX) bMinX = sc[0];
      if (sc[0] > bMaxX) bMaxX = sc[0];
      if (sc[1] < bMinY) bMinY = sc[1];
      if (sc[1] > bMaxY) bMaxY = sc[1];
    }
    if (!anyCornerBehind && (bMaxX < minX || bMinX > maxX || bMaxY < minY || bMinY > maxY)) {
      continue;
    }
    // 若整个世界包围盒都已经被选框完整包住，无论是包含选还是碰触选都必然命中！
    if (!anyCornerBehind && bMinX >= minX && bMaxX <= maxX && bMinY >= minY && bMaxY <= maxY) {
      selected.push(part.id);
      continue;
    }

    if (!crossing) {
      // Window 包含选：采样所有真实顶点，必须全部在框内
      let hasVerts = false;
      let allInside = true;
      const checkVert = (v: THREE.Vector3) => {
        const sc = proj(v);
        if (!sc || sc[0] < minX || sc[0] > maxX || sc[1] < minY || sc[1] > maxY) {
          allInside = false;
        }
      };
      forEachMesh(part, (mesh) => {
        if (!allInside) return;
        const pos = mesh.geometry.getAttribute('position');
        if (!pos || pos.count === 0) return;
        hasVerts = true;
        const step = Math.max(1, Math.floor(pos.count / 360));
        for (let i = 0; i < pos.count; i += step) {
          tmpA.fromBufferAttribute(pos, i).applyMatrix4(mesh.matrixWorld);
          checkVert(tmpA);
          if (!allInside) return;
        }
        // 确保末尾极值顶点也被检查
        tmpA.fromBufferAttribute(pos, pos.count - 1).applyMatrix4(mesh.matrixWorld);
        checkVert(tmpA);
      });
      forEachLine(part, (line) => {
        if (!allInside) return;
        const pos = line.geometry.getAttribute('position');
        if (!pos || pos.count === 0) return;
        hasVerts = true;
        const step = Math.max(1, Math.floor(pos.count / 360));
        for (let i = 0; i < pos.count; i += step) {
          tmpA.fromBufferAttribute(pos, i).applyMatrix4(line.matrixWorld);
          checkVert(tmpA);
          if (!allInside) return;
        }
      });
      forEachPoints(part, (pts) => {
        if (!allInside) return;
        const pos = pts.geometry.getAttribute('position');
        if (!pos || pos.count === 0) return;
        hasVerts = true;
        const step = Math.max(1, Math.floor(pos.count / 360));
        for (let i = 0; i < pos.count; i += step) {
          tmpA.fromBufferAttribute(pos, i).applyMatrix4(pts.matrixWorld);
          checkVert(tmpA);
          if (!allInside) return;
        }
      });
      if (hasVerts && allInside) selected.push(part.id);
    } else {
      // Crossing 碰触选：采样三角形三边/线段，任意边与选框相交（或顶点在框内）即命中
      let hit = false;
      forEachMesh(part, (mesh) => {
        if (hit) return;
        const pos = mesh.geometry.getAttribute('position');
        if (!pos || pos.count === 0) return;
        const idx = mesh.geometry.getIndex();
        const triCount = Math.floor((idx ? idx.count : pos.count) / 3);
        if (triCount <= 0) return;
        const triStep = Math.max(1, Math.floor(triCount / 450));
        for (let t = 0; t < triCount; t += triStep) {
          const i0 = idx ? idx.getX(t * 3) : t * 3;
          const i1 = idx ? idx.getX(t * 3 + 1) : t * 3 + 1;
          const i2 = idx ? idx.getX(t * 3 + 2) : t * 3 + 2;
          tmpA.fromBufferAttribute(pos, i0).applyMatrix4(mesh.matrixWorld);
          tmpB.fromBufferAttribute(pos, i1).applyMatrix4(mesh.matrixWorld);
          tmpC.fromBufferAttribute(pos, i2).applyMatrix4(mesh.matrixWorld);
          const p0 = proj(tmpA);
          const p1 = proj(tmpB);
          const p2 = proj(tmpC);
          if (p0 && p1 && segmentIntersectsRect(p0[0], p0[1], p1[0], p1[1], minX, minY, maxX, maxY)) {
            hit = true;
            return;
          }
          if (p1 && p2 && segmentIntersectsRect(p1[0], p1[1], p2[0], p2[1], minX, minY, maxX, maxY)) {
            hit = true;
            return;
          }
          if (p2 && p0 && segmentIntersectsRect(p2[0], p2[1], p0[0], p0[1], minX, minY, maxX, maxY)) {
            hit = true;
            return;
          }
        }
      });
      if (!hit) {
        forEachLine(part, (line) => {
          if (hit) return;
          const pos = line.geometry.getAttribute('position');
          if (!pos || pos.count < 2) return;
          const isSegs = (line as THREE.LineSegments).isLineSegments === true;
          const step = isSegs ? 2 : 1;
          const stride = Math.max(1, Math.floor(pos.count / 600)) * step;
          for (let i = 0; i + 1 < pos.count; i += stride) {
            tmpA.fromBufferAttribute(pos, i).applyMatrix4(line.matrixWorld);
            tmpB.fromBufferAttribute(pos, i + 1).applyMatrix4(line.matrixWorld);
            const p0 = proj(tmpA);
            const p1 = proj(tmpB);
            if (p0 && p1 && segmentIntersectsRect(p0[0], p0[1], p1[0], p1[1], minX, minY, maxX, maxY)) {
              hit = true;
              return;
            }
          }
        });
      }
      if (hit) selected.push(part.id);
    }
  }

  return selected;
}

interface ProjectedAxis2D {
  axis: 'x' | 'y' | 'z';
  end: [number, number];
  /** 指向相机程度（越大越靠前，用于画家算法前后遮挡排序） */
  depthScore: number;
  /** 屏幕长度（正对相机时缩短淡化） */
  screenLen: number;
}

interface ProjectedPlane2D {
  plane: 'xy' | 'yz' | 'xz';
  quad: [number, number][];
  depthScore: number;
}

export interface GizmoDragSession {
  handle: GizmoHandle;
  originWorld: THREE.Vector3;
  plane: THREE.Plane;
  axisVec: THREE.Vector3 | null;
  startHitWorld: THREE.Vector3;
  startAxisScalar: number;
  currentDelta: THREE.Vector3;
}

export class MoveGizmoController {
  readonly element: SVGSVGElement;
  private active = false;
  private hovered: GizmoHandle | null = null;
  private dragging: GizmoHandle | null = null;
  private dragBadgeText: string | null = null;

  private lastOrigin2d: [number, number] | null = null;
  private lastAxes2d: ProjectedAxis2D[] = [];
  private lastPlanes2d: ProjectedPlane2D[] = [];
  private marquee: { x0: number; y0: number; x1: number; y1: number } | null = null;

  constructor(container: HTMLElement) {
    this.element = svgEl('svg', {
      class: 'sl-gizmo-overlay',
      width: '100%',
      height: '100%',
    });
    Object.assign(this.element.style, {
      position: 'absolute',
      inset: '0',
      width: '100%',
      height: '100%',
      pointerEvents: 'none',
      overflow: 'visible',
      zIndex: '5',
    });
    container.appendChild(this.element);
  }

  setActive(on: boolean): void {
    if (this.active === on) return;
    this.active = on;
    if (!on) {
      this.hovered = null;
      this.dragging = null;
      this.dragBadgeText = null;
      this.lastOrigin2d = null;
      this.lastAxes2d = [];
      this.lastPlanes2d = [];
      if (!this.marquee) this.element.replaceChildren();
    }
  }

  isActive(): boolean {
    return this.active;
  }

  setHovered(h: GizmoHandle | null): boolean {
    if (this.hovered === h) return false;
    this.hovered = h;
    return true;
  }

  getHovered(): GizmoHandle | null {
    return this.hovered;
  }

  setDragState(handle: GizmoHandle | null, badgeText: string | null = null): void {
    this.dragging = handle;
    this.dragBadgeText = badgeText;
  }

  setMarquee(rect: { x0: number; y0: number; x1: number; y1: number } | null): void {
    this.marquee = rect;
  }

  /** 命中检测：判断鼠标坐标是否落在中心屏幕圆、双轴平面块或单轴箭头上 */
  hitTest(x: number, y: number): GizmoHandle | null {
    if (!this.active || !this.lastOrigin2d) return null;
    const [ox, oy] = this.lastOrigin2d;

    // 1. 中心屏幕自由拖拽圆环
    if (Math.hypot(x - ox, y - oy) <= 11) return 'screen';

    // 2. 双轴平面小方块（从前到后检测）
    for (let i = this.lastPlanes2d.length - 1; i >= 0; i--) {
      const p = this.lastPlanes2d[i];
      if (pointInQuad(x, y, p.quad)) return p.plane;
    }

    // 3. 三轴箭头杆与箭头尖端
    let bestAxis: 'x' | 'y' | 'z' | null = null;
    let bestDist = 11;
    for (const a of this.lastAxes2d) {
      if (a.screenLen < 14) continue;
      const d = pointToSegmentDist(x, y, ox, oy, a.end[0], a.end[1]);
      if (d <= bestDist) {
        bestDist = d;
        bestAxis = a.axis;
      }
    }
    return bestAxis;
  }

  /** 启动一次 3D 轴向或平面拖拽会话（建立经过手柄原点的最佳拾取参考平面） */
  beginDrag(
    handle: GizmoHandle,
    originWorld: THREE.Vector3,
    clientX: number,
    clientY: number,
    rect: DOMRect,
    camera: THREE.Camera,
  ): GizmoDragSession | null {
    const viewDir = cameraViewDirection(camera, originWorld);
    let planeNormal: THREE.Vector3;
    let axisVec: THREE.Vector3 | null = null;

    if (handle === 'x' || handle === 'y' || handle === 'z') {
      axisVec = AXIS_VEC[handle].clone();
      // 构造包含 axisVec 且法线尽量朝向相机的参考平面
      const side = new THREE.Vector3().crossVectors(axisVec, viewDir);
      if (side.lengthSq() < 1e-6) {
        const fallback = Math.abs(axisVec.y) < 0.9 ? new THREE.Vector3(0, 1, 0) : new THREE.Vector3(1, 0, 0);
        side.crossVectors(axisVec, fallback);
      }
      planeNormal = new THREE.Vector3().crossVectors(side, axisVec).normalize();
    } else if (handle === 'xy' || handle === 'yz' || handle === 'xz') {
      planeNormal = PLANE_META[handle].normal.clone();
      // 若视线几乎平行于该双轴平面，退化为垂直于视线的屏幕平面以防射线发散到无穷远
      if (Math.abs(planeNormal.dot(viewDir)) < 0.12) {
        planeNormal.copy(viewDir);
      }
    } else {
      planeNormal = viewDir.clone();
    }

    const plane = new THREE.Plane().setFromNormalAndCoplanarPoint(planeNormal, originWorld);
    const hit = this.intersectMousePlane(clientX, clientY, rect, camera, plane, originWorld);
    if (!hit) return null;

    return {
      handle,
      originWorld: originWorld.clone(),
      plane,
      axisVec,
      startHitWorld: hit,
      startAxisScalar: axisVec ? hit.clone().sub(originWorld).dot(axisVec) : 0,
      currentDelta: new THREE.Vector3(),
    };
  }

  /** 更新拖拽位移（返回相对本次拖拽起点的累计世界平移向量） */
  updateDrag(
    session: GizmoDragSession,
    clientX: number,
    clientY: number,
    rect: DOMRect,
    camera: THREE.Camera,
    snapStep = 0,
    maxDistance = Infinity,
  ): THREE.Vector3 {
    const hit = this.intersectMousePlane(clientX, clientY, rect, camera, session.plane, session.originWorld);
    if (!hit) return session.currentDelta.clone();

    const delta = new THREE.Vector3();
    if (session.axisVec) {
      let s = hit.sub(session.originWorld).dot(session.axisVec) - session.startAxisScalar;
      if (snapStep > 0) s = Math.round(s / snapStep) * snapStep;
      s = THREE.MathUtils.clamp(s, -maxDistance, maxDistance);
      delta.copy(session.axisVec).multiplyScalar(s);
    } else {
      delta.copy(hit).sub(session.startHitWorld);
      if (delta.length() > maxDistance) delta.setLength(maxDistance);
      if (snapStep > 0) {
        if (session.handle !== 'yz') delta.x = Math.round(delta.x / snapStep) * snapStep;
        if (session.handle !== 'xz') delta.y = Math.round(delta.y / snapStep) * snapStep;
        if (session.handle !== 'xy') delta.z = Math.round(delta.z / snapStep) * snapStep;
      }
    }
    session.currentDelta.copy(delta);
    return delta;
  }

  private intersectMousePlane(
    clientX: number,
    clientY: number,
    rect: DOMRect,
    camera: THREE.Camera,
    plane: THREE.Plane,
    anchor: THREE.Vector3,
  ): THREE.Vector3 | null {
    if (rect.width < 2 || rect.height < 2) return null;
    const ndc = new THREE.Vector2(
      ((clientX - rect.left) / rect.width) * 2 - 1,
      -(((clientY - rect.top) / rect.height) * 2 - 1),
    );
    camera.updateMatrixWorld();
    const raycaster = new THREE.Raycaster();
    raycaster.setFromCamera(ndc, camera);
    const denom = plane.normal.dot(raycaster.ray.direction);
    if (Math.abs(denom) < 1e-4) return null;
    const t = -(raycaster.ray.origin.dot(plane.normal) + plane.constant) / denom;
    if (!Number.isFinite(t) || ((camera as THREE.PerspectiveCamera).isPerspectiveCamera && t <= 0)) return null;
    const hit = raycaster.ray.at(t, new THREE.Vector3());
    // 防止极掠射角下交点飞出视野太远
    const camDist = Math.max(camera.position.distanceTo(anchor), 1e-3);
    if (hit.distanceTo(anchor) > camDist * 18) return null;
    return hit;
  }

  /** 每帧渲染三轴手柄与可选矩形选框 */
  render(params: {
    originWorld: THREE.Vector3 | null;
    camera: THREE.Camera;
    width: number;
    height: number;
    worldRadius: number;
  }): void {
    this.element.replaceChildren();
    const { originWorld, camera, width, height, worldRadius } = params;

    // 1. 先绘制三轴平移手柄
    if (this.active && originWorld && width >= 16 && height >= 16) {
      camera.updateMatrixWorld();
      const vp = new THREE.Matrix4().multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
      const vpE = vp.elements;
      const isPersp = (camera as THREE.PerspectiveCamera).isPerspectiveCamera === true;
      const o2 = projectWorldPoint(originWorld, vpE, width, height, isPersp);
      if (o2) {
        this.lastOrigin2d = o2;
        const viewDir = cameraViewDirection(camera, originWorld);
        const stepW = Math.max(worldRadius * 0.08, 1e-4);
        const baseLenPx = 76;

        const axes: ProjectedAxis2D[] = [];
        const axisDir2d: Partial<Record<'x' | 'y' | 'z', [number, number]>> = {};

        for (const axis of ['x', 'y', 'z'] as const) {
          const vec = AXIS_VEC[axis];
          const pStep = projectWorldPoint(originWorld.clone().addScaledVector(vec, stepW), vpE, width, height, isPersp);
          if (!pStep) continue;
          const dx = pStep[0] - o2[0];
          const dy = pStep[1] - o2[1];
          const rawLen = Math.hypot(dx, dy);
          // 视线几乎正对该轴时自然缩短，避免箭头迎面乱跳
          const sinAngle = Math.sqrt(Math.max(0, 1 - Math.min(1, Math.pow(vec.dot(viewDir), 2))));
          if (rawLen < 0.15 || sinAngle < 0.14) continue;
          const ux = dx / rawLen;
          const uy = dy / rawLen;
          const screenLen = baseLenPx * (0.42 + 0.58 * sinAngle);
          const end: [number, number] = [o2[0] + ux * screenLen, o2[1] + uy * screenLen];
          axisDir2d[axis] = [ux, uy];
          axes.push({
            axis,
            end,
            depthScore: vec.dot(viewDir),
            screenLen,
          });
        }

        // 双轴平面手柄（距离原点 18..34px 的平行四边形）
        const planes: ProjectedPlane2D[] = [];
        for (const key of ['xy', 'yz', 'xz'] as const) {
          const meta = PLANE_META[key];
          const da = axisDir2d[meta.a];
          const db = axisDir2d[meta.b];
          if (!da || !db) continue;
          // 两轴在屏幕上几乎共线时不画平面块
          const cross = Math.abs(da[0] * db[1] - da[1] * db[0]);
          if (cross < 0.28) continue;
          const r0 = 17;
          const r1 = 33;
          const quad: [number, number][] = [
            [o2[0] + da[0] * r0 + db[0] * r0, o2[1] + da[1] * r0 + db[1] * r0],
            [o2[0] + da[0] * r1 + db[0] * r0, o2[1] + da[1] * r1 + db[1] * r0],
            [o2[0] + da[0] * r1 + db[0] * r1, o2[1] + da[1] * r1 + db[1] * r1],
            [o2[0] + da[0] * r0 + db[0] * r1, o2[1] + da[1] * r0 + db[1] * r1],
          ];
          planes.push({
            plane: key,
            quad,
            depthScore: Math.abs(meta.normal.dot(viewDir)),
          });
        }

        axes.sort((a, b) => a.depthScore - b.depthScore);
        planes.sort((a, b) => a.depthScore - b.depthScore);
        this.lastAxes2d = axes;
        this.lastPlanes2d = planes;

        const g = svgEl('g', { 'data-layer': 'move-gizmo' });

        // 先画平面块
        for (const p of planes) {
          const meta = PLANE_META[p.plane];
          const hot = this.dragging === p.plane || (!this.dragging && this.hovered === p.plane);
          const dim = this.dragging && this.dragging !== p.plane;
          const pts = p.quad.map(([px, py]) => `${f2(px)},${f2(py)}`).join(' ');
          g.appendChild(
            svgEl('polygon', {
              points: pts,
              fill: hot ? meta.stroke : meta.fill,
              'fill-opacity': hot ? 0.42 : dim ? 0.08 : 0.22,
              stroke: meta.stroke,
              'stroke-width': hot ? 1.8 : 1.15,
              'stroke-opacity': dim ? 0.25 : 0.85,
              'stroke-linejoin': 'round',
            }),
          );
        }

        // 再画三轴杆与圆锥箭头
        for (const a of axes) {
          const col = AXIS_COLORS[a.axis];
          const hot = this.dragging === a.axis || (!this.dragging && this.hovered === a.axis);
          const dim = this.dragging && this.dragging !== a.axis;
          const color = hot ? col.hover : col.main;
          const vx = a.end[0] - o2[0];
          const vy = a.end[1] - o2[1];
          const len = Math.hypot(vx, vy) || 1;
          const ux = vx / len;
          const uy = vy / len;
          const nx = -uy;
          const ny = ux;
          const headLen = hot ? 15 : 13.5;
          const headHalfW = hot ? 5.8 : 4.8;
          const shaftEndX = a.end[0] - ux * (headLen * 0.72);
          const shaftEndY = a.end[1] - uy * (headLen * 0.72);

          // 拖拽时画出无限延伸的轴向辅助虚线
          if (this.dragging === a.axis) {
            g.appendChild(
              svgEl('line', {
                x1: f2(o2[0] - ux * 360),
                y1: f2(o2[1] - uy * 360),
                x2: f2(o2[0] + ux * 360),
                y2: f2(o2[1] + uy * 360),
                stroke: color,
                'stroke-width': 1.2,
                'stroke-opacity': 0.45,
                'stroke-dasharray': '5 4',
              }),
            );
          }

          // 白色柔光描边衬底，深浅模型表面都清晰可见
          g.appendChild(
            svgEl('line', {
              x1: f2(o2[0] + ux * 10),
              y1: f2(o2[1] + uy * 10),
              x2: f2(shaftEndX),
              y2: f2(shaftEndY),
              stroke: '#ffffff',
              'stroke-width': hot ? 5.2 : 4.2,
              'stroke-opacity': dim ? 0.2 : 0.65,
              'stroke-linecap': 'round',
            }),
          );
          g.appendChild(
            svgEl('line', {
              x1: f2(o2[0] + ux * 10),
              y1: f2(o2[1] + uy * 10),
              x2: f2(shaftEndX),
              y2: f2(shaftEndY),
              stroke: color,
              'stroke-width': hot ? 3.2 : 2.4,
              'stroke-opacity': dim ? 0.32 : 1,
              'stroke-linecap': 'round',
            }),
          );

          const bx = a.end[0] - ux * headLen;
          const by = a.end[1] - uy * headLen;
          const tipPts = `${f2(a.end[0])},${f2(a.end[1])} ${f2(bx + nx * headHalfW)},${f2(by + ny * headHalfW)} ${f2(bx - nx * headHalfW)},${f2(by - ny * headHalfW)}`;
          g.appendChild(
            svgEl('polygon', {
              points: tipPts,
              fill: color,
              'fill-opacity': dim ? 0.35 : 1,
              stroke: '#ffffff',
              'stroke-width': 0.9,
              'stroke-opacity': dim ? 0.2 : 0.75,
              'stroke-linejoin': 'round',
            }),
          );

          // 轴字母微标 (X / Y / Z)
          if (!dim) {
            const lx = a.end[0] + ux * 11;
            const ly = a.end[1] + uy * 11;
            const txt = svgEl('text', {
              x: f2(lx),
              y: f2(ly),
              fill: color,
              'font-size': hot ? 12.5 : 11,
              'font-weight': '700',
              'font-family': DIM_FONT_FAMILY,
              'text-anchor': 'middle',
              'dominant-baseline': 'central',
              stroke: '#ffffff',
              'stroke-width': 2.6,
              'paint-order': 'stroke',
            });
            txt.textContent = a.axis.toUpperCase();
            g.appendChild(txt);
          }
        }

        // 中心屏幕自由拖拽圆环
        const centerHot = this.dragging === 'screen' || (!this.dragging && this.hovered === 'screen');
        g.appendChild(
          svgEl('circle', {
            cx: f2(o2[0]),
            cy: f2(o2[1]),
            r: centerHot ? 9.5 : 8,
            fill: centerHot ? '#ff8a1f' : '#ffffff',
            stroke: centerHot ? '#ffffff' : '#1e293b',
            'stroke-width': 2.2,
          }),
        );
        g.appendChild(
          svgEl('circle', {
            cx: f2(o2[0]),
            cy: f2(o2[1]),
            r: 2.5,
            fill: centerHot ? '#ffffff' : '#ff8a1f',
          }),
        );

        // 拖拽过程中的实时位移数值胶囊
        if (this.dragging && this.dragBadgeText) {
          const label = this.dragBadgeText;
          const fs = 12;
          const estW = Math.max(68, label.length * 7.6 + 22);
          const bh = 24;
          const bx = Math.min(width - estW - 10, Math.max(10, o2[0] + 18));
          const by = Math.max(14, o2[1] - 38);
          g.appendChild(
            svgEl('rect', {
              x: f2(bx),
              y: f2(by),
              width: f2(estW),
              height: bh,
              rx: 7,
              fill: 'rgba(15, 23, 42, 0.9)',
              stroke: 'rgba(255, 255, 255, 0.22)',
              'stroke-width': 1,
            }),
          );
          const tEl = svgEl('text', {
            x: f2(bx + estW * 0.5),
            y: f2(by + bh * 0.5),
            fill: '#ffffff',
            'font-size': fs,
            'font-weight': '600',
            'font-family': DIM_FONT_FAMILY,
            'text-anchor': 'middle',
            'dominant-baseline': 'central',
          });
          tEl.textContent = label;
          g.appendChild(tEl);
        }

        this.element.appendChild(g);
      } else {
        this.lastOrigin2d = null;
        this.lastAxes2d = [];
        this.lastPlanes2d = [];
      }
    } else {
      this.lastOrigin2d = null;
      this.lastAxes2d = [];
      this.lastPlanes2d = [];
    }

    // 2. 绘制 CAD 矩形选框（左→右蓝色实线包含选，右→左绿色虚线碰触选）
    if (this.marquee) {
      const { x0, y0, x1, y1 } = this.marquee;
      const crossing = x1 < x0;
      const rx = Math.min(x0, x1);
      const ry = Math.min(y0, y1);
      const rw = Math.abs(x1 - x0);
      const rh = Math.abs(y1 - y0);
      if (rw >= 2 || rh >= 2) {
        const stroke = crossing ? '#10b981' : '#0d7cff';
        const fill = crossing ? 'rgba(16, 185, 129, 0.13)' : 'rgba(13, 124, 255, 0.13)';
        const rectAttrs: Record<string, string | number> = {
          x: f2(rx),
          y: f2(ry),
          width: f2(rw),
          height: f2(rh),
          fill,
          stroke,
          'stroke-width': 1.5,
        };
        if (crossing) rectAttrs['stroke-dasharray'] = '6 4';
        this.element.appendChild(svgEl('rect', rectAttrs));
      }
    }
  }

  dispose(): void {
    this.element.remove();
  }
}
