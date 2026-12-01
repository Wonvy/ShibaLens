import type {
  CameraState,
  DisplayMode,
  EnvironmentPreset,
  ExplodeMode,
  IllustrationSettings,
} from '../../../../packages/core/src/types';

export type AnnotationKind = 'note' | 'change' | 'approved';

/** 客户/设计师在三维模型表面留下的批注锚点（跟随对应零件爆炸位移） */
export interface PlayerAnnotation {
  id: string;
  title: string;
  body: string;
  kind: AnnotationKind;
  /** 绑定到 meshes[partIndex]，配合 localPos 实现随爆炸图实时移动 */
  partIndex?: number;
  localPos?: [number, number, number];
  worldPos: [number, number, number];
  partName?: string;
  /** 框选区域在视口里的归一化坐标 [x, y, w, h]（0..1） */
  box?: [number, number, number, number];
  /** 框选部位自动截取的局部缩略图（JPEG data URL） */
  thumbnail?: string;
  camera: CameraState;
  explode: number;
  displayMode: DisplayMode;
}

/** 设计师已保存的视角书签（导出后可用于客户分步导览） */
export interface PlayerBookmark {
  id: string;
  name: string;
  camera: CameraState;
  explode?: number;
  displayMode?: DisplayMode;
}

/** 导出给客户的展示页面开放哪些功能 */
export interface PlayerFeatures {
  explode?: boolean;
  viewCube?: boolean;
  screenshot?: boolean;
  annotations?: boolean;
  partsList?: boolean;
  guide?: boolean;
}

/** 写进单文件 HTML `#sl-config` 的配置 */
export interface PlayerConfig {
  name: string;
  subtitle?: string;
  lang: string;
  labels: Record<PlayerLabel, string>;
  camera?: CameraState;
  axesQuaternion?: [number, number, number, number];
  displayMode?: DisplayMode;
  illustration?: IllustrationSettings;
  theme?: 'light' | 'dark';
  environment?: EnvironmentPreset;
  environmentIntensity?: number;
  explodeMode?: ExplodeMode;
  initialExplode?: number;
  features?: PlayerFeatures;
  bookmarks?: PlayerBookmark[];
  annotations?: PlayerAnnotation[];
  generator?: string;
}

export type PlayerLabel =
  | 'loading'
  | 'decompressing'
  | 'failed'
  | 'hint'
  | 'hintTouch'
  | 'iso'
  | 'front'
  | 'top'
  | 'right'
  | 'fit'
  | 'edges'
  | 'fullscreen'
  | 'madeWith'
  | 'perspective'
  | 'orthographic'
  | 'vcFront'
  | 'vcBack'
  | 'vcLeft'
  | 'vcRight'
  | 'vcTop'
  | 'vcBottom'
  | 'vcHome'
  | 'explode'
  | 'explodePlay'
  | 'explodePause'
  | 'explodeReset'
  | 'explodeHierarchical'
  | 'explodeRadial'
  | 'explodeAxisX'
  | 'explodeAxisY'
  | 'explodeAxisZ'
  | 'style'
  | 'modeShaded'
  | 'modeShadedEdges'
  | 'modeIllustration'
  | 'modeHiddenLine'
  | 'modeXray'
  | 'modeWireframe'
  | 'screenshot'
  | 'copyPng'
  | 'savePng'
  | 'includePins'
  | 'copied'
  | 'copyFallback'
  | 'annotations'
  | 'addPin'
  | 'pinHint'
  | 'pinTitle'
  | 'pinTitlePh'
  | 'pinBody'
  | 'pinBodyPh'
  | 'pinSave'
  | 'pinCancel'
  | 'pinDelete'
  | 'pinEmpty'
  | 'kindNote'
  | 'kindChange'
  | 'kindApproved'
  | 'exportReport'
  | 'exportReportBtn'
  | 'exportPdf'
  | 'exportHtml'
  | 'exportMd'
  | 'copyMd'
  | 'collapseDrawer'
  | 'reportExporting'
  | 'reportReady'
  | 'pdfOverview'
  | 'pdfPage'
  | 'pdfPart'
  | 'pdfExplode'
  | 'pdfNoPins'
  | 'tourPrev'
  | 'tourNext'
  | 'tourPlay'
  | 'tourPause'
  | 'tourStep'
  | 'parts'
  | 'partsSearch'
  | 'focusPart'
  | 'hidePart'
  | 'pinPart'
  | 'showAllHidden'
  | 'resetView'
  | 'guideTitle'
  | 'guideSkip'
  | 'guideNext'
  | 'guidePrev'
  | 'guideDone'
  | 'guideHelp'
  | 'guideStep1Title'
  | 'guideStep1Body'
  | 'guideStep1Touch'
  | 'guideStep2Title'
  | 'guideStep2Body'
  | 'guideStep3Title'
  | 'guideStep3Body'
  | 'guideStep4Title'
  | 'guideStep4Body';
