import type { CadDocument } from './document';
import {
  cross,
  dist,
  dot,
  entitiesBBox,
  entityBBox,
  makePolygonVertices,
  makeRoundedRectVertices,
  norm,
  pointToSegmentDist,
  polylineSignedArea,
  rotatePt,
  sub,
} from './geometry2d';
import type { CadEntity, CadSheetConfig, MillabilityReport, Vec2 } from './types';

// ───────────────────────── 同特征选择 & 批量改孔径 ─────────────────────────

export function selectSimilar(
  doc: CadDocument,
  seedId: number,
  mode: 'sameRadius' | 'sameType' | 'sameLayer',
  tol = 0.05,
): number[] {
  const seed = doc.getEntity(seedId);
  if (!seed) return [];
  const out: number[] = [];
  for (const e of doc.orderedVisibleEntities()) {
    if (mode === 'sameLayer' && e.layer.toLowerCase() === seed.layer.toLowerCase()) {
      out.push(e.id);
    } else if (mode === 'sameType' && e.type === seed.type) {
      out.push(e.id);
    } else if (mode === 'sameRadius' && seed.type === 'CIRCLE' && e.type === 'CIRCLE') {
      if (Math.abs(e.radius - seed.radius) <= tol) out.push(e.id);
    }
  }
  return out;
}

export function batchSetCircleRadius(doc: CadDocument, entityIds: number[], newRadius: number): number {
  if (!(newRadius > 0)) return 0;
  const set = new Set(entityIds);
  const targets = doc.entities.filter((e) => set.has(e.id) && e.type === 'CIRCLE' && doc.isLayerEditable(e.layer));
  if (!targets.length) return 0;
  doc.saveUndo();
  for (const c of targets) {
    if (c.type === 'CIRCLE') c.radius = newRadius;
  }
  return targets.length;
}

// ───────────────────────── CNC 刀具干涉 / 可达性体检 ─────────────────────────

export function analyzeMillability(doc: CadDocument, toolDiameter: number): MillabilityReport {
  const d = Math.max(0.1, toolDiameter);
  const tightCorners: Vec2[] = [];
  const narrowPassages: { a: Vec2; b: Vec2; gap: number }[] = [];

  const straightSegs: { id: number; a: Vec2; b: Vec2; dir: Vec2 }[] = [];

  for (const e of doc.orderedVisibleEntities()) {
    if (e.type === 'LWPOLYLINE' && e.vertices.length >= 3) {
      const n = e.vertices.length;
      const startI = e.closed ? 0 : 1;
      const endI = e.closed ? n : n - 1;
      const area = e.closed ? polylineSignedArea(e.vertices) : 0;
      const isCcw = area >= 0;

      // 判断闭合轮廓是否全部角同向（矩形外/内框均需刀具清理或标示尖角）
      let allSame = true;
      if (e.closed) {
        for (let k = 0; k < n; k++) {
          const p = e.vertices[(k - 1 + n) % n];
          const v = e.vertices[k];
          const nx = e.vertices[(k + 1) % n];
          if ((p.bulge && Math.abs(p.bulge) > 1e-6) || (v.bulge && Math.abs(v.bulge) > 1e-6)) continue;
          const u1 = norm(sub(p, v));
          const u2 = norm(sub(nx, v));
          if ((cross(u2, u1) > 0) !== isCcw) {
            allSame = false;
            break;
          }
        }
      }

      for (let i = startI; i < endI; i++) {
        const prev = e.vertices[(i - 1 + n) % n];
        const v = e.vertices[i];
        const next = e.vertices[(i + 1) % n];
        if ((prev.bulge && Math.abs(prev.bulge) > 1e-6) || (v.bulge && Math.abs(v.bulge) > 1e-6)) continue;
        const u1 = norm(sub(prev, v));
        const u2 = norm(sub(next, v));
        const cosT = Math.max(-1, Math.min(1, dot(u1, u2)));
        const theta = Math.acos(cosT);
        if (theta < (174 * Math.PI) / 180 && theta > (5 * Math.PI) / 180) {
          const turn = cross(u2, u1);
          // 对凹角或闭合矩形拐角标注提醒
          if (!e.closed || allSame || (turn > 0) !== isCcw) {
            tightCorners.push({ x: v.x, y: v.y });
          }
        }
      }

      const segCount = e.closed ? n : n - 1;
      for (let i = 0; i < segCount; i++) {
        const a = e.vertices[i];
        const b = e.vertices[(i + 1) % n];
        if (a.bulge && Math.abs(a.bulge) > 1e-6) continue;
        if (dist(a, b) > 0.2) straightSegs.push({ id: e.id, a, b, dir: norm(sub(b, a)) });
      }
    } else if (e.type === 'LINE' && dist(e.start, e.end) > 0.2) {
      straightSegs.push({ id: e.id, a: e.start, b: e.end, dir: norm(sub(e.end, e.start)) });
    } else if (e.type === 'CIRCLE' && e.radius * 2 < d - 1e-4) {
      narrowPassages.push({
        a: { x: e.center.x - e.radius, y: e.center.y },
        b: { x: e.center.x + e.radius, y: e.center.y },
        gap: e.radius * 2,
      });
    }
  }

  // 检查平行且间距小于刀具直径的窄槽
  const limit = Math.min(straightSegs.length, 240);
  for (let i = 0; i < limit; i++) {
    const s1 = straightSegs[i];
    for (let j = i + 1; j < limit; j++) {
      const s2 = straightSegs[j];
      // 跳过同多段线相邻边
      if (s1.id === s2.id && (dist(s1.a, s2.a) < 1e-3 || dist(s1.a, s2.b) < 1e-3 || dist(s1.b, s2.a) < 1e-3 || dist(s1.b, s2.b) < 1e-3)) {
        continue;
      }
      if (Math.abs(cross(s1.dir, s2.dir)) > 0.03) continue; // 必须接近平行
      const mid1 = { x: (s1.a.x + s1.b.x) * 0.5, y: (s1.a.y + s1.b.y) * 0.5 };
      const res = pointToSegmentDist(mid1, s2.a, s2.b);
      if (res.t > 0.05 && res.t < 0.95 && res.dist > 0.05 && res.dist < d - 1e-3) {
        narrowPassages.push({ a: mid1, b: res.closest, gap: res.dist });
      }
    }
  }

  return { toolDiameter: d, tightCorners, narrowPassages };
}

// ───────────────────────── 参考比例校准 & 板材利用率 ─────────────────────────

export function calibrateDrawingScale(doc: CadDocument, measuredDist: number, targetDist: number, entityIds?: number[]): number {
  if (!(measuredDist > 1e-6) || !(targetDist > 1e-6)) return 1;
  const factor = targetDist / measuredDist;
  const ids = entityIds && entityIds.length ? entityIds : doc.entities.map((e) => e.id);
  if (!ids.length) return 1;
  doc.scaleEntities(ids, { x: 0, y: 0 }, factor, true);
  return factor;
}

export function computeSheetUtilization(
  doc: CadDocument,
  sheet: CadSheetConfig,
): { usedArea: number; sheetArea: number; ratio: number; outOfBoundsCount: number } {
  const sheetArea = Math.max(1, sheet.width * sheet.height);
  let usedArea = 0;
  let outOfBoundsCount = 0;
  const m = Math.max(0, sheet.margin);

  for (const e of doc.orderedVisibleEntities()) {
    const b = entityBBox(e);
    if (b.minX < m - 1e-3 || b.minY < m - 1e-3 || b.maxX > sheet.width - m + 1e-3 || b.maxY > sheet.height - m + 1e-3) {
      outOfBoundsCount++;
    }
    if (e.type === 'LWPOLYLINE' && e.closed && e.vertices.length >= 3) {
      usedArea += Math.abs(polylineSignedArea(e.vertices));
    } else if (e.type === 'CIRCLE') {
      usedArea += Math.PI * e.radius * e.radius;
    }
  }

  return {
    usedArea,
    sheetArea,
    ratio: Math.min(1, usedArea / sheetArea),
    outOfBoundsCount,
  };
}

export function alignDrawingToSheetOrigin(doc: CadDocument, margin = 10): boolean {
  const visible = doc.orderedVisibleEntities().filter((e) => doc.isLayerEditable(e.layer));
  const box = entitiesBBox(visible);
  if (!box) return false;
  doc.translateEntities(
    visible.map((e) => e.id),
    margin - box.minX,
    margin - box.minY,
    true,
  );
  return true;
}

// ───────────────────────── 参数化五金孔 & 几何模板 ─────────────────────────

export type HardwareTemplateKind = 'camlock3in1' | 'hinge35' | 'roundedRect' | 'polygon';

export function insertHardwareTemplate(
  doc: CadDocument,
  kind: HardwareTemplateKind,
  center: Vec2,
  layer: string,
  params: Record<string, number> = {},
): CadEntity[] {
  doc.saveUndo();
  const created: CadEntity[] = [];

  if (kind === 'camlock3in1') {
    // 标准三合一连接件孔组：偏心轮 Ø15（中心）+ 拉杆孔 Ø8（距边 34mm 或中心偏移）+ 木榫孔 Ø8（对称）
    const distToEdge = params.offset ?? 34;
    const c1 = doc.addEntity({ type: 'CIRCLE', layer, center: { ...center }, radius: 7.5 }, false);
    const c2 = doc.addEntity({ type: 'CIRCLE', layer, center: { x: center.x + distToEdge, y: center.y }, radius: 4 }, false);
    const c3 = doc.addEntity({ type: 'CIRCLE', layer, center: { x: center.x, y: center.y + 32 }, radius: 4 }, false);
    created.push(c1, c2, c3);
  } else if (kind === 'hinge35') {
    // Ø35mm 柜门暗铰链杯孔 + 两颗螺丝孔（偏心 9.5mm，孔距 45mm）
    const cup = doc.addEntity({ type: 'CIRCLE', layer, center: { ...center }, radius: 17.5 }, false);
    const s1 = doc.addEntity({ type: 'CIRCLE', layer, center: { x: center.x - 9.5, y: center.y + 22.5 }, radius: 2 }, false);
    const s2 = doc.addEntity({ type: 'CIRCLE', layer, center: { x: center.x - 9.5, y: center.y - 22.5 }, radius: 2 }, false);
    created.push(cup, s1, s2);
  } else if (kind === 'roundedRect') {
    const w = Math.max(2, params.width ?? 80);
    const h = Math.max(2, params.height ?? 50);
    const r = Math.max(0, params.radius ?? 6);
    const verts = makeRoundedRectVertices({ x: center.x - w / 2, y: center.y - h / 2 }, { x: center.x + w / 2, y: center.y + h / 2 }, r);
    created.push(doc.addEntity({ type: 'LWPOLYLINE', layer, vertices: verts, closed: true }, false));
  } else if (kind === 'polygon') {
    const sides = Math.max(3, Math.round(params.sides ?? 6));
    const r = Math.max(1, params.radius ?? 25);
    const verts = makePolygonVertices(center, { x: center.x + r, y: center.y }, sides);
    created.push(doc.addEntity({ type: 'LWPOLYLINE', layer, vertices: verts, closed: true }, false));
  }

  if (created.length >= 2) {
    // 自动编组方便整体拖放对孔位
    const gid = Date.now() % 1000000;
    for (const c of created) c.groupId = gid;
  }
  return created;
}

// ───────────────────────── 单线矢量字体（TEXT → LWPOLYLINE 轮廓） ─────────────────────────

const STROKE_GLYPHS: Record<string, [number, number][][]> = {
  A: [[[0, 0], [0.5, 1], [1, 0]], [[0.2, 0.35], [0.8, 0.35]]],
  B: [[[0, 0], [0, 1], [0.7, 1], [0.9, 0.85], [0.9, 0.65], [0.7, 0.5], [0, 0.5]], [[0.7, 0.5], [0.95, 0.35], [0.95, 0.15], [0.7, 0], [0, 0]]],
  C: [[[1, 0.8], [0.75, 1], [0.25, 1], [0, 0.75], [0, 0.25], [0.25, 0], [0.75, 0], [1, 0.2]]],
  D: [[[0, 0], [0, 1], [0.65, 1], [1, 0.75], [1, 0.25], [0.65, 0], [0, 0]]],
  E: [[[1, 1], [0, 1], [0, 0], [1, 0]], [[0, 0.5], [0.75, 0.5]]],
  F: [[[1, 1], [0, 1], [0, 0]], [[0, 0.5], [0.75, 0.5]]],
  G: [[[1, 0.8], [0.75, 1], [0.25, 1], [0, 0.75], [0, 0.25], [0.25, 0], [0.85, 0], [1, 0.25], [1, 0.45], [0.55, 0.45]]],
  H: [[[0, 0], [0, 1]], [[1, 0], [1, 1]], [[0, 0.5], [1, 0.5]]],
  I: [[[0.2, 1], [0.8, 1]], [[0.5, 1], [0.5, 0]], [[0.2, 0], [0.8, 0]]],
  J: [[[0.2, 1], [0.9, 1]], [[0.7, 1], [0.7, 0.2], [0.45, 0], [0.15, 0], [0, 0.2]]],
  K: [[[0, 0], [0, 1]], [[1, 1], [0, 0.45], [1, 0]]],
  L: [[[0, 1], [0, 0], [1, 0]]],
  M: [[[0, 0], [0, 1], [0.5, 0.4], [1, 1], [1, 0]]],
  N: [[[0, 0], [0, 1], [1, 0], [1, 1]]],
  O: [[[0.25, 0], [0.75, 0], [1, 0.25], [1, 0.75], [0.75, 1], [0.25, 1], [0, 0.75], [0, 0.25], [0.25, 0]]],
  P: [[[0, 0], [0, 1], [0.75, 1], [1, 0.8], [1, 0.6], [0.75, 0.45], [0, 0.45]]],
  Q: [[[0.25, 0], [0.75, 0], [1, 0.25], [1, 0.75], [0.75, 1], [0.25, 1], [0, 0.75], [0, 0.25], [0.25, 0]], [[0.6, 0.3], [1, -0.05]]],
  R: [[[0, 0], [0, 1], [0.75, 1], [1, 0.8], [1, 0.6], [0.75, 0.45], [0, 0.45]], [[0.55, 0.45], [1, 0]]],
  S: [[[0.95, 0.85], [0.7, 1], [0.25, 1], [0, 0.8], [0.2, 0.55], [0.8, 0.45], [1, 0.2], [0.75, 0], [0.25, 0], [0, 0.15]]],
  T: [[[0, 1], [1, 1]], [[0.5, 1], [0.5, 0]]],
  U: [[[0, 1], [0, 0.25], [0.25, 0], [0.75, 0], [1, 0.25], [1, 1]]],
  V: [[[0, 1], [0.5, 0], [1, 1]]],
  W: [[[0, 1], [0.25, 0], [0.5, 0.6], [0.75, 0], [1, 1]]],
  X: [[[0, 1], [1, 0]], [[1, 1], [0, 0]]],
  Y: [[[0, 1], [0.5, 0.5], [1, 1]], [[0.5, 0.5], [0.5, 0]]],
  Z: [[[0, 1], [1, 1], [0, 0], [1, 0]]],
  '0': [[[0.25, 0], [0.75, 0], [1, 0.25], [1, 0.75], [0.75, 1], [0.25, 1], [0, 0.75], [0, 0.25], [0.25, 0]], [[0.15, 0.15], [0.85, 0.85]]],
  '1': [[[0.25, 0.8], [0.55, 1], [0.55, 0]], [[0.2, 0], [0.9, 0]]],
  '2': [[[0.05, 0.8], [0.3, 1], [0.75, 1], [0.95, 0.75], [0.95, 0.55], [0, 0], [1, 0]]],
  '3': [[[0.05, 0.85], [0.3, 1], [0.75, 1], [0.95, 0.75], [0.7, 0.52], [0.35, 0.52]], [[0.7, 0.52], [0.95, 0.25], [0.75, 0], [0.25, 0], [0, 0.15]]],
  '4': [[[0.75, 0], [0.75, 1], [0, 0.3], [1, 0.3]]],
  '5': [[[0.95, 1], [0.1, 1], [0.05, 0.55], [0.75, 0.55], [0.95, 0.35], [0.95, 0.15], [0.7, 0], [0.2, 0], [0, 0.15]]],
  '6': [[[0.85, 0.85], [0.6, 1], [0.25, 1], [0, 0.75], [0, 0.2], [0.25, 0], [0.75, 0], [1, 0.25], [0.75, 0.5], [0, 0.5]]],
  '7': [[[0, 1], [1, 1], [0.35, 0]]],
  '8': [[[0.25, 0.5], [0.75, 0.5], [0.95, 0.7], [0.95, 0.85], [0.75, 1], [0.25, 1], [0.05, 0.85], [0.05, 0.7], [0.25, 0.5], [0, 0.3], [0, 0.15], [0.25, 0], [0.75, 0], [1, 0.15], [1, 0.3], [0.75, 0.5]]],
  '9': [[[0.15, 0.15], [0.4, 0], [0.75, 0], [1, 0.25], [1, 0.8], [0.75, 1], [0.25, 1], [0, 0.75], [0.25, 0.5], [1, 0.5]]],
  '-': [[[0.15, 0.5], [0.85, 0.5]]],
  '+': [[[0.15, 0.5], [0.85, 0.5]], [[0.5, 0.15], [0.5, 0.85]]],
  '.': [[[0.45, 0], [0.55, 0], [0.55, 0.1], [0.45, 0.1], [0.45, 0]]],
  '/': [[[0.1, 0], [0.9, 1]]],
  '_': [[[0, 0], [1, 0]]],
};

/** 将单行 TEXT 实体转为可加工矢量多段线 */
export function convertTextToOutlines(doc: CadDocument, entityIds: number[]): CadEntity[] {
  const texts = doc.getEntities(entityIds).filter((e): e is Extract<CadEntity, { type: 'TEXT' }> => e.type === 'TEXT' && doc.isLayerEditable(e.layer));
  if (!texts.length) return [];

  doc.saveUndo();
  const created: CadEntity[] = [];
  const removeIds: number[] = [];

  for (const txt of texts) {
    removeIds.push(txt.id);
    const h = Math.max(0.5, txt.height);
    const charW = h * 0.65;
    const step = h * 0.9;
    const rad = (txt.rotationDeg * Math.PI) / 180;
    const chars = txt.text.toUpperCase().split('');
    let cursorX = 0;

    for (const ch of chars) {
      const strokes = STROKE_GLYPHS[ch];
      if (strokes) {
        for (const stroke of strokes) {
          const verts = stroke.map(([gx, gy]) => {
            const p = rotatePt({ x: txt.position.x + cursorX + gx * charW, y: txt.position.y + gy * h }, txt.position, rad);
            return { x: p.x, y: p.y };
          });
          if (verts.length >= 2) {
            created.push(
              doc.addEntity(
                {
                  type: 'LWPOLYLINE',
                  layer: txt.layer,
                  colorNumber: txt.colorNumber,
                  trueColor: txt.trueColor,
                  vertices: verts,
                  closed: false,
                },
                false,
              ),
            );
          }
        }
      }
      cursorX += step;
    }
  }

  doc.removeEntities(removeIds, false);
  return created;
}
