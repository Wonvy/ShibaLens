import { describe, expect, it } from 'vitest';
import { classifyTexture, scanLibrary } from '../apps/web/src/materials/scan';

describe('classifyTexture', () => {
  it('detects common PBR texture suffixes and strips resolution/format tokens', () => {
    expect(classifyTexture('Wood066_2K_Color.jpg')).toEqual(['color', 'wood066']);
    expect(classifyTexture('Steel_4K_NormalGL.png')).toEqual(['normal', 'steel']);
    expect(classifyTexture('Plastic_Roughness.webp')).toEqual(['roughness', 'plastic']);
    expect(classifyTexture('Oak Base Color.png')).toEqual(['color', 'oak']);
    expect(classifyTexture('Brick_Ambient_Occlusion_2K.jpg')).toEqual(['ao', 'brick']);
    expect(classifyTexture('Metal_Height.png')).toBeNull();
  });
});

describe('scanLibrary', () => {
  it('parses tab-delimited and quoted Wavefront .mtl files, PBR sets, standalone textures, and counts unsupported .mtl', async () => {
    const fileContents: Record<string, Blob> = {
      'metals/brass.mtl': new Blob([
        '# test mtl\n',
        'newmtl\tBrushed Brass\n',
        'Kd\t0.9 0.7 0.2\n',
        'Pr\t0.25\n',
        'Pm\t0.95\n',
        'map_Kd\t"brass_diffuse.png"\n',
      ]),
      'metals/brass_diffuse.png': new Blob([new Uint8Array([137, 80, 78, 71])]),
      'woods/Oak_2K_Color.jpg': new Blob([new Uint8Array([255, 216])]),
      'woods/Oak_2K_Roughness.jpg': new Blob([new Uint8Array([255, 216])]),
      'loose/marble_tile.jpg': new Blob([new Uint8Array([255, 216])]),
      'keyshot/native.mtl': new Blob(['binary-keyshot-data-without-newmtl']),
    };

    const files = Object.entries(fileContents).map(([path, b]) => ({ path, size: b.size }));
    const res = await scanLibrary('lib1', files, async (p) => fileContents[p] ?? null);

    expect(res.stats.mtl).toBe(1);
    expect(res.stats.pbr).toBe(2);
    expect(res.stats.unsupported).toBe(1);

    const brass = res.materials.find((m) => m.name === 'Brushed Brass');
    expect(brass).toBeDefined();
    expect(brass?.textures?.color).toEqual({ library: 'lib1', path: 'metals/brass_diffuse.png' });
    expect(brass?.metalness).toBeCloseTo(0.95);
    expect(brass?.roughness).toBeCloseTo(0.25);

    const oak = res.materials.find((m) => m.source?.format === 'pbr' && m.textures?.roughness);
    expect(oak?.category).toBe('wood');
    expect(oak?.textures?.color?.path).toBe('woods/Oak_2K_Color.jpg');
    expect(oak?.textures?.roughness?.path).toBe('woods/Oak_2K_Roughness.jpg');

    const marble = res.materials.find((m) => m.source?.path === 'loose/marble_tile.jpg');
    expect(marble?.textures?.color?.path).toBe('loose/marble_tile.jpg');
  });
});
