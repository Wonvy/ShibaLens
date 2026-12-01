import { describe, expect, it } from 'vitest';
import { alignEntities, computeSmartGuides, distributeEntities } from '../apps/web/src/cad/align';
import { applyBooleanOp } from '../apps/web/src/cad/booleanOps';
import {
  alignDrawingToSheetOrigin,
  analyzeMillability,
  batchSetCircleRadius,
  calibrateDrawingScale,
  computeSheetUtilization,
  convertTextToOutlines,
  insertHardwareTemplate,
  selectSimilar,
} from '../apps/web/src/cad/cncTools';
import { matchCommands, resolveCommand } from '../apps/web/src/cad/commands';
import {
  applySelectionRelation,
  applySketchConstraint,
  getAvailableConstraints,
  measureSelectionRelation,
} from '../apps/web/src/cad/constraints';
import { CadDocument } from '../apps/web/src/cad/document';
import { dist, entityBBox, evalCubic, makeRectVertices, polylineSignedArea } from '../apps/web/src/cad/geometry2d';
import { applyAutoNesting, extractNestingParts } from '../apps/web/src/cad/nesting';
import {
  bendPolylineSegmentToPoint,
  convertPathToBiArcPolyline,
  deleteNodeFromPath,
  deleteVertexFromPolyline,
  insertNodeOnPath,
  insertVertexOnPolyline,
  splitPolylineAtVertex,
  togglePathNodeSmooth,
} from '../apps/web/src/cad/pen';
import { findSnap } from '../apps/web/src/cad/snap';
import { exportCadToSvg, importSvgToCad } from '../apps/web/src/cad/svgBridge';
import { applyChamfer, applyExtend, applyTrim, previewChamfer, previewExtend, previewTrim } from '../apps/web/src/cad/trimExtend';
import type { CadCircleEntity, CadLineEntity, CadPathEntity, CadPolylineEntity } from '../apps/web/src/cad/types';

describe('Pen Tool, Bi-Arc CNC fitting & Node Editing', () => {
  it('fits a cubic Bézier curve into CNC circular Bi-Arcs within tolerance', () => {
    const path: CadPathEntity = {
      id: 1,
      type: 'PATH',
      layer: '0',
      closed: false,
      nodes: [
        { x: 0, y: 0, outHandle: { x: 0, y: 40 }, smooth: true },
        { x: 60, y: 40, inHandle: { x: 30, y: 55 }, smooth: true },
      ],
    };
    const poly = convertPathToBiArcPolyline(path, 0.05);
    expect(poly.type).toBe('LWPOLYLINE');
    expect(poly.vertices.length).toBeGreaterThanOrEqual(3);
    expect(poly.vertices.some((v) => v.bulge && Math.abs(v.bulge) > 1e-4)).toBe(true);
    // 起终点精确贴合原曲线端点
    expect(dist(poly.vertices[0], { x: 0, y: 0 })).toBeLessThan(1e-5);
    expect(dist(poly.vertices[poly.vertices.length - 1], { x: 60, y: 40 })).toBeLessThan(1e-5);
    // 中间点落在三阶贝塞尔附近
    const pMid = evalCubic({ x: 0, y: 0 }, { x: 0, y: 40 }, { x: 30, y: 55 }, { x: 60, y: 40 }, 0.5);
    const closestV = poly.vertices.reduce((best, v) => (dist(v, pMid) < dist(best, pMid) ? v : best), poly.vertices[0]);
    expect(dist(closestV, pMid)).toBeLessThan(20);
  });

  it('inserts, bends midpoint into bulge arc, splits, and deletes vertices on LWPOLYLINE', () => {
    const poly: CadPolylineEntity = {
      id: 10,
      type: 'LWPOLYLINE',
      layer: '0',
      closed: false,
      vertices: [
        { x: 0, y: 0 },
        { x: 100, y: 0 },
      ],
    };
    expect(bendPolylineSegmentToPoint(poly, 0, { x: 50, y: 20 })).toBe(true);
    expect(Math.abs(poly.vertices[0].bulge ?? 0)).toBeGreaterThan(0.1);

    // 在中点附近插点并拆分
    const insIdx = insertVertexOnPolyline(poly, 0, { x: 50, y: 20 });
    expect(insIdx).toBe(1);
    expect(poly.vertices.length).toBe(3);

    const parts = splitPolylineAtVertex(poly, 1);
    expect(parts).not.toBeNull();
    expect(parts?.length).toBe(2);

    expect(deleteVertexFromPolyline(poly, 1)).toBe(true);
    expect(poly.vertices.length).toBe(2);
  });

  it('inserts, toggles smooth/sharp, and deletes nodes on PATH', () => {
    const path: CadPathEntity = {
      id: 11,
      type: 'PATH',
      layer: '0',
      closed: true,
      nodes: [
        { x: 0, y: 0 },
        { x: 40, y: 0 },
        { x: 20, y: 30 },
      ],
    };
    const idx = insertNodeOnPath(path, 0, 0.5);
    expect(idx).toBe(1);
    expect(path.nodes.length).toBe(4);
    togglePathNodeSmooth(path, 1);
    expect(path.nodes[1].smooth).toBe(true);
    expect(path.nodes[1].outHandle).toBeDefined();
    expect(deleteNodeFromPath(path, 1)).toBe(true);
    expect(path.nodes.length).toBe(3);
  });
});

describe('AutoCAD Modify Tools: Trim, Extend, Chamfer', () => {
  it('trims intersecting line segment at cursor side', () => {
    const doc = CadDocument.createBlank('mm');
    const target = doc.addEntity({ type: 'LINE', layer: '0', start: { x: 0, y: 10 }, end: { x: 40, y: 10 } }, false);
    doc.addEntity({ type: 'LINE', layer: '0', start: { x: 20, y: 0 }, end: { x: 20, y: 30 } }, false);

    const prev = previewTrim(doc, { x: 35, y: 10 }, 5);
    expect(prev).not.toBeNull();
    expect(prev?.entityId).toBe(target.id);
    expect(applyTrim(doc, prev!)).toBe(true);

    const remaining = doc.entities.filter((e) => e.id !== target.id && e.type === 'LINE' && Math.abs(e.start.y - 10) < 1e-4);
    expect(remaining.length).toBe(1);
    if (remaining[0].type === 'LINE') {
      expect(remaining[0].end.x).toBeCloseTo(20, 3);
    }
  });

  it('extends open line to boundary intersection', () => {
    const doc = CadDocument.createBlank('mm');
    const shortLine = doc.addEntity({ type: 'LINE', layer: '0', start: { x: 0, y: 10 }, end: { x: 15, y: 10 } }, false);
    doc.addEntity({ type: 'LINE', layer: '0', start: { x: 30, y: 0 }, end: { x: 30, y: 20 } }, false);

    const prev = previewExtend(doc, { x: 14, y: 10 }, 5);
    expect(prev).not.toBeNull();
    expect(prev?.to.x).toBeCloseTo(30, 3);
    expect(applyExtend(doc, prev!)).toBe(true);
    const updated = doc.getEntity(shortLine.id);
    if (updated?.type === 'LINE') {
      expect(updated.end.x).toBeCloseTo(30, 3);
    }
  });

  it('chamfers a rectangle corner with exact bevel lengths', () => {
    const doc = CadDocument.createBlank('mm');
    const rect = doc.addEntity(
      {
        type: 'LWPOLYLINE',
        layer: '0',
        closed: true,
        vertices: [
          { x: 0, y: 0 },
          { x: 50, y: 0 },
          { x: 50, y: 50 },
          { x: 0, y: 50 },
        ],
      },
      false,
    );
    const prev = previewChamfer(doc, { x: 0, y: 0 }, 5, 5, 5);
    expect(prev?.valid).toBe(true);
    expect(applyChamfer(doc, prev!)).toBe(true);
    const updated = doc.getEntity(rect.id) as CadPolylineEntity;
    expect(updated.vertices.length).toBe(5);
  });
});

describe('2D Boolean Operations (Pathfinder)', () => {
  it('computes union, subtract, intersect, and xor of overlapping squares', () => {
    const makePair = () => {
      const doc = CadDocument.createBlank('mm');
      const a = doc.addEntity(
        {
          type: 'LWPOLYLINE',
          layer: '0',
          closed: true,
          vertices: [
            { x: 0, y: 0 },
            { x: 40, y: 0 },
            { x: 40, y: 40 },
            { x: 0, y: 40 },
          ],
        },
        false,
      );
      const b = doc.addEntity(
        {
          type: 'LWPOLYLINE',
          layer: '0',
          closed: true,
          vertices: [
            { x: 20, y: 0 },
            { x: 60, y: 0 },
            { x: 60, y: 40 },
            { x: 20, y: 40 },
          ],
        },
        false,
      );
      return { doc, ids: [a.id, b.id] };
    };

    const totalArea = (ents: CadPolylineEntity[]) =>
      ents.reduce((s, e) => s + Math.abs(polylineSignedArea(e.vertices)), 0);

    const u = makePair();
    const resU = applyBooleanOp(u.doc, u.ids, 'union') as CadPolylineEntity[];
    expect(totalArea(resU)).toBeCloseTo(2400, 0);

    const sub = makePair();
    const resS = applyBooleanOp(sub.doc, sub.ids, 'subtract') as CadPolylineEntity[];
    expect(totalArea(resS)).toBeCloseTo(800, 0);

    const ix = makePair();
    const resI = applyBooleanOp(ix.doc, ix.ids, 'intersect') as CadPolylineEntity[];
    expect(totalArea(resI)).toBeCloseTo(800, 0);

    const xr = makePair();
    const resX = applyBooleanOp(xr.doc, xr.ids, 'xor') as CadPolylineEntity[];
    expect(totalArea(resX)).toBeCloseTo(1600, 0);
  });
});

describe('Grouping, Align, Distribute & Smart Guides', () => {
  it('groups/ungroups and aligns entities cleanly', () => {
    const doc = CadDocument.createBlank('mm');
    const c1 = doc.addEntity({ type: 'CIRCLE', layer: '0', center: { x: 10, y: 10 }, radius: 5 }, false);
    const c2 = doc.addEntity({ type: 'CIRCLE', layer: '0', center: { x: 50, y: 30 }, radius: 5 }, false);
    const c3 = doc.addEntity({ type: 'CIRCLE', layer: '0', center: { x: 100, y: 20 }, radius: 5 }, false);

    const gid = doc.groupEntities([c1.id, c2.id]);
    expect(gid).not.toBeNull();
    expect(doc.expandGroupSelection([c1.id]).sort()).toEqual([c1.id, c2.id].sort());
    expect(doc.ungroupEntities([c1.id])).toBe(2);

    expect(alignEntities(doc, [c1.id, c2.id], 'left')).toBe(true);
    expect(entityBBox(doc.getEntity(c2.id)!).minX).toBeCloseTo(entityBBox(doc.getEntity(c1.id)!).minX, 3);

    expect(distributeEntities(doc, [c1.id, c2.id, c3.id], 'x')).toBe(true);

    const sg = computeSmartGuides(doc, new Set([c2.id]), 999, 0, 1e6);
    expect(sg.guides.length).toBeGreaterThan(0);
  });
});

describe('CNC Production Tools, SVG Bridge & Command Aliases', () => {
  it('selects same-diameter circles and batch updates hole diameter', () => {
    const doc = CadDocument.createBlank('mm');
    const a = doc.addEntity({ type: 'CIRCLE', layer: '0', center: { x: 0, y: 0 }, radius: 2.5 }, false);
    const b = doc.addEntity({ type: 'CIRCLE', layer: '0', center: { x: 30, y: 0 }, radius: 2.5 }, false);
    const c = doc.addEntity({ type: 'CIRCLE', layer: '0', center: { x: 60, y: 0 }, radius: 10 }, false);

    const similar = selectSimilar(doc, a.id, 'sameRadius');
    expect(similar.sort()).toEqual([a.id, b.id].sort());
    expect(similar).not.toContain(c.id);

    expect(batchSetCircleRadius(doc, similar, 4)).toBe(2);
    expect((doc.getEntity(b.id) as { radius: number }).radius).toBe(4);
  });

  it('analyzes CNC millability, sheet stats, scale calibration, hardware templates & SVG round-trip', () => {
    const doc = CadDocument.createBlank('mm');
    doc.addEntity({
      type: 'LWPOLYLINE',
      layer: '0',
      closed: true,
      vertices: [
        { x: 0, y: 0 },
        { x: 50, y: 0 },
        { x: 50, y: 4 },
        { x: 0, y: 4 },
      ],
    }, false);

    const report = analyzeMillability(doc, 6);
    expect(report.tightCorners.length).toBe(4);
    expect(report.narrowPassages.length).toBeGreaterThan(0);

    expect(calibrateDrawingScale(doc, 50, 100)).toBeCloseTo(2, 4);
    const stats = computeSheetUtilization(doc, { enabled: true, width: 1220, height: 2440, margin: 10 });
    expect(stats.usedArea).toBeCloseTo(800, 1);
    expect(alignDrawingToSheetOrigin(doc, 10)).toBe(true);

    const hardware = insertHardwareTemplate(doc, 'camlock3in1', { x: 100, y: 100 }, '0');
    expect(hardware.length).toBe(3);

    const txt = doc.addEntity({ type: 'TEXT', layer: '0', position: { x: 20, y: 20 }, text: 'CNC1', height: 10, rotationDeg: 0 }, false);
    const outlines = convertTextToOutlines(doc, [txt.id]);
    expect(outlines.length).toBeGreaterThan(2);

    const svg = exportCadToSvg(doc);
    expect(svg).toContain('<svg');
    const doc2 = CadDocument.createBlank('mm');
    const imported = importSvgToCad(svg, doc2, '0');
    expect(imported.length).toBeGreaterThan(0);
  });

  it('resolves and matches AutoCAD command aliases', () => {
    expect(resolveCommand('tr')?.tool).toBe('trim');
    expect(resolveCommand('CHA')?.tool).toBe('chamfer');
    expect(resolveCommand('OK')?.action).toBe('overkill');
    expect(matchCommands('P').some((c) => c.alias === 'PL')).toBe(true);
  });
});

describe('Shapr3D Sketch Geometric Constraints & Tangent/Perp Snap', () => {
  it('makes Line + Circle tangent cleanly respecting selection order', () => {
    const doc = CadDocument.createBlank('mm');
    const line = doc.addEntity({ type: 'LINE', layer: '0', start: { x: 0, y: 0 }, end: { x: 80, y: 0 } }, false) as CadLineEntity;
    const circle = doc.addEntity({ type: 'CIRCLE', layer: '0', center: { x: 40, y: 25 }, radius: 10 }, false) as CadCircleEntity;

    expect(getAvailableConstraints([line, circle])).toContain('tangent');
    // Line 为基准（首个选中）时平移圆使其相切（圆心 Y 应从 25 移到 10）
    expect(applySketchConstraint(doc, [line.id, circle.id], 'tangent')).toBe(true);
    expect(circle.center.y).toBeCloseTo(10, 4);

    // 反向选择 Circle 为基准，移开后再对齐时平移 Line 到圆上
    circle.center.y = 30;
    expect(applySketchConstraint(doc, [circle.id, line.id], 'tangent')).toBe(true);
    expect(line.start.y).toBeCloseTo(20, 4);
  });

  it('applies parallel, perpendicular, concentric, coincident, equal & angle/distance lock', () => {
    const doc = CadDocument.createBlank('mm');
    const l1 = doc.addEntity({ type: 'LINE', layer: '0', start: { x: 0, y: 0 }, end: { x: 50, y: 0 } }, false) as CadLineEntity;
    const l2 = doc.addEntity({ type: 'LINE', layer: '0', start: { x: 10, y: 20 }, end: { x: 40, y: 40 } }, false) as CadLineEntity;

    expect(applySketchConstraint(doc, [l1.id, l2.id], 'parallel')).toBe(true);
    expect(l2.start.y).toBeCloseTo(l2.end.y, 4);
    expect(measureSelectionRelation([l1, l2])?.kind).toBe('distance');
    expect(applySelectionRelation(doc, [l1.id, l2.id], 15)).toBe(true);
    expect(Math.abs(l2.start.y - l1.start.y)).toBeCloseTo(15, 4);

    expect(applySketchConstraint(doc, [l1.id, l2.id], 'perpendicular')).toBe(true);
    expect(l2.start.x).toBeCloseTo(l2.end.x, 4);

    expect(applySelectionRelation(doc, [l1.id, l2.id], 45)).toBe(true);
    expect(measureSelectionRelation([l1, l2])?.value).toBeCloseTo(45, 2);

    expect(applySketchConstraint(doc, [l1.id, l2.id], 'equal')).toBe(true);
    expect(dist(l2.start, l2.end)).toBeCloseTo(50, 4);

    const c1 = doc.addEntity({ type: 'CIRCLE', layer: '0', center: { x: 10, y: 10 }, radius: 8 }, false) as CadCircleEntity;
    const c2 = doc.addEntity({ type: 'CIRCLE', layer: '0', center: { x: 40, y: 25 }, radius: 14 }, false) as CadCircleEntity;
    expect(applySketchConstraint(doc, [c1.id, c2.id], 'concentric')).toBe(true);
    expect(c2.center).toEqual({ x: 10, y: 10 });
  });

  it('snaps tangent to circles and perpendicular to lines during live drawing', () => {
    const doc = CadDocument.createBlank('mm');
    doc.addEntity({ type: 'CIRCLE', layer: '0', center: { x: 0, y: 0 }, radius: 10 }, false);
    doc.addEntity({ type: 'LINE', layer: '0', start: { x: 0, y: 30 }, end: { x: 50, y: 30 } }, false);

    // 从 (0, 20) 找圆上半部分切点之一: cos(alpha) = 10/20 = 0.5 -> alpha = 60°, 点 (±8.66, 5)
    const tanSnap = findSnap(doc, { x: 8.6, y: 5.1 }, 10, {
      osnap: true,
      gridSnap: false,
      gridStep: 10,
      ortho: false,
      refPoint: { x: 0, y: 20 },
    });
    expect(tanSnap?.kind).toBe('tangent');
    expect(dist(tanSnap!.point, { x: 0, y: 0 })).toBeCloseTo(10, 3);

    const perpSnap = findSnap(doc, { x: 18, y: 30.2 }, 10, {
      osnap: true,
      gridSnap: false,
      gridStep: 10,
      ortho: false,
      refPoint: { x: 18, y: 10 },
    });
    expect(perpSnap?.kind).toBe('perpendicular');
    expect(perpSnap?.point.x).toBeCloseTo(18, 3);
    expect(perpSnap?.point.y).toBeCloseTo(30, 3);
  });
});

describe('CNC 2D Auto-Nesting (自动排料)', () => {
  it('binds inner holes to their enclosing parent panel and packs with zero overlap & exact kerf gap', () => {
    const doc = CadDocument.createBlank('mm');
    // 零件 A：400×300 外框 + 内部 Ø20 圆孔（距离外框中心 (50, 40)）
    const pA = doc.addEntity({
      type: 'LWPOLYLINE',
      layer: '0',
      closed: true,
      vertices: makeRectVertices({ x: 500, y: 500 }, { x: 900, y: 800 }),
    }, false);
    const holeA = doc.addEntity({ type: 'CIRCLE', layer: '0', center: { x: 700, y: 650 }, radius: 10 }, false);

    // 零件 B..F：更多互不重叠的独立矩形件
    const extras: number[] = [];
    for (let i = 0; i < 5; i++) {
      const r = doc.addEntity({
        type: 'LWPOLYLINE',
        layer: '0',
        closed: true,
        vertices: makeRectVertices({ x: -300 + i * 400, y: -200 }, { x: -300 + i * 400 + 350, y: 100 }),
      }, false);
      extras.push(r.id);
    }

    const parts = extractNestingParts(doc);
    // 零件 A 与 holeA 应合并为 1 个零件，共 6 个零件
    expect(parts.length).toBe(6);

    const res = applyAutoNesting(doc, {
      sheetWidth: 1220,
      sheetHeight: 2440,
      margin: 10,
      partGap: 8,
      allowRotate90: true,
    });

    expect(res.partCount).toBe(6);
    expect(res.placedCount).toBe(6);
    expect(res.unplacedCount).toBe(0);
    expect(res.sheetCount).toBe(1);

    // 验证内孔相对外框依然居中（整体随外框移动或旋转，未脱离板件）
    const boxA = entityBBox(doc.getEntity(pA.id)!);
    const curHole = doc.getEntity(holeA.id) as CadCircleEntity;
    expect(curHole.center.x).toBeCloseTo((boxA.minX + boxA.maxX) * 0.5, 3);
    expect(curHole.center.y).toBeCloseTo((boxA.minY + boxA.maxY) * 0.5, 3);

    // 验证 6 个外轮廓互不重叠且间距 >= partGap - eps，全部位于板材安全区内
    const boxes = [pA.id, ...extras].map((id) => entityBBox(doc.getEntity(id)!));
    for (const b of boxes) {
      expect(b.minX).toBeGreaterThanOrEqual(10 - 1e-4);
      expect(b.minY).toBeGreaterThanOrEqual(10 - 1e-4);
      expect(b.maxX).toBeLessThanOrEqual(1210 + 1e-4);
      expect(b.maxY).toBeLessThanOrEqual(2430 + 1e-4);
    }
    for (let i = 0; i < boxes.length; i++) {
      for (let j = i + 1; j < boxes.length; j++) {
        const a = boxes[i];
        const b = boxes[j];
        const gapX = Math.max(b.minX - a.maxX, a.minX - b.maxX);
        const gapY = Math.max(b.minY - a.maxY, a.minY - b.maxY);
        expect(Math.max(gapX, gapY)).toBeGreaterThanOrEqual(8 - 1e-3);
      }
    }
  });

  it('spills overflow parts onto second sheet, supports 1-step undo, and respects rotation lock', () => {
    const doc = CadDocument.createBlank('mm');
    // 两块 300×300 在 500×400 小板上必须分两张板
    const r1 = doc.addEntity({
      type: 'LWPOLYLINE',
      layer: '0',
      closed: true,
      vertices: makeRectVertices({ x: 0, y: 0 }, { x: 300, y: 300 }),
    }, false);
    const r2 = doc.addEntity({
      type: 'LWPOLYLINE',
      layer: '0',
      closed: true,
      vertices: makeRectVertices({ x: 400, y: 0 }, { x: 700, y: 300 }),
    }, false);

    const res = applyAutoNesting(doc, {
      sheetWidth: 500,
      sheetHeight: 400,
      margin: 10,
      partGap: 10,
      allowRotate90: false,
      sheetSpacing: 80,
    });
    expect(res.sheetCount).toBe(2);
    expect(res.placedCount).toBe(2);
    const b1 = entityBBox(doc.getEntity(r1.id)!);
    const b2 = entityBBox(doc.getEntity(r2.id)!);
    // 其中一块在第 1 张板，另一块在第 2 张板（X >= 500 + 80 + 10）
    expect(Math.min(b1.minX, b2.minX)).toBeCloseTo(10, 3);
    expect(Math.max(b1.minX, b2.minX)).toBeCloseTo(590, 3);

    // 一步 Undo 恢复原坐标
    expect(doc.undo()).toBe(true);
    expect(entityBBox(doc.getEntity(r2.id)!).minX).toBeCloseTo(400, 3);

    // 测试旋转锁定 vs 允许旋转：宽 450×200 的长条放到 300×500 竖板上
    const docRot = CadDocument.createBlank('mm');
    docRot.addEntity({
      type: 'LWPOLYLINE',
      layer: '0',
      closed: true,
      vertices: makeRectVertices({ x: 0, y: 0 }, { x: 450, y: 200 }),
    }, false);
    const noRot = applyAutoNesting(docRot, { sheetWidth: 300, sheetHeight: 500, margin: 10, partGap: 5, allowRotate90: false });
    expect(noRot.unplacedCount).toBe(1);
    const withRot = applyAutoNesting(docRot, { sheetWidth: 300, sheetHeight: 500, margin: 10, partGap: 5, allowRotate90: true });
    expect(withRot.placedCount).toBe(1);
    expect(withRot.unplacedCount).toBe(0);
  });

  it('treats intersecting, protruding, touching, and enclosed entities as a single rigid part', () => {
    const doc = CadDocument.createBlank('mm');
    // 外板 [200..400] × [200..320]
    const panel = doc.addEntity({
      type: 'LWPOLYLINE',
      layer: '0',
      closed: true,
      vertices: makeRectVertices({ x: 200, y: 200 }, { x: 400, y: 320 }),
    }, false);
    // 与外板右边界相交并凸出的榫头/槽 [380..430] × [240..280]
    const intersectingTab = doc.addEntity({
      type: 'LWPOLYLINE',
      layer: '0',
      closed: true,
      vertices: makeRectVertices({ x: 380, y: 240 }, { x: 430, y: 280 }),
    }, false);
    // 与外板上边界相交的半圆孔
    const intersectingCircle = doc.addEntity({
      type: 'CIRCLE',
      layer: '0',
      center: { x: 260, y: 320 },
      radius: 15,
    }, false);
    // 完全位于外板内部的安装孔
    const innerHole = doc.addEntity({
      type: 'CIRCLE',
      layer: '0',
      center: { x: 250, y: 250 },
      radius: 8,
    }, false);

    // 另一件相距 50mm 的独立零件
    doc.addEntity({
      type: 'LWPOLYLINE',
      layer: '0',
      closed: true,
      vertices: makeRectVertices({ x: 500, y: 200 }, { x: 600, y: 300 }),
    }, false);

    const parts = extractNestingParts(doc);
    // 第 1 件整体应包含 4 个图元，第 2 件单独 1 个图元，总共 2 个零件
    expect(parts.length).toBe(2);
    const mergedPart = parts.find((p) => p.entityIds.includes(panel.id));
    expect(mergedPart).toBeDefined();
    expect(mergedPart!.entityIds.sort()).toEqual(
      [panel.id, intersectingTab.id, intersectingCircle.id, innerHole.id].sort(),
    );

    const res = applyAutoNesting(doc, {
      sheetWidth: 1220,
      sheetHeight: 2440,
      margin: 10,
      partGap: 10,
      allowRotate90: false,
    });
    expect(res.partCount).toBe(2);
    expect(res.placedCount).toBe(2);

    // 验证排料平移后 4 个相连/内部图元的相对几何位置完全不变
    const boxPanel = entityBBox(doc.getEntity(panel.id)!);
    const boxTab = entityBBox(doc.getEntity(intersectingTab.id)!);
    const cEdge = doc.getEntity(intersectingCircle.id) as CadCircleEntity;
    const cInner = doc.getEntity(innerHole.id) as CadCircleEntity;
    expect(boxTab.maxX - boxPanel.maxX).toBeCloseTo(30, 3);
    expect(cEdge.center.y - boxPanel.maxY).toBeCloseTo(0, 3);
    expect(cInner.center.x - boxPanel.minX).toBeCloseTo(50, 3);
    expect(cInner.center.y - boxPanel.minY).toBeCloseTo(50, 3);
  });
});
