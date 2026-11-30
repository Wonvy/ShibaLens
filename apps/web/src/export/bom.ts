/**
 * 零件清单导出：
 * - CSV：Excel / Numbers / WPS 直接打开（带 BOM 头，中文不会乱码），尺寸统一换算成毫米
 * - PDF：用画布排版（系统字体，中文不用嵌字体），A4 竖版，带零件缩略图和平铺总览图
 */
import type { LengthUnit, PartGroup, PartsReport } from '@shibalens/core';
import { formatNumber, groupLabel, materialName, scaleOf, suffixOf } from '../format';
import type { TFunction } from '../i18n';
import { A4_PORTRAIT, jpegPagesToPdf } from './pdf';

export interface BomContext {
  t: TFunction;
  lang: string;
  unit: LengthUnit;
  /** 模型名称 */
  name: string;
}

/** 板材面积的显示单位：公制用 m²，英制用 ft² */
function areaUnit(unit: LengthUnit): { label: string; factor: number } {
  const s = scaleOf(unit);
  const suffix = suffixOf(unit);
  if (suffix === 'mm') return { label: 'm²', factor: (s * s) / 1e6 };
  if (suffix === 'in') return { label: 'ft²', factor: 1 / 144 };
  return { label: '²', factor: 1 };
}

/** 一种零件按长 × 宽算的板材面积（单件） */
function boardArea(g: PartGroup, unit: LengthUnit): number {
  return g.size[0] * g.size[1] * areaUnit(unit).factor;
}

function plain(v: number, digits: number): string {
  return String(Math.round(v * 10 ** digits) / 10 ** digits);
}

function sizeDigits(unit: LengthUnit): number {
  return suffixOf(unit) === 'mm' ? 1 : 3;
}

/** 按厚度分好的段落：板件每种厚度一段，其他零件一段 */
interface Section {
  kind: 'board' | 'other';
  thickness?: number;
  groups: PartGroup[];
}

function sections(report: PartsReport): Section[] {
  const out: Section[] = [];
  for (const g of report.groups) {
    const last = out[out.length - 1];
    if (g.kind === 'board') {
      const t = g.size[2];
      if (last?.kind === 'board' && Math.abs((last.thickness ?? 0) - t) <= Math.max(t * 1e-3, 1e-9)) last.groups.push(g);
      else out.push({ kind: 'board', thickness: t, groups: [g] });
    } else if (last?.kind === 'other') last.groups.push(g);
    else out.push({ kind: 'other', groups: [g] });
  }
  return out;
}

function sectionTitle(sec: Section, ctx: BomContext): string {
  const { t, unit, lang } = ctx;
  const pieces = sec.groups.reduce((s, g) => s + g.ids.length, 0);
  const counts = t('parts.sectionCount', { kinds: sec.groups.length, pieces });
  if (sec.kind === 'other') return `${t('parts.sectionOther')} · ${counts}`;
  const s = scaleOf(unit);
  const suffix = suffixOf(unit);
  const thick = `${formatNumber((sec.thickness ?? 0) * s, lang)}${suffix ? ` ${suffix}` : ''}`;
  const area = sec.groups.reduce((sum, g) => sum + boardArea(g, unit) * g.ids.length, 0);
  return `${t('parts.sectionBoard', { thickness: thick })} · ${counts} · ${formatNumber(area, lang, 2)} ${areaUnit(unit).label}`;
}

// ───────────────────────── CSV ─────────────────────────

export function bomCsv(report: PartsReport, ctx: BomContext): Blob {
  const { t, unit } = ctx;
  const s = scaleOf(unit);
  const suffix = suffixOf(unit);
  const u = suffix ? ` (${suffix})` : '';
  const area = areaUnit(unit);
  const digits = sizeDigits(unit);
  const head = [
    t('bom.code'),
    t('bom.name'),
    `${t('bom.length')}${u}`,
    `${t('bom.width')}${u}`,
    `${t('bom.thickness')}${u}`,
    t('bom.qty'),
    t('bom.kind'),
    t('bom.material'),
    `${t('bom.pieceArea')} (${area.label})`,
    `${t('bom.totalArea')} (${area.label})`,
    t('bom.note'),
  ];
  const rows = report.groups.map((g) => {
    const piece = boardArea(g, unit);
    const note = [g.names.length > 1 ? g.names.join(' / ') : '', g.features === 'both' ? t('parts.bothSides') : ''].filter(Boolean).join('; ');
    return [
      g.code,
      groupLabel(g, t),
      plain(g.size[0] * s, digits),
      plain(g.size[1] * s, digits),
      plain(g.size[2] * s, digits),
      String(g.ids.length),
      t(g.kind === 'board' ? 'parts.kindBoard' : 'parts.kindOther'),
      g.materials.map((m) => materialName(m, t)).join(' / '),
      g.kind === 'board' ? plain(piece, 4) : '',
      g.kind === 'board' ? plain(piece * g.ids.length, 4) : '',
      note,
    ];
  });
  const esc = (v: string) => (/[",\n\r]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);
  const text = [head, ...rows].map((r) => r.map(esc).join(',')).join('\r\n') + '\r\n';
  return new Blob(['﻿', text], { type: 'text/csv;charset=utf-8' });
}

// ───────────────────────── PDF ─────────────────────────

export interface BomPdfOptions extends BomContext {
  /** 平铺总览图（JPEG），放在第一页 */
  overview: Blob | null;
  /** 零件缩略图（PNG data URL） */
  thumbnail: (group: number) => string;
}

/** 版面以 PDF 点（1/72 英寸）为单位，画到画布上时乘以 K */
const K = 2.5;
const MARGIN = 40;
const FONT = `-apple-system, BlinkMacSystemFont, 'PingFang SC', 'Hiragino Sans GB', 'Microsoft YaHei', 'Noto Sans SC', 'Segoe UI', sans-serif`;
const INK = '#1a2130';
const INK_2 = '#5d6676';
const INK_3 = '#98a0ad';
const LINE = '#e3e7ed';
const BAND = '#f3f5f8';
const ACCENT = '#2f6bff';

/** 表格列：编号、预览、名称、尺寸、材质、数量 */
const COLS = { code: 34, thumb: 72, name: 160, size: 118, material: 81, qty: 50 };
const ROW_H = 54;
const HEAD_H = 24;
const SECTION_H = 26;

/** 截图四周的空白裁掉（面板浮在视口上，平铺好的模型只占画面中间一块） */
function cropWhite(image: ImageBitmap): HTMLCanvasElement {
  const src = document.createElement('canvas');
  src.width = image.width;
  src.height = image.height;
  const ctx = src.getContext('2d', { willReadFrequently: true })!;
  ctx.drawImage(image, 0, 0);
  const { data, width, height } = ctx.getImageData(0, 0, src.width, src.height);
  let x0 = width;
  let y0 = height;
  let x1 = -1;
  let y1 = -1;
  for (let y = 0; y < height; y += 2) {
    for (let x = 0; x < width; x += 2) {
      const i = (y * width + x) * 4;
      if (data[i] > 244 && data[i + 1] > 244 && data[i + 2] > 244) continue;
      if (x < x0) x0 = x;
      if (x > x1) x1 = x;
      if (y < y0) y0 = y;
      if (y > y1) y1 = y;
    }
  }
  if (x1 < 0) return src;
  const pad = Math.round(Math.max(x1 - x0, y1 - y0) * 0.04);
  x0 = Math.max(0, x0 - pad);
  y0 = Math.max(0, y0 - pad);
  x1 = Math.min(width - 1, x1 + pad);
  y1 = Math.min(height - 1, y1 + pad);
  const out = document.createElement('canvas');
  out.width = x1 - x0 + 1;
  out.height = y1 - y0 + 1;
  out.getContext('2d')!.drawImage(src, x0, y0, out.width, out.height, 0, 0, out.width, out.height);
  return out;
}

function loadImage(src: string): Promise<HTMLImageElement | null> {
  if (!src) return Promise.resolve(null);
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => resolve(null);
    img.src = src;
  });
}

/** 超出宽度的文字截断加省略号 */
function fit(ctx: CanvasRenderingContext2D, text: string, width: number): string {
  if (ctx.measureText(text).width <= width) return text;
  let lo = 0;
  let hi = text.length;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (ctx.measureText(text.slice(0, mid) + '…').width <= width) lo = mid;
    else hi = mid - 1;
  }
  return text.slice(0, lo) + '…';
}

function roundRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number): void {
  ctx.beginPath();
  ctx.roundRect(x, y, w, h, r);
}

class Page {
  readonly canvas = document.createElement('canvas');
  readonly ctx: CanvasRenderingContext2D;
  constructor() {
    this.canvas.width = Math.round(A4_PORTRAIT.width * K);
    this.canvas.height = Math.round(A4_PORTRAIT.height * K);
    const ctx = this.canvas.getContext('2d');
    if (!ctx) throw new Error('Canvas 2D context unavailable');
    this.ctx = ctx;
    ctx.scale(K, K);
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, A4_PORTRAIT.width, A4_PORTRAIT.height);
    ctx.textBaseline = 'middle';
  }
  text(s: string, x: number, y: number, size: number, color = INK, weight: 400 | 600 = 400, align: CanvasTextAlign = 'left'): void {
    const ctx = this.ctx;
    ctx.font = `${weight} ${size}px ${FONT}`;
    ctx.fillStyle = color;
    ctx.textAlign = align;
    ctx.fillText(s, x, y);
  }
  async jpeg(): Promise<{ data: Uint8Array; width: number; height: number }> {
    const blob = await new Promise<Blob>((resolve, reject) =>
      this.canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('toBlob failed'))), 'image/jpeg', 0.92),
    );
    return { data: new Uint8Array(await blob.arrayBuffer()), width: this.canvas.width, height: this.canvas.height };
  }
}

export async function bomPdf(report: PartsReport, opts: BomPdfOptions): Promise<Blob> {
  const { t, lang, unit } = opts;
  const s = scaleOf(unit);
  const suffix = suffixOf(unit);
  const W = A4_PORTRAIT.width;
  const H = A4_PORTRAIT.height;
  const contentW = W - MARGIN * 2;
  const bottom = H - MARGIN - 18;

  const thumbs = await Promise.all(report.groups.map((g) => loadImage(opts.thumbnail(g.index))));
  const overview = opts.overview
    ? await createImageBitmap(opts.overview).then((bitmap) => {
        const canvas = cropWhite(bitmap);
        bitmap.close();
        return canvas;
      })
    : null;

  const pages: Page[] = [];
  let page = new Page();
  pages.push(page);
  let y = MARGIN;

  // ── 页眉：模型名、日期单位、汇总数字
  const pieces = report.parts.length;
  const boardArea2 = report.groups.filter((g) => g.kind === 'board').reduce((sum, g) => sum + boardArea(g, unit) * g.ids.length, 0);
  page.text(t('bom.title'), MARGIN, y + 8, 11, ACCENT, 600);
  page.ctx.font = `600 20px ${FONT}`;
  page.text(fit(page.ctx, opts.name, contentW - 250), MARGIN, y + 32, 20, INK, 600);
  const date = new Intl.DateTimeFormat(lang, { dateStyle: 'medium' }).format(new Date());
  page.text(`${date} · ${t('bom.unit')} ${suffix || t('unit.unknown')}`, MARGIN, y + 56, 9.5, INK_2);
  const stats = [
    { label: t('parts.kinds'), value: formatNumber(report.groups.length, lang, 0) },
    { label: t('parts.pieces'), value: formatNumber(pieces, lang, 0) },
    { label: t('parts.boardArea'), value: `${formatNumber(boardArea2, lang, 2)} ${areaUnit(unit).label}` },
  ];
  const tileW = 78;
  stats.forEach((st, i) => {
    const x = W - MARGIN - (stats.length - i) * (tileW + 6) + 6;
    roundRect(page.ctx, x, y, tileW, 50, 7);
    page.ctx.fillStyle = BAND;
    page.ctx.fill();
    page.text(st.label, x + 10, y + 15, 8, INK_2);
    page.ctx.font = `600 13px ${FONT}`;
    page.text(fit(page.ctx, st.value, tileW - 16), x + 10, y + 34, 13, INK, 600);
  });
  y += 72;
  page.ctx.fillStyle = LINE;
  page.ctx.fillRect(MARGIN, y, contentW, 1);
  y += 14;

  // ── 平铺总览图
  if (overview) {
    const maxH = 250;
    const scale = Math.min(contentW / overview.width, maxH / overview.height);
    const w = overview.width * scale;
    const h = overview.height * scale;
    const x = MARGIN + (contentW - w) / 2;
    page.ctx.save();
    roundRect(page.ctx, MARGIN, y, contentW, h, 8);
    page.ctx.fillStyle = '#ffffff';
    page.ctx.fill();
    page.ctx.clip();
    page.ctx.drawImage(overview, x, y, w, h);
    page.ctx.restore();
    roundRect(page.ctx, MARGIN + 0.5, y + 0.5, contentW - 1, h - 1, 8);
    page.ctx.strokeStyle = LINE;
    page.ctx.lineWidth = 1;
    page.ctx.stroke();
    y += h + 18;
  }

  // ── 表格
  const colX = (() => {
    let x = MARGIN;
    const out: Record<keyof typeof COLS, number> = { code: 0, thumb: 0, name: 0, size: 0, material: 0, qty: 0 };
    for (const k of Object.keys(COLS) as (keyof typeof COLS)[]) {
      out[k] = x;
      x += COLS[k];
    }
    return out;
  })();
  const sizeHead = `${t('bom.size')}${suffix ? ` (${suffix})` : ''}`;
  const tableHead = () => {
    roundRect(page.ctx, MARGIN, y, contentW, HEAD_H, 5);
    page.ctx.fillStyle = BAND;
    page.ctx.fill();
    const cy = y + HEAD_H / 2;
    page.text(t('bom.code'), colX.code + 6, cy, 8.5, INK_2, 600);
    page.text(t('bom.preview'), colX.thumb + 4, cy, 8.5, INK_2, 600);
    page.text(t('bom.name'), colX.name + 4, cy, 8.5, INK_2, 600);
    page.text(sizeHead, colX.size + 4, cy, 8.5, INK_2, 600);
    page.text(t('bom.material'), colX.material + 4, cy, 8.5, INK_2, 600);
    page.text(t('bom.qty'), colX.qty + COLS.qty - 6, cy, 8.5, INK_2, 600, 'right');
    y += HEAD_H + 2;
  };
  const newPage = () => {
    page = new Page();
    pages.push(page);
    y = MARGIN;
    tableHead();
  };
  tableHead();

  const digits = sizeDigits(unit);
  for (const sec of sections(report)) {
    if (y + SECTION_H + ROW_H > bottom) newPage();
    page.text(sectionTitle(sec, opts), MARGIN + 6, y + SECTION_H / 2 + 2, 9.5, INK, 600);
    y += SECTION_H;
    for (const g of sec.groups) {
      if (y + ROW_H > bottom) newPage();
      const cy = y + ROW_H / 2;
      const ctx = page.ctx;
      // 编号
      roundRect(ctx, colX.code + 4, cy - 9, 24, 18, 5);
      ctx.fillStyle = 'rgba(47, 107, 255, 0.1)';
      ctx.fill();
      page.text(g.code, colX.code + 16, cy, 9, ACCENT, 600, 'center');
      // 缩略图
      const img = thumbs[g.index];
      if (img) {
        const tw = 60;
        const th = 45;
        ctx.drawImage(img, colX.thumb + 4, cy - th / 2, tw, th);
      }
      // 名称 + 第二行（其他名字、双面加工）
      ctx.font = `600 10px ${FONT}`;
      page.text(fit(ctx, groupLabel(g, t), COLS.name - 10), colX.name + 4, cy - 7, 10, INK, 600);
      const extra = [g.names.length > 1 ? g.names.join(' / ') : t(g.kind === 'board' ? 'parts.kindBoard' : 'parts.kindOther'), g.features === 'both' ? t('parts.bothSides') : '']
        .filter(Boolean)
        .join(' · ');
      ctx.font = `400 8.5px ${FONT}`;
      page.text(fit(ctx, extra, COLS.name - 10), colX.name + 4, cy + 8, 8.5, INK_3);
      // 尺寸
      const size = g.size.map((v) => formatNumber(Math.round(v * s * 10 ** digits) / 10 ** digits, lang, digits)).join(' × ');
      ctx.font = `400 9.5px ${FONT}`;
      page.text(fit(ctx, size, COLS.size - 8), colX.size + 4, cy, 9.5, INK);
      // 材质
      const mat = g.materials.map((m) => materialName(m, t)).join(' / ') || '—';
      ctx.font = `400 9px ${FONT}`;
      page.text(fit(ctx, mat, COLS.material - 8), colX.material + 4, cy, 9, INK_2);
      // 数量
      page.text(`×${g.ids.length}`, colX.qty + COLS.qty - 6, cy, 11, INK, 600, 'right');
      y += ROW_H;
      ctx.fillStyle = LINE;
      ctx.fillRect(MARGIN, y - 0.5, contentW, 0.5);
    }
    y += 6;
  }

  // ── 页脚
  pages.forEach((p, i) => {
    p.text('ShibaLens', MARGIN, H - MARGIN + 4, 8, INK_3, 600);
    p.text(t('bom.page', { page: i + 1, pages: pages.length }), W - MARGIN, H - MARGIN + 4, 8, INK_3, 400, 'right');
  });

  const jpegs = [];
  for (const p of pages) jpegs.push(await p.jpeg());
  return jpegPagesToPdf(jpegs, W, H, `${opts.name} · ${t('bom.title')}`);
}
