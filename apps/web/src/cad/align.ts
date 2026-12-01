import type { CadDocument } from './document';
import { entitiesBBox } from './geometry2d';
import type { BBox, CadEntity, SmartGuideLine } from './types';

export type AlignMode = 'left' | 'centerX' | 'right' | 'top' | 'centerY' | 'bottom';

interface AlignUnit {
  ids: number[];
  bbox: BBox;
}

function collectAlignUnits(doc: CadDocument, ids: number[]): AlignUnit[] {
  const ents = doc.getEntities(ids).filter((e) => doc.isLayerEditable(e.layer));
  const grouped = new Map<number, CadEntity[]>();
  const singles: CadEntity[] = [];

  for (const e of ents) {
    if (e.groupId !== undefined) {
      const list = grouped.get(e.groupId) ?? [];
      list.push(e);
      grouped.set(e.groupId, list);
    } else {
      singles.push(e);
    }
  }

  const units: AlignUnit[] = [];
  for (const list of grouped.values()) {
    const b = entitiesBBox(list);
    if (b) units.push({ ids: list.map((x) => x.id), bbox: b });
  }
  for (const s of singles) {
    const b = entitiesBBox([s]);
    if (b) units.push({ ids: [s.id], bbox: b });
  }
  return units;
}

export function alignEntities(doc: CadDocument, entityIds: number[], mode: AlignMode): boolean {
  const units = collectAlignUnits(doc, entityIds);
  if (units.length < 2) return false;

  const overall = units.reduce(
    (acc, u) => ({
      minX: Math.min(acc.minX, u.bbox.minX),
      minY: Math.min(acc.minY, u.bbox.minY),
      maxX: Math.max(acc.maxX, u.bbox.maxX),
      maxY: Math.max(acc.maxY, u.bbox.maxY),
    }),
    { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity },
  );

  doc.saveUndo();
  for (const u of units) {
    let dx = 0;
    let dy = 0;
    const cx = (u.bbox.minX + u.bbox.maxX) * 0.5;
    const cy = (u.bbox.minY + u.bbox.maxY) * 0.5;
    if (mode === 'left') dx = overall.minX - u.bbox.minX;
    else if (mode === 'right') dx = overall.maxX - u.bbox.maxX;
    else if (mode === 'centerX') dx = (overall.minX + overall.maxX) * 0.5 - cx;
    else if (mode === 'bottom') dy = overall.minY - u.bbox.minY;
    else if (mode === 'top') dy = overall.maxY - u.bbox.maxY;
    else if (mode === 'centerY') dy = (overall.minY + overall.maxY) * 0.5 - cy;

    if (Math.abs(dx) > 1e-6 || Math.abs(dy) > 1e-6) {
      doc.translateEntities(u.ids, dx, dy, false);
    }
  }
  return true;
}

export function distributeEntities(doc: CadDocument, entityIds: number[], axis: 'x' | 'y'): boolean {
  const units = collectAlignUnits(doc, entityIds);
  if (units.length < 3) return false;

  if (axis === 'x') {
    units.sort((a, b) => a.bbox.minX - b.bbox.minX);
    const totalW = units.reduce((s, u) => s + (u.bbox.maxX - u.bbox.minX), 0);
    const span = units[units.length - 1].bbox.maxX - units[0].bbox.minX;
    const gap = (span - totalW) / (units.length - 1);
    doc.saveUndo();
    let curX = units[0].bbox.maxX + gap;
    for (let i = 1; i < units.length - 1; i++) {
      const u = units[i];
      const w = u.bbox.maxX - u.bbox.minX;
      const dx = curX - u.bbox.minX;
      if (Math.abs(dx) > 1e-6) doc.translateEntities(u.ids, dx, 0, false);
      curX += w + gap;
    }
    return true;
  }

  units.sort((a, b) => a.bbox.minY - b.bbox.minY);
  const totalH = units.reduce((s, u) => s + (u.bbox.maxY - u.bbox.minY), 0);
  const span = units[units.length - 1].bbox.maxY - units[0].bbox.minY;
  const gap = (span - totalH) / (units.length - 1);
  doc.saveUndo();
  let curY = units[0].bbox.maxY + gap;
  for (let i = 1; i < units.length - 1; i++) {
    const u = units[i];
    const h = u.bbox.maxY - u.bbox.minY;
    const dy = curY - u.bbox.minY;
    if (Math.abs(dy) > 1e-6) doc.translateEntities(u.ids, 0, dy, false);
    curY += h + gap;
  }
  return true;
}

/** 平面设计模式智能参考线（自动吸附到附近图形的边与中心线） */
export function computeSmartGuides(
  doc: CadDocument,
  movingIds: Set<number>,
  rawDx: number,
  rawDy: number,
  snapTol: number,
): { dx: number; dy: number; guides: SmartGuideLine[] } {
  const moving = doc.getEntities(movingIds);
  const mBox = entitiesBBox(moving);
  if (!mBox) return { dx: rawDx, dy: rawDy, guides: [] };

  const curBox: BBox = {
    minX: mBox.minX + rawDx,
    minY: mBox.minY + rawDy,
    maxX: mBox.maxX + rawDx,
    maxY: mBox.maxY + rawDy,
  };
  const mXs = [curBox.minX, (curBox.minX + curBox.maxX) * 0.5, curBox.maxX];
  const mYs = [curBox.minY, (curBox.minY + curBox.maxY) * 0.5, curBox.maxY];

  let bestDx = 0;
  let bestDxAbs = snapTol;
  let bestXMatch: { x: number; refBox: BBox } | null = null;

  let bestDy = 0;
  let bestDyAbs = snapTol;
  let bestYMatch: { y: number; refBox: BBox } | null = null;

  for (const e of doc.orderedVisibleEntities()) {
    if (movingIds.has(e.id)) continue;
    const b = entitiesBBox([e]);
    if (!b) continue;
    const refXs = [b.minX, (b.minX + b.maxX) * 0.5, b.maxX];
    const refYs = [b.minY, (b.minY + b.maxY) * 0.5, b.maxY];

    for (const mx of mXs) {
      for (const rx of refXs) {
        const d = rx - mx;
        if (Math.abs(d) < bestDxAbs) {
          bestDxAbs = Math.abs(d);
          bestDx = d;
          bestXMatch = { x: rx, refBox: b };
        }
      }
    }
    for (const my of mYs) {
      for (const ry of refYs) {
        const d = ry - my;
        if (Math.abs(d) < bestDyAbs) {
          bestDyAbs = Math.abs(d);
          bestDy = d;
          bestYMatch = { y: ry, refBox: b };
        }
      }
    }
  }

  const dx = rawDx + bestDx;
  const dy = rawDy + bestDy;
  const guides: SmartGuideLine[] = [];
  if (bestXMatch) {
    const minY = Math.min(mBox.minY + dy, bestXMatch.refBox.minY);
    const maxY = Math.max(mBox.maxY + dy, bestXMatch.refBox.maxY);
    guides.push({ x1: bestXMatch.x, y1: minY, x2: bestXMatch.x, y2: maxY });
  }
  if (bestYMatch) {
    const minX = Math.min(mBox.minX + dx, bestYMatch.refBox.minX);
    const maxX = Math.max(mBox.maxX + dx, bestYMatch.refBox.maxX);
    guides.push({ x1: minX, y1: bestYMatch.y, x2: maxX, y2: bestYMatch.y });
  }
  return { dx, dy, guides };
}
