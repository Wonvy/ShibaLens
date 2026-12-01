/**
 * DrawingData → ASCII DXF (AC1015 / AutoCAD 2000) 导出器。
 * 保留真实坐标、LWPOLYLINE bulge 圆弧、图层顺序与颜色，专为 CNC CAM 软件兼容性优化。
 */
import type { DrawingData, DrawingEntity, DrawingLayer, DrawingLType, Vec3 } from './ir';

export interface WriteDxfOptions {
  /** 图层顺序（小写或原始名均可）；决定 LAYER 表和 ENTITIES 段的输出顺序 */
  layerOrder?: string[];
}

function fmtNum(n: number): string {
  if (!Number.isFinite(n)) return '0';
  const v = Math.abs(n) < 1e-12 ? 0 : n;
  // 保留足够精度同时去掉尾部多余 0
  return Number(v.toFixed(6)).toString();
}

function pushPair(out: string[], code: number, value: string | number): void {
  out.push(String(code), typeof value === 'number' ? String(value) : value);
}

function pushNum(out: string[], code: number, value: number): void {
  out.push(String(code), fmtNum(value));
}

function pushPt3(out: string[], baseCode: number, p: Vec3): void {
  pushNum(out, baseCode, p.x);
  pushNum(out, baseCode + 10, p.y);
  pushNum(out, baseCode + 20, p.z);
}

function radToDeg(rad: number): number {
  return (rad * 180) / Math.PI;
}

class HandleGen {
  private next = 0x100;
  take(): string {
    return (this.next++).toString(16).toUpperCase();
  }
}

function orderedLayers(data: DrawingData, layerOrder?: string[]): DrawingLayer[] {
  const result: DrawingLayer[] = [];
  const seen = new Set<string>();
  const addByKey = (key: string) => {
    if (seen.has(key)) return;
    const layer = data.layers.get(key);
    if (!layer) return;
    seen.add(key);
    result.push(layer);
  };
  if (layerOrder) {
    for (const name of layerOrder) addByKey(name.toLowerCase());
  }
  for (const key of data.layers.keys()) addByKey(key);
  if (!seen.has('0')) {
    result.unshift({ name: '0', colorNumber: 7, frozen: false, off: false, lineTypeName: 'CONTINUOUS' });
  }
  return result;
}

function computeExtents(entities: DrawingEntity[]): { min: Vec3; max: Vec3 } | null {
  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  const bump = (x: number, y: number, z = 0) => {
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) return;
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (z < minZ) minZ = z;
    if (x > maxX) maxX = x;
    if (y > maxY) maxY = y;
    if (z > maxZ) maxZ = z;
  };
  for (const e of entities) {
    switch (e.type) {
      case 'LINE':
        bump(e.start.x, e.start.y, e.start.z);
        bump(e.end.x, e.end.y, e.end.z);
        break;
      case 'LWPOLYLINE':
      case 'POLYLINE':
        for (const v of e.vertices) bump(v.x, v.y, v.z ?? e.elevation);
        break;
      case 'CIRCLE':
      case 'ARC':
        bump(e.center.x - e.radius, e.center.y - e.radius, e.center.z);
        bump(e.center.x + e.radius, e.center.y + e.radius, e.center.z);
        break;
      case 'ELLIPSE': {
        const r = Math.hypot(e.major.x, e.major.y);
        bump(e.center.x - r, e.center.y - r, e.center.z);
        bump(e.center.x + r, e.center.y + r, e.center.z);
        break;
      }
      case 'SPLINE':
        for (const p of e.controlPoints) bump(p.x, p.y, p.z);
        for (const p of e.fitPoints) bump(p.x, p.y, p.z);
        break;
      case 'TEXT':
      case 'MTEXT':
      case 'ATTRIB':
      case 'INSERT':
        bump(e.position.x, e.position.y, e.position.z);
        break;
      case 'SOLID':
      case 'TRACE':
        for (const c of e.corners) bump(c.x, c.y, c.z);
        break;
      case '3DFACE':
        for (const v of e.vertices) bump(v.x, v.y, v.z);
        break;
      default:
        break;
    }
  }
  if (!Number.isFinite(minX)) return null;
  return { min: { x: minX, y: minY, z: minZ }, max: { x: maxX, y: maxY, z: maxZ } };
}

function writeCommon(out: string[], e: DrawingEntity, handles: HandleGen, subclass?: string): void {
  pushPair(out, 5, handles.take());
  pushPair(out, 100, 'AcDbEntity');
  pushPair(out, 8, e.layer || '0');
  if (e.lineTypeName && e.lineTypeName.toUpperCase() !== 'BYLAYER') {
    pushPair(out, 6, e.lineTypeName);
  }
  if (e.colorNumber !== undefined && e.colorNumber !== 256) {
    pushPair(out, 62, e.colorNumber);
  }
  if (e.trueColor !== undefined) {
    pushPair(out, 420, e.trueColor & 0xffffff);
  }
  if (e.visible === false) {
    pushPair(out, 60, 1);
  }
  if (subclass) pushPair(out, 100, subclass);
}

function writeEntity(out: string[], e: DrawingEntity, handles: HandleGen): void {
  switch (e.type) {
    case 'LINE': {
      pushPair(out, 0, 'LINE');
      writeCommon(out, e, handles, 'AcDbLine');
      pushPt3(out, 10, e.start);
      pushPt3(out, 11, e.end);
      break;
    }

    case 'LWPOLYLINE': {
      if (!e.vertices.length) break;
      pushPair(out, 0, 'LWPOLYLINE');
      writeCommon(out, e, handles, 'AcDbPolyline');
      pushPair(out, 90, e.vertices.length);
      pushPair(out, 70, e.closed ? 1 : 0);
      if (e.elevation) pushNum(out, 38, e.elevation);
      for (const v of e.vertices) {
        pushNum(out, 10, v.x);
        pushNum(out, 20, v.y);
        if (v.bulge && Math.abs(v.bulge) > 1e-9) pushNum(out, 42, v.bulge);
      }
      break;
    }

    case 'POLYLINE': {
      if (!e.vertices.length) break;
      if (!e.is3d && !e.polyfaceMesh && !e.polygonMesh) {
        pushPair(out, 0, 'LWPOLYLINE');
        writeCommon(out, e, handles, 'AcDbPolyline');
        pushPair(out, 90, e.vertices.length);
        pushPair(out, 70, e.closed ? 1 : 0);
        if (e.elevation) pushNum(out, 38, e.elevation);
        for (const v of e.vertices) {
          pushNum(out, 10, v.x);
          pushNum(out, 20, v.y);
          if (v.bulge && Math.abs(v.bulge) > 1e-9) pushNum(out, 42, v.bulge);
        }
        break;
      }
      pushPair(out, 0, 'POLYLINE');
      writeCommon(out, e, handles, 'AcDb3dPolyline');
      pushPair(out, 66, 1);
      pushNum(out, 10, 0);
      pushNum(out, 20, 0);
      pushNum(out, 30, e.elevation);
      let flags = e.closed ? 1 : 0;
      if (e.is3d) flags |= 8;
      if (e.polygonMesh) flags |= 16;
      if (e.polyfaceMesh) flags |= 64;
      pushPair(out, 70, flags);
      for (const v of e.vertices) {
        pushPair(out, 0, 'VERTEX');
        pushPair(out, 5, handles.take());
        pushPair(out, 100, 'AcDbVertex');
        pushPair(out, 8, e.layer || '0');
        pushNum(out, 10, v.x);
        pushNum(out, 20, v.y);
        pushNum(out, 30, v.z ?? e.elevation);
        if (v.bulge && Math.abs(v.bulge) > 1e-9) pushNum(out, 42, v.bulge);
      }
      pushPair(out, 0, 'SEQEND');
      pushPair(out, 5, handles.take());
      pushPair(out, 8, e.layer || '0');
      break;
    }

    case 'CIRCLE': {
      pushPair(out, 0, 'CIRCLE');
      writeCommon(out, e, handles, 'AcDbCircle');
      pushPt3(out, 10, e.center);
      pushNum(out, 40, e.radius);
      break;
    }

    case 'ARC': {
      pushPair(out, 0, 'ARC');
      writeCommon(out, e, handles, 'AcDbCircle');
      pushPt3(out, 10, e.center);
      pushNum(out, 40, e.radius);
      pushPair(out, 100, 'AcDbArc');
      pushNum(out, 50, radToDeg(e.startAngle));
      pushNum(out, 51, radToDeg(e.endAngle));
      break;
    }

    case 'ELLIPSE': {
      pushPair(out, 0, 'ELLIPSE');
      writeCommon(out, e, handles, 'AcDbEllipse');
      pushPt3(out, 10, e.center);
      pushPt3(out, 11, e.major);
      pushNum(out, 40, e.axisRatio);
      pushNum(out, 41, e.startAngle);
      pushNum(out, 42, e.endAngle);
      break;
    }

    case 'SPLINE': {
      pushPair(out, 0, 'SPLINE');
      writeCommon(out, e, handles, 'AcDbSpline');
      pushPair(out, 70, e.closed ? 1 : 0);
      pushPair(out, 71, e.degree);
      pushPair(out, 72, e.knots.length);
      pushPair(out, 73, e.controlPoints.length);
      pushPair(out, 74, e.fitPoints.length);
      for (const k of e.knots) pushNum(out, 40, k);
      const hasWeights = e.weights.length === e.controlPoints.length && e.weights.some((w) => Math.abs(w - 1) > 1e-6);
      if (hasWeights) {
        for (const w of e.weights) pushNum(out, 41, w);
      }
      for (const p of e.controlPoints) pushPt3(out, 10, p);
      for (const p of e.fitPoints) pushPt3(out, 11, p);
      break;
    }

    case 'TEXT': {
      pushPair(out, 0, 'TEXT');
      writeCommon(out, e, handles, 'AcDbText');
      pushPt3(out, 10, e.position);
      pushNum(out, 40, e.height);
      pushPair(out, 1, e.string);
      if (e.rotationDeg) pushNum(out, 50, e.rotationDeg);
      if (e.genFlags) pushPair(out, 71, e.genFlags);
      if (e.hAlign) pushPair(out, 72, e.hAlign);
      if (e.alignPoint) pushPt3(out, 11, e.alignPoint);
      pushPair(out, 100, 'AcDbText');
      if (e.vAlign) pushPair(out, 73, e.vAlign);
      break;
    }

    case 'MTEXT': {
      pushPair(out, 0, 'MTEXT');
      writeCommon(out, e, handles, 'AcDbMText');
      pushPt3(out, 10, e.position);
      pushNum(out, 40, e.height);
      pushPair(out, 71, e.attachmentPoint || 1);
      if (e.xAxis) pushPt3(out, 11, e.xAxis);
      if (e.rotationDeg !== undefined) pushNum(out, 50, e.rotationDeg);
      pushPair(out, 1, e.string);
      break;
    }

    case 'INSERT': {
      pushPair(out, 0, 'INSERT');
      writeCommon(out, e, handles, 'AcDbBlockReference');
      pushPair(out, 2, e.block);
      pushPt3(out, 10, e.position);
      if (e.scaleX !== 1) pushNum(out, 41, e.scaleX);
      if (e.scaleY !== 1) pushNum(out, 42, e.scaleY);
      if (e.scaleZ !== 1) pushNum(out, 43, e.scaleZ);
      if (e.rotationDeg) pushNum(out, 50, e.rotationDeg);
      if (e.columnCount > 1) pushPair(out, 70, e.columnCount);
      if (e.rowCount > 1) pushPair(out, 71, e.rowCount);
      if (e.columnSpacing) pushNum(out, 44, e.columnSpacing);
      if (e.rowSpacing) pushNum(out, 45, e.rowSpacing);
      break;
    }

    case 'SOLID':
    case 'TRACE': {
      if (e.corners.length < 3) break;
      pushPair(out, 0, e.type);
      writeCommon(out, e, handles, 'AcDbTrace');
      const c0 = e.corners[0];
      const c1 = e.corners[1] ?? c0;
      const c2 = e.corners[2] ?? c1;
      const c3 = e.corners[3] ?? c2;
      pushPt3(out, 10, c0);
      pushPt3(out, 11, c1);
      pushPt3(out, 12, c2);
      pushPt3(out, 13, c3);
      break;
    }

    case '3DFACE': {
      if (e.vertices.length < 3) break;
      pushPair(out, 0, '3DFACE');
      writeCommon(out, e, handles, 'AcDbFace');
      const v0 = e.vertices[0];
      const v1 = e.vertices[1] ?? v0;
      const v2 = e.vertices[2] ?? v1;
      const v3 = e.vertices[3] ?? v2;
      pushPt3(out, 10, v0);
      pushPt3(out, 11, v1);
      pushPt3(out, 12, v2);
      pushPt3(out, 13, v3);
      break;
    }

    default:
      break;
  }
}

export function writeDxf(data: DrawingData, options: WriteDxfOptions = {}): string {
  const out: string[] = [];
  const handles = new HandleGen();
  const layers = orderedLayers(data, options.layerOrder);
  const layerOrderMap = new Map<string, number>();
  layers.forEach((l, idx) => layerOrderMap.set(l.name.toLowerCase(), idx));

  const modelEntities = data.entities.filter((e) => !e.paperSpace);
  const extents = computeExtents(modelEntities);

  // HEADER
  pushPair(out, 0, 'SECTION');
  pushPair(out, 2, 'HEADER');
  pushPair(out, 9, '$ACADVER');
  pushPair(out, 1, 'AC1015');
  pushPair(out, 9, '$DWGCODEPAGE');
  pushPair(out, 3, 'ANSI_936');
  pushPair(out, 9, '$INSUNITS');
  pushPair(out, 70, data.header.insUnits ?? 4);
  pushPair(out, 9, '$LTSCALE');
  pushNum(out, 40, data.header.ltScale && data.header.ltScale > 0 ? data.header.ltScale : 1);
  if (extents) {
    pushPair(out, 9, '$EXTMIN');
    pushPt3(out, 10, extents.min);
    pushPair(out, 9, '$EXTMAX');
    pushPt3(out, 10, extents.max);
  }
  pushPair(out, 0, 'ENDSEC');

  // TABLES
  pushPair(out, 0, 'SECTION');
  pushPair(out, 2, 'TABLES');

  // LTYPE table
  const ltypes: DrawingLType[] = [
    { name: 'CONTINUOUS', patternLength: 0, pattern: [] },
    ...[...data.ltypes.values()].filter((lt) => lt.name.toUpperCase() !== 'CONTINUOUS'),
  ];
  pushPair(out, 0, 'TABLE');
  pushPair(out, 2, 'LTYPE');
  pushPair(out, 5, handles.take());
  pushPair(out, 100, 'AcDbSymbolTable');
  pushPair(out, 70, ltypes.length);
  for (const lt of ltypes) {
    pushPair(out, 0, 'LTYPE');
    pushPair(out, 5, handles.take());
    pushPair(out, 100, 'AcDbSymbolTableRecord');
    pushPair(out, 100, 'AcDbLinetypeTableRecord');
    pushPair(out, 2, lt.name);
    pushPair(out, 70, 0);
    pushPair(out, 3, '');
    pushPair(out, 72, 65);
    pushPair(out, 73, lt.pattern.length);
    pushNum(out, 40, lt.patternLength);
    for (const dash of lt.pattern) pushNum(out, 49, dash);
  }
  pushPair(out, 0, 'ENDTAB');

  // LAYER table
  pushPair(out, 0, 'TABLE');
  pushPair(out, 2, 'LAYER');
  pushPair(out, 5, handles.take());
  pushPair(out, 100, 'AcDbSymbolTable');
  pushPair(out, 70, layers.length);
  for (const layer of layers) {
    pushPair(out, 0, 'LAYER');
    pushPair(out, 5, handles.take());
    pushPair(out, 100, 'AcDbSymbolTableRecord');
    pushPair(out, 100, 'AcDbLayerTableRecord');
    pushPair(out, 2, layer.name);
    pushPair(out, 70, layer.frozen ? 1 : 0);
    const aci = Math.abs(layer.colorNumber ?? 7) || 7;
    pushPair(out, 62, layer.off ? -aci : aci);
    if (layer.trueColor !== undefined) pushPair(out, 420, layer.trueColor & 0xffffff);
    pushPair(out, 6, layer.lineTypeName || 'CONTINUOUS');
  }
  pushPair(out, 0, 'ENDTAB');
  pushPair(out, 0, 'ENDSEC');

  // BLOCKS
  const blocks = [...data.blocks.values()].filter((b) => {
    const up = b.name.toUpperCase();
    return up !== '*MODEL_SPACE' && !up.startsWith('*PAPER_SPACE');
  });
  pushPair(out, 0, 'SECTION');
  pushPair(out, 2, 'BLOCKS');
  for (const blk of blocks) {
    pushPair(out, 0, 'BLOCK');
    pushPair(out, 5, handles.take());
    pushPair(out, 100, 'AcDbEntity');
    pushPair(out, 8, '0');
    pushPair(out, 100, 'AcDbBlockBegin');
    pushPair(out, 2, blk.name);
    pushPair(out, 70, 0);
    pushPt3(out, 10, blk.basePoint);
    pushPair(out, 3, blk.name);
    for (const be of blk.entities) writeEntity(out, be, handles);
    pushPair(out, 0, 'ENDBLK');
    pushPair(out, 5, handles.take());
    pushPair(out, 100, 'AcDbEntity');
    pushPair(out, 8, '0');
    pushPair(out, 100, 'AcDbBlockEnd');
  }
  pushPair(out, 0, 'ENDSEC');

  // ENTITIES（按用户指定的图层顺序排序输出，保留同层相对顺序）
  const sortedEntities = data.entities
    .filter((e) => !e.paperSpace)
    .map((e, idx) => ({ e, idx, order: layerOrderMap.get((e.layer || '0').toLowerCase()) ?? Number.MAX_SAFE_INTEGER }))
    .sort((a, b) => a.order - b.order || a.idx - b.idx);

  pushPair(out, 0, 'SECTION');
  pushPair(out, 2, 'ENTITIES');
  for (const item of sortedEntities) writeEntity(out, item.e, handles);
  pushPair(out, 0, 'ENDSEC');

  pushPair(out, 0, 'EOF');
  return out.join('\n') + '\n';
}
