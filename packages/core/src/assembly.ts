import * as THREE from 'three';
import { boxOf, collectParts, isInternal } from './model';
import type {
  AssemblyConfig,
  AssemblyInsertMode,
  AssemblyPartMeta,
  AssemblyRotationAxis,
  AssemblyState,
} from './types';

export const DEFAULT_ASSEMBLY_CONFIG: Omit<AssemblyConfig, 'steps'> = {
  stepDuration: 0.7,
  endHold: 0.8,
  insertMode: 'radial',
  insertDistance: 0.8,
  rotate: true,
  rotationAxis: 'y',
  rotationDegrees: 360,
  rotationDirection: 1,
};

export const MIN_ASSEMBLY_SPEED = 0.25;
export const MAX_ASSEMBLY_SPEED = 4;

export function clampAssemblySpeed(speed: number): number {
  if (!Number.isFinite(speed) || speed <= 0) return 1;
  return Math.round(THREE.MathUtils.clamp(speed, MIN_ASSEMBLY_SPEED, MAX_ASSEMBLY_SPEED) * 100) / 100;
}

export function advanceAssemblyTime(
  currentTime: number,
  deltaSec: number,
  duration: number,
  speed: number,
  loop: boolean,
): { time: number; playing: boolean } {
  if (duration <= 0) return { time: 0, playing: false };
  const mult = clampAssemblySpeed(speed);
  let nextTime = currentTime + Math.max(0, deltaSec) * mult;
  if (nextTime >= duration) {
    if (loop) {
      nextTime = nextTime % duration;
      return { time: nextTime, playing: true };
    }
    return { time: duration, playing: false };
  }
  return { time: nextTime, playing: true };
}

export const IDLE_ASSEMBLY_STATE: AssemblyState = {
  active: false,
  playing: false,
  loop: true,
  speed: 1,
  time: 0,
  duration: 0,
  progress: 0,
  stepIndex: -1,
  activePartIds: [],
  activePartId: null,
  insertedCount: 0,
  totalSteps: 0,
  totalParts: 0,
  completed: false,
};

const AXIS_VECTORS: Record<AssemblyRotationAxis, THREE.Vector3> = {
  x: new THREE.Vector3(1, 0, 0),
  y: new THREE.Vector3(0, 1, 0),
  z: new THREE.Vector3(0, 0, 1),
};

const DIR_TOP = new THREE.Vector3(0, 1, 0);
const DIR_FRONT = new THREE.Vector3(0, 0, 1);

/** 零件属性里常见的说明/描述字段名（大小写不敏感） */
const DESC_KEYS = ['description', 'desc', 'note', 'notes', 'comment', 'comments', 'summary', '说明', '描述', '备注'];

export function extractPartDescription(obj: THREE.Object3D): string {
  const props = obj.userData.slProps as Record<string, string> | undefined;
  if (!props) return '';
  for (const [k, v] of Object.entries(props)) {
    if (!v || !v.trim()) continue;
    if (DESC_KEYS.includes(k.trim().toLowerCase())) return v.trim();
  }
  return '';
}

function parentAssemblyName(obj: THREE.Object3D, root: THREE.Object3D): string {
  const parent = obj.parent;
  if (!parent || parent === root) return '';
  return parent.name?.trim() ?? '';
}

export function collectAssemblyPartsMeta(root: THREE.Object3D): AssemblyPartMeta[] {
  root.updateMatrixWorld(true);
  const parts = collectParts(root);
  const modelCenter = boxOf(root, false).getCenter(new THREE.Vector3());
  const tmpCenter = new THREE.Vector3();
  return parts.map((obj) => {
    const box = boxOf(obj, false);
    if (box.isEmpty()) tmpCenter.copy(modelCenter);
    else box.getCenter(tmpCenter);
    return {
      id: obj.id,
      name: obj.name,
      nameKey: obj.userData.slNameKey as string | undefined,
      description: extractPartDescription(obj),
      assemblyName: parentAssemblyName(obj, root),
      centerY: tmpCenter.y,
      radialDist: tmpCenter.distanceTo(modelCenter),
    };
  });
}

export function computeAssemblyDuration(stepCount: number, stepDuration: number, endHold: number): number {
  if (stepCount <= 0) return 0;
  return stepCount * Math.max(0.05, stepDuration) + Math.max(0, endHold);
}

export interface ComputedAssemblyFrame {
  time: number;
  duration: number;
  progress: number;
  stepIndex: number;
  insertedCount: number;
  completed: boolean;
  /** 当前插入步骤的偏移系数：1 = 起点，0 = 已到位 */
  insertOffsetFactor: number;
  /** 当前插入步骤的缩放系数：>0 .. 1 */
  insertScaleFactor: number;
  /** 当前模型绕中心旋转的弧度 */
  rotationRad: number;
}

/**
 * 纯函数计算任意时刻的装配动画帧状态（用于实时播放、拖动进度条和离线 GIF 逐帧导出）。
 */
export function computeAssemblyFrame(
  time: number,
  config: Pick<AssemblyConfig, 'stepDuration' | 'endHold' | 'insertMode' | 'rotate' | 'rotationDegrees' | 'rotationDirection'>,
  stepCount: number,
): ComputedAssemblyFrame {
  if (stepCount <= 0) {
    return {
      time: 0,
      duration: 0,
      progress: 0,
      stepIndex: -1,
      insertedCount: 0,
      completed: false,
      insertOffsetFactor: 0,
      insertScaleFactor: 1,
      rotationRad: 0,
    };
  }
  const stepDur = Math.max(0.05, config.stepDuration);
  const endHold = Math.max(0, config.endHold);
  const insertTotal = stepCount * stepDur;
  const duration = insertTotal + endHold;
  const clampedTime = THREE.MathUtils.clamp(time, 0, duration);
  const progress = duration > 0 ? clampedTime / duration : 0;
  const rotationRad =
    config.rotate && config.rotationDegrees !== 0
      ? config.rotationDirection * THREE.MathUtils.degToRad(config.rotationDegrees) * progress
      : 0;

  if (clampedTime >= insertTotal) {
    return {
      time: clampedTime,
      duration,
      progress,
      stepIndex: -1,
      insertedCount: stepCount,
      completed: true,
      insertOffsetFactor: 0,
      insertScaleFactor: 1,
      rotationRad,
    };
  }

  const stepIndex = Math.min(stepCount - 1, Math.floor(clampedTime / stepDur));
  const localT = (clampedTime - stepIndex * stepDur) / stepDur;
  // 前 78% 滑入到位，后 22% 短暂停留稳住，让观众看清零件/分组与说明文字
  const moveT = THREE.MathUtils.clamp(localT / 0.78, 0, 1);

  let insertOffsetFactor = 0;
  let insertScaleFactor = 1;
  if (config.insertMode === 'scale') {
    const c1 = 1.35;
    const c3 = c1 + 1;
    const eased = 1 + c3 * Math.pow(moveT - 1, 3) + c1 * Math.pow(moveT - 1, 2);
    insertScaleFactor = Math.max(0.001, eased);
  } else {
    const eased = 1 - Math.pow(1 - moveT, 3);
    insertOffsetFactor = 1 - eased;
    insertScaleFactor = moveT < 0.14 ? 0.68 + 0.32 * (moveT / 0.14) : 1;
  }

  return {
    time: clampedTime,
    duration,
    progress,
    stepIndex,
    insertedCount: stepIndex + (moveT >= 1 ? 1 : 0),
    completed: false,
    insertOffsetFactor,
    insertScaleFactor,
    rotationRad,
  };
}

interface AssemblyUnit {
  obj: THREE.Object3D;
  id: number;
  origin: THREE.Vector3;
  scale0: THREE.Vector3;
  /** 飞入偏移（父节点局部坐标） */
  localOffset: THREE.Vector3;
  /** 未旋转时的世界包围盒中心（用于 3D 标注跟随） */
  restWorldCenter: THREE.Vector3;
}

const _worldDir = new THREE.Vector3();
const _localMat = new THREE.Matrix3();

/**
 * 装配动画控制器：
 * - 按步骤顺序插入零件；同一分组步骤内的多个零件同步飞入/缩放并同时出现
 * - 同步绕模型包围盒中心旋转（通过 animPivot，不改动相机也不影响原模型朝向）
 * - reset() 无损恢复每个零件的位置、缩放、显隐和旋转中心
 */
export class AssemblyController {
  private root: THREE.Object3D | null = null;
  private wrapper: THREE.Group | null = null;
  private pivot: THREE.Group | null = null;
  /** 按步骤分组的零件单元：同一内层数组中的零件同时出现 */
  private stepUnits: AssemblyUnit[][] = [];
  private allUnits: AssemblyUnit[] = [];
  private unitById = new Map<number, AssemblyUnit>();
  private allParts: THREE.Object3D[] = [];
  private enabledIds = new Set<number>();
  private ancestors: THREE.Object3D[] = [];
  private savedVisibility: Map<THREE.Object3D, boolean> | null = null;
  private pivotCenter = new THREE.Vector3();
  private config: AssemblyConfig | null = null;
  private _active = false;

  get active(): boolean {
    return this._active;
  }

  get totalSteps(): number {
    return this.stepUnits.length;
  }

  get totalParts(): number {
    return this.allUnits.length;
  }

  get duration(): number {
    if (!this.config) return 0;
    return computeAssemblyDuration(this.stepUnits.length, this.config.stepDuration, this.config.endHold);
  }

  private restoreSceneToRest(clearSnapshot: boolean): void {
    for (const u of this.allUnits) {
      u.obj.position.copy(u.origin);
      u.obj.scale.copy(u.scale0);
    }
    if (this.savedVisibility) {
      for (const [obj, vis] of this.savedVisibility) obj.visible = vis;
      if (clearSnapshot) this.savedVisibility = null;
    }
    if (this.pivot) {
      this.pivot.position.set(0, 0, 0);
      this.pivot.quaternion.identity();
    }
    if (this.wrapper) {
      this.wrapper.position.set(0, 0, 0);
    }
    this.pivot?.updateMatrixWorld(true);
    this.stepUnits = [];
    this.allUnits = [];
    this.unitById.clear();
    this.allParts = [];
    this.enabledIds.clear();
    this.ancestors = [];
  }

  prepare(
    root: THREE.Object3D,
    wrapper: THREE.Group,
    pivot: THREE.Group,
    modelRadius: number,
    config: AssemblyConfig,
  ): void {
    const preserveSnapshot = this._active && this.root === root && this.savedVisibility !== null;
    this.restoreSceneToRest(!preserveSnapshot);

    this.root = root;
    this.wrapper = wrapper;
    this.pivot = pivot;
    this.config = { ...config, steps: config.steps.map((g) => [...g]) };

    if (!preserveSnapshot) {
      const snap = new Map<THREE.Object3D, boolean>();
      const record = (o: THREE.Object3D) => {
        if (isInternal(o)) return;
        snap.set(o, o.visible);
        for (const c of o.children) record(c);
      };
      record(root);
      this.savedVisibility = snap;
    }

    pivot.position.set(0, 0, 0);
    pivot.quaternion.identity();
    wrapper.position.set(0, 0, 0);
    pivot.updateMatrixWorld(true);

    const modelBox = boxOf(root, false);
    if (modelBox.isEmpty()) this.pivotCenter.set(0, 0, 0);
    else modelBox.getCenter(this.pivotCenter);

    const allParts = collectParts(root);
    this.allParts = allParts;
    const partMap = new Map<number, THREE.Object3D>();
    for (const p of allParts) partMap.set(p.id, p);

    const radius = Math.max(modelRadius, 1e-4);
    const worldDist = radius * Math.max(0.05, config.insertDistance);
    const seen = new Set<number>();
    const ancestorSet = new Set<THREE.Object3D>();

    for (const groupIds of config.steps) {
      const groupUnits: AssemblyUnit[] = [];
      for (const id of groupIds) {
        if (seen.has(id)) continue;
        const obj = partMap.get(id);
        if (!obj || !obj.parent) continue;
        seen.add(id);

        const partBox = boxOf(obj, false);
        const restWorldCenter = partBox.isEmpty() ? this.pivotCenter.clone() : partBox.getCenter(new THREE.Vector3());
        const localOffset = new THREE.Vector3();

        if (config.insertMode !== 'scale') {
          this.resolveWorldDirection(config.insertMode, restWorldCenter, radius, _worldDir);
          _localMat.setFromMatrix4(obj.parent.matrixWorld);
          if (Math.abs(_localMat.determinant()) > 1e-18) {
            _localMat.invert();
            localOffset.copy(_worldDir).multiplyScalar(worldDist).applyMatrix3(_localMat);
          }
        }

        const unit: AssemblyUnit = {
          obj,
          id,
          origin: obj.position.clone(),
          scale0: obj.scale.clone(),
          localOffset,
          restWorldCenter,
        };
        groupUnits.push(unit);
        this.allUnits.push(unit);
        this.unitById.set(id, unit);
        this.enabledIds.add(id);

        for (let p: THREE.Object3D | null = obj.parent; p && p !== wrapper; p = p.parent) ancestorSet.add(p);
      }
      if (groupUnits.length > 0) this.stepUnits.push(groupUnits);
    }

    this.ancestors = [...ancestorSet];
    this._active = this.stepUnits.length > 0;
  }

  private resolveWorldDirection(
    mode: Exclude<AssemblyInsertMode, 'scale'>,
    partCenter: THREE.Vector3,
    radius: number,
    out: THREE.Vector3,
  ): void {
    if (mode === 'top') {
      out.copy(DIR_TOP);
      return;
    }
    if (mode === 'front') {
      out.copy(DIR_FRONT);
      return;
    }
    out.copy(partCenter).sub(this.pivotCenter);
    if (out.lengthSq() < radius * radius * 0.0016) {
      out.copy(DIR_TOP);
    } else {
      out.normalize();
    }
  }

  apply(time: number, playing: boolean, loop: boolean, speed = 1): AssemblyState {
    const safeSpeed = clampAssemblySpeed(speed);
    if (!this._active || !this.config || !this.pivot || !this.wrapper) {
      return { ...IDLE_ASSEMBLY_STATE, loop, speed: safeSpeed };
    }
    const frame = computeAssemblyFrame(time, this.config, this.stepUnits.length);

    this.pivot.position.copy(this.pivotCenter);
    this.wrapper.position.set(-this.pivotCenter.x, -this.pivotCenter.y, -this.pivotCenter.z);
    this.pivot.quaternion.setFromAxisAngle(AXIS_VECTORS[this.config.rotationAxis], frame.rotationRad);

    for (const a of this.ancestors) a.visible = true;
    for (const p of this.allParts) {
      if (!this.enabledIds.has(p.id)) p.visible = false;
    }

    for (let i = 0; i < this.stepUnits.length; i++) {
      const group = this.stepUnits[i];
      if (frame.completed || i < frame.stepIndex) {
        for (const u of group) {
          u.obj.visible = true;
          u.obj.position.copy(u.origin);
          u.obj.scale.copy(u.scale0);
        }
      } else if (i === frame.stepIndex) {
        for (const u of group) {
          u.obj.visible = true;
          u.obj.position.copy(u.origin).addScaledVector(u.localOffset, frame.insertOffsetFactor);
          u.obj.scale.copy(u.scale0).multiplyScalar(frame.insertScaleFactor);
        }
      } else {
        for (const u of group) {
          u.obj.visible = false;
          u.obj.position.copy(u.origin);
          u.obj.scale.copy(u.scale0);
        }
      }
    }

    this.pivot.updateMatrixWorld(true);

    const activeGroup = frame.stepIndex >= 0 ? this.stepUnits[frame.stepIndex] : null;
    const activePartIds = activeGroup ? activeGroup.map((u) => u.id) : [];
    return {
      active: true,
      playing,
      loop,
      speed: safeSpeed,
      time: frame.time,
      duration: frame.duration,
      progress: frame.progress,
      stepIndex: frame.stepIndex,
      activePartIds,
      activePartId: activePartIds[0] ?? null,
      insertedCount: frame.insertedCount,
      totalSteps: this.stepUnits.length,
      totalParts: this.allUnits.length,
      completed: frame.completed,
    };
  }

  /** 获取单个零件或分组在当前旋转姿态下的目标装配中心（世界坐标），用于 3D 跟随标注 */
  getPartsWorldAnchor(partIds: number[]): THREE.Vector3 | null {
    if (!this.pivot || !partIds.length) return null;
    const sum = new THREE.Vector3();
    let count = 0;
    for (const id of partIds) {
      const u = this.unitById.get(id);
      if (!u) continue;
      sum.add(u.restWorldCenter);
      count++;
    }
    if (count === 0) return null;
    return sum
      .divideScalar(count)
      .sub(this.pivotCenter)
      .applyQuaternion(this.pivot.quaternion)
      .add(this.pivotCenter);
  }

  /** 在静息姿态下执行回调（供缩略图渲染使用，不受当前旋转或飞入偏移影响） */
  withRestPose<T>(partIds: number[], fn: (worldCorrection: THREE.Matrix4 | null) => T): T {
    if (!this._active || !this.wrapper) return fn(null);
    const saved: { obj: THREE.Object3D; pos: THREE.Vector3; scale: THREE.Vector3 }[] = [];
    for (const id of partIds) {
      const u = this.unitById.get(id);
      if (!u) continue;
      if (!u.obj.position.equals(u.origin) || !u.obj.scale.equals(u.scale0)) {
        saved.push({ obj: u.obj, pos: u.obj.position.clone(), scale: u.obj.scale.clone() });
        u.obj.position.copy(u.origin);
        u.obj.scale.copy(u.scale0);
        u.obj.updateMatrixWorld(true);
      }
    }
    const restWrapper = new THREE.Matrix4().makeRotationFromQuaternion(this.wrapper.quaternion);
    const corr = restWrapper.multiply(this.wrapper.matrixWorld.clone().invert());
    try {
      return fn(corr);
    } finally {
      for (const s of saved) {
        s.obj.position.copy(s.pos);
        s.obj.scale.copy(s.scale);
        s.obj.updateMatrixWorld(true);
      }
    }
  }

  reset(): void {
    if (!this._active && !this.savedVisibility) return;
    this.restoreSceneToRest(true);
    this.root = null;
    this.wrapper = null;
    this.pivot = null;
    this.config = null;
    this._active = false;
  }
}
