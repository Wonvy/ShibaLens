import type { ViewCubeColors, ViewerTheme } from '@shibalens/core';

export type ThemePref = 'system' | 'light' | 'dark' | 'texture';
export type ResolvedTheme = 'light' | 'dark' | 'texture';

export const THEME_PREFS: ThemePref[] = ['system', 'light', 'dark', 'texture'];

const darkQuery = typeof window !== 'undefined' ? window.matchMedia('(prefers-color-scheme: dark)') : null;

export function resolveTheme(pref: ThemePref): ResolvedTheme {
  if (pref === 'system') return darkQuery?.matches ? 'dark' : 'light';
  return pref;
}

export function applyTheme(theme: ResolvedTheme): void {
  document.documentElement.dataset.theme = theme;
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', readVar('--chrome-color') || '#eef1f5');
}

export function onSystemThemeChange(fn: () => void): () => void {
  darkQuery?.addEventListener('change', fn);
  return () => darkQuery?.removeEventListener('change', fn);
}

function readVar(name: string): string {
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim();
}

/** 3D 视口的颜色也来自 CSS 变量，主题只需要在 styles.css 里维护一处 */
export function readViewerTheme(): ViewerTheme {
  return {
    edgeOnSurface: readVar('--vp-edge-surface') || '#1c2230',
    lineOnBackground: readVar('--vp-line') || '#2a3346',
    hiddenLineFill: readVar('--vp-hidden-fill') || '#f4f6f9',
    selection: readVar('--vp-selection') || '#ff8a1f',
    measure: readVar('--vp-measure') || '#0d7cff',
    screenshotBackground: readVar('--vp-shot-bg') || '#eef1f5',
    environmentIntensity: parseFloat(readVar('--vp-env')) || 0.85,
  };
}

/** 视图立方体的颜色 */
export function readViewCubeColors(): ViewCubeColors {
  return {
    face: readVar('--vc-face') || '#f4f6f9',
    edge: readVar('--vc-edge') || '#9aa3b5',
    text: readVar('--vc-text') || '#3a4458',
    hover: readVar('--vc-hover') || '#0d7cff',
  };
}
