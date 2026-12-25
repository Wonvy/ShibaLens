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

/** 没有法线时用三角面法线判断折边（和 three.js EdgesGeometry 的阈值一致） */
const CREASE_COS = Math.cos((25 * Math.PI) / 180);
/** 有曲面法线时：两侧法线夹角小于这个值就算相切（G1 连续），否则是折边 */
const TANGENT_COS = Math.cos((6 * Math.PI) / 180);

interface BrepEdges {
  /** 相切边：B-rep 面之间光滑过渡的分界线 */
  tangent?: Float32Array;
  /** 折边：B-rep 面之间有折角的分界线，以及开放面的边界 */
  sharp?: Float32Array;
}

/**
 * 从 B-rep 面信息找出 CAD 模型真正的边。
 *
 * OpenCASCADE 给出了每个 B-rep 面对应的三角形范围，同一个面里的顶点是共用的。
 * 两个三角形共用一条边、却属于不同的面，这条边就是 CAD 模型里的一条边；
 * 再按两侧的曲面法线分成「相切边」和「折边」。
 *
 * 不能按三角形之间的折角找边：曲面三角化时相邻三角形最多可以差 0.5 弧度（约 29°），
 * 光滑的圆管、样条曲面上会冒出一堆锯齿状的假边线。
 */
function findBrepEdges(positions: Float32Array, indices: Uint32Array, normals: Float32Array | undefined, faces: { first: number; last: number }[]): BrepEdges {
  const triCount = indices.length / 3;
  if (triCount < 1) return {};
  const faceOf = new Int32Array(triCount);
  faces.forEach((f, i) => {
    for (let t = f.first; t <= f.last && t < triCount; t++) faceOf[t] = i;
  });

  // 不同面在边界上各有一份顶点，按位置合并（容差是包围盒对角线的百万分之一）
  let minX = Infinity, minY = Infinity, minZ = Infinity, maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  for (let i = 0; i < positions.length; i += 3) {
    const x = positions[i], y = positions[i + 1], z = positions[i + 2];
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (z < minZ) minZ = z;
    if (x > maxX) maxX = x;
    if (y > maxY) maxY = y;
    if (z > maxZ) maxZ = z;
  }
  const tol = Math.max(Math.hypot(maxX - minX, maxY - minY, maxZ - minZ) * 1e-6, 1e-9);
  const weldIndex = new Map<string, number>();
  const weld = new Uint32Array(positions.length / 3);
  for (let v = 0; v < weld.length; v++) {
    const key = `${Math.round(positions[v * 3] / tol)},${Math.round(positions[v * 3 + 1] / tol)},${Math.round(positions[v * 3 + 2] / tol)}`;
    let id = weldIndex.get(key);
    if (id === undefined) {
      id = weldIndex.size;
      weldIndex.set(key, id);
    }
    weld[v] = id;
  }
  const n = weldIndex.size;

  const faceNormal = (t: number, out: number[]) => {
    const a = indices[t * 3] * 3, b = indices[t * 3 + 1] * 3, c = indices[t * 3 + 2] * 3;
    const ux = positions[b] - positions[a], uy = positions[b + 1] - positions[a + 1], uz = positions[b + 2] - positions[a + 2];
    const vx = positions[c] - positions[a], vy = positions[c + 1] - positions[a + 1], vz = positions[c + 2] - positions[a + 2];
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    const len = Math.hypot(nx, ny, nz) || 1;
    out[0] = nx / len;
    out[1] = ny / len;
    out[2] = nz / len;
  };
  const vertexDot = (i: number, j: number) =>
    normals![i * 3] * normals![j * 3] + normals![i * 3 + 1] * normals![j * 3 + 1] + normals![i * 3 + 2] * normals![j * 3 + 2];

  /** 边的位置（三角形 × 3 + 第几条边）→ 两个顶点 */
  const slotVerts = (slot: number): [number, number] => {
    const t = Math.floor(slot / 3);
    const k = slot % 3;
    return [indices[t * 3 + k], indices[t * 3 + ((k + 1) % 3)]];
  };
  // 每条边：第一次出现记下三角形和两个顶点；第二次出现时如果属于另一个面，就是一条 B-rep 边
  const first = new Map<number, number>();
  const firstVerts = new Map<number, number>();
  const tangent: number[] = [];
  const sharp: number[] = [];
  const n1 = [0, 0, 0];
  const n2 = [0, 0, 0];
  const pushEdge = (out: number[], ia: number, ib: number) =>
    out.push(positions[ia * 3], positions[ia * 3 + 1], positions[ia * 3 + 2], positions[ib * 3], positions[ib * 3 + 1], positions[ib * 3 + 2]);

  for (let t = 0; t < triCount; t++) {
    for (let k = 0; k < 3; k++) {
      const ia = indices[t * 3 + k];
      const ib = indices[t * 3 + ((k + 1) % 3)];
      const a = weld[ia], b = weld[ib];
      if (a === b) continue;
      const key = a < b ? a * n + b : b * n + a;
      const prev = first.get(key);
      if (prev === undefined) {
        first.set(key, t);
        firstVerts.set(key, t * 3 + k);
        continue;
      }
      if (prev < 0) continue; // 已经配过对
      first.set(key, -1);
      if (faceOf[prev] === faceOf[t]) continue; // 同一个面内部（包括圆柱面的接缝）

      // 两侧在同一个端点上的曲面法线（有的话）决定是相切还是折边
      const [pa, pb] = slotVerts(firstVerts.get(key)!);
      let smooth: boolean;
      if (normals) {
        const [qa, qb] = weld[pa] === a ? [pa, pb] : [pb, pa];
        smooth = Math.min(vertexDot(ia, qa), vertexDot(ib, qb)) > TANGENT_COS;
      } else {
        faceNormal(prev, n1);
        faceNormal(t, n2);
        smooth = n1[0] * n2[0] + n1[1] * n2[1] + n1[2] * n2[2] > CREASE_COS;
      }
      pushEdge(smooth ? tangent : sharp, ia, ib);
    }
  }
  // 只出现一次的边：开放面（片体）的边界，也算折边
  for (const [key, t] of first) {
    if (t < 0) continue;
    const [pa, pb] = slotVerts(firstVerts.get(key)!);
    pushEdge(sharp, pa, pb);
  }
  return {
    tangent: tangent.length ? Float32Array.from(tangent) : undefined,
    sharp: Float32Array.from(sharp),
  };
}

/** 从 STEP HEADER 段提取作者、单位、来源软件等元数据，写入根节点属性 */
function extractStepHeaderProps(data: Uint8Array): Record<string, string> {
  const props: Record<string, string> = {};
  try {
    const head = new TextDecoder('utf-8', { fatal: false }).decode(data.subarray(0, Math.min(data.length, 8192)));
    const fileNameMatch = /FILE_NAME\s*\(\s*'([^']*)'\s*,\s*'([^']*)'\s*,\s*\(([^)]*)\)\s*,\s*\(([^)]*)\)\s*,\s*'([^']*)'\s*,\s*'([^']*)'/i.exec(head);
    if (fileNameMatch) {
      const stripQ = (s: string) => s.replace(/'/g, '').trim();
      const author = stripQ(fileNameMatch[3]);
      const org = stripQ(fileNameMatch[4]);
      const origSystem = fileNameMatch[6].trim();
      const timestamp = fileNameMatch[2].trim();
      if (origSystem) props['Originating System'] = origSystem;
      if (author) props['Author'] = author;
      if (org) props['Organization'] = org;
      if (timestamp) props['Timestamp'] = timestamp;
    }
    const schemaMatch = /FILE_SCHEMA\s*\(\s*\(\s*'([^']*)'/i.exec(head);
    if (schemaMatch?.[1]) props['Schema'] = schemaMatch[1].trim();
  } catch {
    /* 非标准头忽略 */
  }
  return props;
}

function convert(res: OcctResult, fileName: string, headerProps?: Record<string, string>): ModelDoc {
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
    const edges = findBrepEdges(positions, indices, normals, faces);
    const extra = { tangentEdges: edges.tangent, sharpEdges: edges.sharp };
    if (!faces.some((f) => f.color)) {
      return { positions, normals, indices, ...extra, groups: [{ start: 0, count: indices.length, material: base }] };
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
    return { positions, normals, indices, ...extra, groups };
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
  if (headerProps && Object.keys(headerProps).length) {
    root.props = { ...headerProps, ...root.props };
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
    const headerProps = format === 'step' ? extractStepHeaderProps(data) : undefined;
    const res =
      format === 'step'
        ? occt.ReadStepFile(data, params)
        : format === 'iges'
          ? occt.ReadIgesFile(data, params)
          : occt.ReadBrepFile(data, params);
    if (!res.success) throw new Error('OpenCASCADE could not read this file');
    if (!res.meshes.length) throw new Error('The file contains no solid or surface geometry (wireframe-only CAD files are not supported by OpenCASCADE triangulator)');

    post({ type: 'progress', progress: { stage: 'building' } });
    const doc = convert(res, fileName, headerProps);
    post({ type: 'result', doc }, transferables(doc));
  } catch (err) {
    post({ type: 'error', message: err instanceof Error ? err.message : String(err) });
  }
};
