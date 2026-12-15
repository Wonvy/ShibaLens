/**
 * 矢量线稿 → SVG。可以直接粘贴到 Figma、Illustrator、PPT、Keynote 里继续编辑。
 */
import { DIM_FONT_FAMILY, terminatorGeometry, type LineArt, type ProjectedDimension2D } from '@shibalens/core';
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

export function lineArtToSvg(art: LineArt, lineWidth: number, title?: string): string {
  const lw = effectiveLineWidth(lineWidth, art.views.length);
  // 同一种线、同一种颜色合成一个 <path>，文件小，编辑时也好选
  const groups = new Map<string, { kind: (typeof DRAW_ORDER)[number]; color: string; d: string[] }>();
  const dimItems: string[] = [];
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
    if (view.dimensions?.length) {
      for (const dim of view.dimensions) {
        if (!dim.pending) dimItems.push(renderDimSvg(dim, view.x, view.y));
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
  const dimLayer = dimItems.length ? ['  <g data-layer="dimensions">', ...dimItems, '  </g>'].join('\n') : '';
  return [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">`,
    title ? `  <title>${esc(title)}</title>` : '',
    `  <g fill="none" stroke-linecap="round" stroke-linejoin="round">`,
    body,
    '  </g>',
    dimLayer,
    '</svg>',
    '',
  ]
    .filter(Boolean)
    .join('\n');
}
