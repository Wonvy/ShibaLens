import { gunzipSync } from 'fflate';
import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { optimizeGeometryForExport } from '../packages/core/src/model';
import { buildStaticPage } from '../apps/web/src/export/page';
import { annotationsToMarkdown, buildUpdatedHtml, jpegPagesToPdf } from '../apps/web/src/player/pdfExport';
import type { PlayerConfig, PlayerLabel } from '../apps/web/src/player/types';

function dummyLabels(): Record<PlayerLabel, string> {
  return new Proxy({} as Record<PlayerLabel, string>, {
    get: (_t, prop) => String(prop),
  });
}

describe('interactive HTML page export', () => {
  it('embeds WYSIWYG config, explode state, bookmarks, and escapes closing script tags', async () => {
    const glb = new Uint8Array([103, 108, 84, 70, 2, 0, 0, 0]).buffer;
    const blob = await buildStaticPage({
      name: 'Gearbox <v1>',
      subtitle: 'Illustration review',
      lang: 'zh-CN',
      glb,
      player: 'console.log("</script>");',
      displayMode: 'illustration',
      illustration: { fill: 'shaded', lineWidth: 1.5, tangentEdges: true, simplify: 'auto' },
      explodeMode: 'radial',
      initialExplode: 0.42,
      axesQuaternion: [0, 0, 0, 1],
      features: { explode: true, viewCube: true, screenshot: true, annotations: true, partsList: true, guide: true },
      bookmarks: [{ id: 'b1', name: 'Front', camera: { position: [0, 0, 5], target: [0, 0, 0], projection: 'orthographic', zoom: 1, orthoHeight: 4 } }],
      labels: dummyLabels(),
    });

    const html = await blob.text();
    expect(html).toContain('<script id="sl-player">');
    expect(html).not.toContain('</script>");');
    expect(html).toContain('"displayMode":"illustration"');
    expect(html).toContain('"initialExplode":0.42');
    expect(html).toContain('"explodeMode":"radial"');
    expect(html).toContain('"bookmarks":[{"id":"b1"');
  });

  it('re-embeds edited annotations into updated standalone HTML and formats Markdown', async () => {
    const config: PlayerConfig = {
      name: 'Camera v3',
      subtitle: 'Check chamfer',
      lang: 'zh-CN',
      labels: {
        ...({} as Record<PlayerLabel, string>),
        annotations: '批注',
        kindNote: '说明',
        kindChange: '待修改',
        kindApproved: '已确认',
        pdfPart: '零件',
        pdfExplode: '爆炸比例',
        pdfNoPins: '暂无',
      },
    };
    const annotations = [
      {
        id: 'a1',
        title: 'Fillet R5',
        body: 'Change R2 to R5',
        kind: 'change' as const,
        partIndex: 0,
        localPos: [1, 2, 3] as [number, number, number],
        worldPos: [1, 2, 3] as [number, number, number],
        partName: 'Housing',
        box: [0.2, 0.25, 0.3, 0.3] as [number, number, number, number],
        thumbnail: 'data:image/jpeg;base64,/9j/4AAQ',
        camera: { position: [3, 3, 3] as [number, number, number], target: [0, 0, 0] as [number, number, number], projection: 'perspective' as const },
        explode: 0.35,
        displayMode: 'illustration' as const,
      },
    ];

    const md = annotationsToMarkdown(config, annotations);
    expect(md).toContain('# Camera v3');
    expect(md).toContain('## 1. [待修改] Fillet R5');
    expect(md).toContain('零件: Housing | 爆炸比例: 35%');
    expect(md).toContain('Change R2 to R5');

    const html = await buildUpdatedHtml(config, annotations, 'Z2xURg==', 'alert(1)').text();
    expect(html).toContain('"title":"Fillet R5"');
    expect(html).toContain('"box":[0.2,0.25,0.3,0.3]');
    expect(html).toContain('data:image/jpeg;base64,/9j/4AAQ');
    expect(html).toContain('Z2xURg==');
    expect(html).toContain('<script id="sl-player">alert(1)</script>');
  });

  it('generates a valid multi-page %PDF-1.4 document from JPEG pages', async () => {
    const fakeJpg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0xff, 0xd9]);
    const pdf = jpegPagesToPdf(
      [
        { data: fakeJpg, width: 1240, height: 1754 },
        { data: fakeJpg, width: 1240, height: 1754 },
      ],
      595.28,
      841.89,
      '测试报告',
    );
    const bytes = new Uint8Array(await pdf.arrayBuffer());
    const text = new TextDecoder().decode(bytes);
    expect(text.startsWith('%PDF-1.4')).toBe(true);
    expect(text).toContain('/Count 2');
    expect(text.trimEnd().endsWith('%%EOF')).toBe(true);
  });

  it('gzip-compresses embedded GLB in #sl-model by default and restores exact bytes on gunzip', async () => {
    const original = new Uint8Array(2048);
    for (let i = 0; i < original.length; i++) original[i] = i % 37;
    original[0] = 0x67; // g
    original[1] = 0x6c; // l
    original[2] = 0x54; // T
    original[3] = 0x46; // F

    const compressedBlob = await buildStaticPage({
      name: 'Compressed',
      lang: 'zh-CN',
      glb: original.buffer,
      player: '/* player */',
      labels: dummyLabels(),
    });
    const html = await compressedBlob.text();
    const match = html.match(/<script type="application\/octet-stream" id="sl-model">\s*([\s\S]*?)<\/script>/);
    expect(match).not.toBeNull();
    const embedded = Buffer.from(match![1].trim(), 'base64');
    expect(embedded[0]).toBe(0x1f);
    expect(embedded[1]).toBe(0x8b);
    expect(gunzipSync(new Uint8Array(embedded))).toEqual(original);

    const rawBlob = await buildStaticPage({
      name: 'Uncompressed',
      lang: 'zh-CN',
      glb: original.buffer,
      compressLevel: 0,
      player: '/* player */',
      labels: dummyLabels(),
    });
    const rawHtml = await rawBlob.text();
    const rawMatch = rawHtml.match(/<script type="application\/octet-stream" id="sl-model">\s*([\s\S]*?)<\/script>/);
    const rawBytes = new Uint8Array(Buffer.from(rawMatch![1].trim(), 'base64'));
    expect(rawBytes).toEqual(original);
  });

  it('optimizes geometry non-destructively across compact/balanced/high tiers and strips unused UVs', () => {
    // High-density non-indexed sphere (128x96 > 24k triangles) simulating dense CAD tessellation
    const indexed = new THREE.SphereGeometry(10, 128, 96);
    const source = indexed.toNonIndexed();
    indexed.dispose();
    const origPosCount = source.getAttribute('position').count;

    const compactNoUv = optimizeGeometryForExport(source, { quality: 'compact', keepUv: false });
    const balancedWithUv = optimizeGeometryForExport(source, { quality: 'balanced', keepUv: true });
    const highWithUv = optimizeGeometryForExport(source, { quality: 'high', keepUv: true });

    // Original geometry remains unindexed & untouched
    expect(source.getIndex()).toBeNull();
    expect(source.getAttribute('position').count).toBe(origPosCount);
    expect(source.getAttribute('uv')).toBeDefined();

    // UV stripping & Uint16 downcast
    expect(compactNoUv.getAttribute('uv')).toBeUndefined();
    expect(balancedWithUv.getAttribute('uv')).toBeDefined();
    expect(compactNoUv.getIndex()?.array).toBeInstanceOf(Uint16Array);
    expect(highWithUv.getIndex()?.array).toBeInstanceOf(Uint16Array);

    // Compact reduces vertex & triangle count compared to high while keeping valid triangles
    const compactTris = compactNoUv.getIndex()!.count / 3;
    const highTris = highWithUv.getIndex()!.count / 3;
    expect(compactTris).toBeGreaterThan(100);
    expect(compactTris).toBeLessThan(highTris);
    expect(compactNoUv.getAttribute('position').count).toBeLessThan(highWithUv.getAttribute('position').count);
    expect(compactNoUv.getAttribute('position').count).toBeLessThan(origPosCount);

    source.dispose();
    compactNoUv.dispose();
    balancedWithUv.dispose();
    highWithUv.dispose();
  });
});
