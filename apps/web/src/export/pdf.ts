/**
 * 极简 PDF 生成器（不依赖第三方库）：一页 A4，横竖按画面比例自动选。
 * - 线稿：矢量路径，放大不糊，可以在 Illustrator / Acrobat 里继续编辑
 * - 其他显示模式：嵌入一张 JPEG
 */
import { zlibSync } from 'fflate';
import type { LineArt } from '@shibalens/core';
import { DRAW_ORDER, effectiveLineWidth, INK, strokeStyle } from './lineStyle';

const A4 = { long: 841.89, short: 595.28 };
const MARGIN = 36;

const enc = new TextEncoder();
const n2 = (v: number) => (Math.round(v * 100) / 100).toString();

/** 文档标题可能有中文：PDF 文本字符串用 UTF-16BE + BOM 的十六进制写法 */
function pdfText(s: string): string {
  let hex = 'FEFF';
  for (const ch of s) {
    const code = ch.codePointAt(0)!;
    const units = code > 0xffff ? [0xd800 + ((code - 0x10000) >> 10), 0xdc00 + ((code - 0x10000) & 0x3ff)] : [code];
    for (const u of units) hex += u.toString(16).padStart(4, '0').toUpperCase();
  }
  return `<${hex}>`;
}

function pageFor(width: number, height: number) {
  const landscape = width >= height;
  const pw = landscape ? A4.long : A4.short;
  const ph = landscape ? A4.short : A4.long;
  const scale = Math.min((pw - MARGIN * 2) / width, (ph - MARGIN * 2) / height);
  const ox = (pw - width * scale) / 2;
  const oy = (ph - height * scale) / 2;
  return { pw, ph, scale, ox, oy };
}

function hexToRgb(hex: string): string {
  const v = parseInt(hex.replace('#', '').slice(0, 6), 16);
  return [(v >> 16) & 255, (v >> 8) & 255, v & 255].map((c) => n2(c / 255)).join(' ');
}

function writePdf(pw: number, ph: number, content: string, title: string, image?: { data: Uint8Array; width: number; height: number }): Blob {
  const chunks: Uint8Array[] = [];
  let offset = 0;
  const offsets: number[] = [];
  const push = (d: string | Uint8Array) => {
    const b = typeof d === 'string' ? enc.encode(d) : d;
    chunks.push(b);
    offset += b.length;
  };
  const obj = (n: number, ...body: (string | Uint8Array)[]) => {
    offsets[n] = offset;
    push(`${n} 0 obj\n`);
    body.forEach(push);
    push('\nendobj\n');
  };

  push('%PDF-1.4\n');
  push(new Uint8Array([0x25, 0xe2, 0xe3, 0xcf, 0xd3, 0x0a]));
  const stream = zlibSync(enc.encode(content));
  obj(1, '<< /Type /Catalog /Pages 2 0 R >>');
  obj(2, '<< /Type /Pages /Kids [3 0 R] /Count 1 >>');
  const resources = image ? '<< /XObject << /Im0 6 0 R >> >>' : '<< >>';
  obj(3, `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${n2(pw)} ${n2(ph)}] /Resources ${resources} /Contents 4 0 R >>`);
  obj(4, `<< /Length ${stream.length} /Filter /FlateDecode >>\nstream\n`, stream, '\nendstream');
  obj(5, `<< /Title ${pdfText(title)} /Producer (ShibaLens) /Creator (ShibaLens) >>`);
  if (image) {
    obj(
      6,
      `<< /Type /XObject /Subtype /Image /Width ${image.width} /Height ${image.height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${image.data.length} >>\nstream\n`,
      image.data,
      '\nendstream',
    );
  }
  const count = image ? 7 : 6;
  const xref = offset;
  push(`xref\n0 ${count}\n0000000000 65535 f \n`);
  for (let i = 1; i < count; i++) push(`${String(offsets[i]).padStart(10, '0')} 00000 n \n`);
  push(`trailer\n<< /Size ${count} /Root 1 0 R /Info 5 0 R >>\nstartxref\n${xref}\n%%EOF\n`);
  return new Blob(chunks as BlobPart[], { type: 'application/pdf' });
}

/** 矢量线稿 PDF */
export function lineArtToPdf(art: LineArt, lineWidth: number, title: string): Blob {
  const lw = effectiveLineWidth(lineWidth, art.views.length);
  const { pw, ph, scale, ox, oy } = pageFor(art.width, art.height);
  const X = (x: number) => n2(ox + x * scale);
  const Y = (y: number) => n2(ph - (oy + y * scale));
  const ops: string[] = ['1 J 1 j'];
  const byKind = [...art.views.flatMap((v) => v.paths.map((p) => ({ p, v })))].sort(
    (a, b) => DRAW_ORDER.indexOf(a.p.kind) - DRAW_ORDER.indexOf(b.p.kind),
  );
  let current = '';
  for (const { p, v } of byKind) {
    const s = strokeStyle(p.kind, lw);
    // PDF 1.4 的透明度要额外资源，这里用「混白」的颜色代替半透明（打印效果一样）
    const color = p.color ?? INK;
    const rgb = s.opacity < 1 ? mixWithWhite(color, s.opacity) : hexToRgb(color);
    const state = `${rgb} RG ${n2(Math.max(0.25, s.width * scale))} w`;
    if (state !== current) {
      ops.push(state);
      current = state;
    }
    const pts = p.points;
    if (pts.length < 4) continue;
    const closed = pts.length >= 8 && Math.hypot(pts[0] - pts[pts.length - 2], pts[1] - pts[pts.length - 1]) < 0.02;
    const end = closed ? pts.length - 2 : pts.length;
    let d = `${X(pts[0] + v.x)} ${Y(pts[1] + v.y)} m`;
    for (let i = 2; i < end; i += 2) d += ` ${X(pts[i] + v.x)} ${Y(pts[i + 1] + v.y)} l`;
    ops.push(closed ? `${d} s` : `${d} S`);
  }
  return writePdf(pw, ph, ops.join('\n'), title);
}

function mixWithWhite(hex: string, opacity: number): string {
  const v = parseInt(hex.replace('#', '').slice(0, 6), 16);
  return [(v >> 16) & 255, (v >> 8) & 255, v & 255].map((c) => n2((c * opacity + 255 * (1 - opacity)) / 255)).join(' ');
}

/** 图片 PDF（着色、渲染等非线稿模式） */
export async function imageToPdf(jpeg: Blob, title: string): Promise<Blob> {
  const bitmap = await createImageBitmap(jpeg);
  const width = bitmap.width;
  const height = bitmap.height;
  bitmap.close();
  // 按 2 倍像素密度排版（截图本身是高分辨率的）
  const { pw, ph, scale, ox, oy } = pageFor(width, height);
  const w = width * scale;
  const h = height * scale;
  const content = `q ${n2(w)} 0 0 ${n2(h)} ${n2(ox)} ${n2(ph - oy - h)} cm /Im0 Do Q`;
  return writePdf(pw, ph, content, title, { data: new Uint8Array(await jpeg.arrayBuffer()), width, height });
}

/** 多页 PDF：每页一张铺满整页的 JPEG（零件清单这类用画布排好版的页面） */
export function jpegPagesToPdf(pages: { data: Uint8Array; width: number; height: number }[], pw: number, ph: number, title: string): Blob {
  const chunks: Uint8Array[] = [];
  let offset = 0;
  const offsets: number[] = [];
  const push = (d: string | Uint8Array) => {
    const b = typeof d === 'string' ? enc.encode(d) : d;
    chunks.push(b);
    offset += b.length;
  };
  const obj = (n: number, ...body: (string | Uint8Array)[]) => {
    offsets[n] = offset;
    push(`${n} 0 obj\n`);
    body.forEach(push);
    push('\nendobj\n');
  };

  push('%PDF-1.4\n');
  push(new Uint8Array([0x25, 0xe2, 0xe3, 0xcf, 0xd3, 0x0a]));
  // 1 目录、2 页面树、3 文档信息；之后每页 3 个对象：页面、内容、图片
  const pageObj = (i: number) => 4 + i * 3;
  obj(1, '<< /Type /Catalog /Pages 2 0 R >>');
  obj(2, `<< /Type /Pages /Kids [${pages.map((_, i) => `${pageObj(i)} 0 R`).join(' ')}] /Count ${pages.length} >>`);
  obj(3, `<< /Title ${pdfText(title)} /Producer (ShibaLens) /Creator (ShibaLens) >>`);
  pages.forEach((page, i) => {
    const n = pageObj(i);
    const content = enc.encode(`q ${n2(pw)} 0 0 ${n2(ph)} 0 0 cm /Im0 Do Q`);
    obj(n, `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${n2(pw)} ${n2(ph)}] /Resources << /XObject << /Im0 ${n + 2} 0 R >> >> /Contents ${n + 1} 0 R >>`);
    obj(n + 1, `<< /Length ${content.length} >>\nstream\n`, content, '\nendstream');
    obj(
      n + 2,
      `<< /Type /XObject /Subtype /Image /Width ${page.width} /Height ${page.height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${page.data.length} >>\nstream\n`,
      page.data,
      '\nendstream',
    );
  });
  const count = 4 + pages.length * 3;
  const xref = offset;
  push(`xref\n0 ${count}\n0000000000 65535 f \n`);
  for (let i = 1; i < count; i++) push(`${String(offsets[i]).padStart(10, '0')} 00000 n \n`);
  push(`trailer\n<< /Size ${count} /Root 1 0 R /Info 3 0 R >>\nstartxref\n${xref}\n%%EOF\n`);
  return new Blob(chunks as BlobPart[], { type: 'application/pdf' });
}

export const A4_PORTRAIT = { width: A4.short, height: A4.long };
