import * as THREE from 'three';
import { createEnvironment } from './environments';
import { createPhysicalMaterial } from './materials';
import type { MaterialDef } from './types';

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

  constructor(private readonly size = 128) {
    // 缩略图用明亮的中性光，金属球不会一片黑
    this.scene.environment = createEnvironment('neutral');
    this.scene.environmentIntensity = 0.9;
    this.scene.background = new THREE.Color('#5a5f68');
    this.camera.position.set(0, 0.35, 4.2);
    this.camera.lookAt(0, 0, 0);
    this.sphere = new THREE.Mesh(new THREE.SphereGeometry(1, 96, 64));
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

  thumbnail(def: MaterialDef): string {
    const key = JSON.stringify({ ...def, id: '', name: '', nameKey: '' });
    const hit = this.cache.get(key);
    if (hit) return hit;
    if (!this.renderer) {
      this.renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true });
      this.renderer.setPixelRatio(1);
      this.renderer.setSize(this.size, this.size, false);
      this.renderer.toneMapping = THREE.NeutralToneMapping;
    }
    const material = createPhysicalMaterial(def, 2);
    // 球没有 UV 投影问题，直接用自带 UV；放大一点重复次数，纹理看得更清楚
    for (const t of [material.map, material.roughnessMap, material.bumpMap]) t?.repeat.set(2, 1);
    this.sphere.material = material;
    this.renderer.render(this.scene, this.camera);
    const url = this.renderer.domElement.toDataURL('image/png');
    for (const t of [material.map, material.roughnessMap, material.bumpMap]) t?.repeat.set(1, 1);
    material.dispose();
    this.cache.set(key, url);
    return url;
  }

  dispose(): void {
    this.renderer?.dispose();
    this.renderer = null;
  }
}
