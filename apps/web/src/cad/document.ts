import * as THREE from 'three';
import {
  ACI_COLORS,
  bulgeArcInfo,
  drawingToDoc,
  ocsMatrix,
  type DrawingBlock,
  type DrawingData,
  type DrawingEntity,
  type DrawingHeader,
  type DrawingLayer,
  type DrawingLayout,
  type DrawingLType,
} from '@shibalens/loaders/dxf';
import {
  add,
  ccwSweep,
  dist,
  entityBBox,
  entityInBox,
  hitTestEntity,
  mirrorPt,
  normAngle,
  rotatePt,
  scaleV,
  sub,
} from './geometry2d';
import { convertPathToBiArcPolyline, pathToDxfSpline } from './pen';
import type {
  BBox,
  CadArcEntity,
  CadCircleEntity,
  CadEntity,
  CadEntityInput,
  CadLayer,
  CadLineEntity,
  CadPathEntity,
  CadPolylineEntity,
  CadRawEntity,
  GripPoint,
  Vec2,
} from './types';

function layerColorFromIr(layer: DrawingLayer | undefined): string {
  if (layer?.trueColor !== undefined) {
    return `#${(layer.trueColor & 0xffffff).toString(16).padStart(6, '0')}`;
  }
  const n = Math.abs(layer?.colorNumber ?? 7);
  if (n === 7 || n === 0 || n === 255) return 'auto';
  const c = ACI_COLORS[n];
  if (!c) return 'auto';
  return `#${c.map((v) => Math.round(v).toString(16).padStart(2, '0')).join('')}`;
}

export function hexToTrueColor(hex: string): { colorNumber: number; trueColor?: number } {
  if (hex === 'auto') return { colorNumber: 7 };
  const clean = hex.trim().toLowerCase();
  if (!/^#[0-9a-f]{6}$/.test(clean)) return { colorNumber: 7 };
  const r = parseInt(clean.slice(1, 3), 16);
  const g = parseInt(clean.slice(3, 5), 16);
  const b = parseInt(clean.slice(5, 7), 16);
  // 匹配标准 ACI 主色
  let bestAci = 7;
  for (let i = 1; i <= 255; i++) {
    const c = ACI_COLORS[i];
    if (c && c[0] === r && c[1] === g && c[2] === b) {
      bestAci = i;
      break;
    }
  }
  const trueColor = (r << 16) | (g << 8) | b;
  return { colorNumber: bestAci, trueColor };
}

function cloneEntityRaw(e: CadEntity, newId: number): CadEntity {
  const base = structuredClone(e);
  base.id = newId;
  return base;
}

function buildRawPreview(raw: DrawingEntity, baseData: DrawingData): { previewSegments: number[]; bbox: BBox } {
  try {
    const singleDoc = drawingToDoc(
      {
        header: baseData.header,
        layers: baseData.layers,
        ltypes: baseData.ltypes,
        blocks: baseData.blocks,
        entities: [raw],
        layouts: [],
        blockHandles: baseData.blockHandles,
      },
      'raw',
    );
    const off = singleDoc.originOffset ?? [0, 0, 0];
    const segs: number[] = [];
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    const bump = (x: number, y: number) => {
      if (x < minX) minX = x;
      if (y < minY) minY = y;
      if (x > maxX) maxX = x;
      if (y > maxY) maxY = y;
    };
    for (const l of singleDoc.lines ?? []) {
      const p = l.positions;
      for (let i = 0; i + 5 < p.length; i += 6) {
        const x1 = p[i] + off[0];
        const y1 = p[i + 1] + off[1];
        const x2 = p[i + 3] + off[0];
        const y2 = p[i + 4] + off[1];
        segs.push(x1, y1, x2, y2);
        bump(x1, y1);
        bump(x2, y2);
      }
    }
    return {
      previewSegments: segs,
      bbox: Number.isFinite(minX) ? { minX, minY, maxX, maxY } : { minX: 0, minY: 0, maxX: 0, maxY: 0 },
    };
  } catch {
    return { previewSegments: [], bbox: { minX: 0, minY: 0, maxX: 0, maxY: 0 } };
  }
}

function transformRawEntity(raw: DrawingEntity, fn: (p: Vec2) => Vec2): DrawingEntity {
  const c = structuredClone(raw);
  const mapV3 = (v: { x: number; y: number; z: number }) => {
    const p = fn({ x: v.x, y: v.y });
    v.x = p.x;
    v.y = p.y;
  };
  if ('start' in c && c.start) mapV3(c.start);
  if ('end' in c && c.end) mapV3(c.end);
  if ('position' in c && c.position) mapV3(c.position);
  if ('center' in c && c.center) mapV3(c.center);
  if ('vertices' in c && Array.isArray(c.vertices)) {
    for (const v of c.vertices) {
      const p = fn({ x: v.x, y: v.y });
      v.x = p.x;
      v.y = p.y;
    }
  }
  if ('corners' in c && Array.isArray(c.corners)) {
    for (const pt of c.corners) mapV3(pt);
  }
  return c;
}

interface Snapshot {
  layers: CadLayer[];
  entities: CadEntity[];
}

export class CadDocument {
  header: DrawingHeader;
  ltypes: Map<string, DrawingLType>;
  blocks: Map<string, DrawingBlock>;
  layouts: DrawingLayout[];
  blockHandles: Map<string, string>;
  paperEntities: DrawingEntity[];
  layers: CadLayer[];
  entities: CadEntity[];

  private nextId = 1;
  private nextGroupId = 1;
  private undoStack: Snapshot[] = [];
  private redoStack: Snapshot[] = [];
  dirty = false;

  constructor(init?: Partial<CadDocument>) {
    this.header = init?.header ? { ...init.header } : { insUnits: 4, ltScale: 1, acadVer: 'AC1015' };
    this.ltypes = init?.ltypes ? new Map(init.ltypes) : new Map();
    this.blocks = init?.blocks ? new Map(init.blocks) : new Map();
    this.layouts = init?.layouts ? [...init.layouts] : [];
    this.blockHandles = init?.blockHandles ? new Map(init.blockHandles) : new Map();
    this.paperEntities = init?.paperEntities ? [...init.paperEntities] : [];
    this.layers = init?.layers ? [...init.layers] : [{ name: '0', color: 'auto', colorNumber: 7, visible: true, locked: false }];
    this.entities = init?.entities ? [...init.entities] : [];
  }

  allocId(): number {
    return this.nextId++;
  }

  static createBlank(unit: 'mm' | 'inch' = 'mm'): CadDocument {
    return new CadDocument({
      header: { insUnits: unit === 'inch' ? 1 : 4, ltScale: 1, acadVer: 'AC1015' },
      layers: [
        { name: '0', color: 'auto', colorNumber: 7, visible: true, locked: false },
        { name: 'Outline', color: '#00c8ff', colorNumber: 4, visible: true, locked: false },
        { name: 'Cut', color: '#ff4d4f', colorNumber: 1, visible: true, locked: false },
      ],
      entities: [],
    });
  }

  static fromDrawingData(data: DrawingData): CadDocument {
    const doc = new CadDocument({
      header: data.header,
      ltypes: data.ltypes,
      blocks: data.blocks,
      layouts: data.layouts,
      blockHandles: data.blockHandles,
      paperEntities: data.entities.filter((e) => !!e.paperSpace),
      layers: [],
      entities: [],
    });

    const layerMap = new Map<string, CadLayer>();
    for (const l of data.layers.values()) {
      const cl: CadLayer = {
        name: l.name,
        color: layerColorFromIr(l),
        colorNumber: l.colorNumber,
        trueColor: l.trueColor,
        visible: !l.frozen && !l.off,
        locked: false,
        lineTypeName: l.lineTypeName,
      };
      layerMap.set(l.name.toLowerCase(), cl);
      doc.layers.push(cl);
    }

    const ensureLayer = (rawName: string): string => {
      const name = rawName || '0';
      const key = name.toLowerCase();
      const existing = layerMap.get(key);
      if (existing) return existing.name;
      const cl: CadLayer = { name, color: 'auto', colorNumber: 7, visible: true, locked: false };
      layerMap.set(key, cl);
      doc.layers.push(cl);
      return cl.name;
    };

    ensureLayer('0');

    const applyMat2D = (x: number, y: number, z: number, mat: THREE.Matrix4): Vec2 => {
      const e = mat.elements;
      return {
        x: e[0] * x + e[4] * y + e[8] * z + e[12],
        y: e[1] * x + e[5] * y + e[9] * z + e[13],
      };
    };

    const normalizePolylineVertices = (
      rawVerts: { x: number; y: number; bulge?: number }[],
      closed: boolean,
    ): { vertices: { x: number; y: number; bulge?: number }[]; closed: boolean } => {
      const cleaned: { x: number; y: number; bulge?: number }[] = [];
      for (const v of rawVerts) {
        if (cleaned.length > 0) {
          const prev = cleaned[cleaned.length - 1];
          if (Math.hypot(v.x - prev.x, v.y - prev.y) < 1e-5) {
            if (v.bulge && Math.abs(v.bulge) > 1e-7) prev.bulge = v.bulge;
            continue;
          }
        }
        cleaned.push(v.bulge && Math.abs(v.bulge) > 1e-7 ? { x: v.x, y: v.y, bulge: v.bulge } : { x: v.x, y: v.y });
      }
      let isClosed = closed;
      if (cleaned.length >= 3) {
        const first = cleaned[0];
        const last = cleaned[cleaned.length - 1];
        if (Math.hypot(first.x - last.x, first.y - last.y) < 1e-4) {
          cleaned.pop();
          isClosed = true;
        }
      }
      return { vertices: cleaned, closed: isClosed };
    };

    const visitEntity = (e: DrawingEntity, parentMat: THREE.Matrix4, parentLayer: string | undefined, depth: number) => {
      if (e.visible === false || depth > 16) return;
      const effectiveLayer = !e.layer || e.layer === '0' ? parentLayer ?? '0' : e.layer;
      const layer = ensureLayer(effectiveLayer);
      const ocs = ocsMatrix(e.extrusion);
      const worldMat = e.extrusion ? new THREE.Matrix4().multiplyMatrices(parentMat, ocs) : parentMat;
      const me = worldMat.elements;
      // 行列式（XY 平面）为负表示镜像翻转（例如 INSERT scaleX=-1 或 extrusion.z=-1）
      const detXY = me[0] * me[5] - me[1] * me[4];
      const mirrored = detXY < 0;
      const sx = Math.hypot(me[0], me[1]) || 1;
      const sy = Math.hypot(me[4], me[5]) || 1;
      const uniformScale = Math.abs(sx - sy) <= 1e-4 * Math.max(sx, sy) ? sx : null;
      const rotZ = Math.atan2(me[1], me[0]);

      const common = {
        id: doc.allocId(),
        layer,
        colorNumber: e.colorNumber,
        trueColor: e.trueColor,
        lineTypeName: e.lineTypeName,
        visible: e.visible,
      };

      switch (e.type) {
        case 'INSERT': {
          const block = data.blocks.get(e.block.toLowerCase());
          if (!block || !block.entities.length) return;
          const isx = e.scaleX || 1;
          const isy = e.scaleY || 1;
          const isz = e.scaleZ || 1;
          const rad = (e.rotationDeg * Math.PI) / 180;
          const cosR = Math.cos(rad);
          const sinR = Math.sin(rad);
          const rows = Math.max(1, e.rowCount);
          const cols = Math.max(1, e.columnCount);
          const baseMat = new THREE.Matrix4().makeTranslation(-block.basePoint.x, -block.basePoint.y, -block.basePoint.z);

          for (let r = 0; r < rows; r++) {
            for (let c = 0; c < cols; c++) {
              const ox = e.position.x + c * e.columnSpacing * cosR - r * e.rowSpacing * sinR;
              const oy = e.position.y + c * e.columnSpacing * sinR + r * e.rowSpacing * cosR;
              const oz = e.position.z;
              const localMat = new THREE.Matrix4()
                .makeTranslation(ox, oy, oz)
                .multiply(new THREE.Matrix4().makeRotationZ(rad))
                .multiply(new THREE.Matrix4().makeScale(isx, isy, isz))
                .multiply(baseMat);
              const combined = new THREE.Matrix4().multiplyMatrices(worldMat, localMat);
              for (const child of block.entities) {
                visitEntity(child, combined, layer, depth + 1);
              }
            }
          }
          if (e.attribs?.length) {
            for (const attr of e.attribs) visitEntity(attr, parentMat, layer, depth + 1);
          }
          return;
        }

        case 'LINE': {
          doc.entities.push({
            ...common,
            type: 'LINE',
            start: applyMat2D(e.start.x, e.start.y, e.start.z, worldMat),
            end: applyMat2D(e.end.x, e.end.y, e.end.z, worldMat),
          });
          break;
        }

        case 'LWPOLYLINE': {
          const transformed = e.vertices.map((v) => {
            const p = applyMat2D(v.x, v.y, e.elevation, worldMat);
            const b = v.bulge ? (mirrored ? -v.bulge : v.bulge) : undefined;
            return b ? { x: p.x, y: p.y, bulge: b } : { x: p.x, y: p.y };
          });
          const norm = normalizePolylineVertices(transformed, e.closed);
          if (norm.vertices.length >= 2) {
            doc.entities.push({ ...common, type: 'LWPOLYLINE', vertices: norm.vertices, closed: norm.closed });
          }
          break;
        }

        case 'POLYLINE': {
          if (!e.polyfaceMesh && !e.polygonMesh && e.vertices.length >= 2) {
            const transformed = e.vertices.map((v) => {
              const p = applyMat2D(v.x, v.y, v.z ?? e.elevation, worldMat);
              const b = v.bulge ? (mirrored ? -v.bulge : v.bulge) : undefined;
              return b ? { x: p.x, y: p.y, bulge: b } : { x: p.x, y: p.y };
            });
            const norm = normalizePolylineVertices(transformed, e.closed);
            if (norm.vertices.length >= 2) {
              doc.entities.push({ ...common, type: 'LWPOLYLINE', vertices: norm.vertices, closed: norm.closed });
            }
          } else {
            const pv = buildRawPreview(e, data);
            doc.entities.push({ ...common, type: 'RAW', raw: structuredClone(e), ...pv });
          }
          break;
        }

        case 'CIRCLE': {
          if (e.radius <= 0) break;
          const center = applyMat2D(e.center.x, e.center.y, e.center.z, worldMat);
          if (uniformScale !== null) {
            doc.entities.push({ ...common, type: 'CIRCLE', center, radius: e.radius * uniformScale });
          } else {
            const tip = applyMat2D(e.center.x + e.radius, e.center.y, e.center.z, worldMat);
            const minTip = applyMat2D(e.center.x, e.center.y + e.radius, e.center.z, worldMat);
            const rx = Math.hypot(tip.x - center.x, tip.y - center.y) || e.radius;
            const ry = Math.hypot(minTip.x - center.x, minTip.y - center.y) || e.radius;
            doc.entities.push({
              ...common,
              type: 'ELLIPSE',
              center,
              major: { x: tip.x - center.x, y: tip.y - center.y },
              axisRatio: ry / rx,
              startAngle: 0,
              endAngle: Math.PI * 2,
            });
          }
          break;
        }

        case 'ARC': {
          if (e.radius <= 0) break;
          const center = applyMat2D(e.center.x, e.center.y, e.center.z, worldMat);
          if (uniformScale !== null) {
            const r = e.radius * uniformScale;
            const sweep = normAngle(e.endAngle - e.startAngle) || Math.PI * 2;
            const pS = applyMat2D(e.center.x + Math.cos(e.startAngle) * e.radius, e.center.y + Math.sin(e.startAngle) * e.radius, e.center.z, worldMat);
            const mid = e.startAngle + sweep * 0.5;
            const pM = applyMat2D(e.center.x + Math.cos(mid) * e.radius, e.center.y + Math.sin(mid) * e.radius, e.center.z, worldMat);
            const pE = applyMat2D(e.center.x + Math.cos(e.endAngle) * e.radius, e.center.y + Math.sin(e.endAngle) * e.radius, e.center.z, worldMat);
            const aS = Math.atan2(pS.y - center.y, pS.x - center.x);
            const aM = Math.atan2(pM.y - center.y, pM.x - center.x);
            const aE = Math.atan2(pE.y - center.y, pE.x - center.x);
            const ccwE = normAngle(aE - aS);
            const ccwM = normAngle(aM - aS);
            if (ccwM <= ccwE + 1e-4) {
              doc.entities.push({ ...common, type: 'ARC', center, radius: r, startAngle: aS, endAngle: aE });
            } else {
              doc.entities.push({ ...common, type: 'ARC', center, radius: r, startAngle: aE, endAngle: aS });
            }
          } else {
            const p0 = applyMat2D(e.center.x + e.radius, e.center.y, e.center.z, worldMat);
            const p1 = applyMat2D(e.center.x, e.center.y + e.radius, e.center.z, worldMat);
            const rx = Math.hypot(p0.x - center.x, p0.y - center.y) || e.radius;
            const ry = Math.hypot(p1.x - center.x, p1.y - center.y) || e.radius;
            doc.entities.push({
              ...common,
              type: 'ELLIPSE',
              center,
              major: { x: p0.x - center.x, y: p0.y - center.y },
              axisRatio: ry / rx,
              startAngle: e.startAngle,
              endAngle: e.endAngle,
            });
          }
          break;
        }

        case 'ELLIPSE': {
          const center = applyMat2D(e.center.x, e.center.y, e.center.z, worldMat);
          const tip = applyMat2D(e.center.x + e.major.x, e.center.y + e.major.y, e.center.z + e.major.z, worldMat);
          doc.entities.push({
            ...common,
            type: 'ELLIPSE',
            center,
            major: { x: tip.x - center.x, y: tip.y - center.y },
            axisRatio: e.axisRatio,
            startAngle: e.startAngle,
            endAngle: e.endAngle,
          });
          break;
        }

        case 'SPLINE':
          doc.entities.push({
            ...common,
            type: 'SPLINE',
            degree: e.degree,
            closed: e.closed,
            knots: [...e.knots],
            controlPoints: e.controlPoints.map((p) => applyMat2D(p.x, p.y, p.z, worldMat)),
            weights: [...e.weights],
            fitPoints: e.fitPoints.map((p) => applyMat2D(p.x, p.y, p.z, worldMat)),
          });
          break;

        case 'TEXT':
          doc.entities.push({
            ...common,
            type: 'TEXT',
            text: e.string,
            position: applyMat2D(e.position.x, e.position.y, e.position.z, worldMat),
            height: e.height * sy,
            rotationDeg: e.rotationDeg + (rotZ * 180) / Math.PI,
          });
          break;

        case 'MTEXT':
          doc.entities.push({
            ...common,
            type: 'TEXT',
            text: e.string,
            position: applyMat2D(e.position.x, e.position.y, e.position.z, worldMat),
            height: e.height * sy,
            rotationDeg: (e.rotationDeg ?? 0) + (rotZ * 180) / Math.PI,
          });
          break;

        default: {
          const cloned = transformRawEntity(e, (p) => applyMat2D(p.x, p.y, 0, worldMat));
          const pv = buildRawPreview(cloned, data);
          doc.entities.push({ ...common, type: 'RAW', raw: cloned, ...pv });
          break;
        }
      }
    };

    const identity = new THREE.Matrix4();
    for (const e of data.entities) {
      if (e.paperSpace || e.visible === false) continue;
      visitEntity(e, identity, undefined, 0);
    }

    return doc;
  }

  toDrawingData(): DrawingData {
    const layersMap = new Map<string, DrawingLayer>();
    for (const l of this.layers) {
      layersMap.set(l.name.toLowerCase(), {
        name: l.name,
        colorNumber: l.colorNumber ?? 7,
        trueColor: l.trueColor,
        frozen: false,
        off: !l.visible,
        lineTypeName: l.lineTypeName,
      });
    }

    const layerOrderIdx = new Map<string, number>();
    this.layers.forEach((l, i) => layerOrderIdx.set(l.name.toLowerCase(), i));

    const outEntities: DrawingEntity[] = [];
    const sorted = [...this.entities].sort(
      (a, b) => (layerOrderIdx.get(a.layer.toLowerCase()) ?? 9999) - (layerOrderIdx.get(b.layer.toLowerCase()) ?? 9999),
    );

    for (const e of sorted) {
      const common = {
        layer: e.layer,
        colorNumber: e.colorNumber,
        trueColor: e.trueColor,
        lineTypeName: e.lineTypeName,
        visible: e.visible,
      };
      switch (e.type) {
        case 'LINE':
          outEntities.push({
            ...common,
            type: 'LINE',
            start: { x: e.start.x, y: e.start.y, z: 0 },
            end: { x: e.end.x, y: e.end.y, z: 0 },
          });
          break;
        case 'LWPOLYLINE':
          outEntities.push({
            ...common,
            type: 'LWPOLYLINE',
            closed: e.closed,
            elevation: 0,
            vertices: e.vertices.map((v) => (v.bulge ? { x: v.x, y: v.y, bulge: v.bulge } : { x: v.x, y: v.y })),
          });
          break;
        case 'PATH':
          outEntities.push(pathToDxfSpline(e));
          break;
        case 'CIRCLE':
          outEntities.push({
            ...common,
            type: 'CIRCLE',
            center: { x: e.center.x, y: e.center.y, z: 0 },
            radius: e.radius,
          });
          break;
        case 'ARC':
          outEntities.push({
            ...common,
            type: 'ARC',
            center: { x: e.center.x, y: e.center.y, z: 0 },
            radius: e.radius,
            startAngle: e.startAngle,
            endAngle: e.endAngle,
          });
          break;
        case 'ELLIPSE':
          outEntities.push({
            ...common,
            type: 'ELLIPSE',
            center: { x: e.center.x, y: e.center.y, z: 0 },
            major: { x: e.major.x, y: e.major.y, z: 0 },
            axisRatio: e.axisRatio,
            startAngle: e.startAngle,
            endAngle: e.endAngle,
          });
          break;
        case 'SPLINE':
          outEntities.push({
            ...common,
            type: 'SPLINE',
            degree: e.degree,
            closed: e.closed,
            knots: [...e.knots],
            controlPoints: e.controlPoints.map((p) => ({ x: p.x, y: p.y, z: 0 })),
            weights: [...e.weights],
            fitPoints: e.fitPoints.map((p) => ({ x: p.x, y: p.y, z: 0 })),
          });
          break;
        case 'TEXT':
          outEntities.push({
            ...common,
            type: 'TEXT',
            string: e.text,
            position: { x: e.position.x, y: e.position.y, z: 0 },
            height: e.height,
            rotationDeg: e.rotationDeg,
            hAlign: 0,
            vAlign: 0,
          });
          break;
        case 'RAW': {
          const rawCopy = structuredClone(e.raw);
          rawCopy.layer = e.layer;
          if (e.colorNumber !== undefined) rawCopy.colorNumber = e.colorNumber;
          if (e.trueColor !== undefined) rawCopy.trueColor = e.trueColor;
          outEntities.push(rawCopy);
          break;
        }
      }
    }

    for (const pe of this.paperEntities) outEntities.push(pe);

    return {
      header: { ...this.header },
      layers: layersMap,
      ltypes: new Map(this.ltypes),
      blocks: new Map(this.blocks),
      entities: outEntities,
      layouts: [...this.layouts],
      blockHandles: new Map(this.blockHandles),
    };
  }

  // ───────────────────────── Undo / Redo ─────────────────────────

  private takeSnapshot(): Snapshot {
    return {
      layers: structuredClone(this.layers),
      entities: structuredClone(this.entities),
    };
  }

  saveUndo(): void {
    this.undoStack.push(this.takeSnapshot());
    if (this.undoStack.length > 60) this.undoStack.shift();
    this.redoStack = [];
    this.dirty = true;
  }

  undo(): boolean {
    const snap = this.undoStack.pop();
    if (!snap) return false;
    this.redoStack.push(this.takeSnapshot());
    this.layers = snap.layers;
    this.entities = snap.entities;
    this.dirty = true;
    return true;
  }

  redo(): boolean {
    const snap = this.redoStack.pop();
    if (!snap) return false;
    this.undoStack.push(this.takeSnapshot());
    this.layers = snap.layers;
    this.entities = snap.entities;
    this.dirty = true;
    return true;
  }

  canUndo(): boolean {
    return this.undoStack.length > 0;
  }

  canRedo(): boolean {
    return this.redoStack.length > 0;
  }

  markSaved(): void {
    this.dirty = false;
  }

  // ───────────────────────── 图层管理 ─────────────────────────

  getLayer(name: string): CadLayer | undefined {
    const k = name.toLowerCase();
    return this.layers.find((l) => l.name.toLowerCase() === k);
  }

  isLayerEditable(name: string): boolean {
    const l = this.getLayer(name);
    return l ? l.visible && !l.locked : true;
  }

  addLayer(name: string, color = '#00c8ff'): CadLayer {
    const trimmed = name.trim() || 'Layer';
    let unique = trimmed;
    let i = 1;
    while (this.getLayer(unique)) unique = `${trimmed}_${i++}`;
    const { colorNumber, trueColor } = hexToTrueColor(color);
    const layer: CadLayer = { name: unique, color, colorNumber, trueColor, visible: true, locked: false };
    this.saveUndo();
    this.layers.push(layer);
    return layer;
  }

  renameLayer(oldName: string, newName: string): boolean {
    const target = this.getLayer(oldName);
    const trimmed = newName.trim();
    if (!target || !trimmed || oldName.toLowerCase() === '0') return false;
    const conflict = this.getLayer(trimmed);
    if (conflict && conflict !== target) return false;
    this.saveUndo();
    const oldLow = target.name.toLowerCase();
    target.name = trimmed;
    for (const e of this.entities) {
      if (e.layer.toLowerCase() === oldLow) e.layer = trimmed;
    }
    return true;
  }

  setLayerColor(name: string, color: string): void {
    const l = this.getLayer(name);
    if (!l) return;
    this.saveUndo();
    const { colorNumber, trueColor } = hexToTrueColor(color);
    l.color = color;
    l.colorNumber = colorNumber;
    l.trueColor = trueColor;
  }

  setLayerVisible(name: string, visible: boolean): void {
    const l = this.getLayer(name);
    if (!l || l.visible === visible) return;
    this.saveUndo();
    l.visible = visible;
  }

  setLayerLocked(name: string, locked: boolean): void {
    const l = this.getLayer(name);
    if (!l || l.locked === locked) return;
    this.saveUndo();
    l.locked = locked;
  }

  isolateLayer(name: string): void {
    const k = name.toLowerCase();
    this.saveUndo();
    for (const l of this.layers) l.visible = l.name.toLowerCase() === k;
  }

  showAllLayers(): void {
    this.saveUndo();
    for (const l of this.layers) l.visible = true;
  }

  hideAllLayers(): void {
    this.saveUndo();
    for (const l of this.layers) l.visible = false;
  }

  moveLayer(fromIndex: number, toIndex: number): boolean {
    if (fromIndex < 0 || fromIndex >= this.layers.length || toIndex < 0 || toIndex >= this.layers.length || fromIndex === toIndex) {
      return false;
    }
    this.saveUndo();
    const [moved] = this.layers.splice(fromIndex, 1);
    this.layers.splice(toIndex, 0, moved);
    return true;
  }

  moveLayerTo(name: string, position: 'up' | 'down' | 'top' | 'bottom'): boolean {
    const idx = this.layers.findIndex((l) => l.name.toLowerCase() === name.toLowerCase());
    if (idx < 0) return false;
    if (position === 'up') return this.moveLayer(idx, Math.max(0, idx - 1));
    if (position === 'down') return this.moveLayer(idx, Math.min(this.layers.length - 1, idx + 1));
    if (position === 'top') return this.moveLayer(idx, 0);
    return this.moveLayer(idx, this.layers.length - 1);
  }

  deleteLayer(name: string, targetLayer = '0'): boolean {
    if (name.toLowerCase() === '0') return false;
    const idx = this.layers.findIndex((l) => l.name.toLowerCase() === name.toLowerCase());
    if (idx < 0) return false;
    const dest = this.getLayer(targetLayer)?.name ?? '0';
    this.saveUndo();
    const low = name.toLowerCase();
    for (const e of this.entities) {
      if (e.layer.toLowerCase() === low) e.layer = dest;
    }
    this.layers.splice(idx, 1);
    return true;
  }

  // ───────────────────────── 实体查询与增删改 ─────────────────────────

  getEntity(id: number): CadEntity | undefined {
    return this.entities.find((e) => e.id === id);
  }

  getEntities(ids: Iterable<number>): CadEntity[] {
    const set = ids instanceof Set ? ids : new Set(ids);
    return this.entities.filter((e) => set.has(e.id));
  }

  /** 按图层排列顺序返回当前可见实体（决定画布渲染与点击命中优先级） */
  orderedVisibleEntities(): CadEntity[] {
    const vis = new Map<string, { idx: number; visible: boolean }>();
    this.layers.forEach((l, i) => vis.set(l.name.toLowerCase(), { idx: i, visible: l.visible }));
    return this.entities
      .filter((e) => vis.get(e.layer.toLowerCase())?.visible !== false)
      .sort((a, b) => (vis.get(b.layer.toLowerCase())?.idx ?? 0) - (vis.get(a.layer.toLowerCase())?.idx ?? 0));
  }

  addEntity(entityWithoutId: CadEntityInput, recordUndo = true): CadEntity {
    if (recordUndo) this.saveUndo();
    const entity = { ...entityWithoutId, id: this.allocId() } as CadEntity;
    this.entities.push(entity);
    return entity;
  }

  addEntities(list: CadEntityInput[], recordUndo = true): CadEntity[] {
    if (!list.length) return [];
    if (recordUndo) this.saveUndo();
    const created: CadEntity[] = [];
    for (const item of list) {
      const entity = { ...item, id: this.allocId() } as CadEntity;
      this.entities.push(entity);
      created.push(entity);
    }
    return created;
  }

  removeEntities(ids: Iterable<number>, recordUndo = true): number {
    const set = ids instanceof Set ? ids : new Set(ids);
    const toDelete = this.entities.filter((e) => set.has(e.id) && this.isLayerEditable(e.layer));
    if (!toDelete.length) return 0;
    if (recordUndo) this.saveUndo();
    const delSet = new Set(toDelete.map((e) => e.id));
    this.entities = this.entities.filter((e) => !delSet.has(e.id));
    return delSet.size;
  }

  moveEntitiesToLayer(ids: Iterable<number>, layerName: string): number {
    const target = this.getLayer(layerName);
    if (!target) return 0;
    const set = ids instanceof Set ? ids : new Set(ids);
    const list = this.entities.filter((e) => set.has(e.id));
    if (!list.length) return 0;
    this.saveUndo();
    for (const e of list) e.layer = target.name;
    return list.length;
  }

  copyEntitiesToLayer(ids: Iterable<number>, layerName: string): CadEntity[] {
    const target = this.getLayer(layerName);
    if (!target) return [];
    const set = ids instanceof Set ? ids : new Set(ids);
    const list = this.entities.filter((e) => set.has(e.id));
    if (!list.length) return [];
    this.saveUndo();
    const copies: CadEntity[] = [];
    for (const e of list) {
      const c = cloneEntityRaw(e, this.allocId());
      c.layer = target.name;
      this.entities.push(c);
      copies.push(c);
    }
    return copies;
  }

  cloneEntity(e: CadEntity): CadEntity {
    return cloneEntityRaw(e, this.allocId());
  }

  /** 将实体按给定点映射函数就地变换 */
  transformEntities(ids: Iterable<number>, fn: (p: Vec2) => Vec2, extra?: { angleRad?: number; scale?: number; mirror?: boolean }, recordUndo = true): void {
    const set = ids instanceof Set ? ids : new Set(ids);
    const targets = this.entities.filter((e) => set.has(e.id) && this.isLayerEditable(e.layer));
    if (!targets.length) return;
    if (recordUndo) this.saveUndo();
    const angle = extra?.angleRad ?? 0;
    const sc = extra?.scale ?? 1;
    const mirror = !!extra?.mirror;

    for (const e of targets) {
      switch (e.type) {
        case 'LINE':
          e.start = fn(e.start);
          e.end = fn(e.end);
          break;
        case 'LWPOLYLINE':
          for (const v of e.vertices) {
            const np = fn(v);
            v.x = np.x;
            v.y = np.y;
            if (mirror && v.bulge) v.bulge = -v.bulge;
          }
          break;
        case 'PATH':
          for (const node of e.nodes) {
            const np = fn(node);
            node.x = np.x;
            node.y = np.y;
            if (node.inHandle) node.inHandle = fn(node.inHandle);
            if (node.outHandle) node.outHandle = fn(node.outHandle);
          }
          break;
        case 'CIRCLE':
          e.center = fn(e.center);
          e.radius = Math.abs(e.radius * sc);
          break;
        case 'ARC': {
          e.center = fn(e.center);
          e.radius = Math.abs(e.radius * sc);
          if (mirror) {
            const pS = fn({ x: Math.cos(e.startAngle), y: Math.sin(e.startAngle) });
            const pE = fn({ x: Math.cos(e.endAngle), y: Math.sin(e.endAngle) });
            const c0 = fn({ x: 0, y: 0 });
            const aS = Math.atan2(pS.y - c0.y, pS.x - c0.x);
            const aE = Math.atan2(pE.y - c0.y, pE.x - c0.x);
            e.startAngle = aE;
            e.endAngle = aS;
          } else if (angle) {
            e.startAngle = normAngle(e.startAngle + angle);
            e.endAngle = normAngle(e.endAngle + angle);
          }
          break;
        }
        case 'ELLIPSE': {
          const c0 = { ...e.center };
          const tip = add(e.center, e.major);
          e.center = fn(c0);
          e.major = sub(fn(tip), e.center);
          break;
        }
        case 'SPLINE':
          e.controlPoints = e.controlPoints.map(fn);
          e.fitPoints = e.fitPoints.map(fn);
          break;
        case 'TEXT':
          e.position = fn(e.position);
          e.height = Math.abs(e.height * sc);
          if (angle) e.rotationDeg += (angle * 180) / Math.PI;
          break;
        case 'RAW': {
          e.raw = transformRawEntity(e.raw, fn);
          const arr = e.previewSegments;
          for (let i = 0; i + 1 < arr.length; i += 2) {
            const p = fn({ x: arr[i], y: arr[i + 1] });
            arr[i] = p.x;
            arr[i + 1] = p.y;
          }
          e.bbox = entityBBox({ ...e, type: 'RAW', bbox: { minX: 0, minY: 0, maxX: 0, maxY: 0 }, previewSegments: e.previewSegments } as CadRawEntity);
          // 从 previewSegments 重算 bbox
          let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
          for (let i = 0; i + 1 < arr.length; i += 2) {
            if (arr[i] < minX) minX = arr[i];
            if (arr[i + 1] < minY) minY = arr[i + 1];
            if (arr[i] > maxX) maxX = arr[i];
            if (arr[i + 1] > maxY) maxY = arr[i + 1];
          }
          if (Number.isFinite(minX)) e.bbox = { minX, minY, maxX, maxY };
          break;
        }
      }
    }
  }

  translateEntities(ids: Iterable<number>, dx: number, dy: number, recordUndo = true): void {
    this.transformEntities(ids, (p) => ({ x: p.x + dx, y: p.y + dy }), undefined, recordUndo);
  }

  rotateEntities(ids: Iterable<number>, center: Vec2, angleRad: number, recordUndo = true): void {
    this.transformEntities(ids, (p) => rotatePt(p, center, angleRad), { angleRad }, recordUndo);
  }

  scaleEntities(ids: Iterable<number>, center: Vec2, factor: number, recordUndo = true): void {
    this.transformEntities(
      ids,
      (p) => ({ x: center.x + (p.x - center.x) * factor, y: center.y + (p.y - center.y) * factor }),
      { scale: factor },
      recordUndo,
    );
  }

  mirrorEntities(ids: Iterable<number>, a: Vec2, b: Vec2, keepOriginal = true): CadEntity[] {
    const set = ids instanceof Set ? ids : new Set(ids);
    const list = this.entities.filter((e) => set.has(e.id) && this.isLayerEditable(e.layer));
    if (!list.length) return [];
    this.saveUndo();
    if (!keepOriginal) {
      this.transformEntities(set, (p) => mirrorPt(p, a, b), { mirror: true }, false);
      return list;
    }
    const created: CadEntity[] = [];
    for (const e of list) {
      const c = cloneEntityRaw(e, this.allocId());
      this.entities.push(c);
      this.transformEntities([c.id], (p) => mirrorPt(p, a, b), { mirror: true }, false);
      created.push(c);
    }
    return created;
  }

  /** 炸开多段线为独立 LINE / ARC，或将贝塞尔 PATH 转为 CNC 圆弧多段线 */
  explodeEntities(ids: Iterable<number>): CadEntity[] {
    const set = ids instanceof Set ? ids : new Set(ids);
    const created: CadEntity[] = [];
    const removeIds: number[] = [];
    const targets = this.entities.filter((e) => set.has(e.id) && this.isLayerEditable(e.layer));
    const polys = targets.filter((e): e is CadPolylineEntity => e.type === 'LWPOLYLINE' && e.vertices.length >= 2);
    const paths = targets.filter((e): e is CadPathEntity => e.type === 'PATH' && e.nodes.length >= 2);
    if (!polys.length && !paths.length) return [];
    this.saveUndo();
    for (const path of paths) {
      removeIds.push(path.id);
      created.push(this.addEntity(convertPathToBiArcPolyline(path, 0.05), false));
    }
    for (const poly of polys) {
      removeIds.push(poly.id);
      const n = poly.vertices.length;
      const count = poly.closed ? n : n - 1;
      for (let i = 0; i < count; i++) {
        const a = poly.vertices[i];
        const b = poly.vertices[(i + 1) % n];
        if (a.bulge && Math.abs(a.bulge) > 1e-7) {
          const info = bulgeArcInfo([a.x, a.y], [b.x, b.y], a.bulge);
          if (info) {
            const startAngle = info.sweep >= 0 ? info.startAngle : info.endAngle;
            const endAngle = info.sweep >= 0 ? info.endAngle : info.startAngle;
            const arc: Omit<CadArcEntity, 'id'> = {
              type: 'ARC',
              layer: poly.layer,
              colorNumber: poly.colorNumber,
              trueColor: poly.trueColor,
              lineTypeName: poly.lineTypeName,
              center: { x: info.cx, y: info.cy },
              radius: info.radius,
              startAngle: normAngle(startAngle),
              endAngle: normAngle(endAngle),
            };
            created.push(this.addEntity(arc, false));
            continue;
          }
        }
        const line: Omit<CadLineEntity, 'id'> = {
          type: 'LINE',
          layer: poly.layer,
          colorNumber: poly.colorNumber,
          trueColor: poly.trueColor,
          lineTypeName: poly.lineTypeName,
          start: { x: a.x, y: a.y },
          end: { x: b.x, y: b.y },
        };
        created.push(this.addEntity(line, false));
      }
    }
    const delSet = new Set(removeIds);
    this.entities = this.entities.filter((e) => !delSet.has(e.id));
    return created;
  }

  // ───────────────────────── 夹点编辑 ─────────────────────────

  getGrips(entityId: number): GripPoint[] {
    const e = this.getEntity(entityId);
    if (!e || !this.isLayerEditable(e.layer)) return [];
    switch (e.type) {
      case 'LINE':
        return [
          { entityId, gripIndex: 0, point: { ...e.start }, kind: 'endpoint' },
          { entityId, gripIndex: 1, point: { ...e.end }, kind: 'endpoint' },
          { entityId, gripIndex: 2, point: scaleV(add(e.start, e.end), 0.5), kind: 'midpoint' },
        ];
      case 'LWPOLYLINE':
        return e.vertices.map((v, i) => ({
          entityId,
          gripIndex: i,
          point: { x: v.x, y: v.y },
          kind: 'vertex' as const,
        }));
      case 'PATH':
        return e.nodes.map((node, i) => ({
          entityId,
          gripIndex: i,
          point: { x: node.x, y: node.y },
          kind: 'vertex' as const,
        }));
      case 'CIRCLE':
        return [
          { entityId, gripIndex: 0, point: { ...e.center }, kind: 'center' },
          { entityId, gripIndex: 1, point: { x: e.center.x + e.radius, y: e.center.y }, kind: 'radius' },
          { entityId, gripIndex: 2, point: { x: e.center.x, y: e.center.y + e.radius }, kind: 'radius' },
        ];
      case 'ARC': {
        const sweep = ccwSweep(e.startAngle, e.endAngle);
        const midA = e.startAngle + sweep * 0.5;
        return [
          { entityId, gripIndex: 0, point: { ...e.center }, kind: 'center' },
          { entityId, gripIndex: 1, point: { x: e.center.x + Math.cos(e.startAngle) * e.radius, y: e.center.y + Math.sin(e.startAngle) * e.radius }, kind: 'endpoint' },
          { entityId, gripIndex: 2, point: { x: e.center.x + Math.cos(e.endAngle) * e.radius, y: e.center.y + Math.sin(e.endAngle) * e.radius }, kind: 'endpoint' },
          { entityId, gripIndex: 3, point: { x: e.center.x + Math.cos(midA) * e.radius, y: e.center.y + Math.sin(midA) * e.radius }, kind: 'radius' },
        ];
      }
      case 'TEXT':
        return [{ entityId, gripIndex: 0, point: { ...e.position }, kind: 'center' }];
      default:
        return [];
    }
  }

  applyGripMove(entityId: number, gripIndex: number, pt: Vec2, recordUndo = true): void {
    const e = this.getEntity(entityId);
    if (!e || !this.isLayerEditable(e.layer)) return;
    if (recordUndo) this.saveUndo();
    switch (e.type) {
      case 'LINE':
        if (gripIndex === 0) e.start = { ...pt };
        else if (gripIndex === 1) e.end = { ...pt };
        else {
          const mid = scaleV(add(e.start, e.end), 0.5);
          const d = sub(pt, mid);
          e.start = add(e.start, d);
          e.end = add(e.end, d);
        }
        break;
      case 'LWPOLYLINE':
        if (e.vertices[gripIndex]) {
          e.vertices[gripIndex].x = pt.x;
          e.vertices[gripIndex].y = pt.y;
        }
        break;
      case 'PATH':
        if (e.nodes[gripIndex]) {
          const node = e.nodes[gripIndex];
          const dx = pt.x - node.x;
          const dy = pt.y - node.y;
          node.x = pt.x;
          node.y = pt.y;
          if (node.inHandle) {
            node.inHandle.x += dx;
            node.inHandle.y += dy;
          }
          if (node.outHandle) {
            node.outHandle.x += dx;
            node.outHandle.y += dy;
          }
        }
        break;
      case 'CIRCLE':
        if (gripIndex === 0) e.center = { ...pt };
        else e.radius = Math.max(1e-4, dist(e.center, pt));
        break;
      case 'ARC':
        if (gripIndex === 0) e.center = { ...pt };
        else if (gripIndex === 1) e.startAngle = Math.atan2(pt.y - e.center.y, pt.x - e.center.x);
        else if (gripIndex === 2) e.endAngle = Math.atan2(pt.y - e.center.y, pt.x - e.center.x);
        else if (gripIndex === 3) e.radius = Math.max(1e-4, dist(e.center, pt));
        break;
      case 'TEXT':
        e.position = { ...pt };
        break;
      default:
        break;
    }
  }

  // ───────────────────────── 拾取与框选 ─────────────────────────

  hitTest(pt: Vec2, tol: number): CadEntity | null {
    // 优先命中上方图层（orderedVisibleEntities 前面）
    const list = this.orderedVisibleEntities();
    for (const e of list) {
      if (hitTestEntity(e, pt, tol)) return e;
    }
    return null;
  }

  selectInBox(box: BBox, crossing: boolean): CadEntity[] {
    const list = this.orderedVisibleEntities();
    return list.filter((e) => !this.getLayer(e.layer)?.locked && entityInBox(e, box, crossing));
  }

  selectByLayer(layerName: string): CadEntity[] {
    const k = layerName.toLowerCase();
    return this.entities.filter((e) => e.layer.toLowerCase() === k);
  }

  // ───────────────────────── 编组管理 (Group) ─────────────────────────

  groupEntities(ids: Iterable<number>): number | null {
    const set = ids instanceof Set ? ids : new Set(ids);
    const list = this.entities.filter((e) => set.has(e.id));
    if (list.length < 2) return null;
    this.saveUndo();
    const gid = this.nextGroupId++;
    for (const e of list) e.groupId = gid;
    return gid;
  }

  ungroupEntities(ids: Iterable<number>): number {
    const set = ids instanceof Set ? ids : new Set(ids);
    const gids = new Set<number>();
    for (const e of this.entities) {
      if (set.has(e.id) && e.groupId !== undefined) gids.add(e.groupId);
    }
    if (!gids.size) return 0;
    this.saveUndo();
    let count = 0;
    for (const e of this.entities) {
      if (e.groupId !== undefined && gids.has(e.groupId)) {
        delete e.groupId;
        count++;
      }
    }
    return count;
  }

  /** 根据点击的图元自动带出同组全部成员 */
  expandGroupSelection(ids: Iterable<number>): number[] {
    const seed = new Set(ids);
    const gids = new Set<number>();
    for (const e of this.entities) {
      if (seed.has(e.id) && e.groupId !== undefined) gids.add(e.groupId);
    }
    if (!gids.size) return [...seed];
    const out = new Set(seed);
    for (const e of this.entities) {
      if (e.groupId !== undefined && gids.has(e.groupId) && this.getLayer(e.layer)?.visible !== false) {
        out.add(e.id);
      }
    }
    return [...out];
  }
}

export type { CadCircleEntity };
