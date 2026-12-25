import type { Viewer } from '@shibalens/core';
import { bulgeArcInfo, tessellateEllipse2D, tessellateSpline } from '@shibalens/loaders/dxf';
import { computeSmartGuides } from './align';
import { buildPolarArrayCopies, buildRectangularArrayCopies } from './array';
import { findOpenEndpoints } from './autoClose';
import { analyzeMillability } from './cncTools';
import type { CadDocument } from './document';
import { applyCncFilletPreview, collectManualCornerHandles, previewBatchFillet, previewCncFillet } from './fillet';
import {
  add,
  arcFrom3Points,
  ccwSweep,
  dist,
  entitiesBBox,
  entityBBox,
  len,
  makePolygonVertices,
  makeRectVertices,
  makeSlotVertices,
  norm,
  normAngle,
  pointToArcDist,
  pointToSegmentDist,
  rotatePt,
  scaleV,
  sub,
} from './geometry2d';
import { offsetEntity } from './offset';
import { analyzeDuplicates } from './overkill';
import {
  bendPolylineSegmentToPoint,
  deleteNodeFromPath,
  deleteVertexFromPolyline,
  insertNodeOnPath,
  insertVertexOnPolyline,
  segmentControlPoints,
  splitPolylineAtVertex,
  togglePathNodeSmooth,
} from './pen';
import { applyOrtho, findSnap } from './snap';
import {
  applyChamfer,
  applyExtend,
  applyTrim,
  type ChamferPreview,
  type ExtendPreview,
  previewChamfer,
  previewExtend,
  previewTrim,
  type TrimPreview,
} from './trimExtend';
import type {
  BBox,
  CadBezierNode,
  CadEntity,
  CadPathEntity,
  CadSheetConfig,
  CadTool,
  CadWorkMode,
  CncFilletType,
  FilletBatchScope,
  FilletInteractionMode,
  FilletTargetPreview,
  GripPoint,
  MillabilityReport,
  OverkillAnalysis,
  PolarArrayOptions,
  RectArrayOptions,
  SmartGuideLine,
  SnapResult,
  Vec2,
} from './types';

/** 亮色背景下把高明度 CAD 图层色（黄、青、荧光绿等）压暗以保证对比度，不改写文档原始颜色 */
export function adjustCadColorForLightBg(hex: string): string {
  const m = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(hex.trim());
  if (!m) return hex;
  const raw = m[1];
  const full = raw.length === 3 ? raw.replace(/(.)/g, '$1$1') : raw;
  const r = parseInt(full.slice(0, 2), 16) / 255;
  const g = parseInt(full.slice(2, 4), 16) / 255;
  const b = parseInt(full.slice(4, 6), 16) / 255;
  const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  if (lum <= 0.52) return hex;

  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  let h = 0;
  let s = 0;
  const l = Math.min((max + min) / 2, 0.4);
  if (max !== min) {
    const d = max - min;
    const origL = (max + min) / 2;
    s = origL > 0.5 ? d / (2 - max - min) : d / (max + min);
    if (max === r) h = (g - b) / d + (g < b ? 6 : 0);
    else if (max === g) h = (b - r) / d + 2;
    else h = (r - g) / d + 4;
    h /= 6;
  }

  let r2: number;
  let g2: number;
  let b2: number;
  if (s === 0) {
    r2 = g2 = b2 = l;
  } else {
    const hue2rgb = (p: number, q: number, t: number) => {
      let tt = t;
      if (tt < 0) tt += 1;
      if (tt > 1) tt -= 1;
      if (tt < 1 / 6) return p + (q - p) * 6 * tt;
      if (tt < 1 / 2) return q;
      if (tt < 2 / 3) return p + (q - p) * (2 / 3 - tt) * 6;
      return p;
    };
    const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
    const p = 2 * l - q;
    r2 = hue2rgb(p, q, h + 1 / 3);
    g2 = hue2rgb(p, q, h);
    b2 = hue2rgb(p, q, h - 1 / 3);
  }
  const toHex = (v: number) => Math.round(Math.min(1, Math.max(0, v)) * 255).toString(16).padStart(2, '0');
  return `#${toHex(r2)}${toHex(g2)}${toHex(b2)}`;
}

const makeSvgCursor = (svg: string, hx: number, hy: number, fallback = 'crosshair') =>
  `url("data:image/svg+xml,${encodeURIComponent(svg)}") ${hx} ${hy}, ${fallback}`;

const CURSOR_PEN = makeSvgCursor(
  '<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none"><path d="M4 4l13 5-5 3-3 5-5-13z" fill="#0f172a" stroke="#f8fafc" stroke-width="1.6" stroke-linejoin="round"/><circle cx="4" cy="4" r="1.5" fill="#38bdf8"/></svg>',
  4,
  4,
);
const CURSOR_TRIM = makeSvgCursor(
  '<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none"><circle cx="7" cy="17" r="3" stroke="#f8fafc" stroke-width="1.6"/><circle cx="17" cy="17" r="3" stroke="#f8fafc" stroke-width="1.6"/><path d="M8.5 14.5L17 4M15.5 14.5L7 4" stroke="#ef4444" stroke-width="2" stroke-linecap="round"/></svg>',
  12,
  10,
);
const CURSOR_MATCH = makeSvgCursor(
  '<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none"><path d="M4 20l4-1 9-9-3-3-9 9-1 4z" fill="#38bdf8" stroke="#0f172a" stroke-width="1.4"/><path d="M13 6l5 5" stroke="#f8fafc" stroke-width="2" stroke-linecap="round"/></svg>',
  4,
  20,
);
const CURSOR_ROTATE = makeSvgCursor(
  '<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none"><path d="M19 10a7 7 0 1 0-2.5 5.4" stroke="#38bdf8" stroke-width="2" stroke-linecap="round"/><path d="M16 7l3.5 3.2-4.2.8" fill="#38bdf8"/></svg>',
  12,
  12,
  'grab',
);

export interface CadEditorSyncState {
  tool: CadTool;
  activeLayer: string;
  selectedIds: number[];
  dirty: boolean;
  canUndo: boolean;
  canRedo: boolean;
  docVersion: number;
  cursor: [number, number] | null;
  filletHint: string | null;
}

export interface CadEditorConfig {
  sessionMode?: 'edit' | 'nest';
  workMode: CadWorkMode;
  tool: CadTool;
  activeLayer: string;
  snapEnabled: boolean;
  ortho: boolean;
  gridVisible: boolean;
  gridStep: number;
  nudgeStep: number;
  filletType: CncFilletType;
  filletMode: FilletInteractionMode;
  filletScope: FilletBatchScope;
  filletRadius: number;
  filletClearance: number;
  offsetDistance: number;
  polygonSides: number;
  chamferDist: number;
  sheet: CadSheetConfig;
  millToolDia: number;
  showMillability: boolean;
  showOpenEndpoints: boolean;
  duplicateHighlight: boolean;
  arrayPreview: { mode: 'rect' | 'polar'; rect: RectArrayOptions; polar: PolarArrayOptions } | null;
}

export interface CadEditorCallbacks {
  onStateChange(patch: Partial<CadEditorSyncState>): void;
  onToolChange(tool: CadTool): void;
  onToggleOrtho(): void;
  onToggleSnap?(): void;
  onToggleGrid?(): void;
  onSaveDxf(): void;
  onContextMenu(menu: { x: number; y: number; cadX: number; cadY: number } | null): void;
  onPickPolarCenter?(pt: Vec2): void;
  onRequestText?(pt: Vec2): void;
  onCmdBufferChange?(buf: string): void;
  onRunCommand?(raw: string): void;
  onMeasureResult?(res: { dist: number; dx: number; dy: number; angleDeg: number } | null): void;
  onSelectedNodesChange?(nodes: { entityId: number; index: number }[]): void;
  onGroupSelection?(): void;
  onUngroupSelection?(): void;
}

export class CadEditorController {
  private readonly canvas: HTMLCanvasElement;
  private readonly ctx: CanvasRenderingContext2D;
  private readonly container: HTMLElement;
  private readonly resizeObserver: ResizeObserver;
  private readonly unsubCamera: () => void;

  selectedIds = new Set<number>();
  private clipboard: CadEntity[] = [];
  private config: CadEditorConfig;

  private rawCursor: Vec2 | null = null;
  private effectiveCursor: Vec2 | null = null;
  private snap: SnapResult | null = null;
  private spaceDown = false;
  private spacePanMoved = false;
  private panDrag: { lastX: number; lastY: number } | null = null;
  private rightDown: { x: number; y: number } | null = null;

  // 交互状态机
  private dragState:
    | { kind: 'marquee'; startClient: Vec2; curClient: Vec2; startCad: Vec2; curCad: Vec2; additive: boolean }
    | { kind: 'moveSelection'; startCad: Vec2; curCad: Vec2; dx: number; dy: number; dupCopy: boolean }
    | { kind: 'grip'; entityId: number; gripIndex: number; curCad: Vec2 }
    | {
        kind: 'transformBox';
        mode: 'nw' | 'n' | 'ne' | 'e' | 'se' | 's' | 'sw' | 'w' | 'rot';
        startBox: BBox;
        anchor: Vec2;
        startPt: Vec2;
        curPt: Vec2;
        shiftKey: boolean;
      }
    | { kind: 'nodeVertex'; entityId: number; index: number; curCad: Vec2 }
    | { kind: 'nodeHandle'; entityId: number; index: number; handle: 'in' | 'out'; curCad: Vec2; breakSymmetry: boolean }
    | { kind: 'nodeBend'; entityId: number; segIndex: number; curCad: Vec2 }
    | null = null;

  private drawPoints: Vec2[] = [];
  private penNodes: CadBezierNode[] = [];
  private penDraggingLastNode = false;
  private selectedNodes: { entityId: number; index: number }[] = [];
  private smartGuides: SmartGuideLine[] = [];
  private trimPreview: TrimPreview | null = null;
  private extendPreview: ExtendPreview | null = null;
  private chamferPreview: ChamferPreview | null = null;
  private matchSourceLayer: string | null = null;
  private cmdBuffer = '';
  private pointerScreen: Vec2 | null = null;
  private pointerOverUi = false;
  private hoveredEntityId: number | null = null;
  private lastMiddleDownTs = 0;

  private transformStep:
    | { kind: 'move' | 'copy' | 'rotate' | 'mirror' | 'scale'; pts: Vec2[] }
    | { kind: 'offset'; targetId: number | null }
    | null = null;

  private filletPreview: FilletTargetPreview | null = null;
  private cachedDuplicateAnalysis: OverkillAnalysis | null = null;
  private cachedOpenEndpoints: Vec2[] | null = null;
  private cachedMillability: MillabilityReport | null = null;
  private rafPending = false;
  private disposed = false;

  constructor(
    private readonly viewer: Viewer,
    readonly doc: CadDocument,
    initialConfig: CadEditorConfig,
    private readonly callbacks: CadEditorCallbacks,
  ) {
    this.config = { ...initialConfig };
    this.container = viewer.getContainer();
    this.canvas = document.createElement('canvas');
    this.canvas.className = 'cad-editor-canvas';
    Object.assign(this.canvas.style, {
      position: 'absolute',
      inset: '0',
      width: '100%',
      height: '100%',
      pointerEvents: 'none',
      zIndex: '2',
    });
    this.container.appendChild(this.canvas);
    this.ctx = this.canvas.getContext('2d')!;

    this.resizeObserver = new ResizeObserver(() => this.resize());
    this.resizeObserver.observe(this.container);
    this.resize();

    this.unsubCamera = this.viewer.events.on('camera', () => this.scheduleDraw());

    this.container.addEventListener('pointerdown', this.onPointerDown, { capture: true });
    this.container.addEventListener('pointerleave', this.onPointerLeave);
    window.addEventListener('pointermove', this.onPointerMove);
    window.addEventListener('pointerup', this.onPointerUp);
    this.container.addEventListener('dblclick', this.onDoubleClick);
    this.container.addEventListener('contextmenu', this.onContextMenu);
    window.addEventListener('keydown', this.onKeyDown);
    window.addEventListener('keyup', this.onKeyUp);

    this.updateCanvasCursor();
    this.scheduleDraw();
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.unsubCamera();
    this.resizeObserver.disconnect();
    this.container.removeEventListener('pointerdown', this.onPointerDown, { capture: true });
    this.container.removeEventListener('pointerleave', this.onPointerLeave);
    window.removeEventListener('pointermove', this.onPointerMove);
    window.removeEventListener('pointerup', this.onPointerUp);
    this.container.removeEventListener('dblclick', this.onDoubleClick);
    this.container.removeEventListener('contextmenu', this.onContextMenu);
    window.removeEventListener('keydown', this.onKeyDown);
    window.removeEventListener('keyup', this.onKeyUp);
    this.container.style.cursor = '';
    this.canvas.remove();
  }

  updateConfig(patch: Partial<CadEditorConfig>): void {
    const prevTool = this.config.tool;
    const prevDup = this.config.duplicateHighlight;
    const prevOpen = this.config.showOpenEndpoints;
    const prevMillDia = this.config.millToolDia;
    const prevMillShow = this.config.showMillability;
    this.config = { ...this.config, ...patch };
    if (patch.tool && patch.tool !== prevTool) {
      this.resetInteractiveState();
    }
    if (this.config.duplicateHighlight && !prevDup) this.invalidateDiagnostics();
    if (this.config.showOpenEndpoints && !prevOpen) this.invalidateDiagnostics();
    if ((this.config.showMillability && !prevMillShow) || this.config.millToolDia !== prevMillDia) {
      this.cachedMillability = null;
    }
    if (this.config.tool === 'fillet' && this.config.filletMode === 'manual' && this.rawCursor) {
      this.updateFilletPreview(this.rawCursor);
    } else {
      this.filletPreview = null;
      this.callbacks.onStateChange({ filletHint: null });
    }
    this.updateCanvasCursor();
    this.scheduleDraw();
  }

  invalidateDiagnostics(): void {
    this.cachedDuplicateAnalysis = null;
    this.cachedOpenEndpoints = null;
    this.cachedMillability = null;
  }

  notifyDocMutated(): void {
    this.invalidateDiagnostics();
    this.pruneSelection();
    this.callbacks.onStateChange({
      dirty: this.doc.dirty,
      canUndo: this.doc.canUndo(),
      canRedo: this.doc.canRedo(),
      selectedIds: [...this.selectedIds],
      docVersion: Date.now(),
    });
    this.scheduleDraw();
  }

  private pruneSelection(): void {
    const existing = new Set(this.doc.entities.map((e) => e.id));
    for (const id of [...this.selectedIds]) {
      if (!existing.has(id)) this.selectedIds.delete(id);
    }
  }

  setSelection(ids: number[]): void {
    this.selectedIds = new Set(ids);
    this.selectedNodes = [];
    this.callbacks.onSelectedNodesChange?.([]);
    this.callbacks.onStateChange({ selectedIds: [...this.selectedIds] });
    this.scheduleDraw();
  }

  getSelectedNodes(): { entityId: number; index: number }[] {
    return [...this.selectedNodes];
  }

  getViewportCenter(): Vec2 {
    const rect = this.container.getBoundingClientRect();
    const c = this.viewer.screenToCad2D(rect.left + rect.width * 0.5, rect.top + rect.height * 0.5);
    return c ? { x: c[0], y: c[1] } : { x: 0, y: 0 };
  }

  deleteSelectedNodes(): number {
    if (!this.selectedNodes.length) return 0;
    const byEntity = new Map<number, number[]>();
    for (const sn of this.selectedNodes) {
      const list = byEntity.get(sn.entityId) ?? [];
      list.push(sn.index);
      byEntity.set(sn.entityId, list);
    }
    let deleted = 0;
    this.doc.saveUndo();
    for (const [eid, indices] of byEntity) {
      const ent = this.doc.getEntity(eid);
      if (!ent || !this.doc.isLayerEditable(ent.layer)) continue;
      // 从大到小删避免索引位移
      const sorted = [...new Set(indices)].sort((a, b) => b - a);
      for (const idx of sorted) {
        if (ent.type === 'LWPOLYLINE' && deleteVertexFromPolyline(ent, idx)) deleted++;
        else if (ent.type === 'PATH' && deleteNodeFromPath(ent, idx)) deleted++;
      }
    }
    this.selectedNodes = [];
    this.callbacks.onSelectedNodesChange?.([]);
    if (deleted > 0) this.notifyDocMutated();
    return deleted;
  }

  toggleSelectedNodesSmooth(): boolean {
    if (!this.selectedNodes.length) return false;
    let changed = false;
    this.doc.saveUndo();
    for (const sn of this.selectedNodes) {
      const ent = this.doc.getEntity(sn.entityId);
      if (ent?.type === 'PATH' && this.doc.isLayerEditable(ent.layer)) {
        togglePathNodeSmooth(ent, sn.index);
        changed = true;
      }
    }
    if (changed) this.notifyDocMutated();
    return changed;
  }

  splitSelectedPolylineAtNode(): boolean {
    if (this.selectedNodes.length !== 1) return false;
    const { entityId, index } = this.selectedNodes[0];
    const ent = this.doc.getEntity(entityId);
    if (!ent || ent.type !== 'LWPOLYLINE' || !this.doc.isLayerEditable(ent.layer)) return false;
    const parts = splitPolylineAtVertex(ent, index);
    if (!parts || !parts.length) return false;
    this.doc.saveUndo();
    this.doc.removeEntities([ent.id], false);
    const created = this.doc.addEntities(
      parts.map((verts) => ({
        type: 'LWPOLYLINE',
        layer: ent.layer,
        colorNumber: ent.colorNumber,
        trueColor: ent.trueColor,
        lineTypeName: ent.lineTypeName,
        vertices: verts,
        closed: false,
      })),
      false,
    );
    this.selectedNodes = [];
    this.callbacks.onSelectedNodesChange?.([]);
    this.setSelection(created.map((c) => c.id));
    this.notifyDocMutated();
    return true;
  }

  resetInteractiveState(): void {
    this.drawPoints = [];
    this.penNodes = [];
    this.penDraggingLastNode = false;
    this.transformStep = null;
    this.dragState = null;
    this.smartGuides = [];
    this.trimPreview = null;
    this.extendPreview = null;
    this.chamferPreview = null;
    this.filletPreview = null;
    if (this.config.tool !== 'node') {
      this.selectedNodes = [];
      this.callbacks.onSelectedNodesChange?.([]);
    }
    this.callbacks.onStateChange({ filletHint: null });
    this.scheduleDraw();
  }

  undo(): void {
    if (!this.doc.undo()) return;
    this.resetInteractiveState();
    this.notifyDocMutated();
  }

  redo(): void {
    if (!this.doc.redo()) return;
    this.resetInteractiveState();
    this.notifyDocMutated();
  }

  escape(): void {
    if (this.cmdBuffer) {
      this.cmdBuffer = '';
      this.callbacks.onCmdBufferChange?.('');
      return;
    }
    if (this.drawPoints.length || this.penNodes.length || this.transformStep || this.dragState) {
      this.resetInteractiveState();
      return;
    }
    if (this.config.tool !== 'select') {
      this.callbacks.onToolChange('select');
      return;
    }
    if (this.selectedIds.size > 0) {
      this.setSelection([]);
    }
  }

  fitAll(): void {
    const box = entitiesBBox(this.doc.orderedVisibleEntities());
    if (box) {
      const pad = Math.max(box.maxX - box.minX, box.maxY - box.minY, 10) * 0.08;
      this.viewer.fitCadBounds(box.minX - pad, box.minY - pad, box.maxX + pad, box.maxY + pad, true);
    } else {
      this.viewer.fitCadBounds(-100, -100, 100, 100, true);
    }
  }

  focusPoint(pt: Vec2): void {
    const box = entitiesBBox(this.doc.orderedVisibleEntities());
    const span = box ? Math.max(box.maxX - box.minX, box.maxY - box.minY, 20) * 0.12 : 25;
    this.viewer.fitCadBounds(pt.x - span, pt.y - span, pt.x + span, pt.y + span, true);
  }

  /** 支持底栏精确坐标 / 相对坐标 / 长度输入 */
  submitCommandInput(raw: string): boolean {
    const text = raw.trim();
    if (!text) return false;
    const stepPts = this.transformStep && this.transformStep.kind !== 'offset' ? this.transformStep.pts : null;
    const ref = this.drawPoints[this.drawPoints.length - 1] ?? stepPts?.[0] ?? null;

    // 解析坐标：x,y 或 @dx,dy 或 @len<deg
    let pt: Vec2 | null = null;
    let scalar: number | null = null;

    if (text.startsWith('@') && text.includes('<')) {
      const m = /^@([^<]+)<(.+)$/.exec(text);
      if (m) {
        const d = Number(m[1]);
        const deg = Number(m[2]);
        if (Number.isFinite(d) && Number.isFinite(deg)) {
          const base = ref ?? { x: 0, y: 0 };
          const rad = (deg * Math.PI) / 180;
          pt = { x: base.x + Math.cos(rad) * d, y: base.y + Math.sin(rad) * d };
        }
      }
    } else if (text.includes(',')) {
      const rel = text.startsWith('@');
      const parts = (rel ? text.slice(1) : text).split(',').map((s) => Number(s.trim()));
      if (parts.length === 2 && Number.isFinite(parts[0]) && Number.isFinite(parts[1])) {
        if (rel && ref) pt = { x: ref.x + parts[0], y: ref.y + parts[1] };
        else pt = { x: parts[0], y: parts[1] };
      }
    } else {
      const v = Number(text);
      if (Number.isFinite(v)) scalar = v;
    }

    if (scalar !== null) {
      if ((this.config.tool === 'line' || this.config.tool === 'polyline') && ref) {
        const dir = this.effectiveCursor && dist(this.effectiveCursor, ref) > 1e-6 ? norm(sub(this.effectiveCursor, ref)) : { x: 1, y: 0 };
        pt = add(ref, scaleV(dir, scalar));
      } else if (this.config.tool === 'circle' && this.drawPoints.length === 1 && scalar > 0) {
        const c = this.drawPoints[0];
        this.doc.addEntity({ type: 'CIRCLE', layer: this.config.activeLayer, center: c, radius: scalar });
        this.drawPoints = [];
        this.notifyDocMutated();
        return true;
      } else if (this.config.tool === 'polygon' && this.drawPoints.length === 1 && scalar > 0) {
        const c = this.drawPoints[0];
        const dir = this.effectiveCursor && dist(this.effectiveCursor, c) > 1e-6 ? norm(sub(this.effectiveCursor, c)) : { x: 1, y: 0 };
        const radPt = add(c, scaleV(dir, scalar));
        this.doc.addEntity({
          type: 'LWPOLYLINE',
          layer: this.config.activeLayer,
          vertices: makePolygonVertices(c, radPt, this.config.polygonSides),
          closed: true,
        });
        this.drawPoints = [];
        this.notifyDocMutated();
        return true;
      } else if (this.config.tool === 'slot' && this.drawPoints.length === 1) {
        const c1 = this.drawPoints[0];
        const dir = this.effectiveCursor && dist(this.effectiveCursor, c1) > 1e-6 ? norm(sub(this.effectiveCursor, c1)) : { x: 1, y: 0 };
        pt = add(c1, scaleV(dir, scalar));
      } else if (this.config.tool === 'slot' && this.drawPoints.length === 2 && scalar > 0) {
        const verts = makeSlotVertices(this.drawPoints[0], this.drawPoints[1], scalar);
        this.doc.addEntity({ type: 'LWPOLYLINE', layer: this.config.activeLayer, vertices: verts, closed: true });
        this.drawPoints = [];
        this.notifyDocMutated();
        return true;
      } else if (this.config.tool === 'rotate' && stepPts?.length === 1) {
        this.doc.rotateEntities(this.selectedIds, stepPts[0], (scalar * Math.PI) / 180);
        this.transformStep = null;
        this.notifyDocMutated();
        return true;
      } else if (this.config.tool === 'scale' && stepPts?.length === 1 && scalar > 0) {
        this.doc.scaleEntities(this.selectedIds, stepPts[0], scalar);
        this.transformStep = null;
        this.notifyDocMutated();
        return true;
      } else if ((this.config.tool === 'move' || this.config.tool === 'copy') && stepPts?.length === 1) {
        const base = stepPts[0];
        const dir = this.effectiveCursor && dist(this.effectiveCursor, base) > 1e-6 ? norm(sub(this.effectiveCursor, base)) : { x: 1, y: 0 };
        pt = add(base, scaleV(dir, scalar));
      }
    }

    if (pt) {
      this.handleToolClick(pt, false);
      this.scheduleDraw();
      return true;
    }
    return false;
  }

  // ───────────────────────── 事件处理 ─────────────────────────

  private resize(): void {
    const rect = this.container.getBoundingClientRect();
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = Math.max(1, Math.round(rect.width * dpr));
    const h = Math.max(1, Math.round(rect.height * dpr));
    if (this.canvas.width !== w || this.canvas.height !== h) {
      this.canvas.width = w;
      this.canvas.height = h;
    }
    this.scheduleDraw();
  }

  private getRefPoint(): Vec2 | null {
    if (this.drawPoints.length) return this.drawPoints[this.drawPoints.length - 1];
    if (this.transformStep && this.transformStep.kind !== 'offset' && this.transformStep.pts.length) {
      return this.transformStep.pts[0];
    }
    return null;
  }

  private resolveCursor(clientX: number, clientY: number, shiftKey: boolean): Vec2 | null {
    const c = this.viewer.screenToCad2D(clientX, clientY);
    if (!c) return null;
    const raw = { x: c[0], y: c[1] };
    this.rawCursor = raw;
    const ortho = this.config.ortho || (shiftKey && this.config.tool !== 'select');
    const ref = this.getRefPoint();
    const exclude = this.dragState?.kind === 'moveSelection' ? this.selectedIds : undefined;
    const snap = findSnap(this.doc, raw, this.viewer.cadPixelsPerUnit(), {
      osnap: this.config.snapEnabled,
      gridSnap: this.config.gridVisible && this.config.snapEnabled,
      gridStep: this.config.gridStep,
      ortho,
      refPoint: ref,
      excludeIds: exclude,
    });
    this.snap = snap;
    const eff = snap ? snap.point : ortho ? applyOrtho(raw, ref) : raw;
    this.effectiveCursor = eff;
    this.callbacks.onStateChange({ cursor: [eff.x, eff.y] });
    return eff;
  }

  private updateFilletPreview(pt: Vec2): void {
    const tol = 14 / Math.max(this.viewer.cadPixelsPerUnit(), 1e-6);
    const prev = previewCncFillet(
      this.doc,
      pt,
      this.config.filletType,
      this.config.filletRadius,
      this.config.filletClearance,
      tol,
    );
    this.filletPreview = prev;
    let hint: string | null = null;
    if (prev && !prev.valid && prev.reason === 'edgeTooShort' && prev.maxRadius !== undefined) {
      hint = `Rmax <= ${prev.maxRadius.toFixed(2)}`;
    }
    this.callbacks.onStateChange({ filletHint: hint });
  }

  private findGripAt(pt: Vec2): GripPoint | null {
    const tol = 8 / Math.max(this.viewer.cadPixelsPerUnit(), 1e-6);
    for (const id of this.selectedIds) {
      for (const g of this.doc.getGrips(id)) {
        if (dist(pt, g.point) <= tol) return g;
      }
    }
    return null;
  }

  private getTransformHandles(box: BBox): {
    mode: 'nw' | 'n' | 'ne' | 'e' | 'se' | 's' | 'sw' | 'w' | 'rot';
    pt: Vec2;
    anchor: Vec2;
  }[] {
    const cx = (box.minX + box.maxX) * 0.5;
    const cy = (box.minY + box.maxY) * 0.5;
    const rotStem = 22 / Math.max(this.viewer.cadPixelsPerUnit(), 1e-6);
    return [
      { mode: 'nw', pt: { x: box.minX, y: box.maxY }, anchor: { x: box.maxX, y: box.minY } },
      { mode: 'n', pt: { x: cx, y: box.maxY }, anchor: { x: cx, y: box.minY } },
      { mode: 'ne', pt: { x: box.maxX, y: box.maxY }, anchor: { x: box.minX, y: box.minY } },
      { mode: 'e', pt: { x: box.maxX, y: cy }, anchor: { x: box.minX, y: cy } },
      { mode: 'se', pt: { x: box.maxX, y: box.minY }, anchor: { x: box.minX, y: box.maxY } },
      { mode: 's', pt: { x: cx, y: box.minY }, anchor: { x: cx, y: box.maxY } },
      { mode: 'sw', pt: { x: box.minX, y: box.minY }, anchor: { x: box.maxX, y: box.maxY } },
      { mode: 'w', pt: { x: box.minX, y: cy }, anchor: { x: box.maxX, y: cy } },
      { mode: 'rot', pt: { x: cx, y: box.maxY + rotStem }, anchor: { x: cx, y: cy } },
    ];
  }

  private computeBoxScaleAndAngle(ds: {
    mode: 'nw' | 'n' | 'ne' | 'e' | 'se' | 's' | 'sw' | 'w' | 'rot';
    startBox: BBox;
    anchor: Vec2;
    startPt: Vec2;
    curPt: Vec2;
    shiftKey: boolean;
  }): { sx: number; sy: number; angleRad: number } {
    if (ds.mode === 'rot') {
      const a0 = Math.atan2(ds.startPt.y - ds.anchor.y, ds.startPt.x - ds.anchor.x);
      const a1 = Math.atan2(ds.curPt.y - ds.anchor.y, ds.curPt.x - ds.anchor.x);
      let dAng = a1 - a0;
      if (ds.shiftKey) {
        const snap = (15 * Math.PI) / 180;
        dAng = Math.round(dAng / snap) * snap;
      }
      return { sx: 1, sy: 1, angleRad: dAng };
    }
    const origW = Math.max(1e-4, ds.startBox.maxX - ds.startBox.minX);
    const origH = Math.max(1e-4, ds.startBox.maxY - ds.startBox.minY);
    let sx = 1;
    let sy = 1;
    if (ds.mode.includes('e') || ds.mode.includes('w')) {
      const signX = ds.mode.includes('e') ? 1 : -1;
      sx = Math.max(0.05, ((ds.curPt.x - ds.anchor.x) * signX) / origW);
    }
    if (ds.mode.includes('n') || ds.mode.includes('s')) {
      const signY = ds.mode.includes('n') ? 1 : -1;
      sy = Math.max(0.05, ((ds.curPt.y - ds.anchor.y) * signY) / origH);
    }
    if (ds.shiftKey && ds.mode.length === 2) {
      const uni = Math.max(sx, sy);
      sx = uni;
      sy = uni;
    }
    return { sx, sy, angleRad: 0 };
  }

  private getPolylineSegmentMidpoint(a: { x: number; y: number; bulge?: number }, b: { x: number; y: number }): Vec2 {
    if (a.bulge && Math.abs(a.bulge) > 1e-7) {
      const info = bulgeArcInfo([a.x, a.y], [b.x, b.y], a.bulge);
      if (info) {
        const midAng = info.startAngle + info.sweep * 0.5;
        return { x: info.cx + Math.cos(midAng) * info.radius, y: info.cy + Math.sin(midAng) * info.radius };
      }
    }
    return { x: (a.x + b.x) * 0.5, y: (a.y + b.y) * 0.5 };
  }

  private handleNodePointerDown(pt: Vec2, e: PointerEvent): void {
    const tol = 8 / Math.max(this.viewer.cadPixelsPerUnit(), 1e-6);

    // 1. 若选中实体中包含 PATH，优先检测其贝塞尔手柄与锚点
    for (const id of this.selectedIds) {
      const ent = this.doc.getEntity(id);
      if (!ent || !this.doc.isLayerEditable(ent.layer)) continue;

      if (ent.type === 'PATH') {
        for (let i = 0; i < ent.nodes.length; i++) {
          const n = ent.nodes[i];
          if (n.inHandle && dist(pt, n.inHandle) <= tol) {
            this.selectedNodes = [{ entityId: ent.id, index: i }];
            this.callbacks.onSelectedNodesChange?.(this.getSelectedNodes());
            this.dragState = {
              kind: 'nodeHandle',
              entityId: ent.id,
              index: i,
              handle: 'in',
              curCad: n.inHandle,
              breakSymmetry: e.altKey,
            };
            this.scheduleDraw();
            return;
          }
          if (n.outHandle && dist(pt, n.outHandle) <= tol) {
            this.selectedNodes = [{ entityId: ent.id, index: i }];
            this.callbacks.onSelectedNodesChange?.(this.getSelectedNodes());
            this.dragState = {
              kind: 'nodeHandle',
              entityId: ent.id,
              index: i,
              handle: 'out',
              curCad: n.outHandle,
              breakSymmetry: e.altKey,
            };
            this.scheduleDraw();
            return;
          }
        }
        for (let i = 0; i < ent.nodes.length; i++) {
          const n = ent.nodes[i];
          if (dist(pt, n) <= tol) {
            this.selectedNodes = [{ entityId: ent.id, index: i }];
            this.callbacks.onSelectedNodesChange?.(this.getSelectedNodes());
            this.dragState = { kind: 'nodeVertex', entityId: ent.id, index: i, curCad: pt };
            this.scheduleDraw();
            return;
          }
        }
        // Alt+点击边：插入节点
        if (e.altKey || e.shiftKey) {
          const cnt = ent.closed ? ent.nodes.length : ent.nodes.length - 1;
          for (let i = 0; i < cnt; i++) {
            const a = ent.nodes[i];
            const b = ent.nodes[(i + 1) % ent.nodes.length];
            const d = pointToSegmentDist(pt, a, b);
            if (d.dist <= tol * 1.4) {
              this.doc.saveUndo();
              const newIdx = insertNodeOnPath(ent, i, Math.max(0.05, Math.min(0.95, d.t)));
              this.selectedNodes = [{ entityId: ent.id, index: newIdx }];
              this.callbacks.onSelectedNodesChange?.(this.getSelectedNodes());
              this.notifyDocMutated();
              return;
            }
          }
        }
      } else if (ent.type === 'LWPOLYLINE' && ent.vertices.length >= 2) {
        const n = ent.vertices.length;
        // 先检测顶点
        for (let i = 0; i < n; i++) {
          if (dist(pt, ent.vertices[i]) <= tol) {
            this.selectedNodes = [{ entityId: ent.id, index: i }];
            this.callbacks.onSelectedNodesChange?.(this.getSelectedNodes());
            this.dragState = { kind: 'nodeVertex', entityId: ent.id, index: i, curCad: pt };
            this.scheduleDraw();
            return;
          }
        }
        // 再检测边中点菱形（拖拽直接拉弯为圆弧！）
        const cnt = ent.closed ? n : n - 1;
        for (let i = 0; i < cnt; i++) {
          const a = ent.vertices[i];
          const b = ent.vertices[(i + 1) % n];
          const mid = this.getPolylineSegmentMidpoint(a, b);
          if (dist(pt, mid) <= tol) {
            this.dragState = { kind: 'nodeBend', entityId: ent.id, segIndex: i, curCad: mid };
            this.scheduleDraw();
            return;
          }
        }
        // Alt/Shift+点击边：插入顶点
        if (e.altKey || e.shiftKey) {
          for (let i = 0; i < cnt; i++) {
            const a = ent.vertices[i];
            const b = ent.vertices[(i + 1) % n];
            let onEdge = false;
            if (a.bulge && Math.abs(a.bulge) > 1e-7) {
              const info = bulgeArcInfo([a.x, a.y], [b.x, b.y], a.bulge);
              if (info && pointToArcDist(pt, info.cx, info.cy, info.radius, info.startAngle, info.sweep) <= tol * 1.4) {
                onEdge = true;
              }
            } else if (pointToSegmentDist(pt, a, b).dist <= tol * 1.4) {
              onEdge = true;
            }
            if (onEdge) {
              this.doc.saveUndo();
              const newIdx = insertVertexOnPolyline(ent, i, pt);
              this.selectedNodes = [{ entityId: ent.id, index: newIdx }];
              this.callbacks.onSelectedNodesChange?.(this.getSelectedNodes());
              this.notifyDocMutated();
              return;
            }
          }
        }
      }
    }

    // 2. 否则尝试选中新图形进入顶点编辑
    const hit = this.doc.hitTest(pt, tol);
    if (hit) {
      this.setSelection([hit.id]);
    } else {
      this.selectedNodes = [];
      this.callbacks.onSelectedNodesChange?.([]);
    }
    this.scheduleDraw();
  }

  private finishPenPath(closed: boolean): void {
    if (this.penNodes.length < 2) {
      this.penNodes = [];
      this.penDraggingLastNode = false;
      this.scheduleDraw();
      return;
    }
    const created = this.doc.addEntity({
      type: 'PATH',
      layer: this.config.activeLayer,
      nodes: this.penNodes.map((n) => ({
        x: n.x,
        y: n.y,
        smooth: n.smooth,
        ...(n.inHandle ? { inHandle: { ...n.inHandle } } : {}),
        ...(n.outHandle ? { outHandle: { ...n.outHandle } } : {}),
      })),
      closed,
    });
    this.penNodes = [];
    this.penDraggingLastNode = false;
    this.setSelection([created.id]);
    this.notifyDocMutated();
  }

  private updateModifyHoverPreview(pt: Vec2): void {
    const tol = 10 / Math.max(this.viewer.cadPixelsPerUnit(), 1e-6);
    if (this.config.tool === 'trim') {
      this.trimPreview = previewTrim(this.doc, pt, tol);
    } else {
      this.trimPreview = null;
    }
    if (this.config.tool === 'extend') {
      this.extendPreview = previewExtend(this.doc, pt, tol);
    } else {
      this.extendPreview = null;
    }
    if (this.config.tool === 'chamfer') {
      this.chamferPreview = previewChamfer(this.doc, pt, this.config.chamferDist, this.config.chamferDist, tol);
    } else {
      this.chamferPreview = null;
    }
  }

  private readonly onPointerLeave = (): void => {
    this.pointerScreen = null;
    this.hoveredEntityId = null;
    this.container.style.cursor = '';
    this.scheduleDraw();
  };

  private updateCanvasCursor(shiftKey = false, altKey = false): void {
    if (this.pointerOverUi) {
      this.container.style.cursor = '';
      return;
    }
    if (this.panDrag) {
      this.container.style.cursor = 'grabbing';
      return;
    }
    if (this.spaceDown) {
      this.container.style.cursor = 'grab';
      return;
    }
    if (this.config.workMode === 'cad') {
      // CAD 工程模式下使用高精自绘十字光标 + 拾取框，隐藏系统箭头
      this.container.style.cursor = 'none';
      return;
    }

    const pt = this.effectiveCursor;
    const tol = 7 / Math.max(this.viewer.cadPixelsPerUnit(), 1e-6);

    switch (this.config.tool) {
      case 'select': {
        if (this.dragState?.kind === 'moveSelection') {
          this.container.style.cursor = altKey ? 'copy' : 'move';
          return;
        }
        if (this.dragState?.kind === 'transformBox') {
          const m = this.dragState.mode;
          if (m === 'rot') this.container.style.cursor = CURSOR_ROTATE;
          else if (m === 'nw' || m === 'se') this.container.style.cursor = 'nwse-resize';
          else if (m === 'ne' || m === 'sw') this.container.style.cursor = 'nesw-resize';
          else if (m === 'n' || m === 's') this.container.style.cursor = 'ns-resize';
          else this.container.style.cursor = 'ew-resize';
          return;
        }
        if (pt && this.selectedIds.size > 0 && !shiftKey) {
          const box = entitiesBBox(this.doc.getEntities(this.selectedIds));
          if (box) {
            for (const h of this.getTransformHandles(box)) {
              if (dist(pt, h.pt) <= tol * 1.15) {
                if (h.mode === 'rot') this.container.style.cursor = CURSOR_ROTATE;
                else if (h.mode === 'nw' || h.mode === 'se') this.container.style.cursor = 'nwse-resize';
                else if (h.mode === 'ne' || h.mode === 'sw') this.container.style.cursor = 'nesw-resize';
                else if (h.mode === 'n' || h.mode === 's') this.container.style.cursor = 'ns-resize';
                else this.container.style.cursor = 'ew-resize';
                return;
              }
            }
          }
          if (this.findGripAt(pt)) {
            this.container.style.cursor = 'pointer';
            return;
          }
        }
        if (this.hoveredEntityId !== null && this.selectedIds.has(this.hoveredEntityId)) {
          this.container.style.cursor = altKey ? 'copy' : 'move';
          return;
        }
        this.container.style.cursor = 'default';
        return;
      }
      case 'node':
        this.container.style.cursor = altKey || shiftKey ? 'copy' : this.hoveredEntityId !== null ? 'pointer' : 'default';
        return;
      case 'pen':
        this.container.style.cursor = CURSOR_PEN;
        return;
      case 'trim':
        this.container.style.cursor = CURSOR_TRIM;
        return;
      case 'matchProp':
        this.container.style.cursor = CURSOR_MATCH;
        return;
      case 'text':
        this.container.style.cursor = 'text';
        return;
      case 'move':
        this.container.style.cursor = 'move';
        return;
      case 'copy':
        this.container.style.cursor = 'copy';
        return;
      default:
        this.container.style.cursor = 'crosshair';
    }
  }

  private readonly onPointerDown = (e: PointerEvent): void => {
    // 忽略浮在画布上的面板/菜单点击
    const target = e.target as HTMLElement | null;
    if (target && target.closest('.panel, .cad-toolbar, .cad-hud, .cad-ctx-menu, .topbar, .window-titlebar, .cad-sub-flyout')) return;

    this.callbacks.onContextMenu(null);

    if (e.button === 1) {
      const now = performance.now();
      if (now - this.lastMiddleDownTs < 340) {
        this.lastMiddleDownTs = 0;
        this.fitAll();
      } else {
        this.lastMiddleDownTs = now;
      }
      return;
    }

    if (e.button === 2) {
      this.rightDown = { x: e.clientX, y: e.clientY };
      return;
    }

    if (e.button !== 0) return;

    if (this.spaceDown) {
      this.panDrag = { lastX: e.clientX, lastY: e.clientY };
      this.spacePanMoved = true;
      this.updateCanvasCursor(e.shiftKey, e.altKey);
      return;
    }

    const pt = this.resolveCursor(e.clientX, e.clientY, e.shiftKey);
    if (!pt) return;

    if (this.config.tool === 'node') {
      this.handleNodePointerDown(pt, e);
      return;
    }

    if (this.config.tool === 'pen') {
      const tol = 9 / Math.max(this.viewer.cadPixelsPerUnit(), 1e-6);
      if (this.penNodes.length >= 2 && dist(pt, this.penNodes[0]) <= tol) {
        this.finishPenPath(true);
        return;
      }
      this.penNodes.push({ x: pt.x, y: pt.y, smooth: false });
      this.penDraggingLastNode = true;
      this.scheduleDraw();
      return;
    }

    if (this.config.tool === 'select') {
      const tol = 7 / Math.max(this.viewer.cadPixelsPerUnit(), 1e-6);

      // 设计模式下优先命中自由变换包围盒控制点
      if (this.config.workMode === 'design' && this.selectedIds.size > 0 && !e.shiftKey) {
        const box = entitiesBBox(this.doc.getEntities(this.selectedIds));
        if (box) {
          for (const h of this.getTransformHandles(box)) {
            if (dist(pt, h.pt) <= tol * 1.15) {
              this.dragState = {
                kind: 'transformBox',
                mode: h.mode,
                startBox: box,
                anchor: h.anchor,
                startPt: pt,
                curPt: pt,
                shiftKey: e.shiftKey,
              };
              this.scheduleDraw();
              return;
            }
          }
        }
      }

      // CAD 工程模式（或未点中变换框时）先看是否点中夹点
      if (!e.shiftKey) {
        const grip = this.findGripAt(pt);
        if (grip) {
          this.dragState = { kind: 'grip', entityId: grip.entityId, gripIndex: grip.gripIndex, curCad: pt };
          this.scheduleDraw();
          return;
        }
      }

      const hit = this.doc.hitTest(pt, tol);
      if (hit) {
        const groupIds = this.doc.expandGroupSelection([hit.id]);
        if (e.shiftKey) {
          const has = this.selectedIds.has(hit.id);
          for (const gid of groupIds) {
            if (has) this.selectedIds.delete(gid);
            else this.selectedIds.add(gid);
          }
          this.callbacks.onStateChange({ selectedIds: [...this.selectedIds] });
        } else {
          if (!this.selectedIds.has(hit.id)) {
            this.selectedIds = new Set(groupIds);
            this.callbacks.onStateChange({ selectedIds: [...this.selectedIds] });
          }
          if (this.doc.isLayerEditable(hit.layer)) {
            this.dragState = {
              kind: 'moveSelection',
              startCad: pt,
              curCad: pt,
              dx: 0,
              dy: 0,
              dupCopy: e.altKey && this.config.workMode === 'design',
            };
          }
        }
      } else {
        if (!e.shiftKey) this.setSelection([]);
        const rect = this.container.getBoundingClientRect();
        const client = { x: e.clientX - rect.left, y: e.clientY - rect.top };
        this.dragState = {
          kind: 'marquee',
          startClient: client,
          curClient: client,
          startCad: pt,
          curCad: pt,
          additive: e.shiftKey,
        };
      }
      this.scheduleDraw();
      return;
    }

    if (this.config.tool === 'fillet') {
      const cursor = this.rawCursor ?? pt;
      if (this.config.filletMode === 'manual') {
        this.updateFilletPreview(cursor);
        if (this.filletPreview?.valid) {
          const ok = applyCncFilletPreview(this.doc, this.filletPreview, this.config.filletRadius, this.config.filletClearance);
          if (ok) {
            this.filletPreview = null;
            this.notifyDocMutated();
            if (this.rawCursor) this.updateFilletPreview(this.rawCursor);
          }
          return;
        }
        // 未点中角点时：仍允许单击图形或拖框选择左侧图形
        if (this.filletPreview && !this.filletPreview.valid) return;
      }

      const tol = 8 / Math.max(this.viewer.cadPixelsPerUnit(), 1e-6);
      const hit = this.doc.hitTest(pt, tol);
      if (hit) {
        if (e.shiftKey) {
          if (this.selectedIds.has(hit.id)) this.selectedIds.delete(hit.id);
          else this.selectedIds.add(hit.id);
          this.callbacks.onStateChange({ selectedIds: [...this.selectedIds] });
        } else {
          this.setSelection(this.doc.expandGroupSelection([hit.id]));
        }
      } else {
        if (!e.shiftKey) this.setSelection([]);
        const rect = this.container.getBoundingClientRect();
        const client = { x: e.clientX - rect.left, y: e.clientY - rect.top };
        this.dragState = {
          kind: 'marquee',
          startClient: client,
          curClient: client,
          startCad: pt,
          curCad: pt,
          additive: e.shiftKey,
        };
      }
      this.scheduleDraw();
      return;
    }

    this.handleToolClick(pt, e.shiftKey);
    this.scheduleDraw();
  };

  private readonly onPointerMove = (e: PointerEvent): void => {
    const target = e.target as HTMLElement | null;
    this.pointerOverUi = !!(target && target.closest('.panel, .cad-toolbar, .cad-hud, .cad-ctx-menu, .topbar, .window-titlebar, .cad-sub-flyout'));

    const rect = this.container.getBoundingClientRect();
    if (
      e.clientX >= rect.left &&
      e.clientX <= rect.right &&
      e.clientY >= rect.top &&
      e.clientY <= rect.bottom
    ) {
      this.pointerScreen = { x: e.clientX - rect.left, y: e.clientY - rect.top };
    } else {
      this.pointerScreen = null;
    }

    if (this.panDrag) {
      const dx = e.clientX - this.panDrag.lastX;
      const dy = e.clientY - this.panDrag.lastY;
      if (Math.hypot(dx, dy) > 2) this.spacePanMoved = true;
      this.panDrag.lastX = e.clientX;
      this.panDrag.lastY = e.clientY;
      this.viewer.panByScreenDelta(dx, dy);
      this.updateCanvasCursor(e.shiftKey, e.altKey);
      this.scheduleDraw();
      return;
    }

    const pt = this.resolveCursor(e.clientX, e.clientY, e.shiftKey);
    if (!pt) {
      this.hoveredEntityId = null;
      this.updateCanvasCursor(e.shiftKey, e.altKey);
      this.scheduleDraw();
      return;
    }

    if (this.config.tool === 'pen' && this.penDraggingLastNode && this.penNodes.length > 0) {
      const last = this.penNodes[this.penNodes.length - 1];
      const minHandle = 3 / Math.max(this.viewer.cadPixelsPerUnit(), 1e-6);
      if (dist(last, pt) > minHandle) {
        last.outHandle = { ...pt };
        if (!e.altKey) {
          last.inHandle = { x: 2 * last.x - pt.x, y: 2 * last.y - pt.y };
          last.smooth = true;
        } else {
          last.smooth = false;
        }
      }
      this.updateCanvasCursor(e.shiftKey, e.altKey);
      this.scheduleDraw();
      return;
    }

    if (this.dragState) {
      this.hoveredEntityId = null;
      if (this.dragState.kind === 'marquee') {
        this.dragState.curClient = { x: e.clientX - rect.left, y: e.clientY - rect.top };
        this.dragState.curCad = pt;
      } else if (this.dragState.kind === 'moveSelection') {
        this.dragState.curCad = pt;
        this.dragState.dupCopy = e.altKey && this.config.workMode === 'design';
        const rawDx = pt.x - this.dragState.startCad.x;
        const rawDy = pt.y - this.dragState.startCad.y;
        if (this.config.workMode === 'design' && this.config.snapEnabled) {
          const snapTol = 7 / Math.max(this.viewer.cadPixelsPerUnit(), 1e-6);
          const sg = computeSmartGuides(this.doc, this.selectedIds, rawDx, rawDy, snapTol);
          this.dragState.dx = sg.dx;
          this.dragState.dy = sg.dy;
          this.smartGuides = sg.guides;
        } else {
          this.dragState.dx = rawDx;
          this.dragState.dy = rawDy;
          this.smartGuides = [];
        }
      } else if (this.dragState.kind === 'transformBox') {
        this.dragState.curPt = pt;
        this.dragState.shiftKey = e.shiftKey;
      } else if (this.dragState.kind === 'nodeHandle') {
        this.dragState.curCad = pt;
        this.dragState.breakSymmetry = e.altKey;
      } else {
        this.dragState.curCad = pt;
      }
      this.updateCanvasCursor(e.shiftKey, e.altKey);
      this.scheduleDraw();
      return;
    }

    // 悬停图元预高亮
    const hoverTools = ['select', 'node', 'move', 'copy', 'rotate', 'mirror', 'scale', 'offset', 'matchProp'];
    if (!this.pointerOverUi && hoverTools.includes(this.config.tool)) {
      const hTol = 7 / Math.max(this.viewer.cadPixelsPerUnit(), 1e-6);
      this.hoveredEntityId = this.doc.hitTest(this.rawCursor ?? pt, hTol)?.id ?? null;
    } else {
      this.hoveredEntityId = null;
    }

    if (this.config.tool === 'fillet' && this.config.filletMode === 'manual' && this.rawCursor) {
      this.updateFilletPreview(this.rawCursor);
    } else if (this.config.tool === 'trim' || this.config.tool === 'extend' || this.config.tool === 'chamfer') {
      this.updateModifyHoverPreview(this.rawCursor ?? pt);
    } else {
      this.trimPreview = null;
      this.extendPreview = null;
      this.chamferPreview = null;
    }
    this.updateCanvasCursor(e.shiftKey, e.altKey);
    this.scheduleDraw();
  };

  private readonly onPointerUp = (e: PointerEvent): void => {
    if (e.button === 0 && this.panDrag) {
      this.panDrag = null;
      return;
    }
    if (e.button === 0 && this.config.tool === 'pen' && this.penDraggingLastNode) {
      this.penDraggingLastNode = false;
      this.scheduleDraw();
      return;
    }
    if (e.button === 2 && this.rightDown) {
      const moved = Math.hypot(e.clientX - this.rightDown.x, e.clientY - this.rightDown.y);
      this.rightDown = null;
      if (moved <= 4) {
        if (this.drawPoints.length > 0 || this.penNodes.length > 0 || this.transformStep) {
          this.finishActiveDrawOrCancel();
        } else {
          const cad = this.viewer.screenToCad2D(e.clientX, e.clientY);
          if (cad) {
            const pt = { x: cad[0], y: cad[1] };
            const tol = 8 / Math.max(this.viewer.cadPixelsPerUnit(), 1e-6);
            const hit = this.doc.hitTest(pt, tol);
            if (hit && !this.selectedIds.has(hit.id)) {
              this.setSelection(this.doc.expandGroupSelection([hit.id]));
            }
            this.callbacks.onContextMenu({ x: e.clientX, y: e.clientY, cadX: pt.x, cadY: pt.y });
          }
        }
      }
      return;
    }

    if (e.button !== 0 || !this.dragState) return;
    const ds = this.dragState;
    this.dragState = null;
    this.smartGuides = [];

    if (ds.kind === 'marquee') {
      const crossing = ds.curClient.x < ds.startClient.x;
      const movedPx = Math.hypot(ds.curClient.x - ds.startClient.x, ds.curClient.y - ds.startClient.y);
      if (movedPx >= 4) {
        const box = {
          minX: Math.min(ds.startCad.x, ds.curCad.x),
          minY: Math.min(ds.startCad.y, ds.curCad.y),
          maxX: Math.max(ds.startCad.x, ds.curCad.x),
          maxY: Math.max(ds.startCad.y, ds.curCad.y),
        };
        const hits = this.doc.selectInBox(box, crossing);
        const next = ds.additive ? new Set(this.selectedIds) : new Set<number>();
        for (const h of hits) {
          for (const gid of this.doc.expandGroupSelection([h.id])) next.add(gid);
        }
        this.selectedIds = next;
        this.callbacks.onStateChange({ selectedIds: [...this.selectedIds] });
      }
    } else if (ds.kind === 'moveSelection') {
      if (Math.hypot(ds.dx, ds.dy) > 1e-5) {
        if (ds.dupCopy) {
          const copies = this.doc.getEntities(this.selectedIds).map((s) => this.doc.cloneEntity(s));
          this.doc.saveUndo();
          const newIds: number[] = [];
          for (const c of copies) {
            this.doc.entities.push(c);
            newIds.push(c.id);
          }
          this.doc.translateEntities(newIds, ds.dx, ds.dy, false);
          this.setSelection(newIds);
        } else {
          this.doc.translateEntities(this.selectedIds, ds.dx, ds.dy, true);
        }
        this.notifyDocMutated();
      }
    } else if (ds.kind === 'transformBox') {
      const { sx, sy, angleRad } = this.computeBoxScaleAndAngle(ds);
      if (ds.mode === 'rot') {
        if (Math.abs(angleRad) > 1e-4) {
          this.doc.rotateEntities(this.selectedIds, ds.anchor, angleRad, true);
          this.notifyDocMutated();
        }
      } else if (Math.abs(sx - 1) > 1e-4 || Math.abs(sy - 1) > 1e-4) {
        const uniform = (sx + sy) * 0.5;
        this.doc.transformEntities(
          this.selectedIds,
          (p) => ({ x: ds.anchor.x + (p.x - ds.anchor.x) * sx, y: ds.anchor.y + (p.y - ds.anchor.y) * sy }),
          { scale: uniform },
          true,
        );
        this.notifyDocMutated();
      }
    } else if (ds.kind === 'grip' || ds.kind === 'nodeVertex') {
      const idx = ds.kind === 'grip' ? ds.gripIndex : ds.index;
      this.doc.applyGripMove(ds.entityId, idx, ds.curCad, true);
      this.notifyDocMutated();
    } else if (ds.kind === 'nodeHandle') {
      const ent = this.doc.getEntity(ds.entityId);
      if (ent?.type === 'PATH' && ent.nodes[ds.index]) {
        this.doc.saveUndo();
        this.applyTemporaryNodeDrag(ent, ds);
        this.notifyDocMutated();
      }
    } else if (ds.kind === 'nodeBend') {
      const ent = this.doc.getEntity(ds.entityId);
      if (ent?.type === 'LWPOLYLINE') {
        this.doc.saveUndo();
        bendPolylineSegmentToPoint(ent, ds.segIndex, ds.curCad);
        this.notifyDocMutated();
      }
    }
    this.scheduleDraw();
  };

  private applyTemporaryNodeDrag(
    e: CadEntity,
    ds:
      | { kind: 'nodeVertex'; entityId: number; index: number; curCad: Vec2 }
      | { kind: 'nodeHandle'; entityId: number; index: number; handle: 'in' | 'out'; curCad: Vec2; breakSymmetry: boolean }
      | { kind: 'nodeBend'; entityId: number; segIndex: number; curCad: Vec2 },
  ): void {
    if (ds.kind === 'nodeVertex') {
      if (e.type === 'LWPOLYLINE' && e.vertices[ds.index]) {
        e.vertices[ds.index].x = ds.curCad.x;
        e.vertices[ds.index].y = ds.curCad.y;
      } else if (e.type === 'PATH' && e.nodes[ds.index]) {
        const node = e.nodes[ds.index];
        const dx = ds.curCad.x - node.x;
        const dy = ds.curCad.y - node.y;
        node.x = ds.curCad.x;
        node.y = ds.curCad.y;
        if (node.inHandle) {
          node.inHandle.x += dx;
          node.inHandle.y += dy;
        }
        if (node.outHandle) {
          node.outHandle.x += dx;
          node.outHandle.y += dy;
        }
      }
    } else if (ds.kind === 'nodeHandle' && e.type === 'PATH' && e.nodes[ds.index]) {
      const node = e.nodes[ds.index];
      if (ds.handle === 'in') {
        node.inHandle = { ...ds.curCad };
        if (node.smooth && !ds.breakSymmetry) {
          node.outHandle = { x: 2 * node.x - ds.curCad.x, y: 2 * node.y - ds.curCad.y };
        } else if (ds.breakSymmetry) {
          node.smooth = false;
        }
      } else {
        node.outHandle = { ...ds.curCad };
        if (node.smooth && !ds.breakSymmetry) {
          node.inHandle = { x: 2 * node.x - ds.curCad.x, y: 2 * node.y - ds.curCad.y };
        } else if (ds.breakSymmetry) {
          node.smooth = false;
        }
      }
    } else if (ds.kind === 'nodeBend' && e.type === 'LWPOLYLINE') {
      bendPolylineSegmentToPoint(e, ds.segIndex, ds.curCad);
    }
  }

  private readonly onDoubleClick = (e: MouseEvent): void => {
    if (this.config.tool === 'polyline' && this.drawPoints.length >= 2) {
      this.finishPolyline(false);
    } else if (this.config.tool === 'pen' && this.penNodes.length >= 2) {
      const n = this.penNodes.length;
      if (n >= 3 && dist(this.penNodes[n - 1], this.penNodes[n - 2]) < 1e-4) {
        this.penNodes.pop();
      }
      this.finishPenPath(false);
    } else if (this.config.tool === 'line' && this.drawPoints.length > 0) {
      this.drawPoints = [];
      this.scheduleDraw();
    } else if (this.config.tool === 'select') {
      const cad = this.viewer.screenToCad2D(e.clientX, e.clientY);
      if (cad) {
        const tol = 7 / Math.max(this.viewer.cadPixelsPerUnit(), 1e-6);
        const hit = this.doc.hitTest({ x: cad[0], y: cad[1] }, tol);
        if (hit && (hit.type === 'LWPOLYLINE' || hit.type === 'PATH')) {
          this.setSelection([hit.id]);
          this.callbacks.onToolChange('node');
        }
      }
    }
  };

  private readonly onContextMenu = (e: MouseEvent): void => {
    const target = e.target as HTMLElement | null;
    if (target && target.closest('.panel, .cad-toolbar, .cad-hud, .cad-ctx-menu, .topbar, .window-titlebar')) return;
    e.preventDefault();
  };

  private readonly onKeyDown = (e: KeyboardEvent): void => {
    const el = e.target as HTMLElement | null;
    if (el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT' || el.isContentEditable)) {
      return;
    }

    if (e.code === 'Space') {
      if (this.cmdBuffer.length > 0) {
        e.preventDefault();
        const cmd = this.cmdBuffer;
        this.cmdBuffer = '';
        this.callbacks.onCmdBufferChange?.('');
        this.callbacks.onRunCommand?.(cmd);
        return;
      }
      if (!e.repeat) {
        this.spaceDown = true;
        this.spacePanMoved = false;
        this.updateCanvasCursor(e.shiftKey, e.altKey);
      }
      e.preventDefault();
      return;
    }

    const mod = e.metaKey || e.ctrlKey;
    const key = e.key.toLowerCase();

    if (mod && key === 'z') {
      e.preventDefault();
      if (e.shiftKey) this.redo();
      else this.undo();
      return;
    }
    if (mod && key === 'y') {
      e.preventDefault();
      this.redo();
      return;
    }
    if (mod && key === 'a') {
      e.preventDefault();
      const all = this.doc.orderedVisibleEntities().filter((ent) => !this.doc.getLayer(ent.layer)?.locked).map((ent) => ent.id);
      this.setSelection(all);
      return;
    }
    if (mod && key === 'g') {
      e.preventDefault();
      if (e.shiftKey) this.callbacks.onUngroupSelection?.();
      else this.callbacks.onGroupSelection?.();
      return;
    }
    if (mod && key === 'c') {
      e.preventDefault();
      this.clipboard = this.doc.getEntities(this.selectedIds).map((ent) => structuredClone(ent));
      return;
    }
    if (mod && key === 'v') {
      e.preventDefault();
      if (this.clipboard.length) {
        const offset = Math.max(this.config.nudgeStep * 5, 10);
        this.doc.saveUndo();
        const created: number[] = [];
        for (const item of this.clipboard) {
          const clone = this.doc.cloneEntity(item);
          clone.layer = this.doc.getLayer(clone.layer) ? clone.layer : this.config.activeLayer;
          this.doc.entities.push(clone);
          this.doc.translateEntities([clone.id], offset, -offset, false);
          created.push(clone.id);
        }
        this.setSelection(created);
        this.notifyDocMutated();
      }
      return;
    }
    if (mod && key === 's') {
      e.preventDefault();
      this.callbacks.onSaveDxf();
      return;
    }

    if (e.key === 'F3') {
      e.preventDefault();
      this.callbacks.onToggleSnap?.();
      return;
    }
    if (e.key === 'F7') {
      e.preventDefault();
      this.callbacks.onToggleGrid?.();
      return;
    }
    if (e.key === 'F8') {
      e.preventDefault();
      this.callbacks.onToggleOrtho();
      return;
    }
    if (e.key === 'Escape') {
      e.preventDefault();
      this.escape();
      return;
    }
    if (e.key === 'Enter') {
      if (this.cmdBuffer.length > 0) {
        e.preventDefault();
        const cmd = this.cmdBuffer;
        this.cmdBuffer = '';
        this.callbacks.onCmdBufferChange?.('');
        this.callbacks.onRunCommand?.(cmd);
        return;
      }
      if (this.config.tool === 'polyline' && this.drawPoints.length >= 2) {
        e.preventDefault();
        this.finishPolyline(false);
        return;
      }
      if (this.config.tool === 'pen' && this.penNodes.length >= 2) {
        e.preventDefault();
        this.finishPenPath(false);
        return;
      }
      if (this.config.tool === 'line' && this.drawPoints.length > 0) {
        e.preventDefault();
        this.drawPoints = [];
        this.scheduleDraw();
        return;
      }
      if (this.config.workMode === 'cad') {
        e.preventDefault();
        this.callbacks.onRunCommand?.('');
        return;
      }
    }
    if (e.key === 'Backspace' && this.cmdBuffer.length > 0) {
      e.preventDefault();
      this.cmdBuffer = this.cmdBuffer.slice(0, -1);
      this.callbacks.onCmdBufferChange?.(this.cmdBuffer);
      return;
    }
    if ((e.key === 'Delete' || e.key === 'Backspace') && this.config.tool === 'node' && this.selectedNodes.length > 0) {
      e.preventDefault();
      this.deleteSelectedNodes();
      return;
    }
    if ((e.key === 'Delete' || e.key === 'Backspace') && this.selectedIds.size > 0) {
      e.preventDefault();
      this.doc.removeEntities(this.selectedIds, true);
      this.setSelection([]);
      this.notifyDocMutated();
      return;
    }

    // 方向键图形微调（Nudge）
    if (['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(e.key) && this.selectedIds.size > 0) {
      e.preventDefault();
      const mult = e.shiftKey ? 10 : e.altKey ? 0.1 : 1;
      const step = this.config.nudgeStep * mult;
      const dx = e.key === 'ArrowRight' ? step : e.key === 'ArrowLeft' ? -step : 0;
      const dy = e.key === 'ArrowUp' ? step : e.key === 'ArrowDown' ? -step : 0;
      this.doc.translateEntities(this.selectedIds, dx, dy, true);
      this.notifyDocMutated();
      return;
    }

    if (mod || e.altKey) return;
    if (this.config.sessionMode === 'nest') return;

    // 绘图/变换过程中直接在画布敲数字/坐标实现 AutoCAD 直接距离输入（DDE）
    const isActiveStep = this.drawPoints.length > 0 || (this.transformStep !== null && this.transformStep.kind !== 'offset');
    if (isActiveStep && (/^[0-9.,@<-]$/.test(e.key) || (e.key === '<' && e.shiftKey))) {
      e.preventDefault();
      this.cmdBuffer = (this.cmdBuffer + e.key).slice(0, 20);
      this.callbacks.onCmdBufferChange?.(this.cmdBuffer);
      this.scheduleDraw();
      return;
    }

    if (this.config.workMode === 'cad' && /^[a-z]$/.test(key)) {
      e.preventDefault();
      this.cmdBuffer = (this.cmdBuffer + key.toUpperCase()).slice(0, 12);
      this.callbacks.onCmdBufferChange?.(this.cmdBuffer);
      this.scheduleDraw();
      return;
    }

    // 平面设计模式单键工具切换（Figma / AI 习惯）
    const toolMap: Record<string, CadTool> = {
      v: 'select',
      a: 'node',
      p: 'pen',
      l: 'line',
      r: 'rect',
      c: 'circle',
      o: 'offset',
      f: 'fillet',
      m: 'move',
      t: 'text',
    };
    if (toolMap[key]) {
      e.preventDefault();
      this.callbacks.onToolChange(toolMap[key]);
    }
  };

  private readonly onKeyUp = (e: KeyboardEvent): void => {
    if (e.code === 'Space') {
      const wasQuickTap = this.spaceDown && !this.spacePanMoved && !this.panDrag;
      this.spaceDown = false;
      this.panDrag = null;
      this.updateCanvasCursor(e.shiftKey, e.altKey);
      if (wasQuickTap && this.config.workMode === 'cad' && this.config.sessionMode !== 'nest') {
        if (this.config.tool === 'polyline' && this.drawPoints.length >= 2) {
          this.finishPolyline(false);
        } else if (this.config.tool === 'pen' && this.penNodes.length >= 2) {
          this.finishPenPath(false);
        } else if (this.config.tool === 'line' && this.drawPoints.length > 0) {
          this.drawPoints = [];
          this.scheduleDraw();
        } else {
          this.callbacks.onRunCommand?.('');
        }
      }
    }
  };

  // ───────────────────────── 工具点击逻辑 ─────────────────────────

  private finishActiveDrawOrCancel(): void {
    if (this.config.tool === 'polyline' && this.drawPoints.length >= 2) {
      this.finishPolyline(false);
    } else if (this.config.tool === 'pen' && this.penNodes.length >= 2) {
      this.finishPenPath(false);
    } else {
      this.drawPoints = [];
      this.penNodes = [];
      this.penDraggingLastNode = false;
      this.transformStep = null;
      this.scheduleDraw();
    }
  }

  private finishPolyline(closed: boolean): void {
    if (this.drawPoints.length < 2) {
      this.drawPoints = [];
      return;
    }
    const created = this.doc.addEntity({
      type: 'LWPOLYLINE',
      layer: this.config.activeLayer,
      vertices: this.drawPoints.map((p) => ({ x: p.x, y: p.y })),
      closed,
    });
    this.drawPoints = [];
    this.setSelection([created.id]);
    this.notifyDocMutated();
  }

  private handleToolClick(pt: Vec2, _shift: boolean): void {
    const layer = this.config.activeLayer;

    switch (this.config.tool) {
      case 'line': {
        if (this.drawPoints.length === 0) {
          this.drawPoints = [pt];
        } else {
          const prev = this.drawPoints[0];
          if (dist(prev, pt) > 1e-6) {
            this.doc.addEntity({ type: 'LINE', layer, start: prev, end: pt });
            this.drawPoints = [pt];
            this.notifyDocMutated();
          }
        }
        break;
      }

      case 'polyline': {
        if (this.drawPoints.length >= 2) {
          const tol = 10 / Math.max(this.viewer.cadPixelsPerUnit(), 1e-6);
          if (dist(pt, this.drawPoints[0]) <= tol) {
            this.finishPolyline(true);
            return;
          }
        }
        this.drawPoints.push(pt);
        break;
      }

      case 'rect': {
        if (this.drawPoints.length === 0) {
          this.drawPoints = [pt];
        } else {
          const p1 = this.drawPoints[0];
          if (Math.abs(pt.x - p1.x) > 1e-5 && Math.abs(pt.y - p1.y) > 1e-5) {
            const created = this.doc.addEntity({
              type: 'LWPOLYLINE',
              layer,
              vertices: makeRectVertices(p1, pt),
              closed: true,
            });
            this.drawPoints = [];
            this.setSelection([created.id]);
            this.notifyDocMutated();
          }
        }
        break;
      }

      case 'circle': {
        if (this.drawPoints.length === 0) {
          this.drawPoints = [pt];
        } else {
          const r = dist(this.drawPoints[0], pt);
          if (r > 1e-5) {
            const created = this.doc.addEntity({ type: 'CIRCLE', layer, center: this.drawPoints[0], radius: r });
            this.drawPoints = [];
            this.setSelection([created.id]);
            this.notifyDocMutated();
          }
        }
        break;
      }

      case 'arc': {
        this.drawPoints.push(pt);
        if (this.drawPoints.length === 3) {
          const arc = arcFrom3Points(this.drawPoints[0], this.drawPoints[1], this.drawPoints[2]);
          this.drawPoints = [];
          if (arc && arc.radius > 1e-5) {
            const created = this.doc.addEntity({
              type: 'ARC',
              layer,
              center: arc.center,
              radius: arc.radius,
              startAngle: arc.startAngle,
              endAngle: arc.endAngle,
            });
            this.setSelection([created.id]);
            this.notifyDocMutated();
          }
        }
        break;
      }

      case 'slot': {
        this.drawPoints.push(pt);
        if (this.drawPoints.length === 3) {
          const c1 = this.drawPoints[0];
          const c2 = this.drawPoints[1];
          const p3 = this.drawPoints[2];
          const d = sub(c2, c1);
          const l = len(d);
          let width = 10;
          if (l > 1e-6) {
            // 计算 p3 到中心轴的垂直距离的两倍作为槽宽
            const perp = Math.abs((d.x * (p3.y - c1.y) - d.y * (p3.x - c1.x)) / l);
            width = Math.max(0.2, perp * 2);
          } else {
            width = Math.max(0.2, dist(c1, p3) * 2);
          }
          const created = this.doc.addEntity({
            type: 'LWPOLYLINE',
            layer,
            vertices: makeSlotVertices(c1, c2, width),
            closed: true,
          });
          this.drawPoints = [];
          this.setSelection([created.id]);
          this.notifyDocMutated();
        }
        break;
      }

      case 'text': {
        this.callbacks.onRequestText?.(pt);
        break;
      }

      case 'fillet': {
        const cursor = this.rawCursor ?? pt;
        this.updateFilletPreview(cursor);
        if (this.filletPreview?.valid) {
          const ok = applyCncFilletPreview(this.doc, this.filletPreview, this.config.filletRadius, this.config.filletClearance);
          if (ok) {
            this.filletPreview = null;
            this.notifyDocMutated();
            if (this.rawCursor) this.updateFilletPreview(this.rawCursor);
          }
        }
        break;
      }

      case 'move':
      case 'copy':
      case 'rotate':
      case 'mirror':
      case 'scale': {
        if (!this.selectedIds.size) {
          const tol = 7 / Math.max(this.viewer.cadPixelsPerUnit(), 1e-6);
          const hit = this.doc.hitTest(pt, tol);
          if (hit) this.setSelection([hit.id]);
          return;
        }
        if (!this.transformStep || this.transformStep.kind !== this.config.tool) {
          this.transformStep = { kind: this.config.tool, pts: [pt] };
          return;
        }
        const p0 = this.transformStep.pts[0];
        if (this.config.tool === 'move') {
          this.doc.translateEntities(this.selectedIds, pt.x - p0.x, pt.y - p0.y, true);
          this.transformStep = null;
          this.notifyDocMutated();
        } else if (this.config.tool === 'copy') {
          const copies = this.doc.getEntities(this.selectedIds).map((s) => this.doc.cloneEntity(s));
          this.doc.saveUndo();
          const newIds: number[] = [];
          for (const c of copies) {
            this.doc.entities.push(c);
            newIds.push(c.id);
          }
          this.doc.translateEntities(newIds, pt.x - p0.x, pt.y - p0.y, false);
          this.notifyDocMutated();
        } else if (this.config.tool === 'rotate') {
          const angle = Math.atan2(pt.y - p0.y, pt.x - p0.x);
          this.doc.rotateEntities(this.selectedIds, p0, angle, true);
          this.transformStep = null;
          this.notifyDocMutated();
        } else if (this.config.tool === 'mirror') {
          if (dist(p0, pt) > 1e-5) {
            const created = this.doc.mirrorEntities(this.selectedIds, p0, pt, true);
            this.transformStep = null;
            if (created.length) this.setSelection(created.map((c) => c.id));
            this.notifyDocMutated();
          }
        } else if (this.config.tool === 'scale') {
          const d = dist(p0, pt);
          const box = entitiesBBox(this.doc.getEntities(this.selectedIds));
          const refR = box ? Math.max(1, Math.hypot(box.maxX - box.minX, box.maxY - box.minY) * 0.5) : 10;
          const factor = Math.max(0.05, d / refR);
          this.doc.scaleEntities(this.selectedIds, p0, factor, true);
          this.transformStep = null;
          this.notifyDocMutated();
        }
        break;
      }

      case 'offset': {
        const tol = 8 / Math.max(this.viewer.cadPixelsPerUnit(), 1e-6);
        if (!this.transformStep || this.transformStep.kind !== 'offset' || this.transformStep.targetId === null) {
          const hit = this.doc.hitTest(pt, tol);
          if (hit && ['LINE', 'LWPOLYLINE', 'CIRCLE', 'ARC'].includes(hit.type)) {
            this.setSelection([hit.id]);
            this.transformStep = { kind: 'offset', targetId: hit.id };
          } else if (this.selectedIds.size === 1) {
            const onlyId = [...this.selectedIds][0];
            this.applyOffsetOn(onlyId, pt);
          }
        } else {
          this.applyOffsetOn(this.transformStep.targetId, pt);
          this.transformStep = null;
        }
        break;
      }

      case 'array': {
        if (this.config.arrayPreview?.mode === 'polar') {
          this.callbacks.onPickPolarCenter?.(pt);
        }
        break;
      }

      case 'polygon': {
        if (this.drawPoints.length === 0) {
          this.drawPoints = [pt];
        } else {
          const r = dist(this.drawPoints[0], pt);
          if (r > 1e-5) {
            const created = this.doc.addEntity({
              type: 'LWPOLYLINE',
              layer,
              vertices: makePolygonVertices(this.drawPoints[0], pt, this.config.polygonSides),
              closed: true,
            });
            this.drawPoints = [];
            this.setSelection([created.id]);
            this.notifyDocMutated();
          }
        }
        break;
      }

      case 'trim': {
        const cursor = this.rawCursor ?? pt;
        const tol = 10 / Math.max(this.viewer.cadPixelsPerUnit(), 1e-6);
        const prev = previewTrim(this.doc, cursor, tol);
        if (prev && applyTrim(this.doc, prev)) {
          this.trimPreview = null;
          this.notifyDocMutated();
        }
        break;
      }

      case 'extend': {
        const cursor = this.rawCursor ?? pt;
        const tol = 10 / Math.max(this.viewer.cadPixelsPerUnit(), 1e-6);
        const prev = previewExtend(this.doc, cursor, tol);
        if (prev && applyExtend(this.doc, prev)) {
          this.extendPreview = null;
          this.notifyDocMutated();
        }
        break;
      }

      case 'chamfer': {
        const cursor = this.rawCursor ?? pt;
        const tol = 12 / Math.max(this.viewer.cadPixelsPerUnit(), 1e-6);
        const prev = previewChamfer(this.doc, cursor, this.config.chamferDist, this.config.chamferDist, tol);
        if (prev && prev.valid && applyChamfer(this.doc, prev)) {
          this.chamferPreview = null;
          this.notifyDocMutated();
        }
        break;
      }

      case 'measure2d': {
        if (this.drawPoints.length !== 1) {
          this.drawPoints = [pt];
          this.callbacks.onMeasureResult?.(null);
        } else {
          const p0 = this.drawPoints[0];
          const dx = pt.x - p0.x;
          const dy = pt.y - p0.y;
          const d = Math.hypot(dx, dy);
          const angleDeg = (Math.atan2(dy, dx) * 180) / Math.PI;
          this.drawPoints = [p0, pt];
          this.callbacks.onMeasureResult?.({ dist: d, dx, dy, angleDeg });
        }
        break;
      }

      case 'matchProp': {
        const tol = 8 / Math.max(this.viewer.cadPixelsPerUnit(), 1e-6);
        const hit = this.doc.hitTest(pt, tol);
        if (hit) {
          if (!this.matchSourceLayer) {
            this.matchSourceLayer = hit.layer;
            this.setSelection([hit.id]);
          } else {
            this.doc.moveEntitiesToLayer([hit.id], this.matchSourceLayer);
            this.setSelection([hit.id]);
            this.notifyDocMutated();
          }
        }
        break;
      }

      default:
        break;
    }
  }

  private applyOffsetOn(entityId: number, sidePt: Vec2): void {
    const ent = this.doc.getEntity(entityId);
    if (!ent) return;
    const tpl = offsetEntity(ent, this.config.offsetDistance, sidePt);
    if (tpl) {
      const created = this.doc.addEntity(tpl, true);
      this.setSelection([created.id]);
      this.notifyDocMutated();
    }
  }

  // ───────────────────────── Canvas 2D 高性能渲染 ─────────────────────────

  scheduleDraw(): void {
    if (this.rafPending || this.disposed) return;
    this.rafPending = true;
    requestAnimationFrame(() => {
      this.rafPending = false;
      if (!this.disposed) this.draw();
    });
  }

  private layerColorHex(layerName: string, lightBg: boolean): string {
    const layer = this.doc.getLayer(layerName);
    const c = layer?.color ?? 'auto';
    if (c === 'auto') return lightBg ? '#182030' : '#f0f4fa';
    return lightBg ? adjustCadColorForLightBg(c) : c;
  }

  private draw(): void {
    const ctx = this.ctx;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const cssW = this.canvas.width / dpr;
    const cssH = this.canvas.height / dpr;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, cssW, cssH);

    const lightBg = this.viewer.isLightDrawingBg();
    const toScr = (x: number, y: number) => this.viewer.cad2DToScreen(x, y);
    const ppu = this.viewer.cadPixelsPerUnit();

    // 1. 网格与世界原点 UCS 标识（默认无网格，仅在原点显示简洁红绿轴角标）
    if (this.config.gridVisible) {
      this.drawGrid(ctx, cssW, cssH, ppu, lightBg, toScr);
    } else {
      const [ox, oy] = toScr(0, 0);
      if (ox >= -40 && ox <= cssW + 40 && oy >= -40 && oy <= cssH + 40) {
        ctx.save();
        ctx.lineWidth = 1.4;
        ctx.strokeStyle = 'rgba(239, 68, 68, 0.72)';
        ctx.beginPath();
        ctx.moveTo(ox, oy);
        ctx.lineTo(ox + 22, oy);
        ctx.stroke();
        ctx.strokeStyle = 'rgba(34, 197, 94, 0.72)';
        ctx.beginPath();
        ctx.moveTo(ox, oy);
        ctx.lineTo(ox, oy - 22);
        ctx.stroke();
        ctx.strokeStyle = lightBg ? 'rgba(15, 23, 42, 0.45)' : 'rgba(255, 255, 255, 0.45)';
        ctx.strokeRect(ox - 2.5, oy - 2.5, 5, 5);
        ctx.restore();
      }
    }

    // 1.5. 板材画板（CNC 下料有效区域，支持排料多板展示）
    if (this.config.sheet.enabled) {
      const { width, height, margin } = this.config.sheet;
      const count = Math.max(1, this.config.sheet.sheetCount ?? 1);
      const spacing = Math.max(10, this.config.sheet.sheetSpacing ?? 80);
      ctx.save();
      for (let sIdx = 0; sIdx < count; sIdx++) {
        const xOff = sIdx * (width + spacing);
        const [x0, y0] = toScr(xOff, height);
        const [x1, y1] = toScr(xOff + width, 0);
        ctx.strokeStyle = lightBg ? 'rgba(14, 165, 233, 0.7)' : 'rgba(56, 189, 248, 0.65)';
        ctx.lineWidth = 1.4;
        ctx.setLineDash([]);
        ctx.strokeRect(x0, y0, x1 - x0, y1 - y0);
        if (margin > 0 && margin * 2 < Math.min(width, height)) {
          const [mx0, my0] = toScr(xOff + margin, height - margin);
          const [mx1, my1] = toScr(xOff + width - margin, margin);
          ctx.strokeStyle = 'rgba(245, 158, 11, 0.5)';
          ctx.setLineDash([6, 4]);
          ctx.strokeRect(mx0, my0, mx1 - mx0, my1 - my0);
        }
        ctx.setLineDash([]);
        const label = count > 1 ? `#${sIdx + 1} · ${width}×${height} mm` : `${width}×${height} mm`;
        this.drawDimLabel(ctx, x0 + 62, y0 - 12, label);
      }
      ctx.restore();
    }

    // 2. 诊断缓存（重线高亮 / 开放端点）
    let dupSet: Set<number> | null = null;
    if (this.config.duplicateHighlight) {
      if (!this.cachedDuplicateAnalysis) {
        this.cachedDuplicateAnalysis = analyzeDuplicates(this.doc, {
          tolerance: 0.01,
          minLength: 0.02,
          ignoreLayer: false,
          mergeCollinear: true,
          removeMicro: true,
          onlySelection: false,
        });
      }
      dupSet = new Set([
        ...this.cachedDuplicateAnalysis.duplicateIds,
        ...this.cachedDuplicateAnalysis.overlapIds,
        ...this.cachedDuplicateAnalysis.microIds,
      ]);
    }

    // 3. 绘制所有可见图元（按图层上下顺序）
    const visibleList = this.doc.orderedVisibleEntities();
    const ds = this.dragState;
    const isMoving = ds?.kind === 'moveSelection';
    const moveDx = ds?.kind === 'moveSelection' ? ds.dx : 0;
    const moveDy = ds?.kind === 'moveSelection' ? ds.dy : 0;
    const boxTf = ds?.kind === 'transformBox' ? this.computeBoxScaleAndAngle(ds) : null;

    for (const e of visibleList) {
      const selected = this.selectedIds.has(e.id);
      const hovered = !selected && this.hoveredEntityId === e.id && !isMoving;
      const isDup = !!dupSet?.has(e.id);
      const baseColor = this.layerColorHex(e.layer, lightBg);
      const stroke = isDup ? '#f59e0b' : selected ? '#3b82f6' : hovered ? '#38bdf8' : baseColor;
      const lineWidth = isDup ? 2.4 : selected || hovered ? 2.2 : 1.35;

      // Alt+拖拽复制时先画原图保留原地
      if (selected && ds?.kind === 'moveSelection' && ds.dupCopy) {
        this.drawEntity(ctx, e, baseColor, 1.35, 0, 0, ppu, toScr);
      }

      const ox = selected && isMoving ? moveDx : 0;
      const oy = selected && isMoving ? moveDy : 0;

      // 临时拖拽状态（夹点 / 节点编辑 / 自由变换框）
      let targetEntity = e;
      if (ds?.kind === 'grip' && ds.entityId === e.id) {
        const clone = structuredClone(e);
        this.applyTemporaryGrip(clone, ds.gripIndex, ds.curCad);
        targetEntity = clone;
      } else if ((ds?.kind === 'nodeVertex' || ds?.kind === 'nodeHandle' || ds?.kind === 'nodeBend') && ds.entityId === e.id) {
        const clone = structuredClone(e);
        this.applyTemporaryNodeDrag(clone, ds);
        targetEntity = clone;
      } else if (selected && ds?.kind === 'transformBox' && boxTf) {
        targetEntity = this.cloneAndTransformTemporary(e, ds.anchor, boxTf.sx, boxTf.sy, boxTf.angleRad);
      }

      this.drawEntity(ctx, targetEntity, stroke, lineWidth, ox, oy, ppu, toScr);
    }

    // 3.5. 智能对齐参考线（洋红虚线）
    if (this.smartGuides.length > 0) {
      ctx.save();
      ctx.strokeStyle = '#ec4899';
      ctx.lineWidth = 1.2;
      ctx.setLineDash([4, 3]);
      for (const g of this.smartGuides) {
        const [gx1, gy1] = toScr(g.x1, g.y1);
        const [gx2, gy2] = toScr(g.x2, g.y2);
        ctx.beginPath();
        ctx.moveTo(gx1, gy1);
        ctx.lineTo(gx2, gy2);
        ctx.stroke();
      }
      ctx.restore();
    }

    // 4. 设计模式自由变换包围盒 OR CAD 模式夹点
    if (this.config.tool === 'select' && this.selectedIds.size > 0 && !isMoving) {
      if (this.config.workMode === 'design') {
        const selBox = entitiesBBox(this.doc.getEntities(this.selectedIds));
        if (selBox) {
          const previewBox =
            ds?.kind === 'transformBox' && boxTf
              ? entityBBox(
                  this.cloneAndTransformTemporary(
                    {
                      id: -1,
                      type: 'LWPOLYLINE',
                      layer: '0',
                      vertices: makeRectVertices({ x: selBox.minX, y: selBox.minY }, { x: selBox.maxX, y: selBox.maxY }),
                      closed: true,
                    },
                    ds.anchor,
                    boxTf.sx,
                    boxTf.sy,
                    boxTf.angleRad,
                  ),
                )
              : selBox;
          const [bx0, by0] = toScr(previewBox.minX, previewBox.maxY);
          const [bx1, by1] = toScr(previewBox.maxX, previewBox.minY);
          ctx.save();
          ctx.strokeStyle = '#3b82f6';
          ctx.lineWidth = 1.2;
          ctx.setLineDash([4, 3]);
          ctx.strokeRect(bx0, by0, bx1 - bx0, by1 - by0);
          ctx.setLineDash([]);
          const handles = this.getTransformHandles(previewBox);
          const nTop = handles.find((h) => h.mode === 'n');
          const rotH = handles.find((h) => h.mode === 'rot');
          if (nTop && rotH) {
            const [nx, ny] = toScr(nTop.pt.x, nTop.pt.y);
            const [rx, ry] = toScr(rotH.pt.x, rotH.pt.y);
            ctx.beginPath();
            ctx.moveTo(nx, ny);
            ctx.lineTo(rx, ry);
            ctx.stroke();
          }
          for (const h of handles) {
            const [hx, hy] = toScr(h.pt.x, h.pt.y);
            ctx.fillStyle = h.mode === 'rot' ? '#38bdf8' : '#ffffff';
            ctx.strokeStyle = '#2563eb';
            ctx.lineWidth = 1.4;
            if (h.mode === 'rot') {
              ctx.beginPath();
              ctx.arc(hx, hy, 4.5, 0, Math.PI * 2);
              ctx.fill();
              ctx.stroke();
            } else {
              ctx.fillRect(hx - 4, hy - 4, 8, 8);
              ctx.strokeRect(hx - 4, hy - 4, 8, 8);
            }
          }
          ctx.restore();
        }
      } else {
        for (const id of this.selectedIds) {
          for (const g of this.doc.getGrips(id)) {
            const [sx, sy] = toScr(g.point.x, g.point.y);
            ctx.fillStyle = g.kind === 'center' ? '#38bdf8' : g.kind === 'midpoint' ? '#f59e0b' : '#2563eb';
            ctx.strokeStyle = '#ffffff';
            ctx.lineWidth = 1.2;
            ctx.fillRect(sx - 4, sy - 4, 8, 8);
            ctx.strokeRect(sx - 4, sy - 4, 8, 8);
          }
        }
      }
    }

    // 4.5. 节点/顶点编辑叠加层（钢笔锚点、贝塞尔手柄、直边中点弯曲菱形）
    if (this.config.tool === 'node' && this.selectedIds.size > 0) {
      ctx.save();
      for (const id of this.selectedIds) {
        const rawEnt = this.doc.getEntity(id);
        if (!rawEnt) continue;
        let ent = rawEnt;
        if (ds && (ds.kind === 'nodeVertex' || ds.kind === 'nodeHandle' || ds.kind === 'nodeBend') && ds.entityId === id) {
          ent = structuredClone(rawEnt);
          this.applyTemporaryNodeDrag(ent, ds);
        }
        if (ent.type === 'LWPOLYLINE') {
          const n = ent.vertices.length;
          const cnt = ent.closed ? n : n - 1;
          for (let i = 0; i < cnt; i++) {
            const mid = this.getPolylineSegmentMidpoint(ent.vertices[i], ent.vertices[(i + 1) % n]);
            const [mx, my] = toScr(mid.x, mid.y);
            ctx.fillStyle = '#f59e0b';
            ctx.strokeStyle = '#0f172a';
            ctx.lineWidth = 1.1;
            ctx.beginPath();
            ctx.moveTo(mx, my - 4.5);
            ctx.lineTo(mx + 4.5, my);
            ctx.lineTo(mx, my + 4.5);
            ctx.lineTo(mx - 4.5, my);
            ctx.closePath();
            ctx.fill();
            ctx.stroke();
          }
          for (let i = 0; i < n; i++) {
            const isSelNode = this.selectedNodes.some((sn) => sn.entityId === id && sn.index === i);
            const [vx, vy] = toScr(ent.vertices[i].x, ent.vertices[i].y);
            ctx.fillStyle = isSelNode ? '#06b6d4' : '#ffffff';
            ctx.strokeStyle = isSelNode ? '#ffffff' : '#2563eb';
            ctx.lineWidth = 1.5;
            const r = isSelNode ? 5 : 4;
            ctx.fillRect(vx - r, vy - r, r * 2, r * 2);
            ctx.strokeRect(vx - r, vy - r, r * 2, r * 2);
          }
        } else if (ent.type === 'PATH') {
          for (let i = 0; i < ent.nodes.length; i++) {
            const node = ent.nodes[i];
            const isSelNode = this.selectedNodes.some((sn) => sn.entityId === id && sn.index === i);
            const [nx, ny] = toScr(node.x, node.y);
            for (const h of [node.inHandle, node.outHandle]) {
              if (!h) continue;
              const [hx, hy] = toScr(h.x, h.y);
              ctx.strokeStyle = '#38bdf8';
              ctx.lineWidth = 1.1;
              ctx.beginPath();
              ctx.moveTo(nx, ny);
              ctx.lineTo(hx, hy);
              ctx.stroke();
              ctx.fillStyle = '#38bdf8';
              ctx.beginPath();
              ctx.arc(hx, hy, 3.5, 0, Math.PI * 2);
              ctx.fill();
            }
            ctx.fillStyle = isSelNode ? '#06b6d4' : '#ffffff';
            ctx.strokeStyle = '#2563eb';
            ctx.lineWidth = 1.5;
            if (node.smooth) {
              ctx.beginPath();
              ctx.arc(nx, ny, isSelNode ? 5 : 4, 0, Math.PI * 2);
              ctx.fill();
              ctx.stroke();
            } else {
              const r = isSelNode ? 5 : 4;
              ctx.fillRect(nx - r, ny - r, r * 2, r * 2);
              ctx.strokeRect(nx - r, ny - r, r * 2, r * 2);
            }
          }
        }
      }
      ctx.restore();
    }

    // 5. 开放端点红圈（Auto-Close 辅助诊断）
    if (this.config.showOpenEndpoints) {
      if (!this.cachedOpenEndpoints) {
        this.cachedOpenEndpoints = findOpenEndpoints(this.doc);
      }
      ctx.strokeStyle = '#ef4444';
      ctx.fillStyle = 'rgba(239, 68, 68, 0.16)';
      ctx.lineWidth = 1.6;
      for (const op of this.cachedOpenEndpoints) {
        const [sx, sy] = toScr(op.x, op.y);
        ctx.beginPath();
        ctx.arc(sx, sy, 6, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
      }
    }

    // 5.5. CNC 刀具干涉 / 可达性高亮
    if (this.config.showMillability) {
      if (!this.cachedMillability) {
        this.cachedMillability = analyzeMillability(this.doc, this.config.millToolDia);
      }
      const toolRpx = Math.max(6, this.config.millToolDia * 0.5 * ppu);
      ctx.save();
      ctx.strokeStyle = '#ef4444';
      ctx.fillStyle = 'rgba(239, 68, 68, 0.14)';
      ctx.lineWidth = 1.6;
      for (const c of this.cachedMillability.tightCorners) {
        const [cx, cy] = toScr(c.x, c.y);
        ctx.beginPath();
        ctx.arc(cx, cy, Math.min(28, toolRpx), 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
      }
      ctx.strokeStyle = '#f43f5e';
      ctx.lineWidth = 2.2;
      for (const np of this.cachedMillability.narrowPassages) {
        const [ax, ay] = toScr(np.a.x, np.a.y);
        const [bx, by] = toScr(np.b.x, np.b.y);
        ctx.beginPath();
        ctx.moveTo(ax, ay);
        ctx.lineTo(bx, by);
        ctx.stroke();
        this.drawDimLabel(ctx, (ax + bx) * 0.5, (ay + by) * 0.5 - 10, `< Ø${np.gap.toFixed(1)}`);
      }
      ctx.restore();
    }

    // 6. 阵列实时虚影预览
    if (this.config.tool === 'array' && this.config.arrayPreview && this.selectedIds.size > 0) {
      const sel = this.doc.getEntities(this.selectedIds);
      const copies =
        this.config.arrayPreview.mode === 'rect'
          ? buildRectangularArrayCopies(this.doc, sel, this.config.arrayPreview.rect)
          : buildPolarArrayCopies(this.doc, sel, this.config.arrayPreview.polar);
      ctx.save();
      ctx.setLineDash([5, 4]);
      for (const c of copies.slice(0, 600)) {
        this.drawEntity(ctx, c, 'rgba(56, 189, 248, 0.78)', 1.2, 0, 0, ppu, toScr);
      }
      if (this.config.arrayPreview.mode === 'polar') {
        const [cx, cy] = toScr(this.config.arrayPreview.polar.center.x, this.config.arrayPreview.polar.center.y);
        ctx.setLineDash([]);
        ctx.strokeStyle = '#f59e0b';
        ctx.beginPath();
        ctx.moveTo(cx - 8, cy);
        ctx.lineTo(cx + 8, cy);
        ctx.moveTo(cx, cy - 8);
        ctx.lineTo(cx, cy + 8);
        ctx.stroke();
      }
      ctx.restore();
    }

    // 7. 正在绘制 / 变换 / 偏移的橡皮筋预览
    this.drawInteractivePreview(ctx, ppu, toScr);

    // 8. CNC 角部圆角实时预览
    if (this.config.tool === 'fillet') {
      if (this.config.filletMode === 'manual') {
        const handles = collectManualCornerHandles(this.doc);
        ctx.save();
        ctx.strokeStyle = 'rgba(56, 189, 248, 0.72)';
        ctx.lineWidth = 1.3;
        for (const p of handles.sharp) {
          const [hx, hy] = toScr(p.x, p.y);
          ctx.beginPath();
          ctx.arc(hx, hy, 3.6, 0, Math.PI * 2);
          ctx.stroke();
        }
        ctx.strokeStyle = 'rgba(245, 158, 11, 0.78)';
        for (const p of handles.filleted) {
          const [hx, hy] = toScr(p.x, p.y);
          ctx.beginPath();
          ctx.arc(hx, hy, 3.8, 0, Math.PI * 2);
          ctx.stroke();
        }
        ctx.restore();
        if (this.filletPreview) {
          this.drawFilletPreview(ctx, this.filletPreview, ppu, toScr);
        }
      } else if (this.selectedIds.size > 0) {
        this.drawBatchFilletPreview(ctx, ppu, toScr);
      }
    }

    // 9. 框选框（L->R 蓝色全包，R->L 绿色碰触）
    if (this.dragState?.kind === 'marquee') {
      const { startClient, curClient } = this.dragState;
      const x = Math.min(startClient.x, curClient.x);
      const y = Math.min(startClient.y, curClient.y);
      const w = Math.abs(curClient.x - startClient.x);
      const h = Math.abs(curClient.y - startClient.y);
      const crossing = curClient.x < startClient.x;
      ctx.save();
      ctx.fillStyle = crossing ? 'rgba(16, 185, 129, 0.14)' : 'rgba(59, 130, 246, 0.14)';
      ctx.strokeStyle = crossing ? '#10b981' : '#3b82f6';
      ctx.lineWidth = 1.4;
      if (crossing) ctx.setLineDash([5, 4]);
      ctx.fillRect(x, y, w, h);
      ctx.strokeRect(x, y, w, h);
      ctx.restore();
    }

    // 10. 正交极轴追踪线与 OSNAP 捕捉标识
    const refPt = this.getRefPoint();
    if (this.config.ortho && refPt && this.effectiveCursor) {
      const [rx, ry] = toScr(refPt.x, refPt.y);
      const [cx, cy] = toScr(this.effectiveCursor.x, this.effectiveCursor.y);
      const dx = cx - rx;
      const dy = cy - ry;
      if (Math.hypot(dx, dy) > 4) {
        const inv = 1 / Math.hypot(dx, dy);
        ctx.save();
        ctx.strokeStyle = 'rgba(34, 197, 94, 0.55)';
        ctx.lineWidth = 1;
        ctx.setLineDash([4, 4]);
        ctx.beginPath();
        ctx.moveTo(rx, ry);
        ctx.lineTo(cx + dx * inv * 1200, cy + dy * inv * 1200);
        ctx.stroke();
        ctx.restore();
      }
    }

    if (this.snap && this.config.tool !== 'fillet') {
      const [sx, sy] = toScr(this.snap.point.x, this.snap.point.y);
      ctx.save();
      ctx.strokeStyle = this.snap.kind === 'grid' ? '#a855f7' : '#22c55e';
      ctx.lineWidth = 1.8;
      if (this.snap.kind === 'endpoint' || this.snap.kind === 'grid') {
        ctx.strokeRect(sx - 5, sy - 5, 10, 10);
      } else if (this.snap.kind === 'midpoint') {
        ctx.beginPath();
        ctx.moveTo(sx, sy - 6);
        ctx.lineTo(sx + 6, sy + 5);
        ctx.lineTo(sx - 6, sy + 5);
        ctx.closePath();
        ctx.stroke();
      } else if (this.snap.kind === 'center' || this.snap.kind === 'quadrant') {
        ctx.beginPath();
        ctx.arc(sx, sy, 5.5, 0, Math.PI * 2);
        ctx.stroke();
      } else if (this.snap.kind === 'tangent') {
        ctx.beginPath();
        ctx.arc(sx, sy, 5, 0, Math.PI * 2);
        ctx.moveTo(sx - 6, sy - 6);
        ctx.lineTo(sx + 6, sy - 6);
        ctx.stroke();
      } else if (this.snap.kind === 'perpendicular') {
        ctx.beginPath();
        ctx.moveTo(sx - 6, sy + 5);
        ctx.lineTo(sx + 6, sy + 5);
        ctx.moveTo(sx, sy + 5);
        ctx.lineTo(sx, sy - 6);
        ctx.strokeRect(sx, sy + 1, 4, 4);
        ctx.stroke();
      } else {
        ctx.beginPath();
        ctx.moveTo(sx - 5, sy - 5);
        ctx.lineTo(sx + 5, sy + 5);
        ctx.moveTo(sx + 5, sy - 5);
        ctx.lineTo(sx - 5, sy + 5);
        ctx.stroke();
      }
      const snapLabel: Record<SnapResult['kind'], string> = {
        endpoint: 'END',
        midpoint: 'MID',
        center: 'CEN',
        quadrant: 'QUAD',
        intersection: 'INT',
        tangent: 'TAN',
        perpendicular: 'PERP',
        grid: 'GRID',
      };
      ctx.font = '600 9.5px ui-monospace, monospace';
      ctx.fillStyle = this.snap.kind === 'grid' ? '#a855f7' : '#22c55e';
      ctx.fillText(snapLabel[this.snap.kind], sx + 9, sy - 7);
      ctx.restore();
    }

    // 11. CAD 工程模式：AutoCAD 十字准星 + 拾取靶框 + 动态输入浮窗
    if (this.config.workMode === 'cad' && this.pointerScreen && !this.pointerOverUi && !this.spaceDown && !this.panDrag) {
      const px = Math.round(this.pointerScreen.x) + 0.5;
      const py = Math.round(this.pointerScreen.y) + 0.5;
      const arm = 44;
      const pickTools = ['select', 'node', 'trim', 'extend', 'chamfer', 'fillet', 'offset', 'matchProp'];
      const showPickbox = pickTools.includes(this.config.tool) && this.drawPoints.length === 0;
      const gap = showPickbox ? 5 : 0;

      ctx.save();
      ctx.strokeStyle = lightBg ? 'rgba(15, 23, 42, 0.88)' : 'rgba(241, 245, 249, 0.88)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(px - arm, py);
      ctx.lineTo(px - gap, py);
      ctx.moveTo(px + gap, py);
      ctx.lineTo(px + arm, py);
      ctx.moveTo(px, py - arm);
      ctx.lineTo(px, py - gap);
      ctx.moveTo(px, py + gap);
      ctx.lineTo(px, py + arm);
      if (showPickbox) {
        ctx.strokeRect(px - 5, py - 5, 10, 10);
      }
      ctx.stroke();

      // 动态坐标或当前命令/直接距离输入胶囊
      let dynText = '';
      if (this.cmdBuffer) {
        dynText = `> ${this.cmdBuffer}`;
      } else if (this.drawPoints.length > 0 && this.effectiveCursor) {
        const last = this.drawPoints[this.drawPoints.length - 1];
        const d = dist(last, this.effectiveCursor);
        const ang = (Math.atan2(this.effectiveCursor.y - last.y, this.effectiveCursor.x - last.x) * 180) / Math.PI;
        dynText = `${d.toFixed(2)}  ∠${ang.toFixed(1)}°`;
      } else if (this.effectiveCursor) {
        dynText = `${this.effectiveCursor.x.toFixed(1)}, ${this.effectiveCursor.y.toFixed(1)}`;
      }
      if (dynText) {
        ctx.font = '11px ui-monospace, SFMono-Regular, Menlo, monospace';
        const tw = ctx.measureText(dynText).width + 12;
        const bx = Math.min(cssW - tw - 6, px + 14);
        const by = Math.min(cssH - 22, py + 14);
        ctx.fillStyle = this.cmdBuffer ? 'rgba(37, 99, 235, 0.92)' : 'rgba(15, 23, 42, 0.84)';
        ctx.fillRect(bx, by, tw, 18);
        ctx.strokeStyle = this.cmdBuffer ? '#93c5fd' : 'rgba(148, 163, 184, 0.35)';
        ctx.strokeRect(bx, by, tw, 18);
        ctx.fillStyle = '#f8fafc';
        ctx.textAlign = 'left';
        ctx.textBaseline = 'middle';
        ctx.fillText(dynText, bx + 6, by + 9);
      }
      ctx.restore();
    }
  }

  private cloneAndTransformTemporary(
    e: CadEntity,
    anchor: Vec2,
    sx: number,
    sy: number,
    angleRad: number,
  ): CadEntity {
    const clone = structuredClone(e);
    const mapPt = (p: Vec2): Vec2 => {
      if (Math.abs(angleRad) > 1e-6) return rotatePt(p, anchor, angleRad);
      return { x: anchor.x + (p.x - anchor.x) * sx, y: anchor.y + (p.y - anchor.y) * sy };
    };
    const uniform = (sx + sy) * 0.5;
    switch (clone.type) {
      case 'LINE':
        clone.start = mapPt(clone.start);
        clone.end = mapPt(clone.end);
        break;
      case 'LWPOLYLINE':
        for (const v of clone.vertices) {
          const np = mapPt(v);
          v.x = np.x;
          v.y = np.y;
        }
        break;
      case 'PATH':
        for (const n of clone.nodes) {
          const np = mapPt(n);
          n.x = np.x;
          n.y = np.y;
          if (n.inHandle) n.inHandle = mapPt(n.inHandle);
          if (n.outHandle) n.outHandle = mapPt(n.outHandle);
        }
        break;
      case 'CIRCLE':
        clone.center = mapPt(clone.center);
        if (Math.abs(angleRad) <= 1e-6) clone.radius = Math.max(1e-4, clone.radius * uniform);
        break;
      case 'ARC':
        clone.center = mapPt(clone.center);
        if (Math.abs(angleRad) > 1e-6) {
          clone.startAngle = normAngle(clone.startAngle + angleRad);
          clone.endAngle = normAngle(clone.endAngle + angleRad);
        } else {
          clone.radius = Math.max(1e-4, clone.radius * uniform);
        }
        break;
      case 'TEXT':
        clone.position = mapPt(clone.position);
        if (Math.abs(angleRad) > 1e-6) clone.rotationDeg += (angleRad * 180) / Math.PI;
        else clone.height = Math.max(0.2, clone.height * uniform);
        break;
      default:
        break;
    }
    return clone;
  }

  private applyTemporaryGrip(e: CadEntity, idx: number, pt: Vec2): void {
    switch (e.type) {
      case 'LINE':
        if (idx === 0) e.start = pt;
        else if (idx === 1) e.end = pt;
        break;
      case 'LWPOLYLINE':
        if (e.vertices[idx]) {
          e.vertices[idx].x = pt.x;
          e.vertices[idx].y = pt.y;
        }
        break;
      case 'PATH':
        if (e.nodes[idx]) {
          const node = e.nodes[idx];
          const dx = pt.x - node.x;
          const dy = pt.y - node.y;
          node.x = pt.x;
          node.y = pt.y;
          if (node.inHandle) {
            node.inHandle.x += dx;
            node.inHandle.y += dy;
          }
          if (node.outHandle) {
            node.outHandle.x += dx;
            node.outHandle.y += dy;
          }
        }
        break;
      case 'CIRCLE':
        if (idx === 0) e.center = pt;
        else e.radius = Math.max(1e-4, dist(e.center, pt));
        break;
      case 'ARC':
        if (idx === 0) e.center = pt;
        else if (idx === 1) e.startAngle = Math.atan2(pt.y - e.center.y, pt.x - e.center.x);
        else if (idx === 2) e.endAngle = Math.atan2(pt.y - e.center.y, pt.x - e.center.x);
        else if (idx === 3) e.radius = Math.max(1e-4, dist(e.center, pt));
        break;
      default:
        break;
    }
  }

  private drawGrid(
    ctx: CanvasRenderingContext2D,
    cssW: number,
    cssH: number,
    ppu: number,
    lightBg: boolean,
    toScr: (x: number, y: number) => [number, number],
  ): void {
    const rect = this.container.getBoundingClientRect();
    const tl = this.viewer.screenToCad2D(rect.left, rect.top);
    const br = this.viewer.screenToCad2D(rect.right, rect.bottom);
    if (!tl || !br) return;

    const minX = Math.min(tl[0], br[0]);
    const maxX = Math.max(tl[0], br[0]);
    const minY = Math.min(tl[1], br[1]);
    const maxY = Math.max(tl[1], br[1]);

    // 根据缩放自适应网格密度避免过密
    let step = Math.max(0.1, this.config.gridStep);
    while (step * ppu < 14) step *= 5;
    while (step * ppu > 140 && step > 0.1) step /= 5;

    const startX = Math.floor(minX / step) * step;
    const startY = Math.floor(minY / step) * step;
    const countX = Math.ceil((maxX - startX) / step);
    const countY = Math.ceil((maxY - startY) / step);

    if (countX <= 160 && countY <= 160) {
      ctx.strokeStyle = lightBg ? 'rgba(15, 23, 42, 0.065)' : 'rgba(255, 255, 255, 0.06)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      for (let i = 0; i <= countX; i++) {
        const [sx] = toScr(startX + i * step, 0);
        ctx.moveTo(sx, 0);
        ctx.lineTo(sx, cssH);
      }
      for (let j = 0; j <= countY; j++) {
        const [, sy] = toScr(0, startY + j * step);
        ctx.moveTo(0, sy);
        ctx.lineTo(cssW, sy);
      }
      ctx.stroke();
    }

    // 世界原点坐标轴十字
    const [ox, oy] = toScr(0, 0);
    if (ox >= -20 && ox <= cssW + 20) {
      ctx.strokeStyle = 'rgba(34, 197, 94, 0.45)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(ox, 0);
      ctx.lineTo(ox, cssH);
      ctx.stroke();
    }
    if (oy >= -20 && oy <= cssH + 20) {
      ctx.strokeStyle = 'rgba(239, 68, 68, 0.45)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(0, oy);
      ctx.lineTo(cssW, oy);
      ctx.stroke();
    }
  }

  private drawEntity(
    ctx: CanvasRenderingContext2D,
    e: CadEntity,
    stroke: string,
    lineWidth: number,
    ox: number,
    oy: number,
    ppu: number,
    toScr: (x: number, y: number) => [number, number],
  ): void {
    ctx.strokeStyle = stroke;
    ctx.lineWidth = lineWidth;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    switch (e.type) {
      case 'LINE': {
        const [x1, y1] = toScr(e.start.x + ox, e.start.y + oy);
        const [x2, y2] = toScr(e.end.x + ox, e.end.y + oy);
        ctx.beginPath();
        ctx.moveTo(x1, y1);
        ctx.lineTo(x2, y2);
        ctx.stroke();
        break;
      }

      case 'LWPOLYLINE': {
        const n = e.vertices.length;
        if (n < 2) break;
        const count = e.closed ? n : n - 1;
        ctx.beginPath();
        const [sx0, sy0] = toScr(e.vertices[0].x + ox, e.vertices[0].y + oy);
        ctx.moveTo(sx0, sy0);
        for (let i = 0; i < count; i++) {
          const a = e.vertices[i];
          const b = e.vertices[(i + 1) % n];
          if (a.bulge && Math.abs(a.bulge) > 1e-7) {
            const info = bulgeArcInfo([a.x, a.y], [b.x, b.y], a.bulge);
            if (info) {
              const [cx, cy] = toScr(info.cx + ox, info.cy + oy);
              const rPx = info.radius * ppu;
              // Canvas Y 轴向下，所以数学 CCW 对应 canvas anticlockwise = true，弧度需取负
              ctx.arc(cx, cy, rPx, -info.startAngle, -info.endAngle, info.sweep >= 0);
              continue;
            }
          }
          const [bx, by] = toScr(b.x + ox, b.y + oy);
          ctx.lineTo(bx, by);
        }
        ctx.stroke();
        break;
      }

      case 'PATH': {
        const n = e.nodes.length;
        if (n < 2) break;
        const count = e.closed ? n : n - 1;
        ctx.beginPath();
        const [x0, y0] = toScr(e.nodes[0].x + ox, e.nodes[0].y + oy);
        ctx.moveTo(x0, y0);
        for (let i = 0; i < count; i++) {
          const { p1, p2, p3, isStraight } = segmentControlPoints(e.nodes[i], e.nodes[(i + 1) % n]);
          if (isStraight) {
            const [tx, ty] = toScr(p3.x + ox, p3.y + oy);
            ctx.lineTo(tx, ty);
          } else {
            const [c1x, c1y] = toScr(p1.x + ox, p1.y + oy);
            const [c2x, c2y] = toScr(p2.x + ox, p2.y + oy);
            const [tx, ty] = toScr(p3.x + ox, p3.y + oy);
            ctx.bezierCurveTo(c1x, c1y, c2x, c2y, tx, ty);
          }
        }
        ctx.stroke();
        break;
      }

      case 'CIRCLE': {
        const [cx, cy] = toScr(e.center.x + ox, e.center.y + oy);
        ctx.beginPath();
        ctx.arc(cx, cy, e.radius * ppu, 0, Math.PI * 2);
        ctx.stroke();
        break;
      }

      case 'ARC': {
        const [cx, cy] = toScr(e.center.x + ox, e.center.y + oy);
        ctx.beginPath();
        ctx.arc(cx, cy, e.radius * ppu, -e.startAngle, -e.endAngle, true);
        ctx.stroke();
        break;
      }

      case 'ELLIPSE': {
        const pts = tessellateEllipse2D(e.center.x + ox, e.center.y + oy, e.major.x, e.major.y, e.axisRatio, e.startAngle, e.endAngle, true);
        if (pts.length < 2) break;
        ctx.beginPath();
        const [x0, y0] = toScr(pts[0][0], pts[0][1]);
        ctx.moveTo(x0, y0);
        for (let i = 1; i < pts.length; i++) {
          const [px, py] = toScr(pts[i][0], pts[i][1]);
          ctx.lineTo(px, py);
        }
        ctx.stroke();
        break;
      }

      case 'SPLINE': {
        const pts = tessellateSpline(
          e.controlPoints.map((p) => ({ x: p.x + ox, y: p.y + oy, z: 0 })),
          e.degree,
          e.knots,
          e.weights,
          e.fitPoints.map((p) => ({ x: p.x + ox, y: p.y + oy, z: 0 })),
        );
        if (pts.length < 2) break;
        ctx.beginPath();
        const [x0, y0] = toScr(pts[0][0], pts[0][1]);
        ctx.moveTo(x0, y0);
        for (let i = 1; i < pts.length; i++) {
          const [px, py] = toScr(pts[i][0], pts[i][1]);
          ctx.lineTo(px, py);
        }
        ctx.stroke();
        break;
      }

      case 'TEXT': {
        const [tx, ty] = toScr(e.position.x + ox, e.position.y + oy);
        const pxSize = Math.max(8, Math.min(96, e.height * ppu));
        ctx.save();
        ctx.translate(tx, ty);
        ctx.rotate((-e.rotationDeg * Math.PI) / 180);
        ctx.fillStyle = stroke;
        ctx.font = `${pxSize}px sans-serif`;
        ctx.textBaseline = 'bottom';
        ctx.fillText(e.text, 0, 0);
        ctx.restore();
        break;
      }

      case 'RAW': {
        const arr = e.previewSegments;
        if (arr.length < 4) break;
        ctx.beginPath();
        for (let i = 0; i + 3 < arr.length; i += 4) {
          const [x1, y1] = toScr(arr[i] + ox, arr[i + 1] + oy);
          const [x2, y2] = toScr(arr[i + 2] + ox, arr[i + 3] + oy);
          ctx.moveTo(x1, y1);
          ctx.lineTo(x2, y2);
        }
        ctx.stroke();
        break;
      }
    }
  }

  private drawInteractivePreview(
    ctx: CanvasRenderingContext2D,
    ppu: number,
    toScr: (x: number, y: number) => [number, number],
  ): void {
    const cur = this.effectiveCursor;
    if (!cur) return;

    ctx.save();
    ctx.strokeStyle = '#38bdf8';
    ctx.lineWidth = 1.5;
    ctx.setLineDash([5, 4]);

    if (this.config.tool === 'line' && this.drawPoints.length === 1) {
      const p0 = this.drawPoints[0];
      const [x1, y1] = toScr(p0.x, p0.y);
      const [x2, y2] = toScr(cur.x, cur.y);
      ctx.beginPath();
      ctx.moveTo(x1, y1);
      ctx.lineTo(x2, y2);
      ctx.stroke();
      this.drawDimLabel(ctx, (x1 + x2) * 0.5, (y1 + y2) * 0.5 - 12, dist(p0, cur).toFixed(2));
    } else if (this.config.tool === 'polyline' && this.drawPoints.length >= 1) {
      ctx.beginPath();
      const [x0, y0] = toScr(this.drawPoints[0].x, this.drawPoints[0].y);
      ctx.moveTo(x0, y0);
      for (let i = 1; i < this.drawPoints.length; i++) {
        const [px, py] = toScr(this.drawPoints[i].x, this.drawPoints[i].y);
        ctx.lineTo(px, py);
      }
      const [cx, cy] = toScr(cur.x, cur.y);
      ctx.lineTo(cx, cy);
      ctx.stroke();
    } else if (this.config.tool === 'rect' && this.drawPoints.length === 1) {
      const verts = makeRectVertices(this.drawPoints[0], cur);
      ctx.beginPath();
      const [x0, y0] = toScr(verts[0].x, verts[0].y);
      ctx.moveTo(x0, y0);
      for (let i = 1; i < 4; i++) {
        const [px, py] = toScr(verts[i].x, verts[i].y);
        ctx.lineTo(px, py);
      }
      ctx.closePath();
      ctx.stroke();
      const w = Math.abs(cur.x - this.drawPoints[0].x);
      const h = Math.abs(cur.y - this.drawPoints[0].y);
      this.drawDimLabel(ctx, x0 + 40, y0 - 14, `${w.toFixed(2)} × ${h.toFixed(2)}`);
    } else if (this.config.tool === 'circle' && this.drawPoints.length === 1) {
      const c = this.drawPoints[0];
      const r = dist(c, cur);
      const [cx, cy] = toScr(c.x, c.y);
      ctx.beginPath();
      ctx.arc(cx, cy, r * ppu, 0, Math.PI * 2);
      ctx.stroke();
      this.drawDimLabel(ctx, cx, cy - r * ppu - 12, `R ${r.toFixed(2)}`);
    } else if (this.config.tool === 'polygon' && this.drawPoints.length === 1) {
      const c = this.drawPoints[0];
      const verts = makePolygonVertices(c, cur, this.config.polygonSides);
      this.drawEntity(
        ctx,
        { id: -1, type: 'LWPOLYLINE', layer: this.config.activeLayer, vertices: verts, closed: true },
        '#38bdf8',
        1.5,
        0,
        0,
        ppu,
        toScr,
      );
      const [cx, cy] = toScr(cur.x, cur.y);
      this.drawDimLabel(ctx, cx, cy - 14, `${this.config.polygonSides}× R${dist(c, cur).toFixed(1)}`);
    } else if (this.config.tool === 'pen' && this.penNodes.length >= 1) {
      const previewNodes: CadBezierNode[] = [...this.penNodes];
      if (!this.penDraggingLastNode) {
        previewNodes.push({ x: cur.x, y: cur.y, smooth: false });
      }
      if (previewNodes.length >= 2) {
        const previewPath: CadPathEntity = {
          id: -1,
          type: 'PATH',
          layer: this.config.activeLayer,
          nodes: previewNodes,
          closed: false,
        };
        this.drawEntity(ctx, previewPath, '#38bdf8', 1.6, 0, 0, ppu, toScr);
      }
      ctx.setLineDash([]);
      for (let i = 0; i < this.penNodes.length; i++) {
        const node = this.penNodes[i];
        const [nx, ny] = toScr(node.x, node.y);
        for (const h of [node.inHandle, node.outHandle]) {
          if (!h) continue;
          const [hx, hy] = toScr(h.x, h.y);
          ctx.strokeStyle = '#38bdf8';
          ctx.beginPath();
          ctx.moveTo(nx, ny);
          ctx.lineTo(hx, hy);
          ctx.stroke();
          ctx.fillStyle = '#38bdf8';
          ctx.beginPath();
          ctx.arc(hx, hy, 3.5, 0, Math.PI * 2);
          ctx.fill();
        }
        ctx.fillStyle = i === 0 ? '#22c55e' : '#ffffff';
        ctx.strokeStyle = '#2563eb';
        ctx.fillRect(nx - 3.5, ny - 3.5, 7, 7);
        ctx.strokeRect(nx - 3.5, ny - 3.5, 7, 7);
      }
    } else if (this.config.tool === 'trim' && this.trimPreview) {
      ctx.strokeStyle = '#ef4444';
      ctx.lineWidth = 2.6;
      ctx.setLineDash([5, 4]);
      for (const [a, b] of this.trimPreview.previewSegments) {
        const [ax, ay] = toScr(a.x, a.y);
        const [bx, by] = toScr(b.x, b.y);
        ctx.beginPath();
        ctx.moveTo(ax, ay);
        ctx.lineTo(bx, by);
        ctx.stroke();
      }
    } else if (this.config.tool === 'extend' && this.extendPreview) {
      ctx.strokeStyle = '#22c55e';
      ctx.lineWidth = 2.4;
      ctx.setLineDash([5, 4]);
      const [ax, ay] = toScr(this.extendPreview.from.x, this.extendPreview.from.y);
      const [bx, by] = toScr(this.extendPreview.to.x, this.extendPreview.to.y);
      ctx.beginPath();
      ctx.moveTo(ax, ay);
      ctx.lineTo(bx, by);
      ctx.stroke();
    } else if (this.config.tool === 'chamfer' && this.chamferPreview) {
      ctx.setLineDash([]);
      if (this.chamferPreview.valid) {
        ctx.strokeStyle = '#22c55e';
        ctx.lineWidth = 2.6;
        const [x1, y1] = toScr(this.chamferPreview.p1.x, this.chamferPreview.p1.y);
        const [x2, y2] = toScr(this.chamferPreview.p2.x, this.chamferPreview.p2.y);
        ctx.beginPath();
        ctx.moveTo(x1, y1);
        ctx.lineTo(x2, y2);
        ctx.stroke();
      } else {
        const [vx, vy] = toScr(this.chamferPreview.corner.x, this.chamferPreview.corner.y);
        ctx.strokeStyle = '#ef4444';
        ctx.lineWidth = 2.2;
        ctx.beginPath();
        ctx.moveTo(vx - 6, vy - 6);
        ctx.lineTo(vx + 6, vy + 6);
        ctx.moveTo(vx + 6, vy - 6);
        ctx.lineTo(vx - 6, vy + 6);
        ctx.stroke();
      }
    } else if (this.config.tool === 'measure2d' && this.drawPoints.length >= 1) {
      const p0 = this.drawPoints[0];
      const p1 = this.drawPoints.length >= 2 ? this.drawPoints[1] : cur;
      const [x1, y1] = toScr(p0.x, p0.y);
      const [x2, y2] = toScr(p1.x, p1.y);
      ctx.strokeStyle = '#f59e0b';
      ctx.lineWidth = 2;
      ctx.setLineDash([4, 3]);
      ctx.beginPath();
      ctx.moveTo(x1, y1);
      ctx.lineTo(x2, y2);
      ctx.stroke();
      const d = dist(p0, p1);
      this.drawDimLabel(ctx, (x1 + x2) * 0.5, (y1 + y2) * 0.5 - 12, `${d.toFixed(2)} mm`);
    } else if (this.config.tool === 'arc' && this.drawPoints.length === 1) {
      const [x1, y1] = toScr(this.drawPoints[0].x, this.drawPoints[0].y);
      const [x2, y2] = toScr(cur.x, cur.y);
      ctx.beginPath();
      ctx.moveTo(x1, y1);
      ctx.lineTo(x2, y2);
      ctx.stroke();
    } else if (this.config.tool === 'arc' && this.drawPoints.length === 2) {
      const arc = arcFrom3Points(this.drawPoints[0], this.drawPoints[1], cur);
      if (arc) {
        const [cx, cy] = toScr(arc.center.x, arc.center.y);
        ctx.beginPath();
        ctx.arc(cx, cy, arc.radius * ppu, -arc.startAngle, -arc.endAngle, true);
        ctx.stroke();
      }
    } else if (this.config.tool === 'slot' && this.drawPoints.length === 1) {
      const [x1, y1] = toScr(this.drawPoints[0].x, this.drawPoints[0].y);
      const [x2, y2] = toScr(cur.x, cur.y);
      ctx.beginPath();
      ctx.moveTo(x1, y1);
      ctx.lineTo(x2, y2);
      ctx.stroke();
    } else if (this.config.tool === 'slot' && this.drawPoints.length === 2) {
      const c1 = this.drawPoints[0];
      const c2 = this.drawPoints[1];
      const d = sub(c2, c1);
      const l = len(d);
      const width = l > 1e-6 ? Math.max(0.2, Math.abs((d.x * (cur.y - c1.y) - d.y * (cur.x - c1.x)) / l) * 2) : Math.max(0.2, dist(c1, cur) * 2);
      const verts = makeSlotVertices(c1, c2, width);
      this.drawEntity(
        ctx,
        { id: -1, type: 'LWPOLYLINE', layer: this.config.activeLayer, vertices: verts, closed: true },
        '#38bdf8',
        1.5,
        0,
        0,
        ppu,
        toScr,
      );
      const [mx, my] = toScr((c1.x + c2.x) * 0.5, (c1.y + c2.y) * 0.5);
      this.drawDimLabel(ctx, mx, my - 14, `W ${width.toFixed(2)}`);
    } else if (this.transformStep && this.transformStep.kind !== 'offset' && this.transformStep.pts.length === 1) {
      const p0 = this.transformStep.pts[0];
      const [x1, y1] = toScr(p0.x, p0.y);
      const [x2, y2] = toScr(cur.x, cur.y);
      ctx.beginPath();
      ctx.moveTo(x1, y1);
      ctx.lineTo(x2, y2);
      ctx.stroke();
    } else if (this.config.tool === 'offset') {
      const targetId =
        this.transformStep?.kind === 'offset' && this.transformStep.targetId !== null
          ? this.transformStep.targetId
          : this.selectedIds.size === 1
            ? [...this.selectedIds][0]
            : null;
      if (targetId !== null) {
        const ent = this.doc.getEntity(targetId);
        if (ent) {
          const tpl = offsetEntity(ent, this.config.offsetDistance, cur);
          if (tpl) {
            this.drawEntity(ctx, { ...tpl, id: -1 } as CadEntity, '#38bdf8', 1.5, 0, 0, ppu, toScr);
          }
        }
      }
    }

    ctx.restore();
  }

  private drawDimLabel(ctx: CanvasRenderingContext2D, x: number, y: number, text: string): void {
    ctx.save();
    ctx.setLineDash([]);
    ctx.font = '11px monospace';
    const w = ctx.measureText(text).width + 10;
    ctx.fillStyle = 'rgba(15, 23, 42, 0.85)';
    ctx.fillRect(x - w / 2, y - 9, w, 18);
    ctx.fillStyle = '#e2e8f0';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(text, x, y);
    ctx.restore();
  }

  private drawBatchFilletPreview(
    ctx: CanvasRenderingContext2D,
    ppu: number,
    toScr: (x: number, y: number) => [number, number],
  ): void {
    const items = previewBatchFillet(
      this.doc,
      [...this.selectedIds],
      this.config.filletType,
      this.config.filletRadius,
      this.config.filletClearance,
      this.config.filletScope,
    );
    if (!items.length) return;
    ctx.save();
    for (const item of items) {
      const src = this.doc.getEntity(item.entityId);
      if (!src || src.type !== 'LWPOLYLINE') continue;
      // 绘制实时预览完整轮廓
      this.drawEntity(
        ctx,
        { id: -1, type: 'LWPOLYLINE', layer: src.layer, vertices: item.previewVertices, closed: src.closed },
        this.config.filletType === 'remove' ? '#f59e0b' : '#22c55e',
        2.3,
        0,
        0,
        ppu,
        toScr,
      );
      // 标出过短而无法倒圆的拐角红叉
      ctx.strokeStyle = '#ef4444';
      ctx.lineWidth = 2.2;
      for (const bad of item.invalidCorners) {
        const [bx, by] = toScr(bad.x, bad.y);
        ctx.beginPath();
        ctx.moveTo(bx - 5, by - 5);
        ctx.lineTo(bx + 5, by + 5);
        ctx.moveTo(bx + 5, by - 5);
        ctx.lineTo(bx - 5, by + 5);
        ctx.stroke();
      }
    }
    ctx.restore();
  }

  private drawFilletPreview(
    ctx: CanvasRenderingContext2D,
    prev: FilletTargetPreview,
    ppu: number,
    toScr: (x: number, y: number) => [number, number],
  ): void {
    const [vx, vy] = toScr(prev.corner.x, prev.corner.y);
    ctx.save();
    if (!prev.valid) {
      ctx.strokeStyle = '#ef4444';
      ctx.lineWidth = 2.4;
      ctx.beginPath();
      ctx.moveTo(vx - 7, vy - 7);
      ctx.lineTo(vx + 7, vy + 7);
      ctx.moveTo(vx + 7, vy - 7);
      ctx.lineTo(vx - 7, vy + 7);
      ctx.stroke();
      ctx.restore();
      return;
    }

    if (prev.isReplacement && prev.replacedArcs?.length) {
      ctx.strokeStyle = '#f59e0b';
      ctx.lineWidth = 2;
      ctx.setLineDash([4, 3]);
      for (const a of prev.replacedArcs) {
        const [cx, cy] = toScr(a.center.x, a.center.y);
        ctx.beginPath();
        ctx.arc(cx, cy, a.radius * ppu, -a.startAngle, -a.endAngle, a.ccw);
        ctx.stroke();
      }
      ctx.setLineDash([]);
    }

    const isRemove = prev.kind === 'remove';
    ctx.strokeStyle = isRemove ? '#f59e0b' : '#22c55e';
    ctx.lineWidth = 2.6;
    for (const a of prev.arcs) {
      const [cx, cy] = toScr(a.center.x, a.center.y);
      ctx.beginPath();
      ctx.arc(cx, cy, a.radius * ppu, -a.startAngle, -a.endAngle, a.ccw);
      ctx.stroke();
    }
    // 角点十字标记
    ctx.fillStyle = isRemove ? '#f59e0b' : '#22c55e';
    ctx.beginPath();
    ctx.arc(vx, vy, 3.5, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }
}

export { ccwSweep, normAngle };
