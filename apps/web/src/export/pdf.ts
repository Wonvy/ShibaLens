/**
 * 轻量矢量 PDF 生成器（不依赖第三方库）：
 * - 支持自定义纸张尺寸（A4 / A3 / A2 / A5 / B4 / B5 / Letter / 自定义 mm）、横竖方向、页边距
 * - 线稿：纯矢量路径，支持统一线宽 / 外粗内细、自由调色与相切边控制，在 Illustrator / Acrobat 中无损编辑
 * - 支持可选工程图框模板（公司名、产品信息、版本号、图号、制图、日期、备注）
 * - 其他显示模式：高清图像嵌入（同样支持纸张尺寸与工程图框模板）
 */
import { zlibSync } from 'fflate';
import { computeCalloutTextLayout, DIM_FONT_FAMILY, terminatorGeometry, type LineArt, type ProjectedCallout2D } from '@shibalens/core';
import { DRAW_ORDER, effectiveLineWidth, INK, strokeStyle } from './lineStyle';
import {
  buildPdfFrameLayout,
  PDF_FONT_FAMILY,
  renderPdfFrameSvg,
  resolvePaperSize,
  resolvePdfStroke,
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

export interface PdfPartLabelItem {
  /** 归一化视口坐标（0..1，左上角原点） */
  x: number;
  y: number;
  title: string;
  detail?: string;
}

export interface LineArtPdfOptions {
  page?: PdfPageSpec;
  line?: PdfLineConfig;
  frame?: PdfFrameConfig;
  frameLabels?: PdfFrameLabels;
  pageText?: string;
  showDimensions?: boolean;
  showCallouts?: boolean;
  showTrails?: boolean;
  /** 可选零件标注（平铺模式下在每个零件下方叠加编号 / 名称 / 尺寸 / 数量） */
  partLabels?: PdfPartLabelItem[];
}

export interface CompiledPdfPage {
  pw: number;
  ph: number;
  content: string;
  images?: PdfImageResource[];
  hasFont?: boolean;
  hasCjkFont?: boolean;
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

/** 转为 UniGB-UTF16-H 预定义 CMap 使用的原始 UTF-16BE 十六进制字符串（无 BOM） */
function encodeUtf16BeHex(text: string): string {
  let hex = '';
  for (let i = 0; i < text.length; i++) {
    hex += text.charCodeAt(i).toString(16).padStart(4, '0').toUpperCase();
  }
  return `<${hex}>`;
}

/** Adobe-GB1 CID 1..95（对应 ASCII 0x20..0x7E）的真实微软雅黑字宽（千分 em），用于精确排版与 Illustrator 矢量导入 */
const CJK_ASCII_WIDTHS_REG = [
  296, 313, 436, 638, 586, 890, 870, 256, 334, 334, 455, 742, 241, 433, 241, 427,
  586, 586, 586, 586, 586, 586, 586, 586, 586, 586, 241, 241, 742, 742, 742, 483,
  1031, 704, 627, 669, 762, 550, 531, 744, 773, 294, 396, 635, 513, 977, 813, 815,
  612, 815, 653, 577, 573, 747, 676, 1018, 645, 604, 620, 334, 416, 334, 742, 448,
  295, 553, 639, 501, 640, 567, 347, 640, 616, 266, 267, 544, 266, 937, 616, 636,
  639, 640, 382, 463, 373, 616, 525, 790, 507, 529, 492, 334, 269, 334, 742,
];

const CJK_ASCII_WIDTHS_BOLD = [
  298, 349, 521, 640, 617, 931, 911, 308, 390, 390, 487, 761, 286, 437, 286, 473,
  617, 617, 617, 617, 617, 617, 617, 617, 617, 617, 286, 286, 761, 761, 761, 474,
  1030, 752, 684, 673, 792, 572, 558, 765, 821, 335, 470, 693, 547, 1028, 848, 818,
  657, 818, 698, 602, 625, 776, 715, 1076, 700, 648, 650, 390, 464, 390, 761, 448,
  333, 578, 666, 517, 665, 582, 405, 665, 646, 296, 302, 596, 296, 982, 648, 657,
  666, 665, 424, 494, 414, 648, 577, 852, 585, 574, 514, 390, 341, 390, 761,
];

interface PdfFontUsage {
  latin: boolean;
  cjk: boolean;
}

function cjkBaseFonts(): { bold: string; regular: string } {
  const ua = typeof navigator !== 'undefined' ? navigator.userAgent : '';
  if (/Mac/i.test(ua)) return { bold: 'PingFangSC-Semibold', regular: 'PingFangSC-Regular' };
  return { bold: 'MicrosoftYaHei-Bold', regular: 'MicrosoftYaHei' };
}

function measurePdfTextWidthPt(text: string, fontSize: number, bold: boolean, useCjk: boolean): number {
  const table = bold ? CJK_ASCII_WIDTHS_BOLD : CJK_ASCII_WIDTHS_REG;
  let w = 0;
  for (const ch of text) {
    const cp = ch.codePointAt(0) ?? 0x20;
    if (cp >= 0x20 && cp <= 0x7e) {
      w += (table[cp - 0x20] / 1000) * fontSize;
    } else if (useCjk || cp > 0xff) {
      w += fontSize;
    } else {
      w += fontSize * (bold ? 0.58 : 0.54);
    }
  }
  return w;
}

function clipPdfTextToWidth(text: string, maxW: number, fontSize: number, bold: boolean, useCjk: boolean): string {
  if (measurePdfTextWidthPt(text, fontSize, bold, useCjk) <= maxW) return text;
  const ellipsis = '...';
  const ellW = measurePdfTextWidthPt(ellipsis, fontSize, bold, useCjk);
  const chars = [...text];
  let out = '';
  let acc = 0;
  for (const ch of chars) {
    const cw = measurePdfTextWidthPt(ch, fontSize, bold, useCjk);
    if (acc + cw + ellW > maxW && out.length > 0) break;
    out += ch;
    acc += cw;
  }
  return `${out}${ellipsis}`;
}

/** 统一输出纯矢量 PDF 文本（英文/拉丁走 Helvetica，含中文走 Type0 UniGB-UTF16-H 矢量字体，零图片栅格化） */
function encodePdfVectorRun(
  text: string,
  fontSize: number,
  bold: boolean,
  usage: PdfFontUsage,
  preferCjk = false,
): { font: string; hex: string; width: number } {
  if (!preferCjk) {
    const winAnsi = encodeWinAnsiHex(text);
    if (winAnsi) {
      usage.latin = true;
      return {
        font: bold ? '/F0' : '/F1',
        hex: winAnsi,
        width: measurePdfTextWidthPt(text, fontSize, bold, false),
      };
    }
  }
  usage.cjk = true;
  return {
    font: bold ? '/FC0' : '/FC1',
    hex: encodeUtf16BeHex(text),
    width: measurePdfTextWidthPt(text, fontSize, bold, true),
  };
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

interface PlacedPartLabel {
  boxX: number;
  boxY: number;
  boxW: number;
  boxH: number;
  title: string;
  detail?: string;
  titleSize: number;
  detailSize: number;
}

function estimateLabelWidthPt(text: string, fontSize: number, bold: boolean): number {
  let w = 0;
  for (const ch of text) {
    const cp = ch.codePointAt(0) ?? 0x20;
    w += cp > 0xff ? fontSize * 0.96 : fontSize * (bold ? 0.58 : 0.53);
  }
  return w;
}

function layoutPartLabels(
  labels: PdfPartLabelItem[],
  ox: number,
  oy: number,
  drawW: number,
  drawH: number,
  bounds: { x: number; y: number; w: number; h: number },
): PlacedPartLabel[] {
  if (!labels.length) return [];
  const scaleFactor = Math.max(0.75, Math.min(1.15, Math.min(bounds.w, bounds.h) / 560));
  const titleSize = 7.2 * scaleFactor;
  const detailSize = 5.8 * scaleFactor;
  const padX = 4.5 * scaleFactor;
  const padY = 2.4 * scaleFactor;
  const lineGap = 1.8 * scaleFactor;
  const maxW = Math.min(140 * scaleFactor, bounds.w * 0.28);

  const placed: PlacedPartLabel[] = [];
  for (const item of labels) {
    if (!item.title.trim()) continue;
    const cx = ox + item.x * drawW;
    const ty = oy + item.y * drawH;
    if (cx < bounds.x - 10 || cx > bounds.x + bounds.w + 10 || ty < bounds.y - 10 || ty > bounds.y + bounds.h + 10) continue;

    const tw1 = Math.min(maxW, estimateLabelWidthPt(item.title, titleSize, true));
    const tw2 = item.detail ? Math.min(maxW, estimateLabelWidthPt(item.detail, detailSize, false)) : 0;
    const boxW = Math.max(tw1, tw2) + padX * 2;
    const boxH = item.detail ? titleSize + detailSize + lineGap + padY * 2 : titleSize + padY * 2;

    const boxX = Math.max(bounds.x + 2, Math.min(bounds.x + bounds.w - boxW - 2, cx - boxW * 0.5));
    const boxY = Math.max(bounds.y + 2, Math.min(bounds.y + bounds.h - boxH - 2, ty));

    const overlaps = placed.some(
      (p) => boxX < p.boxX + p.boxW + 2 && boxX + boxW + 2 > p.boxX && boxY < p.boxY + p.boxH + 1.5 && boxY + boxH + 1.5 > p.boxY,
    );
    if (overlaps) continue;
    placed.push({ boxX, boxY, boxW, boxH, title: item.title, detail: item.detail, titleSize, detailSize });
  }
  return placed;
}

/** 零件标注 SVG 图层（供矢量/栅格 PDF 实时预览与导出保持 1:1 一致） */
export function renderPartLabelsSvg(
  labels: PdfPartLabelItem[],
  ox: number,
  oy: number,
  drawW: number,
  drawH: number,
  bounds: { x: number; y: number; w: number; h: number },
): string {
  const placed = layoutPartLabels(labels, ox, oy, drawW, drawH, bounds);
  if (!placed.length) return '';
  const items = placed.map((p) => {
    const cx = p.boxX + p.boxW * 0.5;
    const r = 3;
    const lines: string[] = [
      `    <g>`,
      `      <rect x="${n2(p.boxX)}" y="${n2(p.boxY)}" width="${n2(p.boxW)}" height="${n2(p.boxH)}" rx="${r}" fill="#ffffff" fill-opacity="0.86"/>`,
    ];
    if (p.detail) {
      const y1 = p.boxY + p.boxH * 0.34;
      const y2 = p.boxY + p.boxH * 0.74;
      lines.push(
        `      <text x="${n2(cx)}" y="${n2(y1)}" text-anchor="middle" dominant-baseline="central" fill="#0f172a" font-size="${n2(p.titleSize)}" font-weight="600" font-family="${escXml(PDF_FONT_FAMILY)}">${escXml(p.title)}</text>`,
        `      <text x="${n2(cx)}" y="${n2(y2)}" text-anchor="middle" dominant-baseline="central" fill="#475569" font-size="${n2(p.detailSize)}" font-weight="400" font-family="${escXml(PDF_FONT_FAMILY)}">${escXml(p.detail)}</text>`,
      );
    } else {
      const y1 = p.boxY + p.boxH * 0.52;
      lines.push(
        `      <text x="${n2(cx)}" y="${n2(y1)}" text-anchor="middle" dominant-baseline="central" fill="#0f172a" font-size="${n2(p.titleSize)}" font-weight="600" font-family="${escXml(PDF_FONT_FAMILY)}">${escXml(p.title)}</text>`,
      );
    }
    lines.push('    </g>');
    return lines.join('\n');
  });
  return ['  <g data-layer="part-labels">', ...items, '  </g>'].join('\n');
}

function appendPartLabelsToPdfOps(
  ops: string[],
  labels: PdfPartLabelItem[] | undefined,
  ox: number,
  oy: number,
  drawW: number,
  drawH: number,
  ph: number,
  bounds: { x: number; y: number; w: number; h: number },
  usage: PdfFontUsage,
): void {
  if (!labels?.length) return;
  const placed = layoutPartLabels(labels, ox, oy, drawW, drawH, bounds);
  if (!placed.length) return;
  // 若任意标注含中文，则整组标注统一走 CJK 矢量字体，确保名称与尺寸行在 Illustrator 里字体风格一致
  const anyCjk = placed.some((p) => !encodeWinAnsiHex(p.title) || (p.detail ? !encodeWinAnsiHex(p.detail) : false));
  for (const p of placed) {
    const cx = p.boxX + p.boxW * 0.5;
    const r1 = encodePdfVectorRun(p.title, p.titleSize, true, usage, anyCjk);
    if (p.detail) {
      const r2 = encodePdfVectorRun(p.detail, p.detailSize, false, usage, anyCjk);
      ops.push(
        `0.06 0.09 0.16 rg BT ${r1.font} ${n2(p.titleSize)} Tf ${n2(cx - r1.width * 0.5)} ${n2(ph - (p.boxY + p.boxH * 0.34) - p.titleSize * 0.34)} Td ${r1.hex} Tj ET`,
      );
      ops.push(
        `0.28 0.33 0.41 rg BT ${r2.font} ${n2(p.detailSize)} Tf ${n2(cx - r2.width * 0.5)} ${n2(ph - (p.boxY + p.boxH * 0.74) - p.detailSize * 0.34)} Td ${r2.hex} Tj ET`,
      );
    } else {
      ops.push(
        `0.06 0.09 0.16 rg BT ${r1.font} ${n2(p.titleSize)} Tf ${n2(cx - r1.width * 0.5)} ${n2(ph - (p.boxY + p.boxH * 0.52) - p.titleSize * 0.34)} Td ${r1.hex} Tj ET`,
      );
    }
  }
}

/** 把工程图框模板（矩形、线、纯矢量中英文文字）写入 PDF 内容流 */
function appendFrameToPdfOps(
  ops: string[],
  layout: PdfFrameLayout,
  ph: number,
  usage: PdfFontUsage,
): void {
  if (!layout.rects.length && !layout.lines.length && !layout.texts.length) return;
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
    const bold = t.weight >= 600;
    const useCjk = !encodeWinAnsiHex(t.text);
    const clipped = clipPdfTextToWidth(t.text, t.maxW, t.size, bold, useCjk);
    const run = encodePdfVectorRun(clipped, t.size, bold, usage, useCjk);
    const tx = t.align === 'center' ? t.x - run.width * 0.5 : t.align === 'right' ? t.x - run.width : t.x;
    const ty = ph - t.y - t.size * 0.34;
    ops.push(`${hexToRgb(t.color)} rg BT ${run.font} ${n2(t.size)} Tf ${n2(tx)} ${n2(ty)} Td ${run.hex} Tj ET`);
  }
  ops.push('Q');
}

/** 将三维引线标注与零件编号写入纯矢量 PDF 内容流（100% 矢量引线、圆角框与中英文矢量字体） */
function appendCalloutsToPdfOps(
  ops: string[],
  callouts: ProjectedCallout2D[],
  vx: number,
  vy: number,
  ox: number,
  oy: number,
  scale: number,
  ph: number,
  usage: PdfFontUsage,
): void {
  const X = (x: number) => n2(ox + (x + vx) * scale);
  const Y = (y: number) => n2(ph - (oy + (y + vy) * scale));
  const Xn = (x: number) => ox + (x + vx) * scale;
  const Yn = (y: number) => ph - (oy + (y + vy) * scale);

  for (const cal of callouts) {
    if (cal.pending) continue;
    const strokeRgb = hexToRgb(cal.color);
    ops.push('q 1 J 1 j [] 0 d');

    for (const seg of cal.segments) {
      ops.push(`${strokeRgb} RG ${n2(Math.max(0.3, cal.lineWidth * scale))} w`);
      ops.push(`${X(seg.x1)} ${Y(seg.y1)} m ${X(seg.x2)} ${Y(seg.y2)} l S`);
    }

    if (cal.terminator) {
      const t = cal.terminator;
      if (t.kind === 'dot') {
        const cx = Xn(t.x);
        const cy = Yn(t.y);
        const r = t.size * scale;
        const k = r * 0.55228475;
        ops.push(`${strokeRgb} rg`);
        ops.push(
          `${n2(cx + r)} ${n2(cy)} m ` +
            `${n2(cx + r)} ${n2(cy + k)} ${n2(cx + k)} ${n2(cy + r)} ${n2(cx)} ${n2(cy + r)} c ` +
            `${n2(cx - k)} ${n2(cy + r)} ${n2(cx - r)} ${n2(cy + k)} ${n2(cx - r)} ${n2(cy)} c ` +
            `${n2(cx - r)} ${n2(cy - k)} ${n2(cx - k)} ${n2(cy - r)} ${n2(cx)} ${n2(cy - r)} c ` +
            `${n2(cx + k)} ${n2(cy - r)} ${n2(cx + r)} ${n2(cy - k)} ${n2(cx + r)} ${n2(cy)} c f`,
        );
      } else {
        const bx = t.x - t.dx * t.size;
        const by = t.y - t.dy * t.size;
        const nx = -t.dy;
        const ny = t.dx;
        const hw = t.size * 0.36;
        ops.push(`${strokeRgb} rg`);
        ops.push(
          `${X(t.x)} ${Y(t.y)} m ${X(bx + nx * hw)} ${Y(by + ny * hw)} l ${X(bx - nx * hw)} ${Y(by - ny * hw)} l f`,
        );
      }
    }

    const layout = computeCalloutTextLayout(cal, 1);
    if (layout.showBoxBg) {
      const bw = cal.box.w * scale;
      const bh = cal.box.h * scale;
      const bx = Xn(cal.box.cx - cal.box.w * 0.5);
      const byBottom = Yn(cal.box.cy + cal.box.h * 0.5);
      const rad = cal.box.radius * scale;
      ops.push('1 1 1 rg');
      if (layout.showBoxBorder) {
        const bCol = cal.borderColor.startsWith('#') ? hexToRgb(cal.borderColor) : mixWithWhite('#1a1f29', 0.32);
        ops.push(`${bCol} RG ${n2(Math.max(0.35, 0.9 * scale))} w`);
        ops.push(`${pdfRoundedRectPath(bx, byBottom, bw, bh, rad)} B`);
      } else {
        ops.push(`${pdfRoundedRectPath(bx, byBottom, bw, bh, rad)} f`);
      }
    }

    if (layout.codePill) {
      const cp = layout.codePill;
      const pw2 = cp.w * scale;
      const ph2 = cp.h * scale;
      const px = Xn(cp.x);
      const pyBottom = Yn(cp.y + cp.h);
      ops.push(`${hexToRgb(cal.codeBg)} rg ${pdfRoundedRectPath(px, pyBottom, pw2, ph2, Math.min(4, cp.h * 0.35) * scale)} f`);
      const fs = Math.max(4, cp.fontSize * scale);
      const run = encodePdfVectorRun(cp.text, fs, true, usage);
      const tx = Xn(cp.x + cp.w * 0.5) - run.width * 0.5;
      const ty = Yn(cp.y + cp.h * 0.52) - fs * 0.34;
      ops.push(`${hexToRgb(cal.codeFg)} rg BT ${run.font} ${n2(fs)} Tf ${n2(tx)} ${n2(ty)} Td ${run.hex} Tj ET`);
    }

    const textHex = cal.textColor.startsWith('#') ? cal.textColor : '#0f172a';
    const subHex = cal.subTextColor.startsWith('#') ? cal.subTextColor : '#475569';
    for (const t of layout.titles) {
      const fs = Math.max(4, t.fontSize * scale);
      const useCjk = !encodeWinAnsiHex(t.text);
      const run = encodePdfVectorRun(t.text, fs, true, usage, useCjk);
      const tx = t.align === 'center' ? Xn(t.x) - run.width * 0.5 : Xn(t.x);
      const ty = Yn(t.y) - fs * 0.34;
      ops.push(`${hexToRgb(textHex)} rg BT ${run.font} ${n2(fs)} Tf ${n2(tx)} ${n2(ty)} Td ${run.hex} Tj ET`);
    }

    for (const d of layout.details) {
      const fs = Math.max(3.8, d.fontSize * scale);
      const useCjk = !encodeWinAnsiHex(d.text);
      const run = encodePdfVectorRun(d.text, fs, false, usage, useCjk);
      const tx = Xn(d.x);
      const ty = Yn(d.y) - fs * 0.34;
      ops.push(`${hexToRgb(subHex)} rg BT ${run.font} ${n2(fs)} Tf ${n2(tx)} ${n2(ty)} Td ${run.hex} Tj ET`);
    }

    ops.push('Q');
  }
}

/**
 * 零依赖多页混合 PDF 编译器：
 * 支持在同一份 PDF 文件中任意混排「纯矢量线稿页 + 矢量中文字体」、「高清渲染图像页 + 矢量图框」与「BOM 零件清单页」，
 * 所有页面共享同一组英文字体与 Adobe-GB1 CJK 字体字典，体积极小且 100% 无损矢量。
 */
export function writeMultiPagePdf(pages: CompiledPdfPage[], title: string): Blob {
  if (!pages.length) {
    return writeMultiPagePdf([{ pw: A4.long, ph: A4.short, content: '' }], title);
  }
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

  const anyFont = pages.some((p) => p.hasFont);
  const anyCjk = pages.some((p) => p.hasCjkFont);

  // 预分配全部对象编号：1 Catalog, 2 Pages, 3 Info, 随后是共享字体对象，最后是每一页的 Page / Contents / Images
  let nextObj = 4;
  const fontBoldObj = anyFont ? nextObj++ : null;
  const fontRegObj = anyFont ? nextObj++ : null;
  const cjkBoldObjs = anyCjk ? { type0: nextObj++, cid: nextObj++, desc: nextObj++ } : null;
  const cjkRegObjs = anyCjk ? { type0: nextObj++, cid: nextObj++, desc: nextObj++ } : null;

  const pageAlloc = pages.map((p) => {
    const pageNum = nextObj++;
    const contentNum = nextObj++;
    const imgs = (p.images ?? []).map((im) => ({ im, num: nextObj++ }));
    return { p, pageNum, contentNum, imgs, stream: zlibSync(enc.encode(p.content)) };
  });

  const fontEntries: string[] = [];
  if (fontBoldObj !== null && fontRegObj !== null) {
    fontEntries.push(`/F0 ${fontBoldObj} 0 R /F1 ${fontRegObj} 0 R`);
  }
  if (cjkBoldObjs && cjkRegObjs) {
    fontEntries.push(`/FC0 ${cjkBoldObjs.type0} 0 R /FC1 ${cjkRegObjs.type0} 0 R`);
  }

  obj(1, '<< /Type /Catalog /Pages 2 0 R >>');
  obj(2, `<< /Type /Pages /Kids [${pageAlloc.map((a) => `${a.pageNum} 0 R`).join(' ')}] /Count ${pageAlloc.length} >>`);
  obj(3, `<< /Title ${pdfText(title)} /Producer (ShibaLens) /Creator (ShibaLens) >>`);

  if (fontBoldObj !== null && fontRegObj !== null) {
    obj(fontBoldObj, '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>');
    obj(fontRegObj, '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>');
  }
  if (cjkBoldObjs && cjkRegObjs) {
    const names = cjkBaseFonts();
    const writeCjkFont = (ids: { type0: number; cid: number; desc: number }, baseName: string, widths: number[], stemV: number) => {
      obj(
        ids.type0,
        `<< /Type /Font /Subtype /Type0 /BaseFont /${baseName} /Encoding /UniGB-UTF16-H /DescendantFonts [${ids.cid} 0 R] >>`,
      );
      obj(
        ids.cid,
        `<< /Type /Font /Subtype /CIDFontType2 /BaseFont /${baseName} /CIDSystemInfo << /Registry (Adobe) /Ordering (GB1) /Supplement 4 >> /FontDescriptor ${ids.desc} 0 R /DW 1000 /W [1 [${widths.join(' ')}]] >>`,
      );
      obj(
        ids.desc,
        `<< /Type /FontDescriptor /FontName /${baseName} /Flags 32 /FontBBox [-158 -255 1270 1036] /ItalicAngle 0 /Ascent 1058 /Descent -262 /CapHeight 756 /StemV ${stemV} >>`,
      );
    };
    writeCjkFont(cjkBoldObjs, names.bold, CJK_ASCII_WIDTHS_BOLD, 120);
    writeCjkFont(cjkRegObjs, names.regular, CJK_ASCII_WIDTHS_REG, 80);
  }

  for (const a of pageAlloc) {
    const resParts: string[] = [];
    if ((a.p.hasFont || a.p.hasCjkFont) && fontEntries.length) {
      resParts.push(`/Font << ${fontEntries.join(' ')} >>`);
    }
    if (a.imgs.length) {
      resParts.push(`/XObject << ${a.imgs.map((x) => `/${x.im.name} ${x.num} 0 R`).join(' ')} >>`);
    }
    const resources = resParts.length ? `<< ${resParts.join(' ')} >>` : '<< >>';

    obj(
      a.pageNum,
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${n2(a.p.pw)} ${n2(a.p.ph)}] /Resources ${resources} /Contents ${a.contentNum} 0 R >>`,
    );
    obj(a.contentNum, `<< /Length ${a.stream.length} /Filter /FlateDecode >>\nstream\n`, a.stream, '\nendstream');
    for (const { im, num: id } of a.imgs) {
      obj(
        id,
        `<< /Type /XObject /Subtype /Image /Width ${im.width} /Height ${im.height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${im.data.length} >>\nstream\n`,
        im.data,
        '\nendstream',
      );
    }
  }

  const count = nextObj;
  const xref = offset;
  push(`xref\n0 ${count}\n0000000000 65535 f \n`);
  for (let i = 1; i < count; i++) push(`${String(offsets[i]).padStart(10, '0')} 00000 n \n`);
  push(`trailer\n<< /Size ${count} /Root 1 0 R /Info 3 0 R >>\nstartxref\n${xref}\n%%EOF\n`);
  return new Blob(chunks as BlobPart[], { type: 'application/pdf' });
}

export function writePdf(
  pw: number,
  ph: number,
  content: string,
  title: string,
  options: { images?: PdfImageResource[]; hasFont?: boolean; hasCjkFont?: boolean } = {},
): Blob {
  return writeMultiPagePdf(
    [
      {
        pw,
        ph,
        content,
        images: options.images,
        hasFont: options.hasFont,
        hasCjkFont: options.hasCjkFont,
      },
    ],
    title,
  );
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

/** 编译单页矢量线稿为可混排 PDF 页面描述符 */
export function compileLineArtPdfPage(art: LineArt, lineWidth: number, options?: LineArtPdfOptions): CompiledPdfPage {
  const lw = effectiveLineWidth(lineWidth, art.views.length);
  const { pw, ph, scale, ox, oy, frameLayout } = resolveLineArtPlacement(art, options);
  const X = (x: number) => n2(ox + x * scale);
  const Y = (y: number) => n2(ph - (oy + y * scale));
  const lineCfg = options?.line;
  const showDims = options?.showDimensions ?? lineCfg?.showDimensions ?? true;
  const showCallouts = options?.showCallouts ?? true;
  const showTrails = options?.showTrails ?? true;

  const ops: string[] = [];
  const images: PdfImageResource[] = [];
  const fontUsage: PdfFontUsage = { latin: false, cjk: false };

  // 先画工程图框背景与边框，再画模型矢量线稿，确保图层清晰
  appendFrameToPdfOps(ops, frameLayout, ph, fontUsage);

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

  // 手动爆炸虚线装配引导轨迹
  if (showTrails) {
    const trailRgb = mixWithWhite('#64748b', 0.72);
    for (const v of art.views) {
      if (!v.trails?.length) continue;
      ops.push(`q ${trailRgb} RG ${n2(Math.max(0.35, 0.75 * scale))} w [${n2(4.5 * scale)} ${n2(3.2 * scale)}] 0 d`);
      for (const [x1, y1, x2, y2] of v.trails) {
        ops.push(`${X(x1 + v.x)} ${Y(y1 + v.y)} m ${X(x2 + v.x)} ${Y(y2 + v.y)} l S`);
      }
      ops.push('[] 0 d Q');
    }
  }

  // 叠加专业尺寸标注（矢量尺寸线 + 箭头 + 矢量中英文文字）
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
        const fs = Math.max(4, l.fontSize * scale);
        const run = encodePdfVectorRun(l.text, fs, true, fontUsage);
        const bw = Math.max(l.boxW * scale, run.width + (l.placement === 'badge' ? 10 * scale : 4 * scale));
        const bh = l.boxH * scale;
        ops.push(`q 1 0 0 1 ${n2(cx)} ${n2(cy)} cm ${n4(cos)} ${n4(sin)} ${n4(-sin)} ${n4(cos)} 0 0 cm`);
        if (l.placement === 'badge') {
          const fillRgb = dim.badgeFill.startsWith('#') ? hexToRgb(dim.badgeFill) : '1 1 1';
          const borderRgb = hexToRgb(dim.badgeBorder);
          ops.push(`${fillRgb} rg ${borderRgb} RG ${n2(Math.max(0.3, scale))} w ${n2(-bw * 0.5)} ${n2(-bh * 0.5)} ${n2(bw)} ${n2(bh)} re B`);
        }
        const textRgb = l.placement === 'badge' ? hexToRgb(dim.badgeText) : strokeRgb;
        ops.push(`${textRgb} rg BT ${run.font} ${n2(fs)} Tf ${n2(-run.width * 0.5)} ${n2(-fs * 0.34)} Td ${run.hex} Tj ET Q`);
        ops.push('Q');
      }
    }
  }

  // 叠加三维引线图文标注与一键零件编号
  if (showCallouts) {
    for (const v of art.views) {
      if (!v.callouts?.length) continue;
      appendCalloutsToPdfOps(ops, v.callouts, v.x, v.y, ox, oy, scale, ph, fontUsage);
    }
  }

  if (options?.partLabels?.length) {
    appendPartLabelsToPdfOps(ops, options.partLabels, ox, oy, art.width * scale, art.height * scale, ph, frameLayout.contentRect, fontUsage);
  }

  return {
    pw,
    ph,
    content: ops.join('\n'),
    images,
    hasFont: fontUsage.latin,
    hasCjkFont: fontUsage.cjk,
  };
}

/** 矢量线稿 PDF（支持自定义纸张、统一/分层线宽、线条颜色、工程图框模板、尺寸标注与三维引线标注） */
export function lineArtToPdf(art: LineArt, lineWidth: number, title: string, options?: LineArtPdfOptions): Blob {
  return writeMultiPagePdf([compileLineArtPdfPage(art, lineWidth, options)], title);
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
  const showCallouts = options?.showCallouts ?? true;
  const showTrails = options?.showTrails ?? true;

  const trailItems: string[] = [];
  if (showTrails) {
    for (const v of art.views) {
      if (!v.trails?.length) continue;
      for (const [x1, y1, x2, y2] of v.trails) {
        trailItems.push(
          `    <line x1="${X(x1 + v.x)}" y1="${Y(y1 + v.y)}" x2="${X(x2 + v.x)}" y2="${Y(y2 + v.y)}" stroke="#64748b" stroke-opacity="0.72" stroke-width="${n2(Math.max(0.35, 0.75 * scale))}" stroke-dasharray="${n2(4.5 * scale)} ${n2(3.2 * scale)}" stroke-linecap="round"/>`,
        );
      }
    }
  }

  const calloutItems: string[] = [];
  if (showCallouts) {
    for (const v of art.views) {
      if (!v.callouts?.length) continue;
      for (const cal of v.callouts) {
        if (cal.pending) continue;
        const parts: string[] = [`    <g data-callout-id="${escXml(cal.id)}">`];
        for (const seg of cal.segments) {
          parts.push(
            `      <line x1="${X(seg.x1 + v.x)}" y1="${Y(seg.y1 + v.y)}" x2="${X(seg.x2 + v.x)}" y2="${Y(seg.y2 + v.y)}" stroke="${cal.color}" stroke-width="${n2(Math.max(0.3, cal.lineWidth * scale))}" stroke-linecap="round" stroke-linejoin="round"/>`,
          );
        }
        if (cal.terminator) {
          const tm = cal.terminator;
          if (tm.kind === 'dot') {
            parts.push(`      <circle cx="${X(tm.x + v.x)}" cy="${Y(tm.y + v.y)}" r="${n2(tm.size * scale)}" fill="${cal.color}"/>`);
          } else {
            const bx = tm.x - tm.dx * tm.size;
            const by = tm.y - tm.dy * tm.size;
            const nx = -tm.dy;
            const ny = tm.dx;
            const hw = tm.size * 0.36;
            parts.push(
              `      <polygon points="${X(tm.x + v.x)},${Y(tm.y + v.y)} ${X(bx + nx * hw + v.x)},${Y(by + ny * hw + v.y)} ${X(bx - nx * hw + v.x)},${Y(by - ny * hw + v.y)}" fill="${cal.color}"/>`,
            );
          }
        }
        const layout = computeCalloutTextLayout(cal, 1);
        if (layout.showBoxBg) {
          const borderCol = cal.borderColor.startsWith('#') ? cal.borderColor : '#cbd5e1';
          const strokeAttr = layout.showBoxBorder ? ` stroke="${borderCol}" stroke-width="${n2(Math.max(0.35, 0.9 * scale))}"` : '';
          parts.push(
            `      <rect x="${X(cal.box.cx - cal.box.w * 0.5 + v.x)}" y="${Y(cal.box.cy - cal.box.h * 0.5 + v.y)}" width="${n2(cal.box.w * scale)}" height="${n2(cal.box.h * scale)}" rx="${n2(cal.box.radius * scale)}" fill="#ffffff"${strokeAttr}/>`,
          );
        }
        if (layout.codePill) {
          const cp = layout.codePill;
          parts.push(
            `      <rect x="${X(cp.x + v.x)}" y="${Y(cp.y + v.y)}" width="${n2(cp.w * scale)}" height="${n2(cp.h * scale)}" rx="${n2(Math.min(4, cp.h * 0.35) * scale)}" fill="${cal.codeBg}"/>`,
            `      <text x="${X(cp.x + cp.w * 0.5 + v.x)}" y="${Y(cp.y + cp.h * 0.52 + v.y)}" text-anchor="middle" dominant-baseline="central" fill="${cal.codeFg}" font-size="${n2(Math.max(4, cp.fontSize * scale))}" font-weight="700" font-family="${escXml(DIM_FONT_FAMILY)}">${escXml(cp.text)}</text>`,
          );
        }
        const textHex = cal.textColor.startsWith('#') ? cal.textColor : '#0f172a';
        const subHex = cal.subTextColor.startsWith('#') ? cal.subTextColor : '#475569';
        for (const t of layout.titles) {
          const anchor = t.align === 'center' ? 'middle' : 'start';
          parts.push(
            `      <text x="${X(t.x + v.x)}" y="${Y(t.y + v.y)}" text-anchor="${anchor}" dominant-baseline="central" fill="${textHex}" font-size="${n2(Math.max(4, t.fontSize * scale))}" font-weight="${cal.style === 'balloon' ? 700 : 600}" font-family="${escXml(DIM_FONT_FAMILY)}">${escXml(t.text)}</text>`,
          );
        }
        for (const d of layout.details) {
          parts.push(
            `      <text x="${X(d.x + v.x)}" y="${Y(d.y + v.y)}" text-anchor="start" dominant-baseline="central" fill="${subHex}" font-size="${n2(Math.max(3.8, d.fontSize * scale))}" font-weight="400" font-family="${escXml(DIM_FONT_FAMILY)}">${escXml(d.text)}</text>`,
          );
        }
        parts.push('    </g>');
        calloutItems.push(parts.join('\n'));
      }
    }
  }

  const trailLayer = trailItems.length ? ['  <g data-layer="explode-trails">', ...trailItems, '  </g>'].join('\n') : '';
  const dimLayer = dimItems.length ? ['  <g data-layer="dimensions">', ...dimItems, '  </g>'].join('\n') : '';
  const calloutLayer = calloutItems.length ? ['  <g data-layer="callouts">', ...calloutItems, '  </g>'].join('\n') : '';
  const partLabelLayer = options?.partLabels?.length
    ? renderPartLabelsSvg(options.partLabels, ox, oy, art.width * scale, art.height * scale, frameLayout.contentRect)
    : '';
  const svg = [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${n2(pw)} ${n2(ph)}" width="${n2(pw)}" height="${n2(ph)}">`,
    `  <rect x="0" y="0" width="${n2(pw)}" height="${n2(ph)}" fill="#ffffff"/>`,
    frameSvg,
    `  <g data-layer="lineart" fill="none" stroke-linecap="round" stroke-linejoin="round">`,
    pathsBody,
    '  </g>',
    trailLayer,
    dimLayer,
    calloutLayer,
    partLabelLayer,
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
  partLabels?: PdfPartLabelItem[];
}

/** 编译单页栅格图像（含矢量图框与可选零件标注）为可混排 PDF 页面描述符 */
export async function compileImagePdfPage(
  jpeg: Blob,
  options: ImagePdfOptions = {},
): Promise<CompiledPdfPage> {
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
  const fontUsage: PdfFontUsage = { latin: false, cjk: false };
  if (options.partLabels?.length) {
    const bounds = frameLayout ? frameLayout.contentRect : { x: ox, y: oy, w, h };
    appendPartLabelsToPdfOps(ops, options.partLabels, ox, oy, w, h, ph, bounds, fontUsage);
  }
  if (frameLayout) {
    appendFrameToPdfOps(ops, frameLayout, ph, fontUsage);
  }
  return {
    pw,
    ph,
    content: ops.join('\n'),
    images,
    hasFont: fontUsage.latin,
    hasCjkFont: fontUsage.cjk,
  };
}

/** 编译已铺满整页排版的 JPEG（如 BOM 零件清单画布页）为可混排 PDF 页面描述符 */
export function compileFullBleedJpegPage(
  page: { data: Uint8Array; width: number; height: number },
  pw: number,
  ph: number,
): CompiledPdfPage {
  return {
    pw,
    ph,
    content: `q ${n2(pw)} 0 0 ${n2(ph)} 0 0 cm /Im0 Do Q`,
    images: [{ name: 'Im0', data: page.data, width: page.width, height: page.height }],
  };
}

/** 图片 PDF（着色、渲染或框选排版出图，支持自定义纸张尺寸与工程图框模板） */
export async function imageToPdf(
  jpeg: Blob,
  title: string,
  options: ImagePdfOptions = {},
): Promise<Blob> {
  const page = await compileImagePdfPage(jpeg, options);
  return writeMultiPagePdf([page], title);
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
