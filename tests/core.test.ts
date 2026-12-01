import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { optimizeLineArt } from '../packages/core/src/lineart';
import { areaAndVolume } from '../packages/core/src/model';
import { groupCode } from '../packages/core/src/parts';
import { resolveViewportBackground } from '../packages/core/src/Viewer';

describe('areaAndVolume', () => {
  it('computes exact surface area and volume for a box and returns cached results for unchanged transform', () => {
    const geo = new THREE.BoxGeometry(2, 3, 4);
    const mesh = new THREE.Mesh(geo, new THREE.MeshStandardMaterial());
    mesh.updateMatrixWorld(true);

    const first = areaAndVolume(mesh);
    expect(first.area).toBeCloseTo(2 * (2 * 3 + 2 * 4 + 3 * 4), 5);
    expect(Math.abs(first.volume)).toBeCloseTo(24, 5);

    const second = areaAndVolume(mesh);
    expect(second).toEqual(first);

    mesh.scale.set(2, 2, 2);
    mesh.updateMatrixWorld(true);
    const scaled = areaAndVolume(mesh);
    expect(scaled.area).toBeCloseTo(first.area * 4, 4);
    expect(Math.abs(scaled.volume)).toBeCloseTo(24 * 8, 4);
  });
});

describe('groupCode', () => {
  it('generates spreadsheet-style alphabetical part codes', () => {
    expect(groupCode(0)).toBe('A');
    expect(groupCode(25)).toBe('Z');
    expect(groupCode(26)).toBe('AA');
    expect(groupCode(27)).toBe('AB');
  });
});

describe('optimizeLineArt', () => {
  it('removes tiny stray segments and merges nearly collinear overlapping segments', () => {
    const art = optimizeLineArt(
      {
        width: 200,
        height: 200,
        views: [
          {
            x: 0,
            y: 0,
            width: 200,
            height: 200,
            paths: [
              { kind: 'crease', points: [0, 0, 0.2, 0] },
              { kind: 'crease', points: [10, 10, 50, 10] },
              { kind: 'crease', points: [12, 10.2, 48, 10.2] },
            ],
          },
        ],
      },
      { mergeDistance: 1, minLength: 1 },
    );

    const pts = art.views[0].paths;
    expect(pts.length).toBe(1);
    expect(pts[0].points[0]).toBeCloseTo(10, 1);
  });
});

describe('resolveViewportBackground', () => {
  it('always stays transparent when no model is loaded', () => {
    expect(
      resolveViewportBackground({
        hasModel: false,
        isDrawing: false,
        displayMode: 'illustration',
        renderMode: 'raster',
        drawingBg: 'light',
        renderBg: 'color',
        renderBgColor: '#ffffff',
      }),
    ).toEqual({ kind: 'transparent' });

    expect(
      resolveViewportBackground({
        hasModel: false,
        isDrawing: false,
        displayMode: 'shaded',
        renderMode: 'raster',
        drawingBg: 'theme',
        renderBg: 'environment',
        renderBgColor: '#20232a',
      }),
    ).toEqual({ kind: 'transparent' });
  });

  it('ignores 3D illustration and render background settings for 2D drawings', () => {
    expect(
      resolveViewportBackground({
        hasModel: true,
        isDrawing: true,
        displayMode: 'illustration',
        renderMode: 'raster',
        drawingBg: 'theme',
        renderBg: 'color',
        renderBgColor: '#ffffff',
      }),
    ).toEqual({ kind: 'transparent' });

    expect(
      resolveViewportBackground({
        hasModel: true,
        isDrawing: true,
        displayMode: 'illustration',
        renderMode: 'raster',
        drawingBg: 'dark',
        renderBg: 'environment',
        renderBgColor: '#ffffff',
      }),
    ).toEqual({ kind: 'clear', color: 0x16181d, hex: '#16181d' });

    expect(
      resolveViewportBackground({
        hasModel: true,
        isDrawing: true,
        displayMode: 'shaded',
        renderMode: 'raster',
        drawingBg: 'light',
        renderBg: 'theme',
        renderBgColor: '#20232a',
      }),
    ).toEqual({ kind: 'clear', color: 0xffffff, hex: '#ffffff' });
  });

  it('preserves 3D illustration, environment, custom color, and theme backgrounds', () => {
    expect(
      resolveViewportBackground({
        hasModel: true,
        isDrawing: false,
        displayMode: 'illustration',
        renderMode: 'raster',
        drawingBg: 'dark',
        renderBg: 'color',
        renderBgColor: '#123456',
      }),
    ).toEqual({ kind: 'clear', color: '#ffffff', hex: '#ffffff' });

    expect(
      resolveViewportBackground({
        hasModel: true,
        isDrawing: false,
        displayMode: 'shaded',
        renderMode: 'raster',
        drawingBg: 'theme',
        renderBg: 'environment',
        renderBgColor: '#20232a',
      }),
    ).toEqual({ kind: 'environment' });

    expect(
      resolveViewportBackground({
        hasModel: true,
        isDrawing: false,
        displayMode: 'shaded',
        renderMode: 'raster',
        drawingBg: 'theme',
        renderBg: 'color',
        renderBgColor: '#20232a',
      }),
    ).toEqual({ kind: 'color', hex: '#20232a' });

    expect(
      resolveViewportBackground({
        hasModel: true,
        isDrawing: false,
        displayMode: 'shaded',
        renderMode: 'raster',
        drawingBg: 'theme',
        renderBg: 'theme',
        renderBgColor: '#20232a',
      }),
    ).toEqual({ kind: 'transparent' });
  });
});
