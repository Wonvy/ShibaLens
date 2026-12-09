/**
 * 矢量线稿 → SVG。可以直接粘贴到 Figma、Illustrator、PPT、Keynote 里继续编辑。
 */
import type { LineArt } from '@shibalens/core';
import { DRAW_ORDER, effectiveLineWidth, INK, strokeStyle } from './lineStyle';

const num = (v: number) => (Math.round(v * 100) / 100).toString();

export function lineArtToSvg(art: LineArt, lineWidth: number, title?: string): string {
  const lw = effectiveLineWidth(lineWidth, art.views.length);
  // 同一种线、同一种颜色合成一个 <path>，文件小，编辑时也好选
  const groups = new Map<string, { kind: (typeof DRAW_ORDER)[number]; color: string; d: string[] }>();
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
  const esc = (t: string) => t.replace(/[<>&"]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;' })[c]!);
  return [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">`,
    title ? `  <title>${esc(title)}</title>` : '',
    `  <g fill="none" stroke-linecap="round" stroke-linejoin="round">`,
    body,
    '  </g>',
    '</svg>',
    '',
  ]
    .filter(Boolean)
    .join('\n');
}
