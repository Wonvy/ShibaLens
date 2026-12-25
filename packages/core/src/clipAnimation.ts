import * as THREE from 'three';
import type { ModelAnimationClipInfo, ModelAnimationState } from './types';

export const MIN_MODEL_ANIM_SPEED = 0.25;
export const MAX_MODEL_ANIM_SPEED = 4;

export function clampModelAnimSpeed(speed: number): number {
  if (!Number.isFinite(speed) || speed <= 0) return 1;
  return Math.round(THREE.MathUtils.clamp(speed, MIN_MODEL_ANIM_SPEED, MAX_MODEL_ANIM_SPEED) * 100) / 100;
}

export const IDLE_MODEL_ANIMATION_STATE: ModelAnimationState = {
  clips: [],
  clipIndex: -1,
  playing: false,
  loop: true,
  speed: 1,
  time: 0,
  duration: 0,
  progress: 0,
};

/**
 * 模型原生自带动画控制器（glTF / GLB / FBX / Collada 骨骼、关键帧、变形目标）。
 * 与 AssemblyController（装配拆装动画）相互独立，按需驱动 THREE.AnimationMixer。
 */
export class ModelAnimationController {
  private mixer: THREE.AnimationMixer | null = null;
  private clips: THREE.AnimationClip[] = [];
  private clipInfos: ModelAnimationClipInfo[] = [];
  private action: THREE.AnimationAction | null = null;
  private clipIndex = -1;
  private playing = false;
  private loop = true;
  private speed = 1;
  private time = 0;

  get hasClips(): boolean {
    return this.clips.length > 0;
  }

  get isPlaying(): boolean {
    return this.playing && this.action !== null;
  }

  getClips(): ModelAnimationClipInfo[] {
    return this.clipInfos.map((c) => ({ ...c }));
  }

  getState(): ModelAnimationState {
    const duration = this.currentDuration();
    const clampedTime = duration > 0 ? THREE.MathUtils.clamp(this.time, 0, duration) : 0;
    return {
      clips: this.getClips(),
      clipIndex: this.clipIndex,
      playing: this.playing,
      loop: this.loop,
      speed: this.speed,
      time: clampedTime,
      duration,
      progress: duration > 0 ? clampedTime / duration : 0,
    };
  }

  setClips(root: THREE.Object3D | null, clips: THREE.AnimationClip[]): ModelAnimationState {
    this.dispose();
    if (!root || !clips.length) return this.getState();
    this.mixer = new THREE.AnimationMixer(root);
    this.clips = clips;
    this.clipInfos = clips.map((c, index) => ({
      index,
      name: c.name?.trim() || `Animation ${index + 1}`,
      duration: Math.max(0, c.duration || 0),
    }));
    this.select(0, false);
    return this.getState();
  }

  select(index: number, autoPlay = false): ModelAnimationState {
    if (!this.mixer || index < 0 || index >= this.clips.length) return this.getState();
    if (this.action) {
      this.action.stop();
      this.action = null;
    }
    this.clipIndex = index;
    const clip = this.clips[index];
    const action = this.mixer.clipAction(clip);
    action.setLoop(this.loop ? THREE.LoopRepeat : THREE.LoopOnce, Infinity);
    action.clampWhenFinished = true;
    action.reset();
    action.play();
    action.paused = !autoPlay;
    this.action = action;
    this.time = 0;
    this.playing = autoPlay;
    this.mixer.setTime(0);
    return this.getState();
  }

  play(): ModelAnimationState {
    if (!this.mixer || !this.clips.length) return this.getState();
    if (!this.action) this.select(this.clipIndex >= 0 ? this.clipIndex : 0, false);
    if (!this.action) return this.getState();
    const dur = this.currentDuration();
    if (!this.loop && dur > 0 && this.time >= dur - 1e-4) {
      this.time = 0;
      this.action.reset();
      this.action.play();
      this.mixer.setTime(0);
    }
    this.action.paused = false;
    this.playing = true;
    return this.getState();
  }

  pause(): ModelAnimationState {
    if (this.action) this.action.paused = true;
    this.playing = false;
    return this.getState();
  }

  stop(): ModelAnimationState {
    this.playing = false;
    this.time = 0;
    if (this.action && this.mixer) {
      this.action.reset();
      this.action.play();
      this.action.paused = true;
      this.mixer.setTime(0);
    }
    return this.getState();
  }

  seek(value: number, normalized = true): ModelAnimationState {
    if (!this.mixer || !this.clips.length) return this.getState();
    if (!this.action) this.select(this.clipIndex >= 0 ? this.clipIndex : 0, false);
    if (!this.action) return this.getState();
    const dur = this.currentDuration();
    const target = normalized ? THREE.MathUtils.clamp(value, 0, 1) * dur : THREE.MathUtils.clamp(value, 0, dur);
    const wasPlaying = this.playing;
    this.action.paused = false;
    this.action.time = target;
    this.mixer.update(0);
    this.action.paused = !wasPlaying;
    this.time = target;
    return this.getState();
  }

  setLoop(loop: boolean): ModelAnimationState {
    this.loop = loop;
    if (this.action) {
      this.action.setLoop(loop ? THREE.LoopRepeat : THREE.LoopOnce, Infinity);
      this.action.clampWhenFinished = true;
    }
    return this.getState();
  }

  setSpeed(speed: number): ModelAnimationState {
    this.speed = clampModelAnimSpeed(speed);
    return this.getState();
  }

  /** 在主渲染循环中每帧调用；返回本帧是否产生了动画更新 */
  tick(deltaSec: number): boolean {
    if (!this.playing || !this.mixer || !this.action) return false;
    const dur = this.currentDuration();
    if (dur <= 0) {
      this.playing = false;
      this.action.paused = true;
      return false;
    }
    const step = Math.max(0, deltaSec) * this.speed;
    const next = this.time + step;
    if (!this.loop && next >= dur) {
      this.action.paused = false;
      this.action.time = dur;
      this.mixer.update(0);
      this.action.paused = true;
      this.time = dur;
      this.playing = false;
      return true;
    }
    const wrapped = this.loop ? next % dur : next;
    this.action.paused = false;
    this.action.time = wrapped;
    this.mixer.update(0);
    this.time = wrapped;
    return true;
  }

  dispose(): void {
    if (this.mixer) {
      this.mixer.stopAllAction();
      const root = this.mixer.getRoot();
      if (root) this.mixer.uncacheRoot(root);
    }
    this.mixer = null;
    this.clips = [];
    this.clipInfos = [];
    this.action = null;
    this.clipIndex = -1;
    this.playing = false;
    this.time = 0;
  }

  private currentDuration(): number {
    if (this.clipIndex < 0 || this.clipIndex >= this.clipInfos.length) return 0;
    return this.clipInfos[this.clipIndex].duration;
  }
}
