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
import { CadDocument } from '../apps/web/src/cad/document';
import { dist, entityBBox, evalCubic, polylineSignedArea } from '../apps/web/src/cad/geometry2d';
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
import { exportCadToSvg, importSvgToCad } from '../apps/web/src/cad/svgBridge';
import { applyChamfer, applyExtend, applyTrim, previewChamfer, previewExtend, previewTrim } from '../apps/web/src/cad/trimExtend';
import type { CadPathEntity, CadPolylineEntity } from '../apps/web/src/cad/types';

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
