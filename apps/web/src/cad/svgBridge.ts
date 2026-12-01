import { bulgeArcInfo } from '@shibalens/loaders/dxf';
import type { CadDocument } from './document';
import { entitiesBBox, makeRectVertices, makeRoundedRectVertices } from './geometry2d';
import { segmentControlPoints } from './pen';
import type { CadBezierNode, CadEntity, Vec2 } from './types';

function parseNumbers(raw: string): number[] {
  const matches = raw.match(/[-+]?(?:\d*\.\d+|\d+)(?:[eE][-+]?\d+)?/g);
  return matches ? matches.map(Number) : [];
}

function parseSvgTransform(attr: string | null): (p: Vec2) => Vec2 {
  if (!attr) return (p) => p;
  const fns: ((p: Vec2) => Vec2)[] = [];
  const re = /(translate|scale|rotate|matrix)\s*\(([^)]*)\)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(attr)) !== null) {
    const kind = m[1];
    const nums = parseNumbers(m[2]);
    if (kind === 'translate' && nums.length >= 1) {
      const tx = nums[0];
      const ty = nums[1] ?? 0;
      fns.push((p) => ({ x: p.x + tx, y: p.y + ty }));
    } else if (kind === 'scale' && nums.length >= 1) {
      const sx = nums[0];
      const sy = nums[1] ?? sx;
      fns.push((p) => ({ x: p.x * sx, y: p.y * sy }));
    } else if (kind === 'rotate' && nums.length >= 1) {
      const rad = (nums[0] * Math.PI) / 180;
      const cx = nums[1] ?? 0;
      const cy = nums[2] ?? 0;
      const c = Math.cos(rad);
      const s = Math.sin(rad);
      fns.push((p) => {
        const dx = p.x - cx;
        const dy = p.y - cy;
        return { x: cx + dx * c - dy * s, y: cy + dx * s + dy * c };
      });
    } else if (kind === 'matrix' && nums.length >= 6) {
      const [a, b, c, d, e, f] = nums;
      fns.push((p) => ({ x: a * p.x + c * p.y + e, y: b * p.x + d * p.y + f }));
    }
  }
  return (pt) => {
    let cur = pt;
    for (let i = fns.length - 1; i >= 0; i--) cur = fns[i](cur);
    return cur;
  };
}

function parsePathData(d: string): { nodes: CadBezierNode[]; closed: boolean }[] {
  const tokens = d.match(/[a-zA-Z]|[-+]?(?:\d*\.\d+|\d+)(?:[eE][-+]?\d+)?/g) ?? [];
  const subpaths: { nodes: CadBezierNode[]; closed: boolean }[] = [];
  let nodes: CadBezierNode[] = [];
  let cx = 0;
  let cy = 0;
  let sx = 0;
  let sy = 0;
  let prevCmd = '';
  let lastC2: Vec2 | null = null;
  let i = 0;

  const isCmd = (t: string) => /^[a-zA-Z]$/.test(t);
  const nextNum = () => Number(tokens[i++] ?? 0);

  const flush = (closed: boolean) => {
    if (nodes.length >= 2) subpaths.push({ nodes, closed });
    nodes = [];
  };

  let cmd = '';
  while (i < tokens.length) {
    if (isCmd(tokens[i])) {
      cmd = tokens[i++];
      if (cmd === 'z' || cmd === 'Z') {
        cx = sx;
        cy = sy;
        flush(true);
        lastC2 = null;
        prevCmd = cmd;
        continue;
      }
    } else if (!cmd) {
      i++;
      continue;
    }

    const rel = cmd === cmd.toLowerCase();
    const up = cmd.toUpperCase();

    if (up === 'M') {
      const x = nextNum() + (rel ? cx : 0);
      const y = nextNum() + (rel ? cy : 0);
      flush(false);
      nodes.push({ x, y });
      cx = x;
      cy = y;
      sx = x;
      sy = y;
      lastC2 = null;
      cmd = rel ? 'l' : 'L';
    } else if (up === 'L') {
      const x = nextNum() + (rel ? cx : 0);
      const y = nextNum() + (rel ? cy : 0);
      nodes.push({ x, y });
      cx = x;
      cy = y;
      lastC2 = null;
    } else if (up === 'H') {
      const x = nextNum() + (rel ? cx : 0);
      nodes.push({ x, y: cy });
      cx = x;
      lastC2 = null;
    } else if (up === 'V') {
      const y = nextNum() + (rel ? cy : 0);
      nodes.push({ x: cx, y });
      cy = y;
      lastC2 = null;
    } else if (up === 'C') {
      const x1 = nextNum() + (rel ? cx : 0);
      const y1 = nextNum() + (rel ? cy : 0);
      const x2 = nextNum() + (rel ? cx : 0);
      const y2 = nextNum() + (rel ? cy : 0);
      const x = nextNum() + (rel ? cx : 0);
      const y = nextNum() + (rel ? cy : 0);
      if (nodes.length) nodes[nodes.length - 1].outHandle = { x: x1, y: y1 };
      nodes.push({ x, y, inHandle: { x: x2, y: y2 }, smooth: true });
      lastC2 = { x: x2, y: y2 };
      cx = x;
      cy = y;
    } else if (up === 'S') {
      const x1 = prevCmd.toUpperCase() === 'C' || prevCmd.toUpperCase() === 'S' ? 2 * cx - (lastC2?.x ?? cx) : cx;
      const y1 = prevCmd.toUpperCase() === 'C' || prevCmd.toUpperCase() === 'S' ? 2 * cy - (lastC2?.y ?? cy) : cy;
      const x2 = nextNum() + (rel ? cx : 0);
      const y2 = nextNum() + (rel ? cy : 0);
      const x = nextNum() + (rel ? cx : 0);
      const y = nextNum() + (rel ? cy : 0);
      if (nodes.length) nodes[nodes.length - 1].outHandle = { x: x1, y: y1 };
      nodes.push({ x, y, inHandle: { x: x2, y: y2 }, smooth: true });
      lastC2 = { x: x2, y: y2 };
      cx = x;
      cy = y;
    } else if (up === 'Q') {
      const qx = nextNum() + (rel ? cx : 0);
      const qy = nextNum() + (rel ? cy : 0);
      const x = nextNum() + (rel ? cx : 0);
      const y = nextNum() + (rel ? cy : 0);
      const x1 = cx + (2 / 3) * (qx - cx);
      const y1 = cy + (2 / 3) * (qy - cy);
      const x2 = x + (2 / 3) * (qx - x);
      const y2 = y + (2 / 3) * (qy - y);
      if (nodes.length) nodes[nodes.length - 1].outHandle = { x: x1, y: y1 };
      nodes.push({ x, y, inHandle: { x: x2, y: y2 }, smooth: true });
      lastC2 = { x: qx, y: qy };
      cx = x;
      cy = y;
    } else if (up === 'A') {
      // 跳过弧参数并直线/近似到达终点（简化兼容 SVG A 命令）
      nextNum();
      nextNum();
      nextNum();
      nextNum();
      nextNum();
      const x = nextNum() + (rel ? cx : 0);
      const y = nextNum() + (rel ? cy : 0);
      nodes.push({ x, y });
      cx = x;
      cy = y;
      lastC2 = null;
    } else {
      i++;
    }
    prevCmd = cmd;
  }

  flush(false);
  return subpaths;
}

function extractAttr(tag: string, name: string): string | null {
  const m = new RegExp(`\\b${name}\\s*=\\s*["']([^"']*)["']`, 'i').exec(tag);
  return m ? m[1] : null;
}

/** 轻量无 DOM 依赖 SVG 导入器（将 Y 向下的 SVG 坐标翻转为 CAD Y 向上） */
export function importSvgToCad(svgText: string, doc: CadDocument, defaultLayer = 'Outline'): CadEntity[] {
  if (!doc.getLayer(defaultLayer)) doc.addLayer(defaultLayer, '#00c8ff');
  const tagRe = /<(line|rect|circle|ellipse|polygon|polyline|path)\b([^>]*)\/?>/gi;
  const created: CadEntity[] = [];
  let maxY = 0;

  // 先检查 viewBox 高度用于 Y 轴翻转
  const vbMatch = /viewBox\s*=\s*["']([^"']*)["']/i.exec(svgText);
  if (vbMatch) {
    const nums = parseNumbers(vbMatch[1]);
    if (nums.length === 4) maxY = nums[1] + nums[3];
  } else {
    const hMatch = /<svg[^>]*\bheight\s*=\s*["']([^"']*)["']/i.exec(svgText);
    if (hMatch) maxY = parseNumbers(hMatch[1])[0] ?? 0;
  }

  const toCad = (p: Vec2): Vec2 => ({ x: p.x, y: maxY ? maxY - p.y : -p.y });

  doc.saveUndo();
  let match: RegExpExecArray | null;
  while ((match = tagRe.exec(svgText)) !== null) {
    const tag = match[1].toLowerCase();
    const attrs = match[2];
    const tf = parseSvgTransform(extractAttr(attrs, 'transform'));
    const mapPt = (x: number, y: number) => toCad(tf({ x, y }));

    if (tag === 'line') {
      const x1 = Number(extractAttr(attrs, 'x1') ?? 0);
      const y1 = Number(extractAttr(attrs, 'y1') ?? 0);
      const x2 = Number(extractAttr(attrs, 'x2') ?? 0);
      const y2 = Number(extractAttr(attrs, 'y2') ?? 0);
      created.push(doc.addEntity({ type: 'LINE', layer: defaultLayer, start: mapPt(x1, y1), end: mapPt(x2, y2) }, false));
    } else if (tag === 'rect') {
      const x = Number(extractAttr(attrs, 'x') ?? 0);
      const y = Number(extractAttr(attrs, 'y') ?? 0);
      const w = Number(extractAttr(attrs, 'width') ?? 0);
      const h = Number(extractAttr(attrs, 'height') ?? 0);
      const rx = Number(extractAttr(attrs, 'rx') ?? extractAttr(attrs, 'ry') ?? 0);
      if (w > 0 && h > 0) {
        const p1 = mapPt(x, y + h);
        const p2 = mapPt(x + w, y);
        const verts = rx > 0 ? makeRoundedRectVertices(p1, p2, rx) : makeRectVertices(p1, p2);
        created.push(doc.addEntity({ type: 'LWPOLYLINE', layer: defaultLayer, vertices: verts, closed: true }, false));
      }
    } else if (tag === 'circle') {
      const cx = Number(extractAttr(attrs, 'cx') ?? 0);
      const cy = Number(extractAttr(attrs, 'cy') ?? 0);
      const r = Number(extractAttr(attrs, 'r') ?? 0);
      if (r > 0) created.push(doc.addEntity({ type: 'CIRCLE', layer: defaultLayer, center: mapPt(cx, cy), radius: r }, false));
    } else if (tag === 'ellipse') {
      const cx = Number(extractAttr(attrs, 'cx') ?? 0);
      const cy = Number(extractAttr(attrs, 'cy') ?? 0);
      const rx = Number(extractAttr(attrs, 'rx') ?? 0);
      const ry = Number(extractAttr(attrs, 'ry') ?? 0);
      if (rx > 0 && ry > 0) {
        created.push(
          doc.addEntity(
            {
              type: 'ELLIPSE',
              layer: defaultLayer,
              center: mapPt(cx, cy),
              major: { x: rx, y: 0 },
              axisRatio: ry / rx,
              startAngle: 0,
              endAngle: Math.PI * 2,
            },
            false,
          ),
        );
      }
    } else if (tag === 'polygon' || tag === 'polyline') {
      const ptsRaw = parseNumbers(extractAttr(attrs, 'points') ?? '');
      const verts: { x: number; y: number }[] = [];
      for (let k = 0; k + 1 < ptsRaw.length; k += 2) {
        verts.push(mapPt(ptsRaw[k], ptsRaw[k + 1]));
      }
      if (verts.length >= 2) {
        created.push(doc.addEntity({ type: 'LWPOLYLINE', layer: defaultLayer, vertices: verts, closed: tag === 'polygon' }, false));
      }
    } else if (tag === 'path') {
      const d = extractAttr(attrs, 'd') ?? '';
      for (const sp of parsePathData(d)) {
        const hasCurves = sp.nodes.some((n) => !!n.inHandle || !!n.outHandle);
        if (hasCurves) {
          const mappedNodes = sp.nodes.map((n) => {
            const p = mapPt(n.x, n.y);
            const node: CadBezierNode = { x: p.x, y: p.y, smooth: n.smooth };
            if (n.inHandle) node.inHandle = mapPt(n.inHandle.x, n.inHandle.y);
            if (n.outHandle) node.outHandle = mapPt(n.outHandle.x, n.outHandle.y);
            return node;
          });
          created.push(doc.addEntity({ type: 'PATH', layer: defaultLayer, nodes: mappedNodes, closed: sp.closed }, false));
        } else {
          const verts = sp.nodes.map((n) => mapPt(n.x, n.y));
          created.push(doc.addEntity({ type: 'LWPOLYLINE', layer: defaultLayer, vertices: verts, closed: sp.closed }, false));
        }
      }
    }
  }

  return created;
}

/** 导出 1:1 mm SVG（按图层分组，保留圆弧与贝塞尔曲线） */
export function exportCadToSvg(doc: CadDocument, options: { skipLayers?: string[] } = {}): string {
  const skip = new Set((options.skipLayers ?? []).map((s) => s.toLowerCase()));
  const visible = doc.orderedVisibleEntities().filter((e) => !skip.has(e.layer.toLowerCase()));
  const box = entitiesBBox(visible) ?? { minX: 0, minY: 0, maxX: 100, maxY: 100 };
  const pad = 2;
  const minX = box.minX - pad;
  const maxY = box.maxY + pad;
  const width = Math.max(1, box.maxX - box.minX + pad * 2);
  const height = Math.max(1, box.maxY - box.minY + pad * 2);

  const sx = (x: number) => Number((x - minX).toFixed(4));
  const sy = (y: number) => Number((maxY - y).toFixed(4));

  const lines: string[] = [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width.toFixed(3)}mm" height="${height.toFixed(3)}mm" viewBox="0 0 ${width.toFixed(4)} ${height.toFixed(4)}">`,
  ];

  for (const layer of doc.layers) {
    if (!layer.visible || skip.has(layer.name.toLowerCase())) continue;
    const ents = visible.filter((e) => e.layer.toLowerCase() === layer.name.toLowerCase());
    if (!ents.length) continue;
    const stroke = layer.color === 'auto' ? '#000000' : layer.color;
    lines.push(`  <g id="${layer.name.replace(/"/g, '&quot;')}" fill="none" stroke="${stroke}" stroke-width="0.25">`);
    for (const e of ents) {
      if (e.type === 'LINE') {
        lines.push(`    <line x1="${sx(e.start.x)}" y1="${sy(e.start.y)}" x2="${sx(e.end.x)}" y2="${sy(e.end.y)}" />`);
      } else if (e.type === 'CIRCLE') {
        lines.push(`    <circle cx="${sx(e.center.x)}" cy="${sy(e.center.y)}" r="${Number(e.radius.toFixed(4))}" />`);
      } else if (e.type === 'LWPOLYLINE' && e.vertices.length >= 2) {
        const n = e.vertices.length;
        const cnt = e.closed ? n : n - 1;
        const dParts: string[] = [`M ${sx(e.vertices[0].x)} ${sy(e.vertices[0].y)}`];
        for (let i = 0; i < cnt; i++) {
          const a = e.vertices[i];
          const b = e.vertices[(i + 1) % n];
          if (a.bulge && Math.abs(a.bulge) > 1e-7) {
            const info = bulgeArcInfo([a.x, a.y], [b.x, b.y], a.bulge);
            if (info) {
              const largeArc = Math.abs(info.sweep) > Math.PI ? 1 : 0;
              // SVG Y 向下，CAD CCW (sweep > 0) 对应 SVG sweepFlag = 0
              const sweepFlag = info.sweep >= 0 ? 0 : 1;
              dParts.push(`A ${info.radius.toFixed(4)} ${info.radius.toFixed(4)} 0 ${largeArc} ${sweepFlag} ${sx(b.x)} ${sy(b.y)}`);
              continue;
            }
          }
          dParts.push(`L ${sx(b.x)} ${sy(b.y)}`);
        }
        if (e.closed) dParts.push('Z');
        lines.push(`    <path d="${dParts.join(' ')}" />`);
      } else if (e.type === 'PATH' && e.nodes.length >= 2) {
        const n = e.nodes.length;
        const cnt = e.closed ? n : n - 1;
        const dParts: string[] = [`M ${sx(e.nodes[0].x)} ${sy(e.nodes[0].y)}`];
        for (let i = 0; i < cnt; i++) {
          const a = e.nodes[i];
          const b = e.nodes[(i + 1) % n];
          const { p1, p2, p3, isStraight } = segmentControlPoints(a, b);
          if (isStraight) dParts.push(`L ${sx(p3.x)} ${sy(p3.y)}`);
          else dParts.push(`C ${sx(p1.x)} ${sy(p1.y)} ${sx(p2.x)} ${sy(p2.y)} ${sx(p3.x)} ${sy(p3.y)}`);
        }
        if (e.closed) dParts.push('Z');
        lines.push(`    <path d="${dParts.join(' ')}" />`);
      }
    }
    lines.push('  </g>');
  }

  lines.push('</svg>');
  return lines.join('\n');
}
