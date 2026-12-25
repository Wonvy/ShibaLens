import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { OBJLoader } from 'three/examples/jsm/loaders/OBJLoader.js';
import { MTLLoader } from 'three/examples/jsm/loaders/MTLLoader.js';
import { STLLoader } from 'three/examples/jsm/loaders/STLLoader.js';
import { PLYLoader } from 'three/examples/jsm/loaders/PLYLoader.js';
import { ThreeMFLoader } from 'three/examples/jsm/loaders/3MFLoader.js';
import { FBXLoader } from 'three/examples/jsm/loaders/FBXLoader.js';
import { ColladaLoader } from 'three/examples/jsm/loaders/ColladaLoader.js';
import { TDSLoader } from 'three/examples/jsm/loaders/TDSLoader.js';
import { VRMLLoader } from 'three/examples/jsm/loaders/VRMLLoader.js';
import { AMFLoader } from 'three/examples/jsm/loaders/AMFLoader.js';
import { MeshoptDecoder } from 'three/examples/jsm/libs/meshopt_decoder.module.js';
import { baseName, extensionOf } from './formats';
import type { FormatId } from './types';

const DEFAULT_COLOR = '#b9c0cc';

/**
 * 解码文本型 3D 文件（OBJ / MTL / DAE / WRL）：
 * 优先按 BOM 与严格 UTF-8 解码；失败时回退到 GB18030（涵盖 GBK/GB2312，
 * 常见于中文 Windows 下 3ds Max / Rhino / CAD 导出的 OBJ/MTL），最后回退 Big5 / Shift-JIS / Latin-1。
 */
export function decodeTextBytes(bytes: Uint8Array): string {
  if (bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
    return new TextDecoder('utf-8').decode(bytes.subarray(3));
  }
  if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) {
    return new TextDecoder('utf-16le').decode(bytes.subarray(2));
  }
  if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
    return new TextDecoder('utf-16be').decode(bytes.subarray(2));
  }
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    for (const enc of ['gb18030', 'big5', 'shift-jis'] as const) {
      try {
        return new TextDecoder(enc, { fatal: true }).decode(bytes);
      } catch {
        /* 尝试下一个编码 */
      }
    }
    try {
      return new TextDecoder('gb18030').decode(bytes);
    } catch {
      return new TextDecoder('latin1').decode(bytes);
    }
  }
}

async function readTextAuto(file: File): Promise<string> {
  return decodeTextBytes(new Uint8Array(await file.arrayBuffer()));
}

/** 上一次加载创建的 blob URL，下一次加载时统一回收（贴图可能在模型显示后才真正读取完） */
let activeUrls: string[] = [];

/**
 * 多文件加载：OBJ + MTL + 贴图、glTF + .bin + 贴图。
 * 用 LoadingManager 把文件里引用的相对路径映射到用户拖进来的文件。
 */
function createManager(files: File[], basePath: string): { manager: THREE.LoadingManager; settled: () => Promise<void> } {
  for (const u of activeUrls) URL.revokeObjectURL(u);
  activeUrls = [];

  const byName = new Map<string, File>();
  for (const f of files) byName.set(f.name.toLowerCase(), f);
  const urlCache = new Map<string, string>();

  let started = false;
  let done = false;
  let resolveDone: () => void = () => {};
  const donePromise = new Promise<void>((r) => (resolveDone = r));
  const manager = new THREE.LoadingManager(() => {
    done = true;
    resolveDone();
  });
  manager.onStart = () => {
    started = true;
  };

  manager.setURLModifier((url) => {
    if (url.startsWith('blob:') || url.startsWith('data:')) return url;
    const name = decodeURIComponent(url.split(/[\\/]/).pop() ?? url).toLowerCase();
    const file = byName.get(name);
    if (file) {
      let blobUrl = urlCache.get(name);
      if (!blobUrl) {
        blobUrl = URL.createObjectURL(file);
        urlCache.set(name, blobUrl);
        activeUrls.push(blobUrl);
      }
      return blobUrl;
    }
    if (basePath && !/^[a-z]+:/i.test(url) && !url.startsWith('/')) return basePath + url;
    return url;
  });

  // 等贴图等外部资源加载完（最多 15 秒），这样模型一显示就是完整的
  const settled = async () => {
    if (!started || done) return;
    await Promise.race([donePromise, new Promise((r) => setTimeout(r, 15_000))]);
  };
  return { manager, settled };
}

function meshFromGeometry(geometry: THREE.BufferGeometry, name: string): THREE.Mesh {
  if (!geometry.getAttribute('normal')) geometry.computeVertexNormals();
  const hasColors = !!geometry.getAttribute('color');
  const material = new THREE.MeshStandardMaterial({
    color: hasColors ? 0xffffff : DEFAULT_COLOR,
    vertexColors: hasColors,
    roughness: 0.55,
    metalness: 0.05,
    side: THREE.DoubleSide,
  });
  const mesh = new THREE.Mesh(geometry, material);
  mesh.name = name;
  return mesh;
}

/** 网格类格式的面方向经常不一致，统一双面显示 */
function makeDoubleSided(root: THREE.Object3D): void {
  root.traverse((o) => {
    const m = (o as THREE.Mesh).material;
    if (!m) return;
    for (const mat of Array.isArray(m) ? m : [m]) mat.side = THREE.DoubleSide;
  });
}

export async function loadWithThree(
  format: FormatId,
  main: File,
  files: File[],
  basePath = '',
): Promise<THREE.Object3D> {
  const { manager, settled } = createManager(files, basePath);
  const name = baseName(main.name);
  let root: THREE.Object3D;

  switch (format) {
    case 'gltf': {
      const loader = new GLTFLoader(manager);
      loader.setMeshoptDecoder(MeshoptDecoder);
      const data = extensionOf(main.name) === 'glb' ? await main.arrayBuffer() : await main.text();
      const gltf = await loader.parseAsync(data, basePath);
      root = gltf.scene;
      // GLTFLoader 会把名字里的空格等字符替换成下划线，原名保存在 userData.name
      root.traverse((o) => {
        if (typeof o.userData.name === 'string' && o.userData.name) o.name = o.userData.name;
      });
      break;
    }
    case 'obj': {
      const text = await readTextAuto(main);
      const loader = new OBJLoader(manager);
      const mtlName = /^mtllib\s+(.+?)\s*$/m.exec(text)?.[1]?.toLowerCase();
      const mtlFile =
        files.find((f) => mtlName && f.name.toLowerCase() === mtlName.split(/[\\/]/).pop()) ??
        files.find((f) => extensionOf(f.name) === 'mtl');
      if (mtlFile) {
        const materials = new MTLLoader(manager).parse(await readTextAuto(mtlFile), basePath);
        materials.preload();
        loader.setMaterials(materials);
      } else if (mtlName && basePath) {
        // 从 URL 打开时，按 mtllib 引用去同目录下取材质文件（同样支持非 UTF-8 编码）
        try {
          const mtlUrl = new URL(mtlName, new URL(basePath, globalThis.location?.href ?? 'http://localhost/')).href;
          const res = await fetch(mtlUrl);
          if (res.ok) {
            const mtlText = decodeTextBytes(new Uint8Array(await res.arrayBuffer()));
            const materials = new MTLLoader(manager).parse(mtlText, basePath);
            materials.preload();
            loader.setMaterials(materials);
          }
        } catch {
          /* 没有材质也能显示 */
        }
      }
      root = loader.parse(text);
      makeDoubleSided(root);
      break;
    }
    case 'stl': {
      const geometry = new STLLoader(manager).parse(await main.arrayBuffer());
      root = meshFromGeometry(geometry, name);
      break;
    }
    case 'ply': {
      const geometry = new PLYLoader(manager).parse(await main.arrayBuffer());
      root = meshFromGeometry(geometry, name);
      break;
    }
    case '3mf':
      root = new ThreeMFLoader(manager).parse(await main.arrayBuffer());
      break;
    case 'fbx':
      root = new FBXLoader(manager).parse(await main.arrayBuffer(), basePath);
      break;
    case 'dae': {
      const collada = new ColladaLoader(manager).parse(await readTextAuto(main), basePath);
      if (!collada) throw new Error('Invalid Collada document');
      root = collada.scene;
      break;
    }
    case '3ds':
      root = new TDSLoader(manager).parse(await main.arrayBuffer(), basePath);
      makeDoubleSided(root);
      break;
    case 'wrl':
      root = new VRMLLoader(manager).parse(await readTextAuto(main), basePath);
      break;
    case 'amf':
      root = new AMFLoader(manager).parse(await main.arrayBuffer());
      break;
    default:
      throw new Error(`No three.js loader for ${format}`);
  }

  await settled();
  root.name ||= name;
  return root;
}
