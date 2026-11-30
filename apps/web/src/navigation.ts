/**
 * 视图操作方式：照搬常用三维软件的鼠标和键盘习惯，用户在设置里切换。
 *
 * - 鼠标：哪个键（加什么修饰键）拖动是旋转 / 平移 / 缩放；滚轮始终是缩放
 * - 键盘：标准视图、适应窗口、按步旋转等（KeyboardEvent.code，和键盘布局无关）
 *
 * 单击选中、双击聚焦在所有方式里都一样。
 */
import { DEFAULT_NAVIGATION, type NavBinding } from '@shibalens/core';

export type NavPresetId = 'default' | 'blender' | 'rhino' | 'solidworks' | 'fusion' | 'sketchup' | 'maya' | 'max' | 'keyshot' | 'onshape';

export type ViewCommand =
  | 'front'
  | 'back'
  | 'left'
  | 'right'
  | 'top'
  | 'bottom'
  | 'iso'
  | 'fitAll'
  | 'fitSelection'
  | 'toggleProjection'
  | 'toggleQuad'
  | 'orbitLeft'
  | 'orbitRight'
  | 'orbitUp'
  | 'orbitDown'
  | 'zoomIn'
  | 'zoomOut';

export interface KeyBinding {
  /** KeyboardEvent.code，例如 Numpad1、Digit1、KeyF、ArrowLeft */
  code: string;
  ctrl?: boolean;
  shift?: boolean;
  alt?: boolean;
  command: ViewCommand;
}

export interface NavPreset {
  id: NavPresetId;
  /** 软件名不翻译 */
  name: string;
  mouse: NavBinding[];
  keys: KeyBinding[];
}

const arrows: KeyBinding[] = [
  { code: 'ArrowLeft', command: 'orbitLeft' },
  { code: 'ArrowRight', command: 'orbitRight' },
  { code: 'ArrowUp', command: 'orbitUp' },
  { code: 'ArrowDown', command: 'orbitDown' },
];

/** Blender 的小键盘视图（默认方式也用这一套，小键盘本来没有别的用处） */
const numpad: KeyBinding[] = [
  { code: 'Numpad1', command: 'front' },
  { code: 'Numpad1', ctrl: true, command: 'back' },
  { code: 'Numpad3', command: 'right' },
  { code: 'Numpad3', ctrl: true, command: 'left' },
  { code: 'Numpad7', command: 'top' },
  { code: 'Numpad7', ctrl: true, command: 'bottom' },
  { code: 'Numpad0', command: 'iso' },
  { code: 'Numpad5', command: 'toggleProjection' },
  { code: 'NumpadDecimal', command: 'fitSelection' },
  { code: 'Home', command: 'fitAll' },
  { code: 'Numpad4', command: 'orbitLeft' },
  { code: 'Numpad6', command: 'orbitRight' },
  { code: 'Numpad8', command: 'orbitUp' },
  { code: 'Numpad2', command: 'orbitDown' },
  { code: 'NumpadAdd', command: 'zoomIn' },
  { code: 'NumpadSubtract', command: 'zoomOut' },
];

const digits = (mod: Pick<KeyBinding, 'ctrl' | 'shift'>): KeyBinding[] =>
  (['front', 'back', 'left', 'right', 'top', 'bottom', 'iso'] as const).map((command, i) => ({ code: `Digit${i + 1}`, ...mod, command }));

export const NAV_PRESETS: NavPreset[] = [
  {
    id: 'default',
    name: 'ShibaLens',
    mouse: DEFAULT_NAVIGATION,
    keys: [...numpad, ...arrows],
  },
  {
    id: 'blender',
    name: 'Blender',
    mouse: [
      { button: 'middle', action: 'rotate' },
      { button: 'middle', modifier: 'shift', action: 'pan' },
      { button: 'middle', modifier: 'ctrl', action: 'zoom' },
    ],
    keys: numpad,
  },
  {
    id: 'rhino',
    name: 'Rhino',
    mouse: [
      { button: 'right', action: 'rotate' },
      { button: 'right', modifier: 'shift', action: 'pan' },
      { button: 'right', modifier: 'ctrl', action: 'zoom' },
      { button: 'middle', action: 'pan' },
    ],
    keys: [
      ...arrows,
      { code: 'KeyE', ctrl: true, shift: true, command: 'fitAll' },
      { code: 'PageUp', command: 'zoomIn' },
      { code: 'PageDown', command: 'zoomOut' },
    ],
  },
  {
    id: 'solidworks',
    name: 'SolidWorks',
    mouse: [
      { button: 'middle', action: 'rotate' },
      { button: 'middle', modifier: 'ctrl', action: 'pan' },
      { button: 'middle', modifier: 'shift', action: 'zoom' },
    ],
    keys: [
      ...digits({ ctrl: true }),
      { code: 'KeyF', command: 'fitAll' },
      { code: 'KeyZ', shift: true, command: 'zoomIn' },
      { code: 'KeyZ', command: 'zoomOut' },
      ...arrows,
    ],
  },
  {
    id: 'fusion',
    name: 'Fusion 360',
    mouse: [
      { button: 'middle', action: 'pan' },
      { button: 'middle', modifier: 'shift', action: 'rotate' },
    ],
    keys: [{ code: 'F6', command: 'fitAll' }],
  },
  {
    id: 'sketchup',
    name: 'SketchUp',
    mouse: [
      { button: 'middle', action: 'rotate' },
      { button: 'middle', modifier: 'shift', action: 'pan' },
    ],
    keys: [{ code: 'KeyZ', shift: true, command: 'fitAll' }],
  },
  {
    id: 'maya',
    name: 'Maya',
    mouse: [
      { button: 'left', modifier: 'alt', action: 'rotate' },
      { button: 'middle', modifier: 'alt', action: 'pan' },
      { button: 'right', modifier: 'alt', action: 'zoom' },
    ],
    keys: [
      { code: 'KeyF', command: 'fitSelection' },
      { code: 'KeyA', command: 'fitAll' },
    ],
  },
  {
    id: 'max',
    name: '3ds Max',
    mouse: [
      { button: 'middle', action: 'pan' },
      { button: 'middle', modifier: 'alt', action: 'rotate' },
      { button: 'middle', modifier: 'ctrl', action: 'zoom' },
    ],
    keys: [
      { code: 'KeyF', command: 'front' },
      { code: 'KeyT', command: 'top' },
      { code: 'KeyL', command: 'left' },
      { code: 'KeyB', command: 'bottom' },
      { code: 'KeyZ', command: 'fitAll' },
      { code: 'KeyW', alt: true, command: 'toggleQuad' },
    ],
  },
  {
    id: 'keyshot',
    name: 'KeyShot',
    mouse: [
      { button: 'left', action: 'rotate' },
      { button: 'middle', action: 'pan' },
      { button: 'right', action: 'pan' },
    ],
    keys: arrows,
  },
  {
    id: 'onshape',
    name: 'Onshape',
    mouse: [
      { button: 'right', action: 'rotate' },
      { button: 'middle', action: 'pan' },
      { button: 'right', modifier: 'ctrl', action: 'pan' },
    ],
    keys: [...digits({ shift: true }), { code: 'KeyF', command: 'fitAll' }, ...arrows],
  },
];

export function navPreset(id: string): NavPreset {
  return NAV_PRESETS.find((p) => p.id === id) ?? NAV_PRESETS[0];
}

/** 按键事件对应的视图命令（修饰键必须完全一致；Ctrl 在 Mac 上也接受 ⌘） */
export function matchKey(preset: NavPreset, e: KeyboardEvent): ViewCommand | null {
  const ctrl = e.ctrlKey || e.metaKey;
  const b = preset.keys.find((k) => k.code === e.code && !!k.ctrl === ctrl && !!k.shift === e.shiftKey && !!k.alt === e.altKey);
  return b?.command ?? null;
}

const isMac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform);

/** 按键的显示文字，例如「Ctrl + 小键盘 1」 */
export function keyLabel(k: KeyBinding, numpadWord: string): string {
  const parts: string[] = [];
  if (k.ctrl) parts.push(isMac ? '⌃' : 'Ctrl');
  if (k.alt) parts.push(isMac ? '⌥' : 'Alt');
  if (k.shift) parts.push('Shift');
  const c = k.code;
  const name = c.startsWith('Numpad')
    ? `${numpadWord} ${({ Decimal: '.', Add: '+', Subtract: '−' } as Record<string, string>)[c.slice(6)] ?? c.slice(6)}`
    : c.startsWith('Digit')
      ? c.slice(5)
      : c.startsWith('Key')
        ? c.slice(3)
        : ({ ArrowLeft: '←', ArrowRight: '→', ArrowUp: '↑', ArrowDown: '↓' } as Record<string, string>)[c] ?? c;
  parts.push(name);
  return parts.join(' + ');
}
