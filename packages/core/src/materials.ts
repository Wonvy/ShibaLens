import * as THREE from 'three';
import type { MaterialDef, MaterialPattern, MaterialTextureRef, MaterialTextureSlot, TextureResolver } from './types';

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
  // 其他
  { id: 'ceramic', nameKey: 'mat.ceramic', category: 'other', color: '#f6f4ef', metalness: 0, roughness: 0.08, clearcoat: 1, clearcoatRoughness: 0.02 },
  { id: 'wood', nameKey: 'mat.wood', category: 'other', color: '#ffffff', metalness: 0, roughness: 0.55, clearcoat: 0.25, clearcoatRoughness: 0.3, pattern: 'wood' },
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
  } else if (pattern === 'wood') {
    // 木纹：年轮 + 细纹理
    const r = rng(11);
    const knots = Array.from({ length: 4 }, () => [r() * 512, r() * 512, 20 + r() * 40]);
    maps.map = canvasTexture(
      512,
      (ctx, n) => {
        const img = ctx.createImageData(n, n);
        for (let y = 0; y < n; y++) {
          for (let x = 0; x < n; x++) {
            let d = x * 0.9 + Math.sin(y * 0.018) * 18 + Math.sin(y * 0.061 + x * 0.01) * 6;
            for (const [kx, ky, kr] of knots) {
              const dist = Math.hypot(x - kx, (y - ky) * 0.35);
              d += (kr * 30) / (dist + 30);
            }
            const ring = 0.5 + 0.5 * Math.sin(d * 0.21);
            const grain = 0.5 + 0.5 * Math.sin(x * 2.7 + Math.sin(y * 0.3) * 2);
            const t = Math.pow(ring, 2.2) * 0.75 + grain * 0.1;
            const i = (y * n + x) * 4;
            img.data[i] = 178 - t * 70;
            img.data[i + 1] = 120 - t * 55;
            img.data[i + 2] = 72 - t * 38;
            img.data[i + 3] = 255;
          }
        }
        ctx.putImageData(img, 0, 0);
      },
      true,
    );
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
