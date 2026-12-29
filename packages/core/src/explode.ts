import * as THREE from 'three';
import type { ExplodeMode } from './types';
import { boxOf, collectParts, containsPart, contentChildren, isPart } from './model';

/** 每种模式下，系数为 1 时零件移动的距离是它到中心距离的多少倍 */
const SPREAD: Record<ExplodeMode, number> = {
  hierarchical: 1.2,
  radial: 1.5,
  axisX: 1.5,
  axisY: 1.5,
  axisZ: 1.5,
  manual: 0,
};

interface ExplodeUnit {
  obj: THREE.Object3D;
  /** 爆炸前的局部位置 */
  origin: THREE.Vector3;
  /** 世界坐标下的位移方向（含长度） */
  dir: THREE.Vector3;
  /** 世界方向 → 父节点局部方向 */
  toLocal: THREE.Matrix3;
}

interface PartRestRecord {
  obj: THREE.Object3D;
  /** 未施加任何自动/手动爆炸时的原始局部位置 */
  originLocal: THREE.Vector3;
  /** 未施加任何爆炸时的世界包围盒中心（用于绘制装配轨迹虚线与固化爆炸） */
  restWorldCenter: THREE.Vector3;
  /** 世界位移向量 → 父节点局部空间位移向量 */
  toLocal: THREE.Matrix3;
}

const _offset = new THREE.Vector3();
const _manualLocal = new THREE.Vector3();

/**
 * 爆炸图控制器（支持自动层级/径向/轴向爆炸 + 零件级手动刚体平移 + 爆炸轨迹虚线）。
 *
 * - 自动方向只在切换模式时按静息姿态计算一次，拖动滑块时线性插值，几千个零件也能实时拖动。
 * - 手动偏移量 `manualOffsets` 统一以世界坐标系向量 `[dx, dy, dz]` 记录在叶子零件上，
 *   应用时左乘各零件父节点的逆线性变换矩阵，保证局部坐标系带旋转/镜像的多个零件被框选一起移动时严格刚体同步。
 */
export class ExplodeController {
  private units: ExplodeUnit[] = [];
  private preparedFor: { root: THREE.Object3D; mode: ExplodeMode } | null = null;
  private restRoot: THREE.Object3D | null = null;
  private restParts = new Map<number, PartRestRecord>();
  /** 叶子零件 ID → 世界空间手动平移向量 */
  private manualOffsets = new Map<number, THREE.Vector3>();

  /** 3D 视口内的虚线装配轨迹引导线组 */
  readonly trailGroup = new THREE.Group();
  private trailLine: THREE.LineSegments | null = null;
  private trailMat: THREE.LineDashedMaterial | null = null;
  private trailsEnabled = true;
  private lastTrailPairs: [THREE.Vector3, THREE.Vector3][] = [];

  constructor() {
    this.trailGroup.userData.slInternal = true;
    this.trailGroup.visible = false;
  }

  /** 完全恢复所有零件到静息装配位置并清空自动与手动缓存 */
  reset(clearManual = true): void {
    for (const u of this.units) u.obj.position.copy(u.origin);
    for (const r of this.restParts.values()) r.obj.position.copy(r.originLocal);
    this.units = [];
    this.preparedFor = null;
    if (clearManual) {
      this.manualOffsets.clear();
      this.restParts.clear();
      this.restRoot = null;
      this.lastTrailPairs = [];
      this.clearTrailGeometry();
    }
  }

  setTrailsEnabled(enabled: boolean): void {
    this.trailsEnabled = enabled;
    this.trailGroup.visible = enabled && this.lastTrailPairs.length > 0;
  }

  getTrailsEnabled(): boolean {
    return this.trailsEnabled;
  }

  setTrailColor(hex: string, scaleRadius = 1): void {
    if (this.trailMat) {
      this.trailMat.color.set(hex);
      const unit = Math.max(scaleRadius * 0.022, 1e-4);
      this.trailMat.dashSize = unit;
      this.trailMat.gapSize = unit * 0.72;
      this.trailMat.needsUpdate = true;
    }
  }

  hasManualOffsets(): boolean {
    for (const v of this.manualOffsets.values()) {
      if (v.lengthSq() > 1e-10) return true;
    }
    return false;
  }

  getMovedPartCount(): number {
    let n = 0;
    for (const v of this.manualOffsets.values()) {
      if (v.lengthSq() > 1e-10) n++;
    }
    return n;
  }

  hasManualOffsetForAny(partIds: Iterable<number>): boolean {
    for (const id of partIds) {
      const v = this.manualOffsets.get(id);
      if (v && v.lengthSq() > 1e-10) return true;
    }
    return false;
  }

  getMovedCountFor(partIds: Iterable<number>): number {
    let n = 0;
    for (const id of partIds) {
      const v = this.manualOffsets.get(id);
      if (v && v.lengthSq() > 1e-10) n++;
    }
    return n;
  }

  /** 读取一组零件当前的平均手动世界位移 */
  getAverageManualOffset(partIds: number[]): [number, number, number] | null {
    if (!partIds.length) return null;
    let sx = 0,
      sy = 0,
      sz = 0;
    for (const id of partIds) {
      const v = this.manualOffsets.get(id);
      if (v) {
        sx += v.x;
        sy += v.y;
        sz += v.z;
      }
    }
    const n = partIds.length;
    return [sx / n, sy / n, sz / n];
  }

  /** 导出当前所有非零手动偏移（partId → [dx, dy, dz]） */
  getManualOffsetsSnapshot(): Map<number, [number, number, number]> {
    const out = new Map<number, [number, number, number]>();
    for (const [id, v] of this.manualOffsets) {
      if (v.lengthSq() > 1e-10) out.set(id, [v.x, v.y, v.z]);
    }
    return out;
  }

  /** 批量替换手动偏移映射 */
  setManualOffsetsSnapshot(snap: Map<number, [number, number, number]>): void {
    this.manualOffsets.clear();
    for (const [id, [x, y, z]] of snap) {
      if (x * x + y * y + z * z > 1e-10) {
        this.manualOffsets.set(id, new THREE.Vector3(x, y, z));
      }
    }
  }

  /** 对指定叶子零件叠加上一段世界平移增量 */
  addManualDelta(partIds: Iterable<number>, deltaWorld: THREE.Vector3): void {
    if (deltaWorld.lengthSq() < 1e-14) return;
    for (const id of partIds) {
      const cur = this.manualOffsets.get(id);
      if (cur) {
        cur.add(deltaWorld);
        if (cur.lengthSq() <= 1e-10) this.manualOffsets.delete(id);
      } else {
        this.manualOffsets.set(id, deltaWorld.clone());
      }
    }
  }

  /** 直接设置指定叶子零件的绝对世界手动偏移 */
  setManualOffsetForParts(partIds: Iterable<number>, offsetWorld: THREE.Vector3): void {
    const zero = offsetWorld.lengthSq() <= 1e-10;
    for (const id of partIds) {
      if (zero) this.manualOffsets.delete(id);
      else this.manualOffsets.set(id, offsetWorld.clone());
    }
  }

  /** 清除指定零件（或全部零件）的手动位移 */
  clearManualOffsets(partIds?: Iterable<number>): void {
    if (!partIds) {
      this.manualOffsets.clear();
      return;
    }
    for (const id of partIds) this.manualOffsets.delete(id);
  }

  /**
   * 将当前自动爆炸（或混合状态）下每个零件相对静息装配位置的真实世界位移固化为手动位移，
   * 随后即可在 `manual` 模式下对局部炸乱的零件单独归位或微调。
   */
  bakeCurrentToManual(root: THREE.Object3D, mode: ExplodeMode, factor: number, modelAxes: THREE.Quaternion): void {
    this.ensureRestParts(root);
    this.apply(root, mode, factor, modelAxes);
    const next = new Map<number, THREE.Vector3>();
    const curCenter = new THREE.Vector3();
    for (const [id, rec] of this.restParts) {
      const b = boxOf(rec.obj, false);
      if (b.isEmpty()) continue;
      b.getCenter(curCenter);
      const delta = curCenter.clone().sub(rec.restWorldCenter);
      if (delta.lengthSq() > 1e-10) next.set(id, delta);
    }
    this.manualOffsets = next;
    this.apply(root, 'manual', 0, modelAxes);
  }

  /** 确保已缓存当前模型所有零件在未爆炸静息状态下的局部原点与世界包围盒中心 */
  ensureRestParts(root: THREE.Object3D): void {
    if (this.restRoot === root && this.restParts.size > 0) return;
    // 先把可能存在的旧位移复原
    for (const u of this.units) u.obj.position.copy(u.origin);
    for (const r of this.restParts.values()) r.obj.position.copy(r.originLocal);
    this.units = [];
    this.preparedFor = null;
    this.restParts.clear();
    this.restRoot = root;

    root.updateMatrixWorld(true);
    const parts = collectParts(root);
    for (const part of parts) {
      const parent = part.parent;
      if (!parent) continue;
      const toLocal = new THREE.Matrix3().setFromMatrix4(parent.matrixWorld);
      if (Math.abs(toLocal.determinant()) < 1e-18) continue;
      toLocal.invert();
      const box = boxOf(part, false);
      const restWorldCenter = box.isEmpty()
        ? part.getWorldPosition(new THREE.Vector3())
        : box.getCenter(new THREE.Vector3());
      this.restParts.set(part.id, {
        obj: part,
        originLocal: part.position.clone(),
        restWorldCenter,
        toLocal,
      });
    }
  }

  /** 当模型整体旋转轴（Y-up / Z-up）发生切换时，刷新父级局部逆矩阵与静息世界中心 */
  invalidateCoordinateSpace(root: THREE.Object3D): void {
    const savedManual = this.getManualOffsetsSnapshot();
    this.reset(true);
    this.ensureRestParts(root);
    this.setManualOffsetsSnapshot(savedManual);
  }

  apply(
    root: THREE.Object3D,
    mode: ExplodeMode,
    factor: number,
    modelAxes: THREE.Quaternion,
    modelRadius = 1,
    trailColor = '#64748b',
  ): void {
    this.ensureRestParts(root);

    // 1. 先恢复所有节点到静息位置（包括层级爆炸可能移动过的中间父组件）
    for (const u of this.units) u.obj.position.copy(u.origin);
    for (const r of this.restParts.values()) r.obj.position.copy(r.originLocal);

    // 2. 施加自动爆炸分量（manual 模式下自动爆炸分量为 0）
    if (mode !== 'manual' && factor > 0) {
      if (!this.preparedFor || this.preparedFor.root !== root || this.preparedFor.mode !== mode) {
        this.prepareAutoUnits(root, mode, modelAxes);
      }
      const k = factor * SPREAD[mode];
      for (const u of this.units) {
        _offset.copy(u.dir).multiplyScalar(k).applyMatrix3(u.toLocal);
        u.obj.position.copy(u.origin).add(_offset);
      }
    }

    // 3. 叠加手动世界位移分量
    if (this.manualOffsets.size > 0) {
      // 若刚跑过 hierarchical 父级移动，父节点位置变了但旋转/缩放没变，toLocal 线性逆矩阵依然精确成立
      for (const [id, deltaWorld] of this.manualOffsets) {
        if (deltaWorld.lengthSq() <= 1e-10) continue;
        const rec = this.restParts.get(id);
        if (!rec || !rec.obj.visible) {
          // 隐藏零件照常保持其偏移位置，以便再次显示时仍在移开位置
          if (rec) {
            _manualLocal.copy(deltaWorld).applyMatrix3(rec.toLocal);
            rec.obj.position.add(_manualLocal);
          }
          continue;
        }
        _manualLocal.copy(deltaWorld).applyMatrix3(rec.toLocal);
        rec.obj.position.add(_manualLocal);
      }
    }

    root.updateMatrixWorld(true);
    this.rebuildTrails(modelRadius, trailColor);
  }

  /** 返回当前可见的装配爆炸轨迹线段（世界坐标对 [起点, 终点]），供视口虚线与矢量 PDF 线稿共用 */
  getVisibleTrailSegments(): [THREE.Vector3, THREE.Vector3][] {
    if (!this.trailsEnabled) return [];
    return this.lastTrailPairs;
  }

  private isEffectivelyVisible(obj: THREE.Object3D): boolean {
    for (let cur: THREE.Object3D | null = obj; cur; cur = cur.parent) {
      if (!cur.visible) return false;
    }
    return true;
  }

  /**
   * 按相同的手动位移向量智能聚类零件：
   * 例如用户框选了顶部 5 段弧形收口条一起上移 240mm，聚合成 1 条干净的中心装配虚线，避免 5 条平行虚线造成画面杂乱。
   */
  private rebuildTrails(modelRadius: number, trailColor: string): void {
    const pairs: [THREE.Vector3, THREE.Vector3][] = [];
    if (this.manualOffsets.size > 0) {
      const tol = Math.max(modelRadius * 1e-3, 1e-4);
      const invTol = 1 / tol;
      const groups = new Map<string, { delta: THREE.Vector3; restBox: THREE.Box3; count: number }>();

      for (const [id, delta] of this.manualOffsets) {
        if (delta.lengthSq() <= tol * tol) continue;
        const rec = this.restParts.get(id);
        if (!rec || !this.isEffectivelyVisible(rec.obj)) continue;
        const key = `${Math.round(delta.x * invTol)},${Math.round(delta.y * invTol)},${Math.round(delta.z * invTol)}`;
        let g = groups.get(key);
        if (!g) {
          g = { delta: delta.clone(), restBox: new THREE.Box3(), count: 0 };
          groups.set(key, g);
        }
        g.restBox.expandByPoint(rec.restWorldCenter);
        g.count++;
      }

      for (const g of groups.values()) {
        if (g.count === 0) continue;
        const start = g.restBox.getCenter(new THREE.Vector3());
        // 若自动爆炸同时开启，终点以当前实际中心为准；纯手动时终点即为 start + delta
        const end = start.clone().add(g.delta);
        if (start.distanceToSquared(end) > tol * tol) {
          pairs.push([start, end]);
        }
      }
    }

    this.lastTrailPairs = pairs;
    if (!pairs.length) {
      this.clearTrailGeometry();
      this.trailGroup.visible = false;
      return;
    }

    const positions = new Float32Array(pairs.length * 6);
    for (let i = 0; i < pairs.length; i++) {
      const [a, b] = pairs[i];
      const o = i * 6;
      positions[o] = a.x;
      positions[o + 1] = a.y;
      positions[o + 2] = a.z;
      positions[o + 3] = b.x;
      positions[o + 4] = b.y;
      positions[o + 5] = b.z;
    }

    const unit = Math.max(modelRadius * 0.022, 1e-4);
    if (!this.trailMat) {
      this.trailMat = new THREE.LineDashedMaterial({
        color: trailColor,
        dashSize: unit,
        gapSize: unit * 0.72,
        transparent: true,
        opacity: 0.68,
        depthWrite: false,
      });
    } else {
      this.trailMat.color.set(trailColor);
      this.trailMat.dashSize = unit;
      this.trailMat.gapSize = unit * 0.72;
    }

    if (!this.trailLine) {
      const geom = new THREE.BufferGeometry();
      geom.setAttribute('position', new THREE.BufferAttribute(positions, 3));
      this.trailLine = new THREE.LineSegments(geom, this.trailMat);
      this.trailLine.userData.slInternal = true;
      this.trailLine.raycast = () => {};
      this.trailLine.computeLineDistances();
      this.trailGroup.add(this.trailLine);
    } else {
      this.trailLine.geometry.dispose();
      const geom = new THREE.BufferGeometry();
      geom.setAttribute('position', new THREE.BufferAttribute(positions, 3));
      this.trailLine.geometry = geom;
      this.trailLine.computeLineDistances();
    }

    this.trailGroup.visible = this.trailsEnabled;
  }

  private clearTrailGeometry(): void {
    if (this.trailLine) {
      this.trailGroup.remove(this.trailLine);
      this.trailLine.geometry.dispose();
      this.trailLine = null;
    }
  }

  dispose(): void {
    this.clearTrailGeometry();
    this.trailMat?.dispose();
    this.trailMat = null;
  }

  private prepareAutoUnits(root: THREE.Object3D, mode: ExplodeMode, modelAxes: THREE.Quaternion): void {
    for (const u of this.units) u.obj.position.copy(u.origin);
    for (const r of this.restParts.values()) r.obj.position.copy(r.originLocal);
    this.units = [];
    root.updateMatrixWorld(true);

    const addUnit = (obj: THREE.Object3D, dir: THREE.Vector3) => {
      const parent = obj.parent;
      if (!parent || dir.lengthSq() < 1e-18) return;
      const toLocal = new THREE.Matrix3().setFromMatrix4(parent.matrixWorld);
      if (Math.abs(toLocal.determinant()) < 1e-18) return;
      toLocal.invert();
      this.units.push({ obj, origin: obj.position.clone(), dir, toLocal });
    };

    if (mode === 'hierarchical') {
      const visit = (node: THREE.Object3D) => {
        if (isPart(node)) return;
        const kids = contentChildren(node).filter(containsPart);
        if (kids.length >= 2) {
          const center = boxOf(node).getCenter(new THREE.Vector3());
          for (const kid of kids) {
            const c = boxOf(kid).getCenter(new THREE.Vector3());
            addUnit(kid, c.sub(center));
          }
        }
        for (const kid of kids) visit(kid);
      };
      visit(root);
    } else if (mode !== 'manual') {
      const parts = collectParts(root);
      const center = boxOf(root).getCenter(new THREE.Vector3());
      let axis: THREE.Vector3 | null = null;
      if (mode !== 'radial') {
        axis = new THREE.Vector3(mode === 'axisX' ? 1 : 0, mode === 'axisY' ? 1 : 0, mode === 'axisZ' ? 1 : 0);
        axis.applyQuaternion(modelAxes).normalize();
      }
      for (const part of parts) {
        const dir = boxOf(part).getCenter(new THREE.Vector3()).sub(center);
        if (axis) dir.copy(axis).multiplyScalar(dir.dot(axis));
        addUnit(part, dir);
      }
    }

    this.preparedFor = { root, mode };
  }
}
