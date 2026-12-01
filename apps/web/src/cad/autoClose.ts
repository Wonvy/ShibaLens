import type { CadDocument } from './document';
import { add, bulgeFromArc, ccwSweep, dist, lineLineIntersection, reversePolylineVertices, scaleV } from './geometry2d';
import type { AutoCloseOptions, AutoCloseResult, CadEntity, CadEntityInput, CadVertex, Vec2 } from './types';

function entityEndpoints(e: CadEntity): [Vec2, Vec2] | null {
  switch (e.type) {
    case 'LINE':
      return [e.start, e.end];
    case 'ARC': {
      const s = { x: e.center.x + Math.cos(e.startAngle) * e.radius, y: e.center.y + Math.sin(e.startAngle) * e.radius };
      const end = { x: e.center.x + Math.cos(e.endAngle) * e.radius, y: e.center.y + Math.sin(e.endAngle) * e.radius };
      return [s, end];
    }
    case 'LWPOLYLINE':
      if (e.closed || e.vertices.length < 2) return null;
      return [
        { x: e.vertices[0].x, y: e.vertices[0].y },
        { x: e.vertices[e.vertices.length - 1].x, y: e.vertices[e.vertices.length - 1].y },
      ];
    default:
      return null;
  }
}

/** 扫描当前未闭合（开放）端点列表，用于红圈可视化和自动居中 */
export function findOpenEndpoints(doc: CadDocument, selectedIds?: Set<number>, tol = 1e-3): Vec2[] {
  const endpoints: Vec2[] = [];
  for (const e of doc.entities) {
    if (!doc.getLayer(e.layer)?.visible) continue;
    if (selectedIds && selectedIds.size > 0 && !selectedIds.has(e.id)) continue;
    const ep = entityEndpoints(e);
    if (!ep) continue;
    if (dist(ep[0], ep[1]) <= tol) continue;
    endpoints.push(ep[0], ep[1]);
  }

  // 配对消除已相接的端点，只留真正孤立开放的断点
  const matched = new Uint8Array(endpoints.length);
  for (let i = 0; i < endpoints.length; i++) {
    if (matched[i]) continue;
    for (let j = i + 1; j < endpoints.length; j++) {
      if (matched[j]) continue;
      if (dist(endpoints[i], endpoints[j]) <= tol) {
        matched[i] = 1;
        matched[j] = 1;
        break;
      }
    }
  }

  const open: Vec2[] = [];
  for (let i = 0; i < endpoints.length; i++) {
    if (!matched[i]) open.push(endpoints[i]);
  }
  return open;
}

interface OpenChain {
  sourceIds: number[];
  layer: string;
  colorNumber?: number;
  trueColor?: number;
  lineTypeName?: string;
  vertices: CadVertex[];
}

function entityToOpenChain(e: CadEntity): OpenChain | null {
  if (e.type === 'LINE') {
    return {
      sourceIds: [e.id],
      layer: e.layer,
      colorNumber: e.colorNumber,
      trueColor: e.trueColor,
      lineTypeName: e.lineTypeName,
      vertices: [{ x: e.start.x, y: e.start.y }, { x: e.end.x, y: e.end.y }],
    };
  }
  if (e.type === 'ARC') {
    const p1 = { x: e.center.x + Math.cos(e.startAngle) * e.radius, y: e.center.y + Math.sin(e.startAngle) * e.radius };
    const p2 = { x: e.center.x + Math.cos(e.endAngle) * e.radius, y: e.center.y + Math.sin(e.endAngle) * e.radius };
    const sweep = ccwSweep(e.startAngle, e.endAngle);
    if (sweep > Math.PI * 1.15) {
      const midA = e.startAngle + sweep * 0.5;
      const pm = { x: e.center.x + Math.cos(midA) * e.radius, y: e.center.y + Math.sin(midA) * e.radius };
      return {
        sourceIds: [e.id],
        layer: e.layer,
        colorNumber: e.colorNumber,
        trueColor: e.trueColor,
        lineTypeName: e.lineTypeName,
        vertices: [
          { x: p1.x, y: p1.y, bulge: bulgeFromArc(p1, pm, e.center, true) },
          { x: pm.x, y: pm.y, bulge: bulgeFromArc(pm, p2, e.center, true) },
          { x: p2.x, y: p2.y },
        ],
      };
    }
    return {
      sourceIds: [e.id],
      layer: e.layer,
      colorNumber: e.colorNumber,
      trueColor: e.trueColor,
      lineTypeName: e.lineTypeName,
      vertices: [
        { x: p1.x, y: p1.y, bulge: bulgeFromArc(p1, p2, e.center, true) },
        { x: p2.x, y: p2.y },
      ],
    };
  }
  if (e.type === 'LWPOLYLINE' && !e.closed && e.vertices.length >= 2) {
    return {
      sourceIds: [e.id],
      layer: e.layer,
      colorNumber: e.colorNumber,
      trueColor: e.trueColor,
      lineTypeName: e.lineTypeName,
      vertices: e.vertices.map((v) => (v.bulge ? { x: v.x, y: v.y, bulge: v.bulge } : { x: v.x, y: v.y })),
    };
  }
  return null;
}

function joinEndpointGap(
  chainA: OpenChain,
  chainB: OpenChain | null,
  tol: number,
  strategy: AutoCloseOptions['strategy'],
): void {
  const nA = chainA.vertices.length;
  const endA = chainA.vertices[nA - 1];
  const startB = chainB ? chainB.vertices[0] : chainA.vertices[0];
  const gap = dist(endA, startB);
  if (gap <= 1e-6) {
    // 完美贴合：保持连续即可
    if (!chainB) {
      // 自闭合：去掉末尾重复顶点
      if (chainA.vertices.length > 2) chainA.vertices.pop();
    }
    return;
  }

  if (strategy === 'extend') {
    const prevA = chainA.vertices[nA - 2];
    const nextB = chainB ? chainB.vertices[1] : chainA.vertices[1];
    const aHasBulge = !!(prevA.bulge && Math.abs(prevA.bulge) > 1e-6);
    const bHasBulge = !!(startB.bulge && Math.abs(startB.bulge) > 1e-6);
    if (!aHasBulge && !bHasBulge) {
      const ix = lineLineIntersection(prevA, endA, startB, nextB);
      if (ix && dist(ix, endA) <= tol * 3 && dist(ix, startB) <= tol * 3) {
        endA.x = ix.x;
        endA.y = ix.y;
        startB.x = ix.x;
        startB.y = ix.y;
        if (!chainB && chainA.vertices.length > 2) chainA.vertices.pop();
        return;
      }
    }
  }

  if (strategy === 'midpoint') {
    const mid = scaleV(add(endA, startB), 0.5);
    endA.x = mid.x;
    endA.y = mid.y;
    startB.x = mid.x;
    startB.y = mid.y;
    if (!chainB && chainA.vertices.length > 2) chainA.vertices.pop();
    return;
  }

  // 'bridge'：保留原端点，仅对相同端点去重
  if (gap <= 1e-5 && !chainB && chainA.vertices.length > 2) {
    chainA.vertices.pop();
  }
}

/** 将散落的 LINE / ARC / 开放多段线串接合并并自动闭合（保留 bulge 圆弧） */
export function autoCloseContours(
  doc: CadDocument,
  options: AutoCloseOptions,
  selectedIds?: Set<number>,
): AutoCloseResult {
  const tol = Math.max(1e-5, options.tolerance);
  const candidates = doc.entities.filter((e) => {
    if (!doc.isLayerEditable(e.layer)) return false;
    if (options.onlySelection && selectedIds && selectedIds.size > 0 && !selectedIds.has(e.id)) return false;
    return true;
  });

  // 按图层分组串接
  const byLayer = new Map<string, OpenChain[]>();
  for (const e of candidates) {
    const c = entityToOpenChain(e);
    if (!c) continue;
    const key = c.layer.toLowerCase();
    const list = byLayer.get(key) ?? [];
    list.push(c);
    byLayer.set(key, list);
  }

  const removeIds = new Set<number>();
  const newEntities: CadEntityInput[] = [];
  let closedContours = 0;
  let joinedChains = 0;

  for (const chains of byLayer.values()) {
    const active = [...chains];
    // 贪心串联最近端点
    let progress = true;
    while (progress && active.length > 1) {
      progress = false;
      for (let i = 0; i < active.length; i++) {
        const a = active[i];
        const aStart = a.vertices[0];
        const aEnd = a.vertices[a.vertices.length - 1];
        let bestJ = -1;
        let bestDist = tol;
        type JoinMode = 'end-start' | 'end-end' | 'start-start' | 'start-end';
        let mode: JoinMode = 'end-start';

        for (let j = i + 1; j < active.length; j++) {
          const b = active[j];
          const bStart = b.vertices[0];
          const bEnd = b.vertices[b.vertices.length - 1];
          const pairs: [number, JoinMode][] = [
            [dist(aEnd, bStart), 'end-start'],
            [dist(aEnd, bEnd), 'end-end'],
            [dist(aStart, bEnd), 'start-end'],
            [dist(aStart, bStart), 'start-start'],
          ];
          for (const [d, m] of pairs) {
            if (d <= bestDist) {
              bestDist = d;
              bestJ = j;
              mode = m;
            }
          }
        }

        if (bestJ >= 0) {
          const b = active.splice(bestJ, 1)[0];
          if (mode === 'end-end') {
            b.vertices = reversePolylineVertices(b.vertices, false);
          } else if (mode === 'start-start') {
            a.vertices = reversePolylineVertices(a.vertices, false);
          } else if (mode === 'start-end') {
            const origA = a.vertices;
            a.vertices = b.vertices;
            b.vertices = origA;
          }
          joinEndpointGap(a, b, tol, options.strategy);
          // 若尾顶点与头顶点重合则去掉重复点（保留头尾 bulge）
          const tail = a.vertices[a.vertices.length - 1];
          const head = b.vertices[0];
          const tailBulge = head.bulge;
          if (dist(tail, head) <= tol * 0.5 + 1e-5) {
            if (tailBulge) tail.bulge = tailBulge;
            a.vertices.push(...b.vertices.slice(1));
          } else {
            a.vertices.push(...b.vertices);
          }
          a.sourceIds.push(...b.sourceIds);
          joinedChains++;
          progress = true;
          break;
        }
      }
    }

    // 检查每条合成链是否能闭合
    for (const c of active) {
      const first = c.vertices[0];
      const last = c.vertices[c.vertices.length - 1];
      const gap = dist(first, last);
      const canClose = c.vertices.length >= 2 && gap <= tol;
      if (c.sourceIds.length === 1 && !canClose) {
        // 单个实体未合并且未闭合，保持原样
        continue;
      }
      for (const id of c.sourceIds) removeIds.add(id);
      if (canClose) {
        joinEndpointGap(c, null, tol, options.strategy);
        closedContours++;
      }
      newEntities.push({
        type: 'LWPOLYLINE',
        layer: c.layer,
        colorNumber: c.colorNumber,
        trueColor: c.trueColor,
        lineTypeName: c.lineTypeName,
        vertices: c.vertices,
        closed: canClose,
      });
    }
  }

  if (removeIds.size > 0 || newEntities.length > 0) {
    doc.saveUndo();
    doc.removeEntities(removeIds, false);
    doc.addEntities(newEntities, false);
  }

  return {
    closedContours,
    joinedChains,
    remainingOpenEndpoints: findOpenEndpoints(doc, undefined, Math.min(tol, 1e-3)),
  };
}
