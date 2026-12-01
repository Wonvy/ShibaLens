/**
 * DrawingData（DXF / DWG 中间表示）→ ModelDoc。
 * 纯函数，不依赖 DOM，在 Web Worker 中运行。
 */
import * as THREE from 'three';
import type { DocCircle, DocLayout, DocLines, DocMesh, DocNode, DocText, ModelDoc } from '../doc';
import type { LengthUnit } from '../types';
import { ACI_COLORS } from './aci';
import { parseDxfBytes, parseDxfText } from './dxfParser';
import {
  bulgeArcInfo,
  generateHatchPatternSegments,
  hatchBoundaryToPolygon,
  ocsMatrix,
  tessellateArc2D,
  tessellateBulge,
  tessellateEllipse2D,
  tessellateSpline,
  triangulateLoops,
  type Pt3,
} from './geometry';
import type { DrawingData, DrawingEntity, DrawingLType, DrawingLayer, PolyVertex } from './ir';
import { applyLineTypeSegments } from './linetype';
import { cleanText } from './text';

export { ACI_COLORS } from './aci';
export { decodeDxf, parseDxfBytes, parseDxfText } from './dxfParser';
export { writeDxf, type WriteDxfOptions } from './dxfWriter';
export { bulgeArcInfo, ocsMatrix, tessellateArc2D, tessellateBulge, tessellateEllipse2D, tessellateSpline } from './geometry';
export type * from './ir';

type RGB = [number, number, number];

const DEFAULT_RGB: RGB = [0.75, 0.75, 0.75];
const INSUNITS: Record<number, LengthUnit> = { 1: 'inch', 4: 'mm', 5: 'cm', 6: 'm' };
const MAX_BLOCK_DEPTH = 16;
const MAX_LAYOUT_TEXTS = 50000;

interface ResolvedColor {
  rgb: RGB;
  auto: boolean;
  /** 用于向嵌套子块传递 ByBlock */
  colorNumber?: number;
  trueColor?: number;
}

interface LayerBucket {
  segments: number[];
  segmentColors: number[];
  autoSegments: number[];
  hatchSegments: number[];
  hatchColors: number[];
  hatchAutoSegments: number[];
  faces: number[];
  faceColors: number[];
  texts: DocText[];
}

function rgbFrom24(c: number): RGB {
  return [((c >> 16) & 255) / 255, ((c >> 8) & 255) / 255, (c & 255) / 255];
}

function hexFrom24(c: number): string {
  return `#${(c & 0xffffff).toString(16).padStart(6, '0')}`;
}

function resolveColor(
  e: Pick<DrawingEntity, 'colorNumber' | 'trueColor'>,
  layer: DrawingLayer | undefined,
  byBlock?: { colorNumber?: number; trueColor?: number },
): ResolvedColor {
  if (e.trueColor !== undefined) {
    return { rgb: rgbFrom24(e.trueColor), auto: false, trueColor: e.trueColor };
  }
  const cn = e.colorNumber;
  if (cn === 0) {
    if (byBlock?.trueColor !== undefined) {
      return { rgb: rgbFrom24(byBlock.trueColor), auto: false, trueColor: byBlock.trueColor };
    }
    const bn = Math.abs(byBlock?.colorNumber ?? 7);
    if (bn === 7 || bn === 0 || bn === 255) return { rgb: DEFAULT_RGB, auto: true, colorNumber: 7 };
    const bc = ACI_COLORS[bn];
    return bc ? { rgb: [bc[0] / 255, bc[1] / 255, bc[2] / 255], auto: false, colorNumber: bn } : { rgb: DEFAULT_RGB, auto: true, colorNumber: 7 };
  }
  if (cn !== undefined && cn !== 256) {
    const n = Math.abs(cn);
    if (n === 7 || n === 0 || n === 255) return { rgb: DEFAULT_RGB, auto: true, colorNumber: 7 };
    const c = ACI_COLORS[n];
    return c ? { rgb: [c[0] / 255, c[1] / 255, c[2] / 255], auto: false, colorNumber: n } : { rgb: DEFAULT_RGB, auto: true, colorNumber: 7 };
  }
  // ByLayer
  if (layer?.trueColor !== undefined) {
    return { rgb: rgbFrom24(layer.trueColor), auto: false, trueColor: layer.trueColor };
  }
  const ln = Math.abs(layer?.colorNumber ?? 7);
  if (ln === 7 || ln === 0 || ln === 255) return { rgb: DEFAULT_RGB, auto: true, colorNumber: 7 };
  const lc = ACI_COLORS[ln];
  return lc ? { rgb: [lc[0] / 255, lc[1] / 255, lc[2] / 255], auto: false, colorNumber: ln } : { rgb: DEFAULT_RGB, auto: true, colorNumber: 7 };
}

function layerColorHex(layer: DrawingLayer | undefined): string {
  if (layer?.trueColor !== undefined) return hexFrom24(layer.trueColor);
  const n = Math.abs(layer?.colorNumber ?? 7);
  if (n === 7 || n === 0 || n === 255) return 'auto';
  const c = ACI_COLORS[n];
  if (!c) return 'auto';
  return `#${c.map((v) => Math.round(v).toString(16).padStart(2, '0')).join('')}`;
}

function resolveLineType(
  data: DrawingData,
  entityLt: string | undefined,
  layer: DrawingLayer | undefined,
  byBlockLt: string | undefined,
): DrawingLType | undefined {
  let name = entityLt?.trim();
  if (!name || name.toUpperCase() === 'BYLAYER') name = layer?.lineTypeName?.trim();
  else if (name.toUpperCase() === 'BYBLOCK') name = byBlockLt?.trim() ?? layer?.lineTypeName?.trim();
  if (!name) return undefined;
  const upper = name.toUpperCase();
  if (upper === 'CONTINUOUS' || upper === 'BYLAYER' || upper === 'BYBLOCK') return undefined;
  return data.ltypes.get(name.toLowerCase());
}

function applyMat(x: number, y: number, z: number, mat: THREE.Matrix4): Pt3 {
  const e = mat.elements;
  return [e[0] * x + e[4] * y + e[8] * z + e[12], e[1] * x + e[5] * y + e[9] * z + e[13], e[2] * x + e[6] * y + e[10] * z + e[14]];
}

function polylineVerticesToPts(verts: PolyVertex[], closed: boolean, elevation: number): Pt3[] {
  if (!verts.length) return [];
  const pts: Pt3[] = [];
  const n = verts.length;
  const segs = closed && n > 1 ? n : n - 1;
  for (let i = 0; i < segs; i++) {
    const a = verts[i];
    const b = verts[(i + 1) % n];
    const az = a.z ?? elevation;
    pts.push([a.x, a.y, az]);
    if (a.bulge) {
      for (const arcPt of tessellateBulge([a.x, a.y], [b.x, b.y], a.bulge)) {
        pts.push([arcPt[0], arcPt[1], az]);
      }
    }
  }
  if (!closed) {
    const last = verts[n - 1];
    pts.push([last.x, last.y, last.z ?? elevation]);
  }
  return pts;
}

function matrixRotationAndScale(m: THREE.Matrix4): { rotZ: number; scaleX: number; scaleY: number; uniformScale: number | null } {
  const e = m.elements;
  const sx = Math.hypot(e[0], e[1], e[2]) || 1;
  const sy = Math.hypot(e[4], e[5], e[6]) || 1;
  const rotZ = Math.atan2(e[1], e[0]);
  const uniformScale = Math.abs(sx - sy) <= 1e-4 * Math.max(sx, sy) ? sx : null;
  return { rotZ, scaleX: sx, scaleY: sy, uniformScale };
}

function normCcwSpan(from: number, to: number): number {
  const tau = Math.PI * 2;
  return (((to - from) % tau) + tau) % tau;
}

/**
 * 将局部平面（XY）圆 / 圆弧经 worldMat 变换后写入 DocCircle。
 * 通过变换后的起/中/终点重新确定模型 XY 平面内的严格 CCW [startAngle, endAngle]，
 * 确保镜像块（INSERT scaleX = -1）、负法向 extrusion 或顺时针 bulge 弧都能正确匹配。
 */
function pushArcCircle(
  cx: number,
  cy: number,
  cz: number,
  radius: number,
  startAngle: number,
  sweepRad: number,
  worldMat: THREE.Matrix4,
  uniformScale: number | null,
  layer: string,
  circles: DocCircle[],
): void {
  if (uniformScale === null || radius * uniformScale <= 1e-7) return;
  const center = applyMat(cx, cy, cz, worldMat);
  const r = radius * uniformScale;
  if (Math.abs(sweepRad) >= Math.PI * 2 - 1e-4) {
    circles.push({ center, radius: r, layer });
    return;
  }
  const pS = applyMat(cx + Math.cos(startAngle) * radius, cy + Math.sin(startAngle) * radius, cz, worldMat);
  const mid = startAngle + sweepRad * 0.5;
  const pM = applyMat(cx + Math.cos(mid) * radius, cy + Math.sin(mid) * radius, cz, worldMat);
  const endRaw = startAngle + sweepRad;
  const pE = applyMat(cx + Math.cos(endRaw) * radius, cy + Math.sin(endRaw) * radius, cz, worldMat);

  const rXY = Math.hypot(pS[0] - center[0], pS[1] - center[1]);
  if (rXY <= r * 1e-3) return;
  const aS = Math.atan2(pS[1] - center[1], pS[0] - center[0]);
  const aM = Math.atan2(pM[1] - center[1], pM[0] - center[0]);
  const aE = Math.atan2(pE[1] - center[1], pE[0] - center[0]);

  const ccwE = normCcwSpan(aS, aE);
  const ccwM = normCcwSpan(aS, aM);
  if (ccwE > 1e-4 && ccwM <= ccwE + 1e-4) {
    circles.push({ center, radius: r, startAngle: aS, endAngle: aS + ccwE, layer });
  } else {
    const revSpan = normCcwSpan(aE, aS);
    if (revSpan > 1e-4) {
      circles.push({ center, radius: r, startAngle: aE, endAngle: aE + revSpan, layer });
    }
  }
}

function pushPolylineBulgeCircles(
  verts: PolyVertex[],
  closed: boolean,
  elevation: number,
  worldMat: THREE.Matrix4,
  uniformScale: number | null,
  layer: string,
  circles: DocCircle[],
): void {
  if (uniformScale === null || verts.length < 2) return;
  const n = verts.length;
  const segs = closed ? n : n - 1;
  for (let i = 0; i < segs; i++) {
    const a = verts[i];
    if (!a.bulge || Math.abs(a.bulge) < 1e-7) continue;
    const b = verts[(i + 1) % n];
    const info = bulgeArcInfo([a.x, a.y], [b.x, b.y], a.bulge);
    if (!info) continue;
    pushArcCircle(info.cx, info.cy, a.z ?? elevation, info.radius, info.startAngle, info.sweep, worldMat, uniformScale, layer, circles);
  }
}

function convertEntityListToLayout(
  data: DrawingData,
  entities: DrawingEntity[],
  layoutName: string,
  rootName: string,
): DocLayout | null {
  const buckets = new Map<string, LayerBucket>();
  const layerMeta = new Map<string, DrawingLayer | undefined>();
  const circles: DocCircle[] = [];
  const ltScaleGlobal = data.header.ltScale && data.header.ltScale > 0 ? data.header.ltScale : 1;

  // 粗估场景跨度，用于线型保护阈值
  let roughMinX = Infinity, roughMinY = Infinity, roughMaxX = -Infinity, roughMaxY = -Infinity;
  const bumpRough = (x: number, y: number) => {
    if (x < roughMinX) roughMinX = x;
    if (y < roughMinY) roughMinY = y;
    if (x > roughMaxX) roughMaxX = x;
    if (y > roughMaxY) roughMaxY = y;
  };
  for (const e of entities) {
    if (e.type === 'LINE') {
      bumpRough(e.start.x, e.start.y);
      bumpRough(e.end.x, e.end.y);
    } else if ('position' in e && e.position) {
      bumpRough(e.position.x, e.position.y);
    } else if ('center' in e && e.center) {
      bumpRough(e.center.x, e.center.y);
    } else if ('vertices' in e && e.vertices.length) {
      bumpRough(e.vertices[0].x, e.vertices[0].y);
    }
  }
  const drawingExtent = Number.isFinite(roughMinX) ? Math.hypot(roughMaxX - roughMinX, roughMaxY - roughMinY) : 0;

  const getBucket = (rawLayer: string): { bucket: LayerBucket; layer: DrawingLayer | undefined; canonical: string } => {
    const key = (rawLayer || '0').toLowerCase();
    const layer = data.layers.get(key);
    const canonical = layer?.name ?? (rawLayer || '0');
    let b = buckets.get(canonical);
    if (!b) {
      b = {
        segments: [],
        segmentColors: [],
        autoSegments: [],
        hatchSegments: [],
        hatchColors: [],
        hatchAutoSegments: [],
        faces: [],
        faceColors: [],
        texts: [],
      };
      buckets.set(canonical, b);
      layerMeta.set(canonical, layer);
    }
    return { bucket: b, layer, canonical };
  };

  const addSegPairs = (b: LayerBucket, pairs: Pt3[], rgb: RGB, auto: boolean, isHatch = false) => {
    const segTarget = isHatch ? (auto ? b.hatchAutoSegments : b.hatchSegments) : auto ? b.autoSegments : b.segments;
    const colTarget = isHatch ? b.hatchColors : b.segmentColors;
    for (let i = 0; i + 1 < pairs.length; i += 2) {
      const a = pairs[i];
      const c = pairs[i + 1];
      segTarget.push(a[0], a[1], a[2], c[0], c[1], c[2]);
      if (!auto) colTarget.push(rgb[0], rgb[1], rgb[2], rgb[0], rgb[1], rgb[2]);
    }
  };

  const addPolyline = (
    b: LayerBucket,
    pts: Pt3[],
    closed: boolean,
    rgb: RGB,
    auto: boolean,
    ltype: DrawingLType | undefined,
    ltScale: number,
  ) => {
    if (pts.length < 2) return;
    const pairs = applyLineTypeSegments(pts, closed, ltype, ltScale, drawingExtent);
    addSegPairs(b, pairs, rgb, auto, false);
  };

  const addTriangle = (b: LayerBucket, p0: Pt3, p1: Pt3, p2: Pt3, rgb: RGB) => {
    b.faces.push(p0[0], p0[1], p0[2], p1[0], p1[1], p1[2], p2[0], p2[1], p2[2]);
    b.faceColors.push(rgb[0], rgb[1], rgb[2], rgb[0], rgb[1], rgb[2], rgb[0], rgb[1], rgb[2]);
  };

  const addQuad = (b: LayerBucket, q: Pt3[], rgb: RGB) => {
    addTriangle(b, q[0], q[1], q[2], rgb);
    const last = q[3];
    if (last && (last[0] !== q[2][0] || last[1] !== q[2][1] || last[2] !== q[2][2])) {
      addTriangle(b, q[0], q[2], last, rgb);
    }
  };

  const expandInsert = (
    blockName: string,
    insertMat: THREE.Matrix4,
    parentLayer: string,
    byBlockColor: { colorNumber?: number; trueColor?: number } | undefined,
    byBlockLt: string | undefined,
    depth: number,
  ) => {
    if (depth > MAX_BLOCK_DEPTH) return;
    const block = data.blocks.get(blockName.toLowerCase());
    if (!block || !block.entities.length) return;
    const baseMat = new THREE.Matrix4().makeTranslation(-block.basePoint.x, -block.basePoint.y, -block.basePoint.z);
    const childMat = new THREE.Matrix4().multiplyMatrices(insertMat, baseMat);
    for (const child of block.entities) {
      visitEntity(child, childMat, parentLayer, byBlockColor, byBlockLt, depth + 1);
    }
  };

  const visitEntity = (
    e: DrawingEntity,
    parentMat: THREE.Matrix4,
    parentLayer: string | undefined,
    byBlockColor: { colorNumber?: number; trueColor?: number } | undefined,
    byBlockLt: string | undefined,
    depth: number,
  ) => {
    if (e.visible === false) return;

    // 只有位于 "0" 层的图元才继承所在块引用的图层；非 "0" 层保留自身图层！
    const effectiveLayer = !e.layer || e.layer === '0' ? parentLayer ?? '0' : e.layer;
    const { bucket: b, layer, canonical } = getBucket(effectiveLayer);
    const resolved = resolveColor(e, layer, byBlockColor);
    const { rgb, auto } = resolved;
    const ltype = resolveLineType(data, e.lineTypeName, layer, byBlockLt);

    // 组合 OCS 矩阵（如果实体带非默认法向）
    const ocs = ocsMatrix(e.extrusion);
    const worldMat = e.extrusion ? new THREE.Matrix4().multiplyMatrices(parentMat, ocs) : parentMat;
    const { rotZ, scaleY, uniformScale } = matrixRotationAndScale(worldMat);
    const effLtScale = ltScaleGlobal * (e.lineTypeScale && e.lineTypeScale > 0 ? e.lineTypeScale : 1) * (uniformScale ?? 1);

    switch (e.type) {
      case 'INSERT': {
        const sx = e.scaleX || 1;
        const sy = e.scaleY || 1;
        const sz = e.scaleZ || 1;
        const rad = (e.rotationDeg * Math.PI) / 180;
        const cosR = Math.cos(rad);
        const sinR = Math.sin(rad);
        const rows = Math.max(1, e.rowCount);
        const cols = Math.max(1, e.columnCount);
        const childByBlockColor = { colorNumber: resolved.colorNumber, trueColor: resolved.trueColor };
        const childByBlockLt =
          e.lineTypeName && e.lineTypeName.toUpperCase() !== 'BYBLOCK' ? e.lineTypeName : byBlockLt ?? layer?.lineTypeName;

        for (let r = 0; r < rows; r++) {
          for (let c = 0; c < cols; c++) {
            const ox = e.position.x + c * e.columnSpacing * cosR - r * e.rowSpacing * sinR;
            const oy = e.position.y + c * e.columnSpacing * sinR + r * e.rowSpacing * cosR;
            const oz = e.position.z;
            const localMat = new THREE.Matrix4()
              .makeTranslation(ox, oy, oz)
              .multiply(new THREE.Matrix4().makeRotationZ(rad))
              .multiply(new THREE.Matrix4().makeScale(sx, sy, sz));
            const combined = new THREE.Matrix4().multiplyMatrices(worldMat, localMat);
            expandInsert(e.block, combined, canonical, childByBlockColor, childByBlockLt, depth);
          }
        }
        // 处理附带的 ATTRIB 属性文字（已经在 WCS/OCS 下）
        if (e.attribs?.length) {
          for (const attr of e.attribs) {
            visitEntity(attr, parentMat, canonical, childByBlockColor, childByBlockLt, depth);
          }
        }
        return;
      }

      case 'DIMENSION': {
        if (e.block && data.blocks.has(e.block.toLowerCase())) {
          expandInsert(e.block, parentMat, canonical, { colorNumber: resolved.colorNumber, trueColor: resolved.trueColor }, byBlockLt, depth);
          return;
        }
        // 无匿名块时回退画测量线与文字
        if (e.measureStart && e.measureEnd) {
          addPolyline(
            b,
            [applyMat(e.measureStart.x, e.measureStart.y, e.measureStart.z, parentMat), applyMat(e.measureEnd.x, e.measureEnd.y, e.measureEnd.z, parentMat)],
            false,
            rgb,
            auto,
            ltype,
            effLtScale,
          );
        }
        if (e.text && e.textMidpoint) {
          const content = cleanText(e.text, true);
          if (content) {
            const pos = applyMat(e.textMidpoint.x, e.textMidpoint.y, e.textMidpoint.z, parentMat);
            b.texts.push({ text: content, position: pos, height: 2.5 * scaleY, rotation: rotZ, anchor: [0.5, 0.5], color: rgb, auto, layer: canonical });
          }
        }
        return;
      }

      case 'TABLE': {
        if (e.block && data.blocks.has(e.block.toLowerCase())) {
          expandInsert(e.block, parentMat, canonical, { colorNumber: resolved.colorNumber, trueColor: resolved.trueColor }, byBlockLt, depth);
          return;
        }
        // 回退绘制表格线框和单元格文字
        if (e.rowHeights.length && e.colWidths.length) {
          const totalW = e.colWidths.reduce((s, w) => s + w, 0);
          const totalH = e.rowHeights.reduce((s, h) => s + h, 0);
          let y = e.position.y;
          for (let r = 0; r <= e.rowHeights.length; r++) {
            addPolyline(
              b,
              [applyMat(e.position.x, y, e.position.z, worldMat), applyMat(e.position.x + totalW, y, e.position.z, worldMat)],
              false,
              rgb,
              auto,
              undefined,
              1,
            );
            if (r < e.rowHeights.length) y -= e.rowHeights[r];
          }
          let x = e.position.x;
          for (let c = 0; c <= e.colWidths.length; c++) {
            addPolyline(
              b,
              [applyMat(x, e.position.y, e.position.z, worldMat), applyMat(x, e.position.y - totalH, e.position.z, worldMat)],
              false,
              rgb,
              auto,
              undefined,
              1,
            );
            if (c < e.colWidths.length) x += e.colWidths[c];
          }
          for (const cell of e.cells) {
            const content = cleanText(cell.text, true);
            if (!content) continue;
            const cx = e.position.x + e.colWidths.slice(0, cell.col).reduce((s, w) => s + w, 0) + (e.colWidths[cell.col] ?? 10) / 2;
            const cy = e.position.y - e.rowHeights.slice(0, cell.row).reduce((s, h) => s + h, 0) - (e.rowHeights[cell.row] ?? 5) / 2;
            b.texts.push({
              text: content,
              position: applyMat(cx, cy, e.position.z, worldMat),
              height: (cell.textHeight ?? 2.5) * scaleY,
              rotation: rotZ,
              anchor: [0.5, 0.5],
              color: rgb,
              auto,
              layer: canonical,
            });
          }
        }
        return;
      }

      case 'LINE': {
        // LINE 是 WCS 坐标，不走 OCS
        const p0 = applyMat(e.start.x, e.start.y, e.start.z, parentMat);
        const p1 = applyMat(e.end.x, e.end.y, e.end.z, parentMat);
        addPolyline(b, [p0, p1], false, rgb, auto, ltype, effLtScale);
        return;
      }

      case '3DFACE': {
        const v = e.vertices.map((p) => applyMat(p.x, p.y, p.z, parentMat));
        if (v.length >= 3) addQuad(b, v, rgb);
        return;
      }

      case 'SOLID':
      case 'TRACE': {
        // SOLID 的点序是 1-2-4-3（Z 字形）
        const c = e.corners.map((p) => applyMat(p.x, p.y, p.z ?? e.elevation, worldMat));
        if (c.length >= 3) addQuad(b, [c[0], c[1], c[3] ?? c[2], c[2]], rgb);
        return;
      }

      case 'LWPOLYLINE': {
        const pts = polylineVerticesToPts(e.vertices, e.closed, e.elevation).map((p) => applyMat(p[0], p[1], p[2], worldMat));
        addPolyline(b, pts, e.closed, rgb, auto, ltype, effLtScale);
        pushPolylineBulgeCircles(e.vertices, e.closed, e.elevation, worldMat, uniformScale, canonical, circles);
        return;
      }

      case 'POLYLINE': {
        const verts = e.vertices;
        if (e.polyfaceMesh) {
          const coords = verts.filter((v) => !v.faces || !v.faces.length).map((v) => applyMat(v.x, v.y, v.z ?? e.elevation, parentMat));
          for (const v of verts) {
            if (!v.faces?.length) continue;
            const idx = v.faces.map((f) => Math.abs(f) - 1).filter((f) => f >= 0 && f < coords.length);
            if (idx.length >= 3) addQuad(b, idx.map((k) => coords[k]), rgb);
          }
          return;
        }
        const m = e.is3d || e.polygonMesh ? parentMat : worldMat;
        const pts = polylineVerticesToPts(verts, e.closed, e.elevation).map((p) => applyMat(p[0], p[1], p[2], m));
        addPolyline(b, pts, e.closed, rgb, auto, ltype, effLtScale);
        if (!e.is3d && !e.polygonMesh) {
          pushPolylineBulgeCircles(verts, e.closed, e.elevation, worldMat, uniformScale, canonical, circles);
        }
        return;
      }

      case 'CIRCLE': {
        const pts2 = tessellateArc2D(e.center.x, e.center.y, e.radius, 0, Math.PI * 2, true);
        const pts = pts2.map(([x, y]) => applyMat(x, y, e.center.z, worldMat));
        addPolyline(b, pts, false, rgb, auto, ltype, effLtScale);
        pushArcCircle(e.center.x, e.center.y, e.center.z, e.radius, 0, Math.PI * 2, worldMat, uniformScale, canonical, circles);
        return;
      }

      case 'ARC': {
        const pts2 = tessellateArc2D(e.center.x, e.center.y, e.radius, e.startAngle, e.endAngle, true);
        const pts = pts2.map(([x, y]) => applyMat(x, y, e.center.z, worldMat));
        addPolyline(b, pts, false, rgb, auto, ltype, effLtScale);
        let sw = normCcwSpan(e.startAngle, e.endAngle);
        if (sw < 1e-6) sw = Math.PI * 2;
        pushArcCircle(e.center.x, e.center.y, e.center.z, e.radius, e.startAngle, sw, worldMat, uniformScale, canonical, circles);
        return;
      }

      case 'ELLIPSE': {
        // ELLIPSE 在 DXF 中通常以 WCS 给出（或由 extrusion 确定平面），major 是相对 center 的半长轴向量
        const pts2 = tessellateEllipse2D(e.center.x, e.center.y, e.major.x, e.major.y, e.axisRatio, e.startAngle, e.endAngle, true);
        const pts = pts2.map(([x, y]) => applyMat(x, y, e.center.z, parentMat));
        addPolyline(b, pts, false, rgb, auto, ltype, effLtScale);
        if (Math.abs(e.axisRatio - 1) < 1e-3) {
          const parentScale = matrixRotationAndScale(parentMat).uniformScale;
          const radius = Math.hypot(e.major.x, e.major.y);
          const rot = Math.atan2(e.major.y, e.major.x);
          let sw = e.endAngle - e.startAngle;
          while (sw <= 0) sw += Math.PI * 2;
          pushArcCircle(e.center.x, e.center.y, e.center.z, radius, rot + e.startAngle, sw, parentMat, parentScale, canonical, circles);
        }
        return;
      }

      case 'SPLINE': {
        const pts = tessellateSpline(e.controlPoints, e.degree, e.knots, e.weights, e.fitPoints).map((p) =>
          applyMat(p[0], p[1], p[2], parentMat),
        );
        addPolyline(b, pts, e.closed, rgb, auto, ltype, effLtScale);
        return;
      }

      case 'TEXT':
      case 'ATTRIB': {
        if (e.type === 'ATTRIB' && e.invisible) return;
        const content = cleanText(e.string, false);
        if (!content) return;
        const useAlign = (e.hAlign !== 0 || e.vAlign !== 0) && e.alignPoint !== undefined;
        const pLocal = useAlign ? e.alignPoint! : e.position;
        const pos = applyMat(pLocal.x, pLocal.y, pLocal.z, worldMat);
        const ownRot = (e.rotationDeg * Math.PI) / 180;
        const h = e.hAlign;
        const v = e.vAlign;
        const anchor: [number, number] = [h === 1 || h === 4 ? 0.5 : h === 2 ? 1 : 0, v === 3 ? 1 : v === 2 ? 0.5 : 0];
        b.texts.push({
          text: content,
          position: pos,
          height: (e.height || 2.5) * scaleY,
          rotation: ownRot + rotZ,
          anchor,
          color: rgb,
          auto,
          layer: canonical,
        });
        return;
      }

      case 'MTEXT': {
        const content = cleanText(e.string, true);
        if (!content) return;
        const pos = applyMat(e.position.x, e.position.y, e.position.z, parentMat);
        const ownRot =
          e.xAxis !== undefined
            ? Math.atan2(e.xAxis.y, e.xAxis.x)
            : ((e.rotationDeg ?? 0) * Math.PI) / 180;
        const ap = Math.max(0, Math.min(8, (e.attachmentPoint || 1) - 1));
        const anchor: [number, number] = [(ap % 3) / 2, 1 - Math.floor(ap / 3) / 2];
        b.texts.push({
          text: content,
          position: pos,
          height: (e.height || 2.5) * scaleY,
          rotation: ownRot + rotZ,
          anchor,
          color: rgb,
          auto,
          layer: canonical,
        });
        return;
      }

      case 'HATCH': {
        const loops = e.boundaries.map(hatchBoundaryToPolygon).filter((l) => l.length >= 3);
        if (!loops.length) return;
        const hColor =
          e.fillTrueColor !== undefined
            ? { rgb: rgbFrom24(e.fillTrueColor), auto: false }
            : e.fillColorNumber !== undefined && e.fillColorNumber !== 0 && e.fillColorNumber !== 256
              ? resolveColor({ colorNumber: e.fillColorNumber }, layer, byBlockColor)
              : resolved;
        if (e.solidFill) {
          const tris = triangulateLoops(loops);
          for (let i = 0; i + 2 < tris.length; i += 3) {
            const p0 = applyMat(tris[i][0], tris[i][1], e.elevation, worldMat);
            const p1 = applyMat(tris[i + 1][0], tris[i + 1][1], e.elevation, worldMat);
            const p2 = applyMat(tris[i + 2][0], tris[i + 2][1], e.elevation, worldMat);
            addTriangle(b, p0, p1, p2, hColor.rgb);
          }
        } else if (e.defLines.length) {
          const segs2 = generateHatchPatternSegments(loops, e.defLines);
          const pairs: Pt3[] = [];
          for (let i = 0; i + 3 < segs2.length; i += 4) {
            pairs.push(
              applyMat(segs2[i], segs2[i + 1], e.elevation, worldMat),
              applyMat(segs2[i + 2], segs2[i + 3], e.elevation, worldMat),
            );
          }
          addSegPairs(b, pairs, hColor.rgb, hColor.auto, true);
        }
        return;
      }

      case 'LEADER': {
        const pts = e.vertices.map((p) => applyMat(p.x, p.y, p.z, parentMat));
        addPolyline(b, pts, false, rgb, auto, ltype, effLtScale);
        return;
      }

      case 'MLEADER': {
        for (const line of e.leaderLines) {
          const pts = line.map((p) => applyMat(p.x, p.y, p.z, parentMat));
          addPolyline(b, pts, false, rgb, auto, ltype, effLtScale);
        }
        if (e.text && e.textPosition) {
          const content = cleanText(e.text, true);
          if (content) {
            b.texts.push({
              text: content,
              position: applyMat(e.textPosition.x, e.textPosition.y, e.textPosition.z, parentMat),
              height: (e.textHeight || 2.5) * scaleY,
              rotation: ((e.textRotationDeg ?? 0) * Math.PI) / 180 + rotZ,
              anchor: [0, 0.5],
              color: rgb,
              auto,
              layer: canonical,
            });
          }
        }
        if (e.blockName && data.blocks.has(e.blockName.toLowerCase())) {
          const bp = e.blockPosition ?? { x: 0, y: 0, z: 0 };
          const bs = e.blockScale ?? { x: 1, y: 1, z: 1 };
          const br = ((e.blockRotationDeg ?? 0) * Math.PI) / 180;
          const bMat = new THREE.Matrix4()
            .makeTranslation(bp.x, bp.y, bp.z)
            .multiply(new THREE.Matrix4().makeRotationZ(br))
            .multiply(new THREE.Matrix4().makeScale(bs.x || 1, bs.y || 1, bs.z || 1));
          expandInsert(e.blockName, new THREE.Matrix4().multiplyMatrices(parentMat, bMat), canonical, { colorNumber: resolved.colorNumber, trueColor: resolved.trueColor }, byBlockLt, depth);
        }
        return;
      }

      case 'MLINE': {
        const pts = e.vertices.map((p) => applyMat(p.x, p.y, p.z, parentMat));
        addPolyline(b, pts, e.closed, rgb, auto, ltype, effLtScale);
        return;
      }

      case 'WIPEOUT': {
        const pts = e.vertices.map((p) => applyMat(p.x, p.y, p.z, parentMat));
        addPolyline(b, pts, true, rgb, auto, undefined, 1);
        return;
      }
    }
  };

  const identity = new THREE.Matrix4();
  for (const e of entities) {
    visitEntity(e, identity, undefined, undefined, undefined, 0);
  }

  // 计算 Float64 包围盒中心，大坐标图纸减去偏移量消除 Float32 精度抖动
  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  const expand = (x: number, y: number, z: number) => {
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) return;
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (z < minZ) minZ = z;
    if (x > maxX) maxX = x;
    if (y > maxY) maxY = y;
    if (z > maxZ) maxZ = z;
  };
  const scanArr = (arr: number[]) => {
    for (let i = 0; i + 2 < arr.length; i += 3) expand(arr[i], arr[i + 1], arr[i + 2]);
  };
  for (const b of buckets.values()) {
    scanArr(b.segments);
    scanArr(b.autoSegments);
    scanArr(b.hatchSegments);
    scanArr(b.hatchAutoSegments);
    scanArr(b.faces);
    for (const t of b.texts) expand(t.position[0], t.position[1], t.position[2]);
  }
  for (const c of circles) expand(c.center[0], c.center[1], c.center[2]);

  let originOffset: [number, number, number] | undefined;
  if (Number.isFinite(minX)) {
    const cx = (minX + maxX) / 2;
    const cy = (minY + maxY) / 2;
    const cz = (minZ + maxZ) / 2;
    if (Math.max(Math.abs(cx), Math.abs(cy), Math.abs(cz)) > 1000) {
      originOffset = [cx, cy, cz];
      const shiftArr = (arr: number[]) => {
        for (let i = 0; i + 2 < arr.length; i += 3) {
          arr[i] -= cx;
          arr[i + 1] -= cy;
          arr[i + 2] -= cz;
        }
      };
      for (const b of buckets.values()) {
        shiftArr(b.segments);
        shiftArr(b.autoSegments);
        shiftArr(b.hatchSegments);
        shiftArr(b.hatchAutoSegments);
        shiftArr(b.faces);
        for (const t of b.texts) {
          t.position[0] -= cx;
          t.position[1] -= cy;
          t.position[2] -= cz;
        }
      }
      for (const c of circles) {
        c.center[0] -= cx;
        c.center[1] -= cy;
        c.center[2] -= cz;
      }
    }
  }

  const lines: DocLines[] = [];
  const texts: DocText[] = [];
  const meshes: DocMesh[] = [];
  const root: DocNode = { name: rootName, meshes: [], children: [] };

  const names = [...buckets.keys()].sort((a, b) => a.localeCompare(b));
  for (const name of names) {
    const b = buckets.get(name)!;
    const layer = layerMeta.get(name);
    const node: DocNode = {
      name,
      meshes: [],
      lines: [],
      texts: [],
      children: [],
      part: true,
      props: { '@layer': name },
      color: layerColorHex(layer),
    };
    if (layer?.frozen || layer?.off) node.hidden = true;
    if (b.segments.length) {
      node.lines!.push(lines.length);
      lines.push({ positions: new Float32Array(b.segments), colors: new Float32Array(b.segmentColors) });
    }
    if (b.autoSegments.length) {
      node.lines!.push(lines.length);
      lines.push({ positions: new Float32Array(b.autoSegments), auto: true });
    }
    if (b.hatchSegments.length) {
      node.lines!.push(lines.length);
      lines.push({ positions: new Float32Array(b.hatchSegments), colors: new Float32Array(b.hatchColors), hatch: true });
    }
    if (b.hatchAutoSegments.length) {
      node.lines!.push(lines.length);
      lines.push({ positions: new Float32Array(b.hatchAutoSegments), auto: true, hatch: true });
    }
    if (b.faces.length) {
      node.meshes.push(meshes.length);
      meshes.push({
        positions: new Float32Array(b.faces),
        colors: new Float32Array(b.faceColors),
        groups: [{ start: 0, count: b.faces.length / 3, material: 0 }],
      });
    }
    for (const t of b.texts) {
      node.texts!.push(texts.length);
      texts.push(t);
    }
    if (node.meshes.length || node.lines!.length || node.texts!.length) root.children.push(node);
  }

  if (!root.children.length) return null;

  return {
    name: layoutName,
    root,
    meshes,
    materials: [{ color: [1, 1, 1], opacity: 1, doubleSided: true, vertexColors: true }],
    textures: [],
    lines,
    texts,
    circles,
    originOffset,
  };
}

export function drawingToDoc(data: DrawingData, fileName: string): ModelDoc {
  // 按 ModelSpace / PaperSpace 布局分流图元
  const modelEntities: DrawingEntity[] = [];
  const paperMap = new Map<string, DrawingEntity[]>();

  // 建立 blockHandle → layoutName 映射
  const handleToLayout = new Map<string, string>();
  let defaultPaperName = 'PaperSpace';
  for (const l of data.layouts) {
    if (!l.isModel) {
      if (defaultPaperName === 'PaperSpace') defaultPaperName = l.name;
      if (l.blockRecordHandle) handleToLayout.set(l.blockRecordHandle.toUpperCase(), l.name);
      if (l.blockName) handleToLayout.set(l.blockName.toLowerCase(), l.name);
    }
  }

  for (const e of data.entities) {
    if (!e.paperSpace) {
      modelEntities.push(e);
    } else {
      const lName =
        e.layout ||
        (e.ownerHandle ? handleToLayout.get(e.ownerHandle.toUpperCase()) : undefined) ||
        defaultPaperName;
      let list = paperMap.get(lName);
      if (!list) {
        list = [];
        paperMap.set(lName, list);
      }
      list.push(e);
    }
  }

  // 补充只在 BLOCKS 里存放实体、而 ENTITIES 未直接列出的非激活 PaperSpace 布局
  for (const l of data.layouts) {
    if (l.isModel || !l.blockName) continue;
    if (paperMap.has(l.name)) continue;
    const block = data.blocks.get(l.blockName.toLowerCase());
    if (block && block.entities.length) {
      paperMap.set(l.name, block.entities);
    }
  }

  const builtLayouts: DocLayout[] = [];
  const modelDoc = convertEntityListToLayout(data, modelEntities, 'Model', fileName);
  if (modelDoc) builtLayouts.push(modelDoc);

  // 按 LAYOUT tabOrder 排序纸张布局
  const orderedPaperNames = [
    ...data.layouts.filter((l) => !l.isModel && paperMap.has(l.name)).map((l) => l.name),
    ...[...paperMap.keys()].filter((k) => !data.layouts.some((l) => l.name === k)),
  ];
  for (const pName of orderedPaperNames) {
    const ents = paperMap.get(pName);
    if (!ents?.length) continue;
    const built = convertEntityListToLayout(data, ents, pName, fileName);
    if (built) builtLayouts.push(built);
  }

  if (!builtLayouts.length) throw new Error('The drawing contains no supported entities');

  const active = builtLayouts[0];
  const warnings: ModelDoc['warnings'] = [];
  const totalTexts = active.texts?.length ?? 0;
  if (totalTexts > MAX_LAYOUT_TEXTS) {
    warnings.push({ key: 'warn.tooManyTexts', params: { count: totalTexts, shown: MAX_LAYOUT_TEXTS } });
  }

  const units = Number(data.header.insUnits);
  const doc: ModelDoc = {
    root: active.root,
    meshes: active.meshes,
    materials: active.materials,
    textures: active.textures,
    lines: active.lines,
    texts: active.texts,
    circles: active.circles,
    originOffset: active.originOffset,
    activeLayout: active.name,
    layouts: builtLayouts.length > 1 ? builtLayouts : undefined,
    unit: INSUNITS[units] ?? 'unknown',
    drawingData: data,
    warnings,
  };
  return doc;
}

export function dxfToDoc(text: string, fileName: string): ModelDoc {
  return drawingToDoc(parseDxfText(text), fileName);
}

export function parseDxfBytesToDoc(bytes: Uint8Array, fileName: string): ModelDoc {
  return drawingToDoc(parseDxfBytes(bytes), fileName);
}
