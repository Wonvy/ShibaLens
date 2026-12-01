import type { AnnotationKind, PlayerAnnotation, PlayerConfig, PlayerLabel } from './types';

const A4 = { long: 841.89, short: 595.28 };
const enc = new TextEncoder();
const n2 = (v: number) => (Math.round(v * 100) / 100).toString();

function pdfText(s: string): string {
  let hex = 'FEFF';
  for (const ch of s) {
    const code = ch.codePointAt(0)!;
    const units = code > 0xffff ? [0xd800 + ((code - 0x10000) >> 10), 0xdc00 + ((code - 0x10000) & 0x3ff)] : [code];
    for (const u of units) hex += u.toString(16).padStart(4, '0').toUpperCase();
  }
  return `<${hex}>`;
}

/** 零依赖多页 JPEG PDF 打包（与主程序 pdf.ts 保持一致） */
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

const escapeHtml = (s: string) => s.replace(/[<>&"]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;' })[c]!);

/** 将客户新增/修改后的标注写回独立 HTML，发回给设计师即可三维定位每一条意见 */
export function buildUpdatedHtml(
  config: PlayerConfig,
  annotations: PlayerAnnotation[],
  modelBase64: string,
  playerScript: string,
): Blob {
  const nextConfig: PlayerConfig = { ...config, annotations };
  const json = JSON.stringify(nextConfig).replace(/</g, '\\u003c');
  const script = playerScript.replace(/<\/script/gi, '<\\/script');
  const head = [
    '<!doctype html>',
    `<html lang="${escapeHtml(nextConfig.lang || 'zh-CN')}">`,
    '<head>',
    '<meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">',
    `<meta name="generator" content="${escapeHtml(nextConfig.generator ?? 'ShibaLens')}">`,
    `<title>${escapeHtml(nextConfig.name || 'ShibaLens')}</title>`,
    '</head>',
    '<body>',
    `<script type="application/json" id="sl-config">${json}</script>`,
    '<script type="application/octet-stream" id="sl-model">',
  ].join('\n');
  return new Blob([head, modelBase64, '</script>\n<script id="sl-player">', script, '</script>\n</body>\n</html>\n'], { type: 'text/html' });
}

/** 将当前标注导出为结构化 Markdown 说明文本 */
export function annotationsToMarkdown(config: PlayerConfig, annotations: PlayerAnnotation[]): string {
  const L = (k: PlayerLabel) => config.labels?.[k] ?? k;
  const kindLabel: Record<AnnotationKind, string> = {
    note: L('kindNote'),
    change: L('kindChange'),
    approved: L('kindApproved'),
  };
  const lines: string[] = [`# ${config.name}`];
  if (config.subtitle) lines.push('', `> ${config.subtitle}`);
  lines.push('', `- Date: ${new Date().toISOString().slice(0, 10)}`, `- ${L('annotations')}: ${annotations.length}`);
  if (!annotations.length) {
    lines.push('', `_${L('pdfNoPins')}_`);
    return lines.join('\n');
  }
  lines.push('');
  annotations.forEach((ann, idx) => {
    const title = ann.title.trim() || `#${idx + 1}`;
    lines.push(`## ${idx + 1}. [${kindLabel[ann.kind]}] ${title}`);
    const meta: string[] = [];
    if (ann.partName) meta.push(`${L('pdfPart')}: ${ann.partName}`);
    meta.push(`${L('pdfExplode')}: ${Math.round((ann.explode ?? 0) * 100)}%`);
    lines.push(`- ${meta.join(' | ')}`);
    if (ann.body.trim()) lines.push('', ann.body.trim());
    lines.push('');
  });
  return lines.join('\n');
}

const FONT = '-apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", "Noto Sans SC", sans-serif';
const KIND_COLORS: Record<AnnotationKind, { bg: string; fg: string }> = {
  note: { bg: '#e8f0ff', fg: '#2558d9' },
  change: { bg: '#fff1e5', fg: '#d95800' },
  approved: { bg: '#e6f7ee', fg: '#128a46' },
};

function wrapLines(ctx: CanvasRenderingContext2D, text: string, maxWidth: number, maxLines: number): string[] {
  const lines: string[] = [];
  for (const para of text.replace(/\r/g, '').split('\n')) {
    if (!para) {
      if (lines.length < maxLines) lines.push('');
      continue;
    }
    let cur = '';
    for (const ch of para) {
      const next = cur + ch;
      if (ctx.measureText(next).width > maxWidth && cur) {
        lines.push(cur);
        if (lines.length >= maxLines) return lines;
        cur = ch === ' ' ? '' : ch;
      } else {
        cur = next;
      }
    }
    if (cur && lines.length < maxLines) lines.push(cur);
    if (lines.length >= maxLines) break;
  }
  return lines;
}

function roundRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number): void {
  ctx.beginPath();
  ctx.roundRect(x, y, w, h, r);
}

function canvasToJpegBytes(canvas: HTMLCanvasElement): Promise<Uint8Array> {
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      async (blob) => {
        if (!blob) return reject(new Error('canvas jpeg failed'));
        resolve(new Uint8Array(await blob.arrayBuffer()));
      },
      'image/jpeg',
      0.91,
    );
  });
}

function drawContained(
  ctx: CanvasRenderingContext2D,
  img: HTMLCanvasElement | HTMLImageElement,
  x: number,
  y: number,
  w: number,
  h: number,
): { dx: number; dy: number; dw: number; dh: number } | null {
  const iw = img instanceof HTMLImageElement ? img.naturalWidth || img.width : img.width;
  const ih = img instanceof HTMLImageElement ? img.naturalHeight || img.height : img.height;
  if (!iw || !ih) return null;
  const s = Math.min(w / iw, h / ih);
  const dw = iw * s;
  const dh = ih * s;
  const dx = x + (w - dw) / 2;
  const dy = y + (h - dh) / 2;
  ctx.drawImage(img, dx, dy, dw, dh);
  return { dx, dy, dw, dh };
}

function loadDataUrlImage(src?: string): Promise<HTMLImageElement | null> {
  if (!src) return Promise.resolve(null);
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => resolve(null);
    img.src = src;
  });
}

/** 生成多页 A4 图文说明 PDF：封面总览 + 目录，以及每条三维标注的特写与批注卡片 */
export async function buildAnnotationReportPdf(options: {
  config: PlayerConfig;
  annotations: PlayerAnnotation[];
  captureOverview: () => Promise<HTMLCanvasElement>;
  captureAnnotation: (ann: PlayerAnnotation, index: number) => Promise<HTMLCanvasElement>;
  onProgress?: (done: number, total: number) => void;
}): Promise<Blob> {
  const { config, annotations, captureOverview, captureAnnotation, onProgress } = options;
  const L = (k: PlayerLabel) => config.labels?.[k] ?? k;
  const kindLabel: Record<AnnotationKind, string> = {
    note: L('kindNote'),
    change: L('kindChange'),
    approved: L('kindApproved'),
  };

  const W = 1240;
  const H = 1754;
  const M = 68;
  const totalSteps = 1 + annotations.length;
  let doneSteps = 0;

  const newPage = () => {
    const c = document.createElement('canvas');
    c.width = W;
    c.height = H;
    const ctx = c.getContext('2d')!;
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, W, H);
    return { canvas: c, ctx };
  };

  const drawFooter = (ctx: CanvasRenderingContext2D, pageNo: number, totalPages: number) => {
    ctx.fillStyle = '#9aa3b4';
    ctx.font = `500 20px ${FONT}`;
    ctx.textBaseline = 'middle';
    ctx.textAlign = 'left';
    ctx.fillText(L('madeWith'), M, H - 40);
    ctx.textAlign = 'right';
    ctx.fillText(`${L('pdfPage')} ${pageNo} / ${totalPages}`, W - M, H - 40);
    ctx.textAlign = 'left';
  };

  const detailPages = Math.ceil(annotations.length / 2);
  const totalPages = 1 + detailPages;
  const pages: { data: Uint8Array; width: number; height: number }[] = [];

  // ── 封面总览页
  const cover = newPage();
  const cctx = cover.ctx;
  cctx.fillStyle = '#141923';
  cctx.font = `700 40px ${FONT}`;
  cctx.textBaseline = 'top';
  cctx.fillText(config.name || 'ShibaLens', M, 64, W - M * 2 - 220);

  cctx.fillStyle = '#687387';
  cctx.font = `500 22px ${FONT}`;
  const subParts = [config.subtitle, new Date().toISOString().slice(0, 10), `${L('annotations')}: ${annotations.length}`].filter(Boolean);
  cctx.fillText(subParts.join('  ·  '), M, 120, W - M * 2);

  cctx.strokeStyle = '#e5e9f0';
  cctx.lineWidth = 2;
  cctx.beginPath();
  cctx.moveTo(M, 166);
  cctx.lineTo(W - M, 166);
  cctx.stroke();

  cctx.fillStyle = '#2f6bff';
  cctx.font = `600 24px ${FONT}`;
  cctx.fillText(L('pdfOverview'), M, 190);

  const overviewBox = { x: M, y: 232, w: W - M * 2, h: 720 };
  cctx.fillStyle = '#f6f8fb';
  roundRect(cctx, overviewBox.x, overviewBox.y, overviewBox.w, overviewBox.h, 18);
  cctx.fill();
  cctx.strokeStyle = '#e3e8f0';
  cctx.stroke();

  const overviewShot = await captureOverview();
  cctx.save();
  roundRect(cctx, overviewBox.x + 2, overviewBox.y + 2, overviewBox.w - 4, overviewBox.h - 4, 16);
  cctx.clip();
  drawContained(cctx, overviewShot, overviewBox.x + 6, overviewBox.y + 6, overviewBox.w - 12, overviewBox.h - 12);
  cctx.restore();
  onProgress?.(++doneSteps, totalSteps);

  // 封面底部目录清单
  let listY = 990;
  if (!annotations.length) {
    cctx.fillStyle = '#7b8597';
    cctx.font = `500 24px ${FONT}`;
    cctx.fillText(L('pdfNoPins'), M, listY);
  } else {
    const shown = annotations.slice(0, 9);
    for (let i = 0; i < shown.length; i++) {
      const ann = shown[i];
      const badge = KIND_COLORS[ann.kind];
      cctx.fillStyle = badge.fg;
      cctx.beginPath();
      cctx.arc(M + 18, listY + 20, 16, 0, Math.PI * 2);
      cctx.fill();
      cctx.fillStyle = '#ffffff';
      cctx.font = `700 18px ${FONT}`;
      cctx.textAlign = 'center';
      cctx.textBaseline = 'middle';
      cctx.fillText(String(i + 1), M + 18, listY + 21);

      cctx.textAlign = 'left';
      cctx.fillStyle = badge.bg;
      roundRect(cctx, M + 48, listY + 4, 98, 32, 8);
      cctx.fill();
      cctx.fillStyle = badge.fg;
      cctx.font = `600 17px ${FONT}`;
      cctx.textAlign = 'center';
      cctx.fillText(kindLabel[ann.kind], M + 97, listY + 21, 90);

      cctx.textAlign = 'left';
      cctx.fillStyle = '#18202c';
      cctx.font = `600 22px ${FONT}`;
      const titleText = ann.title.trim() || `#${i + 1}`;
      cctx.fillText(titleText, M + 162, listY + 21, 480);

      cctx.fillStyle = '#687387';
      cctx.font = `400 20px ${FONT}`;
      const summary = ann.body.replace(/\s+/g, ' ').trim();
      if (summary) cctx.fillText(summary, M + 660, listY + 21, W - M - (M + 660));

      listY += 58;
      cctx.strokeStyle = '#eef1f6';
      cctx.lineWidth = 1;
      cctx.beginPath();
      cctx.moveTo(M, listY - 8);
      cctx.lineTo(W - M, listY - 8);
      cctx.stroke();
    }
    if (annotations.length > shown.length) {
      cctx.fillStyle = '#687387';
      cctx.font = `500 20px ${FONT}`;
      cctx.textBaseline = 'top';
      cctx.fillText(`+${annotations.length - shown.length} ...`, M, listY + 6);
    }
  }
  drawFooter(cctx, 1, totalPages);
  pages.push({ data: await canvasToJpegBytes(cover.canvas), width: W, height: H });

  // ── 批注详情页（每页 2 张卡片）
  for (let p = 0; p < detailPages; p++) {
    const page = newPage();
    const ctx = page.ctx;
    for (let slot = 0; slot < 2; slot++) {
      const idx = p * 2 + slot;
      const ann = annotations[idx];
      if (!ann) break;
      const cardTop = 64 + slot * 804;
      const cardH = 768;
      const cardW = W - M * 2;
      const badge = KIND_COLORS[ann.kind];

      ctx.fillStyle = '#ffffff';
      roundRect(ctx, M, cardTop, cardW, cardH, 18);
      ctx.fill();
      ctx.strokeStyle = '#dde3ed';
      ctx.lineWidth = 2;
      ctx.stroke();

      // 序号圆点
      ctx.fillStyle = badge.fg;
      ctx.beginPath();
      ctx.arc(M + 40, cardTop + 42, 18, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#ffffff';
      ctx.font = `700 20px ${FONT}`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(String(idx + 1), M + 40, cardTop + 43);

      // 状态徽章
      ctx.fillStyle = badge.bg;
      roundRect(ctx, M + 72, cardTop + 25, 108, 34, 9);
      ctx.fill();
      ctx.fillStyle = badge.fg;
      ctx.font = `600 18px ${FONT}`;
      ctx.fillText(kindLabel[ann.kind], M + 126, cardTop + 43, 98);

      // 标题与元数据
      ctx.textAlign = 'left';
      ctx.fillStyle = '#141923';
      ctx.font = `700 26px ${FONT}`;
      ctx.fillText(ann.title.trim() || `#${idx + 1}`, M + 196, cardTop + 43, cardW - 220);

      const meta: string[] = [];
      if (ann.partName) meta.push(`${L('pdfPart')}: ${ann.partName}`);
      meta.push(`${L('pdfExplode')}: ${Math.round((ann.explode ?? 0) * 100)}%`);
      ctx.fillStyle = '#687387';
      ctx.font = `500 19px ${FONT}`;
      ctx.textBaseline = 'top';
      ctx.fillText(meta.join('   ·   '), M + 28, cardTop + 74, cardW - 56);

      // 视角截图
      const shotRect = { x: M + 24, y: cardTop + 112, w: cardW - 48, h: 480 };
      ctx.fillStyle = '#f5f7fb';
      roundRect(ctx, shotRect.x, shotRect.y, shotRect.w, shotRect.h, 12);
      ctx.fill();
      ctx.strokeStyle = '#e6ebf3';
      ctx.stroke();

      const shot = await captureAnnotation(ann, idx + 1);
      ctx.save();
      roundRect(ctx, shotRect.x + 2, shotRect.y + 2, shotRect.w - 4, shotRect.h - 4, 10);
      ctx.clip();
      const placed = drawContained(ctx, shot, shotRect.x + 4, shotRect.y + 4, shotRect.w - 8, shotRect.h - 8);
      if (placed && ann.box) {
        const [bx, by, bw, bh] = ann.box;
        const rx = placed.dx + bx * placed.dw;
        const ry = placed.dy + by * placed.dh;
        const rw = Math.max(18, bw * placed.dw);
        const rh = Math.max(18, bh * placed.dh);

        // 轻度聚光暗角：突出整机截图中的框选区域
        ctx.fillStyle = 'rgba(15, 23, 42, 0.22)';
        ctx.beginPath();
        ctx.rect(placed.dx, placed.dy, placed.dw, placed.dh);
        ctx.rect(rx, ry, rw, rh);
        ctx.fill('evenodd');

        ctx.strokeStyle = badge.fg;
        ctx.lineWidth = 3;
        roundRect(ctx, rx, ry, rw, rh, 6);
        ctx.stroke();

        const cx = Math.max(placed.dx + 16, rx);
        const cy = Math.max(placed.dy + 16, ry);
        ctx.fillStyle = badge.fg;
        ctx.beginPath();
        ctx.arc(cx, cy, 13, 0, Math.PI * 2);
        ctx.fill();
        ctx.strokeStyle = '#ffffff';
        ctx.lineWidth = 2;
        ctx.stroke();
        ctx.fillStyle = '#ffffff';
        ctx.font = `700 15px ${FONT}`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(String(idx + 1), cx, cy + 1);
        ctx.textAlign = 'left';
      }
      ctx.restore();
      onProgress?.(++doneSteps, totalSteps);

      // 详细文字说明 + 框选局部缩略图
      const thumbImg = await loadDataUrlImage(ann.thumbnail);
      const bodyMaxW = thumbImg ? cardW - 56 - 244 : cardW - 56;
      ctx.fillStyle = '#252d3d';
      ctx.font = `400 22px ${FONT}`;
      ctx.textBaseline = 'top';
      const bodyLines = wrapLines(ctx, ann.body.trim() || '-', bodyMaxW, 4);
      bodyLines.forEach((line, li) => {
        ctx.fillText(line, M + 28, cardTop + 612 + li * 34);
      });
      if (thumbImg) {
        const tx = M + cardW - 24 - 224;
        const ty = cardTop + 608;
        ctx.fillStyle = '#f5f7fb';
        roundRect(ctx, tx, ty, 224, 136, 10);
        ctx.fill();
        ctx.strokeStyle = badge.fg;
        ctx.lineWidth = 2;
        ctx.stroke();
        ctx.save();
        roundRect(ctx, tx + 2, ty + 2, 220, 132, 8);
        ctx.clip();
        drawContained(ctx, thumbImg, tx + 3, ty + 3, 218, 130);
        ctx.restore();
      }
    }
    drawFooter(ctx, p + 2, totalPages);
    pages.push({ data: await canvasToJpegBytes(page.canvas), width: W, height: H });
  }

  return jpegPagesToPdf(pages, A4.short, A4.long, `${config.name || 'ShibaLens'} - ${L('annotations')}`);
}
