/**
 * 极简 PDF 生成器（不依赖第三方库）：一页 A4，横竖按画面比例自动选。
 * - 线稿：矢量路径，放大不糊，可以在 Illustrator / Acrobat 里继续编辑
 * - 其他显示模式：嵌入一张 JPEG
 */
import { zlibSync } from 'fflate';
import { DIM_FONT_FAMILY, terminatorGeometry, type LineArt, type ProjectedDimension2D } from '@shibalens/core';
import { DRAW_ORDER, effectiveLineWidth, INK, strokeStyle } from './lineStyle';

const A4 = { long: 841.89, short: 595.28 };
const MARGIN = 36;

const enc = new TextEncoder();
const n2 = (v: number) => (Math.round(v * 100) / 100).toString();
const n4 = (v: number) => (Math.round(v * 10000) / 10000).toString();

interface PdfImageResource {
  name: string;
  data: Uint8Array;
  width: number;
  height: number;
}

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

/** 转为 WinAnsiEncoding 十六进制字符串；包含中文等非 WinAnsi 字符时返回 null */
function encodeWinAnsiHex(text: string): string | null {
  let hex = '';
  for (const ch of text) {
    const cp = ch.codePointAt(0)!;
    if ((cp >= 0x20 && cp <= 0x7e) || (cp >= 0xa0 && cp <= 0xff)) {
      hex += cp.toString(16).padStart(2, '0').toUpperCase();
    } else {
      return null;
    }
  }
  return `<${hex}>`;
}

/** 将含中文的标注标签在白底上以 4 倍超采样栅格化为高清 JPEG XObject，保证全平台 PDF 阅读器零缺字 */
function rasterizeLabelToJpeg(d: ProjectedDimension2D): { data: Uint8Array; width: number; height: number; cssW: number; cssH: number } | null {
  if (typeof document === 'undefined') return null;
  const l = d.label;
  const dpi = 4;
  const measureCanvas = document.createElement('canvas');
  const mctx = measureCanvas.getContext('2d');
  if (!mctx) return null;
  mctx.font = `600 ${l.fontSize}px ${DIM_FONT_FAMILY}`;
  const measuredW = Math.ceil(mctx.measureText(l.text).width + (l.placement === 'badge' ? 14 : 6));
  const cssW = Math.max(l.boxW, measuredW);
  const cssH = l.boxH;
  const cw = Math.max(4, Math.ceil(cssW * dpi));
  const ch = Math.max(4, Math.ceil(cssH * dpi));
  const canvas = document.createElement('canvas');
  canvas.width = cw;
  canvas.height = ch;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;

  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, cw, ch);
  ctx.scale(dpi, dpi);
  if (l.placement === 'badge') {
    ctx.beginPath();
    ctx.roundRect(0.5, 0.5, cssW - 1, cssH - 1, 5);
    ctx.fillStyle = d.badgeFill;
    ctx.fill();
    ctx.lineWidth = 1;
    ctx.strokeStyle = d.badgeBorder;
    ctx.stroke();
    ctx.fillStyle = d.badgeText;
  } else {
    ctx.fillStyle = d.color;
  }
  ctx.font = `600 ${l.fontSize}px ${DIM_FONT_FAMILY}`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(l.text, cssW * 0.5, cssH * 0.5 + 0.5);

  const dataUrl = canvas.toDataURL('image/jpeg', 0.96);
  const idx = dataUrl.indexOf(',');
  if (idx < 0) return null;
  const bin = atob(dataUrl.slice(idx + 1));
  const data = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) data[i] = bin.charCodeAt(i);
  return { data, width: cw, height: ch, cssW, cssH };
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
  const m = /^#?([0-9a-f]{6})/i.exec(hex.trim());
  const v = m ? parseInt(m[1], 16) : 0x17191e;
  return [(v >> 16) & 255, (v >> 8) & 255, v & 255].map((c) => n2(c / 255)).join(' ');
}

function writePdf(
  pw: number,
  ph: number,
  content: string,
  title: string,
  options: { images?: PdfImageResource[]; hasFont?: boolean } = {},
): Blob {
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

  let nextObj = 6;
  const fontObj = options.hasFont ? nextObj++ : null;
  const images = options.images ?? [];
  const imageObjs = images.map((im) => ({ im, num: nextObj++ }));

  const resParts: string[] = [];
  if (fontObj !== null) resParts.push(`/Font << /F0 ${fontObj} 0 R >>`);
  if (imageObjs.length) resParts.push(`/XObject << ${imageObjs.map((x) => `/${x.im.name} ${x.num} 0 R`).join(' ')} >>`);
  const resources = resParts.length ? `<< ${resParts.join(' ')} >>` : '<< >>';

  obj(1, '<< /Type /Catalog /Pages 2 0 R >>');
  obj(2, '<< /Type /Pages /Kids [3 0 R] /Count 1 >>');
  obj(3, `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${n2(pw)} ${n2(ph)}] /Resources ${resources} /Contents 4 0 R >>`);
  obj(4, `<< /Length ${stream.length} /Filter /FlateDecode >>\nstream\n`, stream, '\nendstream');
  obj(5, `<< /Title ${pdfText(title)} /Producer (ShibaLens) /Creator (ShibaLens) >>`);
  if (fontObj !== null) {
    obj(fontObj, '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>');
  }
  for (const { im, num: id } of imageObjs) {
    obj(
      id,
      `<< /Type /XObject /Subtype /Image /Width ${im.width} /Height ${im.height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${im.data.length} >>\nstream\n`,
      im.data,
      '\nendstream',
    );
  }

  const count = nextObj;
  const xref = offset;
  push(`xref\n0 ${count}\n0000000000 65535 f \n`);
  for (let i = 1; i < count; i++) push(`${String(offsets[i]).padStart(10, '0')} 00000 n \n`);
  push(`trailer\n<< /Size ${count} /Root 1 0 R /Info 5 0 R >>\nstartxref\n${xref}\n%%EOF\n`);
  return new Blob(chunks as BlobPart[], { type: 'application/pdf' });
}

/** 矢量线稿 PDF（自动包含可见的专业尺寸标注） */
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
    const state = `${rgb} RG ${n2(Math.max(0.08, s.width * scale))} w`;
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

  // 叠加专业尺寸标注（矢量尺寸线 + 箭头 + 矢量/高清文字）
  const images: PdfImageResource[] = [];
  let hasFont = false;
  for (const v of art.views) {
    if (!v.dimensions?.length) continue;
    for (const dim of v.dimensions) {
      if (dim.pending) continue;
      const strokeRgb = hexToRgb(dim.color);
      const extRgb = mixWithWhite(dim.color, 0.76);

      ops.push('q 1 J 1 j');
      for (const seg of dim.segments) {
        const isExt = seg.kind === 'extension' || seg.kind === 'centermark';
        const sw = Math.max(0.25, (isExt ? Math.max(0.75, dim.lineWidth * 0.78) : dim.lineWidth) * scale);
        ops.push(`${isExt ? extRgb : strokeRgb} RG ${n2(sw)} w`);
        if (seg.dashed) ops.push(`[${n2(3.5 * scale)} ${n2(3 * scale)}] 0 d`);
        else ops.push('[] 0 d');
        ops.push(`${X(seg.x1 + v.x)} ${Y(seg.y1 + v.y)} m ${X(seg.x2 + v.x)} ${Y(seg.y2 + v.y)} l S`);
      }
      ops.push('[] 0 d');

      for (const term of dim.terminators) {
        const geom = terminatorGeometry(term);
        if (geom.kind === 'polygon') {
          ops.push(`${strokeRgb} rg`);
          const cmd = geom.points
            .map(([px, py], i) => `${X(px + v.x)} ${Y(py + v.y)} ${i === 0 ? 'm' : 'l'}`)
            .join(' ');
          ops.push(`${cmd} f`);
        } else if (geom.kind === 'polyline') {
          ops.push(`${strokeRgb} RG ${n2(Math.max(0.3, dim.lineWidth * 1.15 * scale))} w`);
          const cmd = geom.points
            .map(([px, py], i) => `${X(px + v.x)} ${Y(py + v.y)} ${i === 0 ? 'm' : 'l'}`)
            .join(' ');
          ops.push(`${cmd} S`);
        } else if (geom.kind === 'line') {
          ops.push(`${strokeRgb} RG ${n2(Math.max(0.35, dim.lineWidth * 1.85 * scale))} w`);
          ops.push(`${X(geom.x1 + v.x)} ${Y(geom.y1 + v.y)} m ${X(geom.x2 + v.x)} ${Y(geom.y2 + v.y)} l S`);
        } else {
          const cx = ox + (geom.cx + v.x) * scale;
          const cy = ph - (oy + (geom.cy + v.y) * scale);
          const r = geom.r * scale;
          const k = r * 0.55228475;
          ops.push(`${strokeRgb} rg`);
          ops.push(
            `${n2(cx + r)} ${n2(cy)} m ` +
              `${n2(cx + r)} ${n2(cy + k)} ${n2(cx + k)} ${n2(cy + r)} ${n2(cx)} ${n2(cy + r)} c ` +
              `${n2(cx - k)} ${n2(cy + r)} ${n2(cx - r)} ${n2(cy + k)} ${n2(cx - r)} ${n2(cy)} c ` +
              `${n2(cx - r)} ${n2(cy - k)} ${n2(cx - k)} ${n2(cy - r)} ${n2(cx)} ${n2(cy - r)} c ` +
              `${n2(cx + k)} ${n2(cy - r)} ${n2(cx + r)} ${n2(cy - k)} ${n2(cx + r)} ${n2(cy)} c f`,
          );
        }
      }

      const l = dim.label;
      const cx = ox + (l.x + v.x) * scale;
      const cy = ph - (oy + (l.y + v.y) * scale);
      const thetaPdf = -l.angle;
      const cos = Math.cos(thetaPdf);
      const sin = Math.sin(thetaPdf);
      const winAnsi = encodeWinAnsiHex(l.text);

      if (winAnsi) {
        hasFont = true;
        const fs = Math.max(4, l.fontSize * scale);
        const bw = l.boxW * scale;
        const bh = l.boxH * scale;
        ops.push(`q 1 0 0 1 ${n2(cx)} ${n2(cy)} cm ${n4(cos)} ${n4(sin)} ${n4(-sin)} ${n4(cos)} 0 0 cm`);
        if (l.placement === 'badge') {
          const fillRgb = dim.badgeFill.startsWith('#') ? hexToRgb(dim.badgeFill) : '1 1 1';
          const borderRgb = hexToRgb(dim.badgeBorder);
          ops.push(`${fillRgb} rg ${borderRgb} RG ${n2(Math.max(0.3, scale))} w ${n2(-bw * 0.5)} ${n2(-bh * 0.5)} ${n2(bw)} ${n2(bh)} re B`);
        }
        const textRgb = l.placement === 'badge' ? hexToRgb(dim.badgeText) : strokeRgb;
        const estTextW = Math.max(fs, (l.boxW - (l.placement === 'badge' ? 14 : 10)) * scale);
        ops.push(`${textRgb} rg BT /F0 ${n2(fs)} Tf ${n2(-estTextW * 0.5)} ${n2(-fs * 0.34)} Td ${winAnsi} Tj ET Q`);
      } else {
        const img = rasterizeLabelToJpeg(dim);
        if (img) {
          const name = `ImD${images.length}`;
          images.push({ name, data: img.data, width: img.width, height: img.height });
          const iw = img.cssW * scale;
          const ih = img.cssH * scale;
          ops.push(
            `q 1 0 0 1 ${n2(cx)} ${n2(cy)} cm ${n4(cos)} ${n4(sin)} ${n4(-sin)} ${n4(cos)} 0 0 cm ${n2(iw)} 0 0 ${n2(ih)} ${n2(-iw * 0.5)} ${n2(-ih * 0.5)} cm /${name} Do Q`,
          );
        }
      }
      ops.push('Q');
    }
  }

  return writePdf(pw, ph, ops.join('\n'), title, { images, hasFont });
}

function mixWithWhite(hex: string, opacity: number): string {
  const m = /^#?([0-9a-f]{6})/i.exec(hex.trim());
  const v = m ? parseInt(m[1], 16) : 0x17191e;
  return [(v >> 16) & 255, (v >> 8) & 255, v & 255].map((c) => n2((c * opacity + 255 * (1 - opacity)) / 255)).join(' ');
}

export type PdfPageMode = 'auto' | 'a4-portrait' | 'a4-landscape' | 'fit';

/** 图片 PDF（着色、渲染或框选排版出图） */
export async function imageToPdf(
  jpeg: Blob,
  title: string,
  options: { pageMode?: PdfPageMode; margin?: number } = {},
): Promise<Blob> {
  const bitmap = await createImageBitmap(jpeg);
  const width = bitmap.width;
  const height = bitmap.height;
  bitmap.close();

  const mode = options.pageMode ?? 'auto';
  let pw: number;
  let ph: number;
  let scale: number;
  let ox: number;
  let oy: number;

  if (mode === 'a4-portrait' || mode === 'a4-landscape') {
    pw = mode === 'a4-landscape' ? A4.long : A4.short;
    ph = mode === 'a4-landscape' ? A4.short : A4.long;
    const m = options.margin ?? 0;
    scale = Math.min((pw - m * 2) / width, (ph - m * 2) / height);
    ox = (pw - width * scale) / 2;
    oy = (ph - height * scale) / 2;
  } else if (mode === 'fit') {
    // 按画面自身宽高比生成整页 PDF（适合 9:16 竖图、1:1 主图、紧贴产品图，避免多余白边）
    const baseShort = A4.short;
    if (width >= height) {
      pw = Math.min(A4.long, Math.max(baseShort, (width / height) * baseShort));
      ph = pw * (height / width);
    } else {
      pw = baseShort;
      ph = pw * (height / width);
    }
    scale = pw / width;
    ox = 0;
    oy = 0;
  } else {
    ({ pw, ph, scale, ox, oy } = pageFor(width, height));
  }

  const w = width * scale;
  const h = height * scale;
  const content = `q ${n2(w)} 0 0 ${n2(h)} ${n2(ox)} ${n2(ph - oy - h)} cm /Im0 Do Q`;
  return writePdf(pw, ph, content, title, {
    images: [{ name: 'Im0', data: new Uint8Array(await jpeg.arrayBuffer()), width, height }],
  });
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
