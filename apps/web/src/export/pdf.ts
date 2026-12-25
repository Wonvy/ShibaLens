/**
 * 轻量矢量 PDF 生成器（不依赖第三方库）：
 * - 支持自定义纸张尺寸（A4 / A3 / A2 / A5 / B4 / B5 / Letter / 自定义 mm）、横竖方向、页边距
 * - 线稿：纯矢量路径，支持统一线宽 / 外粗内细、自由调色与相切边控制，在 Illustrator / Acrobat 中无损编辑
 * - 支持可选工程图框模板（公司名、产品信息、版本号、图号、制图、日期、备注）
 * - 其他显示模式：高清图像嵌入（同样支持纸张尺寸与工程图框模板）
 */
import { zlibSync } from 'fflate';
import { DIM_FONT_FAMILY, terminatorGeometry, type LineArt, type ProjectedDimension2D } from '@shibalens/core';
import { DRAW_ORDER, effectiveLineWidth, INK, strokeStyle } from './lineStyle';
import {
  buildPdfFrameLayout,
  fitCanvasText,
  PDF_FONT_FAMILY,
  renderPdfFrameSvg,
  resolvePaperSize,
  resolvePdfStroke,
  type FrameText,
  type PdfFrameConfig,
  type PdfFrameLabels,
  type PdfFrameLayout,
  type PdfLineConfig,
  type PdfPageSpec,
} from './pdfTemplate';

const A4 = { long: 841.89, short: 595.28 };
const MARGIN = 36;

const DEFAULT_FRAME_LABELS: PdfFrameLabels = {
  company: 'Company',
  product: 'Product',
  info: 'Info',
  version: 'Ver.',
  drawingNo: 'No.',
  author: 'Author',
  date: 'Date',
  view: 'View',
  spec: 'Size',
  notes: 'Notes',
  page: 'Page',
};

const enc = new TextEncoder();
const n2 = (v: number) => (Math.round(v * 100) / 100).toString();
const n4 = (v: number) => (Math.round(v * 10000) / 10000).toString();
const escXml = (t: string) => t.replace(/[<>&"]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;' })[c]!);

interface PdfImageResource {
  name: string;
  data: Uint8Array;
  width: number;
  height: number;
}

export interface LineArtPdfOptions {
  page?: PdfPageSpec;
  line?: PdfLineConfig;
  frame?: PdfFrameConfig;
  frameLabels?: PdfFrameLabels;
  pageText?: string;
  showDimensions?: boolean;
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

/** 将图框内含中文的文本单元以 4 倍超采样栅格化为与单元格底色一致的高清 JPEG XObject */
function rasterizeFrameTextToJpeg(
  t: FrameText,
): { data: Uint8Array; width: number; height: number; ptW: number; ptH: number; leftPt: number; topPt: number } | null {
  if (typeof document === 'undefined') return null;
  const dpi = 4;
  const ptW = Math.max(8, t.maxW);
  const ptH = Math.max(t.size * 1.45, Math.min(t.boxH, t.size * 1.75));
  const cw = Math.max(4, Math.ceil(ptW * dpi));
  const ch = Math.max(4, Math.ceil(ptH * dpi));
  const canvas = document.createElement('canvas');
  canvas.width = cw;
  canvas.height = ch;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;

  ctx.fillStyle = t.bgColor ?? '#ffffff';
  ctx.fillRect(0, 0, cw, ch);
  ctx.scale(dpi, dpi);
  ctx.font = `${t.weight} ${t.size}px ${PDF_FONT_FAMILY}`;
  ctx.fillStyle = t.color;
  ctx.textBaseline = 'middle';
  ctx.textAlign = t.align;
  const drawText = fitCanvasText(ctx, t.text, ptW - 1);
  const drawX = t.align === 'center' ? ptW * 0.5 : t.align === 'right' ? ptW - 0.5 : 0.5;
  ctx.fillText(drawText, drawX, ptH * 0.5 + 0.25);

  const dataUrl = canvas.toDataURL('image/jpeg', 0.96);
  const idx = dataUrl.indexOf(',');
  if (idx < 0) return null;
  const bin = atob(dataUrl.slice(idx + 1));
  const data = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) data[i] = bin.charCodeAt(i);
  const leftPt = t.align === 'center' ? t.x - ptW * 0.5 : t.align === 'right' ? t.x - ptW : t.x;
  const topPt = t.y - ptH * 0.5;
  return { data, width: cw, height: ch, ptW, ptH, leftPt, topPt };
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

function mixWithWhite(hex: string, opacity: number): string {
  const m = /^#?([0-9a-f]{6})/i.exec(hex.trim());
  const v = m ? parseInt(m[1], 16) : 0x17191e;
  return [(v >> 16) & 255, (v >> 8) & 255, v & 255].map((c) => n2((c * opacity + 255 * (1 - opacity)) / 255)).join(' ');
}

function pdfRoundedRectPath(x: number, yBottom: number, w: number, h: number, r: number): string {
  const rad = Math.min(r, w * 0.5, h * 0.5);
  const k = rad * 0.55228475;
  const x0 = x;
  const x1 = x + w;
  const y0 = yBottom;
  const y1 = yBottom + h;
  return [
    `${n2(x0 + rad)} ${n2(y0)} m`,
    `${n2(x1 - rad)} ${n2(y0)} l`,
    `${n2(x1 - rad + k)} ${n2(y0)} ${n2(x1)} ${n2(y0 + rad - k)} ${n2(x1)} ${n2(y0 + rad)} c`,
    `${n2(x1)} ${n2(y1 - rad)} l`,
    `${n2(x1)} ${n2(y1 - rad + k)} ${n2(x1 - rad + k)} ${n2(y1)} ${n2(x1 - rad)} ${n2(y1)} c`,
    `${n2(x0 + rad)} ${n2(y1)} l`,
    `${n2(x0 + rad - k)} ${n2(y1)} ${n2(x0)} ${n2(y1 - rad + k)} ${n2(x0)} ${n2(y1 - rad)} c`,
    `${n2(x0)} ${n2(y0 + rad)} l`,
    `${n2(x0)} ${n2(y0 + rad - k)} ${n2(x0 + rad - k)} ${n2(y0)} ${n2(x0 + rad)} ${n2(y0)} c`,
  ].join(' ');
}

/** 把工程图框模板（矩形、线、文字）写入 PDF 内容流 */
function appendFrameToPdfOps(
  ops: string[],
  images: PdfImageResource[],
  layout: PdfFrameLayout,
  ph: number,
): boolean {
  if (!layout.rects.length && !layout.lines.length && !layout.texts.length) return false;
  let hasFont = false;
  ops.push('q 0 J 0 j [] 0 d');
  for (const r of layout.rects) {
    const yPdf = ph - r.y - r.h;
    const hasFill = !!r.fill;
    const hasStroke = !!r.stroke;
    if (!hasFill && !hasStroke) continue;
    if (hasFill) ops.push(`${hexToRgb(r.fill!)} rg`);
    if (hasStroke) ops.push(`${hexToRgb(r.stroke!)} RG ${n2(r.strokeWidth ?? 0.75)} w`);
    const paint = hasFill && hasStroke ? 'B' : hasFill ? 'f' : 'S';
    if (r.radius && r.radius > 0.2) {
      ops.push(`${pdfRoundedRectPath(r.x, yPdf, r.w, r.h, r.radius)} ${paint}`);
    } else {
      ops.push(`${n2(r.x)} ${n2(yPdf)} ${n2(r.w)} ${n2(r.h)} re ${paint}`);
    }
  }
  for (const l of layout.lines) {
    ops.push(`${hexToRgb(l.stroke)} RG ${n2(l.strokeWidth)} w ${n2(l.x1)} ${n2(ph - l.y1)} m ${n2(l.x2)} ${n2(ph - l.y2)} l S`);
  }
  for (const t of layout.texts) {
    const winAnsi = encodeWinAnsiHex(t.text);
    if (winAnsi) {
      hasFont = true;
      const fontName = t.weight >= 600 ? '/F0' : '/F1';
      // 粗略估算 WinAnsi 文本宽，保证居中/右对齐在纯矢量模式下准确
      const avgCharW = t.size * (t.weight >= 600 ? 0.56 : 0.52);
      const maxChars = Math.max(1, Math.floor(t.maxW / Math.max(1, avgCharW)));
      const clipped = t.text.length > maxChars ? `${t.text.slice(0, Math.max(1, maxChars - 1))}...` : t.text;
      const clippedHex = encodeWinAnsiHex(clipped) ?? winAnsi;
      const estW = Math.min(t.maxW, clipped.length * avgCharW);
      const tx = t.align === 'center' ? t.x - estW * 0.5 : t.align === 'right' ? t.x - estW : t.x;
      const ty = ph - t.y - t.size * 0.34;
      ops.push(`${hexToRgb(t.color)} rg BT ${fontName} ${n2(t.size)} Tf ${n2(tx)} ${n2(ty)} Td ${clippedHex} Tj ET`);
    } else {
      const img = rasterizeFrameTextToJpeg(t);
      if (img) {
        const name = `ImF${images.length}`;
        images.push({ name, data: img.data, width: img.width, height: img.height });
        const yPdf = ph - img.topPt - img.ptH;
        ops.push(`q ${n2(img.ptW)} 0 0 ${n2(img.ptH)} ${n2(img.leftPt)} ${n2(yPdf)} cm /${name} Do Q`);
      }
    }
  }
  ops.push('Q');
  return hasFont;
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
  const fontBoldObj = options.hasFont ? nextObj++ : null;
  const fontRegObj = options.hasFont ? nextObj++ : null;
  const images = options.images ?? [];
  const imageObjs = images.map((im) => ({ im, num: nextObj++ }));

  const resParts: string[] = [];
  if (fontBoldObj !== null && fontRegObj !== null) {
    resParts.push(`/Font << /F0 ${fontBoldObj} 0 R /F1 ${fontRegObj} 0 R >>`);
  }
  if (imageObjs.length) resParts.push(`/XObject << ${imageObjs.map((x) => `/${x.im.name} ${x.num} 0 R`).join(' ')} >>`);
  const resources = resParts.length ? `<< ${resParts.join(' ')} >>` : '<< >>';

  obj(1, '<< /Type /Catalog /Pages 2 0 R >>');
  obj(2, '<< /Type /Pages /Kids [3 0 R] /Count 1 >>');
  obj(3, `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${n2(pw)} ${n2(ph)}] /Resources ${resources} /Contents 4 0 R >>`);
  obj(4, `<< /Length ${stream.length} /Filter /FlateDecode >>\nstream\n`, stream, '\nendstream');
  obj(5, `<< /Title ${pdfText(title)} /Producer (ShibaLens) /Creator (ShibaLens) >>`);
  if (fontBoldObj !== null && fontRegObj !== null) {
    obj(fontBoldObj, '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>');
    obj(fontRegObj, '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>');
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

function resolveLineArtPlacement(art: LineArt, options?: LineArtPdfOptions) {
  const aspect = art.width / Math.max(1, art.height);
  const resolved = options?.page
    ? resolvePaperSize(options.page, aspect)
    : (() => {
        const legacy = pageFor(art.width, art.height);
        return {
          pw: legacy.pw,
          ph: legacy.ph,
          widthMm: legacy.pw / (72 / 25.4),
          heightMm: legacy.ph / (72 / 25.4),
          orientation: legacy.pw >= legacy.ph ? ('landscape' as const) : ('portrait' as const),
          marginPt: MARGIN,
        };
      })();
  const frameLayout = buildPdfFrameLayout(
    resolved.pw,
    resolved.ph,
    resolved.marginPt,
    options?.frame,
    options?.frameLabels ?? DEFAULT_FRAME_LABELS,
    options?.pageText ?? '1 / 1',
  );
  const rect = frameLayout.contentRect;
  const scale = Math.min(rect.w / Math.max(1, art.width), rect.h / Math.max(1, art.height));
  const ox = rect.x + (rect.w - art.width * scale) * 0.5;
  const oy = rect.y + (rect.h - art.height * scale) * 0.5;
  return { pw: resolved.pw, ph: resolved.ph, scale, ox, oy, frameLayout };
}

/** 矢量线稿 PDF（支持自定义纸张、统一/分层线宽、线条颜色、工程图框模板与专业尺寸标注） */
export function lineArtToPdf(art: LineArt, lineWidth: number, title: string, options?: LineArtPdfOptions): Blob {
  const lw = effectiveLineWidth(lineWidth, art.views.length);
  const { pw, ph, scale, ox, oy, frameLayout } = resolveLineArtPlacement(art, options);
  const X = (x: number) => n2(ox + x * scale);
  const Y = (y: number) => n2(ph - (oy + y * scale));
  const lineCfg = options?.line;
  const showDims = options?.showDimensions ?? lineCfg?.showDimensions ?? true;

  const ops: string[] = [];
  const images: PdfImageResource[] = [];
  let hasFont = false;

  // 先画工程图框背景与边框，再画模型矢量线稿，确保图层清晰
  if (appendFrameToPdfOps(ops, images, frameLayout, ph)) hasFont = true;

  ops.push('1 J 1 j');
  const byKind = [...art.views.flatMap((v) => v.paths.map((p) => ({ p, v })))].sort(
    (a, b) => DRAW_ORDER.indexOf(a.p.kind) - DRAW_ORDER.indexOf(b.p.kind),
  );
  let current = '';
  for (const { p, v } of byKind) {
    if (lineCfg && p.kind === 'tangent' && !lineCfg.tangentEdges) continue;
    const stroke = lineCfg
      ? resolvePdfStroke(p.kind, lineCfg, art.views.length)
      : (() => {
          const s = strokeStyle(p.kind, lw);
          return { widthPt: Math.max(0.08, s.width * scale), opacity: s.opacity };
        })();
    // 图纸原生彩色线优先保留自身色；三维线稿使用用户选定线条颜色
    const color = p.kind === 'line' && p.color ? p.color : (lineCfg?.color ?? p.color ?? INK);
    const rgb = stroke.opacity < 1 ? mixWithWhite(color, stroke.opacity) : hexToRgb(color);
    const state = `${rgb} RG ${n2(Math.max(0.08, stroke.widthPt))} w`;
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
  if (showDims) {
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
  }

  return writePdf(pw, ph, ops.join('\n'), title, { images, hasFont });
}

/** 生成与 lineArtToPdf 1:1 完全一致的页面级矢量 SVG（用于 PDF 导出前实时缩放预览） */
export function lineArtToPreviewSvg(art: LineArt, lineWidth: number, options?: LineArtPdfOptions): { svg: string; pw: number; ph: number } {
  const lw = effectiveLineWidth(lineWidth, art.views.length);
  const { pw, ph, scale, ox, oy, frameLayout } = resolveLineArtPlacement(art, options);
  const lineCfg = options?.line;
  const showDims = options?.showDimensions ?? lineCfg?.showDimensions ?? true;

  const X = (x: number) => n2(ox + x * scale);
  const Y = (y: number) => n2(oy + y * scale);

  const groups = new Map<string, { kind: (typeof DRAW_ORDER)[number]; color: string; widthPt: number; opacity: number; d: string[] }>();
  for (const view of art.views) {
    for (const p of view.paths) {
      if (lineCfg && p.kind === 'tangent' && !lineCfg.tangentEdges) continue;
      const pts = p.points;
      if (pts.length < 4) continue;
      const stroke = lineCfg
        ? resolvePdfStroke(p.kind, lineCfg, art.views.length)
        : (() => {
            const s = strokeStyle(p.kind, lw);
            return { widthPt: Math.max(0.08, s.width * scale), opacity: s.opacity };
          })();
      const color = p.kind === 'line' && p.color ? p.color : (lineCfg?.color ?? p.color ?? INK);
      const key = `${p.kind}|${color}|${n2(stroke.widthPt)}|${n2(stroke.opacity)}`;
      let g = groups.get(key);
      if (!g) {
        g = { kind: p.kind, color, widthPt: stroke.widthPt, opacity: stroke.opacity, d: [] };
        groups.set(key, g);
      }
      const closed = pts.length >= 8 && Math.hypot(pts[0] - pts[pts.length - 2], pts[1] - pts[pts.length - 1]) < 0.02;
      const end = closed ? pts.length - 2 : pts.length;
      let d = `M${X(pts[0] + view.x)} ${Y(pts[1] + view.y)}`;
      for (let i = 2; i < end; i += 2) d += `L${X(pts[i] + view.x)} ${Y(pts[i + 1] + view.y)}`;
      if (closed) d += 'Z';
      g.d.push(d);
    }
  }

  const pathsBody = [...groups.values()]
    .sort((a, b) => DRAW_ORDER.indexOf(a.kind) - DRAW_ORDER.indexOf(b.kind))
    .map((g) => {
      const opacity = g.opacity < 1 ? ` stroke-opacity="${n2(g.opacity)}"` : '';
      return `    <path data-kind="${g.kind}" stroke="${g.color}" stroke-width="${n2(Math.max(0.08, g.widthPt))}"${opacity} d="${g.d.join('')}"/>`;
    })
    .join('\n');

  const dimItems: string[] = [];
  if (showDims) {
    for (const v of art.views) {
      if (!v.dimensions?.length) continue;
      for (const dim of v.dimensions) {
        if (dim.pending) continue;
        const parts: string[] = [`    <g data-dim-id="${escXml(dim.id)}">`];
        for (const seg of dim.segments) {
          const isExt = seg.kind === 'extension' || seg.kind === 'centermark';
          const sw = Math.max(0.25, (isExt ? Math.max(0.75, dim.lineWidth * 0.78) : dim.lineWidth) * scale);
          const op = isExt ? ' stroke-opacity="0.76"' : '';
          const dash = seg.dashed ? ` stroke-dasharray="${n2(3.5 * scale)} ${n2(3 * scale)}"` : '';
          parts.push(
            `      <line x1="${X(seg.x1 + v.x)}" y1="${Y(seg.y1 + v.y)}" x2="${X(seg.x2 + v.x)}" y2="${Y(seg.y2 + v.y)}" stroke="${dim.color}" stroke-width="${n2(sw)}"${op}${dash} stroke-linecap="round"/>`,
          );
        }
        for (const term of dim.terminators) {
          const geom = terminatorGeometry(term);
          if (geom.kind === 'polygon') {
            const pts = geom.points.map(([px, py]) => `${X(px + v.x)},${Y(py + v.y)}`).join(' ');
            parts.push(`      <polygon points="${pts}" fill="${dim.color}"/>`);
          } else if (geom.kind === 'polyline') {
            const pts = geom.points.map(([px, py]) => `${X(px + v.x)},${Y(py + v.y)}`).join(' ');
            parts.push(
              `      <polyline points="${pts}" fill="none" stroke="${dim.color}" stroke-width="${n2(Math.max(0.3, dim.lineWidth * 1.15 * scale))}" stroke-linecap="round" stroke-linejoin="round"/>`,
            );
          } else if (geom.kind === 'line') {
            parts.push(
              `      <line x1="${X(geom.x1 + v.x)}" y1="${Y(geom.y1 + v.y)}" x2="${X(geom.x2 + v.x)}" y2="${Y(geom.y2 + v.y)}" stroke="${dim.color}" stroke-width="${n2(Math.max(0.35, dim.lineWidth * 1.85 * scale))}" stroke-linecap="round"/>`,
            );
          } else {
            parts.push(
              `      <circle cx="${X(geom.cx + v.x)}" cy="${Y(geom.cy + v.y)}" r="${n2(geom.r * scale)}" fill="${dim.color}"/>`,
            );
          }
        }
        const l = dim.label;
        const deg = (l.angle * 180) / Math.PI;
        const tf =
          Math.abs(deg) > 0.05
            ? `translate(${X(l.x + v.x)} ${Y(l.y + v.y)}) rotate(${n2(deg)})`
            : `translate(${X(l.x + v.x)} ${Y(l.y + v.y)})`;
        parts.push(`      <g transform="${tf}">`);
        if (l.placement === 'badge') {
          const bw = l.boxW * scale;
          const bh = l.boxH * scale;
          parts.push(
            `        <rect x="${n2(-bw * 0.5)}" y="${n2(-bh * 0.5)}" width="${n2(bw)}" height="${n2(bh)}" rx="${n2(4 * scale)}" fill="${dim.badgeFill}" stroke="${dim.badgeBorder}" stroke-width="${n2(Math.max(0.3, scale))}"/>`,
          );
        }
        const fill = l.placement === 'badge' ? dim.badgeText : dim.color;
        parts.push(
          `        <text x="0" y="0" text-anchor="middle" dominant-baseline="central" fill="${fill}" font-size="${n2(Math.max(4, l.fontSize * scale))}" font-weight="600" font-family="${escXml(DIM_FONT_FAMILY)}">${escXml(l.text)}</text>`,
        );
        parts.push('      </g>');
        parts.push('    </g>');
        dimItems.push(parts.join('\n'));
      }
    }
  }

  const frameSvg = renderPdfFrameSvg(frameLayout);
  const dimLayer = dimItems.length ? ['  <g data-layer="dimensions">', ...dimItems, '  </g>'].join('\n') : '';
  const svg = [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${n2(pw)} ${n2(ph)}" width="${n2(pw)}" height="${n2(ph)}">`,
    `  <rect x="0" y="0" width="${n2(pw)}" height="${n2(ph)}" fill="#ffffff"/>`,
    frameSvg,
    `  <g data-layer="lineart" fill="none" stroke-linecap="round" stroke-linejoin="round">`,
    pathsBody,
    '  </g>',
    dimLayer,
    '</svg>',
  ]
    .filter(Boolean)
    .join('\n');

  return { svg, pw, ph };
}

export type PdfPageMode = 'auto' | 'a4-portrait' | 'a4-landscape' | 'fit';

export interface ImagePdfOptions {
  pageMode?: PdfPageMode;
  margin?: number;
  page?: PdfPageSpec;
  frame?: PdfFrameConfig;
  frameLabels?: PdfFrameLabels;
  pageText?: string;
}

/** 图片 PDF（着色、渲染或框选排版出图，支持自定义纸张尺寸与工程图框模板） */
export async function imageToPdf(
  jpeg: Blob,
  title: string,
  options: ImagePdfOptions = {},
): Promise<Blob> {
  const bitmap = await createImageBitmap(jpeg);
  const width = bitmap.width;
  const height = bitmap.height;
  bitmap.close();

  let pw: number;
  let ph: number;
  let scale: number;
  let ox: number;
  let oy: number;
  let frameLayout: PdfFrameLayout | null = null;

  if (options.page) {
    const resolved = resolvePaperSize(options.page, width / Math.max(1, height));
    pw = resolved.pw;
    ph = resolved.ph;
    frameLayout = buildPdfFrameLayout(
      pw,
      ph,
      resolved.marginPt,
      options.frame,
      options.frameLabels ?? DEFAULT_FRAME_LABELS,
      options.pageText ?? '1 / 1',
    );
    const rect = frameLayout.contentRect;
    scale = Math.min(rect.w / Math.max(1, width), rect.h / Math.max(1, height));
    ox = rect.x + (rect.w - width * scale) * 0.5;
    oy = rect.y + (rect.h - height * scale) * 0.5;
  } else {
    const mode = options.pageMode ?? 'auto';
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
  }

  const w = width * scale;
  const h = height * scale;
  const ops: string[] = [];
  const images: PdfImageResource[] = [{ name: 'Im0', data: new Uint8Array(await jpeg.arrayBuffer()), width, height }];
  ops.push(`q ${n2(w)} 0 0 ${n2(h)} ${n2(ox)} ${n2(ph - oy - h)} cm /Im0 Do Q`);
  let hasFont = false;
  if (frameLayout) {
    if (appendFrameToPdfOps(ops, images, frameLayout, ph)) hasFont = true;
  }
  return writePdf(pw, ph, ops.join('\n'), title, { images, hasFont });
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
