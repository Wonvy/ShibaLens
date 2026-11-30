/// <reference lib="webworker" />
/**
 * SketchUp (.skp) 解析 Worker，基于开源的 OpenSKP（纯 JS，支持 2021+ 新格式和旧格式）。
 */
import { buildInstancedScene, type InstancedNode, type InstancedScene } from 'openskp';
import type { DocMaterial, DocMesh, DocNode, ModelDoc } from './doc';
import { transferables } from './transfer';
import type { WorkerMessage } from './workerClient';

interface Request {
  buffer: ArrayBuffer;
  fileName: string;
}

const post = (msg: WorkerMessage, transfer: Transferable[] = []) => self.postMessage(msg, transfer);

interface GltfLikeMaterial {
  name?: string;
  doubleSided?: boolean;
  pbrMetallicRoughness?: { baseColorFactor?: number[]; baseColorTexture?: { index: number } };
}

function convert(scene: InstancedScene, fileName: string): ModelDoc {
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

  const convertNode = (n: InstancedNode, isRoot: boolean): DocNode => {
    const name = isRoot ? fileName : n.name || n.definitionName || '';
    const props: Record<string, string> = { ...n.properties };
    if (!isRoot) {
      if (n.definitionName) props['@definition'] = n.definitionName;
      if (n.layer) props['@layer'] = n.layer;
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
    if (mi !== undefined) {
      if (children.length === 0 && !isRoot) {
        node.meshes = [mi];
        node.part = true;
      } else {
        // 这个组/组件既有自己的几何体又有子组件：几何体单独作为一个零件
        node.children.unshift({
          name: '',
          nameKey: isRoot ? 'tree.looseGeometry' : 'tree.ownGeometry',
          meshes: [mi],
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
    materials,
    textures: scene.textures.map((t) => ({ data: t.data, mimeType: t.mimeType })),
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
    post({ type: 'progress', progress: { stage: 'building' } });
    const doc = convert(scene, fileName);
    post({ type: 'result', doc }, transferables(doc));
  } catch (err) {
    post({ type: 'error', message: err instanceof Error ? err.message : String(err) });
  }
};
