/**
 * DXF 和 DWG 共用的图纸中间表示（IR）。
 * 统一图层、线型、块定义、布局与实体字段，避免两个解析链路各自维护一套转换逻辑。
 */

export interface Vec2 {
  x: number;
  y: number;
}

export interface Vec3 {
  x: number;
  y: number;
  z: number;
}

export interface DrawingCommon {
  layer: string;
  /** 0 = ByBlock, 256 = ByLayer, < 0 = 随图层关闭, 1..255 = ACI */
  colorNumber?: number;
  /** 24 位真彩色 0xRRGGBB（组码 420） */
  trueColor?: number;
  lineTypeName?: string;
  lineTypeScale?: number;
  lineWeight?: number;
  /** false 表示显式隐藏（组码 60 = 1） */
  visible?: boolean;
  paperSpace?: boolean;
  layout?: string;
  /** 所属块表记录句柄（DWG / 布局归属用） */
  ownerHandle?: string;
  extrusion?: Vec3;
}

export interface DrawingLayer {
  name: string;
  colorNumber?: number;
  trueColor?: number;
  frozen: boolean;
  off: boolean;
  lineTypeName?: string;
  lineWeight?: number;
}

export interface DrawingLType {
  name: string;
  patternLength: number;
  /** 正数为实线长，负数为空白长，0 为点 */
  pattern: number[];
}

export interface DrawingBlock {
  name: string;
  handle?: string;
  basePoint: Vec3;
  entities: DrawingEntity[];
  paperSpace?: boolean;
  layout?: string;
}

export interface DrawingLayout {
  name: string;
  tabOrder: number;
  blockRecordHandle?: string;
  blockName?: string;
  isModel: boolean;
}

export interface PolyVertex {
  x: number;
  y: number;
  z?: number;
  bulge?: number;
  faces?: number[];
}

export interface HatchPolylineBoundary {
  kind: 'polyline';
  typeFlag: number;
  closed: boolean;
  vertices: { x: number; y: number; bulge?: number }[];
}

export type HatchEdge =
  | { kind: 'line'; start: Vec2; end: Vec2 }
  | { kind: 'arc'; center: Vec2; radius: number; startAngle: number; endAngle: number; ccw: boolean }
  | { kind: 'ellipse'; center: Vec2; major: Vec2; axisRatio: number; startAngle: number; endAngle: number; ccw: boolean }
  | { kind: 'spline'; degree: number; knots: number[]; controlPoints: Vec2[]; weights?: number[]; fitPoints?: Vec2[] };

export interface HatchEdgesBoundary {
  kind: 'edges';
  typeFlag: number;
  edges: HatchEdge[];
}

export type HatchBoundary = HatchPolylineBoundary | HatchEdgesBoundary;

export interface HatchDefLine {
  angleDeg: number;
  base: Vec2;
  offset: Vec2;
  dashes: number[];
}

export interface TextPayload {
  text: string;
  position: Vec3;
  alignPoint?: Vec3;
  height: number;
  /** 弧度 */
  rotation: number;
  /** 0..1 锚点 */
  anchor: [number, number];
  isMtext?: boolean;
  colorNumber?: number;
  trueColor?: number;
}

export type DrawingEntity =
  | (DrawingCommon & { type: 'LINE'; start: Vec3; end: Vec3 })
  | (DrawingCommon & { type: 'LWPOLYLINE'; vertices: PolyVertex[]; closed: boolean; elevation: number })
  | (DrawingCommon & {
      type: 'POLYLINE';
      vertices: PolyVertex[];
      closed: boolean;
      elevation: number;
      is3d: boolean;
      polyfaceMesh: boolean;
      polygonMesh: boolean;
    })
  | (DrawingCommon & { type: 'CIRCLE'; center: Vec3; radius: number })
  | (DrawingCommon & { type: 'ARC'; center: Vec3; radius: number; startAngle: number; endAngle: number })
  | (DrawingCommon & {
      type: 'ELLIPSE';
      center: Vec3;
      major: Vec3;
      axisRatio: number;
      startAngle: number;
      endAngle: number;
    })
  | (DrawingCommon & {
      type: 'SPLINE';
      degree: number;
      closed: boolean;
      knots: number[];
      controlPoints: Vec3[];
      weights: number[];
      fitPoints: Vec3[];
    })
  | (DrawingCommon & { type: 'SOLID' | 'TRACE'; corners: Vec3[]; elevation: number })
  | (DrawingCommon & { type: '3DFACE'; vertices: Vec3[] })
  | (DrawingCommon & {
      type: 'TEXT';
      string: string;
      position: Vec3;
      alignPoint?: Vec3;
      height: number;
      /** 度 */
      rotationDeg: number;
      hAlign: number;
      vAlign: number;
      genFlags?: number;
    })
  | (DrawingCommon & {
      type: 'MTEXT';
      string: string;
      position: Vec3;
      height: number;
      /** 度 */
      rotationDeg?: number;
      xAxis?: Vec3;
      attachmentPoint: number;
    })
  | (DrawingCommon & {
      type: 'ATTRIB';
      string: string;
      position: Vec3;
      alignPoint?: Vec3;
      height: number;
      rotationDeg: number;
      hAlign: number;
      vAlign: number;
      invisible?: boolean;
    })
  | (DrawingCommon & {
      type: 'INSERT';
      block: string;
      position: Vec3;
      scaleX: number;
      scaleY: number;
      scaleZ: number;
      /** 度 */
      rotationDeg: number;
      rowCount: number;
      columnCount: number;
      rowSpacing: number;
      columnSpacing: number;
      attribs?: DrawingEntity[];
    })
  | (DrawingCommon & {
      type: 'DIMENSION';
      block?: string;
      text?: string;
      textMidpoint?: Vec3;
      defPoint?: Vec3;
      measureStart?: Vec3;
      measureEnd?: Vec3;
    })
  | (DrawingCommon & {
      type: 'HATCH';
      solidFill: boolean;
      patternName: string;
      elevation: number;
      fillColorNumber?: number;
      fillTrueColor?: number;
      boundaries: HatchBoundary[];
      defLines: HatchDefLine[];
      patternScale?: number;
      patternAngleDeg?: number;
    })
  | (DrawingCommon & { type: 'LEADER'; vertices: Vec3[] })
  | (DrawingCommon & {
      type: 'MLEADER';
      leaderLines: Vec3[][];
      text?: string;
      textPosition?: Vec3;
      textHeight?: number;
      textRotationDeg?: number;
      blockName?: string;
      blockPosition?: Vec3;
      blockScale?: Vec3;
      blockRotationDeg?: number;
    })
  | (DrawingCommon & { type: 'MLINE'; vertices: Vec3[]; closed: boolean })
  | (DrawingCommon & {
      type: 'TABLE';
      block?: string;
      position: Vec3;
      rowHeights: number[];
      colWidths: number[];
      cells: { row: number; col: number; text: string; textHeight?: number }[];
    })
  | (DrawingCommon & { type: 'WIPEOUT'; vertices: Vec3[] });

export interface DrawingHeader {
  insUnits?: number;
  ltScale?: number;
  codepage?: string;
  acadVer?: string;
}

export interface DrawingData {
  header: DrawingHeader;
  /** 键为 layerName.toLowerCase() */
  layers: Map<string, DrawingLayer>;
  /** 键为 ltypeName.toLowerCase() */
  ltypes: Map<string, DrawingLType>;
  /** 键为 blockName.toLowerCase() */
  blocks: Map<string, DrawingBlock>;
  entities: DrawingEntity[];
  layouts: DrawingLayout[];
  /** blockRecordHandle → blockName（用于 PaperSpace 关联） */
  blockHandles: Map<string, string>;
}
