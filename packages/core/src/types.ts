/** 显示模式 */
export type DisplayMode =
  | 'shaded' //       着色
  | 'shadedEdges' //  着色 + 边线
  | 'wireframe' //    三角网格线框
  | 'hiddenLine' //   消隐线（只看可见边）
  | 'xray'; //        透视（半透明）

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
}

export interface TreeNode {
  id: number;
  /** 原始名称，可能为空 */
  name: string;
  /** 名称为空时，UI 可以用这个 i18n key 显示占位名称 */
  nameKey?: string;
  kind: 'assembly' | 'part';
  visible: boolean;
  children: TreeNode[];
}

export interface ModelStats {
  parts: number;
  meshes: number;
  triangles: number;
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
  size: [number, number, number];
  materials: string[];
  properties: Record<string, string>;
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
}
