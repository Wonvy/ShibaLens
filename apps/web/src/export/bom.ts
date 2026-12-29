/**
 * 零件清单导出：
 * - CSV：Excel / Numbers / WPS 直接打开（带 BOM 头，中文不会乱码），尺寸统一换算成毫米
 * - PDF：支持任意纸张尺寸/方向、可选工程图框模板、可选零件名称列、可选总览图零件标注（编号/名称/尺寸），并支持多页预览
 */
import type { LengthUnit, PartGroup, PartsReport, ProjectedTileAnchor } from '@shibalens/core';
import { formatNumber, groupLabel, materialName, scaleOf, suffixOf } from '../format';
import type { TFunction } from '../i18n';
import { A4_PORTRAIT, jpegPagesToPdf } from './pdf';
import {
  buildPdfFrameLayout,
  drawPdfFrameToCanvas,
  fitCanvasText,
  PDF_FONT_FAMILY,
  resolvePaperSize,
  type BomOverviewLabelMode,
  type ContentRect,
  type PdfBomOptions,
  type PdfFrameConfig,
  type PdfFrameLabels,
  type PdfPageSpec,
} from './pdfTemplate';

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
  return new Blob(['\uFEFF', text], { type: 'text/csv;charset=utf-8' });
}

// ───────────────────────── PDF ─────────────────────────

export interface BomPdfOptions extends BomContext {
  /** 平铺总览图（JPEG），放在第一页 */
  overview: Blob | null;
  /** 平铺总览图中各零件/分组的归一化标注锚点（0..1） */
  overviewAnchors?: ProjectedTileAnchor[];
  /** 零件缩略图（PNG data URL） */
  thumbnail: (group: number) => string;
  /** 页面纸张规格（默认 A4 竖版） */
  page?: PdfPageSpec;
  /** 可选工程图框模板 */
  frame?: PdfFrameConfig;
  /** 图框字段多语言标签 */
  frameLabels?: PdfFrameLabels;
  /** 零件清单专属显示项（总览图标注模式、零件名称列、材质列、缩略图列） */
  bom?: Partial<PdfBomOptions>;
  /** 画布超采样倍率（预览可用 1.6，正式导出默认 2.5） */
  renderScale?: number;
  /** 合并进多页工程图册时的起始页码偏移（如前面已有 3 页视图，则传 3） */
  pageNumberOffset?: number;
  /** 合并进多页工程图册时的总页数（传空则使用 BOM 自身页数） */
  totalBookletPages?: number;
}

export interface BomColumnLayout {
  code: number;
  thumb: number;
  name: number;
  size: number;
  material: number;
  qty: number;
}

/** 按页面有效宽度与开关状态动态分配 BOM 表格列宽 */
export function computeBomColumns(
  contentW: number,
  opts: { showPartName: boolean; showMaterial: boolean; showThumbnails: boolean },
): BomColumnLayout {
  const code = 34;
  const thumb = opts.showThumbnails ? Math.min(72, Math.max(52, Math.round(contentW * 0.13))) : 0;
  const qty = 46;
  const rem = Math.max(80, contentW - code - thumb - qty);
  if (opts.showPartName && opts.showMaterial) {
    const name = Math.round(rem * 0.43);
    const size = Math.round(rem * 0.34);
    const material = Math.max(40, rem - name - size);
    return { code, thumb, name, size, material, qty };
  }
  if (opts.showPartName && !opts.showMaterial) {
    const name = Math.round(rem * 0.58);
    const size = Math.max(40, rem - name);
    return { code, thumb, name, size, material: 0, qty };
  }
  if (!opts.showPartName && opts.showMaterial) {
    const size = Math.round(rem * 0.58);
    const material = Math.max(40, rem - size);
    return { code, thumb, name: 0, size, material, qty };
  }
  return { code, thumb, name: 0, size: rem, material: 0, qty };
}

const DEFAULT_MARGIN = 40;
const INK = '#1a2130';
const INK_2 = '#5d6676';
const INK_3 = '#98a0ad';
const LINE = '#e3e7ed';
const BAND = '#f3f5f8';
const ACCENT = '#2f6bff';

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

interface CroppedOverview {
  canvas: HTMLCanvasElement;
  cropX: number;
  cropY: number;
  cropW: number;
  cropH: number;
  srcW: number;
  srcH: number;
}

/** 截图四周的空白裁掉（同时保留底部余量给标注锚点，返回裁剪映射关系供精准叠加零件名） */
function cropWhite(image: ImageBitmap, anchors: ProjectedTileAnchor[], hasLabels: boolean): CroppedOverview {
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
  if (x1 < 0) {
    return { canvas: src, cropX: 0, cropY: 0, cropW: width, cropH: height, srcW: width, srcH: height };
  }
  if (hasLabels && anchors.length) {
    for (const a of anchors) {
      const ax = a.x * width;
      const ay = a.y * height;
      if (ax < x0) x0 = Math.max(0, Math.floor(ax));
      if (ax > x1) x1 = Math.min(width - 1, Math.ceil(ax));
      if (ay < y0) y0 = Math.max(0, Math.floor(ay));
      if (ay > y1) y1 = Math.min(height - 1, Math.ceil(ay));
    }
  }
  const span = Math.max(x1 - x0, y1 - y0);
  const padX = Math.round(span * (hasLabels ? 0.07 : 0.04));
  const padTop = Math.round(span * 0.04);
  const padBottom = Math.round(span * (hasLabels ? 0.11 : 0.04));
  x0 = Math.max(0, x0 - padX);
  y0 = Math.max(0, y0 - padTop);
  x1 = Math.min(width - 1, x1 + padX);
  y1 = Math.min(height - 1, y1 + padBottom);
  const cropW = x1 - x0 + 1;
  const cropH = y1 - y0 + 1;
  const out = document.createElement('canvas');
  out.width = cropW;
  out.height = cropH;
  out.getContext('2d')!.drawImage(src, x0, y0, cropW, cropH, 0, 0, cropW, cropH);
  return { canvas: out, cropX: x0, cropY: y0, cropW, cropH, srcW: width, srcH: height };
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

function roundRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number): void {
  ctx.beginPath();
  ctx.roundRect(x, y, w, h, r);
}

/** 在平铺总览图上绘制防重叠的零件编号/名称/尺寸徽章 */
function drawOverviewCallouts(
  ctx: CanvasRenderingContext2D,
  report: PartsReport,
  opts: BomPdfOptions,
  labelMode: BomOverviewLabelMode,
  overview: CroppedOverview,
  boxX: number,
  boxY: number,
  boxW: number,
  boxH: number,
  drawX: number,
  drawY: number,
  drawW: number,
  drawH: number,
): void {
  if (labelMode === 'none' || !opts.overviewAnchors?.length) return;
  const { t, unit, lang } = opts;
  const s = scaleOf(unit);
  const suffix = suffixOf(unit);
  const digits = sizeDigits(unit);
  const partById = new Map(report.parts.map((p) => [p.id, p]));

  const titleSize = labelMode === 'code' ? 7.5 : 7.0;
  const detailSize = 5.8;
  const padX = 4.5;
  const padY = 2.4;
  const placed: { x0: number; y0: number; x1: number; y1: number }[] = [];

  ctx.save();
  roundRect(ctx, boxX + 1, boxY + 1, boxW - 2, boxH - 2, 7);
  ctx.clip();
  ctx.textBaseline = 'middle';

  for (const anchor of opts.overviewAnchors) {
    const g = report.groups[anchor.group];
    if (!g) continue;
    const part = partById.get(anchor.id);
    const code = anchor.stacked ? g.code : (part?.code ?? g.code);
    const rawName = anchor.stacked ? groupLabel(g, t) : (part?.name || groupLabel(g, t));
    const countSuffix = anchor.stacked && g.ids.length > 1 ? ` ×${g.ids.length}` : '';

    let line1 = code;
    if (labelMode === 'code') {
      line1 = `${code}${countSuffix}`;
    } else {
      line1 = `${code} ${rawName}${countSuffix}`;
    }
    const line2 =
      labelMode === 'codeNameSize'
        ? `${g.size.map((v) => formatNumber(Math.round(v * s * 10 ** digits) / 10 ** digits, lang, digits)).join('×')}${suffix ? ` ${suffix}` : ''}`
        : '';

    const sx = anchor.x * overview.srcW;
    const sy = anchor.y * overview.srcH;
    const cx = drawX + ((sx - overview.cropX) / overview.cropW) * drawW;
    const cy = drawY + ((sy - overview.cropY) / overview.cropH) * drawH;

    const maxBadgeW = labelMode === 'code' ? 54 : 118;
    ctx.font = `600 ${titleSize}px ${PDF_FONT_FAMILY}`;
    const t1 = fitCanvasText(ctx, line1, maxBadgeW - padX * 2);
    const w1 = ctx.measureText(t1).width;
    let w2 = 0;
    let t2 = '';
    if (line2) {
      ctx.font = `400 ${detailSize}px ${PDF_FONT_FAMILY}`;
      t2 = fitCanvasText(ctx, line2, maxBadgeW - padX * 2);
      w2 = ctx.measureText(t2).width;
    }

    const bw = Math.max(w1, w2) + padX * 2;
    const bh = line2 ? titleSize + detailSize + padY * 2 + 2.5 : titleSize + padY * 2 + 1.5;
    let rx = Math.max(boxX + 3, Math.min(boxX + boxW - bw - 3, cx - bw * 0.5));
    let ry = Math.max(boxY + 3, Math.min(boxY + boxH - bh - 3, cy + 1));

    // 简单碰撞避让：优先向下微移，仍重叠则跳过避免糊成一团
    const collides = (x: number, y: number) =>
      placed.some((p) => x < p.x1 + 2 && x + bw > p.x0 - 2 && y < p.y1 + 1.5 && y + bh > p.y0 - 1.5);
    if (collides(rx, ry)) {
      const shiftedY = ry + bh + 2;
      if (shiftedY + bh <= boxY + boxH - 3 && !collides(rx, shiftedY)) {
        ry = shiftedY;
      } else {
        const upY = ry - bh - 2;
        if (upY >= boxY + 3 && !collides(rx, upY)) {
          ry = upY;
        } else {
          continue;
        }
      }
    }
    placed.push({ x0: rx, y0: ry, x1: rx + bw, y1: ry + bh });

    roundRect(ctx, rx, ry, bw, bh, 3.5);
    ctx.fillStyle = 'rgba(255, 255, 255, 0.94)';
    ctx.fill();
    ctx.strokeStyle = 'rgba(47, 107, 255, 0.34)';
    ctx.lineWidth = 0.65;
    ctx.stroke();

    ctx.textAlign = 'center';
    ctx.font = `600 ${titleSize}px ${PDF_FONT_FAMILY}`;
    ctx.fillStyle = INK;
    if (line2) {
      ctx.fillText(t1, rx + bw * 0.5, ry + padY + titleSize * 0.55);
      ctx.font = `400 ${detailSize}px ${PDF_FONT_FAMILY}`;
      ctx.fillStyle = INK_2;
      ctx.fillText(t2, rx + bw * 0.5, ry + padY + titleSize + 2.2 + detailSize * 0.5);
    } else {
      ctx.fillText(t1, rx + bw * 0.5, ry + bh * 0.5 + 0.3);
    }
  }

  ctx.restore();
}

class Page {
  readonly canvas = document.createElement('canvas');
  readonly ctx: CanvasRenderingContext2D;
  constructor(
    readonly pw: number,
    readonly ph: number,
    scale: number,
  ) {
    this.canvas.width = Math.max(4, Math.round(pw * scale));
    this.canvas.height = Math.max(4, Math.round(ph * scale));
    const ctx = this.canvas.getContext('2d');
    if (!ctx) throw new Error('Canvas 2D context unavailable');
    this.ctx = ctx;
    ctx.scale(scale, scale);
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, pw, ph);
    ctx.textBaseline = 'middle';
  }
  text(s: string, x: number, y: number, size: number, color = INK, weight: 400 | 600 = 400, align: CanvasTextAlign = 'left'): void {
    const ctx = this.ctx;
    ctx.font = `${weight} ${size}px ${PDF_FONT_FAMILY}`;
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

export interface RenderedBomPages {
  pw: number;
  ph: number;
  pages: Page[];
}

/** 将零件清单排版渲染为多页 Canvas（既可用于实时多页预览，也可直接打包为 PDF） */
export async function renderBomPages(report: PartsReport, opts: BomPdfOptions): Promise<RenderedBomPages> {
  const { t, lang, unit } = opts;
  const s = scaleOf(unit);
  const suffix = suffixOf(unit);
  const bomCfg: PdfBomOptions = {
    includeOverview: opts.bom?.includeOverview ?? true,
    overviewLabelMode: opts.bom?.overviewLabelMode ?? 'codeName',
    showPartName: opts.bom?.showPartName ?? true,
    showMaterial: opts.bom?.showMaterial ?? true,
    showThumbnails: opts.bom?.showThumbnails ?? true,
  };
  const renderScale = opts.renderScale ?? 2.5;
  const resolved = opts.page
    ? resolvePaperSize(opts.page, 0.707)
    : {
        pw: A4_PORTRAIT.width,
        ph: A4_PORTRAIT.height,
        widthMm: 210,
        heightMm: 297,
        orientation: 'portrait' as const,
        marginPt: DEFAULT_MARGIN,
      };
  const W = resolved.pw;
  const H = resolved.ph;
  const frameEnabled = !!opts.frame?.enabled;
  const frameLabels = opts.frameLabels ?? DEFAULT_FRAME_LABELS;
  const baseFrame = buildPdfFrameLayout(W, H, resolved.marginPt, opts.frame, frameLabels, '1 / 1');
  const rect: ContentRect = frameEnabled
    ? baseFrame.contentRect
    : { x: resolved.marginPt, y: resolved.marginPt, w: W - resolved.marginPt * 2, h: H - resolved.marginPt * 2 - 18 };
  const left = rect.x;
  const top = rect.y;
  const contentW = rect.w;
  const bottom = rect.y + rect.h;

  const thumbs = bomCfg.showThumbnails
    ? await Promise.all(report.groups.map((g) => loadImage(opts.thumbnail(g.index))))
    : report.groups.map(() => null);
  const anchors = opts.overviewAnchors ?? [];
  const overview =
    bomCfg.includeOverview && opts.overview
      ? await createImageBitmap(opts.overview).then((bitmap) => {
          const cropped = cropWhite(bitmap, anchors, bomCfg.overviewLabelMode !== 'none');
          bitmap.close();
          return cropped;
        })
      : null;

  const pages: Page[] = [];
  let page = new Page(W, H, renderScale);
  pages.push(page);
  let y = top;

  const pieces = report.parts.length;
  const boardArea2 = report.groups.filter((g) => g.kind === 'board').reduce((sum, g) => sum + boardArea(g, unit) * g.ids.length, 0);
  const date = new Intl.DateTimeFormat(lang, { dateStyle: 'medium' }).format(new Date());
  const stats = [
    { label: t('parts.kinds'), value: formatNumber(report.groups.length, lang, 0) },
    { label: t('parts.pieces'), value: formatNumber(pieces, lang, 0) },
    { label: t('parts.boardArea'), value: `${formatNumber(boardArea2, lang, 2)} ${areaUnit(unit).label}` },
  ];

  // ── 首页抬头：未开工程图框时显示完整页眉；已开工程图框时显示紧凑汇总条（避免与图框标题栏重复）
  if (!frameEnabled) {
    const tileW = Math.min(82, Math.max(60, Math.floor((contentW * 0.44) / 3)));
    const tilesTotalW = stats.length * (tileW + 6) - 6;
    page.text(t('bom.title'), left, y + 8, 11, ACCENT, 600);
    page.ctx.font = `600 20px ${PDF_FONT_FAMILY}`;
    page.text(fitCanvasText(page.ctx, opts.name, Math.max(100, contentW - tilesTotalW - 14)), left, y + 32, 20, INK, 600);
    page.text(`${date} · ${t('bom.unit')} ${suffix || t('unit.unknown')}`, left, y + 56, 9.5, INK_2);
    stats.forEach((st, i) => {
      const x = left + contentW - (stats.length - i) * (tileW + 6) + 6;
      roundRect(page.ctx, x, y, tileW, 50, 7);
      page.ctx.fillStyle = BAND;
      page.ctx.fill();
      page.text(st.label, x + 9, y + 15, 8, INK_2);
      page.ctx.font = `600 12.5px ${PDF_FONT_FAMILY}`;
      page.text(fitCanvasText(page.ctx, st.value, tileW - 14), x + 9, y + 34, 12.5, INK, 600);
    });
    y += 72;
    page.ctx.fillStyle = LINE;
    page.ctx.fillRect(left, y, contentW, 1);
    y += 12;
  } else {
    const barH = 30;
    roundRect(page.ctx, left, y, contentW, barH, 6);
    page.ctx.fillStyle = BAND;
    page.ctx.fill();
    page.text(
      `${t('bom.title')} · ${t('bom.unit')} ${suffix || t('unit.unknown')}`,
      left + 10,
      y + barH * 0.5,
      10,
      INK,
      600,
    );
    const statLine = stats.map((st) => `${st.label} ${st.value}`).join('   ·   ');
    page.ctx.font = `600 9px ${PDF_FONT_FAMILY}`;
    page.text(fitCanvasText(page.ctx, statLine, contentW * 0.62), left + contentW - 10, y + barH * 0.5, 9, INK_2, 600, 'right');
    y += barH + 10;
  }

  // ── 平铺总览图（带可选编号/名称/尺寸标注）
  if (overview) {
    const maxH = Math.min(Math.max(150, (bottom - y) * 0.42), 270);
    const scale = Math.min((contentW - 8) / overview.cropW, (maxH - 8) / overview.cropH);
    const drawW = overview.cropW * scale;
    const drawH = overview.cropH * scale;
    const boxH = drawH + 8;
    const drawX = left + (contentW - drawW) * 0.5;
    const drawY = y + 4;
    page.ctx.save();
    roundRect(page.ctx, left, y, contentW, boxH, 8);
    page.ctx.fillStyle = '#ffffff';
    page.ctx.fill();
    page.ctx.clip();
    page.ctx.drawImage(overview.canvas, drawX, drawY, drawW, drawH);
    page.ctx.restore();
    drawOverviewCallouts(page.ctx, report, opts, bomCfg.overviewLabelMode, overview, left, y, contentW, boxH, drawX, drawY, drawW, drawH);
    roundRect(page.ctx, left + 0.5, y + 0.5, contentW - 1, boxH - 1, 8);
    page.ctx.strokeStyle = LINE;
    page.ctx.lineWidth = 1;
    page.ctx.stroke();
    y += boxH + 14;
  }

  // ── 动态列宽表格
  const cols = computeBomColumns(contentW, bomCfg);
  const colX: BomColumnLayout = {
    code: left,
    thumb: left + cols.code,
    name: left + cols.code + cols.thumb,
    size: left + cols.code + cols.thumb + cols.name,
    material: left + cols.code + cols.thumb + cols.name + cols.size,
    qty: left + cols.code + cols.thumb + cols.name + cols.size + cols.material,
  };
  const ROW_H = bomCfg.showThumbnails ? 52 : 34;
  const HEAD_H = 24;
  const SECTION_H = 25;

  const sizeHead = `${t('bom.size')}${suffix ? ` (${suffix})` : ''}`;
  const tableHead = () => {
    roundRect(page.ctx, left, y, contentW, HEAD_H, 5);
    page.ctx.fillStyle = BAND;
    page.ctx.fill();
    const cy = y + HEAD_H / 2;
    page.text(t('bom.code'), colX.code + 6, cy, 8.5, INK_2, 600);
    if (cols.thumb > 0) page.text(t('bom.preview'), colX.thumb + 4, cy, 8.5, INK_2, 600);
    if (cols.name > 0) page.text(t('bom.name'), colX.name + 4, cy, 8.5, INK_2, 600);
    page.text(sizeHead, colX.size + 4, cy, 8.5, INK_2, 600);
    if (cols.material > 0) page.text(t('bom.material'), colX.material + 4, cy, 8.5, INK_2, 600);
    page.text(t('bom.qty'), colX.qty + cols.qty - 6, cy, 8.5, INK_2, 600, 'right');
    y += HEAD_H + 2;
  };
  const newPage = () => {
    page = new Page(W, H, renderScale);
    pages.push(page);
    y = top;
    tableHead();
  };
  if (y + HEAD_H + SECTION_H + ROW_H > bottom) newPage();
  else tableHead();

  const digits = sizeDigits(unit);
  for (const sec of sections(report)) {
    if (y + SECTION_H + ROW_H > bottom) newPage();
    page.ctx.font = `600 9.5px ${PDF_FONT_FAMILY}`;
    page.text(fitCanvasText(page.ctx, sectionTitle(sec, opts), contentW - 12), left + 6, y + SECTION_H / 2 + 2, 9.5, INK, 600);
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
      if (cols.thumb > 0) {
        const img = thumbs[g.index];
        if (img) {
          const tw = Math.min(60, cols.thumb - 10);
          const th = tw * 0.75;
          ctx.drawImage(img, colX.thumb + 4, cy - th / 2, tw, th);
        }
      }
      // 名称（可选列）
      if (cols.name > 0) {
        ctx.font = `600 10px ${PDF_FONT_FAMILY}`;
        page.text(fitCanvasText(ctx, groupLabel(g, t), cols.name - 10), colX.name + 4, cy - 7, 10, INK, 600);
        const extra = [
          g.names.length > 1 ? g.names.join(' / ') : t(g.kind === 'board' ? 'parts.kindBoard' : 'parts.kindOther'),
          g.features === 'both' ? t('parts.bothSides') : '',
        ]
          .filter(Boolean)
          .join(' · ');
        ctx.font = `400 8.5px ${PDF_FONT_FAMILY}`;
        page.text(fitCanvasText(ctx, extra, cols.name - 10), colX.name + 4, cy + 8, 8.5, INK_3);
      }
      // 尺寸（无名称列时附带双面加工标记）
      const size = g.size.map((v) => formatNumber(Math.round(v * s * 10 ** digits) / 10 ** digits, lang, digits)).join(' × ');
      ctx.font = `400 9.5px ${PDF_FONT_FAMILY}`;
      if (cols.name === 0 && g.features === 'both') {
        page.text(fitCanvasText(ctx, size, cols.size - 8), colX.size + 4, cy - 6, 9.5, INK);
        ctx.font = `400 8px ${PDF_FONT_FAMILY}`;
        page.text(fitCanvasText(ctx, t('parts.bothSides'), cols.size - 8), colX.size + 4, cy + 7, 8, INK_3);
      } else {
        page.text(fitCanvasText(ctx, size, cols.size - 8), colX.size + 4, cy, 9.5, INK);
      }
      // 材质（可选列）
      if (cols.material > 0) {
        const mat = g.materials.map((m) => materialName(m, t)).join(' / ') || '—';
        ctx.font = `400 9px ${PDF_FONT_FAMILY}`;
        page.text(fitCanvasText(ctx, mat, cols.material - 8), colX.material + 4, cy, 9, INK_2);
      }
      // 数量
      page.text(`×${g.ids.length}`, colX.qty + cols.qty - 6, cy, 11, INK, 600, 'right');
      y += ROW_H;
      ctx.fillStyle = LINE;
      ctx.fillRect(left, y - 0.5, contentW, 0.5);
    }
    y += 6;
  }

  // ── 图框或默认页脚（补齐精确总页数，支持多页图册连续页码）
  const pageOff = opts.pageNumberOffset ?? 0;
  const totalPages = opts.totalBookletPages ?? pageOff + pages.length;
  pages.forEach((p, i) => {
    const pageNo = pageOff + i + 1;
    if (frameEnabled) {
      const layout = buildPdfFrameLayout(W, H, resolved.marginPt, opts.frame, frameLabels, `${pageNo} / ${totalPages}`);
      drawPdfFrameToCanvas(p.ctx, layout);
    } else {
      p.text('ShibaLens', left, H - resolved.marginPt + 4, 8, INK_3, 600);
      p.text(t('bom.page', { page: pageNo, pages: totalPages }), left + contentW, H - resolved.marginPt + 4, 8, INK_3, 400, 'right');
    }
  });

  return { pw: W, ph: H, pages };
}

export async function bomPagesToPdf(rendered: RenderedBomPages, title: string): Promise<Blob> {
  const jpegs = [];
  for (const p of rendered.pages) jpegs.push(await p.jpeg());
  return jpegPagesToPdf(jpegs, rendered.pw, rendered.ph, title);
}

export async function bomPdf(report: PartsReport, opts: BomPdfOptions): Promise<Blob> {
  const rendered = await renderBomPages(report, opts);
  const title = opts.frame?.enabled && opts.frame.productName.trim() ? opts.frame.productName.trim() : opts.name;
  return bomPagesToPdf(rendered, `${title} · ${opts.t('bom.title')}`);
}
