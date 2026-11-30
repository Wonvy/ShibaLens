import * as THREE from 'three';
import type { EnvironmentPreset } from './types';

/**
 * 程序生成的 HDR 环境（等距柱状投影）。
 * 实时渲染时 three.js 会自动预过滤成 PMREM；光线追踪直接采样这张图，所以两种模式的光照一致。
 * 柔光箱等灯光的亮度大于 1（HDR），金属和车漆才会有漂亮的高光反射。
 */

const W = 1024;
const H = 512;

type Rgb = [number, number, number];
type EnvFn = (dir: THREE.Vector3, azimuth: number, elevation: number) => Rgb;

const deg = THREE.MathUtils.degToRad;

function smoothstep(a: number, b: number, x: number): number {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
}

/** 角度差，处理 ±180° 环绕 */
function angleDiff(a: number, b: number): number {
  let d = a - b;
  while (d > Math.PI) d -= Math.PI * 2;
  while (d < -Math.PI) d += Math.PI * 2;
  return d;
}

/** 矩形柔光箱：方位角 / 仰角范围内亮，边缘柔和过渡 */
function softbox(az: number, el: number, centerAz: number, centerEl: number, halfW: number, halfH: number, soft = 0.25): number {
  const dx = Math.abs(angleDiff(az, deg(centerAz))) * Math.cos(el);
  const dy = Math.abs(el - deg(centerEl));
  const w = deg(halfW);
  const h = deg(halfH);
  return (1 - smoothstep(w * (1 - soft), w, dx)) * (1 - smoothstep(h * (1 - soft), h, dy));
}

function mix(a: Rgb, b: Rgb, t: number): Rgb {
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
}

function add(a: Rgb, b: Rgb, k: number): Rgb {
  return [a[0] + b[0] * k, a[1] + b[1] * k, a[2] + b[2] * k];
}

const PRESETS: Record<EnvironmentPreset, EnvFn> = {
  // 中性：明亮均匀的灰色空间 + 几盏柔和的灯，适合看结构
  neutral: (_d, az, el) => {
    const y = Math.sin(el);
    let c = mix([0.32, 0.32, 0.33], [0.95, 0.95, 0.96], smoothstep(-0.3, 0.7, y));
    c = add(c, [1, 1, 1], 2.2 * softbox(az, el, 0, 90, 180, 28, 0.6));
    c = add(c, [1, 0.98, 0.95], 3 * softbox(az, el, -40, 30, 26, 18, 0.5));
    c = add(c, [0.95, 0.98, 1], 1.6 * softbox(az, el, 70, 20, 22, 22, 0.5));
    return c;
  },
  // 摄影棚：灰色渐变背景 + 主光、辅光、顶光条、轮廓光，产品渲染常用
  studio: (_d, az, el) => {
    const y = Math.sin(el);
    let c = mix([0.09, 0.09, 0.1], [0.46, 0.47, 0.5], smoothstep(-0.25, 0.85, y));
    c = add(c, [1, 1, 1], 9 * softbox(az, el, -45, 30, 22, 16));
    c = add(c, [1, 1, 1], 3.5 * softbox(az, el, 65, 12, 14, 26));
    c = add(c, [1, 1, 1], 6 * softbox(az, el, 0, 78, 70, 6));
    c = add(c, [1, 1, 1], 4 * softbox(az, el, 180, 18, 30, 8));
    return c;
  },
  // 户外：天空渐变 + 太阳 + 地面
  outdoor: (d, _az, el) => {
    const y = Math.sin(el);
    let c: Rgb;
    if (y >= 0) c = mix([0.95, 0.97, 1.05], [0.28, 0.48, 0.9], Math.pow(y, 0.55));
    else c = mix([0.62, 0.6, 0.55], [0.26, 0.24, 0.21], smoothstep(0, 0.35, -y));
    const sun = new THREE.Vector3().setFromSphericalCoords(1, deg(90 - 42), deg(35));
    const cos = d.dot(sun);
    c = add(c, [1, 0.96, 0.88], 900 * smoothstep(0.99985, 0.99995, cos) + 1.6 * Math.pow(Math.max(cos, 0), 64));
    return c;
  },
  // 暗调：几乎全黑，两侧竖条灯勾出轮廓，适合金属和玻璃
  dark: (_d, az, el) => {
    let c: Rgb = [0.008, 0.008, 0.01];
    c = add(c, [1, 1, 1], 12 * softbox(az, el, -100, 20, 5, 40, 0.4));
    c = add(c, [1, 1, 1], 12 * softbox(az, el, 100, 20, 5, 40, 0.4));
    c = add(c, [0.9, 0.95, 1], 1.5 * softbox(az, el, 0, 85, 90, 15, 0.6));
    return c;
  },
  // 黄昏：暖色低角度阳光
  sunset: (d, _az, el) => {
    const y = Math.sin(el);
    let c: Rgb;
    if (y >= 0) c = mix([1.25, 0.62, 0.32], [0.18, 0.2, 0.42], Math.pow(y, 0.45));
    else c = mix([0.35, 0.22, 0.16], [0.1, 0.08, 0.08], smoothstep(0, 0.3, -y));
    const sun = new THREE.Vector3().setFromSphericalCoords(1, deg(90 - 7), deg(-60));
    const cos = d.dot(sun);
    c = add(c, [1, 0.62, 0.3], 400 * smoothstep(0.99975, 0.9999, cos) + 2.5 * Math.pow(Math.max(cos, 0), 24));
    return c;
  },
};

const cache = new Map<EnvironmentPreset, THREE.DataTexture>();

export const ENVIRONMENT_PRESETS: EnvironmentPreset[] = ['neutral', 'studio', 'outdoor', 'dark', 'sunset'];

export function createEnvironment(preset: EnvironmentPreset): THREE.DataTexture {
  const cached = cache.get(preset);
  if (cached) return cached;
  const fn = PRESETS[preset];
  const data = new Float32Array(W * H * 4);
  const dir = new THREE.Vector3();
  for (let j = 0; j < H; j++) {
    // DataTexture 第 0 行在底部：v = 0 → 仰角 -90°
    const el = ((j + 0.5) / H - 0.5) * Math.PI;
    const cosEl = Math.cos(el);
    const y = Math.sin(el);
    for (let i = 0; i < W; i++) {
      const az = ((i + 0.5) / W - 0.5) * Math.PI * 2;
      // 与 three.js 的等距柱状采样一致：u = atan2(z, x) / 2π + 0.5
      dir.set(Math.cos(az) * cosEl, y, Math.sin(az) * cosEl);
      // 用「从 +Z 方向（正前方）起算」的方位角描述灯位，更直观
      const c = fn(dir, Math.atan2(dir.x, dir.z), el);
      const k = (j * W + i) * 4;
      data[k] = c[0];
      data[k + 1] = c[1];
      data[k + 2] = c[2];
      data[k + 3] = 1;
    }
  }
  const tex = new THREE.DataTexture(data, W, H, THREE.RGBAFormat, THREE.FloatType);
  tex.mapping = THREE.EquirectangularReflectionMapping;
  tex.colorSpace = THREE.LinearSRGBColorSpace;
  tex.magFilter = THREE.LinearFilter;
  tex.minFilter = THREE.LinearFilter;
  tex.generateMipmaps = false;
  tex.needsUpdate = true;
  cache.set(preset, tex);
  return tex;
}

/** 导入用户的 HDR / EXR 全景图 */
export async function loadEnvironmentFile(file: File): Promise<THREE.Texture> {
  const url = URL.createObjectURL(file);
  try {
    const ext = file.name.split('.').pop()?.toLowerCase();
    let tex: THREE.Texture;
    if (ext === 'exr') {
      const { EXRLoader } = await import('three/examples/jsm/loaders/EXRLoader.js');
      tex = await new EXRLoader().loadAsync(url);
    } else if (ext === 'hdr') {
      const { HDRLoader } = await import('three/examples/jsm/loaders/HDRLoader.js');
      tex = await new HDRLoader().loadAsync(url);
    } else {
      tex = await new THREE.TextureLoader().loadAsync(url);
      tex.colorSpace = THREE.SRGBColorSpace;
    }
    tex.mapping = THREE.EquirectangularReflectionMapping;
    return tex;
  } finally {
    URL.revokeObjectURL(url);
  }
}
