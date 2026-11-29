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

const _offset = new THREE.Vector3();

/**
 * 爆炸图控制器。
 *
 * 方向只在切换模式时计算一次（在未爆炸的状态下），拖动滑块时只做线性插值，
 * 所以几千个零件也能实时拖动。
 */
export class ExplodeController {
  private units: ExplodeUnit[] = [];
  private preparedFor: { root: THREE.Object3D; mode: ExplodeMode } | null = null;

  /** 恢复所有零件到原始位置并清空缓存 */
  reset(): void {
    for (const u of this.units) u.obj.position.copy(u.origin);
    this.units = [];
    this.preparedFor = null;
  }

  apply(root: THREE.Object3D, mode: ExplodeMode, factor: number, modelAxes: THREE.Quaternion): void {
    if (!this.preparedFor || this.preparedFor.root !== root || this.preparedFor.mode !== mode) {
      this.prepare(root, mode, modelAxes);
    }
    const k = factor * SPREAD[mode];
    for (const u of this.units) {
      _offset.copy(u.dir).multiplyScalar(k).applyMatrix3(u.toLocal);
      u.obj.position.copy(u.origin).add(_offset);
    }
    root.updateMatrixWorld(true);
  }

  private prepare(root: THREE.Object3D, mode: ExplodeMode, modelAxes: THREE.Quaternion): void {
    this.reset();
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
      // 每一层装配：子装配 / 零件从这一层的中心向外推开；子装配内部再递归展开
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
    } else {
      const parts = collectParts(root);
      const center = boxOf(root).getCenter(new THREE.Vector3());
      let axis: THREE.Vector3 | null = null;
      if (mode !== 'radial') {
        // 轴向按模型自己的坐标轴（例如 STEP 的 Z 轴朝上）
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
