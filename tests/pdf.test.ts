import { describe, expect, it } from 'vitest';
import type { LineArt } from '@shibalens/core';
import { computeBomColumns } from '../apps/web/src/export/bom';
import { lineArtToPdf, lineArtToPreviewSvg } from '../apps/web/src/export/pdf';
import {
  buildPdfFrameLayout,
  DEFAULT_PDF_PREFS,
  MM_TO_PT,
  resolvePaperSize,
  resolvePdfStroke,
  type PdfFrameConfig,
  type PdfFrameLabels,
  type PdfLineConfig,
} from '../apps/web/src/export/pdfTemplate';

const LABELS: PdfFrameLabels = {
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

const SAMPLE_ART: LineArt = {
  width: 400,
  height: 300,
  views: [
    {
      x: 0,
      y: 0,
      width: 400,
      height: 300,
      paths: [
        { kind: 'silhouette', points: [20, 20, 380, 20, 380, 280, 20, 280, 20, 20] },
        { kind: 'crease', points: [20, 150, 380, 150] },
        { kind: 'tangent', points: [100, 20, 100, 280] },
      ],
    },
  ],
};

describe('PDF paper sizes, line styles & drawing frame templates', () => {
  it('resolves standard ISO/Letter and custom mm paper dimensions accurately', () => {
    const a4Land = resolvePaperSize(
      { paperSize: 'A4', orientation: 'auto', customWidthMm: 297, customHeightMm: 210, marginMm: 10 },
      1.5,
    );
    expect(a4Land.orientation).toBe('landscape');
    expect(a4Land.widthMm).toBe(297);
    expect(a4Land.heightMm).toBe(210);
    expect(a4Land.pw).toBeCloseTo(297 * MM_TO_PT, 2);
    expect(a4Land.ph).toBeCloseTo(210 * MM_TO_PT, 2);

    const a3Port = resolvePaperSize(
      { paperSize: 'A3', orientation: 'portrait', customWidthMm: 297, customHeightMm: 210, marginMm: 12 },
      1.8,
    );
    expect(a3Port.orientation).toBe('portrait');
    expect(a3Port.widthMm).toBe(297);
    expect(a3Port.heightMm).toBe(420);

    const custom = resolvePaperSize(
      { paperSize: 'custom', orientation: 'landscape', customWidthMm: 150, customHeightMm: 300, marginMm: 8 },
      1,
    );
    expect(custom.widthMm).toBe(300);
    expect(custom.heightMm).toBe(150);
    expect(custom.marginPt).toBeCloseTo(8 * MM_TO_PT, 2);
  });

  it('produces identical contour widths in uniform mode and distinct widths in hierarchical mode', () => {
    const uniformCfg: PdfLineConfig = {
      weightMode: 'uniform',
      lineWidthPt: 0.75,
      silhouetteWidthPt: 1.2,
      creaseWidthPt: 0.4,
      tangentEdges: true,
      tangentWidthRatio: 0.5,
      tangentOpacity: 0.45,
      color: '#000000',
      simplify: 'off',
      showDimensions: true,
    };
    expect(resolvePdfStroke('silhouette', uniformCfg).widthPt).toBeCloseTo(0.75, 4);
    expect(resolvePdfStroke('crease', uniformCfg).widthPt).toBeCloseTo(0.75, 4);
    expect(resolvePdfStroke('tangent', uniformCfg).widthPt).toBeCloseTo(0.375, 4);

    const hierCfg: PdfLineConfig = { ...uniformCfg, weightMode: 'hierarchical' };
    expect(resolvePdfStroke('silhouette', hierCfg).widthPt).toBeCloseTo(1.2, 4);
    expect(resolvePdfStroke('crease', hierCfg).widthPt).toBeCloseTo(0.4, 4);
  });

  it('generates clean frame layouts with company, product info, and version across all 3 templates', () => {
    const frame: PdfFrameConfig = {
      enabled: true,
      style: 'engineering',
      company: 'Acme Studio',
      productName: 'Display Shelf',
      productInfo: '18mm Birch Plywood',
      version: 'V2.1',
      drawingNo: 'DWG-042',
      author: 'Alex',
      date: '2026-12-25',
      viewInfo: 'Isometric',
      dimensions: '1200 × 400 × 800 mm',
      notes: 'Prototype review',
    };

    for (const style of ['engineering', 'minimal', 'bottomBar'] as const) {
      const layout = buildPdfFrameLayout(841.89, 595.28, 28.35, { ...frame, style }, LABELS, '1 / 2');
      expect(layout.rects.length).toBeGreaterThanOrEqual(2);
      expect(layout.lines.length).toBeGreaterThanOrEqual(2);
      expect(layout.contentRect.w).toBeGreaterThan(400);
      expect(layout.contentRect.h).toBeGreaterThan(300);
      const allText = layout.texts.map((t) => t.text).join(' | ');
      expect(allText).toContain('Acme Studio');
      expect(allText).toContain('Display Shelf');
      expect(allText).toContain('V2.1');
      expect(allText).toContain('1 / 2');
    }

    const disabled = buildPdfFrameLayout(841.89, 595.28, 28.35, { ...frame, enabled: false }, LABELS, '1 / 1');
    expect(disabled.rects.length).toBe(0);
    expect(disabled.texts.length).toBe(0);
    expect(disabled.contentRect.w).toBeCloseTo(841.89 - 56.7, 1);
  });

  it('builds WYSIWYG preview SVG and valid vector PDF matching custom paper size, uniform strokes, and frame', async () => {
    const page = { paperSize: 'A3' as const, orientation: 'landscape' as const, customWidthMm: 420, customHeightMm: 297, marginMm: 10 };
    const line: PdfLineConfig = {
      weightMode: 'uniform',
      lineWidthPt: 0.65,
      silhouetteWidthPt: 1.0,
      creaseWidthPt: 0.5,
      tangentEdges: false,
      tangentWidthRatio: 0.55,
      tangentOpacity: 0.45,
      color: '#1e40af',
      simplify: 'off',
      showDimensions: false,
    };
    const frame: PdfFrameConfig = {
      enabled: true,
      style: 'engineering',
      company: 'Shiba Industrial',
      productName: 'Cabinet A1',
      productInfo: 'Oak Veneer',
      version: 'V1.0',
      drawingNo: 'SH-001',
      author: 'Designer',
      date: '2026-12-25',
      viewInfo: 'Iso',
      dimensions: '800 × 400 × 750 mm',
      notes: '',
    };

    const preview = lineArtToPreviewSvg(SAMPLE_ART, 0.65, { page, line, frame, frameLabels: LABELS });
    expect(preview.pw).toBeCloseTo(420 * MM_TO_PT, 1);
    expect(preview.ph).toBeCloseTo(297 * MM_TO_PT, 1);
    // Both silhouette and crease use identical 0.65 stroke width, tangent is omitted
    expect(preview.svg).toContain('data-kind="silhouette" stroke="#1e40af" stroke-width="0.65"');
    expect(preview.svg).toContain('data-kind="crease" stroke="#1e40af" stroke-width="0.65"');
    expect(preview.svg).not.toContain('data-kind="tangent"');
    expect(preview.svg).toContain('Shiba Industrial');
    expect(preview.svg).toContain('V1.0');

    const pdfBlob = lineArtToPdf(SAMPLE_ART, 0.65, 'Cabinet A1', { page, line, frame, frameLabels: LABELS });
    expect(pdfBlob.type).toBe('application/pdf');
    const headerText = new TextDecoder('latin1').decode(new Uint8Array(await pdfBlob.arrayBuffer()));
    expect(headerText.startsWith('%PDF-1.4')).toBe(true);
    expect(headerText).toContain('/MediaBox [0 0 1190.55 841.89]');
    expect(headerText).toContain('/BaseFont /Helvetica-Bold');
    expect(headerText).toContain('%%EOF');
  });

  it('allocates BOM table columns dynamically when part name, material, or thumbnails are toggled', () => {
    const full = computeBomColumns(520, { showPartName: true, showMaterial: true, showThumbnails: true });
    expect(full.name).toBeGreaterThan(100);
    expect(full.code + full.thumb + full.name + full.size + full.material + full.qty).toBe(520);

    const noName = computeBomColumns(520, { showPartName: false, showMaterial: true, showThumbnails: true });
    expect(noName.name).toBe(0);
    expect(noName.size).toBeGreaterThan(full.size);
    expect(noName.code + noName.thumb + noName.name + noName.size + noName.material + noName.qty).toBe(520);

    const minimal = computeBomColumns(520, { showPartName: false, showMaterial: false, showThumbnails: false });
    expect(minimal.name).toBe(0);
    expect(minimal.material).toBe(0);
    expect(minimal.thumb).toBe(0);
    expect(minimal.code + minimal.size + minimal.qty).toBe(520);
    expect(DEFAULT_PDF_PREFS.weightMode).toBe('uniform');
  });
});
