import type { CadDocument } from './document';
import {
  add,
  cross,
  dist,
  dot,
  len,
  lineLineIntersection,
  norm,
  perpCCW,
  rotatePt,
  scaleV,
  sub,
} from './geometry2d';
import type { CadArcEntity, CadCircleEntity, CadEntity, CadLineEntity, SketchConstraintKind, Vec2 } from './types';

function getOrderedEntities(doc: CadDocument, entityIds: number[]): CadEntity[] {
  const out: CadEntity[] = [];
  const seen = new Set<number>();
  for (const id of entityIds) {
    if (seen.has(id)) continue;
    const e = doc.getEntity(id);
    if (e) {
      seen.add(id);
      out.push(e);
    }
  }
  return out;
}

function isCircular(e: CadEntity): e is CadCircleEntity | CadArcEntity {
  return e.type === 'CIRCLE' || e.type === 'ARC';
}

function translateEntityInPlace(e: CadEntity, dx: number, dy: number): void {
  switch (e.type) {
    case 'LINE':
      e.start.x += dx;
      e.start.y += dy;
      e.end.x += dx;
      e.end.y += dy;
      break;
    case 'CIRCLE':
    case 'ARC':
    case 'ELLIPSE':
      e.center.x += dx;
      e.center.y += dy;
      break;
    case 'LWPOLYLINE':
      for (const v of e.vertices) {
        v.x += dx;
        v.y += dy;
      }
      break;
    case 'PATH':
      for (const n of e.nodes) {
        n.x += dx;
        n.y += dy;
        if (n.inHandle) {
          n.inHandle.x += dx;
          n.inHandle.y += dy;
        }
        if (n.outHandle) {
          n.outHandle.x += dx;
          n.outHandle.y += dy;
        }
      }
      break;
    case 'TEXT':
      e.position.x += dx;
      e.position.y += dy;
      break;
    default:
      break;
  }
}

function orientLineAroundMidpoint(line: CadLineEntity, dirUnit: Vec2, keepLength?: number): void {
  const cur = sub(line.end, line.start);
  const length = keepLength ?? len(cur);
  if (length < 1e-8) return;
  let u = norm(dirUnit);
  if (len(u) < 0.5) return;
  if (len(cur) > 1e-8 && dot(cur, u) < 0) u = scaleV(u, -1);
  const mid = scaleV(add(line.start, line.end), 0.5);
  const half = scaleV(u, length * 0.5);
  line.start = sub(mid, half);
  line.end = add(mid, half);
}

/** 根据当前选中顺序与图元类型，动态返回 Shapr3D 风格的可用草图约束列表 */
export function getAvailableConstraints(entities: CadEntity[]): SketchConstraintKind[] {
  if (entities.length === 0) return [];
  const allLines = entities.every((e) => e.type === 'LINE');
  const allCircular = entities.every(isCircular);

  if (entities.length === 1) {
    if (entities[0].type === 'LINE') return ['horizontal', 'vertical'];
    return [];
  }

  if (allLines) {
    const res: SketchConstraintKind[] = ['parallel'];
    if (entities.length === 2) res.push('perpendicular', 'coincident', 'midpoint');
    res.push('collinear', 'equal', 'horizontal', 'vertical');
    return res;
  }

  if (allCircular) {
    const res: SketchConstraintKind[] = ['concentric', 'equal'];
    if (entities.length === 2) res.push('tangent', 'coincident');
    return res;
  }

  if (entities.length === 2) {
    const a = entities[0];
    const b = entities[1];
    if ((a.type === 'LINE' && isCircular(b)) || (isCircular(a) && b.type === 'LINE')) {
      return ['tangent', 'coincident', 'midpoint', 'horizontal', 'vertical'];
    }
    const supported = (e: CadEntity) => e.type === 'LINE' || e.type === 'LWPOLYLINE' || isCircular(e);
    if (supported(a) && supported(b) && (a.type === 'LWPOLYLINE' || b.type === 'LWPOLYLINE')) {
      return ['coincident'];
    }
  }

  return [];
}

/** 对选中图元施加指定几何约束（遵循选择顺序：首个选中图元作为锚点基准） */
export function applySketchConstraint(doc: CadDocument, entityIds: number[], kind: SketchConstraintKind): boolean {
  const ents = getOrderedEntities(doc, entityIds);
  if (!ents.length) return false;
  if (ents.some((e) => !doc.isLayerEditable(e.layer))) return false;
  const available = getAvailableConstraints(ents);
  if (!available.includes(kind)) return false;

  doc.saveUndo();

  switch (kind) {
    case 'horizontal': {
      for (const e of ents) {
        if (e.type !== 'LINE') continue;
        const dx = e.end.x - e.start.x;
        const u = { x: dx < -1e-6 ? -1 : 1, y: 0 };
        const L = dist(e.start, e.end);
        const mid = scaleV(add(e.start, e.end), 0.5);
        e.start = { x: mid.x - (u.x * L) * 0.5, y: mid.y };
        e.end = { x: mid.x + (u.x * L) * 0.5, y: mid.y };
      }
      return true;
    }

    case 'vertical': {
      for (const e of ents) {
        if (e.type !== 'LINE') continue;
        const dy = e.end.y - e.start.y;
        const sgn = dy < -1e-6 ? -1 : 1;
        const L = dist(e.start, e.end);
        const mid = scaleV(add(e.start, e.end), 0.5);
        e.start = { x: mid.x, y: mid.y - sgn * L * 0.5 };
        e.end = { x: mid.x, y: mid.y + sgn * L * 0.5 };
      }
      return true;
    }

    case 'parallel': {
      const anchor = ents[0];
      if (anchor.type !== 'LINE') return false;
      const u = norm(sub(anchor.end, anchor.start));
      if (len(u) < 0.5) return false;
      for (let i = 1; i < ents.length; i++) {
        const b = ents[i];
        if (b.type === 'LINE') orientLineAroundMidpoint(b, u);
      }
      return true;
    }

    case 'perpendicular': {
      if (ents.length !== 2 || ents[0].type !== 'LINE' || ents[1].type !== 'LINE') return false;
      const u = norm(sub(ents[0].end, ents[0].start));
      if (len(u) < 0.5) return false;
      orientLineAroundMidpoint(ents[1], perpCCW(u));
      return true;
    }

    case 'concentric': {
      const anchor = ents[0];
      if (!isCircular(anchor)) return false;
      for (let i = 1; i < ents.length; i++) {
        const b = ents[i];
        if (isCircular(b)) {
          b.center = { x: anchor.center.x, y: anchor.center.y };
        }
      }
      return true;
    }

    case 'collinear': {
      const anchor = ents[0];
      if (anchor.type !== 'LINE') return false;
      const u = norm(sub(anchor.end, anchor.start));
      if (len(u) < 0.5) return false;
      for (let i = 1; i < ents.length; i++) {
        const b = ents[i];
        if (b.type !== 'LINE') continue;
        const origLen = dist(b.start, b.end);
        const projS = add(anchor.start, scaleV(u, dot(sub(b.start, anchor.start), u)));
        const projE = add(anchor.start, scaleV(u, dot(sub(b.end, anchor.start), u)));
        if (dist(projS, projE) > 1e-4) {
          b.start = projS;
          b.end = projE;
        } else {
          const midProj = scaleV(add(projS, projE), 0.5);
          b.start = sub(midProj, scaleV(u, origLen * 0.5));
          b.end = add(midProj, scaleV(u, origLen * 0.5));
        }
      }
      return true;
    }

    case 'equal': {
      const anchor = ents[0];
      if (anchor.type === 'LINE') {
        const targetLen = dist(anchor.start, anchor.end);
        for (let i = 1; i < ents.length; i++) {
          const b = ents[i];
          if (b.type === 'LINE') {
            orientLineAroundMidpoint(b, norm(sub(b.end, b.start)), targetLen);
          }
        }
        return true;
      }
      if (isCircular(anchor)) {
        for (let i = 1; i < ents.length; i++) {
          const b = ents[i];
          if (isCircular(b)) b.radius = anchor.radius;
        }
        return true;
      }
      return false;
    }

    case 'tangent': {
      if (ents.length !== 2) return false;
      const a = ents[0];
      const b = ents[1];
      if (isCircular(a) && isCircular(b)) {
        const v = sub(b.center, a.center);
        const d = len(v);
        const u = d > 1e-6 ? scaleV(v, 1 / d) : { x: 1, y: 0 };
        const diffR = Math.abs(a.radius - b.radius);
        const internal = d < Math.max(a.radius, b.radius) && diffR > 1e-4;
        const targetD = internal ? diffR : a.radius + b.radius;
        b.center = add(a.center, scaleV(u, targetD));
        return true;
      }
      const line = a.type === 'LINE' ? a : b.type === 'LINE' ? b : null;
      const circ = isCircular(a) ? a : isCircular(b) ? b : null;
      if (!line || !circ) return false;
      const u = norm(sub(line.end, line.start));
      if (len(u) < 0.5) return false;
      const n = perpCCW(u);
      const signedDist = dot(sub(circ.center, line.start), n);
      const sgn = signedDist >= 0 ? 1 : -1;
      const excess = signedDist - sgn * circ.radius;
      if (a === circ) {
        // 圆是锚点：平移直线使其与圆相切
        translateEntityInPlace(line, n.x * excess, n.y * excess);
      } else {
        // 直线是锚点：平移圆心使其与直线相切
        translateEntityInPlace(circ, -n.x * excess, -n.y * excess);
      }
      return true;
    }

    case 'midpoint': {
      if (ents.length !== 2) return false;
      const a = ents[0];
      const b = ents[1];
      if (a.type === 'LINE' && b.type === 'LINE') {
        const midA = scaleV(add(a.start, a.end), 0.5);
        if (dist(b.start, midA) <= dist(b.end, midA)) b.start = { ...midA };
        else b.end = { ...midA };
        return true;
      }
      if (a.type === 'LINE' && isCircular(b)) {
        b.center = scaleV(add(a.start, a.end), 0.5);
        return true;
      }
      if (isCircular(a) && b.type === 'LINE') {
        const midB = scaleV(add(b.start, b.end), 0.5);
        translateEntityInPlace(b, a.center.x - midB.x, a.center.y - midB.y);
        return true;
      }
      return false;
    }

    case 'coincident': {
      if (ents.length !== 2) return false;
      const a = ents[0];
      const b = ents[1];
      if (a.type === 'LINE' && b.type === 'LINE') {
        const pairs: [Vec2, 'start' | 'end', number][] = [
          [a.start, 'start', dist(a.start, b.start)],
          [a.start, 'end', dist(a.start, b.end)],
          [a.end, 'start', dist(a.end, b.start)],
          [a.end, 'end', dist(a.end, b.end)],
        ];
        pairs.sort((x, y) => x[2] - y[2]);
        const [ptA, keyB] = pairs[0];
        b[keyB] = { x: ptA.x, y: ptA.y };
        return true;
      }
      if (isCircular(a) && isCircular(b)) {
        b.center = { x: a.center.x, y: a.center.y };
        return true;
      }
      if ((a.type === 'LINE' && isCircular(b)) || (isCircular(a) && b.type === 'LINE')) {
        const line = a.type === 'LINE' ? a : (b as CadLineEntity);
        const circ = isCircular(a) ? a : (b as CadCircleEntity | CadArcEntity);
        const candidates: { ep: 'start' | 'end'; pt: Vec2; toCenter: boolean; d: number }[] = [];
        for (const ep of ['start', 'end'] as const) {
          const p = line[ep];
          const dc = dist(p, circ.center);
          candidates.push({ ep, pt: p, toCenter: true, d: dc });
          candidates.push({ ep, pt: p, toCenter: false, d: Math.abs(dc - circ.radius) });
        }
        candidates.sort((x, y) => x.d - y.d);
        const pick = candidates[0];
        const targetPt = pick.toCenter
          ? { x: circ.center.x, y: circ.center.y }
          : (() => {
              const v = sub(pick.pt, circ.center);
              const u = len(v) > 1e-6 ? norm(v) : { x: 1, y: 0 };
              return add(circ.center, scaleV(u, circ.radius));
            })();
        if (a === circ) {
          line[pick.ep] = targetPt;
        } else {
          translateEntityInPlace(circ, pick.pt.x - targetPt.x, pick.pt.y - targetPt.y);
        }
        return true;
      }

      // 多段线等兜底：吸附最近点对
      const keyPts = (e: CadEntity): Vec2[] => {
        if (e.type === 'LINE') return [e.start, e.end];
        if (e.type === 'LWPOLYLINE') return e.vertices.map((v) => ({ x: v.x, y: v.y }));
        if (isCircular(e)) return [e.center];
        return [];
      };
      const ptsA = keyPts(a);
      const ptsB = keyPts(b);
      if (!ptsA.length || !ptsB.length) return false;
      let bestPair: [Vec2, Vec2] = [ptsA[0], ptsB[0]];
      let bestD = Infinity;
      for (const pa of ptsA) {
        for (const pb of ptsB) {
          const d = dist(pa, pb);
          if (d < bestD) {
            bestD = d;
            bestPair = [pa, pb];
          }
        }
      }
      translateEntityInPlace(b, bestPair[0].x - bestPair[1].x, bestPair[0].y - bestPair[1].y);
      return true;
    }
  }
}

/** 测量两条几何要素之间的夹角（°）或间距（mm），用于 Shapr3D 浮动数值锁角/锁距 */
export function measureSelectionRelation(entities: CadEntity[]): { kind: 'angle' | 'distance'; value: number } | null {
  if (entities.length !== 2) return null;
  const [a, b] = entities;
  if (a.type === 'LINE' && b.type === 'LINE') {
    const uA = norm(sub(a.end, a.start));
    const uB = norm(sub(b.end, b.start));
    if (len(uA) < 0.5 || len(uB) < 0.5) return null;
    if (Math.abs(cross(uA, uB)) < 1e-3) {
      const n = perpCCW(uA);
      const midB = scaleV(add(b.start, b.end), 0.5);
      return { kind: 'distance', value: Math.abs(dot(sub(midB, a.start), n)) };
    }
    const c = Math.max(-1, Math.min(1, Math.abs(dot(uA, uB))));
    return { kind: 'angle', value: (Math.acos(c) * 180) / Math.PI };
  }
  if (isCircular(a) && isCircular(b)) {
    return { kind: 'distance', value: dist(a.center, b.center) };
  }
  if ((a.type === 'LINE' && isCircular(b)) || (isCircular(a) && b.type === 'LINE')) {
    const line = a.type === 'LINE' ? a : (b as CadLineEntity);
    const circ = isCircular(a) ? a : (b as CadCircleEntity | CadArcEntity);
    const u = norm(sub(line.end, line.start));
    if (len(u) < 0.5) return null;
    const n = perpCCW(u);
    return { kind: 'distance', value: Math.abs(dot(sub(circ.center, line.start), n)) };
  }
  return null;
}

/** 直接输入目标角度（°）或目标间距（mm）修改第二个选中对象 */
export function applySelectionRelation(doc: CadDocument, entityIds: number[], value: number): boolean {
  if (!Number.isFinite(value) || value < 0) return false;
  const ents = getOrderedEntities(doc, entityIds);
  if (ents.length !== 2 || ents.some((e) => !doc.isLayerEditable(e.layer))) return false;
  const rel = measureSelectionRelation(ents);
  if (!rel) return false;
  const [a, b] = ents;

  doc.saveUndo();

  if (a.type === 'LINE' && b.type === 'LINE') {
    const uA = norm(sub(a.end, a.start));
    const uB = norm(sub(b.end, b.start));
    if (rel.kind === 'distance') {
      const n = perpCCW(uA);
      const midB = scaleV(add(b.start, b.end), 0.5);
      const curSigned = dot(sub(midB, a.start), n);
      const sgn = curSigned >= 0 ? 1 : -1;
      const shift = sgn * value - curSigned;
      translateEntityInPlace(b, n.x * shift, n.y * shift);
      return true;
    }
    const clampedDeg = Math.max(0.01, Math.min(179.99, value));
    const rad = (clampedDeg * Math.PI) / 180;
    const midB = scaleV(add(b.start, b.end), 0.5);
    const ix = lineLineIntersection(a.start, a.end, b.start, b.end);
    const pivot = ix && dist(ix, midB) < 5000 ? ix : midB;
    const angA = Math.atan2(uA.y, uA.x);
    const angB = Math.atan2(uB.y, uB.x);
    const candidates = [angA + rad, angA - rad, angA + Math.PI - rad, angA - Math.PI + rad];
    let bestDelta = Infinity;
    for (const c of candidates) {
      const d = ((c - angB + Math.PI * 3) % (Math.PI * 2)) - Math.PI;
      if (Math.abs(d) < Math.abs(bestDelta)) {
        bestDelta = d;
      }
    }
    b.start = rotatePt(b.start, pivot, bestDelta);
    b.end = rotatePt(b.end, pivot, bestDelta);
    return true;
  }

  if (isCircular(a) && isCircular(b)) {
    const v = sub(b.center, a.center);
    const u = len(v) > 1e-6 ? norm(v) : { x: 1, y: 0 };
    b.center = add(a.center, scaleV(u, value));
    return true;
  }

  if ((a.type === 'LINE' && isCircular(b)) || (isCircular(a) && b.type === 'LINE')) {
    const line = a.type === 'LINE' ? a : (b as CadLineEntity);
    const circ = isCircular(a) ? a : (b as CadCircleEntity | CadArcEntity);
    const u = norm(sub(line.end, line.start));
    const n = perpCCW(u);
    const curSigned = dot(sub(circ.center, line.start), n);
    const sgn = curSigned >= 0 ? 1 : -1;
    const delta = sgn * value - curSigned;
    if (a === line) translateEntityInPlace(circ, n.x * delta, n.y * delta);
    else translateEntityInPlace(line, -n.x * delta, -n.y * delta);
    return true;
  }

  return false;
}
