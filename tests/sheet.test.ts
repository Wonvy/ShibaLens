import { describe, expect, it } from 'vitest';
import {
  computeSheetOutputSize,
  effectiveAspect,
  expandBoundsWithPadding,
  fitCropToAspect,
  hasSheetHeader,
  presetMeta,
} from '../apps/web/src/export/sheet';
import { resolveIllustrationPreviewStyle } from '../packages/core/src/outline';

describe('export sheet presets & crop geometry', () => {
  it('expands tight product bounds cleanly within [0, 1]', () => {
    const out = expandBoundsWithPadding({ x: 0.25, y: 0.2, w: 0.5, h: 0.5 }, 0.08);
    expect(out.x).toBeLessThan(0.25);
    expect(out.y).toBeLessThan(0.2);
    expect(out.x + out.w).toBeGreaterThan(0.75);
    expect(out.y + out.h).toBeGreaterThan(0.7);
    expect(out.x).toBeGreaterThanOrEqual(0);
    expect(out.y).toBeGreaterThanOrEqual(0);
    expect(out.x + out.w).toBeLessThanOrEqual(1);
    expect(out.y + out.h).toBeLessThanOrEqual(1);
  });

  it('fits crop rectangle accurately to A4 portrait and 9:16 pixel aspect ratios within viewport', () => {
    const stageW = 1400;
    const stageH = 900;
    const anchor = { x: 0.3, y: 0.2, w: 0.4, h: 0.5 };

    const a4 = fitCropToAspect(anchor, effectiveAspect('a4-portrait', 0, 0)!, stageW, stageH);
    const a4PxAspect = (a4.w * stageW) / (a4.h * stageH);
    expect(a4PxAspect).toBeCloseTo(1 / Math.SQRT2, 2);
    expect(a4.x).toBeGreaterThanOrEqual(0);
    expect(a4.y).toBeGreaterThanOrEqual(0);
    expect(a4.x + a4.w).toBeLessThanOrEqual(1.0001);
    expect(a4.y + a4.h).toBeLessThanOrEqual(1.0001);

    const r916 = fitCropToAspect(anchor, effectiveAspect('9:16', 0, 0)!, stageW, stageH);
    const r916PxAspect = (r916.w * stageW) / (r916.h * stageH);
    expect(r916PxAspect).toBeCloseTo(9 / 16, 2);
  });

  it('computes print-grade A4 output sizes and respects custom pixel dimensions', () => {
    expect(
      computeSheetOutputSize({
        preset: 'a4-portrait',
        cropCssW: 500,
        cropCssH: 707,
        scale: 2,
        customWidth: 1200,
        customHeight: 1600,
      }),
    ).toEqual({ width: 2480, height: 3508 });

    expect(
      computeSheetOutputSize({
        preset: 'a4-landscape',
        cropCssW: 707,
        cropCssH: 500,
        scale: 1,
        customWidth: 1200,
        customHeight: 1600,
      }),
    ).toEqual({ width: 1754, height: 1240 });

    expect(
      computeSheetOutputSize({
        preset: 'custom',
        cropCssW: 600,
        cropCssH: 800,
        scale: 2,
        customWidth: 1080,
        customHeight: 1920,
      }),
    ).toEqual({ width: 1080, height: 1920 });

    expect(presetMeta('a4-portrait').pdfPageMode).toBe('a4-portrait');
    expect(presetMeta('a4-landscape').pdfPageMode).toBe('a4-landscape');
    expect(presetMeta('9:16').pdfPageMode).toBe('fit');
  });

  it('detects whether sheet header bar should render', () => {
    const empty = {
      showViewInfo: false,
      viewInfoText: '正视图',
      showTitle: false,
      title: 'Cabinet',
      subtitle: '',
      showSpecSummary: false,
      specSummaryText: '80 × 58 × 84 cm',
      headerPosition: 'bottom' as const,
    };
    expect(hasSheetHeader(empty)).toBe(false);
    expect(hasSheetHeader({ ...empty, showViewInfo: true })).toBe(true);
    expect(hasSheetHeader({ ...empty, showTitle: true, subtitle: '客户确认版' })).toBe(true);
  });
});

describe('illustration ultra-fine hairline weights', () => {
  it('scales preview widths and optical opacity smoothly down to 0.1px hairlines', () => {
    const ultra = resolveIllustrationPreviewStyle(0.15, false, 1);
    const fine = resolveIllustrationPreviewStyle(0.5, false, 1);
    const std = resolveIllustrationPreviewStyle(1.0, false, 1);

    expect(ultra.innerWidth).toBeLessThan(fine.innerWidth);
    expect(fine.innerWidth).toBeLessThan(std.innerWidth);
    expect(ultra.outerWidth).toBeLessThan(fine.outerWidth);
    expect(ultra.edgeOpacity).toBeLessThan(fine.edgeOpacity);
    expect(fine.edgeOpacity).toBeLessThan(std.edgeOpacity);
    expect(ultra.edgeOpacity).toBeLessThan(0.25);
    expect(ultra.tangentOpacity).toBeLessThan(fine.tangentOpacity);
    expect(ultra.creases).toBe(false);
  });
});
