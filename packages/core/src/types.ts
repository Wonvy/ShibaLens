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
  | 'axisZ';

export type StandardView = 'front' | 'back' | 'left' | 'right' | 'top' | 'bottom' | 'iso';
export type Projection = 'perspective' | 'orthographic';
export type UpAxis = 'Y' | 'Z';
export type LengthUnit = 'mm' | 'cm' | 'm' | 'inch' | 'unknown';
export type ClipAxis = 'x' | 'y' | 'z';

/** 导出 HTML/GLB 时的模型压缩质量档位 */
export type ExportQuality = 'compact' | 'balanced' | 'high';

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
  /** 平面图纸（由 Viewer 检测）：默认俯视 + 正交 */
  flat?: boolean;
  /** 多布局名称列表 */
  layouts?: string[];
  /** 当前激活的布局名 */
  activeLayout?: string;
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
  /** 线段数（图纸） */
  segments: number;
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

export interface ViewerEventMap {
  /** 选中对象变化，null 表示取消选中 */
  selection: number | null;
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
