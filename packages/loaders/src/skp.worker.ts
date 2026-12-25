/// <reference lib="webworker" />
/**
 * SketchUp (.skp) 解析 Worker，基于开源的 OpenSKP（纯 JS，支持 2021+ 新格式和旧格式）。
 * 同时提取场景页（Scenes 相机视角 + 隐藏图层）与模型单位。
 */
import { buildInstancedScene, parseSkp, type InstancedNode, type InstancedScene, type Page } from 'openskp';
import type { DocLines, DocMaterial, DocMesh, DocNode, ModelDoc } from './doc';
import { transferables } from './transfer';
import type { LengthUnit, SceneCamera } from './types';
import type { WorkerMessage } from './workerClient';

interface Request {
  buffer: ArrayBuffer;
  fileName: string;
}

const INCHES_TO_M = 0.0254;
const post = (msg: WorkerMessage, transfer: Transferable[] = []) => self.postMessage(msg, transfer);

interface GltfLikeMaterial {
  name?: string;
  doubleSided?: boolean;
  pbrMetallicRoughness?: { baseColorFactor?: number[]; baseColorTexture?: { index: number } };
}

/** 将 SketchUp 场景页的 Z-up 英寸相机转换到 OpenSKP 输出的 glTF Y-up 米坐标系 */
function convertPages(pages: Page[]): SceneCamera[] {
  const out: SceneCamera[] = [];
  for (const p of pages) {
    if (!p.eye || !p.target) continue;
    const [ex, ey, ez] = p.eye;
    const [tx, ty, tz] = p.target;
    const pos: [number, number, number] = [ex * INCHES_TO_M, ez * INCHES_TO_M, -ey * INCHES_TO_M];
    const tgt: [number, number, number] = [tx * INCHES_TO_M, tz * INCHES_TO_M, -ty * INCHES_TO_M];
    if (Math.hypot(pos[0] - tgt[0], pos[1] - tgt[1], pos[2] - tgt[2]) < 1e-6) continue;
    const up: [number, number, number] | undefined = p.up ? [p.up[0], p.up[2], -p.up[1]] : undefined;
    out.push({
      name: p.name?.trim() || `Scene ${out.length + 1}`,
      position: pos,
      target: tgt,
      up,
      projection: p.parallel ? 'orthographic' : 'perspective',
      fov: !p.parallel && Number.isFinite(p.fov) && p.fov > 0 ? p.fov : undefined,
      orthoHeight: p.parallel && Number.isFinite(p.orthoHeight) && p.orthoHeight > 0 ? p.orthoHeight * INCHES_TO_M : undefined,
      hiddenLayers: p.hiddenLayers?.length ? [...p.hiddenLayers] : undefined,
    });
  }
  return out;
}

function mapSkpUnit(raw: string | null | undefined): LengthUnit | undefined {
  if (!raw) return undefined;
  const s = raw.toLowerCase();
  if (s.includes('millimet')) return 'mm';
  if (s.includes('centimet')) return 'cm';
  if (s.includes('met')) return 'm';
  if (s.includes('inch') || s.includes('feet') || s.includes('foot')) return 'inch';
  return undefined;
}

function convert(scene: InstancedScene, fileName: string, cameras: SceneCamera[], displayUnit?: LengthUnit): ModelDoc {
  const materials: DocMaterial[] = (scene.gltfMaterials as GltfLikeMaterial[]).map((m) => {
    const f = m.pbrMetallicRoughness?.baseColorFactor ?? [0.8, 0.8, 0.8, 1];
    return {
      name: m.name,
      color: [f[0], f[1], f[2]],
      opacity: f[3] ?? 1,
      doubleSided: !!m.doubleSided,
      texture: m.pbrMetallicRoughness?.baseColorTexture?.index,
    };
  });
  if (!materials.length) materials.push({ color: [0.8, 0.8, 0.8], opacity: 1, doubleSided: true });

  // 同一个资源的多个材质片段合并成一个几何体 + 材质分组，减少对象数量
  const meshIndex = new Map<string, number>();
  const meshes: DocMesh[] = scene.meshResources.map((res, i) => {
    meshIndex.set(res.id, i);
    let vertexCount = 0;
    let indexCount = 0;
    for (const p of res.primitives) {
      vertexCount += p.positions.length / 3;
      indexCount += p.indices.length;
    }
    const positions = new Float32Array(vertexCount * 3);
    const normals = new Float32Array(vertexCount * 3);
    const uvs = new Float32Array(vertexCount * 2);
    const indices = new Uint32Array(indexCount);
    const groups: DocMesh['groups'] = [];
    let v = 0;
    let idx = 0;
    for (const p of res.primitives) {
      const n = p.positions.length / 3;
      positions.set(p.positions, v * 3);
      if (p.normals.length === p.positions.length) normals.set(p.normals, v * 3);
      if (p.uvs.length === n * 2) uvs.set(p.uvs, v * 2);
      for (let k = 0; k < p.indices.length; k++) indices[idx + k] = p.indices[k] + v;
      groups.push({ start: idx, count: p.indices.length, material: Math.min(p.materialIndex, materials.length - 1) });
      v += n;
      idx += p.indices.length;
    }
    return { positions, normals, uvs, indices, groups };
  });

  // 独立边线资源（无面附属的 3D 线框/草图线）
  const lines: DocLines[] = [];
  const curveIndex = new Map<string, number>();
  for (const cr of scene.curveResources ?? []) {
    const segs: number[] = [];
    for (const c of cr.curves) {
      const pts = c.pointsM;
      const n = pts.length;
      for (let k = 0; k + 1 < n; k++) {
        segs.push(pts[k][0], pts[k][1], pts[k][2], pts[k + 1][0], pts[k + 1][1], pts[k + 1][2]);
      }
      if (c.closed && n >= 3) {
        segs.push(pts[n - 1][0], pts[n - 1][1], pts[n - 1][2], pts[0][0], pts[0][1], pts[0][2]);
      }
    }
    if (segs.length >= 6) {
      curveIndex.set(cr.id, lines.length);
      lines.push({ positions: Float32Array.from(segs), auto: true });
    }
  }

  const convertNode = (n: InstancedNode, isRoot: boolean): DocNode => {
    const name = isRoot ? fileName : n.name || n.definitionName || '';
    const props: Record<string, string> = { ...n.properties };
    if (!isRoot) {
      if (n.definitionName) props['@definition'] = n.definitionName;
      if (n.layer) props['@layer'] = n.layer;
    } else if (displayUnit) {
      props['Source Unit'] = displayUnit;
    }
    const hidden = !!n.hidden || !!scene.layerHidden[n.layer];
    const children = n.children.map((c) => convertNode(c, false));
    const node: DocNode = {
      name,
      nameKey: name ? undefined : 'tree.unnamedAssembly',
      matrix: isRoot ? undefined : n.matrix,
      meshes: [],
      children,
      hidden,
      props,
    };
    const mi = n.meshResourceId !== undefined ? meshIndex.get(n.meshResourceId) : undefined;
    const curveIds = (n as InstancedNode & { curveResourceIds?: string[] }).curveResourceIds;
    const nodeLines = curveIds?.map((cid) => curveIndex.get(cid)).filter((v): v is number => v !== undefined) ?? [];

    if (mi !== undefined) {
      if (children.length === 0 && !isRoot) {
        node.meshes = [mi];
        if (nodeLines.length) node.lines = nodeLines;
        node.part = true;
      } else {
        // 这个组/组件既有自己的几何体又有子组件：几何体单独作为一个零件
        node.children.unshift({
          name: '',
          nameKey: isRoot ? 'tree.looseGeometry' : 'tree.ownGeometry',
          meshes: [mi],
          lines: nodeLines.length ? nodeLines : undefined,
          children: [],
          part: true,
        });
      }
    } else if (nodeLines.length) {
      if (children.length === 0 && !isRoot) {
        node.lines = nodeLines;
        node.part = true;
      } else {
        node.children.unshift({
          name: '',
          nameKey: isRoot ? 'tree.looseGeometry' : 'tree.ownGeometry',
          meshes: [],
          lines: nodeLines,
          children: [],
          part: true,
        });
      }
    }
    return node;
  };

  const warnings: ModelDoc['warnings'] = [];
  if (scene.unreadRootEntities) warnings.push({ key: 'warn.skpPartial', params: { count: scene.unreadRootEntities } });

  return {
    root: convertNode(scene.sceneHierarchy, true),
    meshes,
    lines: lines.length ? lines : undefined,
    materials,
    textures: scene.textures.map((t) => ({ data: t.data, mimeType: t.mimeType })),
    cameras: cameras.length ? cameras : undefined,
    warnings,
  };
}

self.onmessage = (e: MessageEvent<Request>) => {
  const { buffer, fileName } = e.data;
  try {
    post({ type: 'progress', progress: { stage: 'parsing' } });
    let last = 0;
    const scene = buildInstancedScene(buffer, {
      respectEdgeVisibility: true,
      onProgress: (info) => {
        const now = Date.now();
        if (now - last < 100 || !info.total) return;
        last = now;
        post({ type: 'progress', progress: { stage: 'parsing', ratio: info.current / info.total } });
      },
    });
    // 提取 SketchUp 场景页（Scenes）与模型原单位
    let cameras: SceneCamera[] = [];
    let displayUnit: LengthUnit | undefined;
    try {
      const parsed = parseSkp(buffer);
      if (parsed.pages?.length) cameras = convertPages(parsed.pages);
      displayUnit = mapSkpUnit(parsed.units);
    } catch {
      /* 场景页元数据解析失败不影响主体模型显示 */
    }
    post({ type: 'progress', progress: { stage: 'building' } });
    const doc = convert(scene, fileName, cameras, displayUnit);
    post({ type: 'result', doc }, transferables(doc));
  } catch (err) {
    post({ type: 'error', message: err instanceof Error ? err.message : String(err) });
  }
};
