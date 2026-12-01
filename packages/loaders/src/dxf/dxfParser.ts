/**
 * 健壮的 DXF 解析器（支持 ASCII DXF 与 Binary DXF，支持编码检测与真彩色 420）。
 */
import type {
  DrawingBlock,
  DrawingCommon,
  DrawingData,
  DrawingEntity,
  DrawingLType,
  DrawingLayer,
  DrawingLayout,
  HatchBoundary,
  HatchDefLine,
  HatchEdge,
  PolyVertex,
  Vec2,
  Vec3,
} from './ir';

type DxfTuple = [number, string | number];

const CODEPAGE_MAP: Record<string, string> = {
  ANSI_936: 'gbk',
  ANSI_950: 'big5',
  ANSI_932: 'shift_jis',
  ANSI_949: 'euc-kr',
  ANSI_1252: 'windows-1252',
  ANSI_1251: 'windows-1251',
  ANSI_1250: 'windows-1250',
  ANSI_1253: 'windows-1253',
  ANSI_1254: 'windows-1254',
  ANSI_1255: 'windows-1255',
  ANSI_1256: 'windows-1256',
  ANSI_1257: 'windows-1257',
  ANSI_1258: 'windows-1258',
  ANSI_874: 'windows-874',
  DOS936: 'gbk',
};

const BINARY_MAGIC = 'AutoCAD Binary DXF\r\n\x1a\0';

export function isBinaryDxf(bytes: Uint8Array): boolean {
  if (bytes.length < 22) return false;
  for (let i = 0; i < 22; i++) {
    if (bytes[i] !== BINARY_MAGIC.charCodeAt(i)) return false;
  }
  return true;
}

function detectCodepageFromBytes(bytes: Uint8Array): string {
  const head = new TextDecoder('latin1').decode(bytes.subarray(0, Math.min(bytes.length, 64 * 1024)));
  const m = /\$DWGCODEPAGE[\s\S]{0,32}?3[\r\n]+\s*(\S+)/i.exec(head)?.[1]?.toUpperCase() ?? '';
  return CODEPAGE_MAP[m] ?? 'gbk';
}

function decodeStringBytes(bytes: Uint8Array, fallbackEncoding: string): string {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    try {
      return new TextDecoder(fallbackEncoding).decode(bytes);
    } catch {
      return new TextDecoder('latin1').decode(bytes);
    }
  }
}

/** 按 DXF 的 $DWGCODEPAGE 解码文件（旧版中文图纸通常是 GBK） */
export function decodeDxf(bytes: Uint8Array): string {
  let text: string;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    const encoding = detectCodepageFromBytes(bytes);
    try {
      text = new TextDecoder(encoding).decode(bytes);
    } catch {
      text = new TextDecoder('latin1').decode(bytes);
    }
  }
  return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
}

function num(v: string | number | undefined, def = 0): number {
  if (typeof v === 'number') return Number.isFinite(v) ? v : def;
  if (typeof v === 'string') {
    const n = Number.parseFloat(v);
    return Number.isFinite(n) ? n : def;
  }
  return def;
}

function intVal(v: string | number | undefined, def = 0): number {
  if (typeof v === 'number') return Number.isFinite(v) ? Math.trunc(v) : def;
  if (typeof v === 'string') {
    const n = Number.parseInt(v.trim(), 10);
    return Number.isFinite(n) ? n : def;
  }
  return def;
}

function str(v: string | number | undefined): string {
  return v === undefined ? '' : String(v);
}

function trimStr(v: string | number | undefined): string {
  return str(v).trim();
}

function isFloatCode(code: number): boolean {
  return (code >= 10 && code < 60) || (code >= 110 && code < 150) || (code >= 210 && code < 240) || (code >= 460 && code < 470) || (code >= 1010 && code < 1060);
}

function isIntCode(code: number): boolean {
  return (
    (code >= 60 && code < 100) ||
    (code >= 160 && code < 180) ||
    (code >= 270 && code < 300) ||
    (code >= 370 && code < 390) ||
    (code >= 400 && code < 410) ||
    (code >= 420 && code < 430) ||
    (code >= 440 && code < 460) ||
    (code >= 1060 && code <= 1071)
  );
}

function tokenizeAsciiDxf(text: string): DxfTuple[] {
  const lines = text.split(/\r\n|\r|\n/);
  const tuples: DxfTuple[] = [];
  for (let i = 0; i + 1 < lines.length; i += 2) {
    const code = Number.parseInt(lines[i].trim(), 10);
    if (!Number.isFinite(code)) continue;
    const raw = lines[i + 1];
    if (isFloatCode(code)) {
      tuples.push([code, Number.parseFloat(raw)]);
    } else if (isIntCode(code)) {
      tuples.push([code, Number.parseInt(raw.trim(), 10)]);
    } else {
      tuples.push([code, raw]);
    }
  }
  return tuples;
}

function tokenizeBinaryDxf(bytes: Uint8Array): DxfTuple[] {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let pos = 22;
  // R12 二进制 DXF 使用 1 字节组码（0x00 后紧跟 'S'），R13+ 使用 2 字节组码（0x00 0x00 后紧跟 'S'）
  const r12 = bytes.length > 24 && bytes[22] === 0 && bytes[23] !== 0;
  const fallbackEnc = detectCodepageFromBytes(bytes);
  const tuples: DxfTuple[] = [];

  const readCString = (): string => {
    const start = pos;
    while (pos < bytes.length && bytes[pos] !== 0) pos++;
    const s = decodeStringBytes(bytes.subarray(start, pos), fallbackEnc);
    if (pos < bytes.length) pos++; // skip null terminator
    return s;
  };

  while (pos < bytes.length) {
    let code: number;
    if (r12) {
      code = bytes[pos++];
      if (code === 255 && pos + 1 < bytes.length) {
        code = view.getUint16(pos, true);
        pos += 2;
      }
    } else {
      if (pos + 2 > bytes.length) break;
      code = view.getUint16(pos, true);
      pos += 2;
    }

    if (
      (code >= 0 && code <= 9) ||
      code === 100 ||
      code === 102 ||
      code === 105 ||
      (code >= 300 && code <= 309) ||
      (code >= 320 && code <= 369) ||
      (code >= 390 && code <= 399) ||
      (code >= 410 && code <= 419) ||
      (code >= 430 && code <= 439) ||
      (code >= 470 && code <= 481) ||
      code === 999 ||
      (code >= 1000 && code <= 1009)
    ) {
      const s = readCString();
      tuples.push([code, s]);
      if (code === 0 && s.trim() === 'EOF') break;
    } else if ((code >= 310 && code <= 319) || code === 1004) {
      if (pos >= bytes.length) break;
      const len = bytes[pos++];
      pos += len;
      tuples.push([code, '']);
    } else if (isFloatCode(code)) {
      if (pos + 8 > bytes.length) break;
      tuples.push([code, view.getFloat64(pos, true)]);
      pos += 8;
    } else if (code >= 290 && code <= 299) {
      if (pos >= bytes.length) break;
      tuples.push([code, bytes[pos++]]);
    } else if ((code >= 90 && code <= 99) || (code >= 420 && code <= 429) || (code >= 440 && code <= 459) || code === 1071) {
      if (pos + 4 > bytes.length) break;
      tuples.push([code, view.getInt32(pos, true)]);
      pos += 4;
    } else if (code >= 160 && code <= 169) {
      if (pos + 8 > bytes.length) break;
      const lo = view.getUint32(pos, true);
      const hi = view.getInt32(pos + 4, true);
      tuples.push([code, hi * 4294967296 + lo]);
      pos += 8;
    } else if (isIntCode(code)) {
      if (pos + 2 > bytes.length) break;
      tuples.push([code, view.getInt16(pos, true)]);
      pos += 2;
    } else {
      tuples.push([code, readCString()]);
    }
  }
  return tuples;
}

function splitSections(tuples: DxfTuple[]): Map<string, DxfTuple[]> {
  const sections = new Map<string, DxfTuple[]>();
  let curName: string | null = null;
  let curTuples: DxfTuple[] | null = null;

  for (let i = 0; i < tuples.length; i++) {
    const [code, val] = tuples[i];
    if (code === 0 && trimStr(val) === 'SECTION') {
      const next = tuples[i + 1];
      if (next && next[0] === 2) {
        curName = trimStr(next[1]).toUpperCase();
        curTuples = [];
        i++;
      } else {
        curName = null;
        curTuples = [];
      }
    } else if (code === 0 && trimStr(val) === 'ENDSEC') {
      if (curName && curTuples) sections.set(curName, curTuples);
      curName = null;
      curTuples = null;
    } else if (curTuples) {
      if (!curName && code === 2) {
        curName = trimStr(val).toUpperCase();
      } else {
        curTuples.push([code, val]);
      }
    }
  }
  return sections;
}

function parseHeader(tuples: DxfTuple[]) {
  const header: DrawingData['header'] = {};
  let varName = '';
  for (const [code, val] of tuples) {
    if (code === 9) {
      varName = trimStr(val).toUpperCase();
    } else if (varName === '$INSUNITS' && code === 70) {
      header.insUnits = intVal(val);
    } else if (varName === '$LTSCALE' && code === 40) {
      header.ltScale = num(val, 1);
    } else if (varName === '$DWGCODEPAGE' && code === 3) {
      header.codepage = trimStr(val);
    } else if (varName === '$ACADVER' && code === 1) {
      header.acadVer = trimStr(val);
    }
  }
  return header;
}

function parseTables(
  tuples: DxfTuple[],
  layers: Map<string, DrawingLayer>,
  ltypes: Map<string, DrawingLType>,
  blockHandles: Map<string, string>,
) {
  let i = 0;
  while (i < tuples.length) {
    const [code, val] = tuples[i];
    if (code === 0 && trimStr(val) === 'TABLE') {
      i++;
      let tableName = '';
      // 扫描表头直到遇到第一个 0（表条目或 ENDTAB）
      while (i < tuples.length && tuples[i][0] !== 0) {
        if (tuples[i][0] === 2 && !tableName) tableName = trimStr(tuples[i][1]).toUpperCase();
        i++;
      }
      // 读取表内全部条目直到 ENDTAB
      while (i < tuples.length) {
        const [ec, ev] = tuples[i];
        const evName = ec === 0 ? trimStr(ev).toUpperCase() : '';
        if (evName === 'ENDTAB') {
          i++;
          break;
        }
        if (ec === 0) {
          const entryTuples: DxfTuple[] = [];
          i++;
          while (i < tuples.length && tuples[i][0] !== 0) {
            entryTuples.push(tuples[i]);
            i++;
          }
          const kind = evName || tableName;
          if (kind === 'LAYER' || tableName === 'LAYER') {
            let name = '';
            let colorNumber: number | undefined;
            let trueColor: number | undefined;
            let flags = 0;
            let lineTypeName: string | undefined;
            let lineWeight: number | undefined;
            for (const [c, v] of entryTuples) {
              if (c === 2) name = trimStr(v);
              else if (c === 62) colorNumber = intVal(v);
              else if (c === 420) trueColor = intVal(v) & 0xffffff;
              else if (c === 70) flags = intVal(v);
              else if (c === 6) lineTypeName = trimStr(v);
              else if (c === 370) lineWeight = intVal(v);
            }
            if (name) {
              const off = colorNumber !== undefined && colorNumber < 0;
              layers.set(name.toLowerCase(), {
                name,
                colorNumber,
                trueColor,
                frozen: (flags & 1) !== 0,
                off,
                lineTypeName,
                lineWeight,
              });
            }
          } else if (kind === 'LTYPE' || tableName === 'LTYPE') {
            let name = '';
            let patternLength = 0;
            const pattern: number[] = [];
            for (const [c, v] of entryTuples) {
              if (c === 2) name = trimStr(v);
              else if (c === 40) patternLength = num(v);
              else if (c === 49) pattern.push(num(v));
            }
            if (name) {
              ltypes.set(name.toLowerCase(), { name, patternLength, pattern });
            }
          } else if (kind === 'BLOCK_RECORD' || tableName === 'BLOCK_RECORD') {
            let name = '';
            let handle = '';
            for (const [c, v] of entryTuples) {
              if (c === 2) name = trimStr(v);
              else if (c === 5) handle = trimStr(v).toUpperCase();
            }
            if (handle && name) blockHandles.set(handle, name);
          }
        } else {
          i++;
        }
      }
    } else {
      i++;
    }
  }
}

function applyCommon(common: DrawingCommon, code: number, val: string | number): boolean {
  switch (code) {
    case 6:
      common.lineTypeName = trimStr(val);
      return true;
    case 8:
      common.layer = trimStr(val) || '0';
      return true;
    case 48:
      common.lineTypeScale = num(val, 1);
      return true;
    case 60:
      common.visible = intVal(val) === 0;
      return true;
    case 62:
      common.colorNumber = intVal(val);
      return true;
    case 67:
      if (intVal(val) !== 0) common.paperSpace = true;
      return true;
    case 370:
      common.lineWeight = intVal(val);
      return true;
    case 410:
      common.layout = trimStr(val);
      return true;
    case 420:
      common.trueColor = intVal(val) & 0xffffff;
      return true;
    case 210:
      common.extrusion ??= { x: 0, y: 0, z: 1 };
      common.extrusion.x = num(val);
      return true;
    case 220:
      common.extrusion ??= { x: 0, y: 0, z: 1 };
      common.extrusion.y = num(val);
      return true;
    case 230:
      common.extrusion ??= { x: 0, y: 0, z: 1 };
      common.extrusion.z = num(val, 1);
      return true;
    default:
      return false;
  }
}

function parseHatch(tuples: DxfTuple[], common: DrawingCommon): DrawingEntity {
  let solidFill = false;
  let patternName = '';
  let elevation = 0;
  let fillColorNumber: number | undefined;
  let fillTrueColor: number | undefined;
  let patternScale: number | undefined;
  let patternAngleDeg: number | undefined;
  const boundaries: HatchBoundary[] = [];
  const defLines: HatchDefLine[] = [];

  let i = 0;
  while (i < tuples.length) {
    const [c, v] = tuples[i];
    if (applyCommon(common, c, v)) {
      i++;
      continue;
    }
    if (c === 2) patternName = trimStr(v);
    else if (c === 30) elevation = num(v);
    else if (c === 41) patternScale = num(v);
    else if (c === 52) patternAngleDeg = num(v);
    else if (c === 63) fillColorNumber = intVal(v);
    else if (c === 70) solidFill = intVal(v) === 1;
    else if (c === 420) fillTrueColor = intVal(v) & 0xffffff;
    else if (c === 92) {
      // 边界环开始
      const typeFlag = intVal(v);
      const isPoly = (typeFlag & 2) !== 0;
      i++;
      if (isPoly) {
        let closed = false;
        let expected = Infinity;
        const vertices: { x: number; y: number; bulge?: number }[] = [];
        let curV: { x: number; y: number; bulge?: number } | null = null;
        while (i < tuples.length) {
          const [bc, bv] = tuples[i];
          if (bc === 92 || bc === 75 || bc === 76 || bc === 78 || bc === 98 || bc === 450 || bc === 97) break;
          if (bc === 73) closed = intVal(bv) !== 0;
          else if (bc === 93) expected = intVal(bv);
          else if (bc === 10) {
            if (vertices.length >= expected) break;
            curV = { x: num(bv), y: 0 };
            vertices.push(curV);
          } else if (bc === 20 && curV) curV.y = num(bv);
          else if (bc === 42 && curV) curV.bulge = num(bv);
          i++;
        }
        boundaries.push({ kind: 'polyline', typeFlag, closed, vertices });
        continue;
      } else {
        // 边环：先读 93（边数），随后每遇到 72 开一条新边
        let edgeCount = Infinity;
        const edges: HatchEdge[] = [];
        let curEdge: HatchEdge | null = null;
        let curSplineCp: Vec2 | null = null;
        while (i < tuples.length) {
          const [ec, ev] = tuples[i];
          if (ec === 92 || ec === 75 || ec === 76 || ec === 78 || ec === 98 || ec === 450 || ec === 97) break;
          if (ec === 93 && curEdge === null) {
            edgeCount = intVal(ev);
          } else if (ec === 72) {
            if (edges.length >= edgeCount) break;
            const et = intVal(ev);
            if (et === 1) curEdge = { kind: 'line', start: { x: 0, y: 0 }, end: { x: 0, y: 0 } };
            else if (et === 2) curEdge = { kind: 'arc', center: { x: 0, y: 0 }, radius: 0, startAngle: 0, endAngle: 0, ccw: true };
            else if (et === 3)
              curEdge = { kind: 'ellipse', center: { x: 0, y: 0 }, major: { x: 0, y: 0 }, axisRatio: 1, startAngle: 0, endAngle: 0, ccw: true };
            else if (et === 4) curEdge = { kind: 'spline', degree: 3, knots: [], controlPoints: [], weights: [], fitPoints: [] };
            else curEdge = null;
            if (curEdge) edges.push(curEdge);
            curSplineCp = null;
          } else if (curEdge) {
            if (curEdge.kind === 'line') {
              if (ec === 10) curEdge.start.x = num(ev);
              else if (ec === 20) curEdge.start.y = num(ev);
              else if (ec === 11) curEdge.end.x = num(ev);
              else if (ec === 21) curEdge.end.y = num(ev);
            } else if (curEdge.kind === 'arc') {
              if (ec === 10) curEdge.center.x = num(ev);
              else if (ec === 20) curEdge.center.y = num(ev);
              else if (ec === 40) curEdge.radius = num(ev);
              else if (ec === 50) curEdge.startAngle = (num(ev) * Math.PI) / 180;
              else if (ec === 51) curEdge.endAngle = (num(ev) * Math.PI) / 180;
              else if (ec === 73) curEdge.ccw = intVal(ev) !== 0;
            } else if (curEdge.kind === 'ellipse') {
              if (ec === 10) curEdge.center.x = num(ev);
              else if (ec === 20) curEdge.center.y = num(ev);
              else if (ec === 11) curEdge.major.x = num(ev);
              else if (ec === 21) curEdge.major.y = num(ev);
              else if (ec === 40) curEdge.axisRatio = num(ev, 1);
              else if (ec === 50) curEdge.startAngle = num(ev);
              else if (ec === 51) curEdge.endAngle = num(ev);
              else if (ec === 73) curEdge.ccw = intVal(ev) !== 0;
            } else if (curEdge.kind === 'spline') {
              if (ec === 94) curEdge.degree = intVal(ev, 3);
              else if (ec === 40) curEdge.knots.push(num(ev));
              else if (ec === 10) {
                curSplineCp = { x: num(ev), y: 0 };
                curEdge.controlPoints.push(curSplineCp);
              } else if (ec === 20 && curSplineCp) curSplineCp.y = num(ev);
              else if (ec === 42) curEdge.weights!.push(num(ev, 1));
              else if (ec === 11) curEdge.fitPoints!.push({ x: num(ev), y: 0 });
              else if (ec === 21 && curEdge.fitPoints!.length) curEdge.fitPoints![curEdge.fitPoints!.length - 1].y = num(ev);
            }
          }
          i++;
        }
        boundaries.push({ kind: 'edges', typeFlag, edges });
        continue;
      }
    } else if (c === 78) {
      // 图案定义线数，紧接着是若干组 53/43/44/45/46/79/49
      const lineCount = intVal(v);
      i++;
      let curLine: HatchDefLine | null = null;
      while (i < tuples.length && defLines.length <= lineCount) {
        const [lc, lv] = tuples[i];
        if (lc === 41 || lc === 52 || lc === 47 || lc === 98 || lc === 450 || lc === 470) break;
        if (lc === 53) {
          if (defLines.length >= lineCount) break;
          curLine = { angleDeg: num(lv), base: { x: 0, y: 0 }, offset: { x: 0, y: 0 }, dashes: [] };
          defLines.push(curLine);
        } else if (curLine) {
          if (lc === 43) curLine.base.x = num(lv);
          else if (lc === 44) curLine.base.y = num(lv);
          else if (lc === 45) curLine.offset.x = num(lv);
          else if (lc === 46) curLine.offset.y = num(lv);
          else if (lc === 49) curLine.dashes.push(num(lv));
        }
        i++;
      }
      continue;
    }
    i++;
  }

  return {
    ...common,
    type: 'HATCH',
    solidFill,
    patternName,
    elevation,
    fillColorNumber,
    fillTrueColor,
    boundaries,
    defLines,
    patternScale,
    patternAngleDeg,
  };
}

function parseSingleEntity(entityType: string, tuples: DxfTuple[]): { entity?: DrawingEntity; hasAttribs?: boolean } {
  const common: DrawingCommon = { layer: '0' };

  if (entityType === 'HATCH') {
    return { entity: parseHatch(tuples, common) };
  }

  switch (entityType) {
    case 'LINE': {
      const start: Vec3 = { x: 0, y: 0, z: 0 };
      const end: Vec3 = { x: 0, y: 0, z: 0 };
      for (const [c, v] of tuples) {
        if (applyCommon(common, c, v)) continue;
        if (c === 10) start.x = num(v);
        else if (c === 20) start.y = num(v);
        else if (c === 30) start.z = num(v);
        else if (c === 11) end.x = num(v);
        else if (c === 21) end.y = num(v);
        else if (c === 31) end.z = num(v);
      }
      return { entity: { ...common, type: 'LINE', start, end } };
    }

    case 'LWPOLYLINE': {
      const vertices: PolyVertex[] = [];
      let cur: PolyVertex | null = null;
      let closed = false;
      let elevation = 0;
      for (const [c, v] of tuples) {
        if (applyCommon(common, c, v)) continue;
        if (c === 70) closed = (intVal(v) & 1) !== 0;
        else if (c === 38) elevation = num(v);
        else if (c === 10) {
          cur = { x: num(v), y: 0 };
          vertices.push(cur);
        } else if (c === 20 && cur) cur.y = num(v);
        else if (c === 42 && cur) cur.bulge = num(v);
      }
      return { entity: { ...common, type: 'LWPOLYLINE', vertices, closed, elevation } };
    }

    case 'POLYLINE': {
      let flags = 0;
      let elevation = 0;
      for (const [c, v] of tuples) {
        if (applyCommon(common, c, v)) continue;
        if (c === 70) flags = intVal(v);
        else if (c === 30) elevation = num(v);
      }
      return {
        entity: {
          ...common,
          type: 'POLYLINE',
          vertices: [],
          closed: (flags & 1) !== 0,
          elevation,
          is3d: (flags & 8) !== 0,
          polyfaceMesh: (flags & 64) !== 0,
          polygonMesh: (flags & 16) !== 0,
        },
      };
    }

    case 'CIRCLE': {
      const center: Vec3 = { x: 0, y: 0, z: 0 };
      let radius = 0;
      for (const [c, v] of tuples) {
        if (applyCommon(common, c, v)) continue;
        if (c === 10) center.x = num(v);
        else if (c === 20) center.y = num(v);
        else if (c === 30) center.z = num(v);
        else if (c === 40) radius = num(v);
      }
      return { entity: { ...common, type: 'CIRCLE', center, radius } };
    }

    case 'ARC': {
      const center: Vec3 = { x: 0, y: 0, z: 0 };
      let radius = 0;
      let startAngle = 0;
      let endAngle = Math.PI * 2;
      for (const [c, v] of tuples) {
        if (applyCommon(common, c, v)) continue;
        if (c === 10) center.x = num(v);
        else if (c === 20) center.y = num(v);
        else if (c === 30) center.z = num(v);
        else if (c === 40) radius = num(v);
        else if (c === 50) startAngle = (num(v) * Math.PI) / 180;
        else if (c === 51) endAngle = (num(v) * Math.PI) / 180;
      }
      return { entity: { ...common, type: 'ARC', center, radius, startAngle, endAngle } };
    }

    case 'ELLIPSE': {
      const center: Vec3 = { x: 0, y: 0, z: 0 };
      const major: Vec3 = { x: 1, y: 0, z: 0 };
      let axisRatio = 1;
      let startAngle = 0;
      let endAngle = Math.PI * 2;
      for (const [c, v] of tuples) {
        if (applyCommon(common, c, v)) continue;
        if (c === 10) center.x = num(v);
        else if (c === 20) center.y = num(v);
        else if (c === 30) center.z = num(v);
        else if (c === 11) major.x = num(v);
        else if (c === 21) major.y = num(v);
        else if (c === 31) major.z = num(v);
        else if (c === 40) axisRatio = num(v, 1);
        else if (c === 41) startAngle = num(v);
        else if (c === 42) endAngle = num(v, Math.PI * 2);
      }
      return { entity: { ...common, type: 'ELLIPSE', center, major, axisRatio, startAngle, endAngle } };
    }

    case 'SPLINE': {
      let degree = 3;
      let flags = 0;
      const knots: number[] = [];
      const controlPoints: Vec3[] = [];
      const weights: number[] = [];
      const fitPoints: Vec3[] = [];
      let curCp: Vec3 | null = null;
      let curFit: Vec3 | null = null;
      for (const [c, v] of tuples) {
        if (applyCommon(common, c, v)) continue;
        if (c === 70) flags = intVal(v);
        else if (c === 71) degree = intVal(v, 3);
        else if (c === 40) knots.push(num(v));
        else if (c === 41) weights.push(num(v, 1));
        else if (c === 10) {
          curCp = { x: num(v), y: 0, z: 0 };
          controlPoints.push(curCp);
        } else if (c === 20 && curCp) curCp.y = num(v);
        else if (c === 30 && curCp) curCp.z = num(v);
        else if (c === 11) {
          curFit = { x: num(v), y: 0, z: 0 };
          fitPoints.push(curFit);
        } else if (c === 21 && curFit) curFit.y = num(v);
        else if (c === 31 && curFit) curFit.z = num(v);
      }
      return {
        entity: {
          ...common,
          type: 'SPLINE',
          degree,
          closed: (flags & 1) !== 0,
          knots,
          controlPoints,
          weights,
          fitPoints,
        },
      };
    }

    case 'SOLID':
    case 'TRACE': {
      const c0: Vec3 = { x: 0, y: 0, z: 0 };
      const c1: Vec3 = { x: 0, y: 0, z: 0 };
      const c2: Vec3 = { x: 0, y: 0, z: 0 };
      const c3: Vec3 = { x: 0, y: 0, z: 0 };
      let elevation = 0;
      for (const [c, v] of tuples) {
        if (applyCommon(common, c, v)) continue;
        if (c === 10) c0.x = num(v);
        else if (c === 20) c0.y = num(v);
        else if (c === 30) {
          c0.z = num(v);
          elevation = c0.z;
        } else if (c === 11) c1.x = num(v);
        else if (c === 21) c1.y = num(v);
        else if (c === 31) c1.z = num(v);
        else if (c === 12) c2.x = num(v);
        else if (c === 22) c2.y = num(v);
        else if (c === 32) c2.z = num(v);
        else if (c === 13) c3.x = num(v);
        else if (c === 23) c3.y = num(v);
        else if (c === 33) c3.z = num(v);
        else if (c === 38) elevation = num(v);
      }
      return { entity: { ...common, type: entityType, corners: [c0, c1, c2, c3], elevation } };
    }

    case '3DFACE': {
      const v0: Vec3 = { x: 0, y: 0, z: 0 };
      const v1: Vec3 = { x: 0, y: 0, z: 0 };
      const v2: Vec3 = { x: 0, y: 0, z: 0 };
      const v3: Vec3 = { x: 0, y: 0, z: 0 };
      let hasV3 = false;
      for (const [c, v] of tuples) {
        if (applyCommon(common, c, v)) continue;
        if (c === 10) v0.x = num(v);
        else if (c === 20) v0.y = num(v);
        else if (c === 30) v0.z = num(v);
        else if (c === 11) v1.x = num(v);
        else if (c === 21) v1.y = num(v);
        else if (c === 31) v1.z = num(v);
        else if (c === 12) v2.x = num(v);
        else if (c === 22) v2.y = num(v);
        else if (c === 32) v2.z = num(v);
        else if (c === 13) {
          v3.x = num(v);
          hasV3 = true;
        } else if (c === 23) {
          v3.y = num(v);
          hasV3 = true;
        } else if (c === 33) {
          v3.z = num(v);
          hasV3 = true;
        }
      }
      return { entity: { ...common, type: '3DFACE', vertices: hasV3 ? [v0, v1, v2, v3] : [v0, v1, v2] } };
    }

    case 'TEXT': {
      const position: Vec3 = { x: 0, y: 0, z: 0 };
      let alignPoint: Vec3 | undefined;
      let string = '';
      let height = 2.5;
      let rotationDeg = 0;
      let hAlign = 0;
      let vAlign = 0;
      let genFlags = 0;
      for (const [c, v] of tuples) {
        if (applyCommon(common, c, v)) continue;
        if (c === 1) string = str(v);
        else if (c === 10) position.x = num(v);
        else if (c === 20) position.y = num(v);
        else if (c === 30) position.z = num(v);
        else if (c === 11) {
          alignPoint ??= { x: 0, y: 0, z: position.z };
          alignPoint.x = num(v);
        } else if (c === 21) {
          alignPoint ??= { x: 0, y: 0, z: position.z };
          alignPoint.y = num(v);
        } else if (c === 31) {
          alignPoint ??= { x: 0, y: 0, z: position.z };
          alignPoint.z = num(v);
        } else if (c === 40) height = num(v, 2.5);
        else if (c === 50) rotationDeg = num(v);
        else if (c === 71) genFlags = intVal(v);
        else if (c === 72) hAlign = intVal(v);
        else if (c === 73) vAlign = intVal(v);
      }
      return {
        entity: { ...common, type: 'TEXT', string, position, alignPoint, height, rotationDeg, hAlign, vAlign, genFlags },
      };
    }

    case 'ATTRIB': {
      const position: Vec3 = { x: 0, y: 0, z: 0 };
      let alignPoint: Vec3 | undefined;
      let string = '';
      let height = 2.5;
      let rotationDeg = 0;
      let hAlign = 0;
      let vAlign = 0;
      let flags = 0;
      for (const [c, v] of tuples) {
        if (applyCommon(common, c, v)) continue;
        if (c === 1) string = str(v);
        else if (c === 10) position.x = num(v);
        else if (c === 20) position.y = num(v);
        else if (c === 30) position.z = num(v);
        else if (c === 11) {
          alignPoint ??= { x: 0, y: 0, z: position.z };
          alignPoint.x = num(v);
        } else if (c === 21) {
          alignPoint ??= { x: 0, y: 0, z: position.z };
          alignPoint.y = num(v);
        } else if (c === 31) {
          alignPoint ??= { x: 0, y: 0, z: position.z };
          alignPoint.z = num(v);
        } else if (c === 40) height = num(v, 2.5);
        else if (c === 50) rotationDeg = num(v);
        else if (c === 70) flags = intVal(v);
        else if (c === 72) hAlign = intVal(v);
        else if (c === 74) vAlign = intVal(v);
      }
      return {
        entity: {
          ...common,
          type: 'ATTRIB',
          string,
          position,
          alignPoint,
          height,
          rotationDeg,
          hAlign,
          vAlign,
          invisible: (flags & 1) !== 0,
        },
      };
    }

    case 'MTEXT': {
      const position: Vec3 = { x: 0, y: 0, z: 0 };
      let xAxis: Vec3 | undefined;
      const chunks: string[] = [];
      let tail = '';
      let height = 2.5;
      let rotationDeg: number | undefined;
      let attachmentPoint = 1;
      for (const [c, v] of tuples) {
        if (applyCommon(common, c, v)) continue;
        if (c === 3) chunks.push(str(v));
        else if (c === 1) tail = str(v);
        else if (c === 10) position.x = num(v);
        else if (c === 20) position.y = num(v);
        else if (c === 30) position.z = num(v);
        else if (c === 11) {
          xAxis ??= { x: 1, y: 0, z: 0 };
          xAxis.x = num(v);
        } else if (c === 21) {
          xAxis ??= { x: 1, y: 0, z: 0 };
          xAxis.y = num(v);
        } else if (c === 31) {
          xAxis ??= { x: 1, y: 0, z: 0 };
          xAxis.z = num(v);
        } else if (c === 40) height = num(v, 2.5);
        else if (c === 50) rotationDeg = num(v);
        else if (c === 71) attachmentPoint = intVal(v, 1);
      }
      return {
        entity: { ...common, type: 'MTEXT', string: chunks.join('') + tail, position, height, rotationDeg, xAxis, attachmentPoint },
      };
    }

    case 'INSERT': {
      const position: Vec3 = { x: 0, y: 0, z: 0 };
      let block = '';
      let scaleX = 1;
      let scaleY = 1;
      let scaleZ = 1;
      let rotationDeg = 0;
      let rowCount = 1;
      let columnCount = 1;
      let rowSpacing = 0;
      let columnSpacing = 0;
      let hasAttribs = false;
      for (const [c, v] of tuples) {
        if (applyCommon(common, c, v)) continue;
        if (c === 2) block = trimStr(v);
        else if (c === 66) hasAttribs = intVal(v) !== 0;
        else if (c === 10) position.x = num(v);
        else if (c === 20) position.y = num(v);
        else if (c === 30) position.z = num(v);
        else if (c === 41) scaleX = num(v, 1);
        else if (c === 42) scaleY = num(v, 1);
        else if (c === 43) scaleZ = num(v, 1);
        else if (c === 50) rotationDeg = num(v);
        else if (c === 70) columnCount = Math.max(1, intVal(v, 1));
        else if (c === 71) rowCount = Math.max(1, intVal(v, 1));
        else if (c === 44) columnSpacing = num(v);
        else if (c === 45) rowSpacing = num(v);
      }
      return {
        hasAttribs,
        entity: {
          ...common,
          type: 'INSERT',
          block,
          position,
          scaleX,
          scaleY,
          scaleZ,
          rotationDeg,
          rowCount,
          columnCount,
          rowSpacing,
          columnSpacing,
          attribs: hasAttribs ? [] : undefined,
        },
      };
    }

    case 'DIMENSION': {
      let block: string | undefined;
      let text: string | undefined;
      let textMidpoint: Vec3 | undefined;
      let defPoint: Vec3 | undefined;
      let measureStart: Vec3 | undefined;
      let measureEnd: Vec3 | undefined;
      for (const [c, v] of tuples) {
        if (applyCommon(common, c, v)) continue;
        if (c === 2) block = trimStr(v);
        else if (c === 1) text = str(v);
        else if (c === 10 || c === 20 || c === 30) {
          defPoint ??= { x: 0, y: 0, z: 0 };
          if (c === 10) defPoint.x = num(v);
          else if (c === 20) defPoint.y = num(v);
          else defPoint.z = num(v);
        } else if (c === 11 || c === 21 || c === 31) {
          textMidpoint ??= { x: 0, y: 0, z: 0 };
          if (c === 11) textMidpoint.x = num(v);
          else if (c === 21) textMidpoint.y = num(v);
          else textMidpoint.z = num(v);
        } else if (c === 13 || c === 23 || c === 33) {
          measureStart ??= { x: 0, y: 0, z: 0 };
          if (c === 13) measureStart.x = num(v);
          else if (c === 23) measureStart.y = num(v);
          else measureStart.z = num(v);
        } else if (c === 14 || c === 24 || c === 34) {
          measureEnd ??= { x: 0, y: 0, z: 0 };
          if (c === 14) measureEnd.x = num(v);
          else if (c === 24) measureEnd.y = num(v);
          else measureEnd.z = num(v);
        }
      }
      return { entity: { ...common, type: 'DIMENSION', block, text, textMidpoint, defPoint, measureStart, measureEnd } };
    }

    case 'LEADER': {
      const vertices: Vec3[] = [];
      let cur: Vec3 | null = null;
      for (const [c, v] of tuples) {
        if (applyCommon(common, c, v)) continue;
        if (c === 10) {
          cur = { x: num(v), y: 0, z: 0 };
          vertices.push(cur);
        } else if (c === 20 && cur) cur.y = num(v);
        else if (c === 30 && cur) cur.z = num(v);
      }
      return { entity: { ...common, type: 'LEADER', vertices } };
    }

    case 'MLEADER':
    case 'MULTILEADER': {
      const leaderLines: Vec3[][] = [];
      let curLine: Vec3[] | null = null;
      let curPt: Vec3 | null = null;
      let inContext = false;
      let inLeaderLine = false;
      let text: string | undefined;
      let textPosition: Vec3 | undefined;
      let textHeight: number | undefined;
      let textRotationDeg: number | undefined;
      for (const [c, v] of tuples) {
        if (!inContext && applyCommon(common, c, v)) continue;
        if (c === 300 && trimStr(v) === 'CONTEXT_DATA{') {
          inContext = true;
        } else if (c === 301 && trimStr(v) === '}') {
          inContext = false;
        } else if (c === 304 && trimStr(v) === 'LEADER_LINE{') {
          inLeaderLine = true;
          curLine = [];
          leaderLines.push(curLine);
          curPt = null;
        } else if (c === 305 && trimStr(v) === '}') {
          inLeaderLine = false;
          curLine = null;
          curPt = null;
        } else if (inLeaderLine && curLine) {
          if (c === 10) {
            curPt = { x: num(v), y: 0, z: 0 };
            curLine.push(curPt);
          } else if (c === 20 && curPt) curPt.y = num(v);
          else if (c === 30 && curPt) curPt.z = num(v);
        } else if (inContext) {
          if (c === 304 || c === 302) {
            const s = str(v);
            if (s && s !== 'LEADER_LINE{') text = s;
          } else if (c === 12 || c === 22 || c === 32) {
            textPosition ??= { x: 0, y: 0, z: 0 };
            if (c === 12) textPosition.x = num(v);
            else if (c === 22) textPosition.y = num(v);
            else textPosition.z = num(v);
          } else if (c === 41 && textHeight === undefined) textHeight = num(v);
          else if (c === 42) textRotationDeg = (num(v) * 180) / Math.PI;
        }
      }
      return { entity: { ...common, type: 'MLEADER', leaderLines, text, textPosition, textHeight, textRotationDeg } };
    }

    case 'MLINE': {
      const vertices: Vec3[] = [];
      let cur: Vec3 | null = null;
      let flags = 0;
      for (const [c, v] of tuples) {
        if (applyCommon(common, c, v)) continue;
        if (c === 71) flags = intVal(v);
        else if (c === 11) {
          cur = { x: num(v), y: 0, z: 0 };
          vertices.push(cur);
        } else if (c === 21 && cur) cur.y = num(v);
        else if (c === 31 && cur) cur.z = num(v);
      }
      return { entity: { ...common, type: 'MLINE', vertices, closed: (flags & 2) !== 0 } };
    }

    case 'ACAD_TABLE':
    case 'TABLE': {
      let block: string | undefined;
      const position: Vec3 = { x: 0, y: 0, z: 0 };
      const rowHeights: number[] = [];
      const colWidths: number[] = [];
      for (const [c, v] of tuples) {
        if (applyCommon(common, c, v)) continue;
        if (c === 2) block = trimStr(v);
        else if (c === 10) position.x = num(v);
        else if (c === 20) position.y = num(v);
        else if (c === 30) position.z = num(v);
        else if (c === 141) rowHeights.push(num(v));
        else if (c === 142) colWidths.push(num(v));
      }
      return { entity: { ...common, type: 'TABLE', block, position, rowHeights, colWidths, cells: [] } };
    }

    case 'WIPEOUT': {
      let ins: Vec3 = { x: 0, y: 0, z: 0 };
      let uVec: Vec3 = { x: 1, y: 0, z: 0 };
      let vVec: Vec3 = { x: 0, y: 1, z: 0 };
      const clip: Vec2[] = [];
      let cur: Vec2 | null = null;
      for (const [c, v] of tuples) {
        if (applyCommon(common, c, v)) continue;
        if (c === 10) ins.x = num(v);
        else if (c === 20) ins.y = num(v);
        else if (c === 30) ins.z = num(v);
        else if (c === 11) uVec.x = num(v);
        else if (c === 21) uVec.y = num(v);
        else if (c === 31) uVec.z = num(v);
        else if (c === 12) vVec.x = num(v);
        else if (c === 22) vVec.y = num(v);
        else if (c === 32) vVec.z = num(v);
        else if (c === 14) {
          cur = { x: num(v), y: 0 };
          clip.push(cur);
        } else if (c === 24 && cur) cur.y = num(v);
      }
      // 忽略标准矩形边界在图像单位坐标上的偏移（如果没有可靠像素尺寸，仅保留顶点作兜底）
      const vertices: Vec3[] = clip.map((p) => ({
        x: ins.x + uVec.x * (p.x + 0.5) + vVec.x * (0.5 - p.y),
        y: ins.y + uVec.y * (p.x + 0.5) + vVec.y * (0.5 - p.y),
        z: ins.z,
      }));
      return { entity: { ...common, type: 'WIPEOUT', vertices } };
    }

    default:
      return {};
  }
}

function parseVertexTuple(tuples: DxfTuple[]): PolyVertex {
  const v: PolyVertex = { x: 0, y: 0, z: 0 };
  const faces: number[] = [];
  for (const [c, val] of tuples) {
    if (c === 10) v.x = num(val);
    else if (c === 20) v.y = num(val);
    else if (c === 30) v.z = num(val);
    else if (c === 42) v.bulge = num(val);
    else if (c === 71 || c === 72 || c === 73 || c === 74) faces.push(intVal(val));
  }
  if (faces.length) v.faces = faces;
  return v;
}

function parseEntityList(tuples: DxfTuple[]): DrawingEntity[] {
  const groups: { type: string; tuples: DxfTuple[] }[] = [];
  let cur: { type: string; tuples: DxfTuple[] } | null = null;
  for (const [c, v] of tuples) {
    if (c === 0) {
      cur = { type: trimStr(v).toUpperCase(), tuples: [] };
      groups.push(cur);
    } else if (cur) {
      cur.tuples.push([c, v]);
    }
  }

  const out: DrawingEntity[] = [];
  let openPoly: Extract<DrawingEntity, { type: 'POLYLINE' }> | null = null;
  let openInsert: Extract<DrawingEntity, { type: 'INSERT' }> | null = null;

  for (const g of groups) {
    if (g.type === 'SEQEND') {
      openPoly = null;
      openInsert = null;
      continue;
    }
    if (g.type === 'VERTEX' && openPoly) {
      openPoly.vertices.push(parseVertexTuple(g.tuples));
      continue;
    }
    if (g.type === 'ATTRIB' && openInsert) {
      const res = parseSingleEntity('ATTRIB', g.tuples);
      if (res.entity) {
        openInsert.attribs ??= [];
        openInsert.attribs.push(res.entity);
      }
      continue;
    }
    openPoly = null;
    openInsert = null;

    const { entity, hasAttribs } = parseSingleEntity(g.type, g.tuples);
    if (!entity) continue;
    out.push(entity);
    if (entity.type === 'POLYLINE') openPoly = entity;
    else if (entity.type === 'INSERT' && hasAttribs) openInsert = entity;
  }
  return out;
}

function parseBlocks(tuples: DxfTuple[], blocks: Map<string, DrawingBlock>) {
  let inBlock = false;
  let inEntities = false;
  let name = '';
  let altName = '';
  let handle = '';
  let basePoint: Vec3 = { x: 0, y: 0, z: 0 };
  let paperSpace = false;
  let layout: string | undefined;
  let entTuples: DxfTuple[] = [];

  for (const [c, v] of tuples) {
    if (c === 0 && trimStr(v).toUpperCase() === 'BLOCK') {
      inBlock = true;
      inEntities = false;
      name = '';
      altName = '';
      handle = '';
      basePoint = { x: 0, y: 0, z: 0 };
      paperSpace = false;
      layout = undefined;
      entTuples = [];
    } else if (c === 0 && trimStr(v).toUpperCase() === 'ENDBLK') {
      if (inBlock) {
        const finalName = name || altName;
        if (finalName) {
          blocks.set(finalName.toLowerCase(), {
            name: finalName,
            handle: handle || undefined,
            basePoint,
            entities: parseEntityList(entTuples),
            paperSpace: paperSpace || undefined,
            layout,
          });
        }
      }
      inBlock = false;
      inEntities = false;
    } else if (inBlock) {
      if (!inEntities && c === 0) {
        inEntities = true;
        entTuples.push([c, v]);
      } else if (inEntities) {
        entTuples.push([c, v]);
      } else {
        if (c === 2) name = trimStr(v);
        else if (c === 3) altName = trimStr(v);
        else if (c === 5) handle = trimStr(v).toUpperCase();
        else if (c === 10) basePoint.x = num(v);
        else if (c === 20) basePoint.y = num(v);
        else if (c === 30) basePoint.z = num(v);
        else if (c === 67 && intVal(v) !== 0) paperSpace = true;
        else if (c === 410) layout = trimStr(v);
      }
    }
  }
}

function parseObjects(tuples: DxfTuple[], blockHandles: Map<string, string>): DrawingLayout[] {
  const layouts: DrawingLayout[] = [];
  let inLayout = false;
  let layoutName = '';
  let tabOrder = 0;
  let blockRecordHandle = '';

  const flush = () => {
    if (!inLayout || !layoutName) return;
    const blockName = blockRecordHandle ? blockHandles.get(blockRecordHandle) : undefined;
    const isModel = layoutName.toLowerCase() === 'model' || blockName?.toLowerCase() === '*model_space';
    layouts.push({ name: layoutName, tabOrder, blockRecordHandle: blockRecordHandle || undefined, blockName, isModel });
  };

  for (const [c, v] of tuples) {
    if (c === 0) {
      flush();
      inLayout = trimStr(v).toUpperCase() === 'LAYOUT';
      layoutName = '';
      tabOrder = 0;
      blockRecordHandle = '';
    } else if (inLayout) {
      if (c === 1) layoutName = trimStr(v);
      else if (c === 71) tabOrder = intVal(v);
      else if (c === 330) blockRecordHandle = trimStr(v).toUpperCase();
    }
  }
  flush();
  return layouts.sort((a, b) => a.tabOrder - b.tabOrder);
}

export function parseDxfTuples(tuples: DxfTuple[]): DrawingData {
  const sections = splitSections(tuples);
  const header = parseHeader(sections.get('HEADER') ?? []);
  const layers = new Map<string, DrawingLayer>();
  const ltypes = new Map<string, DrawingLType>();
  const blockHandles = new Map<string, string>();
  const blocks = new Map<string, DrawingBlock>();

  parseTables(sections.get('TABLES') ?? [], layers, ltypes, blockHandles);
  parseBlocks(sections.get('BLOCKS') ?? [], blocks);
  const entities = parseEntityList(sections.get('ENTITIES') ?? []);
  const layouts = parseObjects(sections.get('OBJECTS') ?? [], blockHandles);

  return { header, layers, ltypes, blocks, entities, layouts, blockHandles };
}

export function parseDxfText(text: string): DrawingData {
  const cleaned = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  return parseDxfTuples(tokenizeAsciiDxf(cleaned));
}

export function parseDxfBytes(bytes: Uint8Array): DrawingData {
  if (isBinaryDxf(bytes)) {
    return parseDxfTuples(tokenizeBinaryDxf(bytes));
  }
  return parseDxfText(decodeDxf(bytes));
}
