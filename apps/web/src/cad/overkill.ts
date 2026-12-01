import type { CadDocument } from './document';
import { ccwSweep, cross, dist, dot, len, norm, normAngle, scaleV, sub } from './geometry2d';
import type { CadEntity, CadLineEntity, OverkillAnalysis, OverkillOptions, Vec2 } from './types';

function samePoint(a: Vec2, b: Vec2, tol: number): boolean {
  return Math.hypot(a.x - b.x, a.y - b.y) <= tol;
}

function sameAngle(a: number, b: number, tolRad = 1e-3): boolean {
  const diff = Math.abs(normAngle(a - b));
  return diff <= tolRad || Math.abs(diff - Math.PI * 2) <= tolRad;
}

function polySignature(e: Extract<CadEntity, { type: 'LWPOLYLINE' }>, tol: number): string {
  const q = Math.max(tol, 1e-4);
  const quant = (v: number) => Math.round(v / q);
  const pts = e.vertices.map((v) => `${quant(v.x)},${quant(v.y)},${Math.round((v.bulge ?? 0) * 1000)}`);
  const fwd = pts.join(';');
  const rev = [...pts].reverse().join(';');
  return `${e.closed ? 'C' : 'O'}:${fwd < rev ? fwd : rev}`;
}

function lineKey(a: Vec2, b: Vec2, tol: number): string {
  const q = Math.max(tol, 1e-4);
  const p1 = `${Math.round(a.x / q)},${Math.round(a.y / q)}`;
  const p2 = `${Math.round(b.x / q)},${Math.round(b.y / q)}`;
  return p1 < p2 ? `${p1}|${p2}` : `${p2}|${p1}`;
}

interface CollinearGroupItem {
  entity: CadLineEntity;
  t0: number;
  t1: number;
}

function findCollinearOverlaps(
  lines: CadLineEntity[],
  tol: number,
  ignoreLayer: boolean,
): { groups: { dir: Vec2; origin: Vec2; layer: string; sample: CadLineEntity; items: CollinearGroupItem[] }[] } {
  const used = new Set<number>();
  const groups: { dir: Vec2; origin: Vec2; layer: string; sample: CadLineEntity; items: CollinearGroupItem[] }[] = [];

  for (let i = 0; i < lines.length; i++) {
    const a = lines[i];
    if (used.has(a.id)) continue;
    const da = sub(a.end, a.start);
    const la = len(da);
    if (la <= tol) continue;
    let dir = scaleV(da, 1 / la);
    // 规范化方向向量，便于共线比较
    if (dir.x < -1e-7 || (Math.abs(dir.x) <= 1e-7 && dir.y < 0)) dir = scaleV(dir, -1);
    const origin = a.start;

    const proj = (p: Vec2) => dot(sub(p, origin), dir);
    const perpDist = (p: Vec2) => Math.abs(cross(sub(p, origin), dir));

    const tA0 = Math.min(proj(a.start), proj(a.end));
    const tA1 = Math.max(proj(a.start), proj(a.end));
    const items: CollinearGroupItem[] = [{ entity: a, t0: tA0, t1: tA1 }];

    for (let j = i + 1; j < lines.length; j++) {
      const b = lines[j];
      if (used.has(b.id)) continue;
      if (!ignoreLayer && a.layer.toLowerCase() !== b.layer.toLowerCase()) continue;
      const db = norm(sub(b.end, b.start));
      if (Math.abs(cross(dir, db)) > 1e-3) continue;
      if (perpDist(b.start) > tol || perpDist(b.end) > tol) continue;
      const tb0 = Math.min(proj(b.start), proj(b.end));
      const tb1 = Math.max(proj(b.start), proj(b.end));
      items.push({ entity: b, t0: tb0, t1: tb1 });
    }

    if (items.length < 2) continue;

    // 仅当区间实际有搭接/重叠时才归为合并组
    items.sort((x, y) => x.t0 - y.t0);
    let hasOverlap = false;
    let curEnd = items[0].t1;
    for (let k = 1; k < items.length; k++) {
      if (items[k].t0 <= curEnd + tol) {
        hasOverlap = true;
        break;
      }
      curEnd = Math.max(curEnd, items[k].t1);
    }
    if (hasOverlap) {
      for (const it of items) used.add(it.entity.id);
      groups.push({ dir, origin, layer: a.layer, sample: a, items });
    }
  }

  return { groups };
}

/** 扫描重复线、重叠共线线段与极短碎线（不修改文档） */
export function analyzeDuplicates(doc: CadDocument, options: OverkillOptions, selectedIds?: Set<number>): OverkillAnalysis {
  const tol = Math.max(1e-5, options.tolerance);
  const minLen = Math.max(0, options.minLength);
  const candidates = doc.entities.filter((e) => {
    if (!doc.isLayerEditable(e.layer)) return false;
    if (options.onlySelection && selectedIds && selectedIds.size > 0 && !selectedIds.has(e.id)) return false;
    return true;
  });

  const microIds: number[] = [];
  const duplicateIds: number[] = [];
  const overlapIds: number[] = [];
  const seen = new Set<number>();

  // 1. 极短碎线 / 退化圆弧
  if (options.removeMicro) {
    for (const e of candidates) {
      if (e.type === 'LINE' && dist(e.start, e.end) <= minLen) {
        microIds.push(e.id);
        seen.add(e.id);
      } else if (e.type === 'CIRCLE' && e.radius <= minLen * 0.5) {
        microIds.push(e.id);
        seen.add(e.id);
      } else if (e.type === 'LWPOLYLINE' && e.vertices.length >= 2) {
        let total = 0;
        for (let i = 0; i < e.vertices.length - 1; i++) total += dist(e.vertices[i], e.vertices[i + 1]);
        if (!e.closed && total <= minLen) {
          microIds.push(e.id);
          seen.add(e.id);
        }
      }
    }
  }

  // 2. 完全重复图元（LINE / CIRCLE / ARC / LWPOLYLINE）
  const seenLines = new Map<string, number>();
  const seenCircles: { layer: string; center: Vec2; radius: number }[] = [];
  const seenArcs: { layer: string; center: Vec2; radius: number; startAngle: number; endAngle: number }[] = [];
  const seenPolys = new Set<string>();

  for (const e of candidates) {
    if (seen.has(e.id)) continue;
    const layerPrefix = options.ignoreLayer ? '*' : e.layer.toLowerCase();

    if (e.type === 'LINE') {
      const key = `${layerPrefix}::${lineKey(e.start, e.end, tol)}`;
      if (seenLines.has(key)) {
        duplicateIds.push(e.id);
        seen.add(e.id);
      } else {
        seenLines.set(key, e.id);
      }
    } else if (e.type === 'CIRCLE') {
      const dup = seenCircles.some(
        (c) => (options.ignoreLayer || c.layer === layerPrefix) && samePoint(c.center, e.center, tol) && Math.abs(c.radius - e.radius) <= tol,
      );
      if (dup) {
        duplicateIds.push(e.id);
        seen.add(e.id);
      } else {
        seenCircles.push({ layer: layerPrefix, center: e.center, radius: e.radius });
      }
    } else if (e.type === 'ARC') {
      const sA = normAngle(e.startAngle);
      const eA = normAngle(e.endAngle);
      const dup = seenArcs.some(
        (a) =>
          (options.ignoreLayer || a.layer === layerPrefix) &&
          samePoint(a.center, e.center, tol) &&
          Math.abs(a.radius - e.radius) <= tol &&
          sameAngle(a.startAngle, sA) &&
          sameAngle(a.endAngle, eA),
      );
      if (dup) {
        duplicateIds.push(e.id);
        seen.add(e.id);
      } else {
        seenArcs.push({ layer: layerPrefix, center: e.center, radius: e.radius, startAngle: sA, endAngle: eA });
      }
    } else if (e.type === 'LWPOLYLINE') {
      const key = `${layerPrefix}::${polySignature(e, tol)}`;
      if (seenPolys.has(key)) {
        duplicateIds.push(e.id);
        seen.add(e.id);
      } else {
        seenPolys.add(key);
      }
    }
  }

  // 3. 部分重叠 / 搭接共线直线
  if (options.mergeCollinear) {
    const remainingLines = candidates.filter((e): e is CadLineEntity => e.type === 'LINE' && !seen.has(e.id));
    const { groups } = findCollinearOverlaps(remainingLines, tol, options.ignoreLayer);
    for (const g of groups) {
      for (const it of g.items) overlapIds.push(it.entity.id);
    }
  }

  return {
    duplicateIds,
    overlapIds,
    microIds,
    duplicateCount: duplicateIds.length,
    overlapCount: overlapIds.length,
    microCount: microIds.length,
  };
}

/** 执行去重与共线合并（单步可撤销） */
export function applyOverkill(
  doc: CadDocument,
  options: OverkillOptions,
  selectedIds?: Set<number>,
): { removedCount: number; mergedCount: number; microRemovedCount: number } {
  const analysis = analyzeDuplicates(doc, options, selectedIds);
  const totalChanges = analysis.duplicateCount + analysis.overlapCount + analysis.microCount;
  if (totalChanges === 0) return { removedCount: 0, mergedCount: 0, microRemovedCount: 0 };

  doc.saveUndo();
  const toDelete = new Set<number>([...analysis.microIds, ...analysis.duplicateIds]);
  let mergedCount = 0;

  if (options.mergeCollinear && analysis.overlapIds.length > 0) {
    const overlapLines = doc.getEntities(analysis.overlapIds).filter((e): e is CadLineEntity => e.type === 'LINE');
    const tol = Math.max(1e-5, options.tolerance);
    const { groups } = findCollinearOverlaps(overlapLines, tol, options.ignoreLayer);
    for (const g of groups) {
      const sorted = [...g.items].sort((a, b) => a.t0 - b.t0);
      const intervals: { t0: number; t1: number }[] = [];
      for (const item of sorted) {
        if (!intervals.length || item.t0 > intervals[intervals.length - 1].t1 + tol) {
          intervals.push({ t0: item.t0, t1: item.t1 });
        } else {
          intervals[intervals.length - 1].t1 = Math.max(intervals[intervals.length - 1].t1, item.t1);
        }
      }
      for (const item of g.items) toDelete.add(item.entity.id);
      for (const iv of intervals) {
        const p1 = { x: g.origin.x + g.dir.x * iv.t0, y: g.origin.y + g.dir.y * iv.t0 };
        const p2 = { x: g.origin.x + g.dir.x * iv.t1, y: g.origin.y + g.dir.y * iv.t1 };
        doc.addEntity(
          {
            type: 'LINE',
            layer: g.sample.layer,
            colorNumber: g.sample.colorNumber,
            trueColor: g.sample.trueColor,
            lineTypeName: g.sample.lineTypeName,
            start: p1,
            end: p2,
          },
          false,
        );
      }
      mergedCount += g.items.length - intervals.length;
    }
  }

  doc.removeEntities(toDelete, false);
  return {
    removedCount: analysis.duplicateCount,
    mergedCount,
    microRemovedCount: analysis.microCount,
  };
}

export { ccwSweep };
