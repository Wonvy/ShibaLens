import { describe, expect, it } from 'vitest';
import { bulgeArcInfo, parseDxfText, writeDxf } from '../packages/loaders/src/dxf/convert';
import { applyPolarArray, applyRectangularArray } from '../apps/web/src/cad/array';
import { autoCloseContours, findOpenEndpoints } from '../apps/web/src/cad/autoClose';
import { CadDocument } from '../apps/web/src/cad/document';
import { adjustCadColorForLightBg } from '../apps/web/src/cad/editorController';
import { batchApplyFilletToPolylines, previewBatchFillet, previewCncFillet, applyCncFilletPreview } from '../apps/web/src/cad/fillet';
import { dist, makeSlotVertices } from '../apps/web/src/cad/geometry2d';
import { offsetEntity } from '../apps/web/src/cad/offset';
import { analyzeDuplicates, applyOverkill } from '../apps/web/src/cad/overkill';

describe('DXF writer round-trip & layer order', () => {
  it('writes standard AC1015 DXF preserving bulges, arcs, layers, and layerOrder', () => {
    const doc = CadDocument.createBlank('mm');
    doc.addEntity({
      type: 'LINE',
      layer: 'Cut',
      start: { x: 1000, y: 2000 },
      end: { x: 1100, y: 2000 },
    });
    doc.addEntity({
      type: 'LWPOLYLINE',
      layer: 'Outline',
      closed: true,
      vertices: [
        { x: 0, y: 0 },
        { x: 50, y: 0, bulge: 1 },
        { x: 50, y: 20 },
        { x: 0, y: 20 },
      ],
    });
    doc.addEntity({
      type: 'ARC',
      layer: 'Outline',
      center: { x: 10, y: 10 },
      radius: 5,
      startAngle: Math.PI / 6,
      endAngle: Math.PI / 2,
    });
    doc.addEntity({
      type: 'CIRCLE',
      layer: '0',
      center: { x: 25, y: 10 },
      radius: 4,
    });
    doc.addEntity({
      type: 'TEXT',
      layer: '0',
      text: 'PART-A',
      position: { x: 10, y: 12 },
      height: 3.5,
      rotationDeg: 15,
    });

    // 把 Cut 排在最前面
    doc.moveLayerTo('Cut', 'top');
    const order = doc.layers.map((l) => l.name);
    expect(order[0]).toBe('Cut');

    const dxf = writeDxf(doc.toDrawingData(), { layerOrder: order });
    const reparsed = parseDxfText(dxf);

    expect(reparsed.entities.length).toBe(5);
    // ENTITIES 按图层顺序输出，首条应是 Cut 层的 LINE
    expect(reparsed.entities[0].layer).toBe('Cut');
    expect(reparsed.entities[0].type).toBe('LINE');

    const poly = reparsed.entities.find((e) => e.type === 'LWPOLYLINE');
    expect(poly && poly.type === 'LWPOLYLINE').toBe(true);
    if (poly && poly.type === 'LWPOLYLINE') {
      expect(poly.closed).toBe(true);
      expect(poly.vertices[1].bulge).toBeCloseTo(1, 5);
    }

    const arc = reparsed.entities.find((e) => e.type === 'ARC');
    expect(arc && arc.type === 'ARC').toBe(true);
    if (arc && arc.type === 'ARC') {
      expect(arc.startAngle).toBeCloseTo(Math.PI / 6, 4);
      expect(arc.endAngle).toBeCloseTo(Math.PI / 2, 4);
    }
  });
});

describe('CNC corner & vertex filleting (Normal, Dog-Bone, T-Bone, Plasma, Remove)', () => {
  function makeSquareDoc(size = 100) {
    const doc = CadDocument.createBlank('mm');
    const poly = doc.addEntity({
      type: 'LWPOLYLINE',
      layer: 'Outline',
      closed: true,
      vertices: [
        { x: 0, y: 0 },
        { x: size, y: 0 },
        { x: size, y: size },
        { x: 0, y: size },
      ],
    });
    return { doc, polyId: poly.id };
  }

  it('applies normal fillet on 90° corner and rejects too-large radius with maxRadius hint', () => {
    const { doc, polyId } = makeSquareDoc(20);
    const bad = previewCncFillet(doc, { x: 0, y: 0 }, 'normal', 25, 0, 2);
    expect(bad?.valid).toBe(false);
    expect(bad?.reason).toBe('edgeTooShort');
    expect(bad?.maxRadius).toBeCloseTo(20, 1);

    const ok = previewCncFillet(doc, { x: 0, y: 0 }, 'normal', 5, 0, 2);
    expect(ok?.valid).toBe(true);
    expect(applyCncFilletPreview(doc, ok!, 5, 0)).toBe(true);

    const poly = doc.getEntity(polyId)!;
    expect(poly.type).toBe('LWPOLYLINE');
    if (poly.type === 'LWPOLYLINE') {
      expect(poly.vertices.length).toBe(5);
      // 切点应在 (0, 5) 和 (5, 0)
      const hasP1 = poly.vertices.some((v) => Math.abs(v.x) < 1e-4 && Math.abs(v.y - 5) < 1e-4 && !!v.bulge);
      const hasP2 = poly.vertices.some((v) => Math.abs(v.x - 5) < 1e-4 && Math.abs(v.y) < 1e-4);
      expect(hasP1).toBe(true);
      expect(hasP2).toBe(true);
    }
  });

  it('applies Dog-Bone fillet strictly passing through original sharp corner (90° and 60°)', () => {
    const { doc, polyId } = makeSquareDoc(100);
    const R = 3;
    const prev = previewCncFillet(doc, { x: 0, y: 0 }, 'dogbone', R, 0, 2);
    expect(prev?.valid).toBe(true);
    expect(applyCncFilletPreview(doc, prev!, R, 0)).toBe(true);

    const poly = doc.getEntity(polyId)!;
    if (poly.type === 'LWPOLYLINE') {
      const arcStart = poly.vertices.find((v) => v.bulge && Math.abs(v.bulge) > 0.1)!;
      const idx = poly.vertices.indexOf(arcStart);
      const arcEnd = poly.vertices[(idx + 1) % poly.vertices.length];
      const info = bulgeArcInfo([arcStart.x, arcStart.y], [arcEnd.x, arcEnd.y], arcStart.bulge!)!;
      expect(info.radius).toBeCloseTo(R, 4);
      // 圆弧必须严格经过原尖角 (0, 0)
      expect(Math.hypot(info.cx - 0, info.cy - 0)).toBeCloseTo(R, 4);
      // 交点距顶点应为 sqrt(2)*R
      expect(dist(arcStart, { x: 0, y: 0 })).toBeCloseTo(Math.SQRT2 * R, 4);
    }

    // 测试 60° 锐角狗骨
    const triDoc = CadDocument.createBlank('mm');
    const tri = triDoc.addEntity({
      type: 'LWPOLYLINE',
      layer: 'Outline',
      closed: true,
      vertices: [
        { x: 0, y: 0 },
        { x: 100, y: 0 },
        { x: 50, y: 50 * Math.sqrt(3) },
      ],
    });
    const triPrev = previewCncFillet(triDoc, { x: 0, y: 0 }, 'dogbone', 3, 0, 2);
    expect(triPrev?.valid).toBe(true);
    expect(applyCncFilletPreview(triDoc, triPrev!, 3, 0)).toBe(true);
    const triPoly = triDoc.getEntity(tri.id)!;
    if (triPoly.type === 'LWPOLYLINE') {
      // 锐角拆分成 2 段弧并在原顶点 (0,0) 处连接
      const hasV = triPoly.vertices.some((v) => Math.hypot(v.x, v.y) < 1e-4 && !!v.bulge);
      expect(hasV).toBe(true);
    }
  });

  it('applies T-Bone fillet preserving flat edge and cutting 2R into perpendicular edge', () => {
    const { doc, polyId } = makeSquareDoc(100);
    const R = 3;
    // 鼠标偏向底边 y=0 (x=1, y=0.1)，底边保持平直，圆弧切入左边 x=0
    const prev = previewCncFillet(doc, { x: 1.5, y: 0.1 }, 'tbone', R, 0, 3);
    expect(prev?.valid).toBe(true);
    expect(applyCncFilletPreview(doc, prev!, R, 0)).toBe(true);

    const poly = doc.getEntity(polyId)!;
    if (poly.type === 'LWPOLYLINE') {
      const hasCutStart = poly.vertices.some((v) => Math.abs(v.x) < 1e-4 && Math.abs(v.y - 2 * R) < 1e-4 && !!v.bulge);
      const hasOrigin = poly.vertices.some((v) => Math.abs(v.x) < 1e-4 && Math.abs(v.y) < 1e-4);
      expect(hasCutStart).toBe(true);
      expect(hasOrigin).toBe(true);
    }
  });

  it('applies Plasma / Drag-Knife external loop and removes all 4 fillet types back to sharp corner', () => {
    for (const mode of ['normal', 'dogbone', 'tbone', 'plasma'] as const) {
      const { doc, polyId } = makeSquareDoc(100);
      const prev = previewCncFillet(doc, { x: 0.2, y: 0.1 }, mode, 3, 0, 2);
      expect(prev?.valid).toBe(true);
      expect(applyCncFilletPreview(doc, prev!, 3, 0)).toBe(true);

      const polyAfterFillet = doc.getEntity(polyId)!;
      expect(polyAfterFillet.type).toBe('LWPOLYLINE');
      if (polyAfterFillet.type === 'LWPOLYLINE') {
        const arcVert = polyAfterFillet.vertices.find((v) => v.bulge && Math.abs(v.bulge) > 0.1)!;
        const nextVert = polyAfterFillet.vertices[(polyAfterFillet.vertices.indexOf(arcVert) + 1) % polyAfterFillet.vertices.length];
        const info = bulgeArcInfo([arcVert.x, arcVert.y], [nextVert.x, nextVert.y], arcVert.bulge!)!;
        const midAngle = info.startAngle + info.sweep * 0.5;
        const arcMid = { x: info.cx + Math.cos(midAngle) * info.radius, y: info.cy + Math.sin(midAngle) * info.radius };

        if (mode === 'plasma') {
          // 等离子外环中心应在第三象限 (-x, -y)
          expect(info.cx).toBeLessThan(0);
          expect(info.cy).toBeLessThan(0);
        }

        const remPrev = previewCncFillet(doc, arcMid, 'remove', 3, 0, 2);
        expect(remPrev?.valid).toBe(true);
        expect(applyCncFilletPreview(doc, remPrev!, 3, 0)).toBe(true);

        const restored = doc.getEntity(polyId)!;
        if (restored.type === 'LWPOLYLINE') {
          expect(restored.vertices.length).toBe(4);
          const hasCorner = restored.vertices.some((v) => Math.hypot(v.x, v.y) < 1e-3 && !v.bulge);
          expect(hasCorner).toBe(true);
        }
      }
    }
  });

  it('fillets two separate LINE entities into an LWPOLYLINE and supports batch inner corner dog-bone', () => {
    const doc = CadDocument.createBlank('mm');
    doc.addEntity({ type: 'LINE', layer: 'Cut', start: { x: 0, y: 50 }, end: { x: 0, y: 0 } });
    doc.addEntity({ type: 'LINE', layer: 'Cut', start: { x: 0, y: 0 }, end: { x: 50, y: 0 } });

    const prev = previewCncFillet(doc, { x: 0.1, y: 0.1 }, 'dogbone', 3, 0, 2);
    expect(prev?.hit?.kind).toBe('linePair');
    expect(applyCncFilletPreview(doc, prev!, 3, 0)).toBe(true);
    expect(doc.entities.length).toBe(1);
    expect(doc.entities[0].type).toBe('LWPOLYLINE');

    // 批量为 100x60 矩形四角加狗骨
    const rect = doc.addEntity({
      type: 'LWPOLYLINE',
      layer: 'Cut',
      closed: true,
      vertices: [
        { x: 0, y: 0 },
        { x: 100, y: 0 },
        { x: 100, y: 60 },
        { x: 0, y: 60 },
      ],
    });
    const count = batchApplyFilletToPolylines(doc, [rect.id], 'dogbone', 3, 0, 'innerRightAngles');
    expect(count).toBe(4);
  });
});

describe('Overkill (Duplicate & overlapping line cleanup)', () => {
  it('detects and cleans duplicate lines, collinear overlaps, micro lines, and duplicate circles', () => {
    const doc = CadDocument.createBlank('mm');
    doc.addEntity({ type: 'LINE', layer: '0', start: { x: 0, y: 0 }, end: { x: 50, y: 0 } });
    // 反向完全重复线
    doc.addEntity({ type: 'LINE', layer: '0', start: { x: 50, y: 0 }, end: { x: 0, y: 0 } });
    // 部分重叠共线线 (30..80)
    doc.addEntity({ type: 'LINE', layer: '0', start: { x: 30, y: 0 }, end: { x: 80, y: 0 } });
    // 极短碎线
    doc.addEntity({ type: 'LINE', layer: '0', start: { x: 10, y: 10 }, end: { x: 10.005, y: 10 } });
    // 重复圆
    doc.addEntity({ type: 'CIRCLE', layer: '0', center: { x: 20, y: 20 }, radius: 5 });
    doc.addEntity({ type: 'CIRCLE', layer: '0', center: { x: 20, y: 20 }, radius: 5 });

    const opts = {
      tolerance: 0.01,
      minLength: 0.02,
      ignoreLayer: false,
      mergeCollinear: true,
      removeMicro: true,
      onlySelection: false,
    };
    const report = analyzeDuplicates(doc, opts);
    expect(report.duplicateCount).toBe(2); // 1 重复线 + 1 重复圆
    expect(report.microCount).toBe(1);
    expect(report.overlapCount).toBe(2); // 两条共线重叠直线

    const res = applyOverkill(doc, opts);
    expect(res.removedCount).toBe(2);
    expect(res.microRemovedCount).toBe(1);
    expect(res.mergedCount).toBe(1);

    const lines = doc.entities.filter((e) => e.type === 'LINE');
    expect(lines.length).toBe(1);
    if (lines[0].type === 'LINE') {
      expect(dist(lines[0].start, lines[0].end)).toBeCloseTo(80, 4);
    }
    expect(doc.entities.filter((e) => e.type === 'CIRCLE').length).toBe(1);
  });
});

describe('Auto-Close & Join Contours', () => {
  it('joins out-of-order LINE and ARC segments preserving bulge and closes gaps', () => {
    const doc = CadDocument.createBlank('mm');
    // 构成带半圆头的 D 形闭合轮廓（故意打乱顺序与方向，并留 0.05mm 微小断口）
    doc.addEntity({ type: 'LINE', layer: 'Cut', start: { x: 0, y: 0 }, end: { x: 50, y: 0 } });
    doc.addEntity({ type: 'LINE', layer: 'Cut', start: { x: 0, y: 20 }, end: { x: 50, y: 20 } }); // 反向！
    doc.addEntity({
      type: 'ARC',
      layer: 'Cut',
      center: { x: 50, y: 10 },
      radius: 10,
      startAngle: -Math.PI / 2,
      endAngle: Math.PI / 2,
    });
    doc.addEntity({ type: 'LINE', layer: 'Cut', start: { x: 0, y: 19.96 }, end: { x: 0, y: 0.02 } });

    expect(findOpenEndpoints(doc, undefined, 0.001).length).toBeGreaterThan(0);

    const res = autoCloseContours(doc, { tolerance: 0.1, strategy: 'midpoint', onlySelection: false });
    expect(res.closedContours).toBe(1);
    expect(res.remainingOpenEndpoints.length).toBe(0);
    expect(doc.entities.length).toBe(1);
    const merged = doc.entities[0];
    expect(merged.type).toBe('LWPOLYLINE');
    if (merged.type === 'LWPOLYLINE') {
      expect(merged.closed).toBe(true);
      expect(merged.vertices.some((v) => v.bulge && Math.abs(Math.abs(v.bulge) - 1) < 1e-3)).toBe(true);
    }
  });
});

describe('Array, Offset, Layer Reorder & Undo/Redo', () => {
  it('generates rectangular (gap & center) and polar arrays', () => {
    const doc = CadDocument.createBlank('mm');
    const rect = doc.addEntity({
      type: 'LWPOLYLINE',
      layer: 'Cut',
      closed: true,
      vertices: [
        { x: 0, y: 0 },
        { x: 20, y: 0 },
        { x: 20, y: 10 },
        { x: 0, y: 10 },
      ],
    });
    const copies = applyRectangularArray(doc, [rect.id], {
      rows: 2,
      cols: 3,
      spacingMode: 'gap',
      dx: 5,
      dy: 5,
      stagger: false,
    });
    expect(copies.length).toBe(5);
    expect(doc.entities.length).toBe(6);

    doc.undo();
    expect(doc.entities.length).toBe(1);

    const polar = applyPolarArray(doc, [rect.id], {
      center: { x: 50, y: 50 },
      count: 4,
      totalAngleDeg: 360,
      rotateItems: true,
    });
    expect(polar.length).toBe(3);
    expect(doc.entities.length).toBe(4);
  });

  it('offsets circle, line, and closed polyline accurately', () => {
    const doc = CadDocument.createBlank('mm');
    const c = doc.addEntity({ type: 'CIRCLE', layer: '0', center: { x: 0, y: 0 }, radius: 10 });
    const outC = offsetEntity(c, 3, { x: 20, y: 0 });
    expect(outC?.type).toBe('CIRCLE');
    if (outC?.type === 'CIRCLE') expect(outC.radius).toBeCloseTo(13, 6);

    const p = doc.addEntity({
      type: 'LWPOLYLINE',
      layer: '0',
      closed: true,
      vertices: [
        { x: 0, y: 0 },
        { x: 20, y: 0 },
        { x: 20, y: 20 },
        { x: 0, y: 20 },
      ],
    });
    const outP = offsetEntity(p, 2, { x: 30, y: 10 });
    expect(outP?.type).toBe('LWPOLYLINE');
    if (outP?.type === 'LWPOLYLINE') {
      const xs = outP.vertices.map((v) => v.x);
      expect(Math.min(...xs)).toBeCloseTo(-2, 4);
      expect(Math.max(...xs)).toBeCloseTo(22, 4);
    }
  });
});

describe('INSERT expansion, polyline normalization & reversible corner switching', () => {
  it('expands mirrored/translated INSERT blocks into editable primitives and normalizes duplicate closing vertices', () => {
    const dxf =
      '0\nSECTION\n2\nBLOCKS\n' +
      '0\nBLOCK\n8\n0\n2\nPANEL\n10\n0\n20\n0\n30\n0\n' +
      // 开放 5 点闭合矩形（首尾点重合）
      '0\nLWPOLYLINE\n8\n0\n90\n5\n70\n0\n10\n0\n20\n0\n10\n40\n20\n0\n42\n0.5\n10\n40\n20\n20\n10\n0\n20\n30\n10\n0\n20\n0\n' +
      '0\nCIRCLE\n8\nHoles\n10\n10\n20\n10\n30\n0\n40\n3\n' +
      '0\nENDBLK\n0\nENDSEC\n' +
      '0\nSECTION\n2\nENTITIES\n' +
      '0\nINSERT\n8\nOutline\n2\nPANEL\n10\n100\n20\n50\n30\n0\n41\n-1\n42\n1\n43\n1\n' +
      '0\nENDSEC\n0\nEOF\n';

    const data = parseDxfText(dxf);
    const doc = CadDocument.fromDrawingData(data);

    // 应展开为 1 个 LWPOLYLINE (Outline 层) + 1 个 CIRCLE (Holes 层)，不再是不可编辑的 RAW
    expect(doc.entities.length).toBe(2);
    const poly = doc.entities.find((e) => e.type === 'LWPOLYLINE');
    const circle = doc.entities.find((e) => e.type === 'CIRCLE');
    expect(poly?.layer).toBe('Outline');
    expect(circle?.layer).toBe('Holes');
    if (poly?.type === 'LWPOLYLINE') {
      // 5 点首尾重合应规整为 4 顶点闭合轮廓，且 X 镜像后 bulge 取反为 -0.5
      expect(poly.closed).toBe(true);
      expect(poly.vertices.length).toBe(4);
      expect(poly.vertices[1].bulge).toBeCloseTo(-0.5, 4);
      expect(poly.vertices[1].x).toBeCloseTo(60, 4);
    }
    if (circle?.type === 'CIRCLE') {
      expect(circle.center.x).toBeCloseTo(90, 4);
      expect(circle.center.y).toBeCloseTo(60, 4);
    }
  });

  it('supports manual single-corner replacement and batch reversible switching back to normal fillet or sharp', () => {
    const doc = CadDocument.createBlank('mm');
    const poly = doc.addEntity({
      type: 'LWPOLYLINE',
      layer: 'Cut',
      closed: true,
      vertices: [
        { x: 0, y: 0 },
        { x: 100, y: 0 },
        { x: 100, y: 60 },
        { x: 0, y: 60 },
      ],
    });

    // 1. 批量实时预览：狗骨 -> 确认
    const dogPreview = previewBatchFillet(doc, [poly.id], 'dogbone', 3, 0, 'allCorners');
    expect(dogPreview[0].appliedCount).toBe(4);
    expect(batchApplyFilletToPolylines(doc, [poly.id], 'dogbone', 3, 0, 'allCorners')).toBe(4);

    // 2. 确认后直接切换为 T 型 -> 确认
    expect(batchApplyFilletToPolylines(doc, [poly.id], 'tbone', 3, 0, 'allCorners')).toBe(4);

    // 3. 确认后直接恢复为常规圆角 -> 确认
    expect(batchApplyFilletToPolylines(doc, [poly.id], 'normal', 4, 0, 'allCorners')).toBe(4);
    const afterNormal = doc.getEntity(poly.id)!;
    if (afterNormal.type === 'LWPOLYLINE') {
      expect(afterNormal.vertices.length).toBe(8);
      // 4. 在手动模式下点击已有常规圆角弧，直接替换回狗骨
      const arcMid = { x: 4 - 4 * Math.SQRT1_2, y: 4 - 4 * Math.SQRT1_2 };
      const replacePrev = previewCncFillet(doc, arcMid, 'dogbone', 3, 0, 2);
      expect(replacePrev?.valid).toBe(true);
      expect(replacePrev?.isReplacement).toBe(true);
      expect(replacePrev?.hit?.kind).toBe('replacePolyArc');
      expect(applyCncFilletPreview(doc, replacePrev!, 3, 0)).toBe(true);
    }

    // 5. 最终可一键全部还原回 4 尖角
    expect(batchApplyFilletToPolylines(doc, [poly.id], 'remove', 3, 0, 'allCorners')).toBe(4);
    const restored = doc.getEntity(poly.id)!;
    if (restored.type === 'LWPOLYLINE') {
      expect(restored.vertices.length).toBe(4);
    }
  });

  it('never alters semicircular CNC slot ends during batch restore or fillet switching', () => {
    const doc = CadDocument.createBlank('mm');
    const slot = doc.addEntity({
      type: 'LWPOLYLINE',
      layer: 'Cut',
      closed: true,
      vertices: makeSlotVertices({ x: 10, y: 10 }, { x: 40, y: 10 }, 10),
    });

    const preview = previewBatchFillet(doc, [slot.id], 'remove', 3, 0, 'allCorners');
    expect(preview[0].appliedCount).toBe(0);
    expect(preview[0].previewVertices.length).toBe(4);
  });
});

describe('adjustCadColorForLightBg', () => {
  const luminance = (hex: string) => {
    const r = parseInt(hex.slice(1, 3), 16) / 255;
    const g = parseInt(hex.slice(3, 5), 16) / 255;
    const b = parseInt(hex.slice(5, 7), 16) / 255;
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };

  it('darkens high-luminance CAD layer colors for light backgrounds', () => {
    for (const hex of ['#ffff00', '#80ff00', '#00ff00', '#00ffff', '#ffffff']) {
      const adjusted = adjustCadColorForLightBg(hex);
      expect(adjusted).toMatch(/^#[0-9a-f]{6}$/);
      expect(adjusted).not.toBe(hex);
      expect(luminance(adjusted)).toBeLessThan(luminance(hex));
    }
    expect(adjustCadColorForLightBg('#ffff00')).toBe('#cccc00');
    expect(adjustCadColorForLightBg('#00ff00')).toBe('#00cc00');
    expect(adjustCadColorForLightBg('#00ffff')).toBe('#00cccc');
    expect(adjustCadColorForLightBg('#ffffff')).toBe('#666666');
  });

  it('leaves already dark colors unchanged', () => {
    expect(adjustCadColorForLightBg('#182030')).toBe('#182030');
    expect(adjustCadColorForLightBg('#0000ff')).toBe('#0000ff');
    expect(adjustCadColorForLightBg('#cc2222')).toBe('#cc2222');
  });
});
