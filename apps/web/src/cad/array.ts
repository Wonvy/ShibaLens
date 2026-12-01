import type { CadDocument } from './document';
import { add, entitiesBBox, normAngle, rotatePt } from './geometry2d';
import type { CadEntity, PolarArrayOptions, RectArrayOptions, Vec2 } from './types';

function mapRawCoords(c: Extract<CadEntity, { type: 'RAW' }>, fn: (p: Vec2) => Vec2): void {
  const raw = c.raw as unknown as Record<string, unknown>;
  const mapV3 = (v: { x: number; y: number; z: number } | undefined) => {
    if (!v) return;
    const p = fn({ x: v.x, y: v.y });
    v.x = p.x;
    v.y = p.y;
  };
  mapV3(raw.start as { x: number; y: number; z: number } | undefined);
  mapV3(raw.end as { x: number; y: number; z: number } | undefined);
  mapV3(raw.position as { x: number; y: number; z: number } | undefined);
  mapV3(raw.center as { x: number; y: number; z: number } | undefined);
  if (Array.isArray(raw.vertices)) {
    for (const v of raw.vertices as { x: number; y: number }[]) {
      const p = fn({ x: v.x, y: v.y });
      v.x = p.x;
      v.y = p.y;
    }
  }
  if (Array.isArray(raw.corners)) {
    for (const pt of raw.corners as { x: number; y: number; z: number }[]) mapV3(pt);
  }
}

function translateClone(doc: CadDocument, src: CadEntity, dx: number, dy: number): CadEntity {
  const c = doc.cloneEntity(src);
  applyTranslate(c, dx, dy);
  return c;
}

function applyTranslate(e: CadEntity, dx: number, dy: number): void {
  const mv = (p: Vec2) => {
    p.x += dx;
    p.y += dy;
  };
  switch (e.type) {
    case 'LINE':
      mv(e.start);
      mv(e.end);
      break;
    case 'LWPOLYLINE':
      for (const v of e.vertices) mv(v);
      break;
    case 'CIRCLE':
    case 'ARC':
    case 'ELLIPSE':
      mv(e.center);
      break;
    case 'SPLINE':
      for (const p of e.controlPoints) mv(p);
      for (const p of e.fitPoints) mv(p);
      break;
    case 'TEXT':
      mv(e.position);
      break;
    case 'RAW':
      mapRawCoords(e, (p) => ({ x: p.x + dx, y: p.y + dy }));
      for (let i = 0; i + 1 < e.previewSegments.length; i += 2) {
        e.previewSegments[i] += dx;
        e.previewSegments[i + 1] += dy;
      }
      e.bbox = {
        minX: e.bbox.minX + dx,
        minY: e.bbox.minY + dy,
        maxX: e.bbox.maxX + dx,
        maxY: e.bbox.maxY + dy,
      };
      break;
  }
}

function rotateClone(doc: CadDocument, src: CadEntity, center: Vec2, angleRad: number, rotateItems: boolean): CadEntity {
  const c = doc.cloneEntity(src);
  if (rotateItems) {
    switch (c.type) {
      case 'LINE':
        c.start = rotatePt(c.start, center, angleRad);
        c.end = rotatePt(c.end, center, angleRad);
        break;
      case 'LWPOLYLINE':
        for (const v of c.vertices) {
          const np = rotatePt(v, center, angleRad);
          v.x = np.x;
          v.y = np.y;
        }
        break;
      case 'CIRCLE':
        c.center = rotatePt(c.center, center, angleRad);
        break;
      case 'ARC':
        c.center = rotatePt(c.center, center, angleRad);
        c.startAngle = normAngle(c.startAngle + angleRad);
        c.endAngle = normAngle(c.endAngle + angleRad);
        break;
      case 'ELLIPSE': {
        const tip = add(c.center, c.major);
        c.center = rotatePt(c.center, center, angleRad);
        const rTip = rotatePt(tip, center, angleRad);
        c.major = { x: rTip.x - c.center.x, y: rTip.y - c.center.y };
        break;
      }
      case 'SPLINE':
        c.controlPoints = c.controlPoints.map((p) => rotatePt(p, center, angleRad));
        c.fitPoints = c.fitPoints.map((p) => rotatePt(p, center, angleRad));
        break;
      case 'TEXT':
        c.position = rotatePt(c.position, center, angleRad);
        c.rotationDeg += (angleRad * 180) / Math.PI;
        break;
      case 'RAW':
        mapRawCoords(c, (p) => rotatePt(p, center, angleRad));
        for (let i = 0; i + 1 < c.previewSegments.length; i += 2) {
          const np = rotatePt({ x: c.previewSegments[i], y: c.previewSegments[i + 1] }, center, angleRad);
          c.previewSegments[i] = np.x;
          c.previewSegments[i + 1] = np.y;
        }
        break;
    }
  } else {
    // 仅围绕旋转中心平移（不自转）
    const box = entitiesBBox([c]);
    if (box) {
      const cx = (box.minX + box.maxX) * 0.5;
      const cy = (box.minY + box.maxY) * 0.5;
      const np = rotatePt({ x: cx, y: cy }, center, angleRad);
      applyTranslate(c, np.x - cx, np.y - cy);
    }
  }
  return c;
}

/** 预览或生成矩形阵列副本（不含原实体） */
export function buildRectangularArrayCopies(
  doc: CadDocument,
  entities: CadEntity[],
  options: RectArrayOptions,
): CadEntity[] {
  if (!entities.length) return [];
  const rows = Math.max(1, Math.min(200, Math.round(options.rows)));
  const cols = Math.max(1, Math.min(200, Math.round(options.cols)));
  if (rows === 1 && cols === 1) return [];

  const box = entitiesBBox(entities);
  const w = box ? box.maxX - box.minX : 0;
  const h = box ? box.maxY - box.minY : 0;

  const stepX = options.spacingMode === 'gap' ? (options.dx >= 0 ? w + options.dx : -w + options.dx) : options.dx;
  const stepY = options.spacingMode === 'gap' ? (options.dy >= 0 ? h + options.dy : -h + options.dy) : options.dy;

  const out: CadEntity[] = [];
  for (let r = 0; r < rows; r++) {
    const staggerX = options.stagger && r % 2 === 1 ? stepX * 0.5 : 0;
    for (let c = 0; c < cols; c++) {
      if (r === 0 && c === 0) continue;
      const dx = c * stepX + staggerX;
      const dy = r * stepY;
      for (const src of entities) {
        out.push(translateClone(doc, src, dx, dy));
      }
    }
  }
  return out;
}

/** 预览或生成环形阵列副本（不含原实体） */
export function buildPolarArrayCopies(
  doc: CadDocument,
  entities: CadEntity[],
  options: PolarArrayOptions,
): CadEntity[] {
  if (!entities.length) return [];
  const count = Math.max(2, Math.min(360, Math.round(options.count)));
  const totalRad = (options.totalAngleDeg * Math.PI) / 180;
  const fullCircle = Math.abs(Math.abs(options.totalAngleDeg) - 360) < 1e-4;
  const denom = fullCircle ? count : Math.max(1, count - 1);
  const out: CadEntity[] = [];

  for (let i = 1; i < count; i++) {
    const angle = (totalRad * i) / denom;
    for (const src of entities) {
      out.push(rotateClone(doc, src, options.center, angle, options.rotateItems));
    }
  }
  return out;
}

export function applyRectangularArray(doc: CadDocument, entityIds: number[], options: RectArrayOptions): CadEntity[] {
  const sources = doc.getEntities(entityIds).filter((e) => doc.isLayerEditable(e.layer));
  if (!sources.length) return [];
  const copies = buildRectangularArrayCopies(doc, sources, options);
  if (!copies.length) return [];
  doc.saveUndo();
  for (const c of copies) doc.entities.push(c);
  return copies;
}

export function applyPolarArray(doc: CadDocument, entityIds: number[], options: PolarArrayOptions): CadEntity[] {
  const sources = doc.getEntities(entityIds).filter((e) => doc.isLayerEditable(e.layer));
  if (!sources.length) return [];
  const copies = buildPolarArrayCopies(doc, sources, options);
  if (!copies.length) return [];
  doc.saveUndo();
  for (const c of copies) doc.entities.push(c);
  return copies;
}
