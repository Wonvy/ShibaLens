import type { LineKind } from '@shibalens/core';

/** 导出线稿用的墨色和线宽：外轮廓最粗，折边次之，相切边最细、颜色也淡一些 */
export const INK = '#17191e';

export interface StrokeStyle {
  width: number;
  opacity: number;
}

export function strokeStyle(kind: LineKind, lineWidth: number): StrokeStyle {
  switch (kind) {
    case 'silhouette':
      return { width: lineWidth * 1.4, opacity: 1 };
    case 'crease':
      return { width: lineWidth * 0.8, opacity: 1 };
    case 'tangent':
      return { width: lineWidth * 0.55, opacity: 0.55 };
    case 'line':
      return { width: lineWidth * 0.6, opacity: 1 };
  }
}

/** 画的先后：淡的线在下面，外轮廓压在最上面 */
export const DRAW_ORDER: LineKind[] = ['tangent', 'line', 'crease', 'silhouette'];
