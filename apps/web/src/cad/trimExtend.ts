import { bulgeArcInfo } from '@shibalens/loaders/dxf';
import type { CadDocument } from './document';
import {
  add,
  ccwSweep,
  cross,
  dist,
  dot,
  entityToSegments,
  len,
  normAngle,
  pointToArcDist,
  pointToSegmentDist,
  scaleV,
  segmentSegmentIntersection,
  sub,
} from './geometry2d';
import type { CadArcEntity, CadEntity, CadEntityInput, CadLineEntity, CadPolylineEntity, Vec2 } from './types';

function lineCircleIntersections(a: Vec2, b: Vec2, center: Vec2, radius: number, restrictSegment = true): Vec2[] {
  const d = sub(b, a);
  const f = sub(a, center);
  const A = dot(d, d);
  if (A < 1e-14) return [];
  const B = 2 * dot(f, d);
  const C = dot(f, f) - radius * radius;
  let disc = B * B - 4 * A * C;
  if (disc < -1e-7) return [];
  disc = Math.max(0, disc);
  const sq = Math.sqrt(disc);
  const ts = [(-B - sq) / (2 * A), (-B + sq) / (2 * A)];
  const out: Vec2[] = [];
  for (const t of ts) {
    if (restrictSegment && (t < -1e-6 || t > 1 + 1e-6)) continue;
    const tc = restrictSegment ? Math.max(0, Math.min(1, t)) : t;
    out.push({ x: a.x + d.x * tc, y: a.y + d.y * tc });
  }
  return out;
}

function circleCircleIntersections(c1: Vec2, r1: number, c2: Vec2, r2: number): Vec2[] {
  const d = dist(c1, c2);
  if (d < 1e-8 || d > r1 + r2 + 1e-6 || d < Math.abs(r1 - r2) - 1e-6) return [];
  const a = (r1 * r1 - r2 * r2 + d * d) / (2 * d);
  const h2 = Math.max(0, r1 * r1 - a * a);
  const h = Math.sqrt(h2);
  const u = scaleV(sub(c2, c1), 1 / d);
  const p = add(c1, scaleV(u, a));
  const perp = { x: -u.y * h, y: u.x * h };
  if (h < 1e-6) return [p];
  return [add(p, perp), sub(p, perp)];
}

function isAngleOnArc(ang: number, startAngle: number, sweep: number): boolean {
  const rel = sweep >= 0 ? normAngle(ang - startAngle) : normAngle(startAngle - ang);
  return rel <= Math.abs(sweep) + 1e-4;
}

/** 收集与 target 相交的其他图元交点 */
function collectIntersections(doc: CadDocument, target: CadEntity): Vec2[] {
  const pts: Vec2[] = [];
  const others = doc.orderedVisibleEntities().filter((e) => e.id !== target.id);

  for (const o of others) {
    if (target.type === 'LINE') {
      if (o.type === 'CIRCLE' || o.type === 'ARC') {
        for (const p of lineCircleIntersections(target.start, target.end, o.center, o.radius, true)) {
          if (o.type === 'CIRCLE' || isAngleOnArc(Math.atan2(p.y - o.center.y, p.x - o.center.x), o.startAngle, ccwSweep(o.startAngle, o.endAngle))) {
            pts.push(p);
          }
        }
      } else {
        for (const [sa, sb] of entityToSegments(o)) {
          const ix = segmentSegmentIntersection(target.start, target.end, sa, sb);
          if (ix) pts.push(ix);
        }
      }
    } else if (target.type === 'CIRCLE' || target.type === 'ARC') {
      const tSweep = target.type === 'ARC' ? ccwSweep(target.startAngle, target.endAngle) : Math.PI * 2;
      if (o.type === 'CIRCLE' || o.type === 'ARC') {
        const oSweep = o.type === 'ARC' ? ccwSweep(o.startAngle, o.endAngle) : Math.PI * 2;
        for (const p of circleCircleIntersections(target.center, target.radius, o.center, o.radius)) {
          const aT = Math.atan2(p.y - target.center.y, p.x - target.center.x);
          const aO = Math.atan2(p.y - o.center.y, p.x - o.center.x);
          if ((target.type === 'CIRCLE' || isAngleOnArc(aT, target.startAngle, tSweep)) && (o.type === 'CIRCLE' || isAngleOnArc(aO, o.startAngle, oSweep))) {
            pts.push(p);
          }
        }
      } else {
        for (const [sa, sb] of entityToSegments(o)) {
          for (const p of lineCircleIntersections(sa, sb, target.center, target.radius, true)) {
            const aT = Math.atan2(p.y - target.center.y, p.x - target.center.x);
            if (target.type === 'CIRCLE' || isAngleOnArc(aT, target.startAngle, tSweep)) pts.push(p);
          }
        }
      }
    } else if (target.type === 'LWPOLYLINE') {
      const n = target.vertices.length;
      const count = target.closed ? n : n - 1;
      for (let i = 0; i < count; i++) {
        const va = target.vertices[i];
        const vb = target.vertices[(i + 1) % n];
        if (va.bulge && Math.abs(va.bulge) > 1e-7) continue;
        for (const [sa, sb] of entityToSegments(o)) {
          const ix = segmentSegmentIntersection(va, vb, sa, sb);
          if (ix) pts.push(ix);
        }
      }
    }
  }
  return pts;
}

// ───────────────────────── 修剪 (TRIM) ─────────────────────────

export interface TrimPreview {
  entityId: number;
  previewSegments: [Vec2, Vec2][];
  replaceWith: CadEntityInput[];
}

export function previewTrim(doc: CadDocument, cursor: Vec2, tol: number): TrimPreview | null {
  const hit = doc.hitTest(cursor, tol);
  if (!hit || !doc.isLayerEditable(hit.layer)) return null;

  const base = {
    layer: hit.layer,
    groupId: hit.groupId,
    colorNumber: hit.colorNumber,
    trueColor: hit.trueColor,
    lineTypeName: hit.lineTypeName,
  };

  if (hit.type === 'LINE') {
    const ab = sub(hit.end, hit.start);
    const l2 = dot(ab, ab);
    if (l2 < 1e-12) return null;
    const tCur = Math.max(0, Math.min(1, dot(sub(cursor, hit.start), ab) / l2));
    const ixs = collectIntersections(doc, hit);
    const ts = [0, 1];
    for (const p of ixs) {
      const t = dot(sub(p, hit.start), ab) / l2;
      if (t > 1e-4 && t < 1 - 1e-4) ts.push(t);
    }
    ts.sort((a, b) => a - b);
    // 去重
    const uniq: number[] = [];
    for (const t of ts) {
      if (!uniq.length || t - uniq[uniq.length - 1] > 1e-4) uniq.push(t);
    }
    if (uniq.length <= 2) return null; // 无中间交点则整个删？为了安全无交点时不做部分裁剪，或者整条删除

    let segIdx = 0;
    for (let i = 0; i < uniq.length - 1; i++) {
      if (tCur >= uniq[i] - 1e-5 && tCur <= uniq[i + 1] + 1e-5) {
        segIdx = i;
        break;
      }
    }
    const t0 = uniq[segIdx];
    const t1 = uniq[segIdx + 1];
    const pA = add(hit.start, scaleV(ab, t0));
    const pB = add(hit.start, scaleV(ab, t1));
    const replaceWith: CadEntityInput[] = [];
    if (t0 > 1e-4) replaceWith.push({ ...base, type: 'LINE', start: { ...hit.start }, end: pA });
    if (t1 < 1 - 1e-4) replaceWith.push({ ...base, type: 'LINE', start: pB, end: { ...hit.end } });
    return { entityId: hit.id, previewSegments: [[pA, pB]], replaceWith };
  }

  if (hit.type === 'CIRCLE') {
    const ixs = collectIntersections(doc, hit);
    if (ixs.length < 2) return null;
    const angs = ixs.map((p) => normAngle(Math.atan2(p.y - hit.center.y, p.x - hit.center.x))).sort((a, b) => a - b);
    const uniq: number[] = [];
    for (const a of angs) {
      if (!uniq.length || a - uniq[uniq.length - 1] > 1e-4) uniq.push(a);
    }
    if (uniq.length < 2) return null;
    const aCur = normAngle(Math.atan2(cursor.y - hit.center.y, cursor.x - hit.center.x));
    let spanIdx = uniq.length - 1;
    for (let i = 0; i < uniq.length - 1; i++) {
      if (aCur >= uniq[i] && aCur <= uniq[i + 1]) {
        spanIdx = i;
        break;
      }
    }
    const aStart = uniq[spanIdx];
    const aEnd = uniq[(spanIdx + 1) % uniq.length];
    // 剩余部分从 aEnd 到 aStart (CCW)
    const arc: CadEntityInput = {
      ...base,
      type: 'ARC',
      center: { ...hit.center },
      radius: hit.radius,
      startAngle: aEnd,
      endAngle: aStart,
    };
    const p1 = { x: hit.center.x + Math.cos(aStart) * hit.radius, y: hit.center.y + Math.sin(aStart) * hit.radius };
    const p2 = { x: hit.center.x + Math.cos(aEnd) * hit.radius, y: hit.center.y + Math.sin(aEnd) * hit.radius };
    return { entityId: hit.id, previewSegments: [[p1, p2]], replaceWith: [arc] };
  }

  if (hit.type === 'ARC') {
    const ixs = collectIntersections(doc, hit);
    if (!ixs.length) return null;
    const totalSweep = ccwSweep(hit.startAngle, hit.endAngle);
    const rels = [0, totalSweep];
    for (const p of ixs) {
      const r = normAngle(Math.atan2(p.y - hit.center.y, p.x - hit.center.x) - hit.startAngle);
      if (r > 1e-4 && r < totalSweep - 1e-4) rels.push(r);
    }
    rels.sort((a, b) => a - b);
    const uniq: number[] = [];
    for (const r of rels) {
      if (!uniq.length || r - uniq[uniq.length - 1] > 1e-4) uniq.push(r);
    }
    if (uniq.length <= 2) return null;
    const curRel = normAngle(Math.atan2(cursor.y - hit.center.y, cursor.x - hit.center.x) - hit.startAngle);
    let idx = 0;
    for (let i = 0; i < uniq.length - 1; i++) {
      if (curRel >= uniq[i] - 1e-4 && curRel <= uniq[i + 1] + 1e-4) {
        idx = i;
        break;
      }
    }
    const replaceWith: CadEntityInput[] = [];
    if (uniq[idx] > 1e-4) {
      replaceWith.push({
        ...base,
        type: 'ARC',
        center: { ...hit.center },
        radius: hit.radius,
        startAngle: hit.startAngle,
        endAngle: normAngle(hit.startAngle + uniq[idx]),
      });
    }
    if (uniq[idx + 1] < totalSweep - 1e-4) {
      replaceWith.push({
        ...base,
        type: 'ARC',
        center: { ...hit.center },
        radius: hit.radius,
        startAngle: normAngle(hit.startAngle + uniq[idx + 1]),
        endAngle: hit.endAngle,
      });
    }
    const a1 = hit.startAngle + uniq[idx];
    const a2 = hit.startAngle + uniq[idx + 1];
    return {
      entityId: hit.id,
      previewSegments: [
        [
          { x: hit.center.x + Math.cos(a1) * hit.radius, y: hit.center.y + Math.sin(a1) * hit.radius },
          { x: hit.center.x + Math.cos(a2) * hit.radius, y: hit.center.y + Math.sin(a2) * hit.radius },
        ],
      ],
      replaceWith,
    };
  }

  if (hit.type === 'LWPOLYLINE' && hit.vertices.length >= 2) {
    // 找光标最近的直边，在交点处剪断并保留其余段
    const n = hit.vertices.length;
    const segCount = hit.closed ? n : n - 1;
    let bestSeg = -1;
    let bestD = tol * 1.5;
    for (let i = 0; i < segCount; i++) {
      const a = hit.vertices[i];
      const b = hit.vertices[(i + 1) % n];
      if (a.bulge && Math.abs(a.bulge) > 1e-7) {
        const info = bulgeArcInfo([a.x, a.y], [b.x, b.y], a.bulge);
        if (info && pointToArcDist(cursor, info.cx, info.cy, info.radius, info.startAngle, info.sweep) < bestD) {
          bestD = pointToArcDist(cursor, info.cx, info.cy, info.radius, info.startAngle, info.sweep);
          bestSeg = i;
        }
      } else {
        const d = pointToSegmentDist(cursor, a, b).dist;
        if (d < bestD) {
          bestD = d;
          bestSeg = i;
        }
      }
    }
    if (bestSeg < 0) return null;

    const va = hit.vertices[bestSeg];
    const vb = hit.vertices[(bestSeg + 1) % n];
    if (va.bulge && Math.abs(va.bulge) > 1e-7) return null;

    // 收集此直边与所有其他图元交点
    const ab = sub(vb, va);
    const l2 = dot(ab, ab);
    if (l2 < 1e-12) return null;
    const tCur = Math.max(0, Math.min(1, dot(sub(cursor, va), ab) / l2));
    const ts = [0, 1];
    for (const o of doc.orderedVisibleEntities()) {
      if (o.id === hit.id) continue;
      for (const [sa, sb] of entityToSegments(o)) {
        const ix = segmentSegmentIntersection(va, vb, sa, sb);
        if (ix) {
          const t = dot(sub(ix, va), ab) / l2;
          if (t > 1e-4 && t < 1 - 1e-4) ts.push(t);
        }
      }
    }
    ts.sort((a, b) => a - b);
    const uniq: number[] = [];
    for (const t of ts) if (!uniq.length || t - uniq[uniq.length - 1] > 1e-4) uniq.push(t);
    let subIdx = 0;
    for (let i = 0; i < uniq.length - 1; i++) {
      if (tCur >= uniq[i] - 1e-5 && tCur <= uniq[i + 1] + 1e-5) {
        subIdx = i;
        break;
      }
    }
    const pA = add(va, scaleV(ab, uniq[subIdx]));
    const pB = add(va, scaleV(ab, uniq[subIdx + 1]));

    // 构造剩余多段线（将闭合多段线在此处剪开为开放多段线）
    const replaceWith: CadEntityInput[] = [];
    if (hit.closed) {
      const verts: { x: number; y: number; bulge?: number }[] = [];
      if (uniq[subIdx + 1] < 1 - 1e-4) verts.push(pB);
      for (let step = 1; step < n; step++) {
        const idx = (bestSeg + step) % n;
        const v = hit.vertices[idx];
        const isLast = step === n - 1;
        verts.push(isLast ? { x: v.x, y: v.y } : v.bulge ? { ...v } : { x: v.x, y: v.y });
      }
      if (uniq[subIdx] > 1e-4) {
        if (verts.length) verts[verts.length - 1] = { ...hit.vertices[bestSeg], bulge: undefined };
        verts.push(pA);
      }
      if (verts.length >= 2) replaceWith.push({ ...base, type: 'LWPOLYLINE', vertices: verts, closed: false });
    } else {
      const before = hit.vertices.slice(0, bestSeg + 1).map((v) => (v.bulge ? { ...v } : { x: v.x, y: v.y }));
      if (before.length) delete before[before.length - 1].bulge;
      if (uniq[subIdx] > 1e-4) before.push(pA);
      if (before.length >= 2) replaceWith.push({ ...base, type: 'LWPOLYLINE', vertices: before, closed: false });

      const after = hit.vertices.slice(bestSeg + 1).map((v, i, arr) => (i < arr.length - 1 && v.bulge ? { ...v } : { x: v.x, y: v.y }));
      if (uniq[subIdx + 1] < 1 - 1e-4) after.unshift(pB);
      if (after.length >= 2) replaceWith.push({ ...base, type: 'LWPOLYLINE', vertices: after, closed: false });
    }

    return { entityId: hit.id, previewSegments: [[pA, pB]], replaceWith };
  }

  return null;
}

export function applyTrim(doc: CadDocument, preview: TrimPreview): boolean {
  const target = doc.getEntity(preview.entityId);
  if (!target || !doc.isLayerEditable(target.layer)) return false;
  doc.saveUndo();
  doc.removeEntities([target.id], false);
  if (preview.replaceWith.length) doc.addEntities(preview.replaceWith, false);
  return true;
}

// ───────────────────────── 延伸 (EXTEND) ─────────────────────────

export interface ExtendPreview {
  entityId: number;
  endKind: 'start' | 'end';
  from: Vec2;
  to: Vec2;
}

export function previewExtend(doc: CadDocument, cursor: Vec2, tol: number): ExtendPreview | null {
  const hit = doc.hitTest(cursor, tol);
  if (!hit || !doc.isLayerEditable(hit.layer)) return null;

  let pBase: Vec2;
  let pEnd: Vec2;
  let endKind: 'start' | 'end';

  if (hit.type === 'LINE') {
    const dS = dist(cursor, hit.start);
    const dE = dist(cursor, hit.end);
    if (dS <= dE) {
      endKind = 'start';
      pBase = hit.end;
      pEnd = hit.start;
    } else {
      endKind = 'end';
      pBase = hit.start;
      pEnd = hit.end;
    }
  } else if (hit.type === 'LWPOLYLINE' && !hit.closed && hit.vertices.length >= 2) {
    const n = hit.vertices.length;
    const dS = dist(cursor, hit.vertices[0]);
    const dE = dist(cursor, hit.vertices[n - 1]);
    if (dS <= dE) {
      if (hit.vertices[0].bulge) return null;
      endKind = 'start';
      pBase = hit.vertices[1];
      pEnd = hit.vertices[0];
    } else {
      if (hit.vertices[n - 2].bulge) return null;
      endKind = 'end';
      pBase = hit.vertices[n - 2];
      pEnd = hit.vertices[n - 1];
    }
  } else {
    return null;
  }

  const rayDir = sub(pEnd, pBase);
  const rayLen = len(rayDir);
  if (rayLen < 1e-8) return null;
  const u = scaleV(rayDir, 1 / rayLen);

  let bestDist = Infinity;
  let bestPt: Vec2 | null = null;
  const farPt = add(pEnd, scaleV(u, 1e6));

  for (const o of doc.orderedVisibleEntities()) {
    if (o.id === hit.id) continue;
    if (o.type === 'CIRCLE' || o.type === 'ARC') {
      const sweep = o.type === 'ARC' ? ccwSweep(o.startAngle, o.endAngle) : Math.PI * 2;
      for (const p of lineCircleIntersections(pEnd, farPt, o.center, o.radius, false)) {
        const t = dot(sub(p, pEnd), u);
        if (t <= 1e-4) continue;
        if (o.type === 'ARC' && !isAngleOnArc(Math.atan2(p.y - o.center.y, p.x - o.center.x), o.startAngle, sweep)) continue;
        if (t < bestDist) {
          bestDist = t;
          bestPt = p;
        }
      }
    } else {
      for (const [sa, sb] of entityToSegments(o)) {
        const ix = segmentSegmentIntersection(pEnd, farPt, sa, sb);
        if (ix) {
          const t = dot(sub(ix, pEnd), u);
          if (t > 1e-4 && t < bestDist) {
            bestDist = t;
            bestPt = ix;
          }
        }
      }
    }
  }

  if (!bestPt) return null;
  return { entityId: hit.id, endKind, from: pEnd, to: bestPt };
}

export function applyExtend(doc: CadDocument, preview: ExtendPreview): boolean {
  const ent = doc.getEntity(preview.entityId);
  if (!ent || !doc.isLayerEditable(ent.layer)) return false;
  doc.saveUndo();
  if (ent.type === 'LINE') {
    if (preview.endKind === 'start') ent.start = { ...preview.to };
    else ent.end = { ...preview.to };
    return true;
  }
  if (ent.type === 'LWPOLYLINE' && !ent.closed && ent.vertices.length >= 2) {
    const idx = preview.endKind === 'start' ? 0 : ent.vertices.length - 1;
    ent.vertices[idx].x = preview.to.x;
    ent.vertices[idx].y = preview.to.y;
    return true;
  }
  return false;
}

// ───────────────────────── 倒斜角 (CHAMFER) ─────────────────────────

export interface ChamferPreview {
  valid: boolean;
  corner: Vec2;
  p1: Vec2;
  p2: Vec2;
  hit:
    | { kind: 'polyVertex'; entityId: number; vertexIndex: number }
    | { kind: 'linePair'; entityAId: number; entityBId: number; sharedEndA: 'start' | 'end'; sharedEndB: 'start' | 'end' };
}

export function previewChamfer(doc: CadDocument, cursor: Vec2, dist1: number, dist2: number, tol: number): ChamferPreview | null {
  const d1 = Math.max(1e-4, dist1);
  const d2 = Math.max(1e-4, dist2);
  const entities = doc.orderedVisibleEntities().filter((e) => doc.isLayerEditable(e.layer));

  for (const e of entities) {
    if (e.type !== 'LWPOLYLINE' || e.vertices.length < 3) continue;
    const n = e.vertices.length;
    const startI = e.closed ? 0 : 1;
    const endI = e.closed ? n : n - 1;
    for (let i = startI; i < endI; i++) {
      const v = e.vertices[i];
      const prev = e.vertices[(i - 1 + n) % n];
      const next = e.vertices[(i + 1) % n];
      if ((prev.bulge && Math.abs(prev.bulge) > 1e-6) || (v.bulge && Math.abs(v.bulge) > 1e-6)) continue;
      if (dist(cursor, v) > tol * 2.2) continue;
      const e1 = sub(prev, v);
      const e2 = sub(next, v);
      const l1 = len(e1);
      const l2 = len(e2);
      if (l1 <= d1 + 1e-4 || l2 <= d2 + 1e-4 || Math.abs(cross(e1, e2)) < 1e-6 * l1 * l2) {
        return { valid: false, corner: v, p1: v, p2: v, hit: { kind: 'polyVertex', entityId: e.id, vertexIndex: i } };
      }
      const p1 = add(v, scaleV(e1, d1 / l1));
      const p2 = add(v, scaleV(e2, d2 / l2));
      return { valid: true, corner: v, p1, p2, hit: { kind: 'polyVertex', entityId: e.id, vertexIndex: i } };
    }
  }

  const lines = entities.filter((e): e is CadLineEntity => e.type === 'LINE');
  for (let i = 0; i < lines.length; i++) {
    const la = lines[i];
    for (const endA of ['start', 'end'] as const) {
      const va = la[endA];
      if (dist(cursor, va) > tol * 2.2) continue;
      for (let j = i + 1; j < lines.length; j++) {
        const lb = lines[j];
        for (const endB of ['start', 'end'] as const) {
          if (dist(va, lb[endB]) > 0.05) continue;
          const pPrev = endA === 'start' ? la.end : la.start;
          const pNext = endB === 'start' ? lb.end : lb.start;
          const e1 = sub(pPrev, va);
          const e2 = sub(pNext, va);
          const l1 = len(e1);
          const l2 = len(e2);
          if (l1 <= d1 + 1e-4 || l2 <= d2 + 1e-4 || Math.abs(cross(e1, e2)) < 1e-6 * l1 * l2) {
            return {
              valid: false,
              corner: va,
              p1: va,
              p2: va,
              hit: { kind: 'linePair', entityAId: la.id, entityBId: lb.id, sharedEndA: endA, sharedEndB: endB },
            };
          }
          const p1 = add(va, scaleV(e1, d1 / l1));
          const p2 = add(va, scaleV(e2, d2 / l2));
          return {
            valid: true,
            corner: va,
            p1,
            p2,
            hit: { kind: 'linePair', entityAId: la.id, entityBId: lb.id, sharedEndA: endA, sharedEndB: endB },
          };
        }
      }
    }
  }
  return null;
}

export function applyChamfer(doc: CadDocument, preview: ChamferPreview): boolean {
  if (!preview.valid) return false;
  if (preview.hit.kind === 'polyVertex') {
    const poly = doc.getEntity(preview.hit.entityId) as CadPolylineEntity | undefined;
    if (!poly || poly.type !== 'LWPOLYLINE') return false;
    doc.saveUndo();
    poly.vertices.splice(preview.hit.vertexIndex, 1, { x: preview.p1.x, y: preview.p1.y }, { x: preview.p2.x, y: preview.p2.y });
    return true;
  }
  const la = doc.getEntity(preview.hit.entityAId);
  const lb = doc.getEntity(preview.hit.entityBId);
  if (!la || !lb || la.type !== 'LINE' || lb.type !== 'LINE') return false;
  const pPrev = preview.hit.sharedEndA === 'start' ? la.end : la.start;
  const pNext = preview.hit.sharedEndB === 'start' ? lb.end : lb.start;
  doc.saveUndo();
  doc.removeEntities([la.id, lb.id], false);
  doc.addEntity(
    {
      type: 'LWPOLYLINE',
      layer: la.layer,
      colorNumber: la.colorNumber,
      trueColor: la.trueColor,
      lineTypeName: la.lineTypeName,
      vertices: [
        { x: pPrev.x, y: pPrev.y },
        { x: preview.p1.x, y: preview.p1.y },
        { x: preview.p2.x, y: preview.p2.y },
        { x: pNext.x, y: pNext.y },
      ],
      closed: false,
    },
    false,
  );
  return true;
}

export type { CadArcEntity };
