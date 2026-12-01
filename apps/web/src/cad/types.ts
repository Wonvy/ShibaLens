import type { DrawingEntity } from '@shibalens/loaders/dxf';

export interface Vec2 {
  x: number;
  y: number;
}

export interface BBox {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

export interface CadVertex {
  x: number;
  y: number;
  bulge?: number;
}

export type CncFilletType = 'normal' | 'dogbone' | 'tbone' | 'plasma' | 'remove';

export interface FilletTag {
  kind: Exclude<CncFilletType, 'remove'>;
  corner: Vec2;
  radius: number;
  /** 本次圆角跨过的起止顶点索引范围（仅辅助识别，几何还原也能独立工作） */
}

export interface CadEntityBase {
  id: number;
  layer: string;
  groupId?: number;
  colorNumber?: number;
  trueColor?: number;
  lineTypeName?: string;
  visible?: boolean;
  /** 仅用于快速识别由本编辑器生成的 CNC 角部弧 */
  filletMeta?: { kind: Exclude<CncFilletType, 'remove'>; corner: Vec2; radius: number }[];
}

export interface CadBezierNode {
  x: number;
  y: number;
  /** 入控制柄（相对原点绝对坐标） */
  inHandle?: Vec2;
  /** 出控制柄（相对原点绝对坐标） */
  outHandle?: Vec2;
  /** 平滑对称节点标志 */
  smooth?: boolean;
}

export interface CadPathEntity extends CadEntityBase {
  type: 'PATH';
  nodes: CadBezierNode[];
  closed: boolean;
}

export interface CadLineEntity extends CadEntityBase {
  type: 'LINE';
  start: Vec2;
  end: Vec2;
}

export interface CadPolylineEntity extends CadEntityBase {
  type: 'LWPOLYLINE';
  vertices: CadVertex[];
  closed: boolean;
}

export interface CadCircleEntity extends CadEntityBase {
  type: 'CIRCLE';
  center: Vec2;
  radius: number;
}

export interface CadArcEntity extends CadEntityBase {
  type: 'ARC';
  center: Vec2;
  radius: number;
  /** 弧度（CCW，与 dxfParser 一致） */
  startAngle: number;
  /** 弧度（CCW，与 dxfParser 一致） */
  endAngle: number;
}

export interface CadEllipseEntity extends CadEntityBase {
  type: 'ELLIPSE';
  center: Vec2;
  major: Vec2;
  axisRatio: number;
  startAngle: number;
  endAngle: number;
}

export interface CadSplineEntity extends CadEntityBase {
  type: 'SPLINE';
  degree: number;
  closed: boolean;
  knots: number[];
  controlPoints: Vec2[];
  weights: number[];
  fitPoints: Vec2[];
}

export interface CadTextEntity extends CadEntityBase {
  type: 'TEXT';
  text: string;
  position: Vec2;
  height: number;
  rotationDeg: number;
}

export interface CadRawEntity extends CadEntityBase {
  type: 'RAW';
  raw: DrawingEntity;
  /** 用于屏幕渲染、框选与高亮的离散线段 [x1,y1,x2,y2,...] */
  previewSegments: number[];
  bbox: BBox;
}

export type CadEntity =
  | CadLineEntity
  | CadPolylineEntity
  | CadPathEntity
  | CadCircleEntity
  | CadArcEntity
  | CadEllipseEntity
  | CadSplineEntity
  | CadTextEntity
  | CadRawEntity;

export type DistributiveOmit<T, K extends keyof T> = T extends unknown ? Omit<T, K> : never;
export type CadEntityInput = DistributiveOmit<CadEntity, 'id'>;

export interface CadLayer {
  name: string;
  /** #rrggbb 或 'auto' */
  color: string;
  colorNumber?: number;
  trueColor?: number;
  visible: boolean;
  locked: boolean;
  lineTypeName?: string;
}

export type CadWorkMode = 'design' | 'cad';

export type CadTool =
  | 'select'
  | 'node'
  | 'line'
  | 'polyline'
  | 'pen'
  | 'rect'
  | 'polygon'
  | 'circle'
  | 'arc'
  | 'slot'
  | 'text'
  | 'fillet'
  | 'chamfer'
  | 'trim'
  | 'extend'
  | 'move'
  | 'copy'
  | 'rotate'
  | 'mirror'
  | 'scale'
  | 'offset'
  | 'array'
  | 'measure2d'
  | 'matchProp';

export type BooleanOp = 'union' | 'subtract' | 'intersect' | 'xor';

export interface CadSheetConfig {
  enabled: boolean;
  width: number;
  height: number;
  margin: number;
  sheetCount?: number;
  sheetSpacing?: number;
}

export type NestingCutMode = 'cnc' | 'guillotine' | 'commonLine';
export type NestingRotationMode = 'none' | '90' | 'free';

export interface NestingOptions {
  sheetWidth: number;
  sheetHeight: number;
  margin: number;
  partGap: number;
  allowRotate90: boolean;
  sheetSpacing?: number;
  onlySelection?: boolean;
  cutMode?: NestingCutMode;
  rotationMode?: NestingRotationMode;
  trueShape?: boolean;
  compareSheetOrientations?: boolean;
  grainLockedLayers?: string[];
  searchRounds?: number;
}

export interface NestingResult {
  partCount: number;
  placedCount: number;
  unplacedCount: number;
  sheetCount: number;
  utilizationPct: number;
  usedArea: number;
  totalSheetArea: number;
  lastSheetUsedWidth?: number;
  lastSheetUsedHeight?: number;
  remnantWidth?: number;
  remnantHeight?: number;
  remnantPct?: number;
}

export interface NestingPlacement {
  partIdx: number;
  sheetIndex: number;
  x: number;
  y: number;
  w: number;
  h: number;
  angleRad: number;
}

export type NestingStrategyKey =
  | 'maxRects'
  | 'guillotine'
  | 'commonLine'
  | 'lns'
  | 'trueShape'
  | 'rotatedSheet';

export interface NestingPlanCandidate {
  id: string;
  strategyKey: NestingStrategyKey;
  cutMode: NestingCutMode;
  sheetWidth: number;
  sheetHeight: number;
  placements: NestingPlacement[];
  unplaced: number[];
  result: NestingResult;
  isGuillotine: boolean;
  wasteScore: number;
}

export interface NestingProgress {
  running: boolean;
  completed: number;
  total: number;
  roundKey: string;
  bestResult?: NestingResult;
  bestPlan?: NestingPlanCandidate;
}

export interface MillabilityReport {
  toolDiameter: number;
  tightCorners: Vec2[];
  narrowPassages: { a: Vec2; b: Vec2; gap: number }[];
}

export interface SmartGuideLine {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  label?: string;
}

export type SnapKind2D = 'endpoint' | 'midpoint' | 'center' | 'quadrant' | 'intersection' | 'tangent' | 'perpendicular' | 'grid';

export type SketchConstraintKind =
  | 'horizontal'
  | 'vertical'
  | 'tangent'
  | 'parallel'
  | 'perpendicular'
  | 'concentric'
  | 'coincident'
  | 'collinear'
  | 'equal'
  | 'midpoint';

export interface SnapResult {
  point: Vec2;
  kind: SnapKind2D;
}

export interface GripPoint {
  entityId: number;
  gripIndex: number;
  point: Vec2;
  kind: 'endpoint' | 'vertex' | 'center' | 'radius' | 'midpoint';
}

export interface FilletArcPreview {
  center: Vec2;
  radius: number;
  startAngle: number;
  endAngle: number;
  ccw: boolean;
}

export type FilletInteractionMode = 'manual' | 'batch';
export type FilletBatchScope = 'innerRightAngles' | 'allCorners';

export interface FilletTargetPreview {
  valid: boolean;
  kind: CncFilletType;
  corner: Vec2;
  /** 合法时为预览弧段，或移除模式下高亮的待还原弧段 */
  arcs: FilletArcPreview[];
  /** 是否为在已有圆角/狗骨弧上的直接替换预览 */
  isReplacement?: boolean;
  /** 被替换的旧圆角弧段（高亮对比） */
  replacedArcs?: FilletArcPreview[];
  /** 无效时的最大可用半径或错误键 */
  reason?: 'edgeTooShort' | 'collinear' | 'noCornerFound' | 'noFilletArc';
  maxRadius?: number;
  /** 内部命中标识（供点击直接执行） */
  hit?:
    | { kind: 'polyVertex'; entityId: number; vertexIndex: number; tboneSide?: 1 | 2 }
    | { kind: 'replacePolyArc'; entityId: number; startIdx: number; endIdx: number; tboneSide?: 1 | 2 }
    | { kind: 'linePair'; entityAId: number; entityBId: number; sharedEndA: 'start' | 'end'; sharedEndB: 'start' | 'end'; tboneSide?: 1 | 2 }
    | { kind: 'removePolyArc'; entityId: number; startIdx: number; endIdx: number };
}

export interface BatchFilletPreviewItem {
  entityId: number;
  previewVertices: CadVertex[];
  newArcs: FilletArcPreview[];
  invalidCorners: Vec2[];
  appliedCount: number;
}

export interface OverkillOptions {
  tolerance: number;
  minLength: number;
  ignoreLayer: boolean;
  mergeCollinear: boolean;
  removeMicro: boolean;
  onlySelection: boolean;
}

export interface OverkillAnalysis {
  duplicateIds: number[];
  overlapIds: number[];
  microIds: number[];
  duplicateCount: number;
  overlapCount: number;
  microCount: number;
}

export type AutoCloseGapStrategy = 'midpoint' | 'bridge' | 'extend';

export interface AutoCloseOptions {
  tolerance: number;
  strategy: AutoCloseGapStrategy;
  onlySelection: boolean;
}

export interface AutoCloseResult {
  closedContours: number;
  joinedChains: number;
  remainingOpenEndpoints: Vec2[];
}

export interface RectArrayOptions {
  rows: number;
  cols: number;
  spacingMode: 'center' | 'gap';
  dx: number;
  dy: number;
  stagger: boolean;
}

export interface PolarArrayOptions {
  center: Vec2;
  count: number;
  totalAngleDeg: number;
  rotateItems: boolean;
}
