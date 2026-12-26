import * as THREE from 'three';
import type { DocLines, DocMaterial, DocMesh, DocNode, DocPoints, ModelDoc } from './doc';
import type { LengthUnit, SceneCamera } from './types';

const DEFAULT_COLOR: [number, number, number] = [0.76, 0.78, 0.82];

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

function enumValue(v: unknown): number {
  if (typeof v === 'number') return v;
  if (v && typeof v === 'object' && 'value' in v) return Number((v as { value?: unknown }).value);
  return -1;
}

function normGuid(id: unknown): string {
  return String(id ?? '').trim().toLowerCase();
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

/** 兼容 rhino3dm v9 Transform 值对象 {M00..M33} 与 v8 Transform.toFloatArray(false)，输出列主序 4x4 矩阵 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function readTransformMatrix(xform: any): number[] | undefined {
  if (!xform) return undefined;
  if (typeof xform.toFloatArray === 'function') {
    const arr = Array.from(xform.toFloatArray(false) as ArrayLike<number>);
    return arr.length === 16 ? arr : undefined;
  }
  if (typeof xform.M00 === 'number') {
    return [
      xform.M00, xform.M10, xform.M20, xform.M30,
      xform.M01, xform.M11, xform.M21, xform.M31,
      xform.M02, xform.M12, xform.M22, xform.M32,
      xform.M03, xform.M13, xform.M23, xform.M33,
    ];
  }
  return undefined;
}

function mapUnit(unitVal: unknown): LengthUnit {
  const name =
    typeof unitVal === 'string'
      ? unitVal.toLowerCase()
      : typeof unitVal === 'object' && unitVal && 'name' in unitVal
        ? String((unitVal as { name: string }).name).toLowerCase()
        : '';
  const value = enumValue(unitVal);
  if (name.includes('millimeter') || value === 2) return 'mm';
  if (name.includes('centimeter') || value === 3) return 'cm';
  if (name.includes('meter') || value === 4) return 'm';
  if (name.includes('inch') || value === 8) return 'inch';
  return 'mm';
}

function rgbFromRhinoColor(c: { r: number; g: number; b: number } | undefined | null): [number, number, number] {
  if (!c) return DEFAULT_COLOR;
  return [
    Math.min(1, Math.max(0, c.r / 255)),
    Math.min(1, Math.max(0, c.g / 255)),
    Math.min(1, Math.max(0, c.b / 255)),
  ];
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function getAvailableMesh(holder: any, rhino: any): any {
  const MT = rhino.MeshType;
  if (!holder || typeof holder.getMesh !== 'function' || !MT) return null;
  return (
    holder.getMesh(MT.Render) ??
    holder.getMesh(MT.Any) ??
    holder.getMesh(MT.Default) ??
    (MT.Preview !== undefined ? holder.getMesh(MT.Preview) : null) ??
    null
  );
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

/** 将曲线采样为连续 3D 顶点序列；递归拆解 PolyCurve 以保留尖角，并兼容 v9 tryGetPolyline 元组返回 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function sampleCurvePoints(curve: any, segments = 32, depth = 0): [number, number, number][] {
  if (!curve || depth > 8) return [];
  const pts: [number, number, number][] = [];
  const pushUnique = (p: [number, number, number]) => {
    const last = pts[pts.length - 1];
    if (last && Math.hypot(p[0] - last[0], p[1] - last[1], p[2] - last[2]) < 1e-7) return;
    pts.push(p);
  };

  try {
    // 复合曲线（PolyCurve）逐段采样以精确保留折角
    if (typeof curve.segmentCount === 'number' && curve.segmentCount > 0 && typeof curve.segmentCurve === 'function') {
      for (let i = 0; i < curve.segmentCount; i++) {
        const seg = curve.segmentCurve(i);
        if (!seg) continue;
        try {
          for (const p of sampleCurvePoints(seg, Math.max(8, Math.round(segments / 2)), depth + 1)) {
            pushUnique(p);
          }
        } finally {
          seg.delete?.();
        }
      }
      if (pts.length >= 2) return pts;
    }

    if (typeof curve.tryGetPolyline === 'function') {
      const got = curve.tryGetPolyline();
      // v9 返回 [boolean, Polyline | null]，v8 返回 Polyline | null
      const pl = Array.isArray(got) ? (got[0] ? got[1] : null) : got;
      if (pl && typeof pl.count === 'number' && pl.count >= 2) {
        for (let i = 0; i < pl.count; i++) {
          const p = readVec3(pl.get?.(i));
          if (p) pushUnique(p);
        }
        pl.delete?.();
        if (pts.length >= 2) return pts;
      } else {
        pl?.delete?.();
      }
    }

    const dom = readDomain(curve.domain);
    if (!dom) return [];
    const [t0, t1] = dom;
    const n = curve.isLinear?.() ? 1 : Math.max(2, segments);
    for (let i = 0; i <= n; i++) {
      const t = t0 + ((t1 - t0) * i) / n;
      const p = readVec3(curve.pointAt(t));
      if (p) pushUnique(p);
    }
  } catch {
    /* 跳过无法采样的曲线 */
  }
  return pts;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function sampleCurveSegments(curve: any, out: number[], segments = 48): void {
  const pts = sampleCurvePoints(curve, segments);
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1];
    const b = pts[i];
    out.push(a[0], a[1], a[2], b[0], b[1], b[2]);
  }
}

/** 参数曲面网格化兜底：对独立 Surface 或无保存渲染网格的未修剪 BrepFace 直接采样生成三角网格 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function tessellateParametricSurface(surf: any, materialIdx: number, segU = 16, segV = 16, reversed = false): DocMesh | null {
  try {
    const domU = readDomain(surf.domain?.(0));
    const domV = readDomain(surf.domain?.(1));
    if (!domU || !domV) return null;

    const nu = Math.max(2, segU);
    const nv = Math.max(2, segV);
    const vertCount = (nu + 1) * (nv + 1);
    const positions = new Float32Array(vertCount * 3);
    const normals = new Float32Array(vertCount * 3);
    let hasNormals = true;
    const sign = reversed ? -1 : 1;

    let k = 0;
    for (let iu = 0; iu <= nu; iu++) {
      const u = domU[0] + ((domU[1] - domU[0]) * iu) / nu;
      for (let iv = 0; iv <= nv; iv++) {
        const v = domV[0] + ((domV[1] - domV[0]) * iv) / nv;
        const p = readVec3(surf.pointAt(u, v));
        if (!p) return null;
        positions[k * 3] = p[0];
        positions[k * 3 + 1] = p[1];
        positions[k * 3 + 2] = p[2];
        if (hasNormals && typeof surf.normalAt === 'function') {
          const n = readVec3(surf.normalAt(u, v));
          if (n) {
            const len = Math.hypot(n[0], n[1], n[2]);
            if (len > 1e-9) {
              normals[k * 3] = (n[0] / len) * sign;
              normals[k * 3 + 1] = (n[1] / len) * sign;
              normals[k * 3 + 2] = (n[2] / len) * sign;
            } else {
              hasNormals = false;
            }
          } else {
            hasNormals = false;
          }
        } else {
          hasNormals = false;
        }
        k++;
      }
    }

    const indices = new Uint32Array(nu * nv * 6);
    let idx = 0;
    const stride = nv + 1;
    for (let iu = 0; iu < nu; iu++) {
      for (let iv = 0; iv < nv; iv++) {
        const a = iu * stride + iv;
        const b = (iu + 1) * stride + iv;
        const c = (iu + 1) * stride + (iv + 1);
        const d = iu * stride + (iv + 1);
        if (reversed) {
          indices[idx++] = a;
          indices[idx++] = c;
          indices[idx++] = b;
          indices[idx++] = a;
          indices[idx++] = d;
          indices[idx++] = c;
        } else {
          indices[idx++] = a;
          indices[idx++] = b;
          indices[idx++] = c;
          indices[idx++] = a;
          indices[idx++] = c;
          indices[idx++] = d;
        }
      }
    }

    return {
      positions,
      normals: hasNormals ? normals : undefined,
      indices,
      groups: [{ start: 0, count: indices.length, material: materialIdx }],
    };
  } catch {
    return null;
  }
}

/** 平面修剪面三角化兜底：处理拉伸体封盖、多边形板件（含孔洞）及 Hatch 填充等平面 BrepFace */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function tessellatePlanarBrepFace(rhino: any, face: any, materialIdx: number): DocMesh | null {
  try {
    if (!face?.isPlanar?.()) return null;
    const planeRes = face.tryGetPlane?.();
    const plane = Array.isArray(planeRes) ? (planeRes[0] ? planeRes[1] : null) : planeRes;
    if (!plane) return null;
    const origin = readVec3(plane.Origin ?? plane.origin);
    const xAxis = readVec3(plane.XAxis ?? plane.xAxis);
    const yAxis = readVec3(plane.YAxis ?? plane.yAxis);
    const zAxis = readVec3(plane.ZAxis ?? plane.zAxis);
    if (!origin || !xAxis || !yAxis || !zAxis) return null;

    const loopsTbl = readTable(face, 'loops');
    if (!loopsTbl) return null;

    const outerTypeVal = enumValue(rhino.BrepLoopType?.Outer);
    const innerTypeVal = enumValue(rhino.BrepLoopType?.Inner);

    let outerPts3d: [number, number, number][] | null = null;
    const holePts3d: [number, number, number][][] = [];

    forEachTable(loopsTbl, (lp) => {
      try {
        const lt = enumValue(lp.loopType);
        const isOuter = lt === outerTypeVal || lt === 1;
        const isInner = lt === innerTypeVal || lt === 2;
        if (!isOuter && !isInner) return;
        const c3 = lp.to3dCurve?.();
        if (!c3) return;
        const sampled = sampleCurvePoints(c3, 36);
        c3.delete?.();
        // 去掉与首点重合的尾点，避免 earcut 退化
        if (sampled.length >= 2) {
          const first = sampled[0];
          const last = sampled[sampled.length - 1];
          if (Math.hypot(first[0] - last[0], first[1] - last[1], first[2] - last[2]) < 1e-6) {
            sampled.pop();
          }
        }
        if (sampled.length < 3) return;
        if (isOuter && !outerPts3d) {
          outerPts3d = sampled;
        } else if (isInner) {
          holePts3d.push(sampled);
        }
      } finally {
        lp.delete?.();
      }
    });

    if (!outerPts3d) return null;
    const outerLoop: [number, number, number][] = outerPts3d;

    const project2d = (p: [number, number, number]): THREE.Vector2 => {
      const dx = p[0] - origin[0];
      const dy = p[1] - origin[1];
      const dz = p[2] - origin[2];
      return new THREE.Vector2(
        dx * xAxis[0] + dy * xAxis[1] + dz * xAxis[2],
        dx * yAxis[0] + dy * yAxis[1] + dz * yAxis[2],
      );
    };

    const contour2d = outerLoop.map(project2d);
    const holes2d = holePts3d.map((h) => h.map(project2d));

    // 确保外环为逆时针、内孔为顺时针，保证三角化朝向稳定
    const outer3dOrdered = [...outerLoop];
    if (THREE.ShapeUtils.isClockWise(contour2d)) {
      contour2d.reverse();
      outer3dOrdered.reverse();
    }
    const holes3dOrdered = holePts3d.map((h, hi) => {
      const h2 = holes2d[hi];
      const h3 = [...h];
      if (!THREE.ShapeUtils.isClockWise(h2)) {
        h2.reverse();
        h3.reverse();
      }
      return h3;
    });

    const faces = THREE.ShapeUtils.triangulateShape(contour2d, holes2d);
    if (!faces.length) return null;

    const allPts: [number, number, number][] = [...outer3dOrdered];
    for (const h of holes3dOrdered) allPts.push(...h);

    const reversed = face.orientationIsReversed === true;
    const nSign = reversed ? -1 : 1;
    const nLen = Math.hypot(zAxis[0], zAxis[1], zAxis[2]) || 1;
    const nx = (zAxis[0] / nLen) * nSign;
    const ny = (zAxis[1] / nLen) * nSign;
    const nz = (zAxis[2] / nLen) * nSign;

    const positions = new Float32Array(allPts.length * 3);
    const normals = new Float32Array(allPts.length * 3);
    for (let i = 0; i < allPts.length; i++) {
      positions[i * 3] = allPts[i][0];
      positions[i * 3 + 1] = allPts[i][1];
      positions[i * 3 + 2] = allPts[i][2];
      normals[i * 3] = nx;
      normals[i * 3 + 1] = ny;
      normals[i * 3 + 2] = nz;
    }

    const indices = new Uint32Array(faces.length * 3);
    for (let i = 0; i < faces.length; i++) {
      const [a, b, c] = faces[i];
      if (reversed) {
        indices[i * 3] = a;
        indices[i * 3 + 1] = c;
        indices[i * 3 + 2] = b;
      } else {
        indices[i * 3] = a;
        indices[i * 3 + 1] = b;
        indices[i * 3 + 2] = c;
      }
    }

    return {
      positions,
      normals,
      indices,
      groups: [{ start: 0, count: indices.length, material: materialIdx }],
    };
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
      const colors =
        b.color && b.color.length === positions.length
          ? b.color instanceof Float32Array
            ? b.color.slice()
            : Float32Array.from(b.color)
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

/**
 * 解析 Rhino `.3dm` 文件为 ShibaLens `ModelDoc`。
 * 兼容 rhino3dm v9 与 v8，支持 Mesh、Brep（含无渲染网格的参数曲面 / 平面修剪面 / 边线兜底）、
 * Extrusion、Hatch、SubD、Surface、Curve、Point/PointCloud、嵌套图块实例（InstanceReference）、图层树及命名视图。
 */
export function parseRhino3dm(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  rhino: any,
  buffer: ArrayBuffer | Uint8Array,
  fileName: string,
  onProgress?: (ratio: number) => void,
): ModelDoc {
  const bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
  const doc = rhino.File3dm.fromByteArray(bytes);
  if (!doc) throw new Error('Could not parse Rhino 3DM file (invalid or corrupted 3DM archive)');

  try {
    const settings = readTable(doc, 'settings');
    const unit = mapUnit(settings?.modelUnitSystem);

    interface LayerInfo {
      index: number;
      id: string;
      parentId: string;
      name: string;
      visible: boolean;
      color: [number, number, number];
      materialIndex: number;
      node: DocNode;
    }
    const layers: LayerInfo[] = [];
    const layerByIndex = new Map<number, LayerInfo>();
    const layerById = new Map<string, LayerInfo>();
    forEachTable(readTable(doc, 'layers'), (l, i) => {
      try {
        if (l.isDeleted === true) return;
        const rawC = rgbFromRhinoColor(l.color);
        const isDefaultBlack = rawC[0] === 0 && rawC[1] === 0 && rawC[2] === 0;
        const color: [number, number, number] = isDefaultBlack ? DEFAULT_COLOR : rawC;
        const layerIndex = typeof l.layerIndex === 'number' && l.layerIndex >= 0 ? l.layerIndex : i;
        // rhino3dm v9 使用 isVisible，v8 可能为 visible
        const visible = typeof l.isVisible === 'boolean' ? l.isVisible : l.visible !== false;
        const name = (l.name || '').trim() || `Layer ${layerIndex}`;
        const info: LayerInfo = {
          index: layerIndex,
          id: normGuid(l.id ?? layerIndex),
          parentId: normGuid(l.parentLayerId ?? ''),
          name,
          visible,
          color,
          materialIndex: typeof l.renderMaterialIndex === 'number' ? l.renderMaterialIndex : -1,
          node: { name, meshes: [], children: [], hidden: !visible },
        };
        layers.push(info);
        layerByIndex.set(layerIndex, info);
        layerById.set(info.id, info);
      } finally {
        l.delete?.();
      }
    });

    const materials: DocMaterial[] = [];
    const rhinoMatToDoc = new Map<number, number>();
    forEachTable(readTable(doc, 'materials'), (m, i) => {
      try {
        const c = rgbFromRhinoColor(m.diffuseColor);
        const transparency = typeof m.transparency === 'number' ? m.transparency : 0;
        const idx = materials.length;
        const matIndex = typeof m.index === 'number' && m.index >= 0 ? m.index : i;
        materials.push({
          name: (m.name || '').trim() || undefined,
          color: c,
          opacity: Math.max(0.05, Math.min(1, 1 - transparency)),
          doubleSided: true,
          roughness: typeof m.shine === 'number' && m.shine > 0 ? Math.max(0.08, Math.min(1, 1 - m.shine / 255)) : 0.55,
          metalness: typeof m.reflectivity === 'number' ? Math.min(1, Math.max(0, m.reflectivity * 0.5)) : 0.05,
        });
        rhinoMatToDoc.set(matIndex, idx);
        if (!rhinoMatToDoc.has(i)) rhinoMatToDoc.set(i, idx);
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

    // 辅助函数：提取 Brep（优先内置渲染网格；缺失时按未修剪曲面 / 平面修剪面逐面三角化，仍无法网格化的面用边线兜底）
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const extractBrepGeometry = (brep: any, matIdx: number): { meshIds: number[]; lineIds: number[] } => {
      const meshIds: number[] = [];
      const lineIds: number[] = [];
      const faces = readTable(brep, 'faces');
      const merged = new rhino.Mesh();
      let gotRenderMesh = false;
      let missingAnyFaceMesh = false;
      let unmeshedFaceCount = 0;
      const fallbackMeshes: DocMesh[] = [];

      forEachTable(faces, (f) => {
        try {
          const m = getAvailableMesh(f, rhino);
          if (m) {
            merged.append(m);
            gotRenderMesh = true;
            m.delete?.();
          } else {
            missingAnyFaceMesh = true;
            let tm: DocMesh | null = null;
            if (f?.isSurface === true) {
              tm = tessellateParametricSurface(f, matIdx, 14, 14, f.orientationIsReversed === true);
            } else if (f?.isPlanar?.()) {
              tm = tessellatePlanarBrepFace(rhino, f, matIdx);
            }
            if (tm) {
              fallbackMeshes.push(tm);
            } else {
              unmeshedFaceCount++;
            }
          }
        } finally {
          f?.delete?.();
        }
      });

      if (gotRenderMesh) {
        merged.compact?.();
        const dm = extractRhinoMesh(merged, matIdx);
        if (dm) {
          meshIds.push(meshes.length);
          meshes.push(dm);
        }
      }

      if (missingAnyFaceMesh) {
        missingRenderMeshCount++;
        for (const tm of fallbackMeshes) {
          meshIds.push(meshes.length);
          meshes.push(tm);
        }
        // 仅当存在无法直接三角化的曲面修剪面，或整体没有任何面片时，提取 Brep 边线作为线框兜底
        if (unmeshedFaceCount > 0 || meshIds.length === 0) {
          const edges = readTable(brep, 'edges');
          const segs: number[] = [];
          forEachTable(edges, (edge) => {
            try {
              sampleCurveSegments(edge, segs, 24);
            } finally {
              edge?.delete?.();
            }
          });
          if (segs.length >= 6) {
            lineIds.push(lines.length);
            lines.push({ positions: Float32Array.from(segs), auto: true });
          }
        }
      }

      merged.delete?.();
      return { meshIds, lineIds };
    };

    // 图块定义表
    const idefMap = new Map<string, { name: string; ids: string[] }>();
    const memberIdSet = new Set<string>();
    forEachTable(readTable(doc, 'instanceDefinitions'), (idef, i) => {
      try {
        const id = normGuid(idef.id ?? '');
        const ids: string[] = Array.from(idef.getObjectIds?.() ?? []).map(normGuid).filter(Boolean);
        if (id) idefMap.set(id, { name: (idef.name || '').trim() || `Block ${i + 1}`, ids });
        for (const oid of ids) memberIdSet.add(oid);
      } finally {
        idef.delete?.();
      }
    });

    const objTable = readTable(doc, 'objects');
    const objCount = Number(objTable?.count ?? 0);
    const typeCounts: Record<string, number> = {};

    interface RefRecord {
      objId: string;
      layerIndex: number;
      name: string;
      idefId: string;
      matrix: number[];
      hidden: boolean;
      props: Record<string, string>;
      isMember: boolean;
    }

    const nodeByObjectId = new Map<string, DocNode>();
    const refByObjectId = new Map<string, RefRecord>();
    const topLevelEntries: { layerIndex: number; node?: DocNode; ref?: RefRecord }[] = [];
    const OT = rhino.ObjectType;
    const matFromObjVal = enumValue(rhino.ObjectMaterialSource?.MaterialFromObject);

    forEachTable(objTable, (obj, i) => {
      if (i % 100 === 0 && objCount > 0) onProgress?.(i / objCount);
      try {
        const geom = typeof obj.geometry === 'function' ? obj.geometry() : obj.geometry;
        const attr = typeof obj.attributes === 'function' ? obj.attributes() : obj.attributes;
        if (!geom || !attr) return;
        const objId = normGuid(attr.objectId ?? attr.id ?? i);
        const layerIdx = typeof attr.layerIndex === 'number' ? attr.layerIndex : -1;
        const layer = layerByIndex.get(layerIdx);
        const objName = (attr.name || '').trim();
        const hidden = attr.visible === false;
        const isMember = attr.isInstanceDefinitionObject === true || memberIdSet.has(objId);
        const rawDraw = attr.drawColor?.(doc);
        const isBlackDraw = rawDraw && rawDraw.r === 0 && rawDraw.g === 0 && rawDraw.b === 0;
        const drawColor: [number, number, number] = isBlackDraw
          ? (layer?.color ?? DEFAULT_COLOR)
          : rgbFromRhinoColor(rawDraw ?? layer?.color);

        const matSrcVal = enumValue(attr.materialSource);
        let matIdx: number;
        if (matSrcVal === matFromObjVal && typeof attr.materialIndex === 'number' && rhinoMatToDoc.has(attr.materialIndex)) {
          matIdx = rhinoMatToDoc.get(attr.materialIndex)!;
        } else if (matSrcVal === 0 && layer && layer.materialIndex >= 0 && rhinoMatToDoc.has(layer.materialIndex)) {
          matIdx = rhinoMatToDoc.get(layer.materialIndex)!;
        } else if (typeof attr.materialIndex === 'number' && attr.materialIndex >= 0 && rhinoMatToDoc.has(attr.materialIndex)) {
          matIdx = rhinoMatToDoc.get(attr.materialIndex)!;
        } else {
          matIdx = materialForColor(drawColor);
        }

        const props: Record<string, string> = {};
        if (layer) props['@layer'] = layer.name;

        const ot = geom.objectType;
        const otNum = enumValue(ot);
        const typeLabel = geom.constructor?.name || `ObjectType(${otNum})`;
        typeCounts[typeLabel] = (typeCounts[typeLabel] ?? 0) + 1;

        if (ot === OT.InstanceReference || otNum === enumValue(OT.InstanceReference)) {
          const idefId = normGuid(geom.parentIdefId ?? '');
          const matrix = readTransformMatrix(geom.xform);
          if (idefId && matrix) {
            const rec: RefRecord = { objId, layerIndex: layerIdx, name: objName, idefId, matrix, hidden, props, isMember };
            refByObjectId.set(objId, rec);
            if (!isMember) topLevelEntries.push({ layerIndex: layerIdx, ref: rec });
          }
          return;
        }

        let builtNode: DocNode | null = null;

        if (ot === OT.Mesh || otNum === enumValue(OT.Mesh)) {
          const dm = extractRhinoMesh(geom, matIdx);
          if (dm) {
            if (dm.colors) dm.groups[0].material = materialForColor(drawColor, true);
            const mi = meshes.length;
            meshes.push(dm);
            builtNode = { name: objName, nameKey: objName ? undefined : 'tree.unnamedPart', meshes: [mi], children: [], part: true, hidden, props };
          }
        } else if (ot === OT.Brep || otNum === enumValue(OT.Brep)) {
          const { meshIds, lineIds } = extractBrepGeometry(geom, matIdx);
          if (meshIds.length || lineIds.length) {
            builtNode = {
              name: objName,
              nameKey: objName ? undefined : 'tree.unnamedPart',
              meshes: meshIds,
              lines: lineIds.length ? lineIds : undefined,
              children: [],
              part: true,
              hidden,
              props,
            };
          }
        } else if (ot === OT.Extrusion || otNum === enumValue(OT.Extrusion)) {
          const m = getAvailableMesh(geom, rhino);
          if (m) {
            const dm = extractRhinoMesh(m, matIdx);
            m.delete?.();
            if (dm) {
              const mi = meshes.length;
              meshes.push(dm);
              builtNode = { name: objName, nameKey: objName ? undefined : 'tree.unnamedPart', meshes: [mi], children: [], part: true, hidden, props };
            }
          } else {
            // 无内置渲染网格的拉伸体：转为 Brep 做参数曲面 + 平面封盖三角化
            const brep = geom.toBrep?.(true);
            if (brep) {
              const { meshIds, lineIds } = extractBrepGeometry(brep, matIdx);
              brep.delete?.();
              if (meshIds.length || lineIds.length) {
                builtNode = {
                  name: objName,
                  nameKey: objName ? undefined : 'tree.unnamedPart',
                  meshes: meshIds,
                  lines: lineIds.length ? lineIds : undefined,
                  children: [],
                  part: true,
                  hidden,
                  props,
                };
              }
            } else {
              missingRenderMeshCount++;
            }
          }
        } else if (ot === OT.Hatch || otNum === enumValue(OT.Hatch)) {
          const brep = geom.toBrep?.();
          if (brep) {
            const { meshIds, lineIds } = extractBrepGeometry(brep, matIdx);
            brep.delete?.();
            if (meshIds.length || lineIds.length) {
              builtNode = {
                name: objName,
                nameKey: objName ? undefined : 'tree.unnamedPart',
                meshes: meshIds,
                lines: lineIds.length ? lineIds : undefined,
                children: [],
                part: true,
                hidden,
                props,
              };
            }
          }
        } else if (ot === OT.Surface || otNum === enumValue(OT.Surface)) {
          const dm = tessellateParametricSurface(geom, matIdx, 20, 20, false);
          if (dm) {
            const mi = meshes.length;
            meshes.push(dm);
            builtNode = { name: objName, nameKey: objName ? undefined : 'tree.unnamedPart', meshes: [mi], children: [], part: true, hidden, props };
          } else {
            const brep = geom.toBrep?.();
            if (brep) {
              const { meshIds, lineIds } = extractBrepGeometry(brep, matIdx);
              brep.delete?.();
              if (meshIds.length || lineIds.length) {
                builtNode = {
                  name: objName,
                  nameKey: objName ? undefined : 'tree.unnamedPart',
                  meshes: meshIds,
                  lines: lineIds.length ? lineIds : undefined,
                  children: [],
                  part: true,
                  hidden,
                  props,
                };
              }
            }
          }
        } else if (ot === OT.SubD || otNum === enumValue(OT.SubD)) {
          try {
            const faceCount = Number(readTable(geom, 'faces')?.count ?? 0);
            const level = faceCount > 8000 ? 0 : faceCount > 2000 ? 1 : 2;
            if (level > 0) geom.subdivide?.(level);
            // rhino3dm v9 的 createFromSubDControlNet 只接受 1 个参数
            const m = rhino.Mesh.createFromSubDControlNet?.(geom) ?? getAvailableMesh(geom, rhino);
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
        } else if (ot === OT.PointSet || otNum === enumValue(OT.PointSet)) {
          const pt = extractRhinoPointCloud(geom, drawColor);
          if (pt) {
            const pi = points.length;
            points.push(pt);
            builtNode = { name: objName, nameKey: objName ? undefined : 'tree.unnamedPart', meshes: [], points: [pi], children: [], part: true, hidden, props };
          }
        } else if (ot === OT.Point || otNum === enumValue(OT.Point)) {
          const loc = readVec3(geom.location);
          if (loc) {
            const pi = points.length;
            points.push({ positions: Float32Array.from(loc), color: drawColor, size: 4 });
            builtNode = { name: objName, nameKey: objName ? undefined : 'tree.unnamedPart', meshes: [], points: [pi], children: [], part: true, hidden, props };
          }
        } else if (ot === OT.Curve || otNum === enumValue(OT.Curve)) {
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
          if (!isMember) topLevelEntries.push({ layerIndex: layerIdx, node: builtNode });
        }
      } finally {
        obj.delete?.();
      }
    });

    // 递归实例化图块引用（支持嵌套图块，带循环检测）
    const cloneNode = (n: DocNode): DocNode => ({
      ...n,
      meshes: [...n.meshes],
      lines: n.lines ? [...n.lines] : undefined,
      points: n.points ? [...n.points] : undefined,
      props: n.props ? { ...n.props } : undefined,
      children: n.children.map(cloneNode),
    });

    const resolveRef = (ref: RefRecord, stack: Set<string>): DocNode | null => {
      if (stack.has(ref.idefId)) return null;
      const idef = idefMap.get(ref.idefId);
      if (!idef) return null;
      stack.add(ref.idefId);
      const children: DocNode[] = [];
      for (const oid of idef.ids) {
        const direct = nodeByObjectId.get(oid);
        if (direct) {
          children.push(cloneNode(direct));
          continue;
        }
        const nestedRef = refByObjectId.get(oid);
        if (nestedRef) {
          const resolved = resolveRef(nestedRef, stack);
          if (resolved) children.push(resolved);
        }
      }
      stack.delete(ref.idefId);
      if (!children.length) return null;
      return {
        name: ref.name || idef.name,
        matrix: ref.matrix,
        meshes: [],
        children,
        hidden: ref.hidden,
        props: Object.keys(ref.props).length ? ref.props : undefined,
      };
    };

    const resolvedTopEntries: { layerIndex: number; node: DocNode }[] = [];
    for (const entry of topLevelEntries) {
      if (entry.node) {
        resolvedTopEntries.push({ layerIndex: entry.layerIndex, node: entry.node });
      } else if (entry.ref) {
        const inst = resolveRef(entry.ref, new Set());
        if (inst) resolvedTopEntries.push({ layerIndex: entry.layerIndex, node: inst });
      }
    }

    // 按图层组织模型树
    const looseChildren: DocNode[] = [];
    for (const { layerIndex, node } of resolvedTopEntries) {
      const layer = layerByIndex.get(layerIndex);
      if (layer) {
        layer.node.children.push(node);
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

    if (!cleanedChildren.length || (!meshes.length && !lines.length && !points.length)) {
      if (objCount === 0) {
        throw new Error('This Rhino 3DM file is empty (0 objects)');
      }
      if (topLevelEntries.length === 0 && idefMap.size > 0) {
        throw new Error('This Rhino 3DM file contains only unused block definitions and no placed objects');
      }
      if (missingRenderMeshCount > 0) {
        throw new Error(
          'This Rhino 3DM file contains NURBS/Brep objects without saved render meshes. Save the file in Shaded mode in Rhino to embed render meshes.',
        );
      }
      const summary = Object.entries(typeCounts)
        .map(([k, v]) => `${k}×${v}`)
        .join(', ');
      throw new Error(`Rhino 3DM file contains ${objCount} object(s) but no displayable 3D geometry (${summary || 'unknown'})`);
    }

    const cameras = extractViews(doc);
    const warnings: ModelDoc['warnings'] = [];
    if (missingRenderMeshCount > 0) {
      warnings.push({ key: 'warn.rhinoNoRenderMesh', params: { count: missingRenderMeshCount } });
    }

    return {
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
  } finally {
    doc.delete?.();
  }
}
