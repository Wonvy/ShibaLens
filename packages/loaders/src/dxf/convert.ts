/**
 * DXF → ModelDoc。纯函数，不依赖 DOM，在 Worker 里运行。
 * DXF Worker 和 DWG Worker（DWG 先由 LibreDWG 转成 DXF）共用。
 *
 * 解析和块展开用 @linkiez/dxf-renew（MIT）。它的曲线离散只输出二维点，
 * 所以 LINE / 3DFACE / 三维多段线 / 多面网格 / SOLID 由这里按三维处理，
 * 圆、圆弧、椭圆、样条、带凸度的多段线用它的二维折线再补上标高 Z。
 */
import { colors as ACI, denormalise, parseString, toPolylines } from '@linkiez/dxf-renew';
import type { DocLines, DocMesh, DocNode, DocText, ModelDoc } from '../doc';
import type { LengthUnit } from '../types';

type RGB = [number, number, number];

interface Pt {
  x?: number;
  y?: number;
  z?: number;
}

interface Transform {
  x?: number;
  y?: number;
  scaleX?: number;
  scaleY?: number;
  rotation?: number;
  extrusionZ?: number;
}

/** 解析结果里我们用到的字段（库的类型是联合类型，这里按需取） */
interface AnyEntity extends Pt {
  type: string;
  layer?: string;
  colorNumber?: number;
  transforms?: Transform[];
  start?: Pt;
  end?: Pt;
  vertices?: (Pt & { faces?: number[]; bulge?: number })[];
  corners?: Pt[];
  points?: Pt[];
  closed?: boolean;
  polyfaceMesh?: boolean;
  polygonMesh?: boolean;
  elevation?: number;
  string?: string;
  textHeight?: number;
  nominalTextHeight?: number;
  rotation?: number;
  attachmentPoint?: number;
  hAlign?: number;
  vAlign?: number;
  x2?: number;
  y2?: number;
  xAxisX?: number;
  xAxisY?: number;
  block?: string;
}

interface LayerInfo {
  name: string;
  colorNumber?: number;
  frozen?: boolean;
}

interface LayerBucket {
  segments: number[];
  segmentColors: number[];
  autoSegments: number[];
  faces: number[];
  faceColors: number[];
  texts: DocText[];
}

const DEFAULT_RGB: RGB = [0.75, 0.75, 0.75];

/** $INSUNITS → 单位 */
const INSUNITS: Record<number, LengthUnit> = { 1: 'inch', 4: 'mm', 5: 'cm', 6: 'm' };

/** 按 DXF 的 $DWGCODEPAGE 解码文件（旧版中文图纸通常是 GBK） */
export function decodeDxf(bytes: Uint8Array): string {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    const head = new TextDecoder('latin1').decode(bytes.subarray(0, 64 * 1024));
    const page = /\$DWGCODEPAGE\s*\r?\n\s*3\s*\r?\n\s*(\S+)/i.exec(head)?.[1]?.toUpperCase() ?? '';
    const map: Record<string, string> = {
      ANSI_936: 'gbk',
      ANSI_950: 'big5',
      ANSI_932: 'shift_jis',
      ANSI_949: 'euc-kr',
      ANSI_1252: 'windows-1252',
      ANSI_1251: 'windows-1251',
    };
    const encoding = map[page] ?? 'gbk';
    try {
      return new TextDecoder(encoding).decode(bytes);
    } catch {
      return new TextDecoder('latin1').decode(bytes);
    }
  }
}

/** 文字里的 DXF 控制码：\U+XXXX、%%c 直径符号、MTEXT 格式码等 */
function cleanText(raw: string, mtext: boolean): string {
  let s = raw.replace(/\\U\+([0-9a-fA-F]{4})/g, (_, h: string) => String.fromCharCode(parseInt(h, 16)));
  s = s.replace(/%%[cC]/g, 'Ø').replace(/%%[dD]/g, '°').replace(/%%[pP]/g, '±').replace(/%%%/g, '%').replace(/%%[uUoOkK]/g, '');
  if (mtext) {
    s = s
      .replace(/\\P/g, '\n')
      .replace(/\\~/g, ' ')
      .replace(/\\S([^;]*?)[#^/]([^;]*?);/g, '$1/$2') // 分数 / 公差堆叠
      .replace(/\\[ACcFfHhQqTtWwp][^;]*;/g, '') // 带参数的格式码
      .replace(/\\[LlOoKkNX]/g, '')
      .replace(/\\\\/g, '\\')
      .replace(/[{}]/g, '');
  }
  return s.trim();
}

function rgbForEntity(e: AnyEntity, layer: LayerInfo | undefined): { rgb: RGB; auto: boolean } {
  let n = e.colorNumber;
  // 0 = 随块，256 = 随层，未设置也按随层
  if (n === undefined || n === 0 || n === 256) n = layer?.colorNumber;
  n = Math.abs(n ?? 7);
  if (n === 7 || n === 0 || n === 255) return { rgb: DEFAULT_RGB, auto: true };
  const c = ACI[n] as RGB | undefined;
  if (!c) return { rgb: DEFAULT_RGB, auto: true };
  return { rgb: [c[0] / 255, c[1] / 255, c[2] / 255], auto: false };
}

/** 图层面板里显示的颜色：7 号色（白 / 黑）跟随主题 */
function layerColor(layer: LayerInfo | undefined): string {
  const n = Math.abs(layer?.colorNumber ?? 7);
  if (n === 7 || n === 0 || n === 255) return 'auto';
  const c = ACI[n] as RGB | undefined;
  if (!c) return 'auto';
  return `#${c.map((v) => Math.round(v).toString(16).padStart(2, '0')).join('')}`;
}

/** 与 dxf-renew 的 applyTransforms 相同的变换顺序，保留 Z */
function transformPoint(x: number, y: number, z: number, transforms?: Transform[]): [number, number, number] {
  if (!transforms) return [x, y, z];
  let px = x;
  let py = y;
  for (const t of transforms) {
    if (t.scaleX) px *= t.scaleX;
    if (t.scaleY) py *= t.scaleY;
    if (t.rotation) {
      const a = (t.rotation / 180) * Math.PI;
      const nx = px * Math.cos(a) - py * Math.sin(a);
      const ny = py * Math.cos(a) + px * Math.sin(a);
      px = nx;
      py = ny;
    }
    if (t.x) px += t.x;
    if (t.y) py += t.y;
    if (t.extrusionZ === -1) px = -px;
  }
  return [px, py, z];
}

function transformRotationScale(transforms?: Transform[]): { rotation: number; scale: number; mirror: boolean } {
  let rotation = 0;
  let scale = 1;
  let mirror = false;
  for (const t of transforms ?? []) {
    rotation += t.rotation ?? 0;
    scale *= Math.abs(t.scaleY ?? t.scaleX ?? 1) || 1;
    if (t.extrusionZ === -1) mirror = !mirror;
  }
  return { rotation: (rotation / 180) * Math.PI, scale, mirror };
}

/** 把标注（DIMENSION）换成指向它匿名块的块引用，这样块展开逻辑就能把标注线和文字一起展开 */
function dimensionsToInserts(list: AnyEntity[], blockNames: Set<string>): AnyEntity[] {
  return list.map((e) =>
    e.type === 'DIMENSION' && e.block && blockNames.has(e.block)
      ? ({ type: 'INSERT', block: e.block, layer: e.layer, colorNumber: e.colorNumber, x: 0, y: 0, z: 0 } as AnyEntity)
      : e,
  );
}

export function dxfToDoc(text: string, fileName: string): ModelDoc {
  const parsed = parseString(text) as unknown as {
    header?: { insUnits?: number | string };
    tables: { layers: Record<string, LayerInfo> };
    blocks: { name: string; entities: AnyEntity[] }[];
    entities: AnyEntity[];
  };
  const blockNames = new Set(parsed.blocks.map((b) => b.name));
  parsed.entities = dimensionsToInserts(parsed.entities, blockNames);
  for (const b of parsed.blocks) b.entities = dimensionsToInserts(b.entities ?? [], blockNames);

  const entities = denormalise(parsed as never) as unknown as AnyEntity[];
  const polylines = (toPolylines(parsed as never) as unknown as { polylines: { vertices: [number, number][] }[] }).polylines;
  const sameOrder = polylines.length === entities.length;

  const layers = parsed.tables.layers ?? {};
  const buckets = new Map<string, LayerBucket>();
  const bucket = (name: string) => {
    let b = buckets.get(name);
    if (!b) {
      b = { segments: [], segmentColors: [], autoSegments: [], faces: [], faceColors: [], texts: [] };
      buckets.set(name, b);
    }
    return b;
  };

  const addPolyline = (b: LayerBucket, pts: [number, number, number][], closed: boolean, rgb: RGB, auto: boolean) => {
    const n = pts.length;
    const count = closed && n > 2 ? n : n - 1;
    for (let i = 0; i < count; i++) {
      const a = pts[i];
      const c = pts[(i + 1) % n];
      if (auto) b.autoSegments.push(...a, ...c);
      else {
        b.segments.push(...a, ...c);
        b.segmentColors.push(...rgb, ...rgb);
      }
    }
  };

  const addTriangle = (b: LayerBucket, p: [number, number, number][], rgb: RGB) => {
    b.faces.push(...p[0], ...p[1], ...p[2]);
    b.faceColors.push(...rgb, ...rgb, ...rgb);
  };

  const addQuad = (b: LayerBucket, q: [number, number, number][], rgb: RGB) => {
    addTriangle(b, [q[0], q[1], q[2]], rgb);
    const last = q[3];
    if (last && (last[0] !== q[2][0] || last[1] !== q[2][1] || last[2] !== q[2][2])) addTriangle(b, [q[0], q[2], last], rgb);
  };

  entities.forEach((e, i) => {
    const layerName = e.layer ?? '0';
    const layer = layers[layerName];
    const b = bucket(layerName);
    const { rgb, auto } = rgbForEntity(e, layer);
    const tr = e.transforms;
    const P = (p: Pt | undefined, zDefault = 0) => transformPoint(p?.x ?? 0, p?.y ?? 0, p?.z ?? zDefault, tr);
    const elevation = e.elevation ?? e.z ?? e.vertices?.[0]?.z ?? 0;

    switch (e.type) {
      case 'LINE':
        addPolyline(b, [P(e.start), P(e.end)], false, rgb, auto);
        return;
      case '3DFACE': {
        const v = (e.vertices ?? []).map((p) => P(p));
        if (v.length >= 3) addQuad(b, v, rgb);
        return;
      }
      case 'SOLID':
      case 'TRACE': {
        // SOLID 的点序是 1-2-4-3（Z 字形）
        const c = (e.corners ?? e.points ?? []).map((p) => P(p, elevation));
        if (c.length >= 3) addQuad(b, [c[0], c[1], c[3] ?? c[2], c[2]], rgb);
        return;
      }
      case 'POLYLINE': {
        const verts = e.vertices ?? [];
        if (e.polyfaceMesh) {
          // 多面网格：前面是坐标点，后面是面（1 开始的下标，负数表示边不可见）
          const coords = verts.filter((v) => !v.faces || !v.faces.length).map((v) => P(v));
          for (const v of verts) {
            if (!v.faces?.length) continue;
            const idx = v.faces.map((f) => Math.abs(f) - 1).filter((f) => f >= 0 && f < coords.length);
            if (idx.length >= 3) addQuad(b, idx.map((k) => coords[k]), rgb);
          }
          return;
        }
        const is3d = verts.some((v) => (v.z ?? 0) !== (verts[0]?.z ?? 0)) && !verts.some((v) => v.bulge);
        if (is3d || e.polygonMesh) {
          addPolyline(b, verts.map((v) => P(v)), !!e.closed, rgb, auto);
          return;
        }
        break; // 二维多段线（可能有凸度）走下面的通用折线
      }
      case 'TEXT':
      case 'MTEXT': {
        const isM = e.type === 'MTEXT';
        const content = cleanText(e.string ?? '', isM);
        if (!content) return;
        const { rotation, scale } = transformRotationScale(tr);
        // TEXT 有对齐点时用第二点（x2, y2）
        const useAlign = !isM && ((e.hAlign ?? 0) !== 0 || (e.vAlign ?? 0) !== 0) && e.x2 !== undefined;
        const pos = useAlign ? P({ x: e.x2, y: e.y2, z: e.z }) : P(e);
        let ownRotation = 0;
        let anchor: [number, number] = [0, 0];
        if (isM) {
          ownRotation = e.xAxisX !== undefined || e.xAxisY !== undefined ? Math.atan2(e.xAxisY ?? 0, e.xAxisX ?? 1) : ((e.rotation ?? 0) / 180) * Math.PI;
          const ap = (e.attachmentPoint ?? 1) - 1; // 1..9：上左、上中、上右、中左……
          anchor = [(ap % 3) / 2, 1 - Math.floor(ap / 3) / 2];
        } else {
          ownRotation = ((e.rotation ?? 0) / 180) * Math.PI;
          const h = e.hAlign ?? 0;
          const v = e.vAlign ?? 0;
          anchor = [h === 1 || h === 4 ? 0.5 : h === 2 ? 1 : 0, v === 3 ? 1 : v === 2 ? 0.5 : 0];
        }
        const height = (isM ? e.nominalTextHeight ?? e.textHeight : e.textHeight ?? e.nominalTextHeight) ?? 2.5;
        b.texts.push({ text: content, position: pos, height: height * scale, rotation: ownRotation + rotation, anchor, color: rgb, auto });
        return;
      }
      case 'POINT':
      case 'ATTDEF':
      case 'RAY':
      case 'XLINE':
      case 'VIEWPORT':
        return;
    }

    // 其余曲线：圆、圆弧、椭圆、样条、二维多段线（凸度）……
    const pl = sameOrder ? polylines[i]?.vertices : undefined;
    if (pl && pl.length >= 2) {
      const pts = pl.map(([x, y]) => [x, y, elevation] as [number, number, number]);
      const closed = !!e.closed && e.type !== 'CIRCLE';
      addPolyline(b, pts, closed && (pts[0][0] !== pts[pts.length - 1][0] || pts[0][1] !== pts[pts.length - 1][1]), rgb, auto);
    }
  });

  // 每个图层一个零件：彩色线、跟随主题的线、三维面、文字
  const doc: ModelDoc = {
    root: { name: fileName, meshes: [], children: [] },
    meshes: [],
    materials: [{ color: [1, 1, 1], opacity: 1, doubleSided: true, vertexColors: true }],
    textures: [],
    lines: [],
    texts: [],
    warnings: [],
  };
  const lines = doc.lines as DocLines[];
  const texts = doc.texts as DocText[];
  const names = [...buckets.keys()].sort((a, b) => a.localeCompare(b));
  for (const name of names) {
    const b = buckets.get(name)!;
    const layer = layers[name];
    const node: DocNode = { name, meshes: [], lines: [], texts: [], children: [], part: true, props: { '@layer': name }, color: layerColor(layer) };
    if (layer?.frozen || (layer?.colorNumber ?? 0) < 0) node.hidden = true;
    if (b.segments.length) {
      node.lines!.push(lines.length);
      lines.push({ positions: new Float32Array(b.segments), colors: new Float32Array(b.segmentColors) });
    }
    if (b.autoSegments.length) {
      node.lines!.push(lines.length);
      lines.push({ positions: new Float32Array(b.autoSegments), auto: true });
    }
    if (b.faces.length) {
      const mesh: DocMesh = {
        positions: new Float32Array(b.faces),
        colors: new Float32Array(b.faceColors),
        groups: [{ start: 0, count: b.faces.length / 3, material: 0 }],
      };
      node.meshes.push(doc.meshes.length);
      doc.meshes.push(mesh);
    }
    for (const t of b.texts) {
      node.texts!.push(texts.length);
      texts.push(t);
    }
    if (node.meshes.length || node.lines!.length || node.texts!.length) doc.root.children.push(node);
  }

  if (!doc.root.children.length) throw new Error('The drawing contains no supported entities');
  if (texts.length > 4000) doc.warnings.push({ key: 'warn.tooManyTexts', params: { count: texts.length, shown: 4000 } });

  const units = Number(parsed.header?.insUnits);
  doc.unit = INSUNITS[units] ?? 'unknown';
  return doc;
}
