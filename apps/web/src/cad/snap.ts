import type { CadDocument } from './document';
import { add, ccwSweep, dist, normAngle, pointToSegmentDist, scaleV, segmentSegmentIntersection } from './geometry2d';
import type { SnapKind2D, SnapResult, Vec2 } from './types';

export function applyOrtho(cursor: Vec2, ref?: Vec2 | null): Vec2 {
  if (!ref) return cursor;
  const dx = Math.abs(cursor.x - ref.x);
  const dy = Math.abs(cursor.y - ref.y);
  return dx >= dy ? { x: cursor.x, y: ref.y } : { x: ref.x, y: cursor.y };
}

export function findSnap(
  doc: CadDocument,
  rawCursor: Vec2,
  pxPerUnit: number,
  options: {
    osnap: boolean;
    gridSnap: boolean;
    gridStep: number;
    ortho: boolean;
    refPoint?: Vec2 | null;
    excludeIds?: Set<number>;
  },
): SnapResult | null {
  const cursor = options.ortho ? applyOrtho(rawCursor, options.refPoint) : rawCursor;
  const tol = 12 / Math.max(pxPerUnit, 1e-6);

  if (options.osnap) {
    let best: { point: Vec2; kind: SnapKind2D; d: number; priority: number } | null = null;
    const consider = (pt: Vec2, kind: SnapKind2D, priority: number) => {
      const d = dist(cursor, pt);
      if (d > tol) return;
      if (!best || d < best.d - tol * 0.15 || (Math.abs(d - best.d) <= tol * 0.15 && priority < best.priority)) {
        best = { point: pt, kind, d, priority };
      }
    };

    const nearSegments: [Vec2, Vec2][] = [];
    const pad = tol * 4;
    for (const e of doc.orderedVisibleEntities()) {
      if (options.excludeIds?.has(e.id)) continue;
      switch (e.type) {
        case 'LINE': {
          consider(e.start, 'endpoint', 1);
          consider(e.end, 'endpoint', 1);
          consider(scaleV(add(e.start, e.end), 0.5), 'midpoint', 2);
          if (options.refPoint) {
            const foot = pointToSegmentDist(options.refPoint, e.start, e.end);
            if (foot.t > 0.01 && foot.t < 0.99) consider(foot.closest, 'perpendicular', 2);
          }
          const minX = Math.min(e.start.x, e.end.x) - pad;
          const maxX = Math.max(e.start.x, e.end.x) + pad;
          const minY = Math.min(e.start.y, e.end.y) - pad;
          const maxY = Math.max(e.start.y, e.end.y) + pad;
          if (cursor.x >= minX && cursor.x <= maxX && cursor.y >= minY && cursor.y <= maxY) {
            nearSegments.push([e.start, e.end]);
          }
          break;
        }
        case 'LWPOLYLINE': {
          const n = e.vertices.length;
          const segCount = e.closed ? n : n - 1;
          for (let i = 0; i < n; i++) {
            consider({ x: e.vertices[i].x, y: e.vertices[i].y }, 'endpoint', 1);
          }
          for (let i = 0; i < segCount; i++) {
            const a = e.vertices[i];
            const b = e.vertices[(i + 1) % n];
            if (!a.bulge || Math.abs(a.bulge) < 1e-7) {
              consider({ x: (a.x + b.x) * 0.5, y: (a.y + b.y) * 0.5 }, 'midpoint', 2);
              if (options.refPoint) {
                const foot = pointToSegmentDist(options.refPoint, a, b);
                if (foot.t > 0.01 && foot.t < 0.99) consider(foot.closest, 'perpendicular', 2);
              }
              const minX = Math.min(a.x, b.x) - pad;
              const maxX = Math.max(a.x, b.x) + pad;
              const minY = Math.min(a.y, b.y) - pad;
              const maxY = Math.max(a.y, b.y) + pad;
              if (cursor.x >= minX && cursor.x <= maxX && cursor.y >= minY && cursor.y <= maxY) {
                nearSegments.push([{ x: a.x, y: a.y }, { x: b.x, y: b.y }]);
              }
            }
          }
          break;
        }
        case 'CIRCLE': {
          consider(e.center, 'center', 1);
          consider({ x: e.center.x + e.radius, y: e.center.y }, 'quadrant', 3);
          consider({ x: e.center.x - e.radius, y: e.center.y }, 'quadrant', 3);
          consider({ x: e.center.x, y: e.center.y + e.radius }, 'quadrant', 3);
          consider({ x: e.center.x, y: e.center.y - e.radius }, 'quadrant', 3);
          if (options.refPoint) {
            const dRef = dist(options.refPoint, e.center);
            if (dRef > e.radius + 1e-4) {
              const base = Math.atan2(options.refPoint.y - e.center.y, options.refPoint.x - e.center.x);
              const alpha = Math.acos(Math.min(1, e.radius / dRef));
              for (const ang of [base + alpha, base - alpha]) {
                consider(
                  { x: e.center.x + Math.cos(ang) * e.radius, y: e.center.y + Math.sin(ang) * e.radius },
                  'tangent',
                  2,
                );
              }
            }
          }
          break;
        }
        case 'ARC': {
          consider(e.center, 'center', 1);
          consider({ x: e.center.x + Math.cos(e.startAngle) * e.radius, y: e.center.y + Math.sin(e.startAngle) * e.radius }, 'endpoint', 1);
          consider({ x: e.center.x + Math.cos(e.endAngle) * e.radius, y: e.center.y + Math.sin(e.endAngle) * e.radius }, 'endpoint', 1);
          const sweep = ccwSweep(e.startAngle, e.endAngle);
          const midA = e.startAngle + sweep * 0.5;
          consider({ x: e.center.x + Math.cos(midA) * e.radius, y: e.center.y + Math.sin(midA) * e.radius }, 'midpoint', 2);
          if (options.refPoint) {
            const dRef = dist(options.refPoint, e.center);
            if (dRef > e.radius + 1e-4) {
              const base = Math.atan2(options.refPoint.y - e.center.y, options.refPoint.x - e.center.x);
              const alpha = Math.acos(Math.min(1, e.radius / dRef));
              for (const ang of [base + alpha, base - alpha]) {
                if (normAngle(ang - e.startAngle) <= sweep + 1e-4) {
                  consider(
                    { x: e.center.x + Math.cos(ang) * e.radius, y: e.center.y + Math.sin(ang) * e.radius },
                    'tangent',
                    2,
                  );
                }
              }
            }
          }
          break;
        }
        case 'TEXT':
          consider(e.position, 'endpoint', 2);
          break;
        default:
          break;
      }
    }

    // 附近线段交点捕捉
    const limit = Math.min(nearSegments.length, 48);
    for (let i = 0; i < limit; i++) {
      for (let j = i + 1; j < limit; j++) {
        const ix = segmentSegmentIntersection(nearSegments[i][0], nearSegments[i][1], nearSegments[j][0], nearSegments[j][1]);
        if (ix) consider(ix, 'intersection', 2);
      }
    }

    if (best !== null) {
      const matched = best as { point: Vec2; kind: SnapKind2D };
      return { point: matched.point, kind: matched.kind };
    }
  }

  if (options.gridSnap && options.gridStep > 0) {
    const g = options.gridStep;
    const gx = Math.round(cursor.x / g) * g;
    const gy = Math.round(cursor.y / g) * g;
    if (Math.hypot(cursor.x - gx, cursor.y - gy) <= tol) {
      return { point: { x: gx, y: gy }, kind: 'grid' };
    }
  }

  if (options.ortho && options.refPoint) {
    return { point: cursor, kind: 'grid' };
  }

  return null;
}
