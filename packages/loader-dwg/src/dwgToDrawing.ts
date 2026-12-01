/**
 * LibreDWG DwgDatabase → ShibaLens DrawingData 中间表示。
 * 直接把解析好的内存结构交给图纸转换器，跳过 DWG → ASCII DXF → 再解析的二次开销和信息损失。
 */
import type {
  Dwg3dFaceEntity,
  DwgArcEntity,
  DwgAttribEntity,
  DwgBoundaryPath,
  DwgCircleEntity,
  DwgDatabase,
  DwgDimensionEntity,
  DwgEdgeBoundaryPath,
  DwgEllipseEntity,
  DwgEntity,
  DwgHatchEntity,
  DwgInsertEntity,
  DwgLWPolylineEntity,
  DwgLeaderEntity,
  DwgLineEntity,
  DwgMLineEntity,
  DwgMTextEntity,
  DwgMultiLeaderEntity,
  DwgPoint3D,
  DwgPolyline2dEntity,
  DwgPolyline3dEntity,
  DwgPolylineBoundaryPath,
  DwgSolidEntity,
  DwgSplineEntity,
  DwgTableEntity,
  DwgTextEntity,
  DwgWipeoutEntity,
} from '@mlightcad/libredwg-web';
import type {
  DrawingBlock,
  DrawingCommon,
  DrawingData,
  DrawingEntity,
  DrawingLType,
  DrawingLayer,
  DrawingLayout,
  HatchBoundary,
  HatchEdge,
  PolyVertex,
  Vec3,
} from '@shibalens/loaders/dxf';

const RAD_TO_DEG = 180 / Math.PI;

function pt3(p?: Partial<DwgPoint3D> | null, zFallback = 0): Vec3 {
  return { x: p?.x ?? 0, y: p?.y ?? 0, z: p?.z ?? zFallback };
}

function hasNonDefaultExtrusion(ext?: Partial<DwgPoint3D> | null): Vec3 | undefined {
  if (!ext) return undefined;
  const x = ext.x ?? 0;
  const y = ext.y ?? 0;
  const z = ext.z ?? 1;
  if (Math.abs(x) < 1e-9 && Math.abs(y) < 1e-9 && Math.abs(z - 1) < 1e-9) return undefined;
  return { x, y, z };
}

function commonOf(e: DwgEntity, paperSpace: boolean, layoutName?: string): DrawingCommon {
  const trueColor = e.color !== undefined ? e.color & 0xffffff : undefined;
  return {
    layer: e.layer?.trim() || '0',
    colorNumber: e.colorIndex,
    trueColor,
    lineTypeName: e.lineType,
    lineTypeScale: e.lineTypeScale,
    lineWeight: e.lineweight,
    visible: e.isVisible !== false,
    paperSpace: paperSpace || e.isInPaperSpace || undefined,
    layout: layoutName,
    ownerHandle: e.ownerBlockRecordSoftId,
  };
}

function convertHatchBoundary(bp: DwgBoundaryPath): HatchBoundary | null {
  if ('vertices' in bp) {
    const p = bp as DwgPolylineBoundaryPath;
    return {
      kind: 'polyline',
      typeFlag: p.boundaryPathTypeFlag,
      closed: !!p.isClosed,
      vertices: (p.vertices ?? []).map((v) => ({ x: v.x, y: v.y, bulge: v.bulge })),
    };
  }
  const ep = bp as DwgEdgeBoundaryPath<never>;
  const edges: HatchEdge[] = [];
  for (const raw of (ep.edges ?? []) as unknown as Record<string, unknown>[]) {
    const t = raw.type as number;
    if (t === 1) {
      const s = raw.start as { x: number; y: number };
      const en = raw.end as { x: number; y: number };
      if (s && en) edges.push({ kind: 'line', start: { x: s.x, y: s.y }, end: { x: en.x, y: en.y } });
    } else if (t === 2) {
      const c = raw.center as { x: number; y: number };
      if (c) {
        edges.push({
          kind: 'arc',
          center: { x: c.x, y: c.y },
          radius: Number(raw.radius ?? 0),
          startAngle: Number(raw.startAngle ?? 0),
          endAngle: Number(raw.endAngle ?? 0),
          ccw: raw.isCCW !== false,
        });
      }
    } else if (t === 3) {
      const c = raw.center as { x: number; y: number };
      const maj = raw.end as { x: number; y: number };
      if (c && maj) {
        edges.push({
          kind: 'ellipse',
          center: { x: c.x, y: c.y },
          major: { x: maj.x, y: maj.y },
          axisRatio: Number(raw.lengthOfMinorAxis ?? 1),
          startAngle: Number(raw.startAngle ?? 0),
          endAngle: Number(raw.endAngle ?? 0),
          ccw: raw.isCCW !== false,
        });
      }
    } else if (t === 4) {
      const cps = (raw.controlPoints as { x: number; y: number; weight?: number }[] | undefined) ?? [];
      const fits = (raw.fitDatum as { x: number; y: number }[] | undefined) ?? [];
      edges.push({
        kind: 'spline',
        degree: Number(raw.degree ?? 3),
        knots: (raw.knots as number[] | undefined) ?? [],
        controlPoints: cps.map((p) => ({ x: p.x, y: p.y })),
        weights: cps.map((p) => p.weight ?? 1),
        fitPoints: fits.map((p) => ({ x: p.x, y: p.y })),
      });
    }
  }
  return edges.length ? { kind: 'edges', typeFlag: ep.boundaryPathTypeFlag, edges } : null;
}

function convertEntity(raw: DwgEntity, paperSpace: boolean, layoutName?: string): DrawingEntity | null {
  const common = commonOf(raw, paperSpace, layoutName);

  switch (raw.type) {
    case 'LINE': {
      const e = raw as DwgLineEntity;
      return { ...common, type: 'LINE', start: pt3(e.startPoint), end: pt3(e.endPoint) };
    }

    case 'LWPOLYLINE': {
      const e = raw as DwgLWPolylineEntity;
      const closed = (e.flag & 512) !== 0 || (e.flag & 1) !== 0;
      return {
        ...common,
        extrusion: hasNonDefaultExtrusion(e.extrusionDirection),
        type: 'LWPOLYLINE',
        elevation: e.elevation ?? 0,
        closed,
        vertices: (e.vertices ?? []).map((v) => ({ x: v.x, y: v.y, bulge: v.bulge })),
      };
    }

    case 'POLYLINE2D':
    case 'POLYLINE': {
      const e = raw as DwgPolyline2dEntity;
      const flags = e.flag ?? 0;
      const verts: PolyVertex[] = (e.vertices ?? []).map((v) => ({
        x: v.x,
        y: v.y,
        z: v.z ?? e.elevation ?? 0,
        bulge: (v as unknown as { bulge?: number }).bulge,
      }));
      return {
        ...common,
        extrusion: hasNonDefaultExtrusion(e.extrusionDirection),
        type: 'POLYLINE',
        vertices: verts,
        closed: (flags & 1) !== 0,
        elevation: e.elevation ?? 0,
        is3d: (flags & 8) !== 0,
        polyfaceMesh: (flags & 64) !== 0,
        polygonMesh: (flags & 16) !== 0,
      };
    }

    case 'POLYLINE3D': {
      const e = raw as DwgPolyline3dEntity;
      const flags = e.flag ?? 0;
      return {
        ...common,
        type: 'POLYLINE',
        vertices: (e.vertices ?? []).map((v) => ({ x: v.x, y: v.y, z: v.z ?? 0 })),
        closed: (flags & 1) !== 0,
        elevation: 0,
        is3d: true,
        polyfaceMesh: (flags & 64) !== 0,
        polygonMesh: (flags & 16) !== 0,
      };
    }

    case 'CIRCLE': {
      const e = raw as DwgCircleEntity;
      return {
        ...common,
        extrusion: hasNonDefaultExtrusion(e.extrusionDirection),
        type: 'CIRCLE',
        center: pt3(e.center),
        radius: e.radius ?? 0,
      };
    }

    case 'ARC': {
      const e = raw as DwgArcEntity;
      return {
        ...common,
        extrusion: hasNonDefaultExtrusion(e.extrusionDirection),
        type: 'ARC',
        center: pt3(e.center),
        radius: e.radius ?? 0,
        startAngle: e.startAngle ?? 0,
        endAngle: e.endAngle ?? Math.PI * 2,
      };
    }

    case 'ELLIPSE': {
      const e = raw as DwgEllipseEntity;
      return {
        ...common,
        extrusion: hasNonDefaultExtrusion(e.extrusionDirection),
        type: 'ELLIPSE',
        center: pt3(e.center),
        major: pt3(e.majorAxisEndPoint),
        axisRatio: e.axisRatio ?? 1,
        startAngle: e.startAngle ?? 0,
        endAngle: e.endAngle ?? Math.PI * 2,
      };
    }

    case 'SPLINE': {
      const e = raw as DwgSplineEntity;
      return {
        ...common,
        type: 'SPLINE',
        degree: e.degree ?? 3,
        closed: ((e.flag ?? 0) & 1) !== 0,
        knots: e.knots ?? [],
        controlPoints: (e.controlPoints ?? []).map((p) => pt3(p)),
        weights: e.weights ?? [],
        fitPoints: (e.fitPoints ?? []).map((p) => pt3(p)),
      };
    }

    case 'SOLID':
    case 'TRACE': {
      const e = raw as DwgSolidEntity;
      const c1 = pt3(e.corner1);
      const c2 = pt3(e.corner2);
      const c3 = pt3(e.corner3);
      const c4 = e.corner4 ? pt3(e.corner4) : c3;
      return {
        ...common,
        extrusion: hasNonDefaultExtrusion(e.extrusionDirection),
        type: raw.type === 'TRACE' ? 'TRACE' : 'SOLID',
        corners: [c1, c2, c3, c4],
        elevation: 0,
      };
    }

    case '3DFACE': {
      const e = raw as Dwg3dFaceEntity;
      const verts = [pt3(e.corner1), pt3(e.corner2), pt3(e.corner3)];
      if (e.corner4) verts.push(pt3(e.corner4));
      return { ...common, type: '3DFACE', vertices: verts };
    }

    case 'TEXT': {
      const e = raw as DwgTextEntity;
      const z = e.elevation ?? 0;
      const hasAlign = (e.halign ?? 0) !== 0 || (e.valign ?? 0) !== 0;
      return {
        ...common,
        extrusion: hasNonDefaultExtrusion(e.extrusionDirection),
        type: 'TEXT',
        string: e.text ?? '',
        position: pt3(e.startPoint, z),
        alignPoint: hasAlign && e.endPoint ? pt3(e.endPoint, z) : undefined,
        height: e.textHeight ?? 2.5,
        rotationDeg: (e.rotation ?? 0) * RAD_TO_DEG,
        hAlign: e.halign ?? 0,
        vAlign: e.valign ?? 0,
        genFlags: e.generationFlag,
      };
    }

    case 'ATTRIB': {
      const e = raw as DwgAttribEntity;
      const tb = e.text;
      if (!tb) return null;
      const z = tb.elevation ?? 0;
      const hasAlign = (tb.halign ?? 0) !== 0 || (tb.valign ?? 0) !== 0;
      return {
        ...common,
        extrusion: hasNonDefaultExtrusion(tb.extrusionDirection),
        type: 'ATTRIB',
        string: tb.text ?? '',
        position: pt3(tb.startPoint, z),
        alignPoint: hasAlign && (e.alignmentPoint || tb.endPoint) ? pt3(e.alignmentPoint ?? tb.endPoint, z) : undefined,
        height: tb.textHeight ?? 2.5,
        rotationDeg: (tb.rotation ?? 0) * RAD_TO_DEG,
        hAlign: tb.halign ?? 0,
        vAlign: tb.valign ?? 0,
        invisible: ((e.flags ?? 0) & 1) !== 0,
      };
    }

    case 'MTEXT': {
      const e = raw as DwgMTextEntity;
      const dir = e.direction;
      const hasDir = dir && (Math.abs(dir.x) > 1e-9 || Math.abs(dir.y) > 1e-9);
      return {
        ...common,
        extrusion: hasNonDefaultExtrusion(e.extrusionDirection),
        type: 'MTEXT',
        string: e.text ?? '',
        position: pt3(e.insertionPoint),
        height: e.textHeight ?? 2.5,
        rotationDeg: (e.rotation ?? 0) * RAD_TO_DEG,
        xAxis: hasDir ? pt3(dir) : undefined,
        attachmentPoint: e.attachmentPoint ?? 1,
      };
    }

    case 'INSERT': {
      const e = raw as DwgInsertEntity;
      const attribs: DrawingEntity[] = [];
      for (const a of e.attribs ?? []) {
        const ca = convertEntity(a, paperSpace, layoutName);
        if (ca) attribs.push(ca);
      }
      return {
        ...common,
        extrusion: hasNonDefaultExtrusion(e.extrusionDirection),
        type: 'INSERT',
        block: e.name ?? '',
        position: pt3(e.insertionPoint),
        scaleX: e.xScale ?? 1,
        scaleY: e.yScale ?? 1,
        scaleZ: e.zScale ?? 1,
        rotationDeg: (e.rotation ?? 0) * RAD_TO_DEG,
        rowCount: Math.max(1, e.rowCount ?? 1),
        columnCount: Math.max(1, e.columnCount ?? 1),
        rowSpacing: e.rowSpacing ?? 0,
        columnSpacing: e.columnSpacing ?? 0,
        attribs: attribs.length ? attribs : undefined,
      };
    }

    case 'DIMENSION': {
      const e = raw as DwgDimensionEntity;
      return {
        ...common,
        type: 'DIMENSION',
        block: e.name,
        text: e.text,
        textMidpoint: e.textPoint ? pt3(e.textPoint) : undefined,
        defPoint: e.definitionPoint ? pt3(e.definitionPoint) : undefined,
        measureStart: 'subDefinitionPoint1' in e && e.subDefinitionPoint1 ? pt3(e.subDefinitionPoint1) : undefined,
        measureEnd: 'subDefinitionPoint2' in e && e.subDefinitionPoint2 ? pt3(e.subDefinitionPoint2) : undefined,
      };
    }

    case 'HATCH': {
      const e = raw as DwgHatchEntity;
      const boundaries: HatchBoundary[] = [];
      for (const bp of e.boundaryPaths ?? []) {
        const converted = convertHatchBoundary(bp);
        if (converted) boundaries.push(converted);
      }
      const defLines = (e.definitionLines ?? []).map((dl) => ({
        angleDeg: (dl.angle ?? 0) * RAD_TO_DEG,
        base: { x: dl.base?.x ?? 0, y: dl.base?.y ?? 0 },
        offset: { x: dl.offset?.x ?? 0, y: dl.offset?.y ?? 0 },
        dashes: dl.dashLengths ?? [],
      }));
      return {
        ...common,
        extrusion: hasNonDefaultExtrusion(e.extrusionDirection),
        type: 'HATCH',
        solidFill: e.solidFill === 1,
        patternName: e.patternName ?? '',
        elevation: e.offsetVector?.z ?? 0,
        boundaries,
        defLines,
        patternScale: e.patternScale,
        patternAngleDeg: e.patternAngle !== undefined ? e.patternAngle * RAD_TO_DEG : undefined,
      };
    }

    case 'LEADER': {
      const e = raw as DwgLeaderEntity;
      return { ...common, type: 'LEADER', vertices: (e.vertices ?? []).map((v) => pt3(v)) };
    }

    case 'MULTILEADER':
    case 'MLEADER': {
      const e = raw as DwgMultiLeaderEntity;
      const leaderLines: Vec3[][] = [];
      for (const leader of e.leaderSections ?? []) {
        for (const line of leader.leaderLines ?? []) {
          const pts = (line.vertices ?? []).map((v) => pt3(v));
          if (leader.lastLeaderLinePoint) pts.push(pt3(leader.lastLeaderLinePoint));
          if (pts.length >= 2) leaderLines.push(pts);
        }
      }
      const text = e.textContent;
      const textPos = e.textAnchor ? pt3(e.textAnchor) : undefined;
      const textHeight = e.textHeight;
      const textRotDeg = e.textRotation !== undefined ? e.textRotation * RAD_TO_DEG : undefined;
      return {
        ...common,
        type: 'MLEADER',
        leaderLines,
        text,
        textPosition: textPos,
        textHeight,
        textRotationDeg: textRotDeg,
      };
    }

    case 'MLINE': {
      const e = raw as DwgMLineEntity;
      return {
        ...common,
        type: 'MLINE',
        vertices: (e.vertices ?? []).map((v) => pt3(v.vertex)),
        closed: ((e.flags ?? 0) & 2) !== 0,
      };
    }

    case 'TABLE':
    case 'ACAD_TABLE': {
      const e = raw as DwgTableEntity;
      const cells: { row: number; col: number; text: string; textHeight?: number }[] = [];
      const cols = Math.max(1, e.columnWidthArr?.length ?? 1);
      (e.cells ?? []).forEach((cell, idx) => {
        if (cell.text) {
          cells.push({ row: Math.floor(idx / cols), col: idx % cols, text: cell.text, textHeight: cell.textHeight });
        }
      });
      return {
        ...common,
        type: 'TABLE',
        block: e.name,
        position: pt3(e.startPoint),
        rowHeights: e.rowHeightArr ?? [],
        colWidths: e.columnWidthArr ?? [],
        cells,
      };
    }

    case 'WIPEOUT': {
      const e = raw as DwgWipeoutEntity;
      const ins = pt3(e.position);
      const u = pt3(e.uPixel);
      const v = pt3(e.vPixel);
      const verts = (e.clippingBoundaryPath ?? []).map((p) => ({
        x: ins.x + u.x * (p.x + 0.5) + v.x * (0.5 - p.y),
        y: ins.y + u.y * (p.x + 0.5) + v.y * (0.5 - p.y),
        z: ins.z,
      }));
      return { ...common, type: 'WIPEOUT', vertices: verts };
    }

    default:
      return null;
  }
}

export function dwgDatabaseToDrawing(db: DwgDatabase): DrawingData {
  const header = {
    insUnits: db.header?.INSUNITS,
    ltScale: db.header?.LTSCALE,
    codepage: db.header?.DWGCODEPAGE,
    acadVer: db.header?.ACADVER,
  };

  const layers = new Map<string, DrawingLayer>();
  for (const l of db.tables?.LAYER?.entries ?? []) {
    if (!l.name) continue;
    // libredwg-web 把 layer.color 默认设为 0xffffff (16777215)：仅当 colorIndex 不是 1..255 时才视 color 为真彩色
    const isAci = l.colorIndex !== undefined && l.colorIndex >= 1 && l.colorIndex <= 255;
    const hasTrueColor = !isAci && l.color !== undefined && (l.color & 0xffffff) !== 0xffffff;
    layers.set(l.name.toLowerCase(), {
      name: l.name,
      colorNumber: isAci ? l.colorIndex : undefined,
      trueColor: hasTrueColor ? l.color & 0xffffff : undefined,
      frozen: !!l.frozen,
      off: !!l.off || (l.colorIndex !== undefined && l.colorIndex < 0),
      lineTypeName: l.lineType,
      lineWeight: l.lineweight,
    });
  }

  const ltypes = new Map<string, DrawingLType>();
  for (const lt of db.tables?.LTYPE?.entries ?? []) {
    if (!lt.name) continue;
    ltypes.set(lt.name.toLowerCase(), {
      name: lt.name,
      patternLength: lt.totalPatternLength ?? 0,
      pattern: (lt.pattern ?? []).map((p) => p.elementLength),
    });
  }

  const blockHandles = new Map<string, string>();
  for (const btr of db.tables?.BLOCK_RECORD?.entries ?? []) {
    if (btr.handle && btr.name) blockHandles.set(btr.handle.toUpperCase(), btr.name);
  }

  // 构建布局列表以及 blockRecordHandle → layoutName 映射
  const handleToLayout = new Map<string, { name: string; isModel: boolean }>();
  const layouts: DrawingLayout[] = [];
  for (const l of db.objects?.LAYOUT ?? []) {
    if (!l.layoutName) continue;
    const bHandle = l.paperSpaceTableId?.toUpperCase();
    const blockName = bHandle ? blockHandles.get(bHandle) : undefined;
    const isModel = l.layoutName.toLowerCase() === 'model' || blockName?.toLowerCase() === '*model_space';
    layouts.push({
      name: l.layoutName,
      tabOrder: l.tabOrder ?? 0,
      blockRecordHandle: bHandle,
      blockName,
      isModel,
    });
    if (bHandle) handleToLayout.set(bHandle, { name: l.layoutName, isModel });
  }
  layouts.sort((a, b) => a.tabOrder - b.tabOrder);

  const blocks = new Map<string, DrawingBlock>();
  const entities: DrawingEntity[] = [];

  for (const btr of db.tables?.BLOCK_RECORD?.entries ?? []) {
    if (!btr.name) continue;
    const upper = btr.name.toUpperCase();
    const isMS = upper === '*MODEL_SPACE';
    const isPS = upper.startsWith('*PAPER_SPACE');

    if (isMS || isPS) {
      const bHandle = btr.handle?.toUpperCase();
      const layoutInfo = bHandle ? handleToLayout.get(bHandle) : undefined;
      const layoutName = isMS ? 'Model' : layoutInfo?.name ?? btr.name;
      for (const raw of btr.entities ?? []) {
        const converted = convertEntity(raw, isPS, layoutName);
        if (converted) entities.push(converted);
      }
    } else {
      const blockEntities: DrawingEntity[] = [];
      for (const raw of btr.entities ?? []) {
        const converted = convertEntity(raw, false);
        if (converted) blockEntities.push(converted);
      }
      blocks.set(btr.name.toLowerCase(), {
        name: btr.name,
        handle: btr.handle?.toUpperCase(),
        basePoint: pt3(btr.basePoint),
        entities: blockEntities,
      });
    }
  }

  return { header, layers, ltypes, blocks, entities, layouts, blockHandles };
}
