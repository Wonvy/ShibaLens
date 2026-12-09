import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import type { DwgDatabase } from '@mlightcad/libredwg-web';
import { extractLineArt } from '../packages/core/src/lineart';
import { normalizeModel } from '../packages/core/src/model';
import { QuickMeasure } from '../packages/core/src/quickmeasure';
import { dwgDatabaseToDrawing } from '../packages/loader-dwg/src/dwgToDrawing';
import { buildObject } from '../packages/loaders/src/doc';
import { drawingToDoc, dxfToDoc, parseDxfBytesToDoc } from '../packages/loaders/src/dxf/convert';
import { cleanText } from '../packages/loaders/src/dxf/text';

function dxfWrap(parts: { header?: string; tables?: string; blocks?: string; entities?: string; objects?: string }): string {
  const sec = (name: string, body?: string) => (body ? `0\nSECTION\n2\n${name}\n${body}0\nENDSEC\n` : '');
  return (
    sec('HEADER', parts.header) +
    sec('TABLES', parts.tables) +
    sec('BLOCKS', parts.blocks) +
    sec('ENTITIES', parts.entities) +
    sec('OBJECTS', parts.objects) +
    '0\nEOF\n'
  );
}

describe('DXF color & layer fixes', () => {
  it('parses layers when handle (group 5) precedes table name (group 2) and supports UTF-8 BOM + trueColor 420', () => {
    const dxf =
      '\uFEFF' +
      dxfWrap({
        tables:
          '0\nTABLE\n5\n2\n100\nAcDbSymbolTable\n2\nLAYER\n70\n3\n' +
          '0\nLAYER\n5\n10\n2\nWalls\n70\n0\n62\n1\n' +
          '0\nLAYER\n5\n11\n2\nTrueColorLayer\n70\n0\n62\n7\n420\n16733440\n' + // 0xff5500
          '0\nLAYER\n5\n12\n2\nFrozenLayer\n70\n1\n62\n3\n' +
          '0\nLAYER\n5\n13\n2\nOffLayer\n70\n0\n62\n-5\n' +
          '0\nENDTAB\n',
        entities:
          // 图层名大小写不敏感匹配 ("walls" -> "Walls")
          '0\nLINE\n8\nwalls\n10\n0\n20\n0\n30\n0\n11\n10\n21\n0\n31\n0\n' +
          '0\nLINE\n8\nTrueColorLayer\n10\n0\n20\n5\n30\n0\n11\n10\n21\n5\n31\n0\n' +
          '0\nLINE\n8\nFrozenLayer\n10\n0\n20\n10\n30\n0\n11\n10\n21\n10\n31\n0\n' +
          '0\nLINE\n8\nOffLayer\n10\n0\n20\n15\n30\n0\n11\n10\n21\n15\n31\n0\n' +
          // 显式隐藏实体（组码 60 = 1）
          '0\nLINE\n8\nwalls\n60\n1\n10\n0\n20\n20\n30\n0\n11\n10\n21\n20\n31\n0\n',
      });

    const doc = dxfToDoc(dxf, 'test.dxf');
    const byName = new Map(doc.root.children.map((n) => [n.name, n]));

    expect(byName.get('Walls')?.color).toBe('#ff0000');
    expect(byName.get('Walls')?.hidden).toBeFalsy();
    // 隐藏实体被跳过，Walls 只有一条线段（6 个 float）
    const wallsLineIdx = byName.get('Walls')!.lines![0];
    expect(doc.lines![wallsLineIdx].positions.length).toBe(6);
    expect(doc.lines![wallsLineIdx].auto).toBeFalsy();
    expect(doc.lines![wallsLineIdx].colors![0]).toBeCloseTo(1, 3);

    expect(byName.get('TrueColorLayer')?.color).toBe('#ff5500');
    expect(byName.get('FrozenLayer')?.hidden).toBe(true);
    expect(byName.get('OffLayer')?.hidden).toBe(true);
  });

  it('preserves child layers when INSERT is on layer 0 and resolves ByBlock colors', () => {
    const dxf = dxfWrap({
      tables:
        '0\nTABLE\n2\nLAYER\n' +
        '0\nLAYER\n2\n0\n70\n0\n62\n7\n' +
        '0\nLAYER\n2\nFrame\n70\n0\n62\n5\n' +
        '0\nENDTAB\n',
      blocks:
        '0\nBLOCK\n8\n0\n2\nCABINET\n10\n0\n20\n0\n30\n0\n' +
        // 块内位于 Frame 层的线段：不应被外层 INSERT(layer=0) 覆盖掉 Frame 图层和蓝色！
        '0\nLINE\n8\nFrame\n10\n0\n20\n0\n11\n20\n21\n0\n' +
        // 块内位于 0 层且颜色 ByBlock (62=0)：继承 INSERT 的图层与颜色
        '0\nLINE\n8\n0\n62\n0\n10\n0\n20\n5\n11\n20\n21\n5\n' +
        '0\nENDBLK\n',
      entities: '0\nINSERT\n8\n0\n2\nCABINET\n62\n3\n10\n10\n20\n10\n30\n0\n',
    });

    const doc = dxfToDoc(dxf, 'cabinet.dxf');
    const byName = new Map(doc.root.children.map((n) => [n.name, n]));

    expect(byName.has('Frame')).toBe(true);
    expect(byName.get('Frame')?.color).toBe('#0000ff');
    const frameLine = doc.lines![byName.get('Frame')!.lines![0]];
    expect(frameLine.colors![2]).toBeCloseTo(1, 3); // 蓝色

    // ByBlock 继承了 INSERT 的绿色 (ACI 3)
    const zeroLine = doc.lines![byName.get('0')!.lines![0]];
    expect(zeroLine.auto).toBeFalsy();
    expect(zeroLine.colors![1]).toBeCloseTo(1, 3);
  });

  it('parses sample plate.dxf with full layer colors', () => {
    const raw = readFileSync(resolve('apps/web/public/samples/plate.dxf'), 'utf8');
    const doc = dxfToDoc(raw, 'plate');
    const byName = new Map(doc.root.children.map((n) => [n.name, n]));
    expect(byName.get('Outline')?.color).toBe('auto');
    expect(byName.get('Center')?.color).toBe('#ff0000');
    expect(byName.get('Holes')?.color).toBe('#0000ff');
    expect(byName.get('Text')?.color).toBe('#00ff00');
    expect(byName.get('3D')?.color).toBe('#ff7f00');
  });
});

describe('PaperSpace, layouts, entities, linetypes, and text', () => {
  it('separates ModelSpace and PaperSpace into distinct layouts without mixing them', () => {
    const dxf = dxfWrap({
      entities:
        '0\nLINE\n8\n0\n10\n0\n20\n0\n11\n10\n21\n10\n' +
        '0\nLINE\n8\n0\n67\n1\n410\nLayout1\n10\n0\n20\n0\n11\n297\n21\n210\n',
    });
    const doc = dxfToDoc(dxf, 'layouts.dxf');
    expect(doc.activeLayout).toBe('Model');
    expect(doc.layouts?.map((l) => l.name)).toEqual(['Model', 'Layout1']);
    // Model 只有 (0,0)-(10,10)，没有混入 PaperSpace 的 (297,210)
    expect(doc.lines![0].positions[3]).toBeCloseTo(10, 4);
    expect(doc.layouts![1].lines![0].positions[3]).toBeCloseTo(297, 4);
  });

  it('renders solid HATCH with hole as triangulated mesh and pattern HATCH as hatch-tagged lines', () => {
    const dxf = dxfWrap({
      entities:
        // SOLID hatch 10x10 square with 4x4 hole
        '0\nHATCH\n8\n0\n62\n1\n70\n1\n91\n2\n' +
        '92\n3\n73\n1\n93\n4\n10\n0\n20\n0\n10\n10\n20\n0\n10\n10\n20\n10\n10\n0\n20\n10\n' +
        '92\n18\n73\n1\n93\n4\n10\n3\n20\n3\n10\n7\n20\n3\n10\n7\n20\n7\n10\n3\n20\n7\n' +
        // PATTERN hatch
        '0\nHATCH\n8\n0\n62\n3\n70\n0\n91\n1\n' +
        '92\n2\n73\n1\n93\n4\n10\n20\n20\n0\n10\n30\n20\n0\n10\n30\n20\n10\n10\n20\n20\n10\n' +
        '78\n1\n53\n45\n43\n0\n44\n0\n45\n0\n46\n2\n79\n0\n',
    });
    const doc = dxfToDoc(dxf, 'hatch.dxf');
    expect(doc.meshes.length).toBe(1);
    expect(doc.meshes[0].positions.length).toBeGreaterThanOrEqual(9);
    const hatchLine = doc.lines!.find((l) => l.hatch);
    expect(hatchLine).toBeDefined();
    expect(hatchLine!.positions.length).toBeGreaterThan(0);
  });

  it('splits dashed LTYPE lines and parses ATTRIB + LEADER + MLEADER', () => {
    const dxf = dxfWrap({
      tables:
        '0\nTABLE\n2\nLTYPE\n' +
        '0\nLTYPE\n2\nDASHED\n40\n6\n49\n4\n49\n-2\n' +
        '0\nENDTAB\n',
      blocks:
        '0\nBLOCK\n2\nTAG\n10\n0\n20\n0\n0\nLINE\n8\n0\n10\n0\n20\n0\n11\n1\n21\n0\n0\nENDBLK\n',
      entities:
        '0\nLINE\n8\n0\n6\nDASHED\n10\n0\n20\n0\n11\n18\n21\n0\n' +
        '0\nINSERT\n8\n0\n2\nTAG\n66\n1\n10\n0\n20\n0\n' +
        '0\nATTRIB\n8\n0\n1\nP-101\n10\n2\n20\n2\n40\n3\n' +
        '0\nSEQEND\n' +
        '0\nLEADER\n8\n0\n10\n0\n20\n0\n10\n5\n20\n5\n10\n10\n20\n5\n',
    });
    const doc = dxfToDoc(dxf, 'lt.dxf');
    // 18 长按 [4, -2] 切分至少 3 段（>= 18 floats），加上 BLOCK 的 1 段 + LEADER 的 2 段
    expect(doc.lines![0].positions.length / 6).toBeGreaterThanOrEqual(6);
    expect(doc.texts!.some((t) => t.text === 'P-101')).toBe(true);
  });

  it('cleans DXF control sequences including \\U+, \\M+5, %%130, and stacked tolerances', () => {
    expect(cleanText('%%c20%%d%%p0.1 %%13012', false)).toBe('Ø20°±0.1 Φ12');
    expect(cleanText('\\U+4E2D\\M+5CEC4{\\H1.5x;\\S+0.02^-0.01;}', true)).toBe('中文+0.02/-0.01');
  });

  it('parses Binary DXF (R13+ format)', () => {
    const parts: number[] = [];
    const encoder = new TextEncoder();
    const pushStr = (s: string) => {
      for (const b of encoder.encode(s)) parts.push(b);
      parts.push(0);
    };
    const pushU16 = (v: number) => {
      parts.push(v & 0xff, (v >> 8) & 0xff);
    };
    const pushI16 = (v: number) => {
      const b = new ArrayBuffer(2);
      new DataView(b).setInt16(0, v, true);
      parts.push(...new Uint8Array(b));
    };
    const pushF64 = (v: number) => {
      const b = new ArrayBuffer(8);
      new DataView(b).setFloat64(0, v, true);
      parts.push(...new Uint8Array(b));
    };
    for (const ch of 'AutoCAD Binary DXF\r\n\x1a\0') parts.push(ch.charCodeAt(0));
    const addStr = (c: number, s: string) => {
      pushU16(c);
      pushStr(s);
    };
    const addI16 = (c: number, v: number) => {
      pushU16(c);
      pushI16(v);
    };
    const addF64 = (c: number, v: number) => {
      pushU16(c);
      pushF64(v);
    };

    addStr(0, 'SECTION');
    addStr(2, 'ENTITIES');
    addStr(0, 'LINE');
    addStr(8, '0');
    addI16(62, 1);
    addF64(10, 0);
    addF64(20, 0);
    addF64(30, 0);
    addF64(11, 25);
    addF64(21, 0);
    addF64(31, 0);
    addStr(0, 'ENDSEC');
    addStr(0, 'EOF');

    const doc = parseDxfBytesToDoc(new Uint8Array(parts), 'bin.dxf');
    expect(doc.lines![0].positions[3]).toBeCloseTo(25, 4);
    expect(doc.lines![0].colors![0]).toBeCloseTo(1, 3);
  });

  it('centers large coordinates in Float64 and preserves originOffset', () => {
    const dxf = dxfWrap({
      entities: '0\nLINE\n8\n0\n10\n500000\n20\n4000000\n11\n500010\n21\n4000020\n',
    });
    const doc = dxfToDoc(dxf, 'survey.dxf');
    expect(doc.originOffset).toBeDefined();
    expect(doc.originOffset![0]).toBeCloseTo(500005, 4);
    expect(doc.originOffset![1]).toBeCloseTo(4000010, 4);
    expect(Math.abs(doc.lines![0].positions[0])).toBeLessThan(10);
  });
});

describe('LineArt export colors & QuickMeasure grid index & DwgDatabase mapping', () => {
  it('exports colored DXF segments with actual sRGB hex colors instead of white', async () => {
    const dxf = dxfWrap({
      tables: '0\nTABLE\n2\nLAYER\n0\nLAYER\n2\nRed\n70\n0\n62\n1\n0\nENDTAB\n',
      entities: '0\nLINE\n8\nRed\n10\n0\n20\n0\n11\n10\n21\n0\n',
    });
    const doc = dxfToDoc(dxf, 'color.dxf');
    const obj = await buildObject(doc);
    obj.updateMatrixWorld(true);

    const cam = new THREE.OrthographicCamera(-20, 20, 20, -20, 0.1, 100);
    cam.position.set(0, 0, 10);
    cam.lookAt(0, 0, 0);
    cam.updateMatrixWorld(true);

    const dummyRenderer = {
      capabilities: { maxTextureSize: 4096 },
      getRenderTarget: () => null,
      setRenderTarget: () => {},
      getClearColor: (c: THREE.Color) => c.set(0x000000),
      getClearAlpha: () => 1,
      setClearColor: () => {},
      clear: () => {},
      render: () => {},
      readRenderTargetPixels: () => {},
    } as unknown as THREE.WebGLRenderer;
    const dummyScene = new THREE.Scene();
    const paths = extractLineArt(dummyRenderer, dummyScene, obj, cam, 200, 200, { autoLineColor: '#17191e' });
    expect(paths.length).toBe(1);
    expect(paths[0].color).toBe('#ff0000');
  });

  it('QuickMeasure spatial grid finds identical hits to exact intersection scan', () => {
    const fakeSvg = {
      style: {},
      setAttribute: () => {},
      appendChild: () => {},
      replaceChildren: () => {},
      remove: () => {},
    };
    const origDoc = (globalThis as { document?: unknown }).document;
    (globalThis as { document: unknown }).document = { createElementNS: () => fakeSvg };
    try {
      const qm = new QuickMeasure({ appendChild: () => {} } as unknown as HTMLElement);
      const dummyObj = new THREE.Object3D();
      // 构造围绕中心点 (0,0) 的矩形框 [-10..10] x [-5..5] + 内部隔板 x = 4
      const segs = Float32Array.from([
        -10, -5, 0, 10, -5, 0,
        10, -5, 0, 10, 5, 0,
        10, 5, 0, -10, 5, 0,
        -10, 5, 0, -10, -5, 0,
        4, -5, 0, 4, 5, 0,
      ]);
      qm.setSource({ world: segs, owners: [dummyObj, dummyObj, dummyObj, dummyObj, dummyObj] });

      const cam = new THREE.OrthographicCamera(-20, 20, 20, -20, 0.1, 100);
      cam.position.set(0, 0, 10);
      cam.lookAt(0, 0, 0);
      cam.updateMatrixWorld(true);
      cam.updateProjectionMatrix();

      // 屏幕中心 (100, 100) 对应世界 (0, 0)：左 hit = -10，右 hit = 4，上 hit = +5，下 hit = -5
      const r = qm.measure(100, 100, cam, 200, 200);
      expect(r.left?.world.x).toBeCloseTo(-10, 3);
      expect(r.right?.world.x).toBeCloseTo(4, 3);
      expect(r.up?.world.y).toBeCloseTo(5, 3);
      expect(r.down?.world.y).toBeCloseTo(-5, 3);
    } finally {
      (globalThis as { document?: unknown }).document = origDoc;
    }
  });

  it('converts LibreDWG DwgDatabase directly while preserving ACI vs default layer.color=0xffffff', () => {
    const db = {
      header: { INSUNITS: 4, LTSCALE: 1 },
      tables: {
        LAYER: {
          entries: [
            // LibreDWG 对 ACI 图层也会把 color 填为 0xffffff
            { name: 'Steel', colorIndex: 5, color: 0xffffff, frozen: false, off: false, lineType: 'Continuous' },
            { name: 'Custom', colorIndex: 256, color: 0x12ab34, frozen: false, off: false, lineType: 'Continuous' },
          ],
        },
        LTYPE: { entries: [] },
        BLOCK_RECORD: {
          entries: [
            {
              name: '*Model_Space',
              handle: '1F',
              basePoint: { x: 0, y: 0, z: 0 },
              entities: [
                {
                  type: 'LINE',
                  layer: 'Steel',
                  colorIndex: 256,
                  startPoint: { x: 0, y: 0, z: 0 },
                  endPoint: { x: 100, y: 0, z: 0 },
                },
                {
                  type: 'CIRCLE',
                  layer: 'Custom',
                  colorIndex: 256,
                  center: { x: 50, y: 20, z: 0 },
                  radius: 10,
                },
              ],
            },
          ],
        },
      },
      objects: { LAYOUT: [] },
      entities: [],
      classes: [],
    } as unknown as DwgDatabase;

    const drawing = dwgDatabaseToDrawing(db);
    const doc = drawingToDoc(drawing, 'sample.dwg');
    expect(doc.unit).toBe('mm');
    const byName = new Map(doc.root.children.map((n) => [n.name, n]));
    expect(byName.get('Steel')?.color).toBe('#0000ff');
    expect(byName.get('Custom')?.color).toBe('#12ab34');
    expect(doc.circles?.length).toBe(1);
    expect(doc.circles![0].radius).toBe(10);
  });
});

describe('QuickMeasure arcs, polyline bulges, angles, and segments', () => {
  const withFakeDom = (fn: () => void) => {
    const fakeSvg = {
      style: {},
      setAttribute: () => {},
      appendChild: () => {},
      replaceChildren: () => {},
      remove: () => {},
    };
    const origDoc = (globalThis as { document?: unknown }).document;
    (globalThis as { document: unknown }).document = { createElementNS: () => fakeSvg };
    try {
      fn();
    } finally {
      (globalThis as { document?: unknown }).document = origDoc;
    }
  };

  it('extracts CCW/CW LWPOLYLINE bulge fillets and mirrored INSERT arcs into doc.circles', () => {
    const dxf = dxfWrap({
      blocks:
        '0\nBLOCK\n2\nArcBlk\n8\n0\n10\n0\n20\n0\n30\n0\n' +
        '0\nARC\n8\n0\n10\n0\n20\n0\n40\n5\n50\n0\n51\n90\n' +
        '0\nENDBLK\n',
      entities:
        // 1) CCW semicircle bulge (+1): (0,0) -> (10,0), center (5,0), r=5, angles [pi..2pi]
        '0\nLWPOLYLINE\n8\n0\n90\n2\n70\n0\n10\n0\n20\n0\n42\n1\n10\n10\n20\n0\n' +
        // 2) CW semicircle bulge (-1): (20,0) -> (30,0), center (25,0), r=5, angles [0..pi]
        '0\nLWPOLYLINE\n8\n0\n90\n2\n70\n0\n10\n20\n20\n0\n42\n-1\n10\n30\n20\n0\n' +
        // 3) Mirrored INSERT (scaleX = -1) of [0..90deg] arc -> mirrored to [90deg..180deg]
        '0\nINSERT\n8\n0\n2\nArcBlk\n10\n50\n20\n0\n41\n-1\n42\n1\n43\n1\n',
    });

    const doc = dxfToDoc(dxf, 'bulges.dxf');
    expect(doc.circles?.length).toBe(3);

    const [ccwBulge, cwBulge, mirroredArc] = doc.circles!;
    expect(ccwBulge.center[0]).toBeCloseTo(5, 4);
    expect(ccwBulge.center[1]).toBeCloseTo(0, 4);
    expect(ccwBulge.radius).toBeCloseTo(5, 4);
    expect(ccwBulge.endAngle! - ccwBulge.startAngle!).toBeCloseTo(Math.PI, 4);

    expect(cwBulge.center[0]).toBeCloseTo(25, 4);
    expect(cwBulge.center[1]).toBeCloseTo(0, 4);
    expect(cwBulge.radius).toBeCloseTo(5, 4);
    expect(cwBulge.startAngle!).toBeCloseTo(0, 4);
    expect(cwBulge.endAngle!).toBeCloseTo(Math.PI, 4);

    expect(mirroredArc.center[0]).toBeCloseTo(50, 4);
    expect(mirroredArc.radius).toBeCloseTo(5, 4);
    expect(mirroredArc.startAngle!).toBeCloseTo(Math.PI / 2, 4);
    expect(mirroredArc.endAngle!).toBeCloseTo(Math.PI, 4);
  });

  it('preserves slCircles, slTexts, and slOriginOffset when normalizeModel unwraps a single-layer drawing', async () => {
    const dxf = dxfWrap({
      entities:
        '0\nCIRCLE\n8\n0\n10\n2000\n20\n3000\n40\n15\n' +
        '0\nTEXT\n8\n0\n10\n2000\n20\n3000\n40\n5\n1\nR15\n',
    });
    const doc = dxfToDoc(dxf, 'single_layer.dxf');
    const built = await buildObject(doc);
    const normalized = normalizeModel(built, 'single_layer.dxf');
    expect(normalized.userData.slCircles).toBeDefined();
    expect((normalized.userData.slCircles as unknown[]).length).toBe(1);
    expect((normalized.userData.slTexts as unknown[]).length).toBe(1);
    expect(normalized.userData.slOriginOffset).toBeDefined();
  });

  it('detects exact CIRCLE, partial ARC, tessellated polyline arc, corner angles, and slanted segments', () => {
    withFakeDom(() => {
      const qm = new QuickMeasure({ appendChild: () => {} } as unknown as HTMLElement);
      const dummyObj = new THREE.Object3D();
      const cam = new THREE.OrthographicCamera(-20, 20, 20, -20, 0.1, 100);
      cam.position.set(0, 0, 10);
      cam.lookAt(0, 0, 0);
      cam.updateMatrixWorld(true);
      cam.updateProjectionMatrix();
      // Viewport 200x200 => [-20..20] maps 1 world unit to 5 CSS pixels; origin (0,0) -> (100,100), (x,y) -> (100+5x, 100-5y)
      const toPx = (wx: number, wy: number): [number, number] => [100 + wx * 5, 100 - wy * 5];

      // 1) Exact CIRCLE at (0,0) r=10 + Partial ARC at (0,0) r=6 [0..pi/2]
      qm.setSource({
        world: new Float32Array(0),
        owners: [],
        circles: [
          {
            center: new THREE.Vector3(0, 0, 0),
            radius: 10,
            uAxis: new THREE.Vector3(1, 0, 0),
            vAxis: new THREE.Vector3(0, 1, 0),
            normal: new THREE.Vector3(0, 0, 1),
            object: dummyObj,
          },
          {
            center: new THREE.Vector3(0, 0, 0),
            radius: 6,
            uAxis: new THREE.Vector3(1, 0, 0),
            vAxis: new THREE.Vector3(0, 1, 0),
            normal: new THREE.Vector3(0, 0, 1),
            startAngle: 0,
            endAngle: Math.PI / 2,
            object: dummyObj,
          },
        ],
      });

      // Hover top of circle (0, 10) -> full circle r=10
      const [cx, cy] = toPx(0, 10);
      const circleHit = qm.measure(cx, cy, cam, 200, 200);
      expect(circleHit.arc).toBeDefined();
      expect(circleHit.arc!.radius).toBeCloseTo(10, 4);
      expect(circleHit.arc!.startAngle).toBeUndefined();

      // Hover 45deg of partial arc r=6 -> (6*cos(pi/4), 6*sin(pi/4))
      const [ax, ay] = toPx(6 * Math.SQRT1_2, 6 * Math.SQRT1_2);
      const arcHit = qm.measure(ax, ay, cam, 200, 200);
      expect(arcHit.arc).toBeDefined();
      expect(arcHit.arc!.radius).toBeCloseTo(6, 4);
      expect(arcHit.arc!.sweepDeg).toBeCloseTo(90, 2);
      expect(arcHit.arc!.arcLength).toBeCloseTo((Math.PI * 6) / 2, 3);

      // Hover opposite empty side (-6*cos(pi/4), -6*sin(pi/4)) -> must NOT trigger the partial arc
      const [ex, ey] = toPx(-6 * Math.SQRT1_2, -6 * Math.SQRT1_2);
      const emptySide = qm.measure(ex, ey, cam, 200, 200);
      expect(emptySide.arc).toBeUndefined();

      // 2) Fallback tessellated polyline arc without circles metadata (r=8, [0..pi], 16 segments)
      const tessVerts: number[] = [];
      const tessOwners: THREE.Object3D[] = [];
      for (let i = 0; i < 16; i++) {
        const a0 = (i / 16) * Math.PI;
        const a1 = ((i + 1) / 16) * Math.PI;
        tessVerts.push(Math.cos(a0) * 8, Math.sin(a0) * 8, 0, Math.cos(a1) * 8, Math.sin(a1) * 8, 0);
        tessOwners.push(dummyObj);
      }
      qm.setSource({ world: Float32Array.from(tessVerts), owners: tessOwners });
      const [tx, ty] = toPx(0, 8);
      const tessHit = qm.measure(tx, ty, cam, 200, 200);
      expect(tessHit.arc).toBeDefined();
      expect(tessHit.arc!.radius).toBeCloseTo(8, 2);
      expect(tessHit.arc!.sweepDeg).toBeCloseTo(180, 1);

      // 3) Corner angle (45 deg wedge at origin: segment (0,0)->(10,0) and (0,0)->(10,10)) + slanted segment direct length
      qm.setSource({
        world: Float32Array.from([
          0, 0, 0, 10, 0, 0,
          0, 0, 0, 10, 10, 0,
        ]),
        owners: [dummyObj, dummyObj],
      });
      // Hover slightly inside the 45deg corner near (6, 2)
      const [kx, ky] = toPx(6, 2);
      const angleHit = qm.measure(kx, ky, cam, 200, 200);
      expect(angleHit.angles?.some((a) => Math.abs(a.angleDeg - 45) < 0.5)).toBe(true);

      // Hover directly on the slanted segment (5, 5) -> detects length 10*sqrt(2) & tilt 45 deg
      const [sx, sy] = toPx(5, 5);
      const segHit = qm.measure(sx, sy, cam, 200, 200);
      expect(segHit.segment).toBeDefined();
      expect(segHit.segment!.length).toBeCloseTo(Math.hypot(10, 10), 3);
      expect(segHit.segment!.tiltDeg).toBeCloseTo(45, 2);
    });
  });

  it('places QuickMeasure arc pill strictly outside the arc bounding box and cursor', () => {
    interface MockEl {
      tag: string;
      attrs: Record<string, string>;
      children: MockEl[];
      style: Record<string, string>;
      textContent: string;
      setAttribute(k: string, v: string): void;
      appendChild(c: MockEl): void;
      append(...cs: MockEl[]): void;
      replaceChildren(): void;
      remove(): void;
    }
    const makeEl = (tag: string): MockEl => {
      const el: MockEl = {
        tag,
        attrs: {},
        children: [],
        style: {},
        textContent: '',
        setAttribute(k, v) {
          el.attrs[k] = v;
        },
        appendChild(c) {
          el.children.push(c);
        },
        append(...cs) {
          el.children.push(...cs);
        },
        replaceChildren() {
          el.children = [];
        },
        remove() {},
      };
      return el;
    };
    const origDoc = (globalThis as { document?: unknown }).document;
    (globalThis as { document: unknown }).document = { createElementNS: (_ns: string, tag: string) => makeEl(tag) };
    try {
      const qm = new QuickMeasure({ appendChild: () => {} } as unknown as HTMLElement);
      const dummyObj = new THREE.Object3D();
      const cam = new THREE.OrthographicCamera(-20, 20, 20, -20, 0.1, 100);
      cam.position.set(0, 0, 10);
      cam.lookAt(0, 0, 0);
      cam.updateMatrixWorld(true);
      cam.updateProjectionMatrix();

      // Small R=4 semicircle (20px radius on a 200x200 viewport)
      qm.setSource({
        world: new Float32Array(0),
        owners: [],
        circles: [
          {
            center: new THREE.Vector3(0, 0, 0),
            radius: 4,
            uAxis: new THREE.Vector3(1, 0, 0),
            vAxis: new THREE.Vector3(0, 1, 0),
            normal: new THREE.Vector3(0, 0, 1),
            startAngle: 0,
            endAngle: Math.PI,
            object: dummyObj,
          },
        ],
      });
      // Cursor at top of semicircle (0, 4) -> screen (100, 80)
      const px = 100;
      const py = 80;
      const r = qm.measure(px, py, cam, 200, 200);
      expect(r.arc).toBeDefined();
      qm.draw(px, py, r, null, '#3b82f6');

      const root = qm.element as unknown as MockEl;
      const labelG = root.children.find((c) => c.tag === 'g' && c.attrs.class === 'sl-quick-label');
      expect(labelG).toBeDefined();
      const m = /translate\(([-\d.]+)\s+([-\d.]+)\)/.exec(labelG!.attrs.transform);
      expect(m).not.toBeNull();
      const tx = Number(m![1]);
      const ty = Number(m![2]);
      const rectEl = labelG!.children.find((c) => c.tag === 'rect')!;
      const pillBox = {
        x1: tx + Number(rectEl.attrs.x),
        y1: ty + Number(rectEl.attrs.y),
        x2: tx + Number(rectEl.attrs.x) + Number(rectEl.attrs.width),
        y2: ty + Number(rectEl.attrs.y) + Number(rectEl.attrs.height),
      };

      const arcPts = [...r.arc!.curveScreen, r.arc!.centerScreen];
      const arcBox = {
        x1: Math.min(...arcPts.map((p) => p[0])),
        y1: Math.min(...arcPts.map((p) => p[1])),
        x2: Math.max(...arcPts.map((p) => p[0])),
        y2: Math.max(...arcPts.map((p) => p[1])),
      };
      const overlapsArc =
        !(pillBox.x2 <= arcBox.x1 || arcBox.x2 <= pillBox.x1 || pillBox.y2 <= arcBox.y1 || arcBox.y2 <= pillBox.y1);
      expect(overlapsArc).toBe(false);
      const containsCursor = px >= pillBox.x1 && px <= pillBox.x2 && py >= pillBox.y1 && py <= pillBox.y2;
      expect(containsCursor).toBe(false);
    } finally {
      (globalThis as { document?: unknown }).document = origDoc;
    }
  });

  it('builds TextAtlasBuilder glyph meshes on first page without pageIdx=-1 crash', async () => {
    const origDoc = (globalThis as { document?: unknown }).document;
    (globalThis as { document: unknown }).document = {
      createElement: () => ({
        width: 0,
        height: 0,
        getContext: () => ({
          font: '',
          textBaseline: '',
          fillStyle: '',
          measureText: (s: string) => ({ width: s.length * 32 }),
          fillText: () => {},
        }),
      }),
    };
    try {
      const dxf = dxfWrap({
        entities:
          '0\nLINE\n8\n0\n10\n0\n20\n0\n11\n100\n21\n0\n' +
          '0\nTEXT\n8\n0\n10\n10\n20\n10\n40\n5\n1\n拍照机 1208\n',
      });
      const doc = dxfToDoc(dxf, 'text_atlas.dxf');
      const obj = await buildObject(doc);
      const textMeshes: THREE.Mesh[] = [];
      obj.traverse((child) => {
        if (child instanceof THREE.Mesh && child.userData.slAnnotation) textMeshes.push(child);
      });
      expect(textMeshes.length).toBe(1);
      const mat = textMeshes[0].material as THREE.MeshBasicMaterial;
      expect(mat.map).toBeInstanceOf(THREE.CanvasTexture);
    } finally {
      (globalThis as { document?: unknown }).document = origDoc;
    }
  });
});
