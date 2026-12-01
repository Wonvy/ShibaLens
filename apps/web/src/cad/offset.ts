import { bulgeArcInfo } from '@shibalens/loaders/dxf';
import {
  add,
  bulgeFromArc,
  cross,
  dist,
  dot,
  len,
  lineLineIntersection,
  norm,
  perpCCW,
  polylineSignedArea,
  scaleV,
  sub,
} from './geometry2d';
import type { CadEntity, CadEntityInput, CadVertex, Vec2 } from './types';

function offsetDirectionSign(poly: Extract<CadEntity, { type: 'LWPOLYLINE' }>, sidePoint: Vec2): number {
  const n = poly.vertices.length;
  if (n < 2) return 1;
  // 找距 sidePoint 最近的线段判断鼠标在左/右（内/外）侧
  const segCount = poly.closed ? n : n - 1;
  let bestD = Infinity;
  let bestSide = 1;
  for (let i = 0; i < segCount; i++) {
    const a = poly.vertices[i];
    const b = poly.vertices[(i + 1) % n];
    const ab = sub(b, a);
    const l = len(ab);
    if (l < 1e-8) continue;
    const t = Math.max(0, Math.min(1, dot(sub(sidePoint, a), ab) / (l * l)));
    const proj = add(a, scaleV(ab, t));
    const d = dist(sidePoint, proj);
    if (d < bestD) {
      bestD = d;
      bestSide = cross(ab, sub(sidePoint, a)) >= 0 ? 1 : -1;
    }
  }
  return bestSide;
}

/** 对直线、圆、圆弧或多段线做等距偏移（返回新实体模板，不直接改原实体） */
export function offsetEntity(entity: CadEntity, distance: number, sidePoint: Vec2): CadEntityInput | null {
  const d = Math.abs(distance);
  if (d < 1e-5) return null;

  const base = {
    layer: entity.layer,
    colorNumber: entity.colorNumber,
    trueColor: entity.trueColor,
    lineTypeName: entity.lineTypeName,
  };

  if (entity.type === 'LINE') {
    const dir = norm(sub(entity.end, entity.start));
    if (len(dir) < 1e-8) return null;
    const left = perpCCW(dir);
    const sign = dot(sub(sidePoint, entity.start), left) >= 0 ? 1 : -1;
    const shift = scaleV(left, sign * d);
    return {
      ...base,
      type: 'LINE',
      start: add(entity.start, shift),
      end: add(entity.end, shift),
    };
  }

  if (entity.type === 'CIRCLE') {
    const outside = dist(sidePoint, entity.center) >= entity.radius;
    const newR = outside ? entity.radius + d : entity.radius - d;
    if (newR <= 1e-4) return null;
    return {
      ...base,
      type: 'CIRCLE',
      center: { ...entity.center },
      radius: newR,
    };
  }

  if (entity.type === 'ARC') {
    const outside = dist(sidePoint, entity.center) >= entity.radius;
    const newR = outside ? entity.radius + d : entity.radius - d;
    if (newR <= 1e-4) return null;
    return {
      ...base,
      type: 'ARC',
      center: { ...entity.center },
      radius: newR,
      startAngle: entity.startAngle,
      endAngle: entity.endAngle,
    };
  }

  if (entity.type === 'LWPOLYLINE' && entity.vertices.length >= 2) {
    const verts = entity.vertices;
    const n = verts.length;
    const segCount = entity.closed ? n : n - 1;
    // sign = +1 表示向每段左侧（CCW 法向）偏移
    const sign = offsetDirectionSign(entity, sidePoint);

    // 针对每段生成偏移后的起终点（带圆弧信息）
    interface OffSeg {
      p1: Vec2;
      p2: Vec2;
      bulge?: number;
      isArc: boolean;
      center?: Vec2;
      r?: number;
    }
    const segs: OffSeg[] = [];
    for (let i = 0; i < segCount; i++) {
      const a = verts[i];
      const b = verts[(i + 1) % n];
      if (a.bulge && Math.abs(a.bulge) > 1e-7) {
        const info = bulgeArcInfo([a.x, a.y], [b.x, b.y], a.bulge);
        if (info) {
          const ccw = info.sweep >= 0;
          // CCW 弧的左侧（内法向）指向圆心，CW 弧的左侧指向圆外
          const dr = ccw ? -sign * d : sign * d;
          const newR = info.radius + dr;
          if (newR <= 1e-4) return null;
          const p1 = { x: info.cx + Math.cos(info.startAngle) * newR, y: info.cy + Math.sin(info.startAngle) * newR };
          const p2 = { x: info.cx + Math.cos(info.endAngle) * newR, y: info.cy + Math.sin(info.endAngle) * newR };
          segs.push({ p1, p2, bulge: bulgeFromArc(p1, p2, { x: info.cx, y: info.cy }, ccw), isArc: true, center: { x: info.cx, y: info.cy }, r: newR });
          continue;
        }
      }
      const dir = norm(sub(b, a));
      if (len(dir) < 1e-9) continue;
      const nrm = scaleV(perpCCW(dir), sign * d);
      segs.push({ p1: add(a, nrm), p2: add(b, nrm), isArc: false });
    }
    if (!segs.length) return null;

    const outVerts: CadVertex[] = [];
    if (!entity.closed) {
      outVerts.push(segs[0].bulge ? { ...segs[0].p1, bulge: segs[0].bulge } : { ...segs[0].p1 });
      for (let i = 0; i < segs.length - 1; i++) {
        const s1 = segs[i];
        const s2 = segs[i + 1];
        let corner = s1.p2;
        if (!s1.isArc && !s2.isArc) {
          const ix = lineLineIntersection(s1.p1, s1.p2, s2.p1, s2.p2);
          if (ix && dist(ix, s1.p2) < d * 6) corner = ix;
        }
        outVerts.push(s2.bulge ? { ...corner, bulge: s2.bulge } : { ...corner });
      }
      outVerts.push({ ...segs[segs.length - 1].p2 });
    } else {
      const m = segs.length;
      for (let i = 0; i < m; i++) {
        const prev = segs[(i - 1 + m) % m];
        const curr = segs[i];
        let corner = curr.p1;
        if (!prev.isArc && !curr.isArc) {
          const ix = lineLineIntersection(prev.p1, prev.p2, curr.p1, curr.p2);
          if (ix && dist(ix, curr.p1) < d * 6) corner = ix;
        }
        outVerts.push(curr.bulge ? { ...corner, bulge: curr.bulge } : { ...corner });
      }
    }

    // 防止闭合多段线面积完全反转坍缩
    if (entity.closed && outVerts.length >= 3 && Math.abs(polylineSignedArea(outVerts)) < 1e-6) {
      return null;
    }

    return {
      ...base,
      type: 'LWPOLYLINE',
      vertices: outVerts,
      closed: entity.closed,
    };
  }

  return null;
}
