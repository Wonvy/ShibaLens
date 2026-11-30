import * as THREE from 'three';
import { createEnvironment } from './environments';
import { applyLibraryTextures, createPhysicalMaterial, hasTextures } from './materials';
import type { MaterialDef, TextureResolver } from './types';

function firstTextureLibrary(def: MaterialDef): string | undefined {
  if (!def.textures) return undefined;
  for (const ref of Object.values(def.textures)) if (ref?.library) return ref.library;
  return undefined;
}

/**
 * 材质缩略图：用一个独立的小渲染器，在摄影棚光下渲染一个球，输出 data URL。
 * 结果按材质参数缓存，同样的材质只渲染一次。
 */
export class MaterialPreview {
  private renderer: THREE.WebGLRenderer | null = null;
  private readonly scene = new THREE.Scene();
  private readonly camera = new THREE.PerspectiveCamera(30, 1, 0.1, 20);
  private readonly sphere: THREE.Mesh;
  private readonly cache = new Map<string, string>();
  private readonly cacheLibs = new Map<string, string>();

  constructor(private readonly size = 128) {
    // 缩略图用明亮的中性光，金属球不会一片黑
    this.scene.environment = createEnvironment('neutral');
    this.scene.environmentIntensity = 0.9;
    this.scene.background = new THREE.Color('#5a5f68');
    this.camera.position.set(0, 0.35, 4.2);
    this.camera.lookAt(0, 0, 0);
    this.sphere = new THREE.Mesh(new THREE.SphereGeometry(1, 48, 32));
    this.scene.add(this.sphere);
    // 球后面放一块棋盘格，玻璃类材质才看得出折射
    const checker = document.createElement('canvas');
    checker.width = checker.height = 64;
    const ctx = checker.getContext('2d')!;
    for (let y = 0; y < 8; y++) for (let x = 0; x < 8; x++) {
      ctx.fillStyle = (x + y) % 2 ? '#6b717b' : '#4a4f57';
      ctx.fillRect(x * 8, y * 8, 8, 8);
    }
    const tex = new THREE.CanvasTexture(checker);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.magFilter = THREE.NearestFilter;
    const back = new THREE.Mesh(new THREE.PlaneGeometry(6, 6), new THREE.MeshBasicMaterial({ map: tex }));
    back.position.z = -2.2;
    this.scene.add(back);
  }

  private keyOf(def: MaterialDef): string {
    return JSON.stringify({ ...def, id: '', name: '', nameKey: '' });
  }

  peek(def: MaterialDef): string | null {
    return this.cache.get(this.keyOf(def)) ?? null;
  }

  clearCache(libraryId?: string): void {
    if (!libraryId) {
      this.cache.clear();
      this.cacheLibs.clear();
      return;
    }
    for (const key of Array.from(this.cache.keys())) {
      if (this.cacheLibs.get(key) === libraryId) {
        this.cache.delete(key);
        this.cacheLibs.delete(key);
      }
    }
  }

  /** 带材质库贴图的材质：先加载贴图再渲染 */
  async thumbnailAsync(def: MaterialDef, resolve: TextureResolver | null): Promise<string> {
    if (!hasTextures(def) || !resolve) return this.thumbnail(def);
    const key = this.keyOf(def);
    const hit = this.cache.get(key);
    if (hit) return hit;
    const material = createPhysicalMaterial(def, 2);
    const ok = await applyLibraryTextures(material, def, resolve, 2);
    const clones = [material.map, material.normalMap, material.roughnessMap, material.metalnessMap, material.aoMap, material.alphaMap, material.emissiveMap];
    const lib = def.source?.library ?? firstTextureLibrary(def);
    const url = this.render(key, material, false, ok, lib);
    for (const t of clones) t?.dispose();
    return url;
  }

  thumbnail(def: MaterialDef): string {
    const key = this.keyOf(def);
    const hit = this.cache.get(key);
    if (hit) return hit;
    return this.render(key, createPhysicalMaterial(def, 2), true, true, def.source?.library);
  }

  private render(key: string, material: THREE.MeshPhysicalMaterial, patternRepeat = false, cacheable = true, libraryId?: string): string {
    if (!this.renderer) {
      this.renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true });
      this.renderer.setPixelRatio(1);
      this.renderer.setSize(this.size, this.size, false);
      this.renderer.toneMapping = THREE.NeutralToneMapping;
    }
    // 程序纹理是共享的：临时放大重复次数，渲染完恢复
    const shared = patternRepeat ? [material.map, material.roughnessMap, material.bumpMap] : [];
    for (const t of shared) t?.repeat.set(2, 1);
    this.sphere.material = material;
    this.renderer.render(this.scene, this.camera);
    const url = this.renderer.domElement.toDataURL('image/png');
    for (const t of shared) t?.repeat.set(1, 1);
    material.dispose();
    if (cacheable) {
      this.cache.set(key, url);
      if (libraryId) this.cacheLibs.set(key, libraryId);
    }
    return url;
  }

  dispose(): void {
    this.renderer?.dispose();
    this.renderer = null;
  }
}
