/// <reference lib="webworker" />
/**
 * 网格与点云解析 Worker：STL / PLY / PCD / XYZ / PTS / 无外部贴图的 OBJ(+MTL)。
 * 在后台线程完成大文件几何解析，避免主线程卡顿，且支持取消加载时立即 terminate。
 */
import * as THREE from 'three';
import { STLLoader } from 'three/examples/jsm/loaders/STLLoader.js';
import { PLYLoader } from 'three/examples/jsm/loaders/PLYLoader.js';
import { PCDLoader } from 'three/examples/jsm/loaders/PCDLoader.js';
import { XYZLoader } from 'three/examples/jsm/loaders/XYZLoader.js';
import { OBJLoader } from 'three/examples/jsm/loaders/OBJLoader.js';
import { MTLLoader } from 'three/examples/jsm/loaders/MTLLoader.js';
import { triangulateObjPolygons } from './objTriangulate';
import type { DocLines, DocMaterial, DocMesh, DocNode, DocPoints, ModelDoc } from './doc';
import { transferables } from './transfer';
import type { WorkerMessage } from './workerClient';

interface Request {
  format: 'stl' | 'ply' | 'pcd' | 'xyz' | 'obj';
  buffer: ArrayBuffer;
  fileName: string;
  mtlBuffer?: ArrayBuffer;
}

const DEFAULT_COLOR: [number, number, number] = [0.725, 0.753, 0.8];
const DEFAULT_POINT_COLOR: [number, number, number] = [0.56, 0.64, 0.78];

const post = (msg: WorkerMessage, transfer: Transferable[] = []) => self.postMessage(msg, transfer);

function decodeTextBytes(bytes: Uint8Array): string {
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

function toFloat32Array(attr: THREE.BufferAttribute | THREE.InterleavedBufferAttribute): Float32Array {
  if (!('isInterleavedBufferAttribute' in attr && attr.isInterleavedBufferAttribute) && attr.array instanceof Float32Array && !attr.normalized) {
    return attr.array.slice();
  }
  const size = attr.itemSize;
  const out = new Float32Array(attr.count * size);
  for (let i = 0; i < attr.count; i++) {
    out[i * size] = attr.getX(i);
    if (size >= 2) out[i * size + 1] = attr.getY(i);
    if (size >= 3) out[i * size + 2] = attr.getZ(i);
  }
  return out;
}

/** 将 three.js 的线性颜色属性转回 sRGB 0..1，供 DocMesh / DocPoints 传递 */
function extractSrgbColors(attr: THREE.BufferAttribute | THREE.InterleavedBufferAttribute): Float32Array {
  const out = new Float32Array(attr.count * 3);
  const c = new THREE.Color();
  const tmp = { r: 0, g: 0, b: 0 };
  for (let i = 0; i < attr.count; i++) {
    c.setRGB(attr.getX(i), attr.getY(i), attr.getZ(i));
    c.getRGB(tmp, THREE.SRGBColorSpace);
    out[i * 3] = tmp.r;
    out[i * 3 + 1] = tmp.g;
    out[i * 3 + 2] = tmp.b;
  }
  return out;
}

function geometryToDocMesh(geometry: THREE.BufferGeometry, materialIndices: number[]): DocMesh | null {
  const posAttr = geometry.getAttribute('position');
  if (!posAttr || posAttr.count === 0) return null;
  if (!geometry.getAttribute('normal')) geometry.computeVertexNormals();
  const positions = toFloat32Array(posAttr);
  const normAttr = geometry.getAttribute('normal');
  const normals = normAttr ? toFloat32Array(normAttr) : undefined;
  const uvAttr = geometry.getAttribute('uv');
  const uvs = uvAttr ? toFloat32Array(uvAttr) : undefined;
  const colorAttr = geometry.getAttribute('color');
  const colors = colorAttr ? extractSrgbColors(colorAttr) : undefined;

  let indices: Uint32Array | undefined;
  if (geometry.index) {
    const src = geometry.index.array;
    indices = src instanceof Uint32Array ? src.slice() : Uint32Array.from(src);
  }
  const totalCount = indices ? indices.length : posAttr.count;
  const groups: DocMesh['groups'] = geometry.groups.length
    ? geometry.groups.map((g) => ({
        start: g.start,
        count: g.count,
        material: materialIndices[g.materialIndex ?? 0] ?? materialIndices[0] ?? 0,
      }))
    : [{ start: 0, count: totalCount, material: materialIndices[0] ?? 0 }];

  return { positions, normals, uvs, colors, indices, groups };
}

/** 解析 .xyz / .pts 点云（支持 XYZ、XYZRGB、带首行点数与强度列的 Leica/FARO PTS） */
function parseXyzOrPts(text: string): DocPoints {
  const lines = text.split(/\r?\n/);
  let startLine = 0;
  // PTS 文件首行通常为总点数单个整数
  while (startLine < lines.length && (!lines[startLine].trim() || lines[startLine].trim().startsWith('#'))) {
    startLine++;
  }
  if (startLine < lines.length && /^\d+$/.test(lines[startLine].trim())) {
    startLine++;
  }

  // 采样首条有效数据行判断是否包含颜色或强度
  const positions: number[] = [];
  const colors: number[] = [];
  let hasColor = false;
  let colorIs255 = false;

  const parsedRows: number[][] = [];
  for (let i = startLine; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line || line.startsWith('#') || line.startsWith('//')) continue;
    const parts = line.split(/[\s,;]+/);
    if (parts.length < 3) continue;
    const x = Number(parts[0]);
    const y = Number(parts[1]);
    const z = Number(parts[2]);
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) continue;

    if (parts.length >= 7) {
      // PTS: X Y Z Intensity R G B
      const r = Number(parts[4]);
      const g = Number(parts[5]);
      const b = Number(parts[6]);
      if (Number.isFinite(r) && Number.isFinite(g) && Number.isFinite(b)) {
        hasColor = true;
        if (r > 1 || g > 1 || b > 1) colorIs255 = true;
        parsedRows.push([x, y, z, r, g, b]);
        continue;
      }
    } else if (parts.length >= 6) {
      // XYZRGB: X Y Z R G B
      const r = Number(parts[3]);
      const g = Number(parts[4]);
      const b = Number(parts[5]);
      if (Number.isFinite(r) && Number.isFinite(g) && Number.isFinite(b)) {
        hasColor = true;
        if (r > 1 || g > 1 || b > 1) colorIs255 = true;
        parsedRows.push([x, y, z, r, g, b]);
        continue;
      }
    }
    parsedRows.push([x, y, z]);
  }

  if (parsedRows.length === 0) {
    // 回退到 Three.js XYZLoader
    const loader = new XYZLoader();
    const g = (loader.parse as unknown as (s: string) => THREE.BufferGeometry)(text);
    const pos = g.getAttribute('position');
    if (!pos || pos.count === 0) throw new Error('Point cloud contains no points');
    const col = g.getAttribute('color');
    return {
      positions: toFloat32Array(pos),
      colors: col ? extractSrgbColors(col) : undefined,
      color: col ? undefined : DEFAULT_POINT_COLOR,
      size: 2.5,
    };
  }

  for (const row of parsedRows) {
    positions.push(row[0], row[1], row[2]);
    if (hasColor) {
      if (row.length >= 6) {
        const div = colorIs255 ? 255 : 1;
        colors.push(
          Math.min(1, Math.max(0, row[3] / div)),
          Math.min(1, Math.max(0, row[4] / div)),
          Math.min(1, Math.max(0, row[5] / div)),
        );
      } else {
        colors.push(...DEFAULT_POINT_COLOR);
      }
    }
  }

  return {
    positions: Float32Array.from(positions),
    colors: hasColor ? Float32Array.from(colors) : undefined,
    color: hasColor ? undefined : DEFAULT_POINT_COLOR,
    size: 2.5,
  };
}

function parseStl(buffer: ArrayBuffer, fileName: string): ModelDoc {
  const geometry = new STLLoader().parse(buffer);
  const hasColors = !!geometry.getAttribute('color');
  const materials: DocMaterial[] = [
    {
      color: hasColors ? [1, 1, 1] : DEFAULT_COLOR,
      opacity: 1,
      doubleSided: true,
      vertexColors: hasColors,
    },
  ];
  const mesh = geometryToDocMesh(geometry, [0]);
  geometry.dispose();
  if (!mesh) throw new Error('STL file contains no geometry');
  return {
    root: { name: fileName, meshes: [0], children: [], part: true },
    meshes: [mesh],
    materials,
    textures: [],
    warnings: [],
  };
}

function parsePly(buffer: ArrayBuffer, fileName: string): ModelDoc {
  const geometry = new PLYLoader().parse(buffer);
  const posAttr = geometry.getAttribute('position');
  if (!posAttr || posAttr.count === 0) {
    geometry.dispose();
    throw new Error('PLY file contains no vertices');
  }
  if (!geometry.index) {
    // 纯点云 PLY（没有 face 索引）
    const colorAttr = geometry.getAttribute('color');
    const pt: DocPoints = {
      positions: toFloat32Array(posAttr),
      colors: colorAttr ? extractSrgbColors(colorAttr) : undefined,
      color: colorAttr ? undefined : DEFAULT_POINT_COLOR,
      size: 2.5,
    };
    geometry.dispose();
    return {
      root: { name: fileName, meshes: [], points: [0], children: [], part: true },
      meshes: [],
      points: [pt],
      materials: [],
      textures: [],
      pointCloud: true,
      warnings: [],
    };
  }
  const hasColors = !!geometry.getAttribute('color');
  const materials: DocMaterial[] = [
    {
      color: hasColors ? [1, 1, 1] : DEFAULT_COLOR,
      opacity: 1,
      doubleSided: true,
      vertexColors: hasColors,
    },
  ];
  const mesh = geometryToDocMesh(geometry, [0]);
  geometry.dispose();
  if (!mesh) throw new Error('PLY file contains no mesh geometry');
  return {
    root: { name: fileName, meshes: [0], children: [], part: true },
    meshes: [mesh],
    materials,
    textures: [],
    warnings: [],
  };
}

function parsePcd(buffer: ArrayBuffer, fileName: string): ModelDoc {
  const pts = new PCDLoader().parse(buffer);
  const posAttr = pts.geometry.getAttribute('position');
  if (!posAttr || posAttr.count === 0) {
    pts.geometry.dispose();
    throw new Error('PCD file contains no points');
  }
  const colorAttr = pts.geometry.getAttribute('color');
  const docPts: DocPoints = {
    positions: toFloat32Array(posAttr),
    colors: colorAttr ? extractSrgbColors(colorAttr) : undefined,
    color: colorAttr ? undefined : DEFAULT_POINT_COLOR,
    size: 2.5,
  };
  pts.geometry.dispose();
  (pts.material as THREE.Material).dispose();
  return {
    root: { name: fileName, meshes: [], points: [0], children: [], part: true },
    meshes: [],
    points: [docPts],
    materials: [],
    textures: [],
    pointCloud: true,
    warnings: [],
  };
}

function parseXyz(buffer: ArrayBuffer, fileName: string): ModelDoc {
  const text = decodeTextBytes(new Uint8Array(buffer));
  const docPts = parseXyzOrPts(text);
  return {
    root: { name: fileName, meshes: [], points: [0], children: [], part: true },
    meshes: [],
    points: [docPts],
    materials: [],
    textures: [],
    pointCloud: true,
    warnings: [],
  };
}

function parseObj(buffer: ArrayBuffer, fileName: string, mtlBuffer?: ArrayBuffer): ModelDoc {
  const text = triangulateObjPolygons(decodeTextBytes(new Uint8Array(buffer)));
  const loader = new OBJLoader();
  if (mtlBuffer) {
    const mtlText = decodeTextBytes(new Uint8Array(mtlBuffer));
    const materials = new MTLLoader().parse(mtlText, '');
    materials.preload();
    loader.setMaterials(materials);
  }
  const group = loader.parse(text);

  const materials: DocMaterial[] = [];
  const matMap = new Map<THREE.Material, number>();
  const tmpColor = { r: 0, g: 0, b: 0 };

  const registerMat = (m: THREE.Material, hasVertexColors: boolean): number => {
    if (!hasVertexColors) {
      const hit = matMap.get(m);
      if (hit !== undefined) return hit;
    }
    const std = m as THREE.MeshPhongMaterial;
    let color: [number, number, number] = DEFAULT_COLOR;
    if (std.color) {
      std.color.getRGB(tmpColor, THREE.SRGBColorSpace);
      color = [tmpColor.r, tmpColor.g, tmpColor.b];
    }
    const idx = materials.length;
    materials.push({
      name: m.name || undefined,
      color: hasVertexColors ? [1, 1, 1] : color,
      opacity: typeof m.opacity === 'number' ? m.opacity : 1,
      doubleSided: true,
      vertexColors: hasVertexColors,
    });
    if (!hasVertexColors) matMap.set(m, idx);
    return idx;
  };

  const meshes: DocMesh[] = [];
  const lines: DocLines[] = [];
  const points: DocPoints[] = [];
  const children: DocNode[] = [];

  for (const child of group.children) {
    const meshObj = child as THREE.Mesh;
    const lineObj = child as THREE.LineSegments;
    const ptsObj = child as THREE.Points;
    if (meshObj.isMesh) {
      const hasVc = !!meshObj.geometry.getAttribute('color');
      const mats = Array.isArray(meshObj.material) ? meshObj.material : [meshObj.material];
      const matIndices = mats.map((m) => registerMat(m, hasVc));
      const dm = geometryToDocMesh(meshObj.geometry, matIndices);
      meshObj.geometry.dispose();
      if (dm) {
        const mi = meshes.length;
        meshes.push(dm);
        children.push({
          name: meshObj.name || '',
          nameKey: meshObj.name ? undefined : 'tree.unnamedPart',
          meshes: [mi],
          children: [],
          part: true,
        });
      }
    } else if (lineObj.isLine) {
      const pos = lineObj.geometry.getAttribute('position');
      if (pos && pos.count >= 2) {
        // Line → 线段对
        const segPositions = new Float32Array((pos.count - 1) * 6);
        for (let i = 0; i < pos.count - 1; i++) {
          segPositions[i * 6] = pos.getX(i);
          segPositions[i * 6 + 1] = pos.getY(i);
          segPositions[i * 6 + 2] = pos.getZ(i);
          segPositions[i * 6 + 3] = pos.getX(i + 1);
          segPositions[i * 6 + 4] = pos.getY(i + 1);
          segPositions[i * 6 + 5] = pos.getZ(i + 1);
        }
        const li = lines.length;
        lines.push({ positions: segPositions, auto: true });
        children.push({ name: lineObj.name || '', meshes: [], lines: [li], children: [], part: true });
      }
      lineObj.geometry.dispose();
    } else if (ptsObj.isPoints) {
      const pos = ptsObj.geometry.getAttribute('position');
      if (pos && pos.count > 0) {
        const col = ptsObj.geometry.getAttribute('color');
        const pi = points.length;
        points.push({
          positions: toFloat32Array(pos),
          colors: col ? extractSrgbColors(col) : undefined,
          color: col ? undefined : DEFAULT_POINT_COLOR,
          size: 2.5,
        });
        children.push({ name: ptsObj.name || '', meshes: [], points: [pi], children: [], part: true });
      }
      ptsObj.geometry.dispose();
    }
  }

  if (!children.length) throw new Error('OBJ file contains no geometry');
  if (children.length === 1) {
    const only = children[0];
    if (!only.name) {
      only.name = fileName;
      only.nameKey = undefined;
    }
    return {
      root: only,
      meshes,
      lines: lines.length ? lines : undefined,
      points: points.length ? points : undefined,
      materials,
      textures: [],
      pointCloud: meshes.length === 0 && lines.length === 0 && points.length > 0 ? true : undefined,
      warnings: [],
    };
  }

  return {
    root: { name: fileName, meshes: [], children },
    meshes,
    lines: lines.length ? lines : undefined,
    points: points.length ? points : undefined,
    materials,
    textures: [],
    pointCloud: meshes.length === 0 && lines.length === 0 && points.length > 0 ? true : undefined,
    warnings: [],
  };
}

self.onmessage = (e: MessageEvent<Request>) => {
  const { format, buffer, fileName, mtlBuffer } = e.data;
  try {
    post({ type: 'progress', progress: { stage: 'parsing' } });
    let doc: ModelDoc;
    switch (format) {
      case 'stl':
        doc = parseStl(buffer, fileName);
        break;
      case 'ply':
        doc = parsePly(buffer, fileName);
        break;
      case 'pcd':
        doc = parsePcd(buffer, fileName);
        break;
      case 'xyz':
        doc = parseXyz(buffer, fileName);
        break;
      case 'obj':
        doc = parseObj(buffer, fileName, mtlBuffer);
        break;
    }
    post({ type: 'progress', progress: { stage: 'building' } });
    post({ type: 'result', doc }, transferables(doc));
  } catch (err) {
    post({ type: 'error', message: err instanceof Error ? err.message : String(err) });
  }
};
