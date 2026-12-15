import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import {
  buildLinearDimension2D,
  buildRadialDimension2D,
  computeAutoBoxDimensions,
  DEFAULT_DIMENSION_AUTO,
  DEFAULT_DIMENSION_STYLE,
  resolveDimensionColors,
  terminatorGeometry,
  uprightTextAngle,
} from '../packages/core/src/dimensions';
import { formatDimensionValue } from '../apps/web/src/format';
import { lineArtToSvg } from '../apps/web/src/export/svg';
import { lineArtToPdf } from '../apps/web/src/export/pdf';

describe('dimension unit formatting', () => {
  it('converts between mm, cm, m, and inch with clean detail-page rounding', () => {
    const base = { displayUnit: 'cm' as const, decimals: -1 as const, showUnit: true };
    expect(formatDimensionValue(1200, 'mm', base, 'zh-CN')).toBe('120 cm');
    expect(formatDimensionValue(425, 'mm', base, 'zh-CN')).toBe('42.5 cm');
    expect(formatDimensionValue(1200, 'mm', { displayUnit: 'm', decimals: 2, showUnit: true }, 'en-US')).toBe('1.20 m');
    expect(formatDimensionValue(254, 'mm', { displayUnit: 'inch', decimals: 1, showUnit: true }, 'en-US')).toBe('10.0 in');
    expect(formatDimensionValue(800, 'mm', { displayUnit: 'mm', decimals: 0, showUnit: false }, 'zh-CN')).toBe('800');
  });

  it('appends chosen unit cleanly when model unit is unknown', () => {
    expect(formatDimensionValue(60, 'unknown', { displayUnit: 'cm', decimals: -1, showUnit: true }, 'zh-CN')).toBe('60 cm');
    expect(formatDimensionValue(60, 'unknown', { displayUnit: 'auto', decimals: -1, showUnit: true }, 'zh-CN')).toBe('60');
  });
});

describe('uprightTextAngle & drafting geometry', () => {
  it('keeps text upright and rotates vertical dimensions to -90 deg (ISO/GB)', () => {
    expect(uprightTextAngle(1, 0)).toBeCloseTo(0, 5);
    expect(uprightTextAngle(-1, 0)).toBeCloseTo(0, 5);
    expect(uprightTextAngle(0, 1)).toBeCloseTo(-Math.PI / 2, 5);
    expect(uprightTextAngle(0, -1)).toBeCloseTo(-Math.PI / 2, 5);
  });

  it('builds broken inline dimension line with origin gaps and overshoots on wide spans', () => {
    const colors = resolveDimensionColors(DEFAULT_DIMENSION_STYLE, { lightBackground: true, paper: true });
    const dim = buildLinearDimension2D({
      id: 'test-1',
      kind: 'auto',
      role: 'length',
      axis: 'x',
      p1: [100, 300],
      p2: [500, 300],
      d1: [100, 340],
      d2: [500, 340],
      text: '长 120 cm',
      style: { ...DEFAULT_DIMENSION_STYLE, textPlacement: 'inline', arrow: 'arrow' },
      colors,
    });
    expect(dim).not.toBeNull();
    const exts = dim!.segments.filter((s) => s.kind === 'extension');
    const lines = dim!.segments.filter((s) => s.kind === 'dimension');
    expect(exts).toHaveLength(2);
    // Extension lines leave an origin gap (> 300) and overshoot past dimension line (> 340)
    expect(exts[0].y1).toBeGreaterThan(302);
    expect(exts[0].y2).toBeGreaterThan(343);
    // Inline text splits dimension line into two balanced halves
    expect(lines).toHaveLength(2);
    expect(dim!.terminators).toHaveLength(2);
    expect(terminatorGeometry(dim!.terminators[0]).kind).toBe('polygon');
  });

  it('flips arrowheads outward automatically on tight/narrow spans', () => {
    const colors = resolveDimensionColors(DEFAULT_DIMENSION_STYLE, { lightBackground: true });
    const dim = buildLinearDimension2D({
      id: 'tight',
      kind: 'aligned',
      p1: [200, 200],
      p2: [212, 200],
      d1: [200, 230],
      d2: [212, 230],
      text: '12 mm',
      style: { ...DEFAULT_DIMENSION_STYLE, arrow: 'arrow' },
      colors,
    });
    expect(dim).not.toBeNull();
    // On tight span, left arrow points inward (+x) and right arrow points inward (-x)
    expect(dim!.terminators[0].dx).toBeGreaterThan(0.9);
    expect(dim!.terminators[1].dx).toBeLessThan(-0.9);
  });

  it('builds radial/diametric leader callout with center mark and horizontal shoulder', () => {
    const colors = resolveDimensionColors(DEFAULT_DIMENSION_STYLE, { lightBackground: true });
    const dim = buildRadialDimension2D({
      id: 'dia-1',
      kind: 'diameter',
      center2d: [200, 200],
      edge2d: [240, 180],
      oppEdge2d: [160, 220],
      knee2d: [265, 165],
      text: 'Ø 50 mm',
      style: DEFAULT_DIMENSION_STYLE,
      colors,
    });
    expect(dim).not.toBeNull();
    expect(dim!.segments.filter((s) => s.kind === 'centermark')).toHaveLength(2);
    expect(dim!.segments.filter((s) => s.kind === 'leader')).toHaveLength(2);
    expect(dim!.terminators).toHaveLength(2);
    expect(dim!.label.angle).toBe(0);
  });
});

describe('computeAutoBoxDimensions (view-adaptive L/W/H)', () => {
  const box = new THREE.Box3(new THREE.Vector3(-60, 0, -25), new THREE.Vector3(60, 80, 25));
  const formatter = {
    value: (raw: number) => `${Math.round(raw)} mm`,
    rolePrefix: (r: 'length' | 'width' | 'height') => (r === 'length' ? '长' : r === 'width' ? '宽' : '高'),
  };
  const colors = resolveDimensionColors(DEFAULT_DIMENSION_STYLE, { lightBackground: true });

  it('shows all 3 L/W/H dimensions cleanly outside silhouette in 3D isometric view', () => {
    const cam = new THREE.PerspectiveCamera(40, 1200 / 800, 1, 5000);
    cam.position.set(220, 180, 220);
    cam.lookAt(0, 40, 0);
    cam.updateMatrixWorld();

    const dims = computeAutoBoxDimensions({
      box,
      camera: cam,
      width: 1200,
      height: 800,
      style: DEFAULT_DIMENSION_STYLE,
      auto: DEFAULT_DIMENSION_AUTO,
      formatter,
      colors,
    });
    expect(dims).toHaveLength(3);
    expect(dims.map((d) => d.role).sort()).toEqual(['height', 'length', 'width']);
    expect(dims.find((d) => d.role === 'length')!.label.text).toBe('长 120 mm');
    expect(dims.find((d) => d.role === 'width')!.label.text).toBe('宽 50 mm');
    expect(dims.find((d) => d.role === 'height')!.label.text).toBe('高 80 mm');
  });

  it('automatically hides foreshortened Z axis in orthographic front view', () => {
    const cam = new THREE.OrthographicCamera(-150, 150, 100, -100, 1, 2000);
    cam.position.set(0, 40, 300);
    cam.lookAt(0, 40, 0);
    cam.updateMatrixWorld();

    const dims = computeAutoBoxDimensions({
      box,
      camera: cam,
      width: 900,
      height: 600,
      style: DEFAULT_DIMENSION_STYLE,
      auto: DEFAULT_DIMENSION_AUTO,
      formatter,
      colors,
    });
    expect(dims).toHaveLength(2);
    expect(dims.map((d) => d.axis).sort()).toEqual(['x', 'y']);
  });

  it('skips zero-thickness height on flat 2D drawings', () => {
    const flatBox = new THREE.Box3(new THREE.Vector3(-50, 0, -30), new THREE.Vector3(50, 0, 30));
    const cam = new THREE.OrthographicCamera(-100, 100, 80, -80, 1, 2000);
    cam.position.set(0, 300, 0);
    cam.up.set(0, 0, -1);
    cam.lookAt(0, 0, 0);
    cam.updateMatrixWorld();

    const dims = computeAutoBoxDimensions({
      box: flatBox,
      camera: cam,
      width: 800,
      height: 640,
      style: DEFAULT_DIMENSION_STYLE,
      auto: DEFAULT_DIMENSION_AUTO,
      formatter,
      colors,
    });
    expect(dims).toHaveLength(2);
    expect(dims.map((d) => d.role).sort()).toEqual(['length', 'width']);
  });
});

describe('SVG and PDF export with dimensions', () => {
  it('embeds editable vector dimension layer in SVG and valid PDF bytes', async () => {
    const colors = resolveDimensionColors(DEFAULT_DIMENSION_STYLE, { lightBackground: true, paper: true });
    const dim = buildLinearDimension2D({
      id: 'auto-length',
      kind: 'auto',
      role: 'length',
      axis: 'x',
      p1: [40, 120],
      p2: [240, 120],
      d1: [40, 155],
      d2: [240, 155],
      text: 'L 120 cm',
      style: DEFAULT_DIMENSION_STYLE,
      colors,
    })!;

    const art = {
      width: 300,
      height: 200,
      views: [{ x: 0, y: 0, width: 300, height: 200, paths: [{ kind: 'silhouette' as const, points: [40, 40, 240, 40, 240, 120, 40, 120, 40, 40] }], dimensions: [dim] }],
    };

    const svg = lineArtToSvg(art, 1.5, 'Cabinet');
    expect(svg).toContain('data-layer="dimensions"');
    expect(svg).toContain('data-dim-id="auto-length"');
    expect(svg).toContain('L 120 cm');
    expect(svg).toContain('<polygon');

    const pdf = lineArtToPdf(art, 1.5, 'Cabinet');
    const text = await pdf.text();
    expect(text.startsWith('%PDF-1.4')).toBe(true);
    expect(text).toContain('/Helvetica-Bold');
  });
});
