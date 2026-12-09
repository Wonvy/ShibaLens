import type { LineKind } from '@shibalens/core';

/** 导出线稿用的墨色和线宽：外轮廓最粗，折边次之，相切边最细、颜色也淡一些 */
export const INK = '#17191e';

export interface StrokeStyle {
  width: number;
  opacity: number;
}

/** 四视图时每个子视口面积缩小，导出线宽自动收细以保持清晰度 */
export function effectiveLineWidth(lineWidth: number, viewCount: number): number {
  return viewCount > 1 ? lineWidth * 0.72 : lineWidth;
}

export function strokeStyle(kind: LineKind, lineWidth: number): StrokeStyle {
  switch (kind) {
    case 'silhouette':
      return { width: lineWidth * 0.85, opacity: 1 };
    case 'crease':
      return { width: lineWidth * 0.5, opacity: 1 };
    case 'tangent':
      return { width: lineWidth * 0.35, opacity: 0.45 };
    case 'line':
      return { width: lineWidth * 0.45, opacity: 1 };
  }
}

/** 返回各类线对应的实际渲染线宽（供线稿优化器按视觉重叠半径合并重线） */
export function strokeWidthMap(lineWidth: number): Record<LineKind, number> {
  return {
    silhouette: strokeStyle('silhouette', lineWidth).width,
    crease: strokeStyle('crease', lineWidth).width,
    tangent: strokeStyle('tangent', lineWidth).width,
    line: strokeStyle('line', lineWidth).width,
  };
}

/** 画的先后：淡的线在下面，外轮廓压在最上面 */
export const DRAW_ORDER: LineKind[] = ['tangent', 'line', 'crease', 'silhouette'];
