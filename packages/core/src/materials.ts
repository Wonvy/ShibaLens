import * as THREE from 'three';
import type { MaterialDef, MaterialPattern, MaterialTextureRef, MaterialTextureSlot, TextureResolver, WoodPattern } from './types';

export const WOOD_PATTERNS: { pattern: WoodPattern; nameKey: string }[] = [
  { pattern: 'wood-oak', nameKey: 'mat.woodOak' },
  { pattern: 'wood-walnut', nameKey: 'mat.woodWalnut' },
  { pattern: 'wood-cherry', nameKey: 'mat.woodCherry' },
  { pattern: 'wood-maple', nameKey: 'mat.woodMaple' },
  { pattern: 'wood-ash', nameKey: 'mat.woodAsh' },
  { pattern: 'wood-pine', nameKey: 'mat.woodPine' },
  { pattern: 'wood-teak', nameKey: 'mat.woodTeak' },
  { pattern: 'wood-mahogany', nameKey: 'mat.woodMahogany' },
  { pattern: 'wood-ebony', nameKey: 'mat.woodEbony' },
  { pattern: 'wood-smoked-oak', nameKey: 'mat.woodSmokedOak' },
  { pattern: 'wood-plywood', nameKey: 'mat.woodPlywood' },
  { pattern: 'wood-bamboo', nameKey: 'mat.woodBamboo' },
];

export function isWoodPattern(pattern?: MaterialPattern): pattern is WoodPattern {
  return !!pattern && (pattern === 'wood' || pattern.startsWith('wood-'));
}

/**
 * 材质库：预设材质 + 由 MaterialDef 生成 MeshPhysicalMaterial。
 * 同一份材质既用于实时渲染，也用于光线追踪（three-gpu-pathtracer 支持 MeshPhysicalMaterial 的全部主要参数）。
 */

export const PRESET_MATERIALS: MaterialDef[] = [
  // 金属
  { id: 'polished-aluminum', nameKey: 'mat.polishedAluminum', category: 'metal', color: '#d9dcdf', metalness: 1, roughness: 0.1 },
  { id: 'brushed-aluminum', nameKey: 'mat.brushedAluminum', category: 'metal', color: '#cfd3d8', metalness: 1, roughness: 0.38, pattern: 'brushed' },
  { id: 'stainless-steel', nameKey: 'mat.stainlessSteel', category: 'metal', color: '#c3c6cb', metalness: 1, roughness: 0.22 },
  { id: 'chrome', nameKey: 'mat.chrome', category: 'metal', color: '#f4f6f8', metalness: 1, roughness: 0.02 },
  { id: 'brass', nameKey: 'mat.brass', category: 'metal', color: '#e3bb66', metalness: 1, roughness: 0.2 },
  { id: 'copper', nameKey: 'mat.copper', category: 'metal', color: '#e39470', metalness: 1, roughness: 0.22 },
  { id: 'gold', nameKey: 'mat.gold', category: 'metal', color: '#f6c85e', metalness: 1, roughness: 0.1 },
  { id: 'gunmetal', nameKey: 'mat.gunmetal', category: 'metal', color: '#5b6068', metalness: 1, roughness: 0.32 },
  { id: 'anodized-blue', nameKey: 'mat.anodizedBlue', category: 'metal', color: '#2e6ad6', metalness: 0.9, roughness: 0.3, clearcoat: 0.3 },
  { id: 'anodized-black', nameKey: 'mat.anodizedBlack', category: 'metal', color: '#2a2d33', metalness: 0.85, roughness: 0.35, clearcoat: 0.2 },
  // 塑料 / 橡胶
  { id: 'glossy-white', nameKey: 'mat.glossyWhite', category: 'plastic', color: '#f1f1ee', metalness: 0, roughness: 0.18, clearcoat: 0.6, clearcoatRoughness: 0.08 },
  { id: 'glossy-red', nameKey: 'mat.glossyRed', category: 'plastic', color: '#d32f2f', metalness: 0, roughness: 0.16, clearcoat: 0.7, clearcoatRoughness: 0.06 },
  { id: 'glossy-black', nameKey: 'mat.glossyBlack', category: 'plastic', color: '#141518', metalness: 0, roughness: 0.12, clearcoat: 1, clearcoatRoughness: 0.04 },
  { id: 'matte-gray', nameKey: 'mat.matteGray', category: 'plastic', color: '#8c9098', metalness: 0, roughness: 0.72 },
  { id: 'matte-orange', nameKey: 'mat.matteOrange', category: 'plastic', color: '#f07a2c', metalness: 0, roughness: 0.6 },
  { id: 'rubber', nameKey: 'mat.rubber', category: 'plastic', color: '#1d1e21', metalness: 0, roughness: 0.92, sheen: 0.25, sheenColor: '#55585e' },
  // 玻璃 / 透明
  { id: 'clear-glass', nameKey: 'mat.clearGlass', category: 'glass', color: '#ffffff', metalness: 0, roughness: 0, transmission: 1, ior: 1.5, thickness: 0.02 },
  { id: 'tinted-glass', nameKey: 'mat.tintedGlass', category: 'glass', color: '#8aa6b8', metalness: 0, roughness: 0.02, transmission: 0.95, ior: 1.52, thickness: 0.03 },
  { id: 'frosted-glass', nameKey: 'mat.frostedGlass', category: 'glass', color: '#f3f7fa', metalness: 0, roughness: 0.42, transmission: 1, ior: 1.5, thickness: 0.03 },
  { id: 'acrylic', nameKey: 'mat.acrylic', category: 'glass', color: '#ffffff', metalness: 0, roughness: 0.01, transmission: 0.97, ior: 1.49, thickness: 0.01 },
  // 油漆
  { id: 'car-paint-red', nameKey: 'mat.carPaintRed', category: 'paint', color: '#a3121b', metalness: 0.45, roughness: 0.4, clearcoat: 1, clearcoatRoughness: 0.03 },
  { id: 'car-paint-blue', nameKey: 'mat.carPaintBlue', category: 'paint', color: '#163f9c', metalness: 0.55, roughness: 0.38, clearcoat: 1, clearcoatRoughness: 0.03 },
  { id: 'pearl-white', nameKey: 'mat.pearlWhite', category: 'paint', color: '#f4f1ea', metalness: 0.1, roughness: 0.3, clearcoat: 1, clearcoatRoughness: 0.05, iridescence: 0.6 },
  { id: 'matte-paint', nameKey: 'mat.mattePaint', category: 'paint', color: '#4a5c4b', metalness: 0, roughness: 0.62 },
  // 木材
  { id: 'wood-oak', nameKey: 'mat.woodOak', category: 'wood', color: '#ffffff', metalness: 0, roughness: 0.58, clearcoat: 0.15, clearcoatRoughness: 0.35, pattern: 'wood-oak' },
  { id: 'wood-walnut', nameKey: 'mat.woodWalnut', category: 'wood', color: '#ffffff', metalness: 0, roughness: 0.45, clearcoat: 0.28, clearcoatRoughness: 0.25, pattern: 'wood-walnut' },
  { id: 'wood-cherry', nameKey: 'mat.woodCherry', category: 'wood', color: '#ffffff', metalness: 0, roughness: 0.42, clearcoat: 0.32, clearcoatRoughness: 0.22, pattern: 'wood-cherry' },
  { id: 'wood-maple', nameKey: 'mat.woodMaple', category: 'wood', color: '#ffffff', metalness: 0, roughness: 0.46, clearcoat: 0.22, clearcoatRoughness: 0.28, pattern: 'wood-maple' },
  { id: 'wood-ash', nameKey: 'mat.woodAsh', category: 'wood', color: '#ffffff', metalness: 0, roughness: 0.56, clearcoat: 0.16, clearcoatRoughness: 0.35, pattern: 'wood-ash' },
  { id: 'wood-pine', nameKey: 'mat.woodPine', category: 'wood', color: '#ffffff', metalness: 0, roughness: 0.65, clearcoat: 0.08, clearcoatRoughness: 0.42, pattern: 'wood-pine' },
  { id: 'wood-teak', nameKey: 'mat.woodTeak', category: 'wood', color: '#ffffff', metalness: 0, roughness: 0.48, clearcoat: 0.25, clearcoatRoughness: 0.28, pattern: 'wood-teak' },
  { id: 'wood-mahogany', nameKey: 'mat.woodMahogany', category: 'wood', color: '#ffffff', metalness: 0, roughness: 0.32, clearcoat: 0.65, clearcoatRoughness: 0.12, pattern: 'wood-mahogany' },
  { id: 'wood-ebony', nameKey: 'mat.woodEbony', category: 'wood', color: '#ffffff', metalness: 0, roughness: 0.34, clearcoat: 0.45, clearcoatRoughness: 0.16, pattern: 'wood-ebony' },
  { id: 'wood-smoked-oak', nameKey: 'mat.woodSmokedOak', category: 'wood', color: '#ffffff', metalness: 0, roughness: 0.62, clearcoat: 0.1, clearcoatRoughness: 0.4, pattern: 'wood-smoked-oak' },
  { id: 'wood-plywood', nameKey: 'mat.woodPlywood', category: 'wood', color: '#ffffff', metalness: 0, roughness: 0.72, clearcoat: 0.05, clearcoatRoughness: 0.45, pattern: 'wood-plywood' },
  { id: 'wood-bamboo', nameKey: 'mat.woodBamboo', category: 'wood', color: '#ffffff', metalness: 0, roughness: 0.44, clearcoat: 0.28, clearcoatRoughness: 0.25, pattern: 'wood-bamboo' },
  // 其他
  { id: 'ceramic', nameKey: 'mat.ceramic', category: 'other', color: '#f6f4ef', metalness: 0, roughness: 0.08, clearcoat: 1, clearcoatRoughness: 0.02 },
  { id: 'carbon-fiber', nameKey: 'mat.carbonFiber', category: 'other', color: '#ffffff', metalness: 0.3, roughness: 0.35, clearcoat: 1, clearcoatRoughness: 0.04, pattern: 'carbon' },
  { id: 'fabric', nameKey: 'mat.fabric', category: 'other', color: '#56698a', metalness: 0, roughness: 0.95, sheen: 1, sheenColor: '#b8c6e0' },
  { id: 'emissive', nameKey: 'mat.emissive', category: 'other', color: '#ffffff', metalness: 0, roughness: 0.5, emissive: '#ffd27a', emissiveIntensity: 3 },
];

// ───────────────────────── 程序纹理 ─────────────────────────

const patternCache = new Map<MaterialPattern, { map?: THREE.Texture; roughnessMap?: THREE.Texture; bumpMap?: THREE.Texture }>();

function canvasTexture(size: number, draw: (ctx: CanvasRenderingContext2D, size: number) => void, srgb: boolean): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  draw(ctx, size);
  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
  tex.anisotropy = 8;
  return tex;
}

function canvasFromData(size: number, data: Uint8ClampedArray, srgb: boolean): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  const img = ctx.createImageData(size, size);
  img.data.set(data);
  ctx.putImageData(img, 0, 0);
  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
  tex.anisotropy = 8;
  return tex;
}

/** 整数格点确定性哈希（用于可无缝平铺的周期性噪声） */
function hash2(ix: number, iy: number, seed: number): number {
  let h = Math.imul(ix, 374761393) + Math.imul(iy, 668265263) + Math.imul(seed, 1442695041);
  h = (h ^ (h >>> 13)) | 0;
  h = Math.imul(h, 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

/** 周期性 2D 值噪声，u,v 在 [0,1) 范围内首尾无缝连接 */
function tileNoise2D(u: number, v: number, px: number, py: number, seed: number): number {
  const x = u * px;
  const y = v * py;
  const x0 = Math.floor(x);
  const y0 = Math.floor(y);
  const fx = x - x0;
  const fy = y - y0;
  const sx = fx * fx * (3 - 2 * fx);
  const sy = fy * fy * (3 - 2 * fy);
  const ix0 = ((x0 % px) + px) % px;
  const iy0 = ((y0 % py) + py) % py;
  const ix1 = (ix0 + 1) % px;
  const iy1 = (iy0 + 1) % py;
  const n00 = hash2(ix0, iy0, seed);
  const n10 = hash2(ix1, iy0, seed);
  const n01 = hash2(ix0, iy1, seed);
  const n11 = hash2(ix1, iy1, seed);
  const nx0 = n00 + (n10 - n00) * sx;
  const nx1 = n01 + (n11 - n01) * sx;
  return nx0 + (nx1 - nx0) * sy;
}

type Rgb = readonly [number, number, number];

interface WoodSpec {
  base: Rgb;
  dark: Rgb;
  pore: Rgb;
  ringFreq: number;
  ringPower: number;
  warpAmp: number;
  warpFreqX: number;
  warpFreqY: number;
  fiberAmp: number;
  poreStrength: number;
  streakAmp: number;
  rayStrength: number;
  knots: number;
  roughBase: number;
  roughVar: number;
  seed: number;
}

const WOOD_SPECS: Record<Exclude<WoodPattern, 'wood-bamboo'>, WoodSpec> = {
  wood: {
    base: [204, 165, 114],
    dark: [132, 90, 48],
    pore: [88, 56, 28],
    ringFreq: 8,
    ringPower: 2.0,
    warpAmp: 0.42,
    warpFreqX: 3,
    warpFreqY: 2,
    fiberAmp: 0.16,
    poreStrength: 0.25,
    streakAmp: 0.12,
    rayStrength: 0.08,
    knots: 2,
    roughBase: 0.86,
    roughVar: 0.16,
    seed: 11,
  },
  'wood-oak': {
    base: [214, 184, 142],
    dark: [152, 114, 70],
    pore: [102, 72, 40],
    ringFreq: 8,
    ringPower: 2.1,
    warpAmp: 0.4,
    warpFreqX: 3,
    warpFreqY: 2,
    fiberAmp: 0.18,
    poreStrength: 0.42,
    streakAmp: 0.1,
    rayStrength: 0.16,
    knots: 1,
    roughBase: 0.88,
    roughVar: 0.16,
    seed: 101,
  },
  'wood-walnut': {
    base: [116, 79, 54],
    dark: [54, 32, 20],
    pore: [34, 19, 12],
    ringFreq: 7,
    ringPower: 1.9,
    warpAmp: 0.52,
    warpFreqX: 4,
    warpFreqY: 2,
    fiberAmp: 0.15,
    poreStrength: 0.3,
    streakAmp: 0.25,
    rayStrength: 0,
    knots: 1,
    roughBase: 0.84,
    roughVar: 0.2,
    seed: 202,
  },
  'wood-cherry': {
    base: [188, 108, 68],
    dark: [124, 58, 32],
    pore: [86, 38, 20],
    ringFreq: 10,
    ringPower: 2.0,
    warpAmp: 0.34,
    warpFreqX: 3,
    warpFreqY: 2,
    fiberAmp: 0.12,
    poreStrength: 0.16,
    streakAmp: 0.14,
    rayStrength: 0,
    knots: 0,
    roughBase: 0.82,
    roughVar: 0.16,
    seed: 303,
  },
  'wood-maple': {
    base: [232, 213, 182],
    dark: [198, 171, 132],
    pore: [172, 144, 106],
    ringFreq: 9,
    ringPower: 1.7,
    warpAmp: 0.38,
    warpFreqX: 4,
    warpFreqY: 3,
    fiberAmp: 0.12,
    poreStrength: 0.12,
    streakAmp: 0.08,
    rayStrength: 0.05,
    knots: 0,
    roughBase: 0.83,
    roughVar: 0.14,
    seed: 404,
  },
  'wood-ash': {
    base: [224, 209, 180],
    dark: [150, 120, 82],
    pore: [116, 90, 58],
    ringFreq: 7,
    ringPower: 2.6,
    warpAmp: 0.48,
    warpFreqX: 3,
    warpFreqY: 2,
    fiberAmp: 0.18,
    poreStrength: 0.38,
    streakAmp: 0.12,
    rayStrength: 0.04,
    knots: 1,
    roughBase: 0.88,
    roughVar: 0.18,
    seed: 505,
  },
  'wood-pine': {
    base: [224, 192, 130],
    dark: [176, 126, 64],
    pore: [120, 76, 34],
    ringFreq: 6,
    ringPower: 2.3,
    warpAmp: 0.46,
    warpFreqX: 3,
    warpFreqY: 2,
    fiberAmp: 0.16,
    poreStrength: 0.14,
    streakAmp: 0.1,
    rayStrength: 0,
    knots: 3,
    roughBase: 0.9,
    roughVar: 0.18,
    seed: 606,
  },
  'wood-teak': {
    base: [162, 110, 60],
    dark: [96, 60, 30],
    pore: [56, 34, 16],
    ringFreq: 11,
    ringPower: 2.1,
    warpAmp: 0.22,
    warpFreqX: 3,
    warpFreqY: 2,
    fiberAmp: 0.15,
    poreStrength: 0.28,
    streakAmp: 0.22,
    rayStrength: 0,
    knots: 0,
    roughBase: 0.82,
    roughVar: 0.18,
    seed: 707,
  },
  'wood-mahogany': {
    base: [128, 50, 36],
    dark: [72, 24, 16],
    pore: [48, 14, 10],
    ringFreq: 11,
    ringPower: 1.8,
    warpAmp: 0.2,
    warpFreqX: 3,
    warpFreqY: 2,
    fiberAmp: 0.14,
    poreStrength: 0.32,
    streakAmp: 0.2,
    rayStrength: 0,
    knots: 0,
    roughBase: 0.78,
    roughVar: 0.16,
    seed: 808,
  },
  'wood-ebony': {
    base: [42, 36, 34],
    dark: [18, 15, 14],
    pore: [78, 58, 46],
    ringFreq: 12,
    ringPower: 2.0,
    warpAmp: 0.18,
    warpFreqX: 3,
    warpFreqY: 2,
    fiberAmp: 0.15,
    poreStrength: 0.24,
    streakAmp: 0.26,
    rayStrength: 0,
    knots: 0,
    roughBase: 0.8,
    roughVar: 0.2,
    seed: 909,
  },
  'wood-smoked-oak': {
    base: [112, 99, 88],
    dark: [66, 57, 49],
    pore: [42, 36, 31],
    ringFreq: 8,
    ringPower: 2.1,
    warpAmp: 0.4,
    warpFreqX: 3,
    warpFreqY: 2,
    fiberAmp: 0.18,
    poreStrength: 0.42,
    streakAmp: 0.12,
    rayStrength: 0.16,
    knots: 1,
    roughBase: 0.9,
    roughVar: 0.16,
    seed: 1010,
  },
  'wood-plywood': {
    base: [222, 201, 164],
    dark: [190, 162, 120],
    pore: [165, 138, 100],
    ringFreq: 4,
    ringPower: 1.8,
    warpAmp: 0.82,
    warpFreqX: 3,
    warpFreqY: 2,
    fiberAmp: 0.16,
    poreStrength: 0.12,
    streakAmp: 0.14,
    rayStrength: 0,
    knots: 2,
    roughBase: 0.94,
    roughVar: 0.12,
    seed: 1111,
  },
};

function generateWoodMaps(spec: WoodSpec): { map: THREE.Texture; roughnessMap: THREE.Texture } {
  const n = 512;
  const r = rng(spec.seed);
  const knots = Array.from({ length: spec.knots }, () => [r(), r(), 0.04 + r() * 0.045] as const);
  const colorData = new Uint8ClampedArray(n * n * 4);
  const roughData = new Uint8ClampedArray(n * n * 4);
  const twoPi = Math.PI * 2;

  for (let y = 0; y < n; y++) {
    const v = y / n;
    for (let x = 0; x < n; x++) {
      const u = x / n;
      const warp1 = tileNoise2D(u, v, spec.warpFreqX, spec.warpFreqY, spec.seed) * 2 - 1;
      const warp2 = tileNoise2D(u, v, spec.warpFreqX * 2, spec.warpFreqY * 2, spec.seed + 17) * 2 - 1;
      const warp = warp1 * 0.72 + warp2 * 0.28;

      let knotPull = 0;
      let knotDark = 0;
      for (let k = 0; k < knots.length; k++) {
        const [ku, kv, kr] = knots[k];
        let dx = Math.abs(u - ku);
        if (dx > 0.5) dx = 1 - dx;
        let dy = Math.abs(v - kv);
        if (dy > 0.5) dy = 1 - dy;
        const dist = Math.hypot(dx, dy * 0.35);
        knotPull += (kr * 1.4) / (dist + 0.045);
        if (dist < kr * 0.7) knotDark = Math.max(knotDark, (1 - dist / (kr * 0.7)) * 0.55);
      }

      const phase = (u * spec.ringFreq + warp * spec.warpAmp + knotPull) * twoPi;
      const ring = Math.pow(0.5 + 0.5 * Math.sin(phase), spec.ringPower);
      const fiber = tileNoise2D(u, v, 72, 8, spec.seed + 31) - 0.5;
      const poreNoise = tileNoise2D(u, v, 96, 12, spec.seed + 53);
      const pore = poreNoise > 0.76 ? ((poreNoise - 0.76) / 0.24) * spec.poreStrength : 0;
      const streak = (tileNoise2D(u, v, 10, 2, spec.seed + 71) - 0.5) * spec.streakAmp;
      const ray = spec.rayStrength > 0 ? Math.max(0, (tileNoise2D(u, v, 16, 72, spec.seed + 97) - 0.72) / 0.28) * spec.rayStrength : 0;

      const t = Math.min(1, Math.max(0, ring * 0.78 + fiber * spec.fiberAmp + streak));
      const pMix = Math.min(1, Math.max(0, pore + ray * 0.55 + knotDark));
      const r0 = spec.base[0] + (spec.dark[0] - spec.base[0]) * t;
      const g0 = spec.base[1] + (spec.dark[1] - spec.base[1]) * t;
      const b0 = spec.base[2] + (spec.dark[2] - spec.base[2]) * t;

      const i = (y * n + x) * 4;
      colorData[i] = r0 + (spec.pore[0] - r0) * pMix;
      colorData[i + 1] = g0 + (spec.pore[1] - g0) * pMix;
      colorData[i + 2] = b0 + (spec.pore[2] - b0) * pMix;
      colorData[i + 3] = 255;

      const rough = Math.min(1, Math.max(0.2, spec.roughBase - ring * spec.roughVar + pore * 0.14 - ray * 0.06));
      const rv = Math.round(rough * 255);
      roughData[i] = rv;
      roughData[i + 1] = rv;
      roughData[i + 2] = rv;
      roughData[i + 3] = 255;
    }
  }

  // 只做颜色和粗糙度纹理：凹凸贴图在光线追踪里会产生大量噪点
  return { map: canvasFromData(n, colorData, true), roughnessMap: canvasFromData(n, roughData, false) };
}

function generateBambooMaps(): { map: THREE.Texture; roughnessMap: THREE.Texture } {
  const n = 512;
  const strips = 8;
  const colorData = new Uint8ClampedArray(n * n * 4);
  const roughData = new Uint8ClampedArray(n * n * 4);
  const seamRgb: Rgb = [156, 122, 70];
  const nodeRgb: Rgb = [140, 107, 54];

  for (let y = 0; y < n; y++) {
    const v = y / n;
    for (let x = 0; x < n; x++) {
      const u = x / n;
      const stripIdx = Math.floor(u * strips) % strips;
      const su = u * strips - Math.floor(u * strips);
      const stripTint = (hash2(stripIdx, 0, 401) - 0.5) * 26;
      const fiber = tileNoise2D(u, v, 128, 10, 409) - 0.5;
      const fleck = tileNoise2D(u, v, 160, 24, 419);

      // 每条竹片交错分布竹节
      const nodeOffset = hash2(stripIdx, 3, 431);
      const nv = ((v * 2 + nodeOffset) % 1 + 1) % 1;
      const nodeDist = Math.min(nv, 1 - nv);
      const nodeRing = nodeDist < 0.024 ? (1 - nodeDist / 0.024) * 0.72 : 0;

      const seam = su < 0.024 || su > 0.976 ? 0.82 : 0;
      const fleckMix = fleck > 0.74 ? ((fleck - 0.74) / 0.26) * 0.28 : 0;

      let r = 214 + stripTint + fiber * 22;
      let g = 183 + stripTint * 0.85 + fiber * 18;
      let b = 121 + stripTint * 0.55 + fiber * 14;

      const nMix = Math.min(1, nodeRing + fleckMix);
      r += (nodeRgb[0] - r) * nMix;
      g += (nodeRgb[1] - g) * nMix;
      b += (nodeRgb[2] - b) * nMix;

      if (seam > 0) {
        r += (seamRgb[0] - r) * seam;
        g += (seamRgb[1] - g) * seam;
        b += (seamRgb[2] - b) * seam;
      }

      const i = (y * n + x) * 4;
      colorData[i] = r;
      colorData[i + 1] = g;
      colorData[i + 2] = b;
      colorData[i + 3] = 255;

      const rough = Math.min(1, Math.max(0.25, 0.82 + seam * 0.14 + nodeRing * 0.1 - fiber * 0.08));
      const rv = Math.round(rough * 255);
      roughData[i] = rv;
      roughData[i + 1] = rv;
      roughData[i + 2] = rv;
      roughData[i + 3] = 255;
    }
  }

  return { map: canvasFromData(n, colorData, true), roughnessMap: canvasFromData(n, roughData, false) };
}

/** 可复现的伪随机数，纹理每次生成都一样 */
function rng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

function patternMaps(pattern: MaterialPattern) {
  const cached = patternCache.get(pattern);
  if (cached) return cached;
  let maps: { map?: THREE.Texture; roughnessMap?: THREE.Texture; bumpMap?: THREE.Texture } = {};
  if (pattern === 'brushed') {
    // 拉丝：横向细纹，作为粗糙度和凹凸贴图
    const tex = canvasTexture(
      512,
      (ctx, n) => {
        const r = rng(7);
        ctx.fillStyle = '#d6d6d6';
        ctx.fillRect(0, 0, n, n);
        for (let i = 0; i < 2600; i++) {
          const g = Math.floor(185 + r() * 70);
          ctx.strokeStyle = `rgba(${g},${g},${g},${0.25 + r() * 0.5})`;
          ctx.lineWidth = 0.5 + r();
          const y = r() * n;
          const x = r() * n;
          ctx.beginPath();
          ctx.moveTo(x - n * (0.2 + r() * 0.6), y);
          ctx.lineTo(x + n * (0.2 + r() * 0.6), y);
          ctx.stroke();
        }
      },
      false,
    );
    // 只做粗糙度纹理：凹凸贴图在光线追踪里会产生大量噪点
    maps = { roughnessMap: tex };
  } else if (pattern === 'wood-bamboo') {
    maps = generateBambooMaps();
  } else if (isWoodPattern(pattern)) {
    maps = generateWoodMaps(WOOD_SPECS[pattern]);
  } else if (pattern === 'carbon') {
    // 碳纤维：2×2 斜纹编织
    const draw = (forRoughness: boolean) => (ctx: CanvasRenderingContext2D, n: number) => {
      const cells = 16;
      const c = n / cells;
      for (let j = 0; j < cells; j++) {
        for (let i = 0; i < cells; i++) {
          const horizontal = (Math.floor((i + j) / 2) % 2) === 0;
          const grad = horizontal ? ctx.createLinearGradient(0, j * c, 0, (j + 1) * c) : ctx.createLinearGradient(i * c, 0, (i + 1) * c, 0);
          if (forRoughness) {
            grad.addColorStop(0, '#9a9a9a');
            grad.addColorStop(0.5, '#5a5a5a');
            grad.addColorStop(1, '#9a9a9a');
          } else {
            grad.addColorStop(0, '#141518');
            grad.addColorStop(0.5, horizontal ? '#3a3d44' : '#2a2c31');
            grad.addColorStop(1, '#141518');
          }
          ctx.fillStyle = grad;
          ctx.fillRect(i * c, j * c, c, c);
        }
      }
    };
    maps = { map: canvasTexture(512, draw(false), true), roughnessMap: canvasTexture(512, draw(true), false) };
  }
  patternCache.set(pattern, maps);
  return maps;
}

/**
 * 没有 UV 的几何体（STEP 等 CAD 网格）贴纹理时，按法线主方向做盒式投影生成 UV。
 * @param tile 纹理重复一次对应的模型长度
 */
export function ensureBoxUVs(geometry: THREE.BufferGeometry, tile: number): void {
  if (geometry.getAttribute('uv')) return;
  const pos = geometry.getAttribute('position');
  let nor = geometry.getAttribute('normal');
  if (!pos) return;
  if (!nor) {
    geometry.computeVertexNormals();
    nor = geometry.getAttribute('normal');
  }
  const uv = new Float32Array(pos.count * 2);
  const s = 1 / Math.max(tile, 1e-9);
  for (let i = 0; i < pos.count; i++) {
    const nx = Math.abs(nor.getX(i));
    const ny = Math.abs(nor.getY(i));
    const nz = Math.abs(nor.getZ(i));
    const x = pos.getX(i);
    const y = pos.getY(i);
    const z = pos.getZ(i);
    if (nx >= ny && nx >= nz) {
      uv[i * 2] = z * s;
      uv[i * 2 + 1] = y * s;
    } else if (ny >= nz) {
      uv[i * 2] = x * s;
      uv[i * 2 + 1] = z * s;
    } else {
      uv[i * 2] = x * s;
      uv[i * 2 + 1] = y * s;
    }
  }
  geometry.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
}

// ───────────────────────── 生成材质 ─────────────────────────

/** @param modelSize 模型尺寸，用来换算透射厚度 */
function paramsOf(def: MaterialDef, modelSize: number): THREE.MeshPhysicalMaterialParameters {
  const maps = def.pattern && def.pattern !== 'none' ? patternMaps(def.pattern) : {};
  const transmission = def.transmission ?? 0;
  return {
    color: new THREE.Color(def.color),
    metalness: def.metalness,
    roughness: def.roughness,
    clearcoat: def.clearcoat ?? 0,
    clearcoatRoughness: def.clearcoatRoughness ?? 0,
    transmission,
    ior: def.ior ?? 1.5,
    thickness: transmission > 0 ? (def.thickness ?? 0.02) * modelSize : 0,
    opacity: def.opacity ?? 1,
    transparent: (def.opacity ?? 1) < 1,
    sheen: def.sheen ?? 0,
    sheenColor: new THREE.Color(def.sheenColor ?? '#ffffff'),
    sheenRoughness: 0.6,
    iridescence: def.iridescence ?? 0,
    iridescenceIOR: 1.4,
    emissive: new THREE.Color(def.emissive ?? '#000000'),
    emissiveIntensity: def.emissive ? def.emissiveIntensity ?? 1 : 0,
    map: maps.map ?? null,
    roughnessMap: maps.roughnessMap ?? null,
    bumpMap: maps.bumpMap ?? null,
    bumpScale: maps.bumpMap ? 0.4 : 1,
    anisotropy: def.pattern === 'brushed' ? 0.6 : 0,
    side: THREE.DoubleSide,
    polygonOffset: true,
    polygonOffsetFactor: 1,
    polygonOffsetUnits: 1,
  };
}

export function createPhysicalMaterial(def: MaterialDef, modelSize: number): THREE.MeshPhysicalMaterial {
  const m = new THREE.MeshPhysicalMaterial(paramsOf(def, modelSize));
  m.name = def.name ?? def.id;
  return m;
}

export function updatePhysicalMaterial(material: THREE.MeshPhysicalMaterial, def: MaterialDef, modelSize: number): void {
  const params = paramsOf(def, modelSize);
  if (hasTextures(def)) {
    delete params.map;
    delete params.roughnessMap;
    delete params.bumpMap;
    if (material.alphaMap) delete params.transparent;
  }
  material.setValues(params);
  material.needsUpdate = true;
}

// ───────────────────────── 材质库贴图 ─────────────────────────

const textureCache = new Map<string, Promise<THREE.Texture | null>>();

const SLOT_COLOR_SPACE: Record<MaterialTextureSlot, THREE.ColorSpace> = {
  color: THREE.SRGBColorSpace,
  emissive: THREE.SRGBColorSpace,
  normal: THREE.NoColorSpace,
  roughness: THREE.NoColorSpace,
  metalness: THREE.NoColorSpace,
  ao: THREE.NoColorSpace,
  opacity: THREE.NoColorSpace,
};

async function decodeImageToTexture(blob: Blob, slot: MaterialTextureSlot): Promise<THREE.Texture | null> {
  const finish = (tex: THREE.Texture) => {
    tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
    tex.colorSpace = SLOT_COLOR_SPACE[slot];
    tex.anisotropy = 8;
    tex.needsUpdate = true;
    return tex;
  };
  if (typeof createImageBitmap === 'function') {
    try {
      const bitmap = await createImageBitmap(blob, { imageOrientation: 'flipY' });
      const tex = new THREE.Texture(bitmap);
      tex.flipY = false;
      return finish(tex);
    } catch {
      try {
        const bitmap = await createImageBitmap(blob);
        const tex = new THREE.Texture(bitmap);
        tex.flipY = true;
        return finish(tex);
      } catch {
        /* 继续尝试 HTMLImageElement 解码 */
      }
    }
  }
  const url = URL.createObjectURL(blob);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('image decode failed'));
      el.src = url;
    });
    const tex = new THREE.Texture(img);
    tex.flipY = true;
    return finish(tex);
  } catch {
    return null;
  } finally {
    URL.revokeObjectURL(url);
  }
}

function loadTexture(ref: MaterialTextureRef, slot: MaterialTextureSlot, resolve: TextureResolver): Promise<THREE.Texture | null> {
  const key = `${ref.library}|${ref.path}|${SLOT_COLOR_SPACE[slot]}`;
  let p = textureCache.get(key);
  if (!p) {
    p = (async () => {
      try {
        const blob = await resolve(ref);
        if (!blob) {
          textureCache.delete(key);
          return null;
        }
        const tex = await decodeImageToTexture(blob, slot);
        if (!tex) textureCache.delete(key);
        return tex;
      } catch {
        textureCache.delete(key);
        return null;
      }
    })();
    textureCache.set(key, p);
  }
  return p;
}

export function clearLibraryTextureCache(libraryId?: string): void {
  const prefix = libraryId ? `${libraryId}|` : null;
  for (const [key, promise] of Array.from(textureCache.entries())) {
    if (prefix && !key.startsWith(prefix)) continue;
    textureCache.delete(key);
    void promise.then((tex) => tex?.dispose());
  }
}

export function hasTextures(def: MaterialDef): boolean {
  return !!def.textures && Object.values(def.textures).some(Boolean);
}

/**
 * 给材质挂上材质库里的贴图（异步）。每个材质用贴图的副本，这样各自的缩放互不影响。
 * @returns 是否挂上了至少一张贴图
 */
export async function applyLibraryTextures(material: THREE.MeshPhysicalMaterial, def: MaterialDef, resolve: TextureResolver, repeat = 1): Promise<boolean> {
  if (!def.textures) return false;
  const entries = Object.entries(def.textures) as [MaterialTextureSlot, MaterialTextureRef | undefined][];
  const loaded = await Promise.all(entries.map(async ([slot, ref]) => [slot, ref ? await loadTexture(ref, slot, resolve) : null] as const));
  let any = false;
  const r = repeat / Math.max(def.textureScale ?? 1, 0.01);
  const assign = (slot: 'map' | 'normalMap' | 'roughnessMap' | 'metalnessMap' | 'aoMap' | 'alphaMap' | 'emissiveMap', tex: THREE.Texture) => {
    const prev = material[slot];
    if (prev && prev !== tex) prev.dispose();
    material[slot] = tex;
  };
  for (const [slot, base] of loaded) {
    if (!base) continue;
    const tex = base.clone();
    tex.repeat.set(r, r);
    tex.needsUpdate = true;
    any = true;
    switch (slot) {
      case 'color':
        assign('map', tex);
        break;
      case 'normal':
        assign('normalMap', tex);
        break;
      case 'roughness':
        assign('roughnessMap', tex);
        break;
      case 'metalness':
        assign('metalnessMap', tex);
        break;
      case 'ao':
        assign('aoMap', tex);
        break;
      case 'opacity':
        assign('alphaMap', tex);
        material.transparent = true;
        break;
      case 'emissive':
        assign('emissiveMap', tex);
        if (material.emissiveIntensity === 0) {
          material.emissive.set('#ffffff');
          material.emissiveIntensity = 1;
        }
        break;
    }
  }
  if (any) material.needsUpdate = true;
  return any;
}
