import * as THREE from 'three';
import { circleFrom3, type MeasureAnchor, type SnapPoint } from './measure';
import type {
  DimLabel2D,
  DimSegment2D,
  DimTerminator2D,
  DimensionAutoConfig,
  DimensionAxis,
  DimensionFormatter,
  DimensionItem,
  DimensionPreset,
  DimensionRole,
  DimensionStyle,
  DimensionTextPlacement,
  DimensionTool,
  ProjectedDimension2D,
} from './types';

/**
 * 专业尺寸标注核心引擎（ISO 129-1 / GB/T 4458.4 & 电商详情页规范）：
 *
 * - 默认自动生成可见模型（或选中零件）的长 / 宽 / 高外包围尺寸，随视角自适应选择
 *   外轮廓边，避免尺寸线穿过模型主体；正交视图（含四视图）自动隐去正对视线的退化轴。
 * - 支持手动两点自由标注、轴向投影标注（X/Y/Z 自动判别）、圆/弧直径与半径引线标注；
 *   手动标注锚定在零件局部坐标系，爆炸图或切换上方向时自动跟随。
 * - 统一输出屏幕 2D 投影图元（ProjectedDimension2D），供主视口 SVG、四视图辅助视口、
 *   高分辨率 PNG 导出（Canvas 2D）、矢量 SVG 与矢量 PDF 共用，保证所见即所得。
 */

const SVG_NS = 'http://www.w3.org/2000/svg';
export const DIM_FONT_FAMILY =
  "-apple-system, BlinkMacSystemFont, 'Segoe UI', 'PingFang SC', 'Hiragino Sans GB', 'Microsoft YaHei', sans-serif";

export const DIMENSION_PRESETS: Record<DimensionPreset, Partial<DimensionStyle>> = {
  engineering: {
    preset: 'engineering',
    arrow: 'arrow',
    textPlacement: 'inline',
    color: 'auto',
    lineWidth: 1.25,
    fontSize: 12.5,
    extensionStyle: 'solid',
  },
  minimal: {
    preset: 'minimal',
    arrow: 'open',
    textPlacement: 'inline',
    color: 'auto',
    lineWidth: 1.15,
    fontSize: 12.5,
    extensionStyle: 'dashed',
  },
  architectural: {
    preset: 'architectural',
    arrow: 'tick',
    textPlacement: 'above',
    color: 'auto',
    lineWidth: 1.25,
    fontSize: 12,
    extensionStyle: 'solid',
  },
  accent: {
    preset: 'accent',
    arrow: 'arrow',
    textPlacement: 'badge',
    color: 'auto',
    lineWidth: 1.35,
    fontSize: 12,
    extensionStyle: 'dashed',
  },
};

export const DEFAULT_DIMENSION_STYLE: DimensionStyle = {
  preset: 'engineering',
  arrow: 'arrow',
  textPlacement: 'inline',
  color: 'auto',
  lineWidth: 1.25,
  fontSize: 12.5,
  offsetScale: 1,
  displayUnit: 'auto',
  decimals: -1,
  showUnit: true,
  showAxisPrefix: true,
  extensionStyle: 'solid',
};

export const DEFAULT_DIMENSION_AUTO: DimensionAutoConfig = {
  enabled: true,
  scope: 'model',
  showLength: true,
  showWidth: true,
  showHeight: true,
  axisOffsets: { x: 1, y: 1, z: 1 },
};

const DEFAULT_FORMATTER: DimensionFormatter = {
  value: (raw, style) => {
    const d = style.decimals >= 0 ? style.decimals : Math.abs(raw) >= 100 ? 0 : Math.abs(raw) >= 10 ? 1 : 2;
    return Number(raw.toFixed(d)).toString();
  },
  rolePrefix: (role) => (role === 'length' ? 'L' : role === 'width' ? 'W' : 'H'),
};

const AXIS_UNIT: Record<DimensionAxis, THREE.Vector3> = {
  x: new THREE.Vector3(1, 0, 0),
  y: new THREE.Vector3(0, 1, 0),
  z: new THREE.Vector3(0, 0, 1),
};

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function worldOf(a: MeasureAnchor, out = new THREE.Vector3()): THREE.Vector3 {
  return out.copy(a.local).applyMatrix4(a.object.matrixWorld);
}

/** 估算标注文字在屏幕上的像素宽高（兼顾中英文与等宽数字） */
export function estimateTextMetrics(text: string, fontSize: number, placement: DimensionTextPlacement): { w: number; h: number } {
  let units = 0;
  for (const ch of text) {
    const cp = ch.codePointAt(0) ?? 0;
    if (cp > 0x2e80) units += 1.04;
    else if (ch === ' ' || ch === '.' || ch === ',' || ch === 'i' || ch === 'l') units += 0.36;
    else if (ch === 'm' || ch === 'w' || ch === 'M' || ch === 'W' || ch === 'Ø') units += 0.82;
    else units += 0.6;
  }
  const padX = placement === 'badge' ? 14 : 10;
  const padY = placement === 'badge' ? 7 : 3;
  return {
    w: Math.max(fontSize * 1.8, Math.ceil(units * fontSize + padX)),
    h: Math.ceil(fontSize * 1.25 + padY),
  };
}

function hexLuminance(hex: string): number {
  const m = /^#([0-9a-f]{6})$/i.exec(hex.trim());
  if (!m) return 0.2;
  const n = parseInt(m[1], 16);
  const r = ((n >> 16) & 255) / 255;
  const g = ((n >> 8) & 255) / 255;
  const b = (n & 255) / 255;
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

export interface DimensionColorContext {
  lightBackground: boolean;
  paper?: boolean;
  accentColor?: string;
}

export function resolveDimensionColors(
  style: DimensionStyle,
  ctx: DimensionColorContext,
): { color: string; badgeFill: string; badgeText: string; badgeBorder: string } {
  const light = ctx.paper ? true : ctx.lightBackground;
  let color = style.color;
  if (!color || color === 'auto') {
    if (style.preset === 'accent') {
      color = ctx.paper ? '#0d6efd' : ctx.accentColor || (light ? '#0d7cff' : '#4da3ff');
    } else if (style.preset === 'architectural') {
      color = light ? '#2c2723' : '#e8dfd5';
    } else if (style.preset === 'minimal') {
      color = light ? '#343a46' : '#d8dfec';
    } else {
      color = light ? '#1a1f29' : '#e8edf7';
    }
  }

  if (style.preset === 'accent' || style.textPlacement === 'badge') {
    const lum = hexLuminance(color);
    if (style.preset === 'accent') {
      return {
        color,
        badgeFill: color,
        badgeText: lum > 0.56 ? '#0d121d' : '#ffffff',
        badgeBorder: color,
      };
    }
    return {
      color,
      badgeFill: light ? 'rgba(255, 255, 255, 0.94)' : 'rgba(24, 28, 36, 0.92)',
      badgeText: color,
      badgeBorder: color,
    };
  }

  return {
    color,
    badgeFill: light ? '#ffffff' : '#1b1f27',
    badgeText: color,
    badgeBorder: color,
  };
}

/** 投影世界坐标到视口 CSS 像素；透视相机背面点返回 null */
export function projectWorldPoint(
  p: THREE.Vector3,
  vpElements: readonly number[],
  width: number,
  height: number,
  isPerspective: boolean,
): [number, number] | null {
  const x = p.x,
    y = p.y,
    z = p.z;
  const cw = vpElements[3] * x + vpElements[7] * y + vpElements[11] * z + vpElements[15];
  if (!Number.isFinite(cw) || (isPerspective ? cw <= 1e-6 : Math.abs(cw) < 1e-12)) return null;
  const sx = (((vpElements[0] * x + vpElements[4] * y + vpElements[8] * z + vpElements[12]) / cw + 1) * 0.5) * width;
  const sy = ((1 - (vpElements[1] * x + vpElements[5] * y + vpElements[9] * z + vpElements[13]) / cw) * 0.5) * height;
  return Number.isFinite(sx) && Number.isFinite(sy) ? [sx, sy] : null;
}

/** 从相机计算指向相机的单位视线方向 */
export function cameraViewDirection(camera: THREE.Camera, targetCenter: THREE.Vector3): THREE.Vector3 {
  if ((camera as THREE.OrthographicCamera).isOrthographicCamera) {
    return new THREE.Vector3(0, 0, 1).applyQuaternion(camera.quaternion).normalize();
  }
  const d = camera.position.clone().sub(targetCenter);
  return d.lengthSq() > 1e-12 ? d.normalize() : new THREE.Vector3(0, 0, 1);
}

/** 保证标注文字角度在 (-π/2, π/2] 之间，永不倒置；竖直尺寸按国标自下而上读（-90°） */
export function uprightTextAngle(ux: number, uy: number): number {
  let angle = Math.atan2(uy, ux);
  if (angle > Math.PI / 2 - 0.02) angle -= Math.PI;
  else if (angle < -Math.PI / 2 - 0.02) angle += Math.PI;
  return angle;
}

/** 构造一条专业线性尺寸线的 2D 图元（含尺寸界线间隙/超出、打断尺寸线、短尺寸外置箭头） */
export function buildLinearDimension2D(params: {
  id: string;
  kind: DimensionItem['kind'];
  role?: DimensionRole;
  axis?: DimensionAxis;
  p1: [number, number];
  p2: [number, number];
  d1: [number, number];
  d2: [number, number];
  text: string;
  style: DimensionStyle;
  colors: { color: string; badgeFill: string; badgeText: string; badgeBorder: string };
  scale?: number;
  pending?: boolean;
  selected?: boolean;
  hovered?: boolean;
  dragHandle?: ProjectedDimension2D['dragHandle'];
}): ProjectedDimension2D | null {
  const { id, kind, role, axis, p1, p2, d1, d2, text, style, colors, pending, selected, hovered, dragHandle } = params;
  const s = params.scale ?? 1;
  const vx = d2[0] - d1[0];
  const vy = d2[1] - d1[1];
  const span = Math.hypot(vx, vy);
  if (!Number.isFinite(span) || span < 2) return null;

  const ux = vx / span;
  const uy = vy / span;
  const fontSize = Math.max(9.5, style.fontSize * s);
  const lineWidth = Math.max(0.8, style.lineWidth * s);
  const arrowSize =
    style.arrow === 'tick'
      ? Math.max(6, fontSize * 0.62)
      : style.arrow === 'dot'
        ? Math.max(2.6, lineWidth * 2.1)
        : Math.max(8, fontSize * 0.78);

  const segments: DimSegment2D[] = [];
  const terminators: DimTerminator2D[] = [];
  const extDashed = style.extensionStyle === 'dashed';

  // 1. 两侧尺寸界线（延伸线）：起点留出清晰间隙，越过尺寸线适当超出
  const overshoot = (style.arrow === 'tick' ? 7 : 5.5) * s;
  for (const [P, D] of [
    [p1, d1],
    [p2, d2],
  ] as const) {
    const ex = D[0] - P[0];
    const ey = D[1] - P[1];
    const eLen = Math.hypot(ex, ey);
    if (eLen > 1.5) {
      const eux = ex / eLen;
      const euy = ey / eLen;
      const gap = Math.min(5 * s, eLen * 0.28);
      segments.push({
        x1: P[0] + eux * gap,
        y1: P[1] + euy * gap,
        x2: D[0] + eux * overshoot,
        y2: D[1] + euy * overshoot,
        kind: 'extension',
        dashed: extDashed,
      });
    }
  }

  // 文字朝向与「尺寸线上方」法向（N_above 始终指向文字头顶方向）
  const angle = uprightTextAngle(ux, uy);
  const txDir = Math.cos(angle);
  const tyDir = Math.sin(angle);
  const nAboveX = Math.sin(angle);
  const nAboveY = -Math.cos(angle);
  // 建筑斜线样式的尺寸线两端按惯例各微微探出一点
  const tickExtend = style.arrow === 'tick' ? 3.5 * s : 0;
  // 实心箭头把尺寸线端点内缩 2px，避免圆头线帽顶出尖端
  const arrowInset = style.arrow === 'arrow' ? Math.min(2.2 * s, span * 0.12) : 0;

  const metrics = estimateTextMetrics(text, fontSize, style.textPlacement);
  const midX = (d1[0] + d2[0]) * 0.5;
  const midY = (d1[1] + d2[1]) * 0.5;

  const minInsideArrows = (style.arrow === 'tick' || style.arrow === 'dot' ? 14 : arrowSize * 2.5 + 8) * s;
  const minInsideInline = metrics.w + arrowSize * 2.4 + 10 * s;

  let labelX = midX;
  let labelY = midY;
  let effectivePlacement: DimensionTextPlacement = style.textPlacement;

  if (span >= minInsideArrows) {
    // 标准尺寸：箭头在界线内侧，指向两端尺寸界线
    terminators.push(
      { x: d1[0], y: d1[1], dx: -ux, dy: -uy, style: style.arrow, size: arrowSize },
      { x: d2[0], y: d2[1], dx: ux, dy: uy, style: style.arrow, size: arrowSize },
    );
    const s1x = d1[0] + ux * (arrowInset - tickExtend);
    const s1y = d1[1] + uy * (arrowInset - tickExtend);
    const s2x = d2[0] - ux * (arrowInset - tickExtend);
    const s2y = d2[1] - uy * (arrowInset - tickExtend);

    if (style.textPlacement === 'inline' && span >= minInsideInline) {
      // 居中打断尺寸线：左右两段干净让出文字呼吸空间
      const halfGap = metrics.w * 0.5 + 3 * s;
      const g1x = midX - ux * halfGap;
      const g1y = midY - uy * halfGap;
      const g2x = midX + ux * halfGap;
      const g2y = midY + uy * halfGap;
      if ((g1x - s1x) * ux + (g1y - s1y) * uy > 2) {
        segments.push({ x1: s1x, y1: s1y, x2: g1x, y2: g1y, kind: 'dimension' });
      }
      if ((s2x - g2x) * ux + (s2y - g2y) * uy > 2) {
        segments.push({ x1: g2x, y1: g2y, x2: s2x, y2: s2y, kind: 'dimension' });
      }
      labelX = midX;
      labelY = midY;
    } else if (style.textPlacement === 'badge' && span >= metrics.w + arrowSize * 2.2 + 6 * s) {
      segments.push({ x1: s1x, y1: s1y, x2: s2x, y2: s2y, kind: 'dimension' });
      labelX = midX;
      labelY = midY;
    } else {
      // 线上方标注，或内嵌文字放不下时优雅抬升到尺寸线上方
      segments.push({ x1: s1x, y1: s1y, x2: s2x, y2: s2y, kind: 'dimension' });
      const lift = style.textPlacement === 'badge' ? metrics.h * 0.58 + 5 * s : fontSize * 0.68 + 4 * s;
      labelX = midX + nAboveX * lift;
      labelY = midY + nAboveY * lift;
      if (style.textPlacement === 'inline') effectivePlacement = 'above';
    }
  } else {
    // 狭窄短尺寸：箭头自动外置向内指 + 外部引出短尾线 + 清晰外置文字
    terminators.push(
      { x: d1[0], y: d1[1], dx: ux, dy: uy, style: style.arrow, size: arrowSize },
      { x: d2[0], y: d2[1], dx: -ux, dy: -uy, style: style.arrow, size: arrowSize },
    );
    const tail = arrowSize + 10 * s;
    segments.push(
      { x1: d1[0] - ux * tail, y1: d1[1] - uy * tail, x2: d1[0] - ux * arrowInset, y2: d1[1] - uy * arrowInset, kind: 'dimension' },
      { x1: d2[0] + ux * arrowInset, y1: d2[1] + uy * arrowInset, x2: d2[0] + ux * tail, y2: d2[1] + uy * tail, kind: 'dimension' },
    );
    if (span > 2.5) {
      segments.push({ x1: d1[0], y1: d1[1], x2: d2[0], y2: d2[1], kind: 'dimension' });
    }
    // 沿阅读正向放在右侧外部或线上方，避免撞上外部箭头
    const lift = metrics.h * 0.55 + 6 * s;
    labelX = midX + nAboveX * lift + txDir * 0;
    labelY = midY + nAboveY * lift + tyDir * 0;
    if (style.textPlacement === 'inline') effectivePlacement = 'above';
  }

  const label: DimLabel2D = {
    x: labelX,
    y: labelY,
    angle,
    text,
    fontSize,
    placement: effectivePlacement,
    boxW: metrics.w,
    boxH: metrics.h,
  };

  return {
    id,
    kind,
    role,
    axis,
    pending,
    selected,
    hovered,
    color: colors.color,
    badgeFill: colors.badgeFill,
    badgeText: colors.badgeText,
    badgeBorder: colors.badgeBorder,
    lineWidth,
    segments,
    terminators,
    label,
    dragHandle,
  };
}

/** 构造专业半径 / 直径引线标注（中心十字 + 径向箭头 + 水平折线肩线） */
export function buildRadialDimension2D(params: {
  id: string;
  kind: 'diameter' | 'radius';
  center2d: [number, number];
  edge2d: [number, number];
  oppEdge2d?: [number, number];
  knee2d: [number, number];
  text: string;
  style: DimensionStyle;
  colors: { color: string; badgeFill: string; badgeText: string; badgeBorder: string };
  scale?: number;
  selected?: boolean;
  hovered?: boolean;
  dragHandle?: ProjectedDimension2D['dragHandle'];
}): ProjectedDimension2D | null {
  const { id, kind, center2d, edge2d, oppEdge2d, knee2d, text, style, colors, selected, hovered, dragHandle } = params;
  const s = params.scale ?? 1;
  const fontSize = Math.max(9.5, style.fontSize * s);
  const lineWidth = Math.max(0.8, style.lineWidth * s);
  const arrowSize =
    style.arrow === 'tick'
      ? Math.max(6, fontSize * 0.62)
      : style.arrow === 'dot'
        ? Math.max(2.6, lineWidth * 2.1)
        : Math.max(8, fontSize * 0.78);

  const rx = edge2d[0] - center2d[0];
  const ry = edge2d[1] - center2d[1];
  const rLen = Math.hypot(rx, ry);
  if (!Number.isFinite(rLen) || rLen < 3) return null;
  const rux = rx / rLen;
  const ruy = ry / rLen;

  const segments: DimSegment2D[] = [];
  const terminators: DimTerminator2D[] = [];

  // 圆心十字中心线标记
  const cross = 4.5 * s;
  segments.push(
    { x1: center2d[0] - cross, y1: center2d[1], x2: center2d[0] + cross, y2: center2d[1], kind: 'centermark' },
    { x1: center2d[0], y1: center2d[1] - cross, x2: center2d[0], y2: center2d[1] + cross, kind: 'centermark' },
  );

  // 径向箭头与主线
  const startPt = kind === 'diameter' && oppEdge2d ? oppEdge2d : center2d;
  const inset = style.arrow === 'arrow' ? Math.min(2 * s, rLen * 0.18) : 0;
  segments.push({
    x1: kind === 'diameter' && oppEdge2d ? oppEdge2d[0] + rux * inset : center2d[0],
    y1: kind === 'diameter' && oppEdge2d ? oppEdge2d[1] + ruy * inset : center2d[1],
    x2: edge2d[0] - rux * inset,
    y2: edge2d[1] - ruy * inset,
    kind: 'dimension',
  });
  terminators.push({ x: edge2d[0], y: edge2d[1], dx: rux, dy: ruy, style: style.arrow, size: arrowSize });
  if (kind === 'diameter' && oppEdge2d) {
    terminators.push({ x: oppEdge2d[0], y: oppEdge2d[1], dx: -rux, dy: -ruy, style: style.arrow, size: arrowSize });
  }

  // 外延引线 + 水平折线肩线
  segments.push({ x1: edge2d[0], y1: edge2d[1], x2: knee2d[0], y2: knee2d[1], kind: 'leader' });
  const goRight = knee2d[0] >= startPt[0];
  const dirSign = goRight ? 1 : -1;
  const metrics = estimateTextMetrics(text, fontSize, style.textPlacement);
  const shoulder = Math.max(metrics.w + 10 * s, 28 * s);
  const endX = knee2d[0] + dirSign * shoulder;
  const endY = knee2d[1];
  segments.push({ x1: knee2d[0], y1: knee2d[1], x2: endX, y2: endY, kind: 'leader' });

  const labelX = (knee2d[0] + endX) * 0.5;
  const labelY = style.textPlacement === 'badge' ? endY : endY - fontSize * 0.68 - 3 * s;

  return {
    id,
    kind,
    selected,
    hovered,
    color: colors.color,
    badgeFill: colors.badgeFill,
    badgeText: colors.badgeText,
    badgeBorder: colors.badgeBorder,
    lineWidth,
    segments,
    terminators,
    label: {
      x: labelX,
      y: labelY,
      angle: 0,
      text,
      fontSize,
      placement: style.textPlacement === 'inline' ? 'above' : style.textPlacement,
      boxW: metrics.w,
      boxH: metrics.h,
    },
    dragHandle,
  };
}

/** 根据模型世界包围盒，为当前视角智能选出不遮挡模型主体的自动长/宽/高尺寸线 */
export function computeAutoBoxDimensions(params: {
  box: THREE.Box3;
  camera: THREE.Camera;
  width: number;
  height: number;
  style: DimensionStyle;
  auto: DimensionAutoConfig;
  formatter: DimensionFormatter;
  colors: { color: string; badgeFill: string; badgeText: string; badgeBorder: string };
  selectedId?: string | null;
  hoveredId?: string | null;
  overrides?: Map<string, { label?: string; overrideText?: string; visible?: boolean }>;
}): ProjectedDimension2D[] {
  const { box, camera, width, height, style, auto, formatter, colors, selectedId, hoveredId, overrides } = params;
  if (!auto.enabled || box.isEmpty() || width < 8 || height < 8) return [];

  const size = box.getSize(new THREE.Vector3());
  const maxDim = Math.max(size.x, size.y, size.z);
  if (maxDim < 1e-7) return [];

  camera.updateMatrixWorld();
  const vp = new THREE.Matrix4().multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
  const vpE = vp.elements;
  const isPersp = (camera as THREE.PerspectiveCamera).isPerspectiveCamera === true;
  const proj = (v: THREE.Vector3) => projectWorldPoint(v, vpE, width, height, isPersp);

  const corners: THREE.Vector3[] = [];
  const screenCorners: [number, number][] = [];
  let minSX = Infinity,
    maxSX = -Infinity,
    minSY = Infinity,
    maxSY = -Infinity;
  let sumX = 0,
    sumY = 0;

  for (let i = 0; i < 8; i++) {
    const c = new THREE.Vector3(i & 1 ? box.max.x : box.min.x, i & 2 ? box.max.y : box.min.y, i & 4 ? box.max.z : box.min.z);
    corners.push(c);
    const sc = proj(c);
    if (!sc) return [];
    screenCorners.push(sc);
    if (sc[0] < minSX) minSX = sc[0];
    if (sc[0] > maxSX) maxSX = sc[0];
    if (sc[1] < minSY) minSY = sc[1];
    if (sc[1] > maxSY) maxSY = sc[1];
    sumX += sc[0];
    sumY += sc[1];
  }

  const cx2d = sumX / 8;
  const cy2d = sumY / 8;
  const diag2d = Math.hypot(maxSX - minSX, maxSY - minSY);
  if (diag2d < 12) return [];

  const boxCenter = box.getCenter(new THREE.Vector3());
  const viewDir = cameraViewDirection(camera, boxCenter);

  // 小视口（如四视图里的子格）自动略微收细字体和外偏距离，画面更匀称
  const smallViewScale = Math.min(width, height) < 420 ? clamp(Math.min(width, height) / 420, 0.78, 0.92) : 1;
  const baseOffsetPx = clamp(diag2d * 0.072, 20, 36) * style.offsetScale * smallViewScale;

  // 世界 Y 永远为高（Height）；水平 X 与 Z 中较长者为长（Length），另一侧为宽（Width）
  const roleOfAxis: Record<DimensionAxis, DimensionRole> = {
    y: 'height',
    x: size.x >= size.z - 1e-6 ? 'length' : 'width',
    z: size.x >= size.z - 1e-6 ? 'width' : 'length',
  };

  const roleEnabled = (r: DimensionRole) =>
    r === 'length' ? auto.showLength : r === 'width' ? auto.showWidth : auto.showHeight;

  const out: ProjectedDimension2D[] = [];
  const otherAxes: Record<DimensionAxis, [DimensionAxis, DimensionAxis]> = {
    x: ['y', 'z'],
    y: ['x', 'z'],
    z: ['x', 'y'],
  };

  for (const axis of ['x', 'z', 'y'] as const) {
    const role = roleOfAxis[axis];
    const id = `auto-${role}`;
    const ov = overrides?.get(id);
    if (!roleEnabled(role) || ov?.visible === false) continue;
    if (size[axis] <= maxDim * 1e-4) continue;

    const axisDir = AXIS_UNIT[axis];
    // 视线几乎正对此轴时（如主视图下的 Z 深度），自动隐去避免退化重叠
    if (Math.abs(axisDir.dot(viewDir)) > 0.94) continue;

    const rawMult = auto.axisOffsets[axis] ?? 1;
    const flipped = rawMult < 0;
    const mag = clamp(Math.abs(rawMult), 0.25, 4.5);
    const targetOffsetPx = baseOffsetPx * mag;

    const [axB, axC] = otherAxes[axis];

    interface Candidate {
      sb: -1 | 1;
      sc: -1 | 1;
      normal: THREE.Vector3;
      p0: THREE.Vector3;
      p1: THREE.Vector3;
      P0: [number, number];
      P1: [number, number];
      D0: [number, number];
      D1: [number, number];
      vx: number;
      vy: number;
      screenPerUnitX: number;
      screenPerUnitY: number;
      score: number;
    }

    const candidates: Candidate[] = [];
    for (const sb of [-1, 1] as const) {
      for (const sc of [-1, 1] as const) {
        const p0 = new THREE.Vector3();
        const p1 = new THREE.Vector3();
        p0[axis] = box.min[axis];
        p1[axis] = box.max[axis];
        p0[axB] = p1[axB] = sb > 0 ? box.max[axB] : box.min[axB];
        p0[axC] = p1[axC] = sc > 0 ? box.max[axC] : box.min[axC];

        const P0 = proj(p0);
        const P1 = proj(p1);
        if (!P0 || !P1) continue;
        const edgeScreenLen = Math.hypot(P1[0] - P0[0], P1[1] - P0[1]);
        if (edgeScreenLen < 10) continue;

        const normals: THREE.Vector3[] = [
          AXIS_UNIT[axB].clone().multiplyScalar(sb),
          AXIS_UNIT[axC].clone().multiplyScalar(sc),
        ];

        for (const n of normals) {
          // 用小步长求屏幕像素 / 世界单位比例，避免透视畸变
          const stepW = maxDim * 0.05;
          const p0n = proj(p0.clone().addScaledVector(n, stepW));
          const p1n = proj(p1.clone().addScaledVector(n, stepW));
          if (!p0n || !p1n) continue;
          const ex0 = (p0n[0] - P0[0]) / stepW;
          const ey0 = (p0n[1] - P0[1]) / stepW;
          const ex1 = (p1n[0] - P1[0]) / stepW;
          const ey1 = (p1n[1] - P1[1]) / stepW;
          const avgEx = (ex0 + ex1) * 0.5;
          const avgEy = (ey0 + ey1) * 0.5;
          const screenPerWorld = Math.hypot(avgEx, avgEy);
          if (screenPerWorld < 1e-4) continue;

          const worldDist = targetOffsetPx / screenPerWorld;
          const d0W = p0.clone().addScaledVector(n, worldDist);
          const d1W = p1.clone().addScaledVector(n, worldDist);
          const D0 = proj(d0W);
          const D1 = proj(d1W);
          if (!D0 || !D1) continue;

          const dlx = D1[0] - D0[0];
          const dly = D1[1] - D0[1];
          const dlLen = Math.hypot(dlx, dly);
          if (dlLen < 8) continue;
          const ux = dlx / dlLen;
          const uy = dly / dlLen;

          const extVecX = (D0[0] - P0[0] + D1[0] - P1[0]) * 0.5;
          const extVecY = (D0[1] - P0[1] + D1[1] - P1[1]) * 0.5;
          const extLen = Math.hypot(extVecX, extVecY);
          if (extLen < 5) continue;

          // 垂直于尺寸线、朝向外侧的屏幕单位法向
          let vx = -uy;
          let vy = ux;
          if (vx * extVecX + vy * extVecY < 0) {
            vx = -vx;
            vy = -vy;
          }
          const extOrtho = Math.abs(vx * (extVecX / extLen) + vy * (extVecY / extLen));
          if (extOrtho < 0.18) continue;

          // 判断尺寸线及对应棱边是否位于整个包围盒投影轮廓的外侧
          let maxCornerV = -Infinity;
          for (const c2 of screenCorners) {
            const vProj = c2[0] * vx + c2[1] * vy;
            if (vProj > maxCornerV) maxCornerV = vProj;
          }
          const edgeMidX = (P0[0] + P1[0]) * 0.5;
          const edgeMidY = (P0[1] + P1[1]) * 0.5;
          const dimMidX = (D0[0] + D1[0]) * 0.5;
          const dimMidY = (D0[1] + D1[1]) * 0.5;
          const edgeV = edgeMidX * vx + edgeMidY * vy;
          const dimV = dimMidX * vx + dimMidY * vy;

          let score = 0;
          if (dimV >= maxCornerV + 2) score += 1200;
          else score -= 600 + (maxCornerV - dimV) * 14;

          const distFromHull = Math.max(0, maxCornerV - edgeV);
          score += Math.max(0, 420 - distFromHull * 12);
          score += extOrtho * 130;

          // 靠近相机一侧的棱边加分，避免从背面拉线
          const midW = p0.clone().add(p1).multiplyScalar(0.5);
          const frontness = midW.sub(boxCenter).dot(viewDir) / maxDim;
          score += frontness * 45;

          // 产品图工程与详情页审美惯例：屏幕水平尺寸放下方、屏幕竖直尺寸放右侧；三维斜视优先落地展开
          const verticalOnScreen = Math.abs(uy) > Math.abs(ux) * 1.15;
          if (axis !== 'y') {
            if (viewDir.y > -0.15 && p0.y <= box.min.y + maxDim * 1e-4) score += 150;
            if (viewDir.y > 0.15 && Math.abs(n.y) < 0.5) score += 95;
            if (verticalOnScreen) {
              if (dimMidX > cx2d) score += 70;
              else score += 15;
            } else if (dimMidY > cy2d) {
              score += 65;
            }
          } else {
            if (dimMidX > cx2d) score += 70;
            else score += 15;
          }

          // 尽量留在可见视口范围内（尤其是四视图紧凑子格，避免尺寸文字贴边裁切）
          const padX = Math.min(36, width * 0.08);
          const padY = Math.min(26, height * 0.08);
          if (
            D0[0] < padX ||
            D0[0] > width - padX ||
            D1[0] < padX ||
            D1[0] > width - padX ||
            D0[1] < padY ||
            D0[1] > height - padY ||
            D1[1] < padY ||
            D1[1] > height - padY
          ) {
            score -= 220;
          }

          candidates.push({
            sb,
            sc,
            normal: n,
            p0,
            p1,
            P0,
            P1,
            D0,
            D1,
            vx,
            vy,
            screenPerUnitX: (extVecX / mag),
            screenPerUnitY: (extVecY / mag),
            score,
          });
        }
      }
    }

    if (!candidates.length) continue;
    candidates.sort((a, b) => b.score - a.score);
    const primary = candidates[0];

    // 用户把尺寸线拖过模型翻转到另一侧时，切到对侧外轮廓棱边，避免界线横穿模型
    let chosen = primary;
    if (flipped) {
      const opp = candidates.find((c) => c.vx * primary.vx + c.vy * primary.vy < -0.35);
      if (opp) chosen = opp;
    }

    const formatted = formatter.value(size[axis], style);
    const customPrefix = ov?.label ?? auto.customLabels?.[role];
    const prefix = customPrefix !== undefined && customPrefix !== '' ? customPrefix : style.showAxisPrefix ? formatter.rolePrefix(role) : '';
    const text = ov?.overrideText?.trim() ? ov.overrideText.trim() : prefix ? `${prefix} ${formatted}` : formatted;

    const built = buildLinearDimension2D({
      id,
      kind: 'auto',
      role,
      axis,
      p1: chosen.P0,
      p2: chosen.P1,
      d1: chosen.D0,
      d2: chosen.D1,
      text,
      style,
      colors,
      scale: smallViewScale,
      selected: selectedId === id,
      hovered: hoveredId === id,
      dragHandle: {
        midX: (chosen.D0[0] + chosen.D1[0]) * 0.5,
        midY: (chosen.D0[1] + chosen.D1[1]) * 0.5,
        d1x: chosen.D0[0],
        d1y: chosen.D0[1],
        d2x: chosen.D1[0],
        d2y: chosen.D1[1],
        // 拖动基向量始终锚定主外侧方向，确保正负翻转平滑无跳变
        screenPerUnitX: primary.screenPerUnitX,
        screenPerUnitY: primary.screenPerUnitY,
        isAutoAxis: true,
      },
    });
    if (built) out.push(built);
  }

  return avoidLabelOverlap(out);
}

/** 轻量级标签防重叠：若两个相邻标注文字框互相遮挡，将后者沿垂直方向温和避让 */
export function avoidLabelOverlap(dims: ProjectedDimension2D[]): ProjectedDimension2D[] {
  const placed: { x1: number; y1: number; x2: number; y2: number }[] = [];
  for (const d of dims) {
    const l = d.label;
    const cos = Math.abs(Math.cos(l.angle));
    const sin = Math.abs(Math.sin(l.angle));
    const aabbW = l.boxW * cos + l.boxH * sin;
    const aabbH = l.boxW * sin + l.boxH * cos;
    const boxAt = (x: number, y: number) => ({
      x1: x - aabbW * 0.5,
      y1: y - aabbH * 0.5,
      x2: x + aabbW * 0.5,
      y2: y + aabbH * 0.5,
    });
    const hits = (b: { x1: number; y1: number; x2: number; y2: number }) =>
      placed.some((p) => !(b.x2 + 3 <= p.x1 || p.x2 + 3 <= b.x1 || b.y2 + 3 <= p.y1 || p.y2 + 3 <= b.y1));

    let cur = boxAt(l.x, l.y);
    if (hits(cur)) {
      const nx = Math.sin(l.angle);
      const ny = -Math.cos(l.angle);
      for (const step of [1, -1, 2, -2]) {
        const tx = l.x + nx * (l.boxH + 4) * step;
        const ty = l.y + ny * (l.boxH + 4) * step;
        const cand = boxAt(tx, ty);
        if (!hits(cand)) {
          l.x = tx;
          l.y = ty;
          cur = cand;
          break;
        }
      }
    }
    placed.push(cur);
  }
  return dims;
}

// ───────────────────────── SVG 渲染器（视口 & 四视图） ─────────────────────────

function svgEl(tag: string, attrs: Record<string, string | number>): SVGElement {
  const node = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, String(v));
  return node;
}

const f2 = (v: number) => (Math.round(v * 100) / 100).toString();

export function terminatorGeometry(t: DimTerminator2D):
  | { kind: 'polygon'; points: [number, number][] }
  | { kind: 'polyline'; points: [number, number][] }
  | { kind: 'line'; x1: number; y1: number; x2: number; y2: number }
  | { kind: 'circle'; cx: number; cy: number; r: number } {
  const { x, y, dx, dy, style, size } = t;
  const nx = -dy;
  const ny = dx;
  if (style === 'arrow') {
    const w = size * 0.27;
    const indent = size * 0.84;
    return {
      kind: 'polygon',
      points: [
        [x, y],
        [x - dx * size + nx * w, y - dy * size + ny * w],
        [x - dx * indent, y - dy * indent],
        [x - dx * size - nx * w, y - dy * size - ny * w],
      ],
    };
  }
  if (style === 'open') {
    const l = size * 0.85;
    const w = size * 0.34;
    return {
      kind: 'polyline',
      points: [
        [x - dx * l + nx * w, y - dy * l + ny * w],
        [x, y],
        [x - dx * l - nx * w, y - dy * l - ny * w],
      ],
    };
  }
  if (style === 'tick') {
    const half = size * 0.56;
    // 相对尺寸线旋转 45° 的标准建筑斜线
    const sx = (dx + nx) * Math.SQRT1_2 * half;
    const sy = (dy + ny) * Math.SQRT1_2 * half;
    return { kind: 'line', x1: x - sx, y1: y - sy, x2: x + sx, y2: y + sy };
  }
  return { kind: 'circle', cx: x, cy: y, r: Math.max(2.2, size) };
}

/** 把 ProjectedDimension2D 渲染到浏览器视口的 SVG 叠加层 */
export function renderDimensionsToSvg(svg: SVGSVGElement, dims: ProjectedDimension2D[], interactive = true): void {
  svg.replaceChildren();
  if (!dims.length) return;

  for (const d of dims) {
    const g = svgEl('g', {
      class: `sl-dim${d.pending ? ' pending' : ''}${d.selected ? ' selected' : ''}${d.hovered ? ' hovered' : ''}`,
      'data-dim-id': d.id,
    });
    if (d.pending) g.setAttribute('opacity', '0.78');

    const strokeColor = d.selected ? 'var(--vp-selection, #ff8a1f)' : d.color;

    // 悬停或选中时的柔和外轮廓光晕，方便确认当前正在拖动的尺寸线
    if (interactive && (d.hovered || d.selected)) {
      for (const seg of d.segments) {
        if (seg.kind !== 'dimension' && seg.kind !== 'leader') continue;
        g.appendChild(
          svgEl('line', {
            x1: f2(seg.x1),
            y1: f2(seg.y1),
            x2: f2(seg.x2),
            y2: f2(seg.y2),
            stroke: strokeColor,
            'stroke-width': f2(d.lineWidth + 5),
            'stroke-opacity': d.selected ? 0.24 : 0.16,
            'stroke-linecap': 'round',
          }),
        );
      }
    }

    for (const seg of d.segments) {
      const isExt = seg.kind === 'extension' || seg.kind === 'centermark';
      const attrs: Record<string, string | number> = {
        x1: f2(seg.x1),
        y1: f2(seg.y1),
        x2: f2(seg.x2),
        y2: f2(seg.y2),
        stroke: strokeColor,
        'stroke-width': f2(isExt ? Math.max(0.75, d.lineWidth * 0.78) : d.lineWidth),
        'stroke-linecap': 'round',
      };
      if (isExt) attrs['stroke-opacity'] = 0.76;
      if (seg.dashed) attrs['stroke-dasharray'] = '3.5 3';
      g.appendChild(svgEl('line', attrs));
    }

    for (const term of d.terminators) {
      const geom = terminatorGeometry(term);
      if (geom.kind === 'polygon') {
        g.appendChild(
          svgEl('polygon', {
            points: geom.points.map(([px, py]) => `${f2(px)},${f2(py)}`).join(' '),
            fill: strokeColor,
          }),
        );
      } else if (geom.kind === 'polyline') {
        g.appendChild(
          svgEl('polyline', {
            points: geom.points.map(([px, py]) => `${f2(px)},${f2(py)}`).join(' '),
            fill: 'none',
            stroke: strokeColor,
            'stroke-width': f2(d.lineWidth * 1.15),
            'stroke-linecap': 'round',
            'stroke-linejoin': 'round',
          }),
        );
      } else if (geom.kind === 'line') {
        g.appendChild(
          svgEl('line', {
            x1: f2(geom.x1),
            y1: f2(geom.y1),
            x2: f2(geom.x2),
            y2: f2(geom.y2),
            stroke: strokeColor,
            'stroke-width': f2(d.lineWidth * 1.85),
            'stroke-linecap': 'round',
          }),
        );
      } else {
        g.appendChild(svgEl('circle', { cx: f2(geom.cx), cy: f2(geom.cy), r: f2(geom.r), fill: strokeColor }));
      }
    }

    const l = d.label;
    const deg = (l.angle * 180) / Math.PI;
    const labelGroup = svgEl('g', {
      class: 'sl-dim-label',
      transform: Math.abs(deg) > 0.05 ? `translate(${f2(l.x)} ${f2(l.y)}) rotate(${f2(deg)})` : `translate(${f2(l.x)} ${f2(l.y)})`,
    });

    if (l.placement === 'badge') {
      const fill = d.selected ? 'var(--vp-selection, #ff8a1f)' : d.badgeFill;
      const border = d.selected ? 'var(--vp-selection, #ff8a1f)' : d.badgeBorder;
      labelGroup.appendChild(
        svgEl('rect', {
          x: f2(-l.boxW * 0.5),
          y: f2(-l.boxH * 0.5),
          width: f2(l.boxW),
          height: f2(l.boxH),
          rx: 5,
          fill,
          stroke: border,
          'stroke-width': 1,
        }),
      );
    }

    const txt = svgEl('text', {
      x: 0,
      y: 0,
      'text-anchor': 'middle',
      'dominant-baseline': 'central',
      fill: l.placement === 'badge' ? (d.selected ? '#ffffff' : d.badgeText) : strokeColor,
      'font-size': f2(l.fontSize),
      'font-weight': 600,
      'font-family': DIM_FONT_FAMILY,
    });
    txt.textContent = l.text;
    labelGroup.appendChild(txt);
    g.appendChild(labelGroup);
    svg.appendChild(g);
  }
}

// ───────────────────────── Canvas 2D 渲染器（PNG 截图 / 复制透明 PNG / 图片 PDF） ─────────────────────────

/** 把 ProjectedDimension2D 按高分倍率直接绘到导出画布上 */
export function drawDimensionsToCanvas(
  ctx: CanvasRenderingContext2D,
  dims: ProjectedDimension2D[],
  offsetX: number,
  offsetY: number,
  pixelScale: number,
): void {
  if (!dims.length) return;
  ctx.save();
  ctx.translate(offsetX, offsetY);
  ctx.scale(pixelScale, pixelScale);

  for (const d of dims) {
    if (d.pending) continue;
    ctx.save();
    ctx.strokeStyle = d.color;
    ctx.fillStyle = d.color;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    for (const seg of d.segments) {
      const isExt = seg.kind === 'extension' || seg.kind === 'centermark';
      ctx.save();
      ctx.lineWidth = isExt ? Math.max(0.75, d.lineWidth * 0.78) : d.lineWidth;
      ctx.globalAlpha = isExt ? 0.76 : 1;
      if (seg.dashed) ctx.setLineDash([3.5, 3]);
      ctx.beginPath();
      ctx.moveTo(seg.x1, seg.y1);
      ctx.lineTo(seg.x2, seg.y2);
      ctx.stroke();
      ctx.restore();
    }

    for (const term of d.terminators) {
      const geom = terminatorGeometry(term);
      ctx.beginPath();
      if (geom.kind === 'polygon') {
        geom.points.forEach(([px, py], i) => (i === 0 ? ctx.moveTo(px, py) : ctx.lineTo(px, py)));
        ctx.closePath();
        ctx.fill();
      } else if (geom.kind === 'polyline') {
        ctx.lineWidth = d.lineWidth * 1.15;
        geom.points.forEach(([px, py], i) => (i === 0 ? ctx.moveTo(px, py) : ctx.lineTo(px, py)));
        ctx.stroke();
      } else if (geom.kind === 'line') {
        ctx.lineWidth = d.lineWidth * 1.85;
        ctx.moveTo(geom.x1, geom.y1);
        ctx.lineTo(geom.x2, geom.y2);
        ctx.stroke();
      } else {
        ctx.arc(geom.cx, geom.cy, geom.r, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    const l = d.label;
    ctx.save();
    ctx.translate(l.x, l.y);
    if (Math.abs(l.angle) > 0.001) ctx.rotate(l.angle);
    ctx.font = `600 ${l.fontSize}px ${DIM_FONT_FAMILY}`;
    const measuredW = Math.max(l.boxW, ctx.measureText(l.text).width + (l.placement === 'badge' ? 14 : 6));
    if (l.placement === 'badge') {
      const rx = -measuredW * 0.5;
      const ry = -l.boxH * 0.5;
      const r = 5;
      ctx.beginPath();
      ctx.roundRect(rx, ry, measuredW, l.boxH, r);
      ctx.fillStyle = d.badgeFill;
      ctx.fill();
      ctx.lineWidth = 1;
      ctx.strokeStyle = d.badgeBorder;
      ctx.stroke();
      ctx.fillStyle = d.badgeText;
    } else {
      ctx.fillStyle = d.color;
    }
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(l.text, 0, 0.5);
    ctx.restore();

    ctx.restore();
  }

  ctx.restore();
}

// ───────────────────────── 交互控制器 ─────────────────────────

interface ManualRecord {
  data: DimensionItem;
  anchors: MeasureAnchor[];
  /** 模型坐标系下的外偏单位方向（切上方向时随之旋转） */
  offsetDirModel: THREE.Vector3;
  /** 轴向标注时在模型坐标系下的测量单位轴向 */
  measureDirModel?: THREE.Vector3;
  /** 半径/直径标注元数据 */
  circle?: {
    centerAnchor: MeasureAnchor;
    edgeAnchor: MeasureAnchor;
    normalModel: THREE.Vector3;
  };
}

function pointToSegmentDistance(px: number, py: number, x1: number, y1: number, x2: number, y2: number): number {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const lenSq = dx * dx + dy * dy;
  const t = lenSq > 1e-6 ? clamp(((px - x1) * dx + (py - y1) * dy) / lenSq, 0, 1) : 0;
  return Math.hypot(px - (x1 + dx * t), py - (y1 + dy * t));
}

export class DimensionController {
  readonly element: SVGSVGElement;
  visible = false;
  tool: DimensionTool | null = null;
  style: DimensionStyle = { ...DEFAULT_DIMENSION_STYLE };
  auto: DimensionAutoConfig = { ...DEFAULT_DIMENSION_AUTO, axisOffsets: { ...DEFAULT_DIMENSION_AUTO.axisOffsets } };

  private manualItems: ManualRecord[] = [];
  private autoOverrides = new Map<string, { label?: string; overrideText?: string; visible?: boolean }>();
  private autoCachedItems: DimensionItem[] = [];
  private nextId = 1;

  private pending: MeasureAnchor[] = [];
  private hover: SnapPoint | null = null;
  private placementPointer: { x: number; y: number } | null = null;
  private previewState: {
    p1: THREE.Vector3;
    p2: THREE.Vector3;
    offsetDirWorld: THREE.Vector3;
    offsetDist: number;
    measureAxisWorld?: DimensionAxis;
    value: number;
  } | null = null;

  private selectedId: string | null = null;
  private hoveredId: string | null = null;
  private lastProjected: ProjectedDimension2D[] = [];

  private readonly toModel = new THREE.Matrix4();
  private readonly toWorld = new THREE.Matrix4();
  private originOffset: [number, number, number] = [0, 0, 0];
  private formatter: DimensionFormatter = DEFAULT_FORMATTER;

  constructor(container: HTMLElement) {
    this.element = document.createElementNS(SVG_NS, 'svg');
    this.element.setAttribute('class', 'sl-dim-layer');
    Object.assign(this.element.style, {
      position: 'absolute',
      inset: '0',
      width: '100%',
      height: '100%',
      pointerEvents: 'none',
      overflow: 'visible',
    });
    container.appendChild(this.element);
  }

  setVisible(on: boolean): void {
    this.visible = on;
    if (!on) {
      this.cancelPending();
      this.hoveredId = null;
      this.lastProjected = [];
      this.element.replaceChildren();
    }
  }

  setStyle(patch: Partial<DimensionStyle>): void {
    this.style = { ...this.style, ...patch };
  }

  setAuto(patch: Partial<DimensionAutoConfig>): void {
    this.auto = {
      ...this.auto,
      ...patch,
      axisOffsets: patch.axisOffsets ? { ...this.auto.axisOffsets, ...patch.axisOffsets } : this.auto.axisOffsets,
      customLabels: patch.customLabels ? { ...this.auto.customLabels, ...patch.customLabels } : this.auto.customLabels,
    };
  }

  setTool(tool: DimensionTool | null): void {
    if (tool === this.tool) return;
    this.tool = tool;
    this.cancelPending();
    this.hover = null;
    this.placementPointer = null;
  }

  setFormatter(formatter: DimensionFormatter): void {
    this.formatter = formatter;
  }

  setModelSpace(wrapperMatrixWorld: THREE.Matrix4): void {
    this.toWorld.copy(wrapperMatrixWorld);
    this.toModel.copy(wrapperMatrixWorld).invert();
  }

  setOriginOffset(offset?: [number, number, number]): void {
    this.originOffset = offset ? [offset[0], offset[1], offset[2]] : [0, 0, 0];
  }

  get pendingCount(): number {
    return this.pending.length;
  }

  /** 是否正处于两点选定后「移动鼠标拖出尺寸线位置」的第 3 步 */
  isPlacingOffset(): boolean {
    return (this.tool === 'aligned' || this.tool === 'orthogonal') && this.pending.length === 2;
  }

  getSelectedId(): string | null {
    return this.selectedId;
  }

  setSelectedId(id: string | null): boolean {
    if (this.selectedId === id) return false;
    this.selectedId = id;
    return true;
  }

  setHoveredId(id: string | null): boolean {
    if (this.hoveredId === id) return false;
    this.hoveredId = id;
    return true;
  }

  getHoveredId(): string | null {
    return this.hoveredId;
  }

  setHover(snap: SnapPoint | null): void {
    this.hover = snap;
  }

  setPlacementPointer(pt: { x: number; y: number } | null): void {
    this.placementPointer = pt;
  }

  cancelPending(): boolean {
    const had = this.pending.length > 0 || this.previewState !== null;
    this.pending = [];
    this.previewState = null;
    this.placementPointer = null;
    return had;
  }

  private modelPoint(world: THREE.Vector3): [number, number, number] {
    const p = world.clone().applyMatrix4(this.toModel);
    return [p.x + this.originOffset[0], p.y + this.originOffset[1], p.z + this.originOffset[2]];
  }

  private worldDirToModel(dir: THREE.Vector3): THREE.Vector3 {
    return dir.clone().transformDirection(this.toModel).normalize();
  }

  private modelDirToWorld(dir: THREE.Vector3): THREE.Vector3 {
    return dir.clone().transformDirection(this.toWorld).normalize();
  }

  /** 点选手动标注点；完成一条标注时返回 DimensionItem */
  addPoint(snap: SnapPoint, modelCenterWorld: THREE.Vector3, modelRadius: number): DimensionItem | null {
    if (!this.tool) return null;
    if (this.isPlacingOffset()) return this.confirmOffsetPlacement();

    this.pending.push(snap.anchor);

    if (this.tool === 'aligned' || this.tool === 'orthogonal') {
      if (this.pending.length < 2) return null;
      // 选好两点后，默认先给一个指向模型外侧的初始预览方向，等待第 3 次点击确定位置
      const p1 = worldOf(this.pending[0]);
      const p2 = worldOf(this.pending[1]);
      if (p1.distanceToSquared(p2) < 1e-12) {
        this.pending.pop();
        return null;
      }
      const seg = p2.clone().sub(p1);
      const mid = p1.clone().add(p2).multiplyScalar(0.5);
      const outward = mid.clone().sub(modelCenterWorld);
      const segDir = seg.clone().normalize();
      outward.addScaledVector(segDir, -outward.dot(segDir));
      if (outward.lengthSq() < 1e-8) {
        const ref = Math.abs(segDir.y) < 0.9 ? new THREE.Vector3(0, 1, 0) : new THREE.Vector3(1, 0, 0);
        outward.crossVectors(segDir, ref);
      }
      outward.normalize();
      const defaultOffset = Math.max(modelRadius * 0.14, seg.length() * 0.18);
      this.previewState = {
        p1,
        p2,
        offsetDirWorld: outward,
        offsetDist: defaultOffset,
        measureAxisWorld: this.tool === 'orthogonal' ? this.dominantAxis(seg) : undefined,
        value: this.tool === 'orthogonal' ? Math.abs(seg[this.dominantAxis(seg)]) : seg.length(),
      };
      return null;
    }

    // 直径 / 半径（3 点定圆）
    if (this.pending.length < 3) return null;
    const w0 = worldOf(this.pending[0]);
    const w1 = worldOf(this.pending[1]);
    const w2 = worldOf(this.pending[2]);
    const c = circleFrom3(w0, w1, w2);
    const obj = this.pending[0].object;
    this.cancelPending();
    if (!c || c.radius < 1e-7) return null;
    return this.addCircleDimension(this.tool, c.center, c.radius, c.normal, obj, modelCenterWorld, [w0, w1, w2]);
  }

  /** 在第 3 步移动鼠标时更新线性/轴向尺寸线的预览位置 */
  updateOffsetPreview(camera: THREE.Camera, width: number, height: number): void {
    if (!this.isPlacingOffset() || !this.placementPointer || !this.previewState) return;
    const p1 = worldOf(this.pending[0]);
    const p2 = worldOf(this.pending[1]);
    const mid = p1.clone().add(p2).multiplyScalar(0.5);
    const viewDir = cameraViewDirection(camera, mid);

    // 把光标射线打到过 mid、垂直于视线的参考平面上，获得 3D 鼠标目标点
    const ndc = new THREE.Vector2(
      (this.placementPointer.x / Math.max(1, width)) * 2 - 1,
      -(this.placementPointer.y / Math.max(1, height)) * 2 + 1,
    );
    const raycaster = new THREE.Raycaster();
    raycaster.setFromCamera(ndc, camera);
    const plane = new THREE.Plane().setFromNormalAndCoplanarPoint(viewDir, mid);
    const cursorWorld = new THREE.Vector3();
    if (!raycaster.ray.intersectPlane(plane, cursorWorld)) return;

    const seg = p2.clone().sub(p1);
    const toCursor = cursorWorld.clone().sub(mid);

    if (this.tool === 'aligned') {
      const segDir = seg.clone().normalize();
      const perp = toCursor.clone().addScaledVector(segDir, -toCursor.dot(segDir));
      const dist = perp.length();
      if (dist > 1e-6) {
        this.previewState = {
          p1,
          p2,
          offsetDirWorld: perp.divideScalar(dist),
          offsetDist: dist,
          value: seg.length(),
        };
      }
      return;
    }

    // orthogonal 模式：根据光标拉出的方向，在有显著跨度的世界轴（X/Y/Z）里自动选最直觉的测量轴
    const totalLen = seg.length();
    const candidates = (['x', 'y', 'z'] as DimensionAxis[]).filter((a) => Math.abs(seg[a]) > totalLen * 0.015);
    if (!candidates.length) return;

    let bestAxis = candidates[0];
    let bestDir = new THREE.Vector3(0, 1, 0);
    let bestDist = 0;
    let bestScore = -Infinity;

    camera.updateMatrixWorld();
    const vp = new THREE.Matrix4().multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    const vpE = vp.elements;
    const isPersp = (camera as THREE.PerspectiveCamera).isPerspectiveCamera === true;
    const midS = projectWorldPoint(mid, vpE, width, height, isPersp);

    for (const axis of candidates) {
      const aDir = AXIS_UNIT[axis];
      // 跳过正对视线的退化轴
      if (Math.abs(aDir.dot(viewDir)) > 0.94) continue;
      const perp = toCursor.clone().addScaledVector(aDir, -toCursor.dot(aDir));
      const dist = perp.length();
      if (dist < 1e-6) continue;
      const nDir = perp.clone().divideScalar(dist);

      // 优先选择「光标位移更垂直于测量轴」的轴向（和 AutoCAD DIMLINEAR 手感一致）
      const cursorLen = Math.max(toCursor.length(), 1e-6);
      const perpRatio = dist / cursorLen;

      // 同时考虑在屏幕上的投影正交度
      let screenBonus = 0;
      if (midS) {
        const aEnd = projectWorldPoint(mid.clone().addScaledVector(aDir, Math.abs(seg[axis]) * 0.5), vpE, width, height, isPersp);
        if (aEnd) {
          const ax = aEnd[0] - midS[0];
          const ay = aEnd[1] - midS[1];
          const al = Math.hypot(ax, ay);
          if (al > 1) {
            const dx = this.placementPointer.x - midS[0];
            const dy = this.placementPointer.y - midS[1];
            const dl = Math.hypot(dx, dy) || 1;
            const dot = Math.abs((ax * dx + ay * dy) / (al * dl));
            screenBonus = (1 - dot) * 2.0;
          }
        }
      }

      const score = perpRatio * 1.5 + screenBonus;
      if (score > bestScore) {
        bestScore = score;
        bestAxis = axis;
        bestDir = nDir;
        bestDist = dist;
      }
    }

    this.previewState = {
      p1,
      p2,
      offsetDirWorld: bestDir,
      offsetDist: bestDist,
      measureAxisWorld: bestAxis,
      value: Math.abs(seg[bestAxis]),
    };
  }

  /** 第 3 次点击（或按 Enter）：确认当前拉出的尺寸线位置 */
  confirmOffsetPlacement(): DimensionItem | null {
    if (!this.isPlacingOffset() || !this.previewState || !this.tool) return null;
    const anchors = [...this.pending];
    const st = this.previewState;
    const tool = this.tool;
    this.cancelPending();

    const id = `dim-${this.nextId++}`;
    const data: DimensionItem = {
      id,
      kind: tool,
      axis: st.measureAxisWorld,
      value: st.value,
      visible: true,
      offset: st.offsetDist,
      points: [this.modelPoint(st.p1), this.modelPoint(st.p2)],
    };
    this.manualItems.push({
      data,
      anchors,
      offsetDirModel: this.worldDirToModel(st.offsetDirWorld),
      measureDirModel: st.measureAxisWorld ? this.worldDirToModel(AXIS_UNIT[st.measureAxisWorld]) : undefined,
    });
    this.selectedId = id;
    return data;
  }

  /** 添加圆/弧直径或半径标注（支持图纸一步点选或三维三点定圆） */
  addCircleDimension(
    kind: 'diameter' | 'radius',
    centerWorld: THREE.Vector3,
    radius: number,
    normalWorld: THREE.Vector3,
    object: THREE.Object3D,
    modelCenterWorld: THREE.Vector3,
    pickedPoints?: THREE.Vector3[],
  ): DimensionItem {
    this.cancelPending();
    const n = normalWorld.clone().normalize();
    // 让引出箭头方向尽量朝向模型外侧（或 45° 右上方）
    let radial = centerWorld.clone().sub(modelCenterWorld);
    radial.addScaledVector(n, -radial.dot(n));
    if (radial.lengthSq() < 1e-8) {
      const ref = Math.abs(n.y) < 0.9 ? new THREE.Vector3(0, 1, 0) : new THREE.Vector3(1, 0, 0);
      radial = new THREE.Vector3().crossVectors(n, ref);
    }
    radial.normalize();
    const edgeWorld = centerWorld.clone().addScaledVector(radial, radius);
    const anchorOf = (w: THREE.Vector3): MeasureAnchor => ({ object, local: object.worldToLocal(w.clone()) });

    const id = `dim-${this.nextId++}`;
    const value = kind === 'diameter' ? radius * 2 : radius;
    const data: DimensionItem = {
      id,
      kind,
      value,
      visible: true,
      offset: Math.max(radius * 0.65, 1e-4),
      points: (pickedPoints ?? [edgeWorld]).map((p) => this.modelPoint(p)),
      center: this.modelPoint(centerWorld),
    };
    this.manualItems.push({
      data,
      anchors: [anchorOf(centerWorld), anchorOf(edgeWorld)],
      offsetDirModel: this.worldDirToModel(radial),
      circle: {
        centerAnchor: anchorOf(centerWorld),
        edgeAnchor: anchorOf(edgeWorld),
        normalModel: this.worldDirToModel(n),
      },
    });
    this.selectedId = id;
    return data;
  }

  private dominantAxis(v: THREE.Vector3): DimensionAxis {
    const ax = Math.abs(v.x),
      ay = Math.abs(v.y),
      az = Math.abs(v.z);
    if (ay >= ax && ay >= az) return 'y';
    return ax >= az ? 'x' : 'z';
  }

  /** 刷新自动长宽高列表数据（供面板显示实时数值） */
  syncAutoItems(box: THREE.Box3 | null): DimensionItem[] {
    if (!box || box.isEmpty()) {
      this.autoCachedItems = [];
      return this.list();
    }
    const size = box.getSize(new THREE.Vector3());
    const maxDim = Math.max(size.x, size.y, size.z);
    if (maxDim < 1e-7) {
      this.autoCachedItems = [];
      return this.list();
    }
    const roles: { role: DimensionRole; axis: DimensionAxis; value: number }[] = [
      { role: 'length', axis: size.x >= size.z - 1e-6 ? 'x' : 'z', value: Math.max(size.x, size.z) },
      { role: 'width', axis: size.x >= size.z - 1e-6 ? 'z' : 'x', value: Math.min(size.x, size.z) },
      { role: 'height', axis: 'y', value: size.y },
    ];
    this.autoCachedItems = roles
      .filter((r) => r.value > maxDim * 1e-4)
      .map((r) => {
        const id = `auto-${r.role}`;
        const ov = this.autoOverrides.get(id);
        const roleOn = r.role === 'length' ? this.auto.showLength : r.role === 'width' ? this.auto.showWidth : this.auto.showHeight;
        return {
          id,
          kind: 'auto' as const,
          role: r.role,
          axis: r.axis,
          value: r.value,
          label: ov?.label ?? this.auto.customLabels?.[r.role],
          overrideText: ov?.overrideText,
          visible: this.auto.enabled && roleOn && ov?.visible !== false,
          offset: this.auto.axisOffsets[r.axis] ?? 1,
          points: [],
        };
      });
    return this.list();
  }

  list(): DimensionItem[] {
    return [...this.autoCachedItems, ...this.manualItems.map((m) => ({ ...m.data }))];
  }

  updateItem(id: string, patch: { label?: string; overrideText?: string; visible?: boolean; offset?: number }): boolean {
    if (id.startsWith('auto-')) {
      const role = id.slice(5) as DimensionRole;
      const cur = this.autoOverrides.get(id) ?? {};
      const next = { ...cur };
      if (patch.label !== undefined) next.label = patch.label;
      if (patch.overrideText !== undefined) next.overrideText = patch.overrideText;
      if (patch.visible !== undefined) next.visible = patch.visible;
      this.autoOverrides.set(id, next);
      if (patch.label !== undefined) {
        this.auto = { ...this.auto, customLabels: { ...this.auto.customLabels, [role]: patch.label } };
      }
      if (patch.visible !== undefined) {
        if (role === 'length') this.auto = { ...this.auto, showLength: patch.visible };
        else if (role === 'width') this.auto = { ...this.auto, showWidth: patch.visible };
        else if (role === 'height') this.auto = { ...this.auto, showHeight: patch.visible };
      }
      if (patch.offset !== undefined) {
        const cached = this.autoCachedItems.find((i) => i.id === id);
        if (cached?.axis) {
          this.auto = { ...this.auto, axisOffsets: { ...this.auto.axisOffsets, [cached.axis]: clamp(patch.offset, -4.5, 4.5) } };
        }
      }
      return true;
    }

    const rec = this.manualItems.find((m) => m.data.id === id);
    if (!rec) return false;
    if (patch.label !== undefined) rec.data.label = patch.label;
    if (patch.overrideText !== undefined) rec.data.overrideText = patch.overrideText;
    if (patch.visible !== undefined) rec.data.visible = patch.visible;
    if (patch.offset !== undefined) rec.data.offset = patch.offset;
    return true;
  }

  removeManual(id: string): boolean {
    const idx = this.manualItems.findIndex((m) => m.data.id === id);
    if (idx < 0) return false;
    this.manualItems.splice(idx, 1);
    if (this.selectedId === id) this.selectedId = null;
    if (this.hoveredId === id) this.hoveredId = null;
    return true;
  }

  clearManual(): void {
    this.manualItems = [];
    this.cancelPending();
    if (this.selectedId && !this.selectedId.startsWith('auto-')) this.selectedId = null;
    if (this.hoveredId && !this.hoveredId.startsWith('auto-')) this.hoveredId = null;
  }

  resetAutoOffsets(): void {
    this.auto = { ...this.auto, axisOffsets: { x: 1, y: 1, z: 1 } };
  }

  clearAll(): void {
    this.manualItems = [];
    this.autoOverrides.clear();
    this.autoCachedItems = [];
    this.selectedId = null;
    this.hoveredId = null;
    this.lastProjected = [];
    this.cancelPending();
    this.element.replaceChildren();
  }

  /** 命中测试：判断屏幕坐标是否落在某条尺寸线或其文字标签上（用于直接拖动间距与选中） */
  hitTest(x: number, y: number): ProjectedDimension2D | null {
    const hitRadius = 11;
    for (let i = this.lastProjected.length - 1; i >= 0; i--) {
      const d = this.lastProjected[i];
      if (d.pending) continue;
      // 1. 优先命中文字标签区域
      const l = d.label;
      const dx = x - l.x;
      const dy = y - l.y;
      const cos = Math.cos(-l.angle);
      const sin = Math.sin(-l.angle);
      const lx = dx * cos - dy * sin;
      const ly = dx * sin + dy * cos;
      if (Math.abs(lx) <= l.boxW * 0.5 + 6 && Math.abs(ly) <= l.boxH * 0.5 + 6) return d;

      // 2. 命中主尺寸线或引出线
      for (const seg of d.segments) {
        if (seg.kind !== 'dimension' && seg.kind !== 'leader') continue;
        if (pointToSegmentDistance(x, y, seg.x1, seg.y1, seg.x2, seg.y2) <= hitRadius) return d;
      }
    }
    return null;
  }

  /** 根据拖动位移更新指定标注的偏移距离 */
  applyDragDelta(dim: ProjectedDimension2D, dxPx: number, dyPx: number, startOffset: number): number {
    const h = dim.dragHandle;
    if (!h) return startOffset;
    const magSq = h.screenPerUnitX * h.screenPerUnitX + h.screenPerUnitY * h.screenPerUnitY;
    if (magSq < 1e-6) return startOffset;
    const delta = (dxPx * h.screenPerUnitX + dyPx * h.screenPerUnitY) / magSq;
    let next = startOffset + delta;
    if (h.isAutoAxis && dim.axis) {
      // 跨过 0 时干净跳到另一侧（避免停在 0 贴死模型边）
      if (Math.abs(next) < 0.25) next = next < 0 ? -0.25 : 0.25;
      next = clamp(next, -4.5, 4.5);
      this.auto = { ...this.auto, axisOffsets: { ...this.auto.axisOffsets, [dim.axis]: next } };
      return next;
    }
    const rec = this.manualItems.find((m) => m.data.id === dim.id);
    if (rec) {
      if (rec.data.kind === 'diameter' || rec.data.kind === 'radius') {
        next = Math.max(0.01, next);
      }
      rec.data.offset = next;
    }
    return next;
  }

  getOffsetFor(dimId: string): number {
    if (dimId.startsWith('auto-')) {
      const cached = this.autoCachedItems.find((i) => i.id === dimId);
      return cached?.axis ? (this.auto.axisOffsets[cached.axis] ?? 1) : 1;
    }
    return this.manualItems.find((m) => m.data.id === dimId)?.data.offset ?? 0;
  }

  /** 计算指定相机下的全部 2D 尺寸标注图元（供主视口、四视图、PNG/SVG/PDF 导出共用） */
  projectForCamera(params: {
    box: THREE.Box3 | null;
    camera: THREE.Camera;
    width: number;
    height: number;
    colorCtx: DimensionColorContext;
    includePending?: boolean;
    interactive?: boolean;
  }): ProjectedDimension2D[] {
    const { box, camera, width, height, colorCtx, includePending = false, interactive = false } = params;
    if (!this.visible && !includePending) return [];
    if (width < 8 || height < 8) return [];

    const colors = resolveDimensionColors(this.style, colorCtx);
    const out: ProjectedDimension2D[] = [];
    const smallViewScale = Math.min(width, height) < 420 ? clamp(Math.min(width, height) / 420, 0.78, 0.94) : 1;

    // 1. 自动长宽高
    if (this.visible && box && this.auto.enabled) {
      out.push(
        ...computeAutoBoxDimensions({
          box,
          camera,
          width,
          height,
          style: this.style,
          auto: this.auto,
          formatter: this.formatter,
          colors,
          selectedId: interactive ? this.selectedId : null,
          hoveredId: interactive ? this.hoveredId : null,
          overrides: this.autoOverrides,
        }),
      );
    }

    camera.updateMatrixWorld();
    const vp = new THREE.Matrix4().multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    const vpE = vp.elements;
    const isPersp = (camera as THREE.PerspectiveCamera).isPerspectiveCamera === true;
    const proj = (v: THREE.Vector3) => projectWorldPoint(v, vpE, width, height, isPersp);

    // 2. 手动标注
    if (this.visible) {
      for (const rec of this.manualItems) {
        if (!rec.data.visible) continue;
        const projected = this.projectManualRecord(rec, proj, colors, smallViewScale, interactive);
        if (projected) out.push(projected);
      }
    }

    // 3. 正在创建的预览尺寸线（仅主视口交互时）
    if (includePending && this.tool) {
      const preview = this.projectPending(proj, colors, smallViewScale);
      if (preview) out.push(preview);
    }

    return out;
  }

  private projectManualRecord(
    rec: ManualRecord,
    proj: (v: THREE.Vector3) => [number, number] | null,
    colors: { color: string; badgeFill: string; badgeText: string; badgeBorder: string },
    scale: number,
    interactive: boolean,
  ): ProjectedDimension2D | null {
    const d = rec.data;
    const selected = interactive && this.selectedId === d.id;
    const hovered = interactive && this.hoveredId === d.id;
    const formatted = this.formatter.value(d.value, this.style);

    if ((d.kind === 'diameter' || d.kind === 'radius') && rec.circle) {
      const cW = worldOf(rec.circle.centerAnchor);
      const eW = worldOf(rec.circle.edgeAnchor);
      const dir = eW.clone().sub(cW);
      const r = dir.length();
      if (r < 1e-7) return null;
      dir.divideScalar(r);
      const oppW = cW.clone().addScaledVector(dir, -r);
      const kneeW = eW.clone().addScaledVector(dir, Math.max(0.01, d.offset));

      const c2 = proj(cW);
      const e2 = proj(eW);
      const o2 = proj(oppW);
      const k2 = proj(kneeW);
      if (!c2 || !e2 || !k2) return null;

      const stepW = Math.max(r * 0.25, 1e-4);
      const eStep2 = proj(eW.clone().addScaledVector(dir, stepW));
      const spuX = eStep2 ? (eStep2[0] - e2[0]) / stepW : 0;
      const spuY = eStep2 ? (eStep2[1] - e2[1]) / stepW : 0;

      const sym = d.kind === 'diameter' ? 'Ø' : 'R';
      const prefix = d.label?.trim() ? `${d.label.trim()} ` : '';
      const text = d.overrideText?.trim() ? d.overrideText.trim() : `${prefix}${sym} ${formatted}`;

      return buildRadialDimension2D({
        id: d.id,
        kind: d.kind,
        center2d: c2,
        edge2d: e2,
        oppEdge2d: o2 ?? undefined,
        knee2d: k2,
        text,
        style: this.style,
        colors,
        scale,
        selected,
        hovered,
        dragHandle: {
          midX: k2[0],
          midY: k2[1],
          d1x: e2[0],
          d1y: e2[1],
          d2x: k2[0],
          d2y: k2[1],
          screenPerUnitX: spuX,
          screenPerUnitY: spuY,
        },
      });
    }

    if (rec.anchors.length < 2) return null;
    const p1W = worldOf(rec.anchors[0]);
    const p2W = worldOf(rec.anchors[1]);
    const offDir = this.modelDirToWorld(rec.offsetDirModel);

    let d1W: THREE.Vector3;
    let d2W: THREE.Vector3;
    if (d.kind === 'orthogonal' && rec.measureDirModel) {
      const mDir = this.modelDirToWorld(rec.measureDirModel);
      const mid = p1W.clone().add(p2W).multiplyScalar(0.5);
      const lineOrigin = mid.clone().addScaledVector(offDir, d.offset);
      const t1 = p1W.clone().sub(lineOrigin).dot(mDir);
      const t2 = p2W.clone().sub(lineOrigin).dot(mDir);
      d1W = lineOrigin.clone().addScaledVector(mDir, t1);
      d2W = lineOrigin.clone().addScaledVector(mDir, t2);
    } else {
      d1W = p1W.clone().addScaledVector(offDir, d.offset);
      d2W = p2W.clone().addScaledVector(offDir, d.offset);
    }

    const P1 = proj(p1W);
    const P2 = proj(p2W);
    const D1 = proj(d1W);
    const D2 = proj(d2W);
    if (!P1 || !P2 || !D1 || !D2) return null;

    const spanW = Math.max(p1W.distanceTo(p2W), 1e-4);
    const stepW = spanW * 0.1;
    const midW = d1W.clone().add(d2W).multiplyScalar(0.5);
    const mid2 = proj(midW);
    const midStep2 = proj(midW.clone().addScaledVector(offDir, stepW));
    const spuX = mid2 && midStep2 ? (midStep2[0] - mid2[0]) / stepW : 0;
    const spuY = mid2 && midStep2 ? (midStep2[1] - mid2[1]) / stepW : 0;

    const prefix = d.label?.trim() ? `${d.label.trim()} ` : '';
    const text = d.overrideText?.trim() ? d.overrideText.trim() : `${prefix}${formatted}`;

    return buildLinearDimension2D({
      id: d.id,
      kind: d.kind,
      axis: d.axis,
      p1: P1,
      p2: P2,
      d1: D1,
      d2: D2,
      text,
      style: this.style,
      colors,
      scale,
      selected,
      hovered,
      dragHandle: {
        midX: (D1[0] + D2[0]) * 0.5,
        midY: (D1[1] + D2[1]) * 0.5,
        d1x: D1[0],
        d1y: D1[1],
        d2x: D2[0],
        d2y: D2[1],
        screenPerUnitX: spuX,
        screenPerUnitY: spuY,
      },
    });
  }

  private projectPending(
    proj: (v: THREE.Vector3) => [number, number] | null,
    colors: { color: string; badgeFill: string; badgeText: string; badgeBorder: string },
    scale: number,
  ): ProjectedDimension2D | null {
    if (!this.tool) return null;

    // 第 3 步：已选定 2 点，实时预览完整专业尺寸线（含尺寸界线与外偏位置）
    if (this.isPlacingOffset() && this.previewState) {
      const st = this.previewState;
      let d1W: THREE.Vector3;
      let d2W: THREE.Vector3;
      if (this.tool === 'orthogonal' && st.measureAxisWorld) {
        const mDir = AXIS_UNIT[st.measureAxisWorld];
        const mid = st.p1.clone().add(st.p2).multiplyScalar(0.5);
        const lineOrigin = mid.clone().addScaledVector(st.offsetDirWorld, st.offsetDist);
        d1W = lineOrigin.clone().addScaledVector(mDir, st.p1.clone().sub(lineOrigin).dot(mDir));
        d2W = lineOrigin.clone().addScaledVector(mDir, st.p2.clone().sub(lineOrigin).dot(mDir));
      } else {
        d1W = st.p1.clone().addScaledVector(st.offsetDirWorld, st.offsetDist);
        d2W = st.p2.clone().addScaledVector(st.offsetDirWorld, st.offsetDist);
      }
      const P1 = proj(st.p1);
      const P2 = proj(st.p2);
      const D1 = proj(d1W);
      const D2 = proj(d2W);
      if (!P1 || !P2 || !D1 || !D2) return null;
      return buildLinearDimension2D({
        id: '__pending__',
        kind: this.tool,
        p1: P1,
        p2: P2,
        d1: D1,
        d2: D2,
        text: this.formatter.value(st.value, this.style),
        style: this.style,
        colors,
        scale,
        pending: true,
      });
    }

    // 第 1~2 步：已选第 1 点，鼠标悬停第 2 点时的橡皮筋引导预览
    if (this.pending.length >= 1 && this.hover) {
      const p1W = worldOf(this.pending[0]);
      const p2W = this.hover.world;
      const P1 = proj(p1W);
      const P2 = proj(p2W);
      if (!P1 || !P2) return null;
      const dist = p1W.distanceTo(p2W);
      if (dist < 1e-7) return null;

      if (this.tool === 'aligned' || this.tool === 'orthogonal') {
        return buildLinearDimension2D({
          id: '__pending__',
          kind: this.tool,
          p1: P1,
          p2: P2,
          d1: P1,
          d2: P2,
          text: this.formatter.value(dist, this.style),
          style: { ...this.style, textPlacement: 'badge' },
          colors,
          scale,
          pending: true,
        });
      }

      // 直径/半径三点定圆：已选 2 点，悬停第 3 点时直接预览圆心与直径/半径
      if (this.pending.length === 2) {
        const w1 = worldOf(this.pending[1]);
        const c = circleFrom3(p1W, w1, p2W);
        if (c && c.radius > 1e-7) {
          const c2 = proj(c.center);
          const e2 = proj(p2W);
          if (c2 && e2) {
            const rx = e2[0] - c2[0];
            const ry = e2[1] - c2[1];
            const rl = Math.hypot(rx, ry) || 1;
            const knee: [number, number] = [e2[0] + (rx / rl) * 26, e2[1] + (ry / rl) * 26];
            const val = this.tool === 'diameter' ? c.radius * 2 : c.radius;
            const sym = this.tool === 'diameter' ? 'Ø' : 'R';
            return buildRadialDimension2D({
              id: '__pending__',
              kind: this.tool,
              center2d: c2,
              edge2d: e2,
              knee2d: knee,
              text: `${sym} ${this.formatter.value(val, this.style)}`,
              style: this.style,
              colors,
              scale,
            });
          }
        }
      }
    }

    return null;
  }

  /** 主视口实时渲染 */
  render(params: {
    box: THREE.Box3 | null;
    camera: THREE.Camera;
    width: number;
    height: number;
    colorCtx: DimensionColorContext;
  }): void {
    const dims = this.projectForCamera({
      ...params,
      includePending: true,
      interactive: true,
    });
    this.lastProjected = dims;
    renderDimensionsToSvg(this.element, dims, true);

    // 手动取点时在 SVG 层画出已选锚点与吸附指示符
    if (this.tool && (this.pending.length > 0 || (this.hover && !this.isPlacingOffset()))) {
      params.camera.updateMatrixWorld();
      const vp = new THREE.Matrix4().multiplyMatrices(params.camera.projectionMatrix, params.camera.matrixWorldInverse);
      const vpE = vp.elements;
      const isPersp = (params.camera as THREE.PerspectiveCamera).isPerspectiveCamera === true;
      const accent = params.colorCtx.accentColor || '#0d7cff';

      for (const a of this.pending) {
        const pt = projectWorldPoint(worldOf(a), vpE, params.width, params.height, isPersp);
        if (!pt) continue;
        this.element.appendChild(
          svgEl('circle', {
            cx: f2(pt[0]),
            cy: f2(pt[1]),
            r: 4,
            fill: accent,
            stroke: '#ffffff',
            'stroke-width': 1.6,
          }),
        );
      }

      if (this.hover && !this.isPlacingOffset()) {
        const hp = projectWorldPoint(this.hover.world, vpE, params.width, params.height, isPersp);
        if (hp) {
          const [hx, hy] = hp;
          if (this.hover.kind === 'vertex') {
            this.element.appendChild(
              svgEl('rect', {
                x: f2(hx - 6),
                y: f2(hy - 6),
                width: 12,
                height: 12,
                fill: accent,
                'fill-opacity': 0.22,
                stroke: accent,
                'stroke-width': 1.8,
              }),
            );
          } else if (this.hover.kind === 'midpoint') {
            this.element.appendChild(
              svgEl('polygon', {
                points: `${f2(hx)},${f2(hy - 7)} ${f2(hx + 7)},${f2(hy + 6)} ${f2(hx - 7)},${f2(hy + 6)}`,
                fill: accent,
                'fill-opacity': 0.28,
                stroke: accent,
                'stroke-width': 1.6,
              }),
            );
          } else if (this.hover.kind === 'edge' || this.hover.kind === 'quadrant') {
            this.element.appendChild(
              svgEl('polygon', {
                points: `${f2(hx)},${f2(hy - 6)} ${f2(hx + 6)},${f2(hy)} ${f2(hx)},${f2(hy + 6)} ${f2(hx - 6)},${f2(hy)}`,
                fill: accent,
                'fill-opacity': 0.22,
                stroke: accent,
                'stroke-width': 1.6,
              }),
            );
          } else if (this.hover.kind === 'intersection') {
            this.element.appendChild(svgEl('line', { x1: f2(hx - 6), y1: f2(hy - 6), x2: f2(hx + 6), y2: f2(hy + 6), stroke: accent, 'stroke-width': 2 }));
            this.element.appendChild(svgEl('line', { x1: f2(hx + 6), y1: f2(hy - 6), x2: f2(hx - 6), y2: f2(hy + 6), stroke: accent, 'stroke-width': 2 }));
          } else {
            this.element.appendChild(
              svgEl('circle', {
                cx: f2(hx),
                cy: f2(hy),
                r: 5.5,
                fill: accent,
                'fill-opacity': 0.2,
                stroke: accent,
                'stroke-width': 1.6,
              }),
            );
          }
        }
      }
    }
  }

  dispose(): void {
    this.clearAll();
    this.element.remove();
  }
}
