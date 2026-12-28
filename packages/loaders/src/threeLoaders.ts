import * as THREE from 'three';
import { GLTFLoader, type GLTF } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { DRACOLoader } from 'three/examples/jsm/loaders/DRACOLoader.js';
import { KTX2Loader } from 'three/examples/jsm/loaders/KTX2Loader.js';
import { OBJLoader } from 'three/examples/jsm/loaders/OBJLoader.js';
import { MTLLoader } from 'three/examples/jsm/loaders/MTLLoader.js';
import { STLLoader } from 'three/examples/jsm/loaders/STLLoader.js';
import { PLYLoader } from 'three/examples/jsm/loaders/PLYLoader.js';
import { PCDLoader } from 'three/examples/jsm/loaders/PCDLoader.js';
import { XYZLoader } from 'three/examples/jsm/loaders/XYZLoader.js';
import { ThreeMFLoader } from 'three/examples/jsm/loaders/3MFLoader.js';
import { FBXLoader } from 'three/examples/jsm/loaders/FBXLoader.js';
import { ColladaLoader } from 'three/examples/jsm/loaders/ColladaLoader.js';
import { TDSLoader } from 'three/examples/jsm/loaders/TDSLoader.js';
import { VRMLLoader } from 'three/examples/jsm/loaders/VRMLLoader.js';
import { AMFLoader } from 'three/examples/jsm/loaders/AMFLoader.js';
import { USDLoader } from 'three/examples/jsm/loaders/USDLoader.js';
import { TGALoader } from 'three/examples/jsm/loaders/TGALoader.js';
import { TIFFLoader } from 'three/examples/jsm/loaders/TIFFLoader.js';
import { DDSLoader } from 'three/examples/jsm/loaders/DDSLoader.js';
import { MeshoptDecoder } from 'three/examples/jsm/libs/meshopt_decoder.module.js';
import dracoJsUrl from 'three/examples/jsm/libs/draco/gltf/draco_wasm_wrapper.js?url';
import dracoWasmUrl from 'three/examples/jsm/libs/draco/gltf/draco_decoder.wasm?url';
import basisJsUrl from 'three/examples/jsm/libs/basis/basis_transcoder.js?url';
import basisWasmUrl from 'three/examples/jsm/libs/basis/basis_transcoder.wasm?url';
import { baseName, extensionOf } from './formats';
import { triangulateObjPolygons } from './objTriangulate';
import type { FormatId, SceneCamera } from './types';

const DEFAULT_COLOR = '#b9c0cc';

export interface ThreeLoadOutput {
  root: THREE.Object3D;
  animations?: THREE.AnimationClip[];
  cameras?: SceneCamera[];
  materialVariants?: string[];
  pointCloud?: boolean;
}

/** 带有可选相对路径标记的文件（用于文件夹拖入、ZIP 解压或桌面端同目录关联） */
export type RelativeFile = File & { slRelativePath?: string };

export function relativePathOf(file: File): string {
  const rel = (file as RelativeFile).slRelativePath || file.webkitRelativePath || file.name;
  return rel.replace(/\\/g, '/').replace(/^\/+/, '');
}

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

/** 复用 Draco 解码器实例（使用本地打包的 WASM，不依赖任何外网 CDN） */
let sharedDraco: DRACOLoader | null = null;
function getDracoLoader(): DRACOLoader {
  if (!sharedDraco) {
    const draco = new DRACOLoader();
    draco.setDecoderPath({ js: dracoJsUrl, wasm: dracoWasmUrl } as unknown as string);
    sharedDraco = draco;
  }
  return sharedDraco;
}

/** 复用 KTX2 解码器（使用本地 BasisU WASM；根据传入的 WebGLRenderer 检测 GPU 压缩格式） */
let sharedKtx2: KTX2Loader | null = null;
let ktx2Detected = false;
function getKtx2Loader(renderer?: THREE.WebGLRenderer): KTX2Loader | null {
  if (!sharedKtx2) {
    const ktxManager = new THREE.LoadingManager();
    ktxManager.setURLModifier((url) => {
      if (url.endsWith('basis_transcoder.js')) return basisJsUrl;
      if (url.endsWith('basis_transcoder.wasm')) return basisWasmUrl;
      return url;
    });
    const loader = new KTX2Loader(ktxManager);
    loader.setTranscoderPath('__shibalens_ktx2__/');
    sharedKtx2 = loader;
  }
  if (renderer && !ktx2Detected) {
    try {
      sharedKtx2.detectSupport(renderer);
      ktx2Detected = true;
    } catch {
      /* 渲染器不可用时忽略 */
    }
  }
  return ktx2Detected ? sharedKtx2 : null;
}

/** 上一次加载创建的 blob URL，下一次加载时统一回收（贴图可能在模型显示后才真正读取完） */
let activeUrls: string[] = [];

function normalizeLookupPath(raw: string): string {
  let s = raw;
  try {
    s = decodeURIComponent(s);
  } catch {
    /* 保留原始路径 */
  }
  return s
    .replace(/\\/g, '/')
    .replace(/^\.\/+/, '')
    .replace(/^\/+/, '')
    .toLowerCase();
}

/**
 * 多文件加载：OBJ + MTL + 贴图、glTF + .bin + 贴图、文件夹 / ZIP 嵌套贴图。
 * 优先按相对路径后缀匹配（避免不同子文件夹同名贴图冲突），再按文件名兜底。
 * 同时注册 TGA / TIFF / DDS / KTX2 贴图解码器。
 */
function createManager(
  files: File[],
  basePath: string,
  renderer?: THREE.WebGLRenderer,
): { manager: THREE.LoadingManager; settled: () => Promise<void> } {
  for (const u of activeUrls) URL.revokeObjectURL(u);
  activeUrls = [];

  const byRel = new Map<string, File>();
  const byName = new Map<string, File>();
  for (const f of files) {
    const rel = normalizeLookupPath(relativePathOf(f));
    if (rel) byRel.set(rel, f);
    const leaf = rel.split('/').pop() ?? f.name.toLowerCase();
    if (!byName.has(leaf)) byName.set(leaf, f);
  }
  const urlCache = new Map<File, string>();

  const matchFile = (url: string): File | undefined => {
    const clean = normalizeLookupPath(url.split(/[?#]/)[0]);
    if (!clean) return undefined;
    const exact = byRel.get(clean);
    if (exact) return exact;
    // 尝试按路径后缀匹配（例如文件在 "ModelFolder/textures/wood.png"，引用写 "textures/wood.png"）
    const suffix = `/${clean}`;
    for (const [rel, f] of byRel) {
      if (rel.endsWith(suffix)) return f;
    }
    const leaf = clean.split('/').pop() ?? clean;
    return byName.get(leaf);
  };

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

  // 注册常见非浏览器原生贴图解码器（在 resolveURL 之前按扩展名匹配）
  manager.addHandler(/\.tga$/i, new TGALoader(manager));
  manager.addHandler(/\.tiff?$/i, new TIFFLoader(manager));
  manager.addHandler(/\.dds$/i, new DDSLoader(manager));
  const ktx2 = getKtx2Loader(renderer);
  if (ktx2) manager.addHandler(/\.ktx2$/i, ktx2);

  manager.setURLModifier((url) => {
    if (url.startsWith('blob:') || url.startsWith('data:')) return url;
    const file = matchFile(url);
    if (file) {
      let blobUrl = urlCache.get(file);
      if (!blobUrl) {
        blobUrl = URL.createObjectURL(file);
        urlCache.set(file, blobUrl);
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

function pointsFromGeometry(geometry: THREE.BufferGeometry, name: string): THREE.Points {
  const hasColors = !!geometry.getAttribute('color');
  const material = new THREE.PointsMaterial({
    color: hasColors ? 0xffffff : 0x8ea4c8,
    vertexColors: hasColors,
    size: 2.5,
    sizeAttenuation: false,
  });
  const pts = new THREE.Points(geometry, material);
  pts.name = name;
  return pts;
}

/** 网格类格式的面方向经常不一致，统一双面显示 */
function makeDoubleSided(root: THREE.Object3D): void {
  root.traverse((o) => {
    const m = (o as THREE.Mesh).material;
    if (!m) return;
    for (const mat of Array.isArray(m) ? m : [m]) mat.side = THREE.DoubleSide;
  });
}

/** 提取 glTF 场景中的相机节点为模型坐标系下的 SceneCamera 列表 */
function extractGltfCameras(root: THREE.Object3D, cameras: THREE.Camera[]): SceneCamera[] {
  if (!cameras.length) return [];
  root.updateMatrixWorld(true);
  const box = new THREE.Box3().setFromObject(root);
  const center = box.isEmpty() ? new THREE.Vector3() : box.getCenter(new THREE.Vector3());
  const radius = box.isEmpty() ? 1 : Math.max(box.getBoundingSphere(new THREE.Sphere()).radius, 1e-4);

  const pos = new THREE.Vector3();
  const quat = new THREE.Quaternion();
  const scale = new THREE.Vector3();
  const forward = new THREE.Vector3();
  const up = new THREE.Vector3();
  const out: SceneCamera[] = [];

  cameras.forEach((cam, idx) => {
    cam.updateMatrixWorld(true);
    cam.matrixWorld.decompose(pos, quat, scale);
    forward.set(0, 0, -1).applyQuaternion(quat).normalize();
    up.set(0, 1, 0).applyQuaternion(quat).normalize();
    // 沿视线投影到模型中心距离，若中心在相机后方则取 2 * radius
    const toCenter = center.clone().sub(pos);
    const projDist = toCenter.dot(forward);
    const dist = projDist > radius * 0.05 ? projDist : Math.max(radius * 2, 1);
    const target = pos.clone().addScaledVector(forward, dist);
    const isOrtho = (cam as THREE.OrthographicCamera).isOrthographicCamera === true;
    const persp = cam as THREE.PerspectiveCamera;
    const ortho = cam as THREE.OrthographicCamera;
    out.push({
      name: cam.name || `Camera ${idx + 1}`,
      position: [pos.x, pos.y, pos.z],
      target: [target.x, target.y, target.z],
      up: [up.x, up.y, up.z],
      projection: isOrtho ? 'orthographic' : 'perspective',
      fov: !isOrtho && Number.isFinite(persp.fov) ? persp.fov : undefined,
      orthoHeight: isOrtho && Number.isFinite(ortho.top - ortho.bottom) ? Math.abs(ortho.top - ortho.bottom) : undefined,
    });
  });
  return out;
}

/** 提取并预加载 glTF KHR_materials_variants 扩展 */
async function extractGltfVariants(gltf: GLTF): Promise<string[] | undefined> {
  const parser = gltf.parser as {
    json?: {
      extensions?: { KHR_materials_variants?: { variants?: { name?: string }[] } };
    };
    getDependency?: (type: string, index: number) => Promise<THREE.Material>;
  };
  const variantDefs = parser?.json?.extensions?.KHR_materials_variants?.variants;
  if (!Array.isArray(variantDefs) || !variantDefs.length || !parser.getDependency) return undefined;

  const variantNames = variantDefs.map((v, i) => v.name?.trim() || `Variant ${i + 1}`);
  const neededMatIndices = new Set<number>();
  const meshMappings: { mesh: THREE.Mesh; mappings: { material: number; variants: number[] }[] }[] = [];

  gltf.scene.traverse((o) => {
    if (!(o as THREE.Mesh).isMesh) return;
    const mappings = o.userData?.gltfExtensions?.KHR_materials_variants?.mappings as
      | { material: number; variants: number[] }[]
      | undefined;
    if (!Array.isArray(mappings) || !mappings.length) return;
    meshMappings.push({ mesh: o as THREE.Mesh, mappings });
    for (const m of mappings) {
      if (typeof m.material === 'number') neededMatIndices.add(m.material);
    }
  });

  if (!meshMappings.length) return undefined;

  const resolved = new Map<number, THREE.Material>();
  await Promise.all(
    [...neededMatIndices].map(async (idx) => {
      try {
        const mat = await parser.getDependency!('material', idx);
        if (mat) {
          mat.polygonOffset = true;
          mat.polygonOffsetFactor = 1;
          mat.polygonOffsetUnits = 1;
          resolved.set(idx, mat);
        }
      } catch {
        /* 单个变体材质加载失败不影响其余变体 */
      }
    }),
  );

  for (const { mesh, mappings } of meshMappings) {
    const byVariant: Record<number, THREE.Material> = {};
    for (const m of mappings) {
      const mat = resolved.get(m.material);
      if (!mat) continue;
      for (const vi of m.variants ?? []) byVariant[vi] = mat;
    }
    if (Object.keys(byVariant).length > 0) {
      mesh.userData.slVariantMaterials = byVariant;
      mesh.userData.slDefaultVariantMaterial = mesh.material;
    }
  }

  return variantNames;
}

export async function loadWithThree(
  format: FormatId,
  main: File,
  files: File[],
  basePath = '',
  renderer?: THREE.WebGLRenderer,
): Promise<ThreeLoadOutput> {
  const { manager, settled } = createManager(files, basePath, renderer);
  const name = baseName(main.name);
  let root: THREE.Object3D;
  let animations: THREE.AnimationClip[] | undefined;
  let cameras: SceneCamera[] | undefined;
  let materialVariants: string[] | undefined;
  let pointCloud = false;

  switch (format) {
    case 'gltf': {
      const loader = new GLTFLoader(manager);
      loader.setMeshoptDecoder(MeshoptDecoder);
      loader.setDRACOLoader(getDracoLoader());
      const ktx2 = getKtx2Loader(renderer);
      if (ktx2) loader.setKTX2Loader(ktx2);
      const data = extensionOf(main.name) === 'glb' ? await main.arrayBuffer() : await main.text();
      const gltf = await loader.parseAsync(data, basePath);
      root = gltf.scene;
      // GLTFLoader 会把名字里的空格等字符替换成下划线，原名保存在 userData.name
      root.traverse((o) => {
        if (typeof o.userData.name === 'string' && o.userData.name) o.name = o.userData.name;
      });
      if (gltf.animations?.length) animations = gltf.animations;
      if (gltf.cameras?.length) {
        const cams = extractGltfCameras(root, gltf.cameras);
        if (cams.length) cameras = cams;
      }
      materialVariants = await extractGltfVariants(gltf);
      break;
    }
    case 'usd': {
      const loader = new USDLoader(manager);
      const buf = await main.arrayBuffer();
      root = await new Promise<THREE.Group>((resolve, reject) => {
        try {
          const syncGroup = loader.parse(buf, basePath, (g) => resolve(g), (err) => reject(err));
          // 某些纯同步场景如果未触发回调也不阻塞；USDLoader 正常总是通过 onLoad 返回
          if (!syncGroup) reject(new Error('Invalid USD document'));
        } catch (err) {
          reject(err);
        }
      });
      makeDoubleSided(root);
      break;
    }
    case 'obj': {
      const text = await readTextAuto(main);
      const loader = new OBJLoader(manager);
      const mtlName = /^mtllib\s+(.+?)\s*$/m.exec(text)?.[1]?.toLowerCase();
      const mtlLeaf = mtlName?.split(/[\\/]/).pop();
      const mtlFile =
        files.find((f) => mtlLeaf && f.name.toLowerCase() === mtlLeaf) ??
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
      root = loader.parse(triangulateObjPolygons(text));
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
      if (!geometry.index) {
        root = pointsFromGeometry(geometry, name);
        pointCloud = true;
      } else {
        root = meshFromGeometry(geometry, name);
      }
      break;
    }
    case 'pcd': {
      const pts = new PCDLoader(manager).parse(await main.arrayBuffer());
      const mat = pts.material as THREE.PointsMaterial;
      mat.size = 2.5;
      mat.sizeAttenuation = false;
      pts.name ||= name;
      root = pts;
      pointCloud = true;
      break;
    }
    case 'xyz': {
      const loader = new XYZLoader(manager);
      const geometry = (loader.parse as unknown as (s: string) => THREE.BufferGeometry)(await readTextAuto(main));
      root = pointsFromGeometry(geometry, name);
      pointCloud = true;
      break;
    }
    case '3mf':
      root = new ThreeMFLoader(manager).parse(await main.arrayBuffer());
      break;
    case 'fbx': {
      const fbx = new FBXLoader(manager).parse(await main.arrayBuffer(), basePath);
      root = fbx;
      if (fbx.animations?.length) animations = fbx.animations;
      break;
    }
    case 'dae': {
      const collada = new ColladaLoader(manager).parse(await readTextAuto(main), basePath);
      if (!collada) throw new Error('Invalid Collada document');
      root = collada.scene;
      const daeAnims = (collada as unknown as { animations?: THREE.AnimationClip[] }).animations ?? collada.scene.animations;
      if (daeAnims?.length) animations = daeAnims;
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
  return { root, animations, cameras, materialVariants, pointCloud: pointCloud || undefined };
}
