/// <reference lib="webworker" />
/**
 * IFC (BIM) 解析 Worker，基于 web-ifc (WASM，单线程运行在独立 Worker 内)。
 * 按空间层级（建筑/楼层）或构件类型组织模型树，保留构件属性与实例化几何复用。
 */
import * as WebIFC from 'web-ifc';
import wasmUrl from 'web-ifc/web-ifc.wasm?url';
import type { DocMaterial, DocMesh, DocNode, ModelDoc } from './doc';
import { transferables } from './transfer';
import type { WorkerMessage } from './workerClient';

interface Request {
  buffer: ArrayBuffer;
  fileName: string;
}

const DEFAULT_COLOR: [number, number, number] = [0.78, 0.8, 0.84];
const post = (msg: WorkerMessage, transfer: Transferable[] = []) => self.postMessage(msg, transfer);

function readIfcString(field: unknown): string {
  if (!field) return '';
  if (typeof field === 'string') return field.trim();
  if (typeof field === 'object' && 'value' in field && typeof (field as { value: unknown }).value === 'string') {
    return (field as { value: string }).value.trim();
  }
  return '';
}

function readRefId(field: unknown): number | null {
  if (typeof field === 'number') return field;
  if (field && typeof field === 'object' && 'value' in field && typeof (field as { value: unknown }).value === 'number') {
    return (field as { value: number }).value;
  }
  return null;
}

self.onmessage = async (e: MessageEvent<Request>) => {
  const { buffer, fileName } = e.data;
  const api = new WebIFC.IfcAPI();
  let modelID = -1;
  try {
    post({ type: 'progress', progress: { stage: 'engine' } });
    await api.Init(() => wasmUrl, true);

    post({ type: 'progress', progress: { stage: 'parsing' } });
    modelID = api.OpenModel(new Uint8Array(buffer), {
      COORDINATE_TO_ORIGIN: true,
      CIRCLE_SEGMENTS: 16,
    });

    const materials: DocMaterial[] = [];
    const materialIndex = new Map<string, number>();
    const materialFor = (r: number, g: number, b: number, a: number, hasColor: boolean): number => {
      const color: [number, number, number] = hasColor ? [r, g, b] : DEFAULT_COLOR;
      const opacity = hasColor ? Math.max(0.05, Math.min(1, a)) : 1;
      const key = `${color[0].toFixed(3)},${color[1].toFixed(3)},${color[2].toFixed(3)},${opacity.toFixed(3)}`;
      let idx = materialIndex.get(key);
      if (idx === undefined) {
        idx = materials.length;
        materials.push({ color, opacity, doubleSided: true });
        materialIndex.set(key, idx);
      }
      return idx;
    };

    const meshes: DocMesh[] = [];
    // 按 (geometryExpressID, materialIdx) 缓存，复用相同构件（门、窗、柱等）的几何体
    const geomCache = new Map<string, number>();
    const elementNodes = new Map<number, DocNode>();
    const elementTypeNames = new Map<number, string>();
    let lastProgress = 0;

    api.StreamAllMeshes(
      modelID,
      (flatMesh, index, total) => {
        const now = Date.now();
        if (total > 0 && now - lastProgress > 80) {
          lastProgress = now;
          post({ type: 'progress', progress: { stage: 'parsing', ratio: index / total } });
        }
        const expressID = flatMesh.expressID;
        const geoms = flatMesh.geometries;
        const geomCount = geoms.size();
        if (geomCount === 0) {
          flatMesh.delete?.();
          return;
        }

        const subNodes: DocNode[] = [];
        for (let i = 0; i < geomCount; i++) {
          const placed = geoms.get(i);
          if (placed.geomType !== WebIFC.GEOM_TRIANGLES) continue;
          const matIdx = materialFor(placed.color.x, placed.color.y, placed.color.z, placed.color.w, placed.hasColor);
          const cacheKey = `${placed.geometryExpressID}:${matIdx}`;
          let meshIdx = geomCache.get(cacheKey);
          if (meshIdx === undefined) {
            const geom = api.GetGeometry(modelID, placed.geometryExpressID);
            const verts = api.GetVertexArray(geom.GetVertexData(), geom.GetVertexDataSize());
            const idxView = api.GetIndexArray(geom.GetIndexData(), geom.GetIndexDataSize());
            const vCount = verts.length / 6;
            if (vCount >= 3 && idxView.length >= 3) {
              const positions = new Float32Array(vCount * 3);
              const normals = new Float32Array(vCount * 3);
              for (let v = 0; v < vCount; v++) {
                positions[v * 3] = verts[v * 6];
                positions[v * 3 + 1] = verts[v * 6 + 1];
                positions[v * 3 + 2] = verts[v * 6 + 2];
                normals[v * 3] = verts[v * 6 + 3];
                normals[v * 3 + 1] = verts[v * 6 + 4];
                normals[v * 3 + 2] = verts[v * 6 + 5];
              }
              const indices = Uint32Array.from(idxView);
              meshIdx = meshes.length;
              meshes.push({
                positions,
                normals,
                indices,
                groups: [{ start: 0, count: indices.length, material: matIdx }],
              });
              geomCache.set(cacheKey, meshIdx);
            }
            geom.delete?.();
          }
          if (meshIdx !== undefined) {
            subNodes.push({
              name: '',
              matrix: Array.from(placed.flatTransformation),
              meshes: [meshIdx],
              children: [],
              part: true,
            });
          }
        }
        flatMesh.delete?.();

        if (!subNodes.length) return;

        let name = '';
        let typeName = 'IFC Element';
        const props: Record<string, string> = {};
        try {
          const line = api.GetLine(modelID, expressID, false);
          if (line) {
            typeName = api.GetNameFromTypeCode(line.type) || typeName;
            name = readIfcString(line.Name) || readIfcString(line.LongName);
            props['IFC Type'] = typeName;
            const globalId = readIfcString(line.GlobalId);
            if (globalId) props['GlobalId'] = globalId;
            const tag = readIfcString(line.Tag);
            if (tag) props['Tag'] = tag;
            const objType = readIfcString(line.ObjectType);
            if (objType) props['ObjectType'] = objType;
            const desc = readIfcString(line.Description);
            if (desc) props['Description'] = desc;
          }
        } catch {
          /* 属性读取失败不影响几何展示 */
        }

        const label = name || `${typeName} #${expressID}`;
        elementTypeNames.set(expressID, typeName);
        if (subNodes.length === 1) {
          subNodes[0].name = label;
          subNodes[0].props = props;
          elementNodes.set(expressID, subNodes[0]);
        } else {
          subNodes.forEach((n, k) => {
            n.name = `${label} #${k + 1}`;
          });
          elementNodes.set(expressID, {
            name: label,
            meshes: [],
            children: subNodes,
            props,
          });
        }
      },
      true,
    );

    if (!meshes.length) throw new Error('IFC file contains no 3D geometry');

    // 读取空间包含关系（楼层/建筑 -> 构件）构建清晰模型树
    const parentOf = new Map<number, number>();
    const spatialLabel = new Map<number, string>();
    const readSpatialName = (id: number): string => {
      const hit = spatialLabel.get(id);
      if (hit !== undefined) return hit;
      let label = `Structure #${id}`;
      try {
        const line = api.GetLine(modelID, id, false);
        if (line) {
          const t = api.GetNameFromTypeCode(line.type) || '';
          const n = readIfcString(line.Name) || readIfcString(line.LongName);
          label = n ? (t ? `${n} (${t.replace(/^IFC/i, '')})` : n) : t || label;
        }
      } catch {
        /* ignore */
      }
      spatialLabel.set(id, label);
      return label;
    };

    try {
      const relContains = api.GetLineIDsWithType(modelID, WebIFC.IFCRELCONTAINEDINSPATIALSTRUCTURE);
      for (let i = 0; i < relContains.size(); i++) {
        const rel = api.GetLine(modelID, relContains.get(i), false);
        const containerId = readRefId(rel?.RelatingStructure);
        const related = rel?.RelatedElements as unknown[] | undefined;
        if (containerId !== null && Array.isArray(related)) {
          for (const item of related) {
            const cid = readRefId(item);
            if (cid !== null) parentOf.set(cid, containerId);
          }
        }
      }
      const relAggs = api.GetLineIDsWithType(modelID, WebIFC.IFCRELAGGREGATES);
      for (let i = 0; i < relAggs.size(); i++) {
        const rel = api.GetLine(modelID, relAggs.get(i), false);
        const ownerId = readRefId(rel?.RelatingObject);
        const parts = rel?.RelatedObjects as unknown[] | undefined;
        if (ownerId !== null && Array.isArray(parts)) {
          for (const item of parts) {
            const cid = readRefId(item);
            if (cid !== null && !parentOf.has(cid)) parentOf.set(cid, ownerId);
          }
        }
      }
    } catch {
      /* 忽略不完整的空间关系 */
    }

    // 组装树：优先挂到所属空间容器（如某楼层），同一空间下按 IFC 构件类型再分组，方便浏览
    const spatialContainers = new Map<number, DocNode>();
    const getSpatialNode = (id: number): DocNode => {
      let node = spatialContainers.get(id);
      if (!node) {
        node = { name: readSpatialName(id), meshes: [], children: [] };
        spatialContainers.set(id, node);
      }
      return node;
    };

    const groupedByContainer = new Map<number, Map<string, DocNode[]>>();
    const uncontainedByType = new Map<string, DocNode[]>();

    for (const [eid, node] of elementNodes) {
      let container = parentOf.get(eid);
      // 向上跳过非空间父元素（如楼梯子构件）直到找到第一个空间节点
      let hops = 0;
      while (container !== undefined && elementNodes.has(container) && hops++ < 6) {
        container = parentOf.get(container);
      }
      const typeName = elementTypeNames.get(eid) ?? 'IFC';
      if (container !== undefined) {
        let byType = groupedByContainer.get(container);
        if (!byType) {
          byType = new Map();
          groupedByContainer.set(container, byType);
        }
        const list = byType.get(typeName) ?? [];
        list.push(node);
        byType.set(typeName, list);
      } else {
        const list = uncontainedByType.get(typeName) ?? [];
        list.push(node);
        uncontainedByType.set(typeName, list);
      }
    }

    const attachTyped = (target: DocNode[], byType: Map<string, DocNode[]>) => {
      for (const [typeName, items] of byType) {
        if (items.length === 1) target.push(items[0]);
        else target.push({ name: typeName, meshes: [], children: items });
      }
    };

    for (const [cid, byType] of groupedByContainer) {
      const sNode = getSpatialNode(cid);
      attachTyped(sNode.children, byType);
      // 把祖先空间容器也建出来
      let cur = cid;
      let hops = 0;
      while (parentOf.has(cur) && hops++ < 8) {
        const p = parentOf.get(cur)!;
        const pNode = getSpatialNode(p);
        if (!pNode.children.includes(getSpatialNode(cur))) pNode.children.push(getSpatialNode(cur));
        cur = p;
      }
    }

    const rootChildren: DocNode[] = [];
    for (const [cid, sNode] of spatialContainers) {
      if (!parentOf.has(cid) || !spatialContainers.has(parentOf.get(cid)!)) {
        rootChildren.push(sNode);
      }
    }
    attachTyped(rootChildren, uncontainedByType);

    let root: DocNode = { name: fileName, meshes: [], children: rootChildren };
    while (root.children.length === 1 && !root.children[0].part && root.children[0].meshes.length === 0) {
      root = { ...root.children[0], name: root.children[0].name || fileName };
    }

    const doc: ModelDoc = {
      root,
      meshes,
      materials,
      textures: [],
      unit: 'm',
      upAxis: 'Y',
      warnings: [],
    };

    post({ type: 'progress', progress: { stage: 'building' } });
    post({ type: 'result', doc }, transferables(doc));
  } catch (err) {
    post({ type: 'error', message: err instanceof Error ? err.message : String(err) });
  } finally {
    if (modelID >= 0) {
      try {
        api.CloseModel(modelID);
      } catch {
        /* ignore */
      }
    }
  }
};
