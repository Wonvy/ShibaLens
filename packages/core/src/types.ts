/** 显示模式 */
export type DisplayMode =
  | 'shaded' //       着色
  | 'shadedEdges' //  着色 + 边线
  | 'wireframe' //    三角网格线框
  | 'hiddenLine' //   消隐线（只看可见边）
  | 'xray' //        透视（半透明）
  | 'illustration'; // 说明书（白纸黑线的线稿，曲面也有轮廓线）

/** 视图操作：鼠标拖动做什么 */
export type NavAction = 'rotate' | 'pan' | 'zoom' | 'none';
export type NavButton = 'left' | 'middle' | 'right';
export type NavModifier = 'shift' | 'ctrl' | 'alt';

/** 一条鼠标绑定：按住某个键（可选的修饰键）拖动 → 动作。Ctrl 在 Mac 上也接受 ⌘ */
export interface NavBinding {
  button: NavButton;
  modifier?: NavModifier;
  action: NavAction;
}

/** 说明书视图的设置 */
export interface IllustrationSettings {
  /** 填充：白色 / 浅灰明暗 / 零件原色 */
  fill: 'white' | 'shaded' | 'color';
  /** 线宽（CSS 像素），最外圈轮廓自动加粗 */
  lineWidth: number;
  /** 画相切边（倒圆角、相切过渡的分界线，只有 STEP / IGES 有） */
  tangentEdges: boolean;
  /** 导出线稿（SVG / PDF）时的简化程度：合并靠得很近的线、去掉碎点 */
  simplify: 'off' | 'auto' | 'more' | 'max';
}

/** 爆炸方式 */
export type ExplodeMode =
  | 'hierarchical' // 按装配层级逐级展开（默认，结构最清楚）
  | 'radial' //       所有零件从中心向外
  | 'axisX'
  | 'axisY'
  | 'axisZ'
  | 'manual'; //      手动点选 / 框选自由移开局部零件

/** 手动拆解交互子工具：点选旋转视角 / 矩形框选零件 */
export type ManualExplodeTool = 'select' | 'box';

export interface ManualExplodeState {
  /** 是否处于可拖动三轴手柄的手动移件激活态 */
  active: boolean;
  /** 当前子工具模式 */
  tool: ManualExplodeTool;
  /** 是否显示被移开部件的虚线装配轨迹引导线 */
  trails: boolean;
  /** 已产生手动位移的零件总数 */
  movedCount: number;
  /** 当前选中零件中已产生手动位移的数量 */
  selectedMovedCount: number;
  /** 当前选中零件的平均世界位移（模型单位 [dx, dy, dz]），无选中时为 null */
  selectionOffset: [number, number, number] | null;
}

export type StandardView = 'front' | 'back' | 'left' | 'right' | 'top' | 'bottom' | 'iso';
export type Projection = 'perspective' | 'orthographic';
export type UpAxis = 'Y' | 'Z';
export type LengthUnit = 'mm' | 'cm' | 'm' | 'inch' | 'unknown';
export type ClipAxis = 'x' | 'y' | 'z';

/** 导出 HTML/GLB 时的模型压缩质量档位 */
export type ExportQuality = 'compact' | 'balanced' | 'high';

/** 导出 3D 格式转换支持的目标格式 */
export type Export3dFormat = 'glb' | 'gltf' | 'stl' | 'obj' | 'ply' | '3mf' | 'usdz';

/** 导出 3D 格式转换时的压缩/精度档位（original 为原始无损几何） */
export type Export3dQuality = 'original' | ExportQuality;

export interface Export3dOptions {
  format: Export3dFormat;
  /** 导出范围：全部可见零件 / 仅当前选中零件 */
  scope: 'all' | 'selected';
  /** GLB / glTF 几何量化与贴图压缩档位 */
  quality?: Export3dQuality;
  /** STL / PLY 是否二进制编码（默认 true） */
  binary?: boolean;
  /** 是否还原爆炸/平铺姿态再导出（默认 true） */
  resetExplode?: boolean;
  /** 导出文件的上方向（默认按格式惯例：STL/3MF 为 Z，GLB/USDZ 为 Y） */
  upAxis?: UpAxis;
  /** OBJ 导出时一并生成 MTL 材质（zip 打包） */
  includeMtl?: boolean;
}

/** 模型自带的预设相机 / 场景页（glTF Cameras、SketchUp Scenes、Rhino Named Views） */
export interface SceneCamera {
  name: string;
  position: [number, number, number];
  target: [number, number, number];
  up?: [number, number, number];
  projection: Projection;
  fov?: number;
  orthoHeight?: number;
  hiddenLayers?: string[];
}

/** 模型原生自带动画片段信息 */
export interface ModelAnimationClipInfo {
  index: number;
  name: string;
  duration: number;
}

/** 模型原生自带动画播放状态 */
export interface ModelAnimationState {
  clips: ModelAnimationClipInfo[];
  clipIndex: number;
  playing: boolean;
  loop: boolean;
  speed: number;
  time: number;
  duration: number;
  progress: number;
}

/** 剖切面状态 */
export interface ClipState {
  enabled: boolean;
  axis: ClipAxis;
  /** 0..1 沿模型包围盒范围的位置 */
  position: number;
  flip: boolean;
  showPlane: boolean;
}

/** 3D 视口里和主题相关的颜色（UI 主题切换时传进来） */
export interface ViewerTheme {
  /** 着色 + 边线模式下画在零件表面上的边线 */
  edgeOnSurface: string;
  /** 线框 / 消隐线 / 透视模式下画在背景上的线条，需要和背景有对比 */
  lineOnBackground: string;
  /** 消隐线模式下的面填充色，一般接近背景色 */
  hiddenLineFill: string;
  /** 选中高亮色 */
  selection: string;
  /** 测量线颜色 */
  measure: string;
  /** 截图时的背景色 */
  screenshotBackground: string;
  /** 环境光强度 */
  environmentIntensity: number;
}

export interface ModelInfo {
  name: string;
  format: string;
  unit: LengthUnit;
  upAxis: UpAxis;
  /** 封闭实体：属性面板可以显示体积 */
  solid?: boolean;
  /** 图纸格式（DXF / DWG） */
  drawing?: boolean;
  /** 点云模型 */
  pointCloud?: boolean;
  /** 平面图纸（由 Viewer 检测）：默认俯视 + 正交 */
  flat?: boolean;
  /** 多布局名称列表 */
  layouts?: string[];
  /** 当前激活的布局名 */
  activeLayout?: string;
  /** 模型自带的预设相机 / 场景页 */
  cameras?: SceneCamera[];
  /** glTF KHR_materials_variants 材质变体名称列表 */
  materialVariants?: string[];
  /** 模型自带的骨骼 / 关键帧动画列表 */
  animations?: ModelAnimationClipInfo[];
}

export type DrawingBackground = 'theme' | 'dark' | 'light';

export interface DrawingTextHit {
  text: string;
  position: [number, number, number];
  height: number;
  layer?: string;
}

export interface TreeNode {
  id: number;
  /** 原始名称，可能为空 */
  name: string;
  /** 名称为空时，UI 可以用这个 i18n key 显示占位名称 */
  nameKey?: string;
  kind: 'assembly' | 'part';
  visible: boolean;
  /** 图纸图层的颜色（#rrggbb 或 'auto'） */
  color?: string;
  children: TreeNode[];
}

export interface ModelStats {
  parts: number;
  meshes: number;
  triangles: number;
  /** 线段数（图纸 / 曲线） */
  segments: number;
  /** 点云点数 */
  points: number;
  /** 模型坐标系下的包围盒尺寸 */
  size: [number, number, number];
}

export interface ObjectInfo {
  id: number;
  name: string;
  nameKey?: string;
  kind: 'assembly' | 'part';
  /** 从根到父节点的名称路径 */
  path: string[];
  parts: number;
  triangles: number;
  segments: number;
  points: number;
  size: [number, number, number];
  /** 表面积（模型单位²），仅封闭实体格式 */
  area?: number;
  /** 体积（模型单位³），仅封闭实体格式 */
  volume?: number;
  materials: string[];
  properties: Record<string, string>;
}

// ───────────────────────── 零件清单 ─────────────────────────

/** board = 板件（够薄、沿厚度方向是直上直下的 2.5D 形状，可以用板材开料）；other = 其他零件 */
export type PartKind = 'board' | 'other';

/** 槽、盲孔这类加工特征在哪一面（按「复杂的一面朝上」摆放后：top 就是朝上的一面） */
export type PartFeatureSide = 'top' | 'both' | 'none';

/** 一种零件（尺寸、表面积、材质都一样的零件合成一种） */
export interface PartGroup {
  index: number;
  /** 编号：A、B、C…（板件在前，按厚度、面积从大到小） */
  code: string;
  /** 代表名称（成员里出现最多的名字）；为空时用 nameKey */
  name: string;
  nameKey?: string;
  /** 成员用过的不同名字 */
  names: string[];
  /** 成员零件的 id */
  ids: number[];
  kind: PartKind;
  /** 最小外接尺寸：长 ≥ 宽 ≥ 厚（模型单位），和零件在装配里的摆放方向无关 */
  size: [number, number, number];
  features: PartFeatureSide;
  materials: string[];
  /** 单件表面积（模型单位²） */
  area: number;
  /** 单件体积（模型单位³），只有封闭网格才准 */
  volume: number;
  triangles: number;
}

/** 单个零件 */
export interface PartEntry {
  id: number;
  /** 零件自己的名字（同一种零件里各件的名字可能不一样，例如左侧板、右侧板） */
  name: string;
  nameKey?: string;
  group: number;
  /** 编号：同一种有多件时是 A1、A2…，只有一件时就是 A */
  code: string;
  /** 镜像摆放（实例的变换矩阵行列式为负，例如左右对称的侧板） */
  mirrored: boolean;
}

export interface PartsReport {
  groups: PartGroup[];
  parts: PartEntry[];
}

/** 零件平铺的选项 */
export interface TileOptions {
  /** 同一种零件叠成一摞（否则每件单独摆一格） */
  stack: boolean;
}

/** 平铺时零件下方的标注 */
export interface TileLabel {
  title: string;
  detail?: string;
}

/** quick = 快速测量（图纸上悬停就显示水平 / 竖直净距，和 AutoCAD 的快速测量一样） */
export type MeasureTool = 'distance' | 'angle' | 'radius' | 'point' | 'quick';

/** 吸附类型：端点、中点、圆心、象限点、交点、边上、面上 */
export type SnapKind = 'vertex' | 'midpoint' | 'center' | 'quadrant' | 'intersection' | 'edge' | 'face';

export interface Measurement {
  id: number;
  tool: MeasureTool;
  /** 测量点（模型坐标） */
  points: [number, number, number][];
  distance?: number;
  /** 两点在模型 X/Y/Z 方向上的差值 */
  delta?: [number, number, number];
  /** 角度（度），第二个点是顶点 */
  angle?: number;
  radius?: number;
  center?: [number, number, number];
  /** 圆弧弧长与扫掠角（仅局部圆弧） */
  arcLength?: number;
  sweepAngle?: number;
}

/** 测量标签的文字格式（UI 提供，处理单位和语言） */
export interface MeasureFormatter {
  length(value: number): string;
  angle(degrees: number): string;
  point(p: [number, number, number]): string;
}

// ───────────────────────── 专业尺寸标注 ─────────────────────────

/** 风格预设：工程规范 / 极简详情页 / 建筑斜线 / 高对比高亮 */
export type DimensionPreset = 'engineering' | 'minimal' | 'architectural' | 'accent';

/** 尺寸线终端符号：实心工程箭头 / 开放细箭头 / 45°建筑短斜线 / 极简圆点 */
export type DimensionArrow = 'arrow' | 'open' | 'tick' | 'dot';

/** 文字排布：居中打断尺寸线 / 尺寸线上方 / 胶囊底板 */
export type DimensionTextPlacement = 'inline' | 'above' | 'badge';

/** 尺寸标注显示单位（auto 跟随模型单位） */
export type DimensionDisplayUnit = 'auto' | 'mm' | 'cm' | 'm' | 'inch';

/** 手动尺寸标注工具 */
export type DimensionTool = 'aligned' | 'orthogonal' | 'diameter' | 'radius';

export type DimensionAxis = 'x' | 'y' | 'z';
export type DimensionRole = 'length' | 'width' | 'height';

export interface DimensionStyle {
  preset: DimensionPreset;
  arrow: DimensionArrow;
  textPlacement: DimensionTextPlacement;
  /** 'auto' 自动适配浅/深背景与说明书白纸，或自定义十六进制色值 #rrggbb */
  color: string;
  /** 主尺寸线宽（CSS 像素） */
  lineWidth: number;
  /** 标注字号（CSS 像素） */
  fontSize: number;
  /** 外偏距离倍率（1 = 默认舒适间距） */
  offsetScale: number;
  displayUnit: DimensionDisplayUnit;
  /** 小数位数：-1 表示自动去尾零，0/1/2 为固定小数位 */
  decimals: -1 | 0 | 1 | 2;
  /** 是否显示单位后缀 */
  showUnit: boolean;
  /** 自动长宽高是否显示「长/宽/高」或「L/W/H」前缀 */
  showAxisPrefix: boolean;
  /** 尺寸界线（延伸线）样式 */
  extensionStyle: 'solid' | 'dashed';
}

export interface DimensionAutoConfig {
  enabled: boolean;
  /** 标注范围：整体可见模型 / 当前选中零件 */
  scope: 'model' | 'selection';
  showLength: boolean;
  showWidth: boolean;
  showHeight: boolean;
  /** 三个世界轴的独立偏移倍率（负值表示翻转到包围盒另一侧） */
  axisOffsets: { x: number; y: number; z: number };
  /** 自动长宽高的自定义前缀（空则使用本地化默认长/宽/高） */
  customLabels?: Partial<Record<DimensionRole, string>>;
}

export interface DimensionItem {
  id: string;
  kind: 'auto' | DimensionTool;
  role?: DimensionRole;
  axis?: DimensionAxis;
  /** 测量原始值（模型单位，diameter 为直径，radius 为半径） */
  value: number;
  /** 可选自定义前缀（例如「座高」「桌面厚」） */
  label?: string;
  /** 可选覆盖文字（非空时直接显示该文字，替代自动格式化数值） */
  overrideText?: string;
  visible: boolean;
  /** 手动标注的外偏距离（世界单位或屏幕参考，可正可负） */
  offset: number;
  /** 锚点模型坐标 */
  points: [number, number, number][];
  center?: [number, number, number];
}

export interface DimensionFormatter {
  value(raw: number, style: DimensionStyle): string;
  rolePrefix(role: DimensionRole): string;
}

export interface DimSegment2D {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  kind: 'dimension' | 'extension' | 'leader' | 'centermark';
  dashed?: boolean;
}

export interface DimTerminator2D {
  x: number;
  y: number;
  /** 指向尖端的单位方向向量 */
  dx: number;
  dy: number;
  style: DimensionArrow;
  size: number;
}

export interface DimLabel2D {
  x: number;
  y: number;
  /** 弧度，已保证文字永不倒置 */
  angle: number;
  text: string;
  fontSize: number;
  placement: DimensionTextPlacement;
  boxW: number;
  boxH: number;
}

export interface ProjectedDimension2D {
  id: string;
  kind: DimensionItem['kind'];
  role?: DimensionRole;
  axis?: DimensionAxis;
  pending?: boolean;
  selected?: boolean;
  hovered?: boolean;
  color: string;
  badgeFill: string;
  badgeText: string;
  badgeBorder: string;
  lineWidth: number;
  segments: DimSegment2D[];
  terminators: DimTerminator2D[];
  label: DimLabel2D;
  dragHandle?: {
    midX: number;
    midY: number;
    d1x: number;
    d1y: number;
    d2x: number;
    d2y: number;
    /** 偏移量每增加 1 单位对应的屏幕像素位移 */
    screenPerUnitX: number;
    screenPerUnitY: number;
    /** 是否为自动轴偏移（true 时直接调 axisOffsets 倍率，false 时调世界距离） */
    isAutoAxis?: boolean;
  };
}

// ───────────────────────── 三维引线标注与零件编号（Callouts） ─────────────────────────

/** 引线标注视觉风格：现代图文卡片 / 经典工程折线肩线 / 简洁编号标签或球标 */
export type CalloutStylePreset = 'card' | 'leader' | 'balloon';

/** 引线标注锚定类型：零件表面特征点 / 自动零件编号中心 / 页面自由文字说明框 */
export type CalloutAnchorKind = 'point' | 'part' | 'note';

/** 批量标注文字内容来源：默认图层名称 / 物件名称 / BOM 规格编号 */
export type CalloutLabelSource = 'layer' | 'name' | 'code';

export interface CalloutStyleConfig {
  preset: CalloutStylePreset;
  /** 'auto' 跟随主题/图纸墨色，或十六进制颜色（如醒目红 #dc2626） */
  color: string;
  /** 主字号（CSS 像素，默认 12.5） */
  fontSize: number;
  /** 引线线宽（CSS 像素，默认 1.35） */
  lineWidth: number;
  /** 引线终端样式：箭头 / 圆点 */
  terminator: 'arrow' | 'dot';
}

export interface CalloutItem {
  id: string;
  kind: CalloutAnchorKind;
  /** 绑定的零件稳定树路径（如 "0/12"），用于保存场景视图页与工程文件恢复 */
  partPath?: string;
  /** 运行时零件 Object3D.id */
  partId?: number;
  /** 零件局部坐标系下的三维锚点（手动移开零件或爆炸时自动精准跟随） */
  localAnchor?: [number, number, number];
  /** 可选零件短编号（如 "A", "D", "A1"） */
  code?: string;
  /** 主标题 / 零件名称（如 "顶弧收口条"） */
  title: string;
  /** 可选多行产品细节说明（材质、工艺、五金规格等） */
  detail?: string;
  /** 单条样式覆盖；未设时走全局 CalloutStyleConfig.preset */
  style?: CalloutStylePreset;
  /** 单条颜色覆盖；'auto' 或未设时走全局 CalloutStyleConfig.color */
  color?: string;
  /**
   * 文本框相对三维锚点投影位置的屏幕像素偏移 [dx, dy]（按参考视口短边归一化缩放）；
   * 当 kind === 'note'（无引线页面备注）时，为视口归一化坐标 [nx, ny] (0..1)。
   */
  offset2d: [number, number];
  /** 创建/调整该偏移时的视口参考短边像素（保证导出高清图与 A4/A3 PDF 时排版比例 1:1 一致） */
  refSpan?: number;
  /** 是否绘制指向零件的引线（如仅贴近零件标字母 A~L 时可设为 false） */
  showLeader: boolean;
  visible: boolean;
  /** 归属的场景视图页 ID；为空或 '*' 表示在所有视图中全局可见 */
  viewId?: string;
}

export interface CalloutLeaderSegment2D {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
}

export interface ProjectedCallout2D {
  id: string;
  kind: CalloutAnchorKind;
  style: CalloutStylePreset;
  showLeader: boolean;
  pending?: boolean;
  selected?: boolean;
  hovered?: boolean;
  color: string;
  bgFill: string;
  borderColor: string;
  textColor: string;
  subTextColor: string;
  codeBg: string;
  codeFg: string;
  lineWidth: number;
  fontSize: number;
  detailFontSize: number;
  /** 三维锚点在当前视口的 2D 投影（note 模式为 null） */
  anchor2d: [number, number] | null;
  terminator?: {
    x: number;
    y: number;
    dx: number;
    dy: number;
    kind: 'arrow' | 'dot';
    size: number;
  };
  segments: CalloutLeaderSegment2D[];
  box: {
    cx: number;
    cy: number;
    w: number;
    h: number;
    radius: number;
  };
  code?: string;
  titleLines: string[];
  detailLines: string[];
}

export interface ViewerEventMap {
  /** 选中对象变化（主选中项），null 表示取消选中 */
  selection: number | null;
  /** 多选对象列表变化（空数组表示未选中） */
  selections: number[];
  /** 手动爆炸与移动状态变化 */
  manualExplode: ManualExplodeState;
  /** 用户通过三轴手柄完成一次零件手动移动（供外部压入撤销/重做历史栈） */
  manualTransformCommit: {
    before: Record<string, [number, number, number]>;
    after: Record<string, [number, number, number]>;
  };
  /** 引线标注与零件编号列表变化 */
  callouts: CalloutItem[];
  /** 当前选中的引线标注 id */
  calloutSelected: string | null;
  /** 是否正在交互式拉出新引线标注 */
  calloutPending: boolean;
  /** 用户新建完成或双击某条引线标注，请求弹出/聚焦文字编辑框 */
  calloutEditRequest: string;
  /** 模型结构或可见性变化（模型树需要刷新） */
  tree: null;
  /** 模型加载或清空 */
  model: ModelInfo | null;
  /** 爆炸系数变化（动画过程中会连续触发） */
  explode: number;
  /** 测量结果列表变化 */
  measure: Measurement[];
  /** 当前测量已点了几个点 */
  measurePending: number;
  /** 尺寸标注列表变化（含自动长宽高与手动标注） */
  dimensions: DimensionItem[];
  /** 手动尺寸标注已选点数（0 / 1 / 2） */
  dimensionPending: number;
  /** 当前选中的尺寸标注 id */
  dimensionSelected: string | null;
  /** 自动长宽高配置变化（例如拖动尺寸线改变了偏移） */
  dimensionAuto: DimensionAutoConfig;
  /** 某个对象的材质被修改（UI 刷新材质编辑器） */
  material: number;
  /** 光线追踪累计采样数 */
  renderSamples: number;
  /** 渲染模式变化 */
  renderMode: RenderMode;
  /** 零件平铺系数变化（0 = 装配状态，1 = 完全平铺；动画过程中会连续触发） */
  tile: number;
  /** 零件清单需要重新获取（例如改了材质） */
  parts: null;
  /** 相机动了（拖动、缩放、切换视图、动画过程中每帧触发） */
  camera: null;
  /** 投影方式变化 */
  projection: Projection;
  /** 二维图纸旋转锁定变化 */
  drawing2dLock: boolean;
  /** 装配动画状态变化 */
  assembly: AssemblyState;
  /** 模型自带动画状态变化 */
  modelAnimation: ModelAnimationState;
  /** 激活的 glTF 材质变体下标（null = 默认材质） */
  materialVariant: number | null;
}

/** 相机状态（画面同步用）：世界坐标下的相机位置和观察目标 */
export interface CameraState {
  position: [number, number, number];
  target: [number, number, number];
  projection: Projection;
  /** 正交相机的缩放和画面高度 */
  zoom?: number;
  orthoHeight?: number;
}

// ───────────────────────── 材质与渲染 ─────────────────────────

export type MaterialCategory = 'metal' | 'plastic' | 'glass' | 'paint' | 'wood' | 'other' | 'custom' | 'library';

/** 指向材质库里的一张贴图（不保存图片本身，用到时再读） */
export interface MaterialTextureRef {
  /** 材质库 id */
  library: string;
  /** 库内相对路径；压缩包内的文件写成「包路径!/包内路径」 */
  path: string;
}

export type MaterialTextureSlot = 'color' | 'normal' | 'roughness' | 'metalness' | 'ao' | 'opacity' | 'emissive';

/** 读取贴图：由 UI 提供（网页 / 桌面版读取文件的方式不同） */
export type TextureResolver = (ref: MaterialTextureRef) => Promise<Blob | null>;
export type WoodPattern =
  | 'wood'
  | 'wood-oak'
  | 'wood-walnut'
  | 'wood-cherry'
  | 'wood-maple'
  | 'wood-ash'
  | 'wood-pine'
  | 'wood-teak'
  | 'wood-mahogany'
  | 'wood-ebony'
  | 'wood-smoked-oak'
  | 'wood-plywood'
  | 'wood-bamboo';
export type MaterialPattern = 'none' | 'brushed' | 'carbon' | WoodPattern;

/** 可序列化的材质定义（材质库、导入导出都用它） */
export interface MaterialDef {
  id: string;
  /** 内置材质的 i18n key */
  nameKey?: string;
  /** 自定义材质的名字 */
  name?: string;
  category: MaterialCategory;
  /** sRGB 十六进制颜色 */
  color: string;
  metalness: number;
  roughness: number;
  clearcoat?: number;
  clearcoatRoughness?: number;
  /** 透射（玻璃），0..1 */
  transmission?: number;
  ior?: number;
  /** 透射材质的厚度（相对模型尺寸的比例） */
  thickness?: number;
  opacity?: number;
  sheen?: number;
  sheenColor?: string;
  iridescence?: number;
  emissive?: string;
  emissiveIntensity?: number;
  pattern?: MaterialPattern;
  /** 引用的贴图（来自材质库） */
  textures?: Partial<Record<MaterialTextureSlot, MaterialTextureRef>>;
  /** 贴图缩放：越大纹理越大（1 = 默认） */
  textureScale?: number;
  /** 来自哪个材质库、哪个文件；approximate 表示参数是推测的（例如 KeyShot 材质包） */
  source?: { library: string; path: string; format: 'mtl' | 'mtlx' | 'pbr' | 'kmp' | 'skm'; approximate?: boolean };
}

export type EnvironmentPreset = 'neutral' | 'studio' | 'outdoor' | 'dark' | 'sunset';

export interface RenderSettings {
  environment: EnvironmentPreset | 'custom';
  /** 环境光强度倍数 */
  environmentIntensity: number;
  /** 环境旋转（度） */
  environmentRotation: number;
  /** 背景：跟随界面主题（透明）/ 显示环境 / 纯色 */
  background: 'theme' | 'environment' | 'color';
  backgroundColor: string;
  groundShadow: boolean;
  /** 跟随相机的补光 */
  headlight: boolean;
  toneMapping: 'neutral' | 'aces' | 'agx';
  exposure: number;
}

export type RenderMode = 'raster' | 'pathtrace';

export interface RenderImageOptions {
  /** 相对当前画布的放大倍数 */
  scale: number;
  samples: number;
  signal?: AbortSignal;
  onProgress?: (ratio: number) => void;
}

// ───────────────────────── 装配动画 ─────────────────────────

/** 零件插入方式 */
export type AssemblyInsertMode = 'radial' | 'top' | 'front' | 'scale';

/** 模型旋转轴（世界坐标系：Y 轴水平旋转，X 轴俯仰，Z 轴翻滚） */
export type AssemblyRotationAxis = 'y' | 'x' | 'z';

export interface AssemblyConfig {
  /** 按插入顺序排列的步骤：每个步骤包含一个或多个零件 id，同组内的零件同时出现 */
  steps: number[][];
  /** 每个步骤插入耗时（秒） */
  stepDuration: number;
  /** 全部插完后的停留时间（秒） */
  endHold: number;
  /** 零件插入方向 / 方式 */
  insertMode: AssemblyInsertMode;
  /** 插入飞入距离（相对模型包围球半径的倍数） */
  insertDistance: number;
  /** 播放时是否旋转模型 */
  rotate: boolean;
  /** 旋转轴 */
  rotationAxis: AssemblyRotationAxis;
  /** 整段动画累计旋转角度（度） */
  rotationDegrees: number;
  /** 旋转方向（1 正向，-1 反向） */
  rotationDirection: 1 | -1;
}

export interface AssemblyPartMeta {
  id: number;
  name: string;
  nameKey?: string;
  /** 从模型属性中读取到的默认说明（如果有） */
  description: string;
  /** 所属直接父组件名称（位于根节点下时为空） */
  assemblyName: string;
  /** 零件包围盒中心在世界 Y 轴的高度（用于从下到上排序） */
  centerY: number;
  /** 零件中心到模型中心的距离（用于由内向外排序） */
  radialDist: number;
}

export interface AssemblyState {
  /** 动画是否处于激活状态（正在播放或停留在某一帧） */
  active: boolean;
  playing: boolean;
  loop: boolean;
  /** 播放倍速（0.25..4，默认 1） */
  speed: number;
  /** 当前播放时间（秒） */
  time: number;
  /** 总时长（秒） */
  duration: number;
  /** 归一化进度 0..1 */
  progress: number;
  /** 当前正在插入的步骤索引（0..S-1），未激活或结尾完成态时为 -1 */
  stepIndex: number;
  /** 当前正在同时插入的零件 id 列表 */
  activePartIds: number[];
  /** 当前步骤首个零件 id（兼容快速索引） */
  activePartId: number | null;
  /** 已插入完成的步骤数 */
  insertedCount: number;
  /** 总步骤数（每组计 1 步） */
  totalSteps: number;
  /** 参与动画的总零件数 */
  totalParts: number;
  /** 是否进入结尾完成态 */
  completed: boolean;
}

export interface ScreenAnchor {
  /** 归一化视口坐标 0..1（左上角为 0,0） */
  x: number;
  y: number;
  visible: boolean;
}
