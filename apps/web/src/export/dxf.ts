/**
 * 1:1 零件二维展开轮廓（ShibaLensCadPayload）与当前视角矢量线稿（LineArt）→ AutoCAD 2000 DXF 导出。
 * 图层命名与 ShibaCAD 插件完全对齐：外形 / 钻孔<深度> / 挖槽<深度> / 零件标注。
 */
import type { CadContour2D, LineArt, ShibaLensCadPayload } from '@shibalens/core';
import { writeDxf, type DrawingData, type DrawingEntity, type DrawingLayer } from '@shibalens/loaders/dxf';

const LAYER_OUTER = '外形';
const LAYER_LABEL = '零件标注';
const LAYER_LINEART = '轮廓线';
const LAYER_TANGENT = '相切线';
const LAYER_DIM = '尺寸标注';

function fmtDepth(d: number | undefined): string {
  if (d === undefined || !Number.isFinite(d) || d <= 0) return '';
  return String(Math.round(d * 100) / 100);
}

function ensureLayer(layers: Map<string, DrawingLayer>, name: string, colorNumber: number): string {
  const key = name.toLowerCase();
  if (!layers.has(key)) {
    layers.set(key, {
      name,
      colorNumber,
      frozen: false,
      off: false,
      lineTypeName: 'CONTINUOUS',
    });
  }
  return name;
}

function contourLayer(layers: Map<string, DrawingLayer>, c: CadContour2D): string {
  const depthText = fmtDepth(c.depth);
  switch (c.kind) {
    case 'blindHole':
      return ensureLayer(layers, depthText ? `钻孔${depthText}` : '钻孔', 2);
    case 'pocket':
      return ensureLayer(layers, depthText ? `挖槽${depthText}` : '挖槽', 4);
    case 'throughHole':
    case 'outer':
    case 'open':
    default:
      return ensureLayer(layers, LAYER_OUTER, 7);
  }
}

/** 1:1 真实毫米板件展开数据 → AutoCAD 2000 ASCII DXF */
export function cadPayloadToDxf(payload: ShibaLensCadPayload): string {
  const layers = new Map<string, DrawingLayer>();
  ensureLayer(layers, '0', 7);
  ensureLayer(layers, LAYER_OUTER, 7);
  ensureLayer(layers, LAYER_LABEL, 3);

  const entities: DrawingEntity[] = [];

  for (const part of payload.parts) {
    const ox = part.x;
    const oy = part.y;

    for (const c of part.contours) {
      const layer = contourLayer(layers, c);
      if (c.circle && c.circle.r > 1e-4) {
        entities.push({
          type: 'CIRCLE',
          layer,
          center: { x: ox + c.circle.cx, y: oy + c.circle.cy, z: 0 },
          radius: c.circle.r,
        });
        continue;
      }
      if (c.points.length < 2) continue;
      if (!c.closed && c.points.length === 2) {
        entities.push({
          type: 'LINE',
          layer,
          start: { x: ox + c.points[0][0], y: oy + c.points[0][1], z: 0 },
          end: { x: ox + c.points[1][0], y: oy + c.points[1][1], z: 0 },
        });
      } else {
        entities.push({
          type: 'LWPOLYLINE',
          layer,
          closed: c.closed,
          elevation: 0,
          vertices: c.points.map(([x, y]) => ({ x: ox + x, y: oy + y })),
        });
      }
    }

    // 写入零件标注（编号 / 名称 / 尺寸 / 数量）
    const minDim = Math.max(12, Math.min(part.length, part.width));
    const textHeight = Math.max(4, Math.min(14, Math.round(minDim * 0.08 * 10) / 10));
    const title = [part.code, part.name].filter(Boolean).join(' ').trim();
    const dims = `${part.length} x ${part.width} x ${part.thickness}${part.qty > 1 ? `  x${part.qty}` : ''}`;
    const cx = ox + part.length * 0.5;
    const cy = oy + part.width * 0.5;

    if (title) {
      entities.push({
        type: 'TEXT',
        layer: LAYER_LABEL,
        string: title,
        position: { x: cx, y: cy + textHeight * 0.65, z: 0 },
        alignPoint: { x: cx, y: cy + textHeight * 0.65, z: 0 },
        height: textHeight,
        rotationDeg: 0,
        hAlign: 1,
        vAlign: 2,
      });
    }
    entities.push({
      type: 'TEXT',
      layer: LAYER_LABEL,
      string: dims,
      position: { x: cx, y: cy - textHeight * 0.75, z: 0 },
      alignPoint: { x: cx, y: cy - textHeight * 0.75, z: 0 },
      height: Math.max(3, textHeight * 0.8),
      rotationDeg: 0,
      hAlign: 1,
      vAlign: 2,
    });
  }

  const data: DrawingData = {
    header: { insUnits: 4, acadVer: 'AC1015' },
    layers,
    ltypes: new Map(),
    blocks: new Map(),
    entities,
    layouts: [{ name: 'Model', tabOrder: 0, isModel: true }],
    blockHandles: new Map(),
  };

  return writeDxf(data, { layerOrder: [LAYER_OUTER, LAYER_LABEL] });
}

/** 当前三维视角矢量线稿 → AutoCAD 2000 ASCII DXF（Y 轴翻转回 CAD 向上正方向） */
export function lineArtToDxf(art: LineArt): string {
  const layers = new Map<string, DrawingLayer>();
  ensureLayer(layers, '0', 7);
  ensureLayer(layers, LAYER_LINEART, 7);
  ensureLayer(layers, LAYER_TANGENT, 8);
  ensureLayer(layers, LAYER_DIM, 3);

  const entities: DrawingEntity[] = [];
  const H = art.height;

  for (const view of art.views) {
    for (const p of view.paths) {
      const pts = p.points;
      if (pts.length < 4) continue;
      const layer = p.kind === 'tangent' ? LAYER_TANGENT : LAYER_LINEART;
      const closed = pts.length >= 8 && Math.hypot(pts[0] - pts[pts.length - 2], pts[1] - pts[pts.length - 1]) < 0.02;
      const end = closed ? pts.length - 2 : pts.length;
      const vertices: { x: number; y: number }[] = [];
      for (let i = 0; i < end; i += 2) {
        vertices.push({ x: pts[i] + view.x, y: H - (pts[i + 1] + view.y) });
      }
      if (vertices.length === 2 && !closed) {
        entities.push({
          type: 'LINE',
          layer,
          start: { x: vertices[0].x, y: vertices[0].y, z: 0 },
          end: { x: vertices[1].x, y: vertices[1].y, z: 0 },
        });
      } else if (vertices.length >= 2) {
        entities.push({
          type: 'LWPOLYLINE',
          layer,
          closed,
          elevation: 0,
          vertices,
        });
      }
    }
    if (view.dimensions?.length) {
      for (const dim of view.dimensions) {
        if (dim.pending) continue;
        for (const seg of dim.segments) {
          entities.push({
            type: 'LINE',
            layer: LAYER_DIM,
            start: { x: seg.x1 + view.x, y: H - (seg.y1 + view.y), z: 0 },
            end: { x: seg.x2 + view.x, y: H - (seg.y2 + view.y), z: 0 },
          });
        }
        entities.push({
          type: 'TEXT',
          layer: LAYER_DIM,
          string: dim.label.text,
          position: { x: dim.label.x + view.x, y: H - (dim.label.y + view.y), z: 0 },
          alignPoint: { x: dim.label.x + view.x, y: H - (dim.label.y + view.y), z: 0 },
          height: Math.max(4, dim.label.fontSize * 0.75),
          rotationDeg: (-dim.label.angle * 180) / Math.PI,
          hAlign: 1,
          vAlign: 2,
        });
      }
    }
  }

  const data: DrawingData = {
    header: { insUnits: 4, acadVer: 'AC1015' },
    layers,
    ltypes: new Map(),
    blocks: new Map(),
    entities,
    layouts: [{ name: 'Model', tabOrder: 0, isModel: true }],
    blockHandles: new Map(),
  };

  return writeDxf(data, { layerOrder: [LAYER_LINEART, LAYER_TANGENT, LAYER_DIM] });
}
