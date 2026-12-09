import type { ScreenAnchor } from '@shibalens/core';

export type AssemblyTextStyle = 'bottom' | 'top' | 'callout';

export interface AssemblyCaptionPayload {
  /** 步骤徽章，例如 "3 / 12" 或 "12 / 12" */
  badge: string;
  /** 零件名称（或完成标题） */
  title: string;
  /** 零件说明（可为空） */
  description: string;
  /** 整段动画进度 0..1 */
  progress: number;
  /** 文本显示样式 */
  style: AssemblyTextStyle;
  /** 当前零件在画面中的归一化投影点（callout 样式用） */
  anchor?: ScreenAnchor | null;
  /** 是否处于完成状态 */
  completed?: boolean;
}

const FONT_FAMILY =
  "-apple-system, BlinkMacSystemFont, 'Segoe UI', 'PingFang SC', 'Hiragino Sans GB', 'Microsoft YaHei', 'Noto Sans SC', sans-serif";

function parseHexLuminance(hex: string): number {
  const clean = hex.replace('#', '').trim();
  const full = clean.length === 3 ? clean.split('').map((c) => c + c).join('') : clean;
  if (full.length < 6) return 0.9;
  const v = parseInt(full.slice(0, 6), 16);
  if (!Number.isFinite(v)) return 0.9;
  const r = ((v >>> 16) & 255) / 255;
  const g = ((v >>> 8) & 255) / 255;
  const b = (v & 255) / 255;
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function roundRectPath(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number): void {
  const radius = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.lineTo(x + w - radius, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + radius);
  ctx.lineTo(x + w, y + h - radius);
  ctx.quadraticCurveTo(x + w, y + h, x + w - radius, y + h);
  ctx.lineTo(x + radius, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - radius);
  ctx.lineTo(x, y + radius);
  ctx.quadraticCurveTo(x, y, x + radius, y);
  ctx.closePath();
}

/**
 * 面向中英文混排的 Canvas 文本折行：支持换行符、空格断词与 CJK 逐字换行，超出 maxLines 自动省略号截断。
 */
export function wrapCanvasText(
  measure: (text: string) => number,
  text: string,
  maxWidth: number,
  maxLines = 3,
): string[] {
  const raw = text.trim();
  if (!raw || maxWidth <= 0 || maxLines <= 0) return [];

  const lines: string[] = [];
  const paragraphs = raw.split(/\r?\n/);

  const truncate = (s: string) => {
    let out = s;
    while (out.length > 1 && measure(`${out}…`) > maxWidth) {
      out = out.slice(0, -1);
    }
    return `${out}…`;
  };

  for (const para of paragraphs) {
    const trimmed = para.trim();
    if (!trimmed) continue;
    let cur = '';
    for (const ch of trimmed) {
      const next = cur + ch;
      if (measure(next) <= maxWidth) {
        cur = next;
      } else {
        if (cur) {
          if (lines.length === maxLines - 1) {
            lines.push(truncate(cur));
            return lines;
          }
          lines.push(cur);
          cur = ch.trimStart();
        } else {
          cur = ch;
        }
      }
    }
    if (cur) {
      if (lines.length === maxLines - 1 && paragraphs.indexOf(para) < paragraphs.length - 1) {
        lines.push(truncate(cur));
        return lines;
      }
      lines.push(cur);
      if (lines.length >= maxLines) return lines;
    }
  }
  return lines;
}

/**
 * 在导出帧画布上叠加当前插入零件的名称、说明与进度条（可选 3D 跟随引线标注）。
 */
export function drawAssemblyCaption(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  payload: AssemblyCaptionPayload,
  backgroundHex: string,
): void {
  const titleText = payload.title.trim();
  const descText = payload.description.trim();
  if (!titleText && !descText) return;

  const dark = parseHexLuminance(backgroundHex) < 0.45;
  const scale = Math.max(0.72, Math.min(1.5, width / 720));

  const padX = Math.round(14 * scale);
  const padY = Math.round(10 * scale);
  const radius = Math.round(11 * scale);
  const margin = Math.round(16 * scale);
  const gap = Math.round(8 * scale);

  const badgeFontSize = Math.round(11 * scale);
  const titleFontSize = Math.round(14 * scale);
  const descFontSize = Math.round(12 * scale);
  const descLineHeight = Math.round(17 * scale);

  const badgeFont = `700 ${badgeFontSize}px ${FONT_FAMILY}`;
  const titleFont = `600 ${titleFontSize}px ${FONT_FAMILY}`;
  const descFont = `400 ${descFontSize}px ${FONT_FAMILY}`;

  const useCallout = payload.style === 'callout' && !payload.completed && !!payload.anchor?.visible;
  const maxCardW = Math.round(Math.min(width - margin * 2, (useCallout ? 320 : 460) * scale));
  const innerMaxW = Math.max(80, maxCardW - padX * 2);

  ctx.save();

  // 测量步骤徽章与标题
  ctx.font = badgeFont;
  const badgePadX = Math.round(7 * scale);
  const badgeH = Math.round(20 * scale);
  const badgeW = payload.badge ? Math.ceil(ctx.measureText(payload.badge).width) + badgePadX * 2 : 0;

  ctx.font = titleFont;
  const titleAvailW = Math.max(40, innerMaxW - (badgeW > 0 ? badgeW + gap : 0));
  const titleLines = wrapCanvasText((s) => ctx.measureText(s).width, titleText, titleAvailW, 1);
  const shownTitle = titleLines[0] ?? '';
  const titleW = Math.ceil(ctx.measureText(shownTitle).width);
  const headerW = (badgeW > 0 ? badgeW + gap : 0) + titleW;

  // 测量说明多行文本
  ctx.font = descFont;
  const descLines = descText ? wrapCanvasText((s) => ctx.measureText(s).width, descText, innerMaxW, 3) : [];
  let maxDescW = 0;
  for (const line of descLines) {
    maxDescW = Math.max(maxDescW, Math.ceil(ctx.measureText(line).width));
  }

  const contentW = Math.max(headerW, maxDescW, Math.round(140 * scale));
  const cardW = Math.min(maxCardW, contentW + padX * 2);
  const headerH = Math.max(badgeH, Math.round(titleFontSize * 1.25));
  const descBlockH = descLines.length > 0 ? Math.round(6 * scale) + descLines.length * descLineHeight : 0;
  const barH = Math.max(2, Math.round(3 * scale));
  const cardH = padY * 2 + headerH + descBlockH + barH;

  let cardX = Math.round((width - cardW) / 2);
  let cardY = payload.style === 'top' ? margin : height - cardH - margin;

  let anchorX = 0;
  let anchorY = 0;
  if (useCallout && payload.anchor) {
    anchorX = Math.round(payload.anchor.x * width);
    anchorY = Math.round(payload.anchor.y * height);
    const offsetX = Math.round(32 * scale);
    const offsetY = Math.round(28 * scale);
    const preferRight = anchorX < width * 0.55;
    const preferUp = anchorY > height * 0.38;
    cardX = preferRight ? anchorX + offsetX : anchorX - offsetX - cardW;
    cardY = preferUp ? anchorY - offsetY - cardH : anchorY + offsetY;
    cardX = Math.max(margin, Math.min(width - cardW - margin, cardX));
    cardY = Math.max(margin, Math.min(height - cardH - margin, cardY));
  }

  const accent = payload.completed ? (dark ? '#34d399' : '#12a150') : dark ? '#6b97ff' : '#2f6bff';
  const accentSoft = payload.completed
    ? dark
      ? 'rgba(52, 211, 153, 0.18)'
      : 'rgba(18, 161, 80, 0.14)'
    : dark
      ? 'rgba(107, 151, 255, 0.2)'
      : 'rgba(47, 107, 255, 0.13)';
  const cardBg = dark ? 'rgba(24, 28, 36, 0.88)' : 'rgba(255, 255, 255, 0.92)';
  const cardBorder = dark ? 'rgba(255, 255, 255, 0.16)' : 'rgba(22, 32, 54, 0.14)';
  const titleColor = dark ? '#f1f4f9' : '#1a2130';
  const descColor = dark ? '#b2bac8' : '#586274';

  // Callout 引线与锚点
  if (useCallout) {
    const attachX = anchorX < cardX ? cardX : anchorX > cardX + cardW ? cardX + cardW : cardX + cardW / 2;
    const attachY = Math.max(cardY + radius, Math.min(cardY + cardH - radius, anchorY));
    const elbowX = anchorX + (attachX - anchorX) * 0.45;

    ctx.save();
    ctx.strokeStyle = accent;
    ctx.lineWidth = Math.max(1.5, 1.8 * scale);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.beginPath();
    ctx.moveTo(anchorX, anchorY);
    ctx.lineTo(elbowX, attachY);
    ctx.lineTo(attachX, attachY);
    ctx.stroke();

    // 锚点圆环
    ctx.fillStyle = accent;
    ctx.beginPath();
    ctx.arc(anchorX, anchorY, Math.max(3.5, 4.2 * scale), 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = dark ? '#181c24' : '#ffffff';
    ctx.lineWidth = Math.max(1.5, 1.8 * scale);
    ctx.stroke();
    ctx.restore();
  }

  // 卡片底板与阴影
  ctx.save();
  ctx.shadowColor = dark ? 'rgba(0, 0, 0, 0.45)' : 'rgba(20, 32, 56, 0.16)';
  ctx.shadowBlur = Math.round(14 * scale);
  ctx.shadowOffsetY = Math.round(4 * scale);
  roundRectPath(ctx, cardX, cardY, cardW, cardH, radius);
  ctx.fillStyle = cardBg;
  ctx.fill();
  ctx.restore();

  roundRectPath(ctx, cardX, cardY, cardW, cardH, radius);
  ctx.strokeStyle = cardBorder;
  ctx.lineWidth = 1;
  ctx.stroke();

  // 裁剪卡片内底部进度条
  ctx.save();
  roundRectPath(ctx, cardX, cardY, cardW, cardH, radius);
  ctx.clip();
  ctx.fillStyle = dark ? 'rgba(255, 255, 255, 0.08)' : 'rgba(22, 32, 54, 0.07)';
  ctx.fillRect(cardX, cardY + cardH - barH, cardW, barH);
  ctx.fillStyle = accent;
  ctx.fillRect(cardX, cardY + cardH - barH, Math.round(cardW * Math.max(0, Math.min(1, payload.progress))), barH);
  ctx.restore();

  // 徽章
  const headerCenterY = cardY + padY + headerH / 2;
  let cursorX = cardX + padX;
  if (badgeW > 0) {
    const badgeY = Math.round(headerCenterY - badgeH / 2);
    roundRectPath(ctx, cursorX, badgeY, badgeW, badgeH, Math.round(6 * scale));
    ctx.fillStyle = accentSoft;
    ctx.fill();
    ctx.font = badgeFont;
    ctx.fillStyle = accent;
    ctx.textBaseline = 'middle';
    ctx.textAlign = 'center';
    ctx.fillText(payload.badge, cursorX + badgeW / 2, headerCenterY + 0.5);
    cursorX += badgeW + gap;
  }

  // 零件名称
  ctx.font = titleFont;
  ctx.fillStyle = titleColor;
  ctx.textBaseline = 'middle';
  ctx.textAlign = 'left';
  ctx.fillText(shownTitle, cursorX, headerCenterY + 0.5);

  // 零件说明
  if (descLines.length > 0) {
    ctx.font = descFont;
    ctx.fillStyle = descColor;
    ctx.textBaseline = 'top';
    let y = cardY + padY + headerH + Math.round(6 * scale);
    for (const line of descLines) {
      ctx.fillText(line, cardX + padX, y);
      y += descLineHeight;
    }
  }

  ctx.restore();
}
