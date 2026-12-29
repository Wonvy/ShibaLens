/**
 * 矢量线稿 → SVG。可以直接粘贴到 Figma、Illustrator、PPT、Keynote 里继续编辑。
 */
import {
  computeCalloutTextLayout,
  DIM_FONT_FAMILY,
  terminatorGeometry,
  type LineArt,
  type ProjectedCallout2D,
  type ProjectedDimension2D,
} from '@shibalens/core';
import { DRAW_ORDER, effectiveLineWidth, INK, strokeStyle } from './lineStyle';

const num = (v: number) => (Math.round(v * 100) / 100).toString();
const esc = (t: string) => t.replace(/[<>&"]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;' })[c]!);

function renderDimSvg(d: ProjectedDimension2D, ox: number, oy: number): string {
  const parts: string[] = [`    <g data-dim-id="${esc(d.id)}">`];
  for (const seg of d.segments) {
    const isExt = seg.kind === 'extension' || seg.kind === 'centermark';
    const sw = isExt ? Math.max(0.75, d.lineWidth * 0.78) : d.lineWidth;
    const op = isExt ? ' stroke-opacity="0.76"' : '';
    const dash = seg.dashed ? ' stroke-dasharray="3.5 3"' : '';
    parts.push(
      `      <line x1="${num(seg.x1 + ox)}" y1="${num(seg.y1 + oy)}" x2="${num(seg.x2 + ox)}" y2="${num(seg.y2 + oy)}" stroke="${d.color}" stroke-width="${num(sw)}"${op}${dash} stroke-linecap="round"/>`,
    );
  }
  for (const term of d.terminators) {
    const geom = terminatorGeometry(term);
    if (geom.kind === 'polygon') {
      const pts = geom.points.map(([x, y]) => `${num(x + ox)},${num(y + oy)}`).join(' ');
      parts.push(`      <polygon points="${pts}" fill="${d.color}"/>`);
    } else if (geom.kind === 'polyline') {
      const pts = geom.points.map(([x, y]) => `${num(x + ox)},${num(y + oy)}`).join(' ');
      parts.push(
        `      <polyline points="${pts}" fill="none" stroke="${d.color}" stroke-width="${num(d.lineWidth * 1.15)}" stroke-linecap="round" stroke-linejoin="round"/>`,
      );
    } else if (geom.kind === 'line') {
      parts.push(
        `      <line x1="${num(geom.x1 + ox)}" y1="${num(geom.y1 + oy)}" x2="${num(geom.x2 + ox)}" y2="${num(geom.y2 + oy)}" stroke="${d.color}" stroke-width="${num(d.lineWidth * 1.85)}" stroke-linecap="round"/>`,
      );
    } else {
      parts.push(`      <circle cx="${num(geom.cx + ox)}" cy="${num(geom.cy + oy)}" r="${num(geom.r)}" fill="${d.color}"/>`);
    }
  }
  const l = d.label;
  const deg = (l.angle * 180) / Math.PI;
  const tf =
    Math.abs(deg) > 0.05
      ? `translate(${num(l.x + ox)} ${num(l.y + oy)}) rotate(${num(deg)})`
      : `translate(${num(l.x + ox)} ${num(l.y + oy)})`;
  parts.push(`      <g transform="${tf}">`);
  if (l.placement === 'badge') {
    parts.push(
      `        <rect x="${num(-l.boxW * 0.5)}" y="${num(-l.boxH * 0.5)}" width="${num(l.boxW)}" height="${num(l.boxH)}" rx="5" fill="${d.badgeFill}" stroke="${d.badgeBorder}" stroke-width="1"/>`,
    );
  }
  const fill = l.placement === 'badge' ? d.badgeText : d.color;
  parts.push(
    `        <text x="0" y="0" text-anchor="middle" dominant-baseline="central" fill="${fill}" font-size="${num(l.fontSize)}" font-weight="600" font-family="${esc(DIM_FONT_FAMILY)}">${esc(l.text)}</text>`,
  );
  parts.push('      </g>');
  parts.push('    </g>');
  return parts.join('\n');
}

function renderCalloutSvg(c: ProjectedCallout2D, ox: number, oy: number): string {
  const parts: string[] = [`    <g data-callout-id="${esc(c.id)}">`];
  for (const seg of c.segments) {
    parts.push(
      `      <line x1="${num(seg.x1 + ox)}" y1="${num(seg.y1 + oy)}" x2="${num(seg.x2 + ox)}" y2="${num(seg.y2 + oy)}" stroke="${c.color}" stroke-width="${num(c.lineWidth)}" stroke-linecap="round" stroke-linejoin="round"/>`,
    );
  }
  if (c.terminator) {
    const t = c.terminator;
    if (t.kind === 'dot') {
      parts.push(`      <circle cx="${num(t.x + ox)}" cy="${num(t.y + oy)}" r="${num(t.size)}" fill="${c.color}"/>`);
    } else {
      const bx = t.x - t.dx * t.size;
      const by = t.y - t.dy * t.size;
      const nx = -t.dy;
      const ny = t.dx;
      const hw = t.size * 0.36;
      parts.push(
        `      <polygon points="${num(t.x + ox)},${num(t.y + oy)} ${num(bx + nx * hw + ox)},${num(by + ny * hw + oy)} ${num(bx - nx * hw + ox)},${num(by - ny * hw + oy)}" fill="${c.color}"/>`,
      );
    }
  }
  const layout = computeCalloutTextLayout(c, 1);
  if (layout.showBoxBg) {
    const strokeAttr = layout.showBoxBorder ? ` stroke="${c.borderColor}" stroke-width="1"` : '';
    parts.push(
      `      <rect x="${num(c.box.cx - c.box.w * 0.5 + ox)}" y="${num(c.box.cy - c.box.h * 0.5 + oy)}" width="${num(c.box.w)}" height="${num(c.box.h)}" rx="${num(c.box.radius)}" fill="#ffffff"${strokeAttr}/>`,
    );
  }
  if (layout.codePill) {
    const cp = layout.codePill;
    parts.push(
      `      <rect x="${num(cp.x + ox)}" y="${num(cp.y + oy)}" width="${num(cp.w)}" height="${num(cp.h)}" rx="${num(Math.min(4, cp.h * 0.35))}" fill="${c.codeBg}"/>`,
      `      <text x="${num(cp.x + cp.w * 0.5 + ox)}" y="${num(cp.y + cp.h * 0.52 + oy)}" text-anchor="middle" dominant-baseline="central" fill="${c.codeFg}" font-size="${num(cp.fontSize)}" font-weight="700" font-family="${esc(DIM_FONT_FAMILY)}">${esc(cp.text)}</text>`,
    );
  }
  for (const t of layout.titles) {
    const anchor = t.align === 'center' ? 'middle' : 'start';
    parts.push(
      `      <text x="${num(t.x + ox)}" y="${num(t.y + oy)}" text-anchor="${anchor}" dominant-baseline="central" fill="${c.textColor}" font-size="${num(t.fontSize)}" font-weight="${c.style === 'balloon' ? 700 : 600}" font-family="${esc(DIM_FONT_FAMILY)}">${esc(t.text)}</text>`,
    );
  }
  for (const d of layout.details) {
    parts.push(
      `      <text x="${num(d.x + ox)}" y="${num(d.y + oy)}" text-anchor="start" dominant-baseline="central" fill="${c.subTextColor}" font-size="${num(d.fontSize)}" font-weight="400" font-family="${esc(DIM_FONT_FAMILY)}">${esc(d.text)}</text>`,
    );
  }
  parts.push('    </g>');
  return parts.join('\n');
}

export function lineArtToSvg(art: LineArt, lineWidth: number, title?: string): string {
  const lw = effectiveLineWidth(lineWidth, art.views.length);
  const groups = new Map<string, { kind: (typeof DRAW_ORDER)[number]; color: string; d: string[] }>();
  const trailPaths: string[] = [];
  const dimItems: string[] = [];
  const calloutItems: string[] = [];

  for (const view of art.views) {
    for (const p of view.paths) {
      const pts = p.points;
      if (pts.length < 4) continue;
      const color = p.color ?? INK;
      const key = `${p.kind}|${color}`;
      let g = groups.get(key);
      if (!g) {
        g = { kind: p.kind, color, d: [] };
        groups.set(key, g);
      }
      const closed = pts.length >= 8 && Math.hypot(pts[0] - pts[pts.length - 2], pts[1] - pts[pts.length - 1]) < 0.02;
      const end = closed ? pts.length - 2 : pts.length;
      let d = `M${num(pts[0] + view.x)} ${num(pts[1] + view.y)}`;
      for (let i = 2; i < end; i += 2) d += `L${num(pts[i] + view.x)} ${num(pts[i + 1] + view.y)}`;
      if (closed) d += 'Z';
      g.d.push(d);
    }
    if (view.trails?.length) {
      for (const [x1, y1, x2, y2] of view.trails) {
        trailPaths.push(`M${num(x1 + view.x)} ${num(y1 + view.y)}L${num(x2 + view.x)} ${num(y2 + view.y)}`);
      }
    }
    if (view.dimensions?.length) {
      for (const dim of view.dimensions) {
        if (!dim.pending) dimItems.push(renderDimSvg(dim, view.x, view.y));
      }
    }
    if (view.callouts?.length) {
      for (const cal of view.callouts) {
        if (!cal.pending) calloutItems.push(renderCalloutSvg(cal, view.x, view.y));
      }
    }
  }
  const w = num(art.width);
  const h = num(art.height);
  const body = [...groups.values()]
    .sort((a, b) => DRAW_ORDER.indexOf(a.kind) - DRAW_ORDER.indexOf(b.kind))
    .map((g) => {
      const s = strokeStyle(g.kind, lw);
      const opacity = s.opacity < 1 ? ` stroke-opacity="${s.opacity}"` : '';
      return `  <path data-kind="${g.kind}" stroke="${g.color}" stroke-width="${num(s.width)}"${opacity} d="${g.d.join('')}"/>`;
    })
    .join('\n');
  const trailLayer = trailPaths.length
    ? `  <path data-kind="explode-trail" fill="none" stroke="#64748b" stroke-width="${num(Math.max(0.7, lw * 0.65))}" stroke-opacity="0.72" stroke-dasharray="5 3.5" stroke-linecap="round" d="${trailPaths.join('')}"/>`
    : '';
  const dimLayer = dimItems.length ? ['  <g data-layer="dimensions">', ...dimItems, '  </g>'].join('\n') : '';
  const calLayer = calloutItems.length ? ['  <g data-layer="callouts">', ...calloutItems, '  </g>'].join('\n') : '';
  return [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">`,
    title ? `  <title>${esc(title)}</title>` : '',
    `  <g fill="none" stroke-linecap="round" stroke-linejoin="round">`,
    body,
    '  </g>',
    trailLayer,
    dimLayer,
    calLayer,
    '</svg>',
    '',
  ]
    .filter(Boolean)
    .join('\n');
}
