/// <reference lib="webworker" />
/**
 * Rhino (.3dm) 解析 Worker，基于官方开源 rhino3dm v9 (OpenNURBS WASM，MIT 协议)。
 * 支持 Mesh / Brep(渲染网格 + 线框兜底) / Extrusion / SubD / PointCloud / Curve / 图块实例 / 图层 / 命名视图。
 */
import rhino3dm from 'rhino3dm';
import wasmUrl from 'rhino3dm/rhino3dm.wasm?url';
import type { DocLines, DocMaterial, DocMesh, DocNode, DocPoints, ModelDoc } from './doc';
import { transferables } from './transfer';
import type { LengthUnit, SceneCamera } from './types';
import type { WorkerMessage } from './workerClient';

interface Request {
  buffer: ArrayBuffer;
  fileName: string;
}

const DEFAULT_COLOR: [number, number, number] = [0.76, 0.78, 0.82];
const post = (msg: WorkerMessage, transfer: Transferable[] = []) => self.postMessage(msg, transfer);

/** 兼容 rhino3dm v8 (方法调用) 与 v9 (属性访问) 的表读取辅助 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function readTable(obj: any, key: string): any {
  const val = obj?.[key];
  return typeof val === 'function' ? val.call(obj) : val;
}

/** 兼容 rhino3dm v9 迭代器与 v8 count/get 遍历 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function forEachTable(tbl: any, fn: (item: any, index: number) => void): void {
  if (!tbl) return;
  if (typeof tbl[Symbol.iterator] === 'function') {
    let i = 0;
    for (const item of tbl) {
      if (item) fn(item, i);
      i++;
    }
    return;
  }
  const count = Number(tbl.count ?? 0);
  if (typeof tbl.get === 'function') {
    for (let i = 0; i < count; i++) {
      const item = tbl.get(i);
      if (item) fn(item, i);
    }
  }
}

/** 兼容 rhino3dm v9 {X,Y,Z} 与 v8 [x,y,z] 坐标对象 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function readVec3(pt: any): [number, number, number] | null {
  if (!pt) return null;
  let x: number, y: number, z: number;
  if (Array.isArray(pt) && pt.length >= 3) {
    [x, y, z] = pt;
  } else if (typeof pt.X === 'number' && typeof pt.Y === 'number' && typeof pt.Z === 'number') {
    x = pt.X;
    y = pt.Y;
    z = pt.Z;
  } else if (typeof pt.x === 'number' && typeof pt.y === 'number' && typeof pt.z === 'number') {
    x = pt.x;
    y = pt.y;
    z = pt.z;
  } else {
    return null;
  }
  // 过滤 RhinoMath.UnsetValue (-1.234321e+308) 或 NaN/Infinity
  if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) return null;
  if (Math.abs(x) > 1e100 || Math.abs(y) > 1e100 || Math.abs(z) > 1e100) return null;
  return [x, y, z];
}

/** 兼容 rhino3dm v9 {T0,T1} 与 v8 [t0,t1] 区间对象 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function readDomain(dom: any): [number, number] | null {
  if (!dom) return null;
  const t0 = Array.isArray(dom) ? dom[0] : (dom.T0 ?? dom.t0 ?? dom.min);
  const t1 = Array.isArray(dom) ? dom[1] : (dom.T1 ?? dom.t1 ?? dom.max);
  if (typeof t0 !== 'number' || typeof t1 !== 'number' || !Number.isFinite(t0) || !Number.isFinite(t1) || t1 <= t0) return null;
  return [t0, t1];
}

function mapUnit(unitVal: unknown): LengthUnit {
  const name =
    typeof unitVal === 'string'
      ? unitVal.toLowerCase()
      : typeof unitVal === 'object' && unitVal && 'name' in unitVal
        ? String((unitVal as { name: string }).name).toLowerCase()
        : '';
  const value =
    typeof unitVal === 'number'
      ? unitVal
      : typeof unitVal === 'object' && unitVal && 'value' in unitVal
        ? Number((unitVal as { value: number }).value)
        : -1;
  if (name.includes('millimeter') || value === 2) return 'mm';
  if (name.includes('centimeter') || value === 3) return 'cm';
  if (name.includes('meter') || value === 4) return 'm';
  if (name.includes('inch') || value === 8) return 'inch';
  return 'mm';
}

function rgbFromRhinoColor(c: { r: number; g: number; b: number } | undefined | null): [number, number, number] {
  if (!c) return DEFAULT_COLOR;
  const r = Math.min(1, Math.max(0, c.r / 255));
  const g = Math.min(1, Math.max(0, c.g / 255));
  const b = Math.min(1, Math.max(0, c.b / 255));
  return [r, g, b];
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function extractRhinoMesh(mesh: any, materialIdx: number): DocMesh | null {
  try {
    if (typeof mesh.toThreejsBuffers === 'function') {
      const b = mesh.toThreejsBuffers(false);
      if (!b?.position || b.position.length < 9) return null;
      const positions = b.position instanceof Float32Array ? b.position.slice() : Float32Array.from(b.position);
      const normals = b.normal ? (b.normal instanceof Float32Array ? b.normal.slice() : Float32Array.from(b.normal)) : undefined;
      const uvs = b.uv ? (b.uv instanceof Float32Array ? b.uv.slice() : Float32Array.from(b.uv)) : undefined;
      const colors = b.color ? (b.color instanceof Float32Array ? b.color.slice() : Float32Array.from(b.color)) : undefined;
      const indices = b.index ? (b.index instanceof Uint32Array ? b.index.slice() : Uint32Array.from(b.index)) : undefined;
      const count = indices ? indices.length : positions.length / 3;
      if (count < 3) return null;
      return { positions, normals, uvs, colors, indices, groups: [{ start: 0, count, material: materialIdx }] };
    }
    const json = mesh.toThreejsJSON?.();
    const attrs = json?.data?.attributes;
    const posArr = attrs?.position?.array;
    if (!posArr || posArr.length < 9) return null;
    const positions = Float32Array.from(posArr);
    const normals = attrs.normal?.array?.length === positions.length ? Float32Array.from(attrs.normal.array) : undefined;
    const uvs = attrs.uv?.array?.length ? Float32Array.from(attrs.uv.array) : undefined;
    const colors = attrs.color?.array?.length === positions.length ? Float32Array.from(attrs.color.array) : undefined;
    const idxArr = json.data.index?.array;
    const indices = idxArr?.length ? Uint32Array.from(idxArr) : undefined;
    const count = indices ? indices.length : positions.length / 3;
    if (count < 3) return null;
    return { positions, normals, uvs, colors, indices, groups: [{ start: 0, count, material: materialIdx }] };
  } catch {
    return null;
  }
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function extractRhinoPointCloud(pc: any, fallbackColor: [number, number, number]): DocPoints | null {
  try {
    if (typeof pc.toThreejsBuffers === 'function') {
      const b = pc.toThreejsBuffers(false);
      if (!b?.position || b.position.length < 3) return null;
      const positions = b.position instanceof Float32Array ? b.position.slice() : Float32Array.from(b.position);
      const colors = b.color && b.color.length === positions.length
        ? (b.color instanceof Float32Array ? b.color.slice() : Float32Array.from(b.color))
        : undefined;
      return { positions, colors, color: colors ? undefined : fallbackColor, size: 2.5 };
    }
    const json = pc.toThreejsJSON?.();
    const posArr = json?.data?.attributes?.position?.array;
    if (!posArr || posArr.length < 3) return null;
    const colArr = json.data.attributes.color?.array;
    return {
      positions: Float32Array.from(posArr),
      colors: colArr?.length === posArr.length ? Float32Array.from(colArr) : undefined,
      color: colArr?.length === posArr.length ? undefined : fallbackColor,
      size: 2.5,
    };
  } catch {
    return null;
  }
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function sampleCurveSegments(curve: any, out: number[], segments = 48): void {
  try {
    const dom = readDomain(curve.domain);
    if (!dom) return;
    const [t0, t1] = dom;
    const n = curve.isLinear?.() ? 1 : segments;
    let prev = readVec3(curve.pointAt(t0));
    if (!prev) return;
    for (let i = 1; i <= n; i++) {
      const t = t0 + ((t1 - t0) * i) / n;
      const cur = readVec3(curve.pointAt(t));
      if (!cur) continue;
      out.push(prev[0], prev[1], prev[2], cur[0], cur[1], cur[2]);
      prev = cur;
    }
  } catch {
    /* 跳过无法采样的曲线 */
  }
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function extractViews(doc: any): SceneCamera[] {
  const out: SceneCamera[] = [];
  const seen = new Set<string>();
  for (const tableKey of ['namedViews', 'views']) {
    const tbl = readTable(doc, tableKey);
    forEachTable(tbl, (view) => {
      try {
        const name = (view.name || '').trim() || `View ${out.length + 1}`;
        const vp = readTable(view, 'viewport');
        if (!vp) return;
        const loc = readVec3(vp.cameraLocation);
        const dir = readVec3(vp.cameraDirection);
        const up = readVec3(vp.cameraUp);
        const targetPt = readVec3(vp.targetPoint);
        if (!loc) return;
        if (Math.hypot(loc[0], loc[1], loc[2]) < 1e-9 && (!dir || Math.hypot(dir[0], dir[1], dir[2]) < 1e-9)) return;
        const key = `${name}:${loc.map((v) => v.toFixed(2)).join(',')}`;
        if (seen.has(key)) return;
        seen.add(key);

        let target: [number, number, number];
        if (targetPt && Math.hypot(targetPt[0] - loc[0], targetPt[1] - loc[1], targetPt[2] - loc[2]) > 1e-6) {
          target = targetPt;
        } else if (dir && Math.hypot(dir[0], dir[1], dir[2]) > 1e-6) {
          target = [loc[0] + dir[0] * 100, loc[1] + dir[1] * 100, loc[2] + dir[2] * 100];
        } else {
          target = [0, 0, 0];
        }
        const parallel = !!vp.isParallelProjection;
        const lens = Number(vp.camera35mmLensLength);
        const fov = Number.isFinite(lens) && lens >= 5 && lens <= 500 ? (2 * Math.atan(12 / lens) * 180) / Math.PI : 40;
        const frustumH =
          typeof vp.frustumTop === 'number' && typeof vp.frustumBottom === 'number'
            ? Math.abs(vp.frustumTop - vp.frustumBottom)
            : undefined;
        out.push({
          name,
          position: loc,
          target,
          up: up ?? undefined,
          projection: parallel ? 'orthographic' : 'perspective',
          fov: parallel ? undefined : fov,
          orthoHeight: parallel && frustumH && frustumH > 1e-6 && frustumH < 1e100 ? frustumH : undefined,
        });
      } finally {
        view.delete?.();
      }
    });
  }
  return out;
}

self.onmessage = async (e: MessageEvent<Request>) => {
  const { buffer, fileName } = e.data;
  try {
    post({ type: 'progress', progress: { stage: 'engine' } });
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const rhino: any = await rhino3dm({ locateFile: () => wasmUrl });

    post({ type: 'progress', progress: { stage: 'parsing' } });
    const doc = rhino.File3dm.fromByteArray(new Uint8Array(buffer));
    if (!doc) throw new Error('Could not parse Rhino 3DM file');

    try {
      const settings = readTable(doc, 'settings');
      const unit = mapUnit(settings?.modelUnitSystem);

      // 读取图层
      interface LayerInfo {
        index: number;
        id: string;
        parentId: string;
        name: string;
        visible: boolean;
        color: [number, number, number];
        node: DocNode;
      }
      const layers: LayerInfo[] = [];
      const layerById = new Map<string, LayerInfo>();
      forEachTable(readTable(doc, 'layers'), (l, i) => {
        try {
          const rawC = rgbFromRhinoColor(l.color);
          // Rhino 默认图层颜色为纯黑 (0,0,0) 时给一个舒服的浅灰默认色，避免实体渲染成全黑
          const isDefaultBlack = rawC[0] === 0 && rawC[1] === 0 && rawC[2] === 0;
          const color: [number, number, number] = isDefaultBlack ? DEFAULT_COLOR : rawC;
          const info: LayerInfo = {
            index: i,
            id: String(l.id ?? i),
            parentId: String(l.parentLayerId ?? ''),
            name: (l.name || '').trim() || `Layer ${i}`,
            visible: l.visible !== false,
            color,
            node: { name: (l.name || '').trim() || `Layer ${i}`, meshes: [], children: [], hidden: l.visible === false },
          };
          layers.push(info);
          layerById.set(info.id, info);
        } finally {
          l.delete?.();
        }
      });

      // 读取材质
      const materials: DocMaterial[] = [];
      const rhinoMatToDoc = new Map<number, number>();
      forEachTable(readTable(doc, 'materials'), (m, i) => {
        try {
          const c = rgbFromRhinoColor(m.diffuseColor);
          const transparency = typeof m.transparency === 'number' ? m.transparency : 0;
          const idx = materials.length;
          materials.push({
            name: (m.name || '').trim() || undefined,
            color: c,
            opacity: Math.max(0.05, Math.min(1, 1 - transparency)),
            doubleSided: true,
            roughness: typeof m.shine === 'number' && m.shine > 0 ? Math.max(0.08, Math.min(1, 1 - m.shine / 255)) : 0.55,
            metalness: typeof m.reflectivity === 'number' ? Math.min(1, Math.max(0, m.reflectivity * 0.5)) : 0.05,
          });
          rhinoMatToDoc.set(i, idx);
        } finally {
          m.delete?.();
        }
      });

      const colorMatCache = new Map<string, number>();
      const materialForColor = (c: [number, number, number], vc = false): number => {
        const key = `${vc ? 'vc:' : ''}${c.map((v) => v.toFixed(3)).join(',')}`;
        let idx = colorMatCache.get(key);
        if (idx === undefined) {
          idx = materials.length;
          materials.push({ color: vc ? [1, 1, 1] : c, opacity: 1, doubleSided: true, vertexColors: vc });
          colorMatCache.set(key, idx);
        }
        return idx;
      };

      const meshes: DocMesh[] = [];
      const lines: DocLines[] = [];
      const points: DocPoints[] = [];
      let missingRenderMeshCount = 0;

      // 记录图块定义包含的对象 ID
      const idefObjectIds = new Map<string, { name: string; ids: string[] }>();
      const memberIdSet = new Set<string>();
      forEachTable(readTable(doc, 'instanceDefinitions'), (idef, i) => {
        try {
          const id = String(idef.id ?? '');
          const ids: string[] = Array.from(idef.getObjectIds?.() ?? []).map(String);
          idefObjectIds.set(id, { name: (idef.name || '').trim() || `Block ${i + 1}`, ids });
          for (const oid of ids) memberIdSet.add(oid);
        } finally {
          idef.delete?.();
        }
      });

      // 遍历模型对象
      const objTable = readTable(doc, 'objects');
      const objCount = Number(objTable?.count ?? 0);
      const nodeByObjectId = new Map<string, DocNode>();
      const pendingRefs: { parentLayerIndex: number; name: string; idefId: string; matrix: number[]; hidden: boolean }[] = [];
      const topLevelEntries: { layerIndex: number; node: DocNode }[] = [];

      forEachTable(objTable, (obj, i) => {
        if (i % 100 === 0 && objCount > 0) {
          post({ type: 'progress', progress: { stage: 'parsing', ratio: i / objCount } });
        }
        try {
          const geom = typeof obj.geometry === 'function' ? obj.geometry() : obj.geometry;
          const attr = typeof obj.attributes === 'function' ? obj.attributes() : obj.attributes;
          if (!geom || !attr) return;
          const objId = String(attr.objectId ?? attr.id ?? i);
          const layerIdx = typeof attr.layerIndex === 'number' ? attr.layerIndex : -1;
          const objName = (attr.name || '').trim();
          const hidden = attr.visible === false;
          const rawDraw = attr.drawColor?.(doc);
          const isBlackDraw = rawDraw && rawDraw.r === 0 && rawDraw.g === 0 && rawDraw.b === 0;
          const drawColor: [number, number, number] = isBlackDraw
            ? (layers[layerIdx]?.color ?? DEFAULT_COLOR)
            : rgbFromRhinoColor(rawDraw ?? layers[layerIdx]?.color);
          const matIdx =
            typeof attr.materialIndex === 'number' && rhinoMatToDoc.has(attr.materialIndex)
              ? rhinoMatToDoc.get(attr.materialIndex)!
              : materialForColor(drawColor);
          const props: Record<string, string> = {};
          if (layers[layerIdx]) props['@layer'] = layers[layerIdx].name;

          const ot = geom.objectType;
          const OT = rhino.ObjectType;

          if (ot === OT.InstanceReference) {
            const idefId = String(geom.parentIdefId ?? '');
            const xform = geom.xform;
            const matrix = xform?.toFloatArray ? Array.from(xform.toFloatArray(false) as ArrayLike<number>) : undefined;
            if (idefId && matrix && matrix.length === 16) {
              pendingRefs.push({ parentLayerIndex: layerIdx, name: objName, idefId, matrix, hidden });
            }
            return;
          }

          let builtNode: DocNode | null = null;

          if (ot === OT.Mesh) {
            const dm = extractRhinoMesh(geom, matIdx);
            if (dm) {
              if (dm.colors) dm.groups[0].material = materialForColor(drawColor, true);
              const mi = meshes.length;
              meshes.push(dm);
              builtNode = { name: objName, nameKey: objName ? undefined : 'tree.unnamedPart', meshes: [mi], children: [], part: true, hidden, props };
            }
          } else if (ot === OT.Brep) {
            const faces = readTable(geom, 'faces');
            const merged = new rhino.Mesh();
            let gotMesh = false;
            forEachTable(faces, (f) => {
              try {
                const m = f?.getMesh?.(rhino.MeshType.Render) ?? f?.getMesh?.(rhino.MeshType.Any);
                if (m) {
                  merged.append(m);
                  gotMesh = true;
                  m.delete?.();
                }
              } finally {
                f?.delete?.();
              }
            });
            if (gotMesh) {
              merged.compact?.();
              const dm = extractRhinoMesh(merged, matIdx);
              if (dm) {
                const mi = meshes.length;
                meshes.push(dm);
                builtNode = { name: objName, nameKey: objName ? undefined : 'tree.unnamedPart', meshes: [mi], children: [], part: true, hidden, props };
              }
            } else {
              missingRenderMeshCount++;
              const edges = readTable(geom, 'edges');
              const segs: number[] = [];
              forEachTable(edges, (edge) => {
                try {
                  sampleCurveSegments(edge, segs, 24);
                } finally {
                  edge?.delete?.();
                }
              });
              if (segs.length >= 6) {
                const li = lines.length;
                lines.push({ positions: Float32Array.from(segs), auto: true });
                builtNode = { name: objName, nameKey: objName ? undefined : 'tree.unnamedPart', meshes: [], lines: [li], children: [], part: true, hidden, props };
              }
            }
            merged.delete?.();
          } else if (ot === OT.Extrusion) {
            const m = geom.getMesh?.(rhino.MeshType.Render) ?? geom.getMesh?.(rhino.MeshType.Any);
            if (m) {
              const dm = extractRhinoMesh(m, matIdx);
              m.delete?.();
              if (dm) {
                const mi = meshes.length;
                meshes.push(dm);
                builtNode = { name: objName, nameKey: objName ? undefined : 'tree.unnamedPart', meshes: [mi], children: [], part: true, hidden, props };
              }
            } else {
              missingRenderMeshCount++;
            }
          } else if (ot === OT.SubD) {
            try {
              geom.subdivide?.(2);
              const m = rhino.Mesh.createFromSubDControlNet?.(geom, false) ?? geom.getMesh?.(rhino.MeshType.Any);
              if (m) {
                const dm = extractRhinoMesh(m, matIdx);
                m.delete?.();
                if (dm) {
                  const mi = meshes.length;
                  meshes.push(dm);
                  builtNode = { name: objName, nameKey: objName ? undefined : 'tree.unnamedPart', meshes: [mi], children: [], part: true, hidden, props };
                }
              }
            } catch {
              /* 忽略无法细分的 SubD */
            }
          } else if (ot === OT.PointSet) {
            const pt = extractRhinoPointCloud(geom, drawColor);
            if (pt) {
              const pi = points.length;
              points.push(pt);
              builtNode = { name: objName, nameKey: objName ? undefined : 'tree.unnamedPart', meshes: [], points: [pi], children: [], part: true, hidden, props };
            }
          } else if (ot === OT.Curve) {
            const segs: number[] = [];
            sampleCurveSegments(geom, segs, 64);
            if (segs.length >= 6) {
              const li = lines.length;
              lines.push({ positions: Float32Array.from(segs), auto: true });
              builtNode = { name: objName, nameKey: objName ? undefined : 'tree.unnamedPart', meshes: [], lines: [li], children: [], part: true, hidden, props };
            }
          }

          if (builtNode) {
            nodeByObjectId.set(objId, builtNode);
            if (!memberIdSet.has(objId)) {
              topLevelEntries.push({ layerIndex: layerIdx, node: builtNode });
            }
          }
        } finally {
          obj.delete?.();
        }
      });

      // 实例化图块引用
      const cloneNode = (n: DocNode): DocNode => ({
        ...n,
        meshes: [...n.meshes],
        lines: n.lines ? [...n.lines] : undefined,
        points: n.points ? [...n.points] : undefined,
        children: n.children.map(cloneNode),
      });

      for (const ref of pendingRefs) {
        const idef = idefObjectIds.get(ref.idefId);
        if (!idef) continue;
        const memberNodes = idef.ids.map((id) => nodeByObjectId.get(id)).filter((n): n is DocNode => !!n).map(cloneNode);
        if (!memberNodes.length) continue;
        const groupNode: DocNode = {
          name: ref.name || idef.name,
          matrix: ref.matrix,
          meshes: [],
          children: memberNodes,
          hidden: ref.hidden,
        };
        topLevelEntries.push({ layerIndex: ref.parentLayerIndex, node: groupNode });
      }

      if (!meshes.length && !lines.length && !points.length) {
        throw new Error(
          missingRenderMeshCount > 0
            ? 'This Rhino 3DM file contains NURBS/Brep objects without saved render meshes. Save the file in Shaded mode in Rhino to embed render meshes.'
            : 'Rhino 3DM file contains no displayable geometry',
        );
      }

      // 按图层组织模型树
      const looseChildren: DocNode[] = [];
      for (const { layerIndex, node } of topLevelEntries) {
        if (layerIndex >= 0 && layers[layerIndex]) {
          layers[layerIndex].node.children.push(node);
        } else {
          looseChildren.push(node);
        }
      }

      const rootChildren: DocNode[] = [...looseChildren];
      for (const l of layers) {
        const parent = l.parentId ? layerById.get(l.parentId) : undefined;
        if (parent && parent !== l) {
          parent.node.children.push(l.node);
        } else {
          rootChildren.push(l.node);
        }
      }

      const pruneEmpty = (nodes: DocNode[]): DocNode[] =>
        nodes
          .map((n) => ({ ...n, children: pruneEmpty(n.children) }))
          .filter((n) => n.meshes.length > 0 || (n.lines?.length ?? 0) > 0 || (n.points?.length ?? 0) > 0 || n.children.length > 0);

      const cleanedChildren = pruneEmpty(rootChildren);
      const cameras = extractViews(doc);
      const warnings: ModelDoc['warnings'] = [];
      if (missingRenderMeshCount > 0) {
        warnings.push({ key: 'warn.rhinoNoRenderMesh', params: { count: missingRenderMeshCount } });
      }

      const modelDoc: ModelDoc = {
        root: { name: fileName, meshes: [], children: cleanedChildren },
        meshes,
        lines: lines.length ? lines : undefined,
        points: points.length ? points : undefined,
        materials,
        textures: [],
        unit,
        upAxis: 'Z',
        cameras: cameras.length ? cameras : undefined,
        pointCloud: meshes.length === 0 && lines.length === 0 && points.length > 0 ? true : undefined,
        warnings,
      };

      post({ type: 'progress', progress: { stage: 'building' } });
      post({ type: 'result', doc: modelDoc }, transferables(modelDoc));
    } finally {
      doc.delete?.();
    }
  } catch (err) {
    post({ type: 'error', message: err instanceof Error ? err.message : String(err) });
  }
};
