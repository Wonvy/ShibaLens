/**
 * 框选出图 / 产品说明页排版合成、PDF 页面尺寸计算与打印辅助模块。
 */
import { DIM_FONT_FAMILY } from '@shibalens/core';
import type { PdfPageMode } from './pdf';

export type ExportFramePreset =
  | 'product'
  | 'free'
  | '1:1'
  | '3:4'
  | '4:3'
  | '16:9'
  | '9:16'
  | 'a4-portrait'
  | 'a4-landscape'
  | 'custom';

export type ExportSheetBackground = 'white' | 'transparent' | 'theme';
export type ExportHeaderPosition = 'top' | 'bottom';

export interface CropRect {
  /** 归一化 0..1，相对主视口（或四视图合并区域） */
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface ExportSheetPresetMeta {
  id: ExportFramePreset;
  /** 固定宽高比（width / height），null 表示自由比例 */
  aspect: number | null;
  pdfPageMode: PdfPageMode;
  printOrientation: 'portrait' | 'landscape' | 'auto';
}

const SQRT2 = Math.SQRT2;

export const EXPORT_FRAME_PRESETS: ExportSheetPresetMeta[] = [
  { id: 'product', aspect: null, pdfPageMode: 'fit', printOrientation: 'auto' },
  { id: 'free', aspect: null, pdfPageMode: 'fit', printOrientation: 'auto' },
  { id: 'a4-portrait', aspect: 1 / SQRT2, pdfPageMode: 'a4-portrait', printOrientation: 'portrait' },
  { id: 'a4-landscape', aspect: SQRT2, pdfPageMode: 'a4-landscape', printOrientation: 'landscape' },
  { id: '9:16', aspect: 9 / 16, pdfPageMode: 'fit', printOrientation: 'portrait' },
  { id: '16:9', aspect: 16 / 9, pdfPageMode: 'fit', printOrientation: 'landscape' },
  { id: '1:1', aspect: 1, pdfPageMode: 'fit', printOrientation: 'auto' },
  { id: '3:4', aspect: 3 / 4, pdfPageMode: 'fit', printOrientation: 'portrait' },
  { id: '4:3', aspect: 4 / 3, pdfPageMode: 'fit', printOrientation: 'landscape' },
  { id: 'custom', aspect: null, pdfPageMode: 'fit', printOrientation: 'auto' },
];

export function presetMeta(id: ExportFramePreset): ExportSheetPresetMeta {
  return EXPORT_FRAME_PRESETS.find((p) => p.id === id) ?? EXPORT_FRAME_PRESETS[0];
}

export function effectiveAspect(preset: ExportFramePreset, customWidth: number, customHeight: number): number | null {
  if (preset === 'custom') {
    if (customWidth > 0 && customHeight > 0) return customWidth / customHeight;
    return null;
  }
  return presetMeta(preset).aspect;
}

/** 在产品紧贴范围外扩柔和边距（默认四周各留 7% 视觉呼吸空间） */
export function expandBoundsWithPadding(bounds: CropRect, padRatio = 0.07): CropRect {
  const padX = Math.max(bounds.w * padRatio, 0.025);
  const padY = Math.max(bounds.h * padRatio, 0.03);
  const x1 = Math.max(0, bounds.x - padX);
  const y1 = Math.max(0, bounds.y - padY);
  const x2 = Math.min(1, bounds.x + bounds.w + padX);
  const y2 = Math.min(1, bounds.y + bounds.h + padY);
  return { x: x1, y: y1, w: Math.max(0.08, x2 - x1), h: Math.max(0.08, y2 - y1) };
}

/** 把选框围绕锚点中心调整为目标像素宽高比，同时尽量留在安全可视区内（避开顶栏） */
export function fitCropToAspect(
  anchor: CropRect,
  targetAspect: number,
  stageWidth: number,
  stageHeight: number,
  insets: { top?: number; bottom?: number } = {},
): CropRect {
  const sw = Math.max(1, stageWidth);
  const sh = Math.max(1, stageHeight);
  const safeTop = Math.max(0, Math.min(sh * 0.25, insets.top ?? 0));
  const safeBottom = Math.max(0, Math.min(sh * 0.25, insets.bottom ?? 0));
  const availH = Math.max(64, sh - safeTop - safeBottom);
  const cx = (anchor.x + anchor.w * 0.5) * sw;
  const cy = (anchor.y + anchor.h * 0.5) * sh;

  // 先尽量包住 anchor 的全部宽高，再按安全区域上限收敛
  let pxW = Math.max(anchor.w * sw, anchor.h * sh * targetAspect);
  let pxH = pxW / targetAspect;

  const maxW = sw * 0.94;
  const maxH = availH * 0.96;
  if (pxW > maxW) {
    pxW = maxW;
    pxH = pxW / targetAspect;
  }
  if (pxH > maxH) {
    pxH = maxH;
    pxW = pxH * targetAspect;
  }

  let pxX = cx - pxW * 0.5;
  let pxY = cy - pxH * 0.5;
  pxX = Math.max(0, Math.min(sw - pxW, pxX));
  pxY = Math.max(safeTop, Math.min(sh - safeBottom - pxH, pxY));
  return {
    x: pxX / sw,
    y: pxY / sh,
    w: pxW / sw,
    h: pxH / sh,
  };
}

/** 计算最终导出画布的物理像素宽高（A4 自动按 150/300 DPI，自定义按精确像素，其余按清晰度倍率） */
export function computeSheetOutputSize(params: {
  preset: ExportFramePreset;
  cropCssW: number;
  cropCssH: number;
  scale: 1 | 2 | 3;
  customWidth: number;
  customHeight: number;
  dpr?: number;
}): { width: number; height: number } {
  const { preset, cropCssW, cropCssH, scale, customWidth, customHeight } = params;
  const dpr = Math.max(1, params.dpr ?? 1);

  if (preset === 'a4-portrait') {
    if (scale === 1) return { width: 1240, height: 1754 }; // 150 DPI
    return { width: 2480, height: 3508 }; // 300 DPI 打印级
  }
  if (preset === 'a4-landscape') {
    if (scale === 1) return { width: 1754, height: 1240 };
    return { width: 3508, height: 2480 };
  }
  if (preset === 'custom') {
    const w = Math.max(160, Math.min(4096, Math.round(customWidth || 1200)));
    const h = Math.max(160, Math.min(4096, Math.round(customHeight || 1200)));
    return { width: w, height: h };
  }

  const aspect = Math.max(0.1, cropCssW / Math.max(1, cropCssH));
  const rawLong = Math.max(cropCssW, cropCssH) * Math.min(dpr, 2) * (scale === 1 ? 1 : scale === 2 ? 1.5 : 2.2);
  const minLong = scale === 1 ? 960 : scale === 2 ? 1600 : 2400;
  const targetLong = Math.min(3840, Math.max(minLong, Math.round(rawLong)));
  if (aspect >= 1) {
    return { width: targetLong, height: Math.max(64, Math.round(targetLong / aspect)) };
  }
  return { width: Math.max(64, Math.round(targetLong * aspect)), height: targetLong };
}

export interface SheetHeaderConfig {
  showViewInfo: boolean;
  viewInfoText: string;
  showTitle: boolean;
  title: string;
  subtitle: string;
  showSpecSummary: boolean;
  specSummaryText: string;
  headerPosition: ExportHeaderPosition;
}

export function hasSheetHeader(cfg: SheetHeaderConfig): boolean {
  return (
    (cfg.showViewInfo && cfg.viewInfoText.trim().length > 0) ||
    (cfg.showTitle && (cfg.title.trim().length > 0 || cfg.subtitle.trim().length > 0)) ||
    (cfg.showSpecSummary && cfg.specSummaryText.trim().length > 0)
  );
}

function isDarkColor(hex: string): boolean {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex.trim());
  if (!m) return false;
  const n = parseInt(m[1], 16);
  const r = ((n >> 16) & 255) / 255;
  const g = ((n >> 8) & 255) / 255;
  const b = (n & 255) / 255;
  return 0.2126 * r + 0.7152 * g + 0.0722 * b < 0.45;
}

function wrapTextLines(ctx: CanvasRenderingContext2D, text: string, maxWidth: number, maxLines = 3): string[] {
  const out: string[] = [];
  for (const para of text.split(/\r?\n/)) {
    const trimmed = para.trim();
    if (!trimmed) continue;
    let line = '';
    for (const ch of trimmed) {
      const test = line + ch;
      if (line && ctx.measureText(test).width > maxWidth) {
        out.push(line);
        line = ch;
        if (out.length >= maxLines) return out;
      } else {
        line = test;
      }
    }
    if (line && out.length < maxLines) out.push(line);
    if (out.length >= maxLines) break;
  }
  return out;
}

/**
 * 将裁切好的 3D 内容画布与可选标题栏 / 副标题 / 视图信息 / 尺寸规格合成为高分辨率产品单页。
 */
export function composeExportSheetCanvas(params: {
  content: HTMLCanvasElement;
  outWidth: number;
  outHeight: number;
  background: ExportSheetBackground;
  themeBackgroundColor: string;
  header: SheetHeaderConfig;
}): HTMLCanvasElement {
  const { content, outWidth, outHeight, background, themeBackgroundColor, header } = params;
  const canvas = document.createElement('canvas');
  canvas.width = outWidth;
  canvas.height = outHeight;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Canvas 2D context unavailable');

  const transparent = background === 'transparent';
  const bgHex = background === 'white' ? '#ffffff' : themeBackgroundColor || '#eef1f5';
  const dark = !transparent && isDarkColor(bgHex);

  if (!transparent) {
    ctx.fillStyle = bgHex;
    ctx.fillRect(0, 0, outWidth, outHeight);
  }

  const showBar = hasSheetHeader(header);
  const shortSide = Math.min(outWidth, outHeight);
  // 留白与字号按画幅短边等比缩放，保证 800px 详情图与 300 DPI A4 排版比例一致
  const outerPad = transparent ? 0 : Math.round(shortSide * 0.032);
  const titleFontSize = Math.max(16, Math.round(shortSide * 0.026));
  const subFontSize = Math.max(12, Math.round(shortSide * 0.0165));
  const pillFontSize = Math.max(11, Math.round(shortSide * 0.015));

  const titleText = header.showTitle ? header.title.trim() : '';
  const subtitleText = header.showTitle ? header.subtitle.trim() : '';
  const viewText = header.showViewInfo ? header.viewInfoText.trim() : '';
  const specText = header.showSpecSummary ? header.specSummaryText.trim() : '';

  const barPadX = Math.max(outerPad, Math.round(outWidth * 0.036));
  const barPadY = Math.round(shortSide * 0.022);

  // 计算右侧胶囊所需宽度与左侧副标题折行高度
  ctx.font = `600 ${pillFontSize}px ${DIM_FONT_FAMILY}`;
  const pillGap = Math.round(pillFontSize * 0.6);
  const pillPadX = Math.round(pillFontSize * 0.85);
  const pillH = Math.round(pillFontSize * 1.9);
  const viewPillW = viewText ? Math.ceil(ctx.measureText(viewText).width) + pillPadX * 2 : 0;
  const specPillW = specText ? Math.ceil(ctx.measureText(specText).width) + pillPadX * 2 : 0;
  const rightTotalW = viewPillW + specPillW + (viewPillW && specPillW ? pillGap : 0);

  const availLeftW = Math.max(120, outWidth - barPadX * 2 - (rightTotalW > 0 ? rightTotalW + Math.round(shortSide * 0.025) : 0));
  ctx.font = `400 ${subFontSize}px ${DIM_FONT_FAMILY}`;
  const subLines = subtitleText ? wrapTextLines(ctx, subtitleText, availLeftW, 3) : [];

  let barHeight = 0;
  if (showBar) {
    const leftTextH =
      (titleText ? Math.round(titleFontSize * 1.25) : 0) +
      (titleText && subLines.length ? Math.round(subFontSize * 0.4) : 0) +
      subLines.length * Math.round(subFontSize * 1.45);
    barHeight = Math.max(leftTextH, pillH) + barPadY * 2;
  }

  // 主画面内容区域
  const imgX = outerPad;
  const imgW = Math.max(16, outWidth - outerPad * 2);
  const imgY = showBar && header.headerPosition === 'top' ? barHeight + Math.round(outerPad * 0.45) : outerPad;
  const imgH = Math.max(
    16,
    outHeight - outerPad * 2 - (showBar ? barHeight + Math.round(outerPad * 0.45) : 0),
  );

  // 等比居中贴入裁切后的高清 3D 内容
  const fitScale = Math.min(imgW / content.width, imgH / content.height);
  const drawW = content.width * fitScale;
  const drawH = content.height * fitScale;
  const drawX = imgX + (imgW - drawW) * 0.5;
  const drawY = imgY + (imgH - drawH) * 0.5;
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(content, drawX, drawY, drawW, drawH);

  // 绘制顶部或底部专业信息栏（标题、副标题、视图标签、总尺寸）
  if (showBar) {
    const barY = header.headerPosition === 'top' ? 0 : outHeight - barHeight;
    const inkPrimary = dark ? '#f1f5f9' : '#141821';
    const inkMuted = dark ? '#94a3b8' : '#5b6474';
    const divider = dark ? 'rgba(255, 255, 255, 0.14)' : 'rgba(20, 24, 33, 0.12)';
    const pillBg = dark ? 'rgba(255, 255, 255, 0.1)' : 'rgba(20, 24, 33, 0.06)';
    const pillBorder = dark ? 'rgba(255, 255, 255, 0.18)' : 'rgba(20, 24, 33, 0.14)';

    if (transparent) {
      // 透明 PNG 时给信息栏铺一层轻柔半透明纸卡底色，确保粘贴到深/浅色详情页都清晰可读
      ctx.fillStyle = 'rgba(255, 255, 255, 0.88)';
      ctx.fillRect(0, barY, outWidth, barHeight);
    }

    // 细分隔线
    ctx.strokeStyle = divider;
    ctx.lineWidth = Math.max(1, Math.round(shortSide * 0.0014));
    const sepY = header.headerPosition === 'top' ? barY + barHeight - 0.5 : barY + 0.5;
    ctx.beginPath();
    ctx.moveTo(barPadX, sepY);
    ctx.lineTo(outWidth - barPadX, sepY);
    ctx.stroke();

    // 左侧：主标题 + 副标题
    const leftBlockH =
      (titleText ? Math.round(titleFontSize * 1.25) : 0) +
      (titleText && subLines.length ? Math.round(subFontSize * 0.4) : 0) +
      subLines.length * Math.round(subFontSize * 1.45);
    let cursorY = barY + Math.max(barPadY, (barHeight - leftBlockH) * 0.5);
    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    if (titleText) {
      ctx.font = `700 ${titleFontSize}px ${DIM_FONT_FAMILY}`;
      ctx.fillStyle = inkPrimary;
      ctx.fillText(titleText, barPadX, cursorY, availLeftW);
      cursorY += Math.round(titleFontSize * 1.25) + (subLines.length ? Math.round(subFontSize * 0.4) : 0);
    }
    if (subLines.length) {
      ctx.font = `400 ${subFontSize}px ${DIM_FONT_FAMILY}`;
      ctx.fillStyle = inkMuted;
      for (const line of subLines) {
        ctx.fillText(line, barPadX, cursorY, availLeftW);
        cursorY += Math.round(subFontSize * 1.45);
      }
    }

    // 右侧：视图信息 + 总尺寸胶囊（垂直居中）
    let rightX = outWidth - barPadX;
    const pillY = barY + (barHeight - pillH) * 0.5;
    const drawPill = (label: string, w: number, accent: boolean) => {
      const px = rightX - w;
      ctx.beginPath();
      ctx.roundRect(px, pillY, w, pillH, Math.round(pillH * 0.35));
      ctx.fillStyle = accent ? (dark ? 'rgba(77, 163, 255, 0.2)' : 'rgba(13, 124, 255, 0.1)') : pillBg;
      ctx.fill();
      ctx.strokeStyle = accent ? (dark ? 'rgba(77, 163, 255, 0.45)' : 'rgba(13, 124, 255, 0.3)') : pillBorder;
      ctx.lineWidth = Math.max(1, Math.round(shortSide * 0.0012));
      ctx.stroke();
      ctx.font = `600 ${pillFontSize}px ${DIM_FONT_FAMILY}`;
      ctx.fillStyle = accent ? (dark ? '#7cc0ff' : '#0b63d1') : inkPrimary;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(label, px + w * 0.5, pillY + pillH * 0.5 + 0.5);
      rightX = px - pillGap;
    };
    if (viewText) drawPill(viewText, viewPillW, true);
    if (specText) drawPill(specText, specPillW, false);
  }

  return canvas;
}

export function canvasToBlob(canvas: HTMLCanvasElement, type: 'image/png' | 'image/jpeg', quality = 0.94): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('Canvas toBlob failed'))), type, quality);
  });
}

/** 通过隐藏 iframe 调起系统原生打印对话框，仅打印排版好的高清产品页 */
export async function printCanvasSheet(
  canvas: HTMLCanvasElement,
  orientation: 'portrait' | 'landscape' | 'auto',
  title: string,
): Promise<void> {
  const blob = await canvasToBlob(canvas, 'image/png');
  const url = URL.createObjectURL(blob);
  const pageSize =
    orientation === 'portrait' ? 'A4 portrait' : orientation === 'landscape' ? 'A4 landscape' : 'auto';

  const iframe = document.createElement('iframe');
  iframe.style.position = 'fixed';
  iframe.style.right = '0';
  iframe.style.bottom = '0';
  iframe.style.width = '1px';
  iframe.style.height = '1px';
  iframe.style.opacity = '0';
  iframe.style.pointerEvents = 'none';
  iframe.style.border = '0';
  document.body.appendChild(iframe);

  const cleanup = () => {
    window.setTimeout(() => {
      iframe.remove();
      URL.revokeObjectURL(url);
    }, 1000);
  };

  const doc = iframe.contentDocument;
  const win = iframe.contentWindow;
  if (!doc || !win) {
    cleanup();
    throw new Error('Print frame unavailable');
  }

  const esc = (s: string) => s.replace(/[<>&"]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;' })[c]!);
  doc.open();
  doc.write(`<!doctype html>
<html>
<head>
  <meta charset="utf-8" />
  <title>${esc(title)}</title>
  <style>
    @page { size: ${pageSize}; margin: 0; }
    * { box-sizing: border-box; }
    html, body { margin: 0; padding: 0; width: 100%; height: 100%; background: #fff; }
    body { display: flex; align-items: center; justify-content: center; }
    img { max-width: 100%; max-height: 100%; width: auto; height: auto; object-fit: contain; display: block; }
  </style>
</head>
<body>
  <img id="sheet" src="${url}" alt="" />
</body>
</html>`);
  doc.close();

  await new Promise<void>((resolve, reject) => {
    const img = doc.getElementById('sheet') as HTMLImageElement | null;
    if (!img) return reject(new Error('Print image missing'));
    const done = () => {
      win.addEventListener('afterprint', cleanup, { once: true });
      try {
        win.focus();
        win.print();
        // 部分浏览器 / WebView 不触发 afterprint，兜底清理
        window.setTimeout(cleanup, 60_000);
        resolve();
      } catch (err) {
        cleanup();
        reject(err);
      }
    };
    if (img.complete) done();
    else {
      img.onload = done;
      img.onerror = () => {
        cleanup();
        reject(new Error('Failed to load print preview image'));
      };
    }
  });
}
