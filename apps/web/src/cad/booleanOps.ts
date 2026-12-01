import { tessellateArc2D, tessellateBulge } from '@shibalens/loaders/dxf';
import type { CadDocument } from './document';
import {
  cross,
  dist,
  dot,
  flattenPathNodes,
  scaleV,
  sub,
} from './geometry2d';
import type { BooleanOp, CadEntity, CadVertex, Vec2 } from './types';

function entityToClosedPolygon(e: CadEntity): Vec2[] | null {
  let pts: Vec2[] = [];
  if (e.type === 'CIRCLE') {
    pts = tessellateArc2D(e.center.x, e.center.y, e.radius, 0, Math.PI * 2, true)
      .slice(0, -1)
      .map((p) => ({ x: p[0], y: p[1] }));
  } else if (e.type === 'LWPOLYLINE' && e.closed && e.vertices.length >= 3) {
    const n = e.vertices.length;
    for (let i = 0; i < n; i++) {
      const a = e.vertices[i];
      const b = e.vertices[(i + 1) % n];
      pts.push({ x: a.x, y: a.y });
      if (a.bulge && Math.abs(a.bulge) > 1e-7) {
        for (const ap of tessellateBulge([a.x, a.y], [b.x, b.y], a.bulge)) {
          pts.push({ x: ap[0], y: ap[1] });
        }
      }
    }
  } else if (e.type === 'PATH' && e.closed && e.nodes.length >= 3) {
    pts = flattenPathNodes(e.nodes, true, 0.08).slice(0, -1);
  } else {
    return null;
  }

  // 清理零长重复点并强制 CCW 绕向
  const cleaned: Vec2[] = [];
  for (const p of pts) {
    if (!cleaned.length || dist(cleaned[cleaned.length - 1], p) > 1e-5) cleaned.push(p);
  }
  if (cleaned.length >= 2 && dist(cleaned[0], cleaned[cleaned.length - 1]) <= 1e-5) cleaned.pop();
  if (cleaned.length < 3) return null;

  let area = 0;
  for (let i = 0; i < cleaned.length; i++) {
    const a = cleaned[i];
    const b = cleaned[(i + 1) % cleaned.length];
    area += a.x * b.y - b.x * a.y;
  }
  if (area < 0) cleaned.reverse();
  return cleaned;
}

function pointInPoly(pt: Vec2, poly: Vec2[]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const xi = poly[i].x, yi = poly[i].y;
    const xj = poly[j].x, yj = poly[j].y;
    if ((yi > pt.y) !== (yj > pt.y) && pt.x < ((xj - xi) * (pt.y - yi)) / (yj - yi) + xi) {
      inside = !inside;
    }
  }
  return inside;
}

function pointOnEdge(pt: Vec2, poly: Vec2[], tol = 1e-4): boolean {
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i];
    const b = poly[(i + 1) % poly.length];
    const ab = sub(b, a);
    const l2 = dot(ab, ab);
    if (l2 < 1e-12) continue;
    const t = dot(sub(pt, a), ab) / l2;
    if (t < -1e-4 || t > 1 + 1e-4) continue;
    const proj = { x: a.x + ab.x * t, y: a.y + ab.y * t };
    if (dist(pt, proj) <= tol) return true;
  }
  return false;
}

function splitPolygonPair(polyA: Vec2[], polyB: Vec2[], op: BooleanOp): Vec2[][] {
  const splitEdges = (src: Vec2[], other: Vec2[]): { a: Vec2; b: Vec2 }[] => {
    const out: { a: Vec2; b: Vec2 }[] = [];
    for (let i = 0; i < src.length; i++) {
      const p1 = src[i];
      const p2 = src[(i + 1) % src.length];
      const d = sub(p2, p1);
      const l2 = dot(d, d);
      if (l2 < 1e-12) continue;
      const ts = [0, 1];
      for (let j = 0; j < other.length; j++) {
        const q1 = other[j];
        const q2 = other[(j + 1) % other.length];
        const dq = sub(q2, q1);
        const denom = cross(d, dq);
        if (Math.abs(denom) < 1e-10) continue;
        const diff = sub(q1, p1);
        const t = cross(diff, dq) / denom;
        const u = cross(diff, d) / denom;
        if (t > 1e-5 && t < 1 - 1e-5 && u >= -1e-5 && u <= 1 + 1e-5) ts.push(t);
      }
      ts.sort((x, y) => x - y);
      const uniq: number[] = [];
      for (const t of ts) if (!uniq.length || t - uniq[uniq.length - 1] > 1e-5) uniq.push(t);
      for (let k = 0; k < uniq.length - 1; k++) {
        const sa = { x: p1.x + d.x * uniq[k], y: p1.y + d.y * uniq[k] };
        const sb = { x: p1.x + d.x * uniq[k + 1], y: p1.y + d.y * uniq[k + 1] };
        if (dist(sa, sb) > 1e-5) out.push({ a: sa, b: sb });
      }
    }
    return out;
  };

  const segsA = splitEdges(polyA, polyB);
  const segsB = splitEdges(polyB, polyA);
  const kept: { a: Vec2; b: Vec2 }[] = [];

  for (const s of segsA) {
    const mid = scaleV({ x: s.a.x + s.b.x, y: s.a.y + s.b.y }, 0.5);
    const onB = pointOnEdge(mid, polyB);
    const inB = !onB && pointInPoly(mid, polyB);
    if (op === 'union' && !inB) kept.push(s);
    else if (op === 'subtract' && !inB && !onB) kept.push(s);
    else if (op === 'intersect' && (inB || onB)) kept.push(s);
    else if (op === 'xor' && !onB) kept.push(inB ? { a: s.b, b: s.a } : s);
  }

  for (const s of segsB) {
    const mid = scaleV({ x: s.a.x + s.b.x, y: s.a.y + s.b.y }, 0.5);
    const onA = pointOnEdge(mid, polyA);
    const inA = !onA && pointInPoly(mid, polyA);
    if (onA) continue;
    if (op === 'union' && !inA) kept.push(s);
    else if (op === 'subtract' && inA) kept.push({ a: s.b, b: s.a }); // 翻转方向围出凹口
    else if (op === 'intersect' && inA) kept.push(s);
    else if (op === 'xor') kept.push(inA ? { a: s.b, b: s.a } : s);
  }

  // 把有向线段链成闭合环
  const used = new Uint8Array(kept.length);
  const loops: Vec2[][] = [];
  const snapTol = 1e-3;

  for (let i = 0; i < kept.length; i++) {
    if (used[i]) continue;
    used[i] = 1;
    const ring: Vec2[] = [kept[i].a, kept[i].b];
    for (let step = 0; step < kept.length; step++) {
      const head = ring[0];
      const tail = ring[ring.length - 1];
      if (ring.length >= 3 && dist(tail, head) <= snapTol) {
        ring.pop();
        break;
      }
      let nextIdx = -1;
      let bestD = snapTol;
      for (let j = 0; j < kept.length; j++) {
        if (used[j]) continue;
        const d = dist(tail, kept[j].a);
        if (d <= bestD) {
          bestD = d;
          nextIdx = j;
        }
      }
      if (nextIdx < 0) break;
      used[nextIdx] = 1;
      ring.push(kept[nextIdx].b);
    }

    if (ring.length >= 3) {
      // 简化共线冗余顶点
      const simplified: Vec2[] = [];
      for (let k = 0; k < ring.length; k++) {
        const prev = ring[(k - 1 + ring.length) % ring.length];
        const cur = ring[k];
        const next = ring[(k + 1) % ring.length];
        const d1 = sub(cur, prev);
        const d2 = sub(next, cur);
        const l1 = Math.hypot(d1.x, d1.y);
        const l2 = Math.hypot(d2.x, d2.y);
        if (l1 > 1e-6 && l2 > 1e-6 && Math.abs(cross(d1, d2)) > 1e-5 * l1 * l2) {
          simplified.push(cur);
        }
      }
      if (simplified.length >= 3) loops.push(simplified);
    }
  }

  return loops;
}

/** 对选中的闭合轮廓执行 2D 布尔运算（并集 / 差集 / 交集 / 异或） */
export function applyBooleanOp(doc: CadDocument, entityIds: number[], op: BooleanOp): CadEntity[] {
  const sources = doc.getEntities(entityIds).filter((e) => doc.isLayerEditable(e.layer));
  const polys: { entity: CadEntity; ring: Vec2[] }[] = [];
  for (const s of sources) {
    const r = entityToClosedPolygon(s);
    if (r) polys.push({ entity: s, ring: r });
  }
  if (polys.length < 2) return [];

  let currentRings: Vec2[][] = [polys[0].ring];
  for (let i = 1; i < polys.length; i++) {
    const nextRings: Vec2[][] = [];
    for (const r of currentRings) {
      nextRings.push(...splitPolygonPair(r, polys[i].ring, op));
    }
    currentRings = nextRings;
  }

  const base = polys[0].entity;
  doc.saveUndo();
  doc.removeEntities(polys.map((p) => p.entity.id), false);

  const created: CadEntity[] = [];
  for (const ring of currentRings) {
    const vertices: CadVertex[] = ring.map((p) => ({ x: p.x, y: p.y }));
    created.push(
      doc.addEntity(
        {
          type: 'LWPOLYLINE',
          layer: base.layer,
          colorNumber: base.colorNumber,
          trueColor: base.trueColor,
          lineTypeName: base.lineTypeName,
          vertices,
          closed: true,
        },
        false,
      ),
    );
  }
  return created;
}
