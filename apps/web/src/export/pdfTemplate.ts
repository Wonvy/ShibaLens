/**
 * PDF 页面规格、线条样式与工程图框模板（单一数据源）：
 * 同一套几何布局同时驱动实时 SVG 预览、BOM 画布排版与最终矢量 PDF 输出，确保 100% 所见即所得。
 */
import type { LineKind } from '@shibalens/core';
import { INK } from './lineStyle';

export const MM_TO_PT = 72 / 25.4;

export type PdfPaperSizeId = 'A4' | 'A3' | 'A2' | 'A5' | 'B4' | 'B5' | 'Letter' | 'custom';
export type PdfOrientation = 'auto' | 'landscape' | 'portrait';
export type PdfLineWeightMode = 'uniform' | 'hierarchical';
export type PdfFrameStyle = 'engineering' | 'minimal' | 'bottomBar';
export type PdfSimplifyLevel = 'off' | 'auto' | 'more' | 'max';
export type BomOverviewLabelMode = 'none' | 'code' | 'codeName' | 'codeNameSize';

export interface PaperPreset {
  id: Exclude<PdfPaperSizeId, 'custom'>;
  label: string;
  /** 短边（mm） */
  shortMm: number;
  /** 长边（mm） */
  longMm: number;
}

export const PDF_PAPER_PRESETS: readonly PaperPreset[] = [
  { id: 'A4', label: 'A4', shortMm: 210, longMm: 297 },
  { id: 'A3', label: 'A3', shortMm: 297, longMm: 420 },
  { id: 'A2', label: 'A2', shortMm: 420, longMm: 594 },
  { id: 'A5', label: 'A5', shortMm: 148, longMm: 210 },
  { id: 'B4', label: 'B4', shortMm: 250, longMm: 353 },
  { id: 'B5', label: 'B5', shortMm: 176, longMm: 250 },
  { id: 'Letter', label: 'Letter', shortMm: 215.9, longMm: 279.4 },
] as const;

export interface PdfPageSpec {
  paperSize: PdfPaperSizeId;
  orientation: PdfOrientation;
  /** 自定义纸张宽（mm，仅 paperSize === 'custom' 时生效） */
  customWidthMm: number;
  /** 自定义纸张高（mm，仅 paperSize === 'custom' 时生效） */
  customHeightMm: number;
  /** 页边距（mm） */
  marginMm: number;
}

export interface ResolvedPdfPage {
  pw: number;
  ph: number;
  widthMm: number;
  heightMm: number;
  orientation: 'landscape' | 'portrait';
  marginPt: number;
}

export interface PdfLineConfig {
  /** uniform = 外轮廓与折边等粗（解决轮廓粗细不一致）；hierarchical = 外粗内细分别可调 */
  weightMode: PdfLineWeightMode;
  /** 统一线宽模式下的主线宽（PDF 点 pt） */
  lineWidthPt: number;
  /** 分层线宽模式下的外轮廓线宽（pt） */
  silhouetteWidthPt: number;
  /** 分层线宽模式下的内部折边线宽（pt） */
  creaseWidthPt: number;
  /** 是否包含相切边（圆角过渡线） */
  tangentEdges: boolean;
  /** 相切边相对主线宽比例 */
  tangentWidthRatio: number;
  /** 相切边不透明度 0.1..1 */
  tangentOpacity: number;
  /** 线条颜色 #rrggbb */
  color: string;
  /** 重叠线清理模式 */
  simplify: PdfSimplifyLevel;
  /** 是否包含可见的尺寸标注 */
  showDimensions: boolean;
}

export interface PdfFrameConfig {
  enabled: boolean;
  style: PdfFrameStyle;
  company: string;
  productName: string;
  productInfo: string;
  version: string;
  drawingNo: string;
  author: string;
  date: string;
  viewInfo: string;
  dimensions: string;
  notes: string;
}

export interface PdfFrameLabels {
  company: string;
  product: string;
  info: string;
  version: string;
  drawingNo: string;
  author: string;
  date: string;
  view: string;
  spec: string;
  notes: string;
  page: string;
}

export interface PdfBomOptions {
  includeOverview: boolean;
  overviewLabelMode: BomOverviewLabelMode;
  showPartName: boolean;
  showMaterial: boolean;
  showThumbnails: boolean;
}

/** 持久化在本地存储中的 PDF 偏好（公司名、制图人、默认纸张、默认图框、线条偏好等） */
export interface PdfExportPrefs {
  paperSize: PdfPaperSizeId;
  orientation: PdfOrientation;
  customWidthMm: number;
  customHeightMm: number;
  marginMm: number;
  weightMode: PdfLineWeightMode;
  lineWidthPt: number;
  silhouetteWidthPt: number;
  creaseWidthPt: number;
  lineColor: string;
  simplify: PdfSimplifyLevel;
  frameEnabled: boolean;
  frameStyle: PdfFrameStyle;
  company: string;
  author: string;
  bomOverviewLabelMode: BomOverviewLabelMode;
  bomShowPartName: boolean;
  bomShowMaterial: boolean;
  bomShowThumbnails: boolean;
}

export const DEFAULT_PDF_PREFS: PdfExportPrefs = {
  paperSize: 'A4',
  orientation: 'auto',
  customWidthMm: 297,
  customHeightMm: 210,
  marginMm: 10,
  weightMode: 'uniform',
  lineWidthPt: 0.65,
  silhouetteWidthPt: 0.9,
  creaseWidthPt: 0.5,
  lineColor: INK,
  simplify: 'off',
  frameEnabled: false,
  frameStyle: 'engineering',
  company: '',
  author: '',
  bomOverviewLabelMode: 'codeName',
  bomShowPartName: true,
  bomShowMaterial: true,
  bomShowThumbnails: true,
};

export const PDF_LINE_COLORS = [
  { id: 'black', hex: '#000000' },
  { id: 'ink', hex: '#17191e' },
  { id: 'slate', hex: '#334155' },
  { id: 'blueprint', hex: '#1e40af' },
] as const;

export const PDF_FONT_FAMILY = `-apple-system, BlinkMacSystemFont, 'PingFang SC', 'Hiragino Sans GB', 'Microsoft YaHei', 'Noto Sans SC', 'Segoe UI', sans-serif`;

function clamp(v: number, lo: number, hi: number): number {
  if (!Number.isFinite(v)) return lo;
  return v < lo ? lo : v > hi ? hi : v;
}

/** 解析最终页面物理尺寸（PDF 点 pt 与毫米 mm） */
export function resolvePaperSize(spec: PdfPageSpec, contentAspect = 1.414): ResolvedPdfPage {
  const marginMm = clamp(spec.marginMm, 0, 40);
  if (spec.paperSize === 'custom') {
    const rawW = clamp(spec.customWidthMm, 50, 2000);
    const rawH = clamp(spec.customHeightMm, 50, 2000);
    let widthMm = rawW;
    let heightMm = rawH;
    if (spec.orientation === 'landscape' && heightMm > widthMm) [widthMm, heightMm] = [heightMm, widthMm];
    else if (spec.orientation === 'portrait' && widthMm > heightMm) [widthMm, heightMm] = [heightMm, widthMm];
    const orientation = widthMm >= heightMm ? 'landscape' : 'portrait';
    return {
      pw: widthMm * MM_TO_PT,
      ph: heightMm * MM_TO_PT,
      widthMm,
      heightMm,
      orientation,
      marginPt: marginMm * MM_TO_PT,
    };
  }
  const preset = PDF_PAPER_PRESETS.find((p) => p.id === spec.paperSize) ?? PDF_PAPER_PRESETS[0];
  const orientation: 'landscape' | 'portrait' =
    spec.orientation === 'auto' ? (contentAspect >= 1 ? 'landscape' : 'portrait') : spec.orientation;
  const widthMm = orientation === 'landscape' ? preset.longMm : preset.shortMm;
  const heightMm = orientation === 'landscape' ? preset.shortMm : preset.longMm;
  return {
    pw: widthMm * MM_TO_PT,
    ph: heightMm * MM_TO_PT,
    widthMm,
    heightMm,
    orientation,
    marginPt: marginMm * MM_TO_PT,
  };
}

/** 解析矢量 PDF 里每种线条的物理线宽（pt）与透明度 */
export function resolvePdfStroke(kind: LineKind, config: PdfLineConfig, viewCount = 1): { widthPt: number; opacity: number } {
  const quadScale = viewCount > 1 ? 0.78 : 1;
  const base = clamp(config.lineWidthPt, 0.08, 6) * quadScale;
  if (config.weightMode === 'uniform') {
    switch (kind) {
      case 'silhouette':
      case 'crease':
      case 'line':
        return { widthPt: Math.max(0.08, base), opacity: 1 };
      case 'tangent':
        return { widthPt: Math.max(0.08, base * clamp(config.tangentWidthRatio, 0.2, 1)), opacity: clamp(config.tangentOpacity, 0.1, 1) };
    }
  }
  const sil = clamp(config.silhouetteWidthPt, 0.08, 6) * quadScale;
  const crs = clamp(config.creaseWidthPt, 0.08, 6) * quadScale;
  switch (kind) {
    case 'silhouette':
      return { widthPt: Math.max(0.08, sil), opacity: 1 };
    case 'crease':
      return { widthPt: Math.max(0.08, crs), opacity: 1 };
    case 'line':
      return { widthPt: Math.max(0.08, crs), opacity: 1 };
    case 'tangent':
      return { widthPt: Math.max(0.08, crs * clamp(config.tangentWidthRatio, 0.2, 1)), opacity: clamp(config.tangentOpacity, 0.1, 1) };
  }
}

// ───────────────────────── 图框模板声明式图元 ─────────────────────────

export interface FrameRect {
  x: number;
  y: number;
  w: number;
  h: number;
  fill?: string;
  stroke?: string;
  strokeWidth?: number;
  radius?: number;
}

export interface FrameLine {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  stroke: string;
  strokeWidth: number;
}

export interface FrameText {
  text: string;
  /** 左对齐时为左边界，居中时为水平中心，右对齐时为右边界（单位：PDF pt，原点左上） */
  x: number;
  /** 垂直中线 y（单位：PDF pt，原点左上） */
  y: number;
  maxW: number;
  boxH: number;
  size: number;
  weight: 400 | 600 | 700;
  color: string;
  align: 'left' | 'center' | 'right';
  /** 所在单元格底色（供矢量 PDF 中高分栅格化中文文字时与底色无缝融合） */
  bgColor?: string;
}

export interface ContentRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface PdfFrameLayout {
  contentRect: ContentRect;
  rects: FrameRect[];
  lines: FrameLine[];
  texts: FrameText[];
}

const FRAME_INK = '#1a2130';
const FRAME_SUB = '#5b6475';
const FRAME_MUTED = '#7b8496';
const FRAME_LINE = '#263042';
const FRAME_SOFT = '#cfd6e2';
const FRAME_BG = '#f6f8fb';
const FRAME_ACCENT = '#2f6bff';

/**
 * 计算页面有效内容区与工程图框/标题栏的全部矢量图元（坐标系：原点在页面左上角，单位 PDF pt）。
 */
export function buildPdfFrameLayout(
  pw: number,
  ph: number,
  marginPt: number,
  frame: PdfFrameConfig | null | undefined,
  labels: PdfFrameLabels,
  pageText = '1 / 1',
): PdfFrameLayout {
  const m = Math.max(4, Math.min(marginPt, Math.min(pw, ph) * 0.25));
  if (!frame?.enabled) {
    return {
      contentRect: { x: m, y: m, w: Math.max(20, pw - m * 2), h: Math.max(20, ph - m * 2) },
      rects: [],
      lines: [],
      texts: [],
    };
  }

  const rects: FrameRect[] = [];
  const lines: FrameLine[] = [];
  const texts: FrameText[] = [];
  // 按页面短边微调字号与高度（A5 紧凑、A4 标准、A3/A2 适度放大）
  const k = clamp(Math.min(pw, ph) / 595.28, 0.78, 1.35);

  const pushLabelVal = (
    x: number,
    y: number,
    w: number,
    h: number,
    label: string,
    value: string,
    opts: { bold?: boolean; valueSize?: number; valueColor?: string; align?: 'left' | 'center' | 'right'; bgColor?: string } = {},
  ) => {
    const padX = 5 * k;
    const align = opts.align ?? 'left';
    const tx = align === 'center' ? x + w * 0.5 : align === 'right' ? x + w - padX : x + padX;
    const maxW = Math.max(8, w - padX * 2);
    const labelSize = 6.2 * k;
    const valSize = (opts.valueSize ?? 8.5) * k;
    texts.push({
      text: label,
      x: align === 'center' ? x + w * 0.5 : x + padX,
      y: y + h * 0.27,
      maxW,
      boxH: Math.max(8, h * 0.42),
      size: labelSize,
      weight: 400,
      color: FRAME_MUTED,
      align: align === 'center' ? 'center' : 'left',
      bgColor: opts.bgColor,
    });
    if (value.trim()) {
      texts.push({
        text: value.trim(),
        x: tx,
        y: y + h * 0.69,
        maxW,
        boxH: Math.max(10, h * 0.52),
        size: valSize,
        weight: opts.bold ? 700 : 600,
        color: opts.valueColor ?? FRAME_INK,
        align,
        bgColor: opts.bgColor,
      });
    }
  };

  if (frame.style === 'engineering') {
    // ── 工程标准图框（双线边框 + 对中基准线 + 右下角国标风格标题栏）
    const outerX = m;
    const outerY = m;
    const outerW = pw - m * 2;
    const outerH = ph - m * 2;
    const gap = 3.5 * k;
    const ix = outerX + gap;
    const iy = outerY + gap;
    const iw = outerW - gap * 2;
    const ih = outerH - gap * 2;

    rects.push({ x: outerX, y: outerY, w: outerW, h: outerH, stroke: FRAME_SOFT, strokeWidth: 0.5 });
    rects.push({ x: ix, y: iy, w: iw, h: ih, stroke: FRAME_LINE, strokeWidth: 1.1 });

    // 四边对中符号
    const tick = 5 * k;
    const midX = ix + iw * 0.5;
    const midY = iy + ih * 0.5;
    lines.push(
      { x1: midX, y1: outerY, x2: midX, y2: iy + tick, stroke: FRAME_LINE, strokeWidth: 0.7 },
      { x1: midX, y1: iy + ih - tick, x2: midX, y2: outerY + outerH, stroke: FRAME_LINE, strokeWidth: 0.7 },
      { x1: outerX, y1: midY, x2: ix + tick, y2: midY, stroke: FRAME_LINE, strokeWidth: 0.7 },
      { x1: ix + iw - tick, y1: midY, x2: outerX + outerW, y2: midY, stroke: FRAME_LINE, strokeWidth: 0.7 },
    );

    // 右下角标题栏
    const tbW = Math.min(iw, Math.max(230 * k, Math.min(310 * k, iw * 0.58)));
    const r1H = 22 * k;
    const r2H = 26 * k;
    const r3H = 21 * k;
    const tbH = r1H + r2H + r3H;
    const tbx = ix + iw - tbW;
    const tby = iy + ih - tbH;

    rects.push({ x: tbx, y: tby, w: tbW, h: tbH, fill: '#ffffff', stroke: FRAME_LINE, strokeWidth: 1.0 });
    // 首行淡灰底区分企业与版本
    rects.push({ x: tbx + 0.5, y: tby + 0.5, w: tbW - 1, h: r1H - 0.5, fill: FRAME_BG });
    lines.push(
      { x1: tbx, y1: tby + r1H, x2: tbx + tbW, y2: tby + r1H, stroke: FRAME_LINE, strokeWidth: 0.6 },
      { x1: tbx, y1: tby + r1H + r2H, x2: tbx + tbW, y2: tby + r1H + r2H, stroke: FRAME_LINE, strokeWidth: 0.6 },
    );

    // Row 1: 公司名称 (56%) | 版本 (18%) | 图号 (26%)
    const c1a = tbW * 0.56;
    const c1b = tbW * 0.18;
    const c1c = tbW - c1a - c1b;
    lines.push(
      { x1: tbx + c1a, y1: tby, x2: tbx + c1a, y2: tby + r1H, stroke: FRAME_LINE, strokeWidth: 0.55 },
      { x1: tbx + c1a + c1b, y1: tby, x2: tbx + c1a + c1b, y2: tby + r1H, stroke: FRAME_LINE, strokeWidth: 0.55 },
    );
    pushLabelVal(tbx, tby, c1a, r1H, labels.company, frame.company || 'ShibaLens', { bold: true, valueSize: 9.2, valueColor: FRAME_INK, bgColor: FRAME_BG });
    pushLabelVal(tbx + c1a, tby, c1b, r1H, labels.version, frame.version || '—', { bold: true, valueSize: 8.6, valueColor: FRAME_ACCENT, align: 'center', bgColor: FRAME_BG });
    pushLabelVal(tbx + c1a + c1b, tby, c1c, r1H, labels.drawingNo, frame.drawingNo || '—', { valueSize: 8.2, bgColor: FRAME_BG });

    // Row 2: 产品名称 + 产品信息 (62%) | 视图/规格 (38%)
    const c2a = tbW * 0.62;
    const c2b = tbW - c2a;
    const y2 = tby + r1H;
    lines.push({ x1: tbx + c2a, y1: y2, x2: tbx + c2a, y2: y2 + r2H, stroke: FRAME_LINE, strokeWidth: 0.55 });
    const prodText = [frame.productName.trim(), frame.productInfo.trim()].filter(Boolean).join(' · ');
    pushLabelVal(tbx, y2, c2a, r2H, `${labels.product} / ${labels.info}`, prodText || '—', { bold: true, valueSize: 9.0 });
    const specText = [frame.viewInfo.trim(), frame.dimensions.trim()].filter(Boolean).join(' · ');
    pushLabelVal(tbx + c2a, y2, c2b, r2H, `${labels.view} / ${labels.spec}`, specText || '—', { valueSize: 7.8 });

    // Row 3: 备注 (42%) | 制图 (20%) | 日期 (22%) | 页码 (16%)
    const c3a = tbW * 0.42;
    const c3b = tbW * 0.2;
    const c3c = tbW * 0.22;
    const c3d = tbW - c3a - c3b - c3c;
    const y3 = y2 + r2H;
    lines.push(
      { x1: tbx + c3a, y1: y3, x2: tbx + c3a, y2: y3 + r3H, stroke: FRAME_LINE, strokeWidth: 0.55 },
      { x1: tbx + c3a + c3b, y1: y3, x2: tbx + c3a + c3b, y2: y3 + r3H, stroke: FRAME_LINE, strokeWidth: 0.55 },
      { x1: tbx + c3a + c3b + c3c, y1: y3, x2: tbx + c3a + c3b + c3c, y2: y3 + r3H, stroke: FRAME_LINE, strokeWidth: 0.55 },
    );
    pushLabelVal(tbx, y3, c3a, r3H, labels.notes, frame.notes || '—', { valueSize: 7.6, valueColor: FRAME_SUB });
    pushLabelVal(tbx + c3a, y3, c3b, r3H, labels.author, frame.author || '—', { valueSize: 7.8 });
    pushLabelVal(tbx + c3a + c3b, y3, c3c, r3H, labels.date, frame.date || '—', { valueSize: 7.8 });
    pushLabelVal(tbx + c3a + c3b + c3c, y3, c3d, r3H, labels.page, pageText, { valueSize: 7.8, align: 'center' });

    const pad = 8 * k;
    return {
      contentRect: {
        x: ix + pad,
        y: iy + pad,
        w: Math.max(20, iw - pad * 2),
        h: Math.max(20, ih - tbH - pad * 2),
      },
      rects,
      lines,
      texts,
    };
  }

  if (frame.style === 'minimal') {
    // ── 简约抬头模板（适合发给客户的产品图/说明书/BOM）
    const fx = m;
    const fy = m;
    const fw = pw - m * 2;
    const fh = ph - m * 2;
    const headH = 44 * k;
    const footH = 22 * k;

    rects.push({ x: fx, y: fy, w: fw, h: fh, stroke: FRAME_SOFT, strokeWidth: 0.85, radius: 4 * k });
    rects.push({ x: fx + 0.5, y: fy + 0.5, w: fw - 1, h: headH, fill: FRAME_BG });
    lines.push(
      { x1: fx, y1: fy + headH, x2: fx + fw, y2: fy + headH, stroke: FRAME_SOFT, strokeWidth: 0.7 },
      { x1: fx, y1: fy + fh - footH, x2: fx + fw, y2: fy + fh - footH, stroke: FRAME_SOFT, strokeWidth: 0.7 },
    );

    const padX = 12 * k;
    const rightColW = Math.min(180 * k, fw * 0.36);
    const leftColW = fw - padX * 2 - rightColW - 10 * k;

    // 顶栏左侧：公司名 + 产品名 + 产品信息
    const hasCompany = frame.company.trim().length > 0;
    const hasInfo = frame.productInfo.trim().length > 0;
    if (hasCompany) {
      texts.push({
        text: frame.company.trim(),
        x: fx + padX,
        y: fy + 11 * k,
        maxW: leftColW,
        boxH: 11 * k,
        size: 7.5 * k,
        weight: 700,
        color: FRAME_ACCENT,
        align: 'left',
        bgColor: FRAME_BG,
      });
    }
    texts.push({
      text: frame.productName.trim() || 'ShibaLens',
      x: fx + padX,
      y: fy + (hasCompany ? (hasInfo ? 23.5 : 27) : hasInfo ? 17 : 22) * k,
      maxW: leftColW,
      boxH: 16 * k,
      size: 12.2 * k,
      weight: 700,
      color: FRAME_INK,
      align: 'left',
      bgColor: FRAME_BG,
    });
    if (hasInfo) {
      texts.push({
        text: frame.productInfo.trim(),
        x: fx + padX,
        y: fy + 36 * k,
        maxW: leftColW,
        boxH: 11 * k,
        size: 7.8 * k,
        weight: 400,
        color: FRAME_SUB,
        align: 'left',
        bgColor: FRAME_BG,
      });
    }

    // 顶栏右侧：版本号 + 图号 + 日期
    const verMeta = [frame.version.trim() && `${labels.version} ${frame.version.trim()}`, frame.drawingNo.trim()].filter(Boolean).join(' · ');
    if (verMeta) {
      texts.push({
        text: verMeta,
        x: fx + fw - padX,
        y: fy + 16 * k,
        maxW: rightColW,
        boxH: 13 * k,
        size: 8.5 * k,
        weight: 600,
        color: FRAME_INK,
        align: 'right',
        bgColor: FRAME_BG,
      });
    }
    const dateMeta = [frame.date.trim(), frame.author.trim()].filter(Boolean).join(' · ');
    if (dateMeta) {
      texts.push({
        text: dateMeta,
        x: fx + fw - padX,
        y: fy + (verMeta ? 31 : 22) * k,
        maxW: rightColW,
        boxH: 12 * k,
        size: 7.6 * k,
        weight: 400,
        color: FRAME_MUTED,
        align: 'right',
        bgColor: FRAME_BG,
      });
    }

    // 底栏：视图 / 规格 / 备注 + 页码
    const footY = fy + fh - footH * 0.5;
    const footLeft = [frame.viewInfo.trim(), frame.dimensions.trim(), frame.notes.trim()].filter(Boolean).join('  ·  ');
    if (footLeft) {
      texts.push({
        text: footLeft,
        x: fx + padX,
        y: footY,
        maxW: fw - padX * 2 - 70 * k,
        boxH: 13 * k,
        size: 7.6 * k,
        weight: 400,
        color: FRAME_SUB,
        align: 'left',
      });
    }
    texts.push({
      text: `${labels.page} ${pageText}`,
      x: fx + fw - padX,
      y: footY,
      maxW: 70 * k,
      boxH: 13 * k,
      size: 7.6 * k,
      weight: 600,
      color: FRAME_MUTED,
      align: 'right',
    });

    const pad = 10 * k;
    return {
      contentRect: {
        x: fx + pad,
        y: fy + headH + pad,
        w: Math.max(20, fw - pad * 2),
        h: Math.max(20, fh - headH - footH - pad * 2),
      },
      rects,
      lines,
      texts,
    };
  }

  // ── 底部通栏图框（bottomBar：左右空间最大化，适合横版宽幅装配图）
  const fx = m;
  const fy = m;
  const fw = pw - m * 2;
  const fh = ph - m * 2;
  const barH = 42 * k;
  const by = fy + fh - barH;

  rects.push({ x: fx, y: fy, w: fw, h: fh, stroke: FRAME_LINE, strokeWidth: 1.0 });
  rects.push({ x: fx + 0.5, y: by, w: fw - 1, h: barH - 0.5, fill: FRAME_BG });
  lines.push({ x1: fx, y1: by, x2: fx + fw, y2: by, stroke: FRAME_LINE, strokeWidth: 0.9 });

  const w1 = fw * 0.24;
  const w2 = fw * 0.34;
  const w3 = fw * 0.26;
  const w4 = fw - w1 - w2 - w3;
  lines.push(
    { x1: fx + w1, y1: by, x2: fx + w1, y2: by + barH, stroke: FRAME_LINE, strokeWidth: 0.6 },
    { x1: fx + w1 + w2, y1: by, x2: fx + w1 + w2, y2: by + barH, stroke: FRAME_LINE, strokeWidth: 0.6 },
    { x1: fx + w1 + w2 + w3, y1: by, x2: fx + w1 + w2 + w3, y2: by + barH, stroke: FRAME_LINE, strokeWidth: 0.6 },
  );

  // Col 1: 公司 + 制图/日期
  const halfH = barH * 0.5;
  lines.push(
    { x1: fx, y1: by + halfH, x2: fx + fw, y2: by + halfH, stroke: FRAME_SOFT, strokeWidth: 0.5 },
  );
  pushLabelVal(fx, by, w1, halfH, labels.company, frame.company || 'ShibaLens', { bold: true, valueSize: 8.6, bgColor: FRAME_BG });
  pushLabelVal(fx, by + halfH, w1, halfH, `${labels.author} / ${labels.date}`, [frame.author.trim(), frame.date.trim()].filter(Boolean).join(' · ') || '—', { valueSize: 7.4, valueColor: FRAME_SUB, bgColor: FRAME_BG });

  // Col 2: 产品名 + 产品信息/备注
  pushLabelVal(fx + w1, by, w2, halfH, labels.product, frame.productName || '—', { bold: true, valueSize: 9.0, bgColor: FRAME_BG });
  pushLabelVal(fx + w1, by + halfH, w2, halfH, labels.info, [frame.productInfo.trim(), frame.notes.trim()].filter(Boolean).join(' · ') || '—', { valueSize: 7.4, valueColor: FRAME_SUB, bgColor: FRAME_BG });

  // Col 3: 视图/尺寸 + 图号
  pushLabelVal(fx + w1 + w2, by, w3, halfH, `${labels.view} / ${labels.spec}`, [frame.viewInfo.trim(), frame.dimensions.trim()].filter(Boolean).join(' · ') || '—', { valueSize: 7.6, bgColor: FRAME_BG });
  pushLabelVal(fx + w1 + w2, by + halfH, w3, halfH, labels.drawingNo, frame.drawingNo || '—', { valueSize: 7.6, bgColor: FRAME_BG });

  // Col 4: 版本 + 页码
  pushLabelVal(fx + w1 + w2 + w3, by, w4, halfH, labels.version, frame.version || '—', { bold: true, valueSize: 8.5, valueColor: FRAME_ACCENT, align: 'center', bgColor: FRAME_BG });
  pushLabelVal(fx + w1 + w2 + w3, by + halfH, w4, halfH, labels.page, pageText, { valueSize: 7.6, align: 'center', bgColor: FRAME_BG });

  const pad = 8 * k;
  return {
    contentRect: {
      x: fx + pad,
      y: fy + pad,
      w: Math.max(20, fw - pad * 2),
      h: Math.max(20, fh - barH - pad * 2),
    },
    rects,
    lines,
    texts,
  };
}

/** 在 Canvas 上绘制工程图框模板（已按 pt 缩放，原点在左上角） */
export function drawPdfFrameToCanvas(ctx: CanvasRenderingContext2D, layout: PdfFrameLayout): void {
  if (!layout.rects.length && !layout.lines.length && !layout.texts.length) return;
  ctx.save();
  for (const r of layout.rects) {
    ctx.beginPath();
    if (r.radius && r.radius > 0) ctx.roundRect(r.x, r.y, r.w, r.h, r.radius);
    else ctx.rect(r.x, r.y, r.w, r.h);
    if (r.fill) {
      ctx.fillStyle = r.fill;
      ctx.fill();
    }
    if (r.stroke) {
      ctx.strokeStyle = r.stroke;
      ctx.lineWidth = r.strokeWidth ?? 0.75;
      ctx.stroke();
    }
  }
  for (const l of layout.lines) {
    ctx.beginPath();
    ctx.moveTo(l.x1, l.y1);
    ctx.lineTo(l.x2, l.y2);
    ctx.strokeStyle = l.stroke;
    ctx.lineWidth = l.strokeWidth;
    ctx.stroke();
  }
  ctx.textBaseline = 'middle';
  for (const t of layout.texts) {
    ctx.font = `${t.weight} ${t.size}px ${PDF_FONT_FAMILY}`;
    ctx.fillStyle = t.color;
    ctx.textAlign = t.align;
    ctx.fillText(fitCanvasText(ctx, t.text, t.maxW), t.x, t.y);
  }
  ctx.restore();
}

export function fitCanvasText(ctx: CanvasRenderingContext2D, text: string, maxW: number): string {
  if (maxW <= 0 || ctx.measureText(text).width <= maxW) return text;
  let lo = 0;
  let hi = text.length;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (ctx.measureText(text.slice(0, mid) + '…').width <= maxW) lo = mid;
    else hi = mid - 1;
  }
  return lo > 0 ? text.slice(0, lo) + '…' : '…';
}

const escXml = (s: string) => s.replace(/[<>&"]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;' })[c]!);
const n2 = (v: number) => (Math.round(v * 100) / 100).toString();

/** 生成与 PDF 1:1 一致的 SVG 图框图层（用于实时缩放预览） */
export function renderPdfFrameSvg(layout: PdfFrameLayout): string {
  if (!layout.rects.length && !layout.lines.length && !layout.texts.length) return '';
  const out: string[] = ['  <g data-layer="pdf-frame">'];
  for (const r of layout.rects) {
    const rx = r.radius ? ` rx="${n2(r.radius)}"` : '';
    const fill = r.fill ? ` fill="${r.fill}"` : ' fill="none"';
    const stroke = r.stroke ? ` stroke="${r.stroke}" stroke-width="${n2(r.strokeWidth ?? 0.75)}"` : '';
    out.push(`    <rect x="${n2(r.x)}" y="${n2(r.y)}" width="${n2(r.w)}" height="${n2(r.h)}"${rx}${fill}${stroke}/>`);
  }
  for (const l of layout.lines) {
    out.push(
      `    <line x1="${n2(l.x1)}" y1="${n2(l.y1)}" x2="${n2(l.x2)}" y2="${n2(l.y2)}" stroke="${l.stroke}" stroke-width="${n2(l.strokeWidth)}"/>`,
    );
  }
  for (const t of layout.texts) {
    const anchor = t.align === 'center' ? 'middle' : t.align === 'right' ? 'end' : 'start';
    const clipId = `fc-${out.length}`;
    const clipX = t.align === 'center' ? t.x - t.maxW * 0.5 : t.align === 'right' ? t.x - t.maxW : t.x;
    out.push(
      `    <clipPath id="${clipId}"><rect x="${n2(clipX)}" y="${n2(t.y - t.boxH * 0.6)}" width="${n2(t.maxW)}" height="${n2(t.boxH * 1.2)}"/></clipPath>`,
    );
    out.push(
      `    <text x="${n2(t.x)}" y="${n2(t.y)}" text-anchor="${anchor}" dominant-baseline="central" fill="${t.color}" font-size="${n2(t.size)}" font-weight="${t.weight}" font-family="${escXml(PDF_FONT_FAMILY)}" clip-path="url(#${clipId})">${escXml(t.text)}</text>`,
    );
  }
  out.push('  </g>');
  return out.join('\n');
}
