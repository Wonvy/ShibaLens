/**
 * 三维引线图文标注与一键零件编号引擎（CalloutController）：
 *
 * - 支持三种实用工程/产品说明标注：
 *   1. `point`（自由引线图文标注）：吸附在零件表面局部坐标 `{ partId, partPath, localAnchor }`，
 *      手动移开零件或切换爆炸幅度时箭头精准跟随；支持标题 + 多行材质/工艺细节说明。
 *   2. `part`（一键零件编号标注）：联动 `PartsReport` 自动标出 `A, B, C…` 或 `A1, A2…`，
 *      既可仅贴近零件顶端显示简洁字母（无引线），也可带引线外排。
 *   3. `note`（页面文字说明框）：固定在视口归一化位置的整页工艺备注。
 * - 支持按「场景视图页（viewId）」自动隔离显示，避免多角度切换时引线串页打架；
 * - 支持一键「左右两侧列对齐」自动理顺引线顺序、消除交叉；
 * - 统一输出 `ProjectedCallout2D`，供视口交互 SVG、高清截图 Canvas 2D、矢量 SVG 与纯矢量中英文 PDF 共用。
 */
import * as THREE from 'three';
import { DIM_FONT_FAMILY, projectWorldPoint, type DimensionColorContext } from './dimensions';
import { boxOf, forEachMesh } from './model';
import type { SnapPoint } from './measure';
import type {
  CalloutItem,
  CalloutLeaderSegment2D,
  CalloutStyleConfig,
  CalloutStylePreset,
  ProjectedCallout2D,
} from './types';

const SVG_NS = 'http://www.w3.org/2000/svg';

export const DEFAULT_CALLOUT_STYLE: CalloutStyleConfig = {
  preset: 'leader',
  color: 'auto',
  fontSize: 12.5,
  lineWidth: 1.35,
  terminator: 'arrow',
};

function f2(v: number): string {
  return (Math.round(v * 100) / 100).toString();
}

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function svgEl<K extends keyof SVGElementTagNameMap>(tag: K, attrs: Record<string, string | number> = {}): SVGElementTagNameMap[K] {
  const el = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, String(v));
  return el;
}

function hexLuminance(hex: string): number {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex.trim());
  if (!m) return 0.2;
  const n = parseInt(m[1], 16);
  const r = ((n >> 16) & 255) / 255;
  const g = ((n >> 8) & 255) / 255;
  const b = (n & 255) / 255;
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** 估算单行中英文混排文字宽度（CSS px） */
export function estimateCalloutLineWidth(text: string, fontSize: number, bold = false): number {
  let units = 0;
  for (const ch of text) {
    const cp = ch.codePointAt(0) ?? 0x20;
    if (cp > 0x2e80) units += 1.02;
    else if (ch === ' ' || ch === '.' || ch === ',' || ch === 'i' || ch === 'l' || ch === ':') units += 0.35;
    else if (ch === 'M' || ch === 'W' || ch === 'm' || ch === 'w') units += 0.82;
    else units += bold ? 0.61 : 0.57;
  }
  return Math.ceil(units * fontSize);
}

/** 按最大行宽对用户多行文本自动软折行 */
export function splitCalloutLines(raw: string | undefined, maxCharsPerLine = 26, maxLines = 5): string[] {
  if (!raw) return [];
  const out: string[] = [];
  for (const para of raw.replace(/\r/g, '').split('\n')) {
    const t = para.trim();
    if (!t) continue;
    if (t.length <= maxCharsPerLine) {
      out.push(t);
    } else {
      let cur = '';
      let units = 0;
      for (const ch of t) {
        const w = (ch.codePointAt(0) ?? 0) > 0x2e80 ? 1 : 0.55;
        if (units + w > maxCharsPerLine && cur) {
          out.push(cur);
          if (out.length >= maxLines) return out;
          cur = ch;
          units = w;
        } else {
          cur += ch;
          units += w;
        }
      }
      if (cur && out.length < maxLines) out.push(cur);
    }
    if (out.length >= maxLines) break;
  }
  return out;
}

export function resolveCalloutPalette(
  rawColor: string | undefined,
  globalStyle: CalloutStyleConfig,
  preset: CalloutStylePreset,
  ctx: DimensionColorContext,
): {
  color: string;
  bgFill: string;
  borderColor: string;
  textColor: string;
  subTextColor: string;
  codeBg: string;
  codeFg: string;
} {
  const light = ctx.paper ? true : ctx.lightBackground;
  const pick = rawColor && rawColor !== 'auto' ? rawColor : globalStyle.color;
  const color =
    !pick || pick === 'auto'
      ? light
        ? '#1a1f29'
        : '#e8edf7'
      : pick;

  const customColored = !!pick && pick !== 'auto';
  const lum = hexLuminance(color);

  if (preset === 'balloon') {
    if (customColored) {
      return {
        color,
        bgFill: light ? 'rgba(255, 255, 255, 0.94)' : 'rgba(20, 24, 33, 0.92)',
        borderColor: color,
        textColor: color,
        subTextColor: light ? '#475569' : '#94a3b8',
        codeBg: color,
        codeFg: lum > 0.58 ? '#0f172a' : '#ffffff',
      };
    }
    return {
      color,
      bgFill: light ? 'rgba(255, 255, 255, 0.95)' : 'rgba(24, 29, 39, 0.94)',
      borderColor: color,
      textColor: color,
      subTextColor: light ? '#475569' : '#94a3b8',
      codeBg: color,
      codeFg: light ? '#ffffff' : '#0f172a',
    };
  }

  return {
    color,
    bgFill: light ? 'rgba(255, 255, 255, 0.94)' : 'rgba(22, 27, 36, 0.93)',
    borderColor: customColored ? color : light ? 'rgba(26, 31, 41, 0.28)' : 'rgba(232, 237, 247, 0.28)',
    textColor: customColored && preset === 'leader' ? color : light ? '#0f172a' : '#f1f5f9',
    subTextColor: light ? '#475569' : '#94a3b8',
    codeBg: color,
    codeFg: lum > 0.58 ? '#0f172a' : '#ffffff',
  };
}

/** 清理嵌套图层路径前缀（如 Rhino 的 "结构::肋板::D" → "D"）与首尾空白 */
function cleanLayerOrNodeName(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return '';
  if (trimmed.includes('::')) {
    const leaf = trimmed.split('::').pop()?.trim();
    if (leaf) return leaf;
  }
  return trimmed;
}

/** 判断节点名是否为导出器自动生成的无意义几何体占位名（如 Mesh, Object_1, Brep, Polysurface 等） */
function isGenericPlaceholderNodeName(raw: string): boolean {
  const s = raw.trim();
  if (!s) return true;
  return /^(mesh|object|obj|brep|polysurface|extrusion|surface|solid|body|shape|geometry|group|node|scene|root|rootnode|part|unnamed)([\s_.:#-]*\d+)?$/i.test(
    s,
  );
}

/** 判断材质名是否为三维软件缺省空材质名 */
function isGenericPlaceholderMaterialName(raw: string): boolean {
  const s = raw.trim();
  if (!s) return true;
  return /^(default|default[\s_-]*material|material|mat|standard|phong|lambert|blinn|\d+\s*-\s*default)([\s_.:#-]*\d+)?$/i.test(
    s,
  );
}

/**
 * 提取零件的「默认图层名称」：
 * 1. 优先读取零件或父节点上的 `@layer` 属性（Rhino `.3dm`、DXF/DWG、SketchUp 原生图层名）；
 *    对于 SketchUp 默认空图层 `Layer0` / `Untagged`，若存在组件定义名或显式物件名则智能回退；
 * 2. 对于无 `@layer` 属性的交换格式（如从 Rhino / CAD 导出的 `.fbx` / `.obj` / `.step` / `.glb`）：
 *    依次读取非根父级图层组名 → 节点自身有效名称 → 图层导出材质名。
 */
export function resolvePartDefaultLayerName(part: THREE.Object3D, modelRoot?: THREE.Object3D | null): string {
  for (let cur: THREE.Object3D | null = part; cur; cur = cur.parent) {
    const props = cur.userData?.slProps as Record<string, string> | undefined;
    const rawLayer = props?.['@layer'];
    if (rawLayer && rawLayer.trim()) {
      const clean = cleanLayerOrNodeName(rawLayer);
      if (/^(layer0|untagged)$/i.test(clean)) {
        const def = (part.userData?.slProps as Record<string, string> | undefined)?.['@definition']?.trim();
        if (def) return cleanLayerOrNodeName(def);
        if (!part.userData?.slNameKey && part.name.trim() && !isGenericPlaceholderNodeName(part.name)) {
          return cleanLayerOrNodeName(part.name);
        }
      }
      if (clean) return clean;
    }
    if (modelRoot && cur === modelRoot) break;
  }

  const rootName = modelRoot?.name?.trim() ?? '';
  for (let p = part.parent; p && p !== modelRoot; p = p.parent) {
    if (!p.parent && !modelRoot) break;
    const pn = p.name.trim();
    if (pn && pn !== rootName && !p.userData?.slNameKey && !isGenericPlaceholderNodeName(pn)) {
      return cleanLayerOrNodeName(pn);
    }
  }

  if (!part.userData?.slNameKey && part.name.trim() && !isGenericPlaceholderNodeName(part.name)) {
    return cleanLayerOrNodeName(part.name);
  }

  let matLabel = '';
  forEachMesh(part, (mesh) => {
    if (matLabel) return;
    const orig = (mesh.userData?.slOrig ?? mesh.material) as THREE.Material | THREE.Material[] | undefined;
    if (!orig) return;
    for (const m of Array.isArray(orig) ? orig : [orig]) {
      if (m?.name && !isGenericPlaceholderMaterialName(m.name)) {
        matLabel = cleanLayerOrNodeName(m.name);
        break;
      }
    }
  });
  if (matLabel) return matLabel;

  const def = (part.userData?.slProps as Record<string, string> | undefined)?.['@definition']?.trim();
  if (def) return cleanLayerOrNodeName(def);

  return part.userData?.slNameKey ? '' : cleanLayerOrNodeName(part.name);
}

/**
 * 提取零件的「物件名称」（若物件在 Rhino/CAD 中未单独命名，则自然回退到其默认图层名称）
 */
export function resolvePartObjectName(part: THREE.Object3D, modelRoot?: THREE.Object3D | null): string {
  if (!part.userData?.slNameKey && part.name.trim() && !isGenericPlaceholderNodeName(part.name)) {
    return cleanLayerOrNodeName(part.name);
  }
  const def = (part.userData?.slProps as Record<string, string> | undefined)?.['@definition']?.trim();
  if (def) return cleanLayerOrNodeName(def);
  return resolvePartDefaultLayerName(part, modelRoot);
}

/** 找出零件在世界指定方向（默认 +Y 顶端）附近的表面局部代表点，让零件编号自然落在构件顶部 */
export function computePartTopLocalAnchor(part: THREE.Object3D): [number, number, number] {
  part.updateWorldMatrix(true, false);
  const wb = boxOf(part, false);
  if (wb.isEmpty()) return [0, 0, 0];
  const targetWorld = new THREE.Vector3(
    (wb.min.x + wb.max.x) * 0.5,
    wb.max.y,
    (wb.min.z + wb.max.z) * 0.5,
  );
  let bestWorld: THREE.Vector3 | null = null;
  let bestScore = Infinity;
  const v = new THREE.Vector3();

  forEachMesh(part, (mesh) => {
    const pos = mesh.geometry.getAttribute('position');
    if (!pos || pos.count === 0) return;
    const step = Math.max(1, Math.floor(pos.count / 500));
    for (let i = 0; i < pos.count; i += step) {
      v.fromBufferAttribute(pos, i).applyMatrix4(mesh.matrixWorld);
      // 优先贴近最高点且水平靠近中心
      const dx = v.x - targetWorld.x;
      const dz = v.z - targetWorld.z;
      const dy = wb.max.y - v.y;
      const score = dy * dy * 4 + dx * dx + dz * dz;
      if (score < bestScore) {
        bestScore = score;
        bestWorld = v.clone();
      }
    }
  });

  const chosenWorld = bestWorld ?? targetWorld;
  const local = part.worldToLocal(chosenWorld);
  return [local.x, local.y, local.z];
}

export interface PendingCalloutDraft {
  partId: number;
  partPath: string;
  localAnchor: [number, number, number];
  worldAnchor: THREE.Vector3;
  defaultCode?: string;
  defaultTitle: string;
  cursor2d: [number, number] | null;
}

export class CalloutController {
  readonly element: SVGSVGElement;
  visible = true;
  style: CalloutStyleConfig = { ...DEFAULT_CALLOUT_STYLE };
  tool: 'point' | 'note' | null = null;

  private items: CalloutItem[] = [];
  private activeViewId: string | null = null;
  private selectedId: string | null = null;
  private hoveredId: string | null = null;
  private hoverSnap: SnapPoint | null = null;
  private pending: PendingCalloutDraft | null = null;
  private lastProjected: ProjectedCallout2D[] = [];
  private nextId = 1;

  constructor(container: HTMLElement) {
    this.element = svgEl('svg', {
      class: 'sl-callout-overlay',
      width: '100%',
      height: '100%',
    });
    Object.assign(this.element.style, {
      position: 'absolute',
      inset: '0',
      width: '100%',
      height: '100%',
      pointerEvents: 'none',
      overflow: 'hidden',
      zIndex: '4',
    });
    container.appendChild(this.element);
  }

  setVisible(v: boolean): void {
    this.visible = v;
    if (!v) {
      this.hoveredId = null;
      this.lastProjected = [];
      if (!this.tool) this.element.replaceChildren();
    }
  }

  setStyle(patch: Partial<CalloutStyleConfig>): void {
    this.style = { ...this.style, ...patch };
    if (patch.fontSize !== undefined) this.style.fontSize = clamp(patch.fontSize, 9, 26);
    if (patch.lineWidth !== undefined) this.style.lineWidth = clamp(patch.lineWidth, 0.5, 4);
  }

  setActiveViewId(viewId: string | null): void {
    this.activeViewId = viewId;
  }

  getActiveViewId(): string | null {
    return this.activeViewId;
  }

  setTool(tool: 'point' | 'note' | null): void {
    this.tool = tool;
    this.pending = null;
    this.hoverSnap = null;
  }

  setHoverSnap(snap: SnapPoint | null): void {
    this.hoverSnap = snap;
  }

  isPlacingLeader(): boolean {
    return this.tool === 'point' && this.pending !== null;
  }

  cancelPending(): boolean {
    if (!this.pending) return false;
    this.pending = null;
    return true;
  }

  beginPointCallout(params: {
    partId: number;
    partPath: string;
    localAnchor: [number, number, number];
    worldAnchor: THREE.Vector3;
    defaultCode?: string;
    defaultTitle: string;
    cursor2d: [number, number];
  }): void {
    this.pending = { ...params };
  }

  updatePendingCursor(x: number, y: number): void {
    if (this.pending) this.pending.cursor2d = [x, y];
  }

  /** 第二次点击确认放置引线标注 */
  confirmPointCallout(
    camera: THREE.Camera,
    width: number,
    height: number,
    defaultLabelFallback = 'Part',
  ): CalloutItem | null {
    if (!this.pending) return null;
    const draft = this.pending;
    this.pending = null;

    camera.updateMatrixWorld();
    const vp = new THREE.Matrix4().multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    const isPersp = (camera as THREE.PerspectiveCamera).isPerspectiveCamera === true;
    const a2 = projectWorldPoint(draft.worldAnchor, vp.elements, width, height, isPersp);

    const refSpan = Math.max(240, Math.min(width, height));
    let dx = 68;
    let dy = -52;
    if (a2 && draft.cursor2d) {
      dx = draft.cursor2d[0] - a2[0];
      dy = draft.cursor2d[1] - a2[1];
      if (Math.hypot(dx, dy) < 14) {
        dx = 68;
        dy = -52;
      }
    }

    const item: CalloutItem = {
      id: `cal-${Date.now().toString(36)}-${this.nextId++}`,
      kind: 'point',
      partId: draft.partId,
      partPath: draft.partPath,
      localAnchor: draft.localAnchor,
      code: draft.defaultCode,
      title: draft.defaultTitle || defaultLabelFallback,
      detail: '',
      offset2d: [Math.round(dx * 10) / 10, Math.round(dy * 10) / 10],
      refSpan,
      showLeader: true,
      visible: true,
      viewId: this.activeViewId ?? undefined,
    };
    this.items.push(item);
    this.selectedId = item.id;
    return { ...item };
  }

  /** 在视口点击位置直接放置一条无引线工艺备注框 */
  addNoteCallout(nx: number, ny: number, defaultTitle: string): CalloutItem {
    const item: CalloutItem = {
      id: `cal-${Date.now().toString(36)}-${this.nextId++}`,
      kind: 'note',
      title: defaultTitle,
      detail: '',
      style: 'card',
      offset2d: [clamp(nx, 0.06, 0.94), clamp(ny, 0.06, 0.94)],
      showLeader: false,
      visible: true,
      viewId: this.activeViewId ?? undefined,
    };
    this.items.push(item);
    this.selectedId = item.id;
    return { ...item };
  }

  /** 直接批量添加或替换标注（如一键生成 A/B/C 零件编号或载入场景视图快照） */
  addItems(newItems: Omit<CalloutItem, 'id'>[], replaceAutoPartCodes = false): CalloutItem[] {
    if (replaceAutoPartCodes) {
      this.items = this.items.filter((it) => !(it.kind === 'part' && this.isItemInActiveView(it)));
    }
    const created: CalloutItem[] = [];
    for (const raw of newItems) {
      const item: CalloutItem = {
        ...raw,
        id: `cal-${Date.now().toString(36)}-${this.nextId++}`,
      };
      this.items.push(item);
      created.push({ ...item });
    }
    if (created.length === 1) this.selectedId = created[0].id;
    return created;
  }

  setAllItems(items: CalloutItem[]): void {
    this.items = items.map((it) => ({
      ...it,
      offset2d: [it.offset2d[0], it.offset2d[1]],
      localAnchor: it.localAnchor ? [it.localAnchor[0], it.localAnchor[1], it.localAnchor[2]] : undefined,
    }));
    if (this.selectedId && !this.items.some((i) => i.id === this.selectedId)) {
      this.selectedId = null;
    }
  }

  list(onlyActiveView = false): CalloutItem[] {
    const src = onlyActiveView ? this.items.filter((i) => this.isItemInActiveView(i)) : this.items;
    return src.map((i) => ({
      ...i,
      offset2d: [i.offset2d[0], i.offset2d[1]],
      localAnchor: i.localAnchor ? [i.localAnchor[0], i.localAnchor[1], i.localAnchor[2]] : undefined,
    }));
  }

  getItem(id: string): CalloutItem | null {
    const found = this.items.find((i) => i.id === id);
    return found ? { ...found, offset2d: [found.offset2d[0], found.offset2d[1]] } : null;
  }

  updateItem(id: string, patch: Partial<Omit<CalloutItem, 'id'>>): boolean {
    const idx = this.items.findIndex((i) => i.id === id);
    if (idx < 0) return false;
    const prev = this.items[idx];
    this.items[idx] = {
      ...prev,
      ...patch,
      offset2d: patch.offset2d ? [patch.offset2d[0], patch.offset2d[1]] : prev.offset2d,
      localAnchor: patch.localAnchor ? [patch.localAnchor[0], patch.localAnchor[1], patch.localAnchor[2]] : prev.localAnchor,
    };
    return true;
  }

  removeItem(id: string): boolean {
    const idx = this.items.findIndex((i) => i.id === id);
    if (idx < 0) return false;
    this.items.splice(idx, 1);
    if (this.selectedId === id) this.selectedId = null;
    if (this.hoveredId === id) this.hoveredId = null;
    return true;
  }

  clearActiveViewItems(): void {
    this.items = this.items.filter((i) => !this.isItemInActiveView(i));
    this.selectedId = null;
    this.hoveredId = null;
  }

  /** 仅清除当前视图页内一键批量生成的零件/图层标注（保留用户手动拉出的引线与备注框） */
  clearActiveViewAutoItems(): number {
    const beforeLen = this.items.length;
    this.items = this.items.filter((i) => !(i.kind === 'part' && this.isItemInActiveView(i)));
    const removed = beforeLen - this.items.length;
    if (this.selectedId && !this.items.some((i) => i.id === this.selectedId)) this.selectedId = null;
    if (this.hoveredId && !this.items.some((i) => i.id === this.hoveredId)) this.hoveredId = null;
    return removed;
  }

  clearAll(): void {
    this.items = [];
    this.pending = null;
    this.hoverSnap = null;
    this.selectedId = null;
    this.hoveredId = null;
    this.lastProjected = [];
    this.element.replaceChildren();
  }

  setSelectedId(id: string | null): boolean {
    if (this.selectedId === id) return false;
    this.selectedId = id;
    return true;
  }

  getSelectedId(): string | null {
    return this.selectedId;
  }

  setHoveredId(id: string | null): boolean {
    if (this.hoveredId === id) return false;
    this.hoveredId = id;
    return true;
  }

  getHoveredId(): string | null {
    return this.hoveredId;
  }

  isItemInActiveView(item: CalloutItem): boolean {
    if (!item.viewId || item.viewId === '*') return true;
    if (!this.activeViewId) return true;
    return item.viewId === this.activeViewId;
  }

  /** 命中测试：判断屏幕坐标是否落在某条标注卡片/文字框或引线上 */
  hitTest(x: number, y: number): ProjectedCallout2D | null {
    for (let i = this.lastProjected.length - 1; i >= 0; i--) {
      const c = this.lastProjected[i];
      if (c.pending) continue;
      const hw = c.box.w * 0.5 + 5;
      const hh = c.box.h * 0.5 + 5;
      if (Math.abs(x - c.box.cx) <= hw && Math.abs(y - c.box.cy) <= hh) {
        return c;
      }
    }
    return null;
  }

  /** 拖动某条标注卡片更新其屏幕偏移 */
  applyDragDelta(id: string, dxPx: number, dyPx: number, startOffset: [number, number], viewportWidth: number, viewportHeight: number): boolean {
    const item = this.items.find((i) => i.id === id);
    if (!item) return false;
    if (item.kind === 'note') {
      item.offset2d = [
        clamp(startOffset[0] + dxPx / Math.max(1, viewportWidth), 0.03, 0.97),
        clamp(startOffset[1] + dyPx / Math.max(1, viewportHeight), 0.03, 0.97),
      ];
      return true;
    }
    const curSpan = Math.max(120, Math.min(viewportWidth, viewportHeight));
    const refSpan = item.refSpan && item.refSpan > 50 ? item.refSpan : curSpan;
    const invRatio = refSpan / curSpan;
    item.offset2d = [
      Math.round((startOffset[0] + dxPx * invRatio) * 10) / 10,
      Math.round((startOffset[1] + dyPx * invRatio) * 10) / 10,
    ];
    item.refSpan = refSpan;
    return true;
  }

  /**
   * 一键左右两侧磁吸列对齐：
   * 将当前视图可见的带引线标注按锚点在模型中心左/右侧分列，按 Y 轴自上而下排序并均匀拉开间距，彻底消除引线交叉！
   */
  alignVisibleToColumns(params: {
    resolveObject: (item: CalloutItem) => THREE.Object3D | null;
    camera: THREE.Camera;
    width: number;
    height: number;
    modelBox: THREE.Box3 | null;
  }): number {
    const { resolveObject, camera, width, height, modelBox } = params;
    if (width < 120 || height < 120) return 0;

    camera.updateMatrixWorld();
    const vp = new THREE.Matrix4().multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    const vpE = vp.elements;
    const isPersp = (camera as THREE.PerspectiveCamera).isPerspectiveCamera === true;
    const proj = (v: THREE.Vector3) => projectWorldPoint(v, vpE, width, height, isPersp);

    let minModelX = width * 0.32;
    let maxModelX = width * 0.68;
    let centerX = width * 0.5;
    if (modelBox && !modelBox.isEmpty()) {
      let lo = Infinity;
      let hi = -Infinity;
      const tmp = new THREE.Vector3();
      for (let i = 0; i < 8; i++) {
        tmp.set(i & 1 ? modelBox.max.x : modelBox.min.x, i & 2 ? modelBox.max.y : modelBox.min.y, i & 4 ? modelBox.max.z : modelBox.min.z);
        const sc = proj(tmp);
        if (sc) {
          lo = Math.min(lo, sc[0]);
          hi = Math.max(hi, sc[0]);
        }
      }
      if (Number.isFinite(lo) && hi > lo) {
        minModelX = lo;
        maxModelX = hi;
        centerX = (lo + hi) * 0.5;
      }
    }

    const entries: { item: CalloutItem; anchor: [number, number]; curX: number }[] = [];
    for (const item of this.items) {
      if (!item.visible || !item.showLeader || item.kind === 'note' || !this.isItemInActiveView(item)) continue;
      if (!item.localAnchor) continue;
      const obj = resolveObject(item);
      if (!obj || !this.isObjectVisible(obj)) continue;
      const wPos = new THREE.Vector3(...item.localAnchor).applyMatrix4(obj.matrixWorld);
      const a2 = proj(wPos);
      if (!a2) continue;
      const curSpan = Math.min(width, height);
      const refSpan = item.refSpan && item.refSpan > 50 ? item.refSpan : curSpan;
      const curX = a2[0] + item.offset2d[0] * (curSpan / refSpan);
      entries.push({ item, anchor: a2, curX });
    }

    if (entries.length === 0) return 0;

    const leftColX = Math.max(88, minModelX - 78);
    const rightColX = Math.min(width - 88, maxModelX + 78);
    const leftGroup = entries.filter((e) => (Math.abs(e.curX - e.anchor[0]) > 20 ? e.curX < centerX : e.anchor[0] < centerX));
    const rightGroup = entries.filter((e) => !leftGroup.includes(e));

    const layoutColumn = (group: typeof entries, targetX: number) => {
      if (!group.length) return;
      group.sort((a, b) => a.anchor[1] - b.anchor[1]);
      const minGap = Math.max(38, this.style.fontSize * 3.0);
      const topLimit = 64;
      const bottomLimit = Math.max(topLimit + 40, height - 84);
      const ys = group.map((g) => clamp(g.anchor[1], topLimit, bottomLimit));
      // 自上而下推开防重叠
      for (let i = 1; i < ys.length; i++) {
        if (ys[i] < ys[i - 1] + minGap) ys[i] = ys[i - 1] + minGap;
      }
      // 超出底边时自下而上回推
      if (ys[ys.length - 1] > bottomLimit) {
        ys[ys.length - 1] = bottomLimit;
        for (let i = ys.length - 2; i >= 0; i--) {
          if (ys[i] > ys[i + 1] - minGap) ys[i] = Math.max(topLimit, ys[i + 1] - minGap);
        }
      }
      const curSpan = Math.min(width, height);
      for (let i = 0; i < group.length; i++) {
        const { item, anchor } = group[i];
        item.offset2d = [Math.round((targetX - anchor[0]) * 10) / 10, Math.round((ys[i] - anchor[1]) * 10) / 10];
        item.refSpan = curSpan;
      }
    };

    layoutColumn(leftGroup, leftColX);
    layoutColumn(rightGroup, rightColX);
    return entries.length;
  }

  private isObjectVisible(obj: THREE.Object3D): boolean {
    for (let cur: THREE.Object3D | null = obj; cur; cur = cur.parent) {
      if (!cur.visible) return false;
    }
    return true;
  }

  /** 将当前可见引线标注投影为 2D 矢量图元（供视口 SVG、高清截图 Canvas、SVG 与矢量 PDF 导出复用） */
  projectForCamera(params: {
    resolveObject: (item: CalloutItem) => THREE.Object3D | null;
    camera: THREE.Camera;
    width: number;
    height: number;
    colorCtx: DimensionColorContext;
    includePending?: boolean;
    interactive?: boolean;
  }): ProjectedCallout2D[] {
    const { resolveObject, camera, width, height, colorCtx, includePending = false, interactive = false } = params;
    if (!this.visible && !includePending) return [];
    if (width < 12 || height < 12) return [];

    camera.updateMatrixWorld();
    const vp = new THREE.Matrix4().multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    const vpE = vp.elements;
    const isPersp = (camera as THREE.PerspectiveCamera).isPerspectiveCamera === true;
    const proj = (v: THREE.Vector3) => projectWorldPoint(v, vpE, width, height, isPersp);

    const curSpan = Math.min(width, height);
    const smallScale = curSpan < 420 ? clamp(curSpan / 420, 0.78, 0.94) : 1;
    const out: ProjectedCallout2D[] = [];

    if (this.visible) {
      for (const item of this.items) {
        if (!item.visible || !this.isItemInActiveView(item)) continue;
        const built = this.projectSingleItem(item, resolveObject, proj, width, height, curSpan, smallScale, colorCtx, interactive);
        if (built) out.push(built);
      }
    }

    if (includePending && this.pending && this.pending.cursor2d) {
      const a2 = proj(this.pending.worldAnchor);
      if (a2) {
        const previewItem: CalloutItem = {
          id: '__pending_callout__',
          kind: 'point',
          code: this.pending.defaultCode,
          title: this.pending.defaultTitle || '…',
          offset2d: [this.pending.cursor2d[0] - a2[0], this.pending.cursor2d[1] - a2[1]],
          refSpan: curSpan,
          showLeader: true,
          visible: true,
        };
        const built = this.buildProjectedGeometry(previewItem, a2, this.pending.cursor2d[0], this.pending.cursor2d[1], smallScale, colorCtx, false, false, true);
        if (built) out.push(built);
      }
    }

    return out;
  }

  private projectSingleItem(
    item: CalloutItem,
    resolveObject: (item: CalloutItem) => THREE.Object3D | null,
    proj: (v: THREE.Vector3) => [number, number] | null,
    width: number,
    height: number,
    curSpan: number,
    scale: number,
    colorCtx: DimensionColorContext,
    interactive: boolean,
  ): ProjectedCallout2D | null {
    const selected = interactive && this.selectedId === item.id;
    const hovered = interactive && this.hoveredId === item.id;

    if (item.kind === 'note') {
      const cx = item.offset2d[0] * width;
      const cy = item.offset2d[1] * height;
      return this.buildProjectedGeometry(item, null, cx, cy, scale, colorCtx, selected, hovered, false);
    }

    if (!item.localAnchor) return null;
    const obj = resolveObject(item);
    if (!obj || !this.isObjectVisible(obj)) return null;
    const worldPos = new THREE.Vector3(...item.localAnchor).applyMatrix4(obj.matrixWorld);
    const a2 = proj(worldPos);
    if (!a2) return null;

    const refSpan = item.refSpan && item.refSpan > 50 ? item.refSpan : curSpan;
    const ratio = curSpan / refSpan;
    const cx = a2[0] + item.offset2d[0] * ratio;
    const cy = a2[1] + item.offset2d[1] * ratio;

    return this.buildProjectedGeometry(item, a2, cx, cy, scale, colorCtx, selected, hovered, false);
  }

  private buildProjectedGeometry(
    item: CalloutItem,
    anchor2d: [number, number] | null,
    cx: number,
    cy: number,
    scale: number,
    colorCtx: DimensionColorContext,
    selected: boolean,
    hovered: boolean,
    pending: boolean,
  ): ProjectedCallout2D | null {
    const preset: CalloutStylePreset = item.kind === 'note' ? 'card' : (item.style ?? this.style.preset);
    const palette = resolveCalloutPalette(item.color, this.style, preset, colorCtx);
    const fontSize = Math.max(9.5, this.style.fontSize * scale);
    const detailFontSize = Math.max(8.5, fontSize * 0.84);
    const lineWidth = Math.max(0.8, this.style.lineWidth * scale);

    const codeStr = item.code?.trim() || '';
    const rawTitle = item.title.trim();
    const titleLines = splitCalloutLines(rawTitle, 26, 2);
    const detailLines = preset === 'balloon' ? [] : splitCalloutLines(item.detail, 32, 4);

    if (!codeStr && !titleLines.length && !detailLines.length) return null;

    let boxW = 0;
    let boxH = 0;
    let radius = 6 * scale;

    if (preset === 'balloon') {
      const badgeLabel = codeStr && rawTitle && rawTitle !== codeStr ? `${codeStr} ${rawTitle}` : codeStr || rawTitle;
      const textW = estimateCalloutLineWidth(badgeLabel, fontSize * 1.05, true);
      const minD = Math.ceil(fontSize * 1.85);
      boxH = minD;
      boxW = Math.max(minD, textW + Math.ceil(fontSize * 0.9));
      radius = boxH * 0.5;
      titleLines.length = 0;
      titleLines.push(badgeLabel);
    } else {
      const padX = (preset === 'card' ? 11 : 7) * scale;
      const padY = (preset === 'card' ? 7 : 4.5) * scale;
      const lineGap = 3.5 * scale;
      const codeExtraW = codeStr ? estimateCalloutLineWidth(codeStr, fontSize * 0.92, true) + 14 * scale : 0;

      let maxTitleW = 0;
      titleLines.forEach((line, idx) => {
        const w = estimateCalloutLineWidth(line, fontSize, true) + (idx === 0 ? codeExtraW : 0);
        if (w > maxTitleW) maxTitleW = w;
      });
      if (!titleLines.length && codeExtraW > 0) maxTitleW = codeExtraW;

      let maxDetailW = 0;
      for (const dl of detailLines) {
        const w = estimateCalloutLineWidth(dl, detailFontSize, false);
        if (w > maxDetailW) maxDetailW = w;
      }

      const titleRows = Math.max(titleLines.length, codeStr ? 1 : 0);
      const titleH = titleRows > 0 ? titleRows * fontSize * 1.26 + (titleRows - 1) * 2 * scale : 0;
      const detailH = detailLines.length > 0 ? detailLines.length * detailFontSize * 1.32 + (detailLines.length - 1) * 1.5 * scale : 0;
      const dividerGap = titleH > 0 && detailH > 0 ? (preset === 'leader' ? 7 * scale : lineGap + 2 * scale) : 0;

      boxW = Math.max(32 * scale, Math.ceil(Math.max(maxTitleW, maxDetailW) + padX * 2));
      boxH = Math.max(22 * scale, Math.ceil(titleH + detailH + dividerGap + padY * 2));
      radius = preset === 'card' ? 7 * scale : 4 * scale;
    }

    const segments: CalloutLeaderSegment2D[] = [];
    let terminator: ProjectedCallout2D['terminator'];

    if (item.showLeader && anchor2d) {
      const [ax, ay] = anchor2d;
      const distCenter = Math.hypot(cx - ax, cy - ay);
      if (distCenter > 4) {
        const goRight = cx >= ax;
        const termSize = this.style.terminator === 'dot' ? Math.max(2.6, lineWidth * 2.1) : Math.max(7.5, fontSize * 0.72);

        if (preset === 'balloon') {
          const vx = cx - ax;
          const vy = cy - ay;
          const len = Math.hypot(vx, vy) || 1;
          const ux = vx / len;
          const uy = vy / len;
          // 停在胶囊/圆框边缘
          const edgeR = Math.min(boxW, boxH) * 0.5;
          const ex = cx - ux * Math.min(edgeR, len * 0.65);
          const ey = cy - uy * Math.min(edgeR, len * 0.65);
          segments.push({ x1: ax, y1: ay, x2: ex, y2: ey });
          terminator = { x: ax, y: ay, dx: -ux, dy: -uy, kind: this.style.terminator, size: termSize };
        } else if (preset === 'leader') {
          // 经典工程折线引线：斜引线 → 贯穿标题下方的水平肩线（若有详情则自然落在肩线下方！）
          const hasDetail = detailLines.length > 0;
          const titleRows = Math.max(titleLines.length, codeStr ? 1 : 0);
          const padY = 4.5 * scale;
          const shoulderY = hasDetail
            ? cy - boxH * 0.5 + padY + titleRows * fontSize * 1.26 + 3.5 * scale
            : cy + boxH * 0.5 - 1 * scale;
          const kneeX = goRight ? cx - boxW * 0.5 - 6 * scale : cx + boxW * 0.5 + 6 * scale;
          const endX = goRight ? cx + boxW * 0.5 : cx - boxW * 0.5;
          const vx = kneeX - ax;
          const vy = shoulderY - ay;
          const len = Math.hypot(vx, vy) || 1;
          segments.push(
            { x1: ax, y1: ay, x2: kneeX, y2: shoulderY },
            { x1: kneeX, y1: shoulderY, x2: endX, y2: shoulderY },
          );
          terminator = { x: ax, y: ay, dx: -vx / len, dy: -vy / len, kind: this.style.terminator, size: termSize };
        } else {
          // 现代卡片风格：斜引线 + 短水平折肩接入卡片侧边中点
          const sideX = goRight ? cx - boxW * 0.5 : cx + boxW * 0.5;
          const kneeX = goRight ? sideX - 14 * scale : sideX + 14 * scale;
          const kneeY = cy;
          const vx = kneeX - ax;
          const vy = kneeY - ay;
          const len = Math.hypot(vx, vy) || 1;
          segments.push(
            { x1: ax, y1: ay, x2: kneeX, y2: kneeY },
            { x1: kneeX, y1: kneeY, x2: sideX, y2: kneeY },
          );
          terminator = { x: ax, y: ay, dx: -vx / len, dy: -vy / len, kind: this.style.terminator, size: termSize };
        }
      }
    }

    return {
      id: item.id,
      kind: item.kind,
      style: preset,
      showLeader: item.showLeader,
      pending,
      selected,
      hovered,
      ...palette,
      lineWidth,
      fontSize,
      detailFontSize,
      anchor2d,
      terminator,
      segments,
      box: { cx, cy, w: boxW, h: boxH, radius },
      code: preset === 'balloon' ? undefined : codeStr || undefined,
      titleLines,
      detailLines,
    };
  }

  /** 主视口实时渲染（含吸附准星预览） */
  render(params: {
    resolveObject: (item: CalloutItem) => THREE.Object3D | null;
    camera: THREE.Camera;
    width: number;
    height: number;
    colorCtx: DimensionColorContext;
  }): void {
    const projected = this.projectForCamera({
      ...params,
      includePending: true,
      interactive: true,
    });
    this.lastProjected = projected;
    renderCalloutsToSvg(this.element, projected, true);

    if (this.tool === 'point' && !this.pending && this.hoverSnap) {
      params.camera.updateMatrixWorld();
      const vp = new THREE.Matrix4().multiplyMatrices(params.camera.projectionMatrix, params.camera.matrixWorldInverse);
      const isPersp = (params.camera as THREE.PerspectiveCamera).isPerspectiveCamera === true;
      const hp = projectWorldPoint(this.hoverSnap.world, vp.elements, params.width, params.height, isPersp);
      if (hp) {
        const accent = params.colorCtx.accentColor || '#0d7cff';
        this.element.appendChild(
          svgEl('circle', {
            cx: f2(hp[0]),
            cy: f2(hp[1]),
            r: 5.5,
            fill: accent,
            'fill-opacity': 0.25,
            stroke: accent,
            'stroke-width': 1.8,
          }),
        );
      }
    }
  }

  dispose(): void {
    this.clearAll();
    this.element.remove();
  }
}

/** 计算一条标注内部各行与编号徽章的精确局部排版坐标（供 SVG、Canvas 2D、PDF 矢量文字 1:1 共用） */
export interface CalloutTextLayout {
  showBoxBg: boolean;
  showBoxBorder: boolean;
  codePill?: { x: number; y: number; w: number; h: number; text: string; fontSize: number };
  titles: { x: number; y: number; text: string; fontSize: number; align: 'left' | 'center' }[];
  details: { x: number; y: number; text: string; fontSize: number }[];
}

export function computeCalloutTextLayout(c: ProjectedCallout2D, scale = 1): CalloutTextLayout {
  const { cx, cy, w, h } = c.box;
  const fs = c.fontSize * scale;
  const dfs = c.detailFontSize * scale;

  if (c.style === 'balloon') {
    const showBg = c.showLeader;
    return {
      showBoxBg: showBg,
      showBoxBorder: showBg,
      titles: [{ x: cx, y: cy, text: c.titleLines[0] ?? '', fontSize: fs * 1.04, align: 'center' }],
      details: [],
    };
  }

  const padX = (c.style === 'card' ? 11 : 7) * scale;
  const padY = (c.style === 'card' ? 7 : 4.5) * scale;
  const left = cx - w * 0.5 + padX;
  let curY = cy - h * 0.5 + padY;

  let codePill: CalloutTextLayout['codePill'];
  let firstLineLeft = left;
  if (c.code) {
    const cfs = fs * 0.86;
    const cw = Math.max(cfs * 1.45, estimateCalloutLineWidth(c.code, cfs, true) + 9 * scale);
    const ch = fs * 1.24;
    codePill = { x: left, y: curY, w: cw, h: ch, text: c.code, fontSize: cfs };
    firstLineLeft = left + cw + 5 * scale;
  }

  const titles: CalloutTextLayout['titles'] = [];
  const titleRows = Math.max(c.titleLines.length, c.code ? 1 : 0);
  for (let i = 0; i < c.titleLines.length; i++) {
    const rowMidY = curY + fs * 0.63;
    titles.push({
      x: i === 0 ? firstLineLeft : left,
      y: rowMidY,
      text: c.titleLines[i],
      fontSize: fs,
      align: 'left',
    });
    curY += fs * 1.26 + (i < c.titleLines.length - 1 ? 2 * scale : 0);
  }
  if (c.titleLines.length === 0 && titleRows > 0) {
    curY += fs * 1.26;
  }

  if (c.detailLines.length > 0 && titleRows > 0) {
    curY += c.style === 'leader' ? 7 * scale : 5.5 * scale;
  }

  const details: CalloutTextLayout['details'] = [];
  for (let i = 0; i < c.detailLines.length; i++) {
    details.push({
      x: left,
      y: curY + dfs * 0.66,
      text: c.detailLines[i],
      fontSize: dfs,
    });
    curY += dfs * 1.32 + (i < c.detailLines.length - 1 ? 1.5 * scale : 0);
  }

  return {
    showBoxBg: c.style === 'card',
    showBoxBorder: c.style === 'card',
    codePill,
    titles,
    details,
  };
}

/** 将引线标注集合渲染到视口或辅助视图的 `<svg>` 容器 */
export function renderCalloutsToSvg(svg: SVGSVGElement, callouts: ProjectedCallout2D[], interactive = false): void {
  svg.replaceChildren();
  for (const c of callouts) {
    const g = svgEl('g', {
      'data-callout-id': c.id,
      opacity: c.pending ? '0.78' : '1',
    });

    const accentStroke = c.selected ? '#ff8a1f' : c.hovered && interactive ? '#0d7cff' : c.color;
    const lw = c.selected || (c.hovered && interactive) ? c.lineWidth + 0.5 : c.lineWidth;

    for (const seg of c.segments) {
      g.appendChild(
        svgEl('line', {
          x1: f2(seg.x1),
          y1: f2(seg.y1),
          x2: f2(seg.x2),
          y2: f2(seg.y2),
          stroke: accentStroke,
          'stroke-width': f2(lw),
          'stroke-linecap': 'round',
          'stroke-linejoin': 'round',
        }),
      );
    }

    if (c.terminator) {
      const t = c.terminator;
      if (t.kind === 'dot') {
        g.appendChild(
          svgEl('circle', {
            cx: f2(t.x),
            cy: f2(t.y),
            r: f2(t.size),
            fill: accentStroke,
          }),
        );
      } else {
        const bx = t.x - t.dx * t.size;
        const by = t.y - t.dy * t.size;
        const nx = -t.dy;
        const ny = t.dx;
        const hw = t.size * 0.36;
        g.appendChild(
          svgEl('polygon', {
            points: `${f2(t.x)},${f2(t.y)} ${f2(bx + nx * hw)},${f2(by + ny * hw)} ${f2(bx - nx * hw)},${f2(by - ny * hw)}`,
            fill: accentStroke,
          }),
        );
      }
    }

    const layout = computeCalloutTextLayout(c, 1);
    const { cx, cy, w, h, radius } = c.box;

    if (layout.showBoxBg || c.selected || (c.hovered && interactive)) {
      g.appendChild(
        svgEl('rect', {
          x: f2(cx - w * 0.5),
          y: f2(cy - h * 0.5),
          width: f2(w),
          height: f2(h),
          rx: f2(radius),
          fill: layout.showBoxBg ? c.bgFill : 'rgba(255, 255, 255, 0.72)',
          stroke: c.selected ? '#ff8a1f' : c.hovered && interactive ? '#0d7cff' : layout.showBoxBorder ? c.borderColor : 'none',
          'stroke-width': c.selected ? 1.8 : 1.2,
        }),
      );
    }

    if (layout.codePill) {
      const cp = layout.codePill;
      g.appendChild(
        svgEl('rect', {
          x: f2(cp.x),
          y: f2(cp.y),
          width: f2(cp.w),
          height: f2(cp.h),
          rx: f2(Math.min(4, cp.h * 0.35)),
          fill: c.codeBg,
        }),
      );
      const ct = svgEl('text', {
        x: f2(cp.x + cp.w * 0.5),
        y: f2(cp.y + cp.h * 0.52),
        fill: c.codeFg,
        'font-size': f2(cp.fontSize),
        'font-weight': '700',
        'font-family': DIM_FONT_FAMILY,
        'text-anchor': 'middle',
        'dominant-baseline': 'central',
      });
      ct.textContent = cp.text;
      g.appendChild(ct);
    }

    for (const t of layout.titles) {
      const attrs: Record<string, string | number> = {
        x: f2(t.x),
        y: f2(t.y),
        fill: c.textColor,
        'font-size': f2(t.fontSize),
        'font-weight': c.style === 'balloon' ? '700' : '600',
        'font-family': DIM_FONT_FAMILY,
        'text-anchor': t.align === 'center' ? 'middle' : 'start',
        'dominant-baseline': 'central',
      };
      // 无底板模式下给文字加柔和白边描边光晕，防止黑字压在模型边线上看不清
      if (!layout.showBoxBg) {
        attrs.stroke = 'rgba(255, 255, 255, 0.88)';
        attrs['stroke-width'] = 3.2;
        attrs['paint-order'] = 'stroke';
        attrs['stroke-linejoin'] = 'round';
      }
      const el = svgEl('text', attrs);
      el.textContent = t.text;
      g.appendChild(el);
    }

    for (const d of layout.details) {
      const attrs: Record<string, string | number> = {
        x: f2(d.x),
        y: f2(d.y),
        fill: c.subTextColor,
        'font-size': f2(d.fontSize),
        'font-weight': '400',
        'font-family': DIM_FONT_FAMILY,
        'text-anchor': 'start',
        'dominant-baseline': 'central',
      };
      if (!layout.showBoxBg) {
        attrs.stroke = 'rgba(255, 255, 255, 0.85)';
        attrs['stroke-width'] = 2.6;
        attrs['paint-order'] = 'stroke';
        attrs['stroke-linejoin'] = 'round';
      }
      const el = svgEl('text', attrs);
      el.textContent = d.text;
      g.appendChild(el);
    }

    svg.appendChild(g);
  }
}

/** 将引线标注绘制到离屏 Canvas 2D（供高清截图、复制 PNG、框选出图与栅格 PDF 共用） */
export function drawCalloutsToCanvas(
  ctx: CanvasRenderingContext2D,
  callouts: ProjectedCallout2D[],
  offsetX = 0,
  offsetY = 0,
  pixelScale = 1,
): void {
  if (!callouts.length) return;
  ctx.save();
  for (const c of callouts) {
    if (c.pending) continue;
    const X = (x: number) => offsetX + x * pixelScale;
    const Y = (y: number) => offsetY + y * pixelScale;

    if (c.segments.length) {
      ctx.strokeStyle = c.color;
      ctx.lineWidth = c.lineWidth * pixelScale;
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      ctx.beginPath();
      for (const seg of c.segments) {
        ctx.moveTo(X(seg.x1), Y(seg.y1));
        ctx.lineTo(X(seg.x2), Y(seg.y2));
      }
      ctx.stroke();
    }

    if (c.terminator) {
      const t = c.terminator;
      ctx.fillStyle = c.color;
      ctx.beginPath();
      if (t.kind === 'dot') {
        ctx.arc(X(t.x), Y(t.y), t.size * pixelScale, 0, Math.PI * 2);
      } else {
        const bx = t.x - t.dx * t.size;
        const by = t.y - t.dy * t.size;
        const nx = -t.dy;
        const ny = t.dx;
        const hw = t.size * 0.36;
        ctx.moveTo(X(t.x), Y(t.y));
        ctx.lineTo(X(bx + nx * hw), Y(by + ny * hw));
        ctx.lineTo(X(bx - nx * hw), Y(by - ny * hw));
        ctx.closePath();
      }
      ctx.fill();
    }

    const layout = computeCalloutTextLayout(c, 1);
    const { cx, cy, w, h, radius } = c.box;

    if (layout.showBoxBg) {
      ctx.beginPath();
      ctx.roundRect(X(cx - w * 0.5), Y(cy - h * 0.5), w * pixelScale, h * pixelScale, radius * pixelScale);
      ctx.fillStyle = c.bgFill;
      ctx.fill();
      if (layout.showBoxBorder) {
        ctx.strokeStyle = c.borderColor;
        ctx.lineWidth = 1.15 * pixelScale;
        ctx.stroke();
      }
    }

    if (layout.codePill) {
      const cp = layout.codePill;
      ctx.beginPath();
      ctx.roundRect(X(cp.x), Y(cp.y), cp.w * pixelScale, cp.h * pixelScale, Math.min(4, cp.h * 0.35) * pixelScale);
      ctx.fillStyle = c.codeBg;
      ctx.fill();
      ctx.font = `700 ${(cp.fontSize * pixelScale).toFixed(1)}px ${DIM_FONT_FAMILY}`;
      ctx.fillStyle = c.codeFg;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(cp.text, X(cp.x + cp.w * 0.5), Y(cp.y + cp.h * 0.52));
    }

    for (const t of layout.titles) {
      ctx.font = `${c.style === 'balloon' ? 700 : 600} ${(t.fontSize * pixelScale).toFixed(1)}px ${DIM_FONT_FAMILY}`;
      ctx.textAlign = t.align === 'center' ? 'center' : 'left';
      ctx.textBaseline = 'middle';
      if (!layout.showBoxBg) {
        ctx.strokeStyle = 'rgba(255, 255, 255, 0.88)';
        ctx.lineWidth = 3 * pixelScale;
        ctx.lineJoin = 'round';
        ctx.strokeText(t.text, X(t.x), Y(t.y));
      }
      ctx.fillStyle = c.textColor;
      ctx.fillText(t.text, X(t.x), Y(t.y));
    }

    for (const d of layout.details) {
      ctx.font = `400 ${(d.fontSize * pixelScale).toFixed(1)}px ${DIM_FONT_FAMILY}`;
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      if (!layout.showBoxBg) {
        ctx.strokeStyle = 'rgba(255, 255, 255, 0.85)';
        ctx.lineWidth = 2.4 * pixelScale;
        ctx.lineJoin = 'round';
        ctx.strokeText(d.text, X(d.x), Y(d.y));
      }
      ctx.fillStyle = c.subTextColor;
      ctx.fillText(d.text, X(d.x), Y(d.y));
    }
  }
  ctx.restore();
}
