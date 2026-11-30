/// <reference lib="webworker" />
/**
 * STEP / IGES / BREP 解析 Worker（OpenCASCADE 编译成的 WASM，约 7.6 MB，只在打开 CAD 文件时才加载）。
 */
import occtimportjs, { type OcctNode, type OcctResult } from 'occt-import-js';
import wasmUrl from 'occt-import-js/dist/occt-import-js.wasm?url';
import type { DocMaterial, DocMesh, DocNode, ModelDoc } from './doc';
import { transferables } from './transfer';
import type { MeshQuality } from './types';
import type { WorkerMessage } from './workerClient';

interface Request {
  format: 'step' | 'iges' | 'brep';
  buffer: ArrayBuffer;
  quality: MeshQuality;
  fileName: string;
}

/** 三角化精度：linearDeflection 是相对包围盒的比例，越小越精细 */
const QUALITY: Record<MeshQuality, { linearDeflection: number; angularDeflection: number }> = {
  draft: { linearDeflection: 0.004, angularDeflection: 1.0 },
  normal: { linearDeflection: 0.001, angularDeflection: 0.5 },
  fine: { linearDeflection: 0.0003, angularDeflection: 0.25 },
};

const DEFAULT_COLOR: [number, number, number] = [0.78, 0.8, 0.84];

const post = (msg: WorkerMessage, transfer: Transferable[] = []) => self.postMessage(msg, transfer);

function convert(res: OcctResult, fileName: string): ModelDoc {
  const materials: DocMaterial[] = [];
  const materialIndex = new Map<string, number>();
  const materialFor = (c?: [number, number, number] | null): number => {
    const color = c ?? DEFAULT_COLOR;
    const key = color.map((v) => v.toFixed(4)).join(',');
    let i = materialIndex.get(key);
    if (i === undefined) {
      i = materials.length;
      materials.push({ color: [color[0], color[1], color[2]], opacity: 1, doubleSided: true });
      materialIndex.set(key, i);
    }
    return i;
  };

  const meshes: DocMesh[] = res.meshes.map((m) => {
    const positions = Float32Array.from(m.attributes.position.array);
    const normals = m.attributes.normal ? Float32Array.from(m.attributes.normal.array) : undefined;
    const indices = Uint32Array.from(m.index.array);
    const base = materialFor(m.color);
    const triCount = indices.length / 3;

    // B-rep 的每个面可以有自己的颜色：按三角形标记材质，再合并成连续区段
    const faces = m.brep_faces ?? [];
    if (!faces.some((f) => f.color)) {
      return { positions, normals, indices, groups: [{ start: 0, count: indices.length, material: base }] };
    }
    const perTri = new Int32Array(triCount).fill(base);
    for (const f of faces) {
      if (!f.color) continue;
      const mat = materialFor(f.color);
      for (let t = f.first; t <= f.last && t < triCount; t++) perTri[t] = mat;
    }
    const groups: DocMesh['groups'] = [];
    for (let t = 0; t < triCount; t++) {
      const last = groups[groups.length - 1];
      if (last && last.material === perTri[t]) last.count += 3;
      else groups.push({ start: t * 3, count: 3, material: perTri[t] });
    }
    return { positions, normals, indices, groups };
  });

  const convertNode = (n: OcctNode): DocNode => {
    const children = n.children.map(convertNode);
    const meshNodes: DocNode[] = n.meshes.map((mi, k) => {
      const own = res.meshes[mi].name?.trim();
      const fallback = n.meshes.length > 1 && n.name ? `${n.name} #${k + 1}` : n.name;
      const name = own || fallback || '';
      return { name, nameKey: name ? undefined : 'tree.unnamedPart', meshes: [mi], children: [], part: true };
    });
    if (meshNodes.length === 1 && children.length === 0) return meshNodes[0];
    return { name: n.name, nameKey: n.name ? undefined : 'tree.unnamedAssembly', meshes: [], children: [...children, ...meshNodes] };
  };

  let root = convertNode(res.root);
  // 去掉 STEP 里常见的「无名 → root → 真正内容」这种只有一个子节点的空壳
  while (!root.part && root.meshes.length === 0 && root.children.length === 1 && !root.children[0].part) {
    const child = root.children[0];
    root = { ...child, name: child.name && child.name !== 'root' ? child.name : root.name };
  }
  if (!root.name || root.name === 'root') {
    root.name = fileName;
    root.nameKey = undefined;
  }

  return { root, meshes, materials, textures: [], warnings: [] };
}

self.onmessage = async (e: MessageEvent<Request>) => {
  const { format, buffer, quality, fileName } = e.data;
  try {
    post({ type: 'progress', progress: { stage: 'engine' } });
    const occt = await occtimportjs({ locateFile: () => wasmUrl });

    post({ type: 'progress', progress: { stage: 'parsing' } });
    const params = { linearUnit: 'millimeter' as const, linearDeflectionType: 'bounding_box_ratio' as const, ...QUALITY[quality] };
    const data = new Uint8Array(buffer);
    const res =
      format === 'step'
        ? occt.ReadStepFile(data, params)
        : format === 'iges'
          ? occt.ReadIgesFile(data, params)
          : occt.ReadBrepFile(data, params);
    if (!res.success) throw new Error('OpenCASCADE could not read this file');
    if (!res.meshes.length) throw new Error('The file contains no solid geometry');

    post({ type: 'progress', progress: { stage: 'building' } });
    const doc = convert(res, fileName);
    post({ type: 'result', doc }, transferables(doc));
  } catch (err) {
    post({ type: 'error', message: err instanceof Error ? err.message : String(err) });
  }
};
