import { buildObject } from '@shibalens/loaders';
import { drawingToDoc, writeDxf, type DrawingData } from '@shibalens/loaders/dxf';
import { getPlatform } from '@shibalens/platform';
import { getViewer, syncHistoryFlagsExternal } from '../actions';
import { getState, setState, toast } from '../store';
import { alignEntities, distributeEntities, type AlignMode } from './align';
import { applyPolarArray, applyRectangularArray } from './array';
import { autoCloseContours, findOpenEndpoints } from './autoClose';
import { applyBooleanOp } from './booleanOps';
import {
  analyzeMillability,
  alignDrawingToSheetOrigin,
  batchSetCircleRadius,
  calibrateDrawingScale,
  computeSheetUtilization,
  convertTextToOutlines,
  insertHardwareTemplate,
  selectSimilar,
} from './cncTools';
import { resolveCommand } from './commands';
import { applySelectionRelation, applySketchConstraint } from './constraints';
import { CadDocument } from './document';
import { CadEditorController } from './editorController';
import { batchApplyFilletToPolylines, previewBatchFillet } from './fillet';
import { entitiesBBox } from './geometry2d';
import { applyAutoNesting, applyNestingPlanToDoc, extractSerializableParts } from './nesting';
import { runMultiStrategyNesting, type SerializablePart } from './nestingCore';
import type { NestingWorkerResponse } from './nesting.worker';
import { offsetEntity } from './offset';
import { analyzeDuplicates, applyOverkill } from './overkill';
import { convertPathToBiArcPolyline } from './pen';
import { exportCadToSvg, importSvgToCad } from './svgBridge';
import type {
  AutoCloseOptions,
  BooleanOp,
  CadEntity,
  CadSheetConfig,
  CadTool,
  CadWorkMode,
  CncFilletType,
  FilletBatchScope,
  FilletInteractionMode,
  MillabilityReport,
  NestingCutMode,
  NestingPlanCandidate,
  NestingResult,
  NestingRotationMode,
  OverkillAnalysis,
  OverkillOptions,
  PolarArrayOptions,
  RectArrayOptions,
  SketchConstraintKind,
  Vec2,
} from './types';

let controller: CadEditorController | null = null;
let nestingWorker: Worker | null = null;
let nestingBaseEntities: CadEntity[] | null = null;
let nestingPartsSnapshot: SerializablePart[] | null = null;
let nestingUndoRecorded = false;
let nestingApplyingPlan = false;
let nestingLatestPlans: NestingPlanCandidate[] = [];
let nestingActivePartGap = 6;

function resetNestingSession(terminateWorker = true): void {
  if (terminateWorker && nestingWorker) {
    nestingWorker.terminate();
    nestingWorker = null;
  }
  nestingBaseEntities = null;
  nestingPartsSnapshot = null;
  nestingUndoRecorded = false;
  nestingLatestPlans = [];
}

export function getCadController(): CadEditorController | null {
  return controller;
}

export function getCadDocument(): CadDocument | null {
  return controller?.doc ?? null;
}

function syncControllerConfig(): void {
  if (!controller) return;
  const s = getState();
  controller.updateConfig({
    sessionMode: s.cadSessionMode,
    workMode: s.cadWorkMode,
    tool: s.cadTool,
    activeLayer: s.cadActiveLayer,
    snapEnabled: s.cadSnapEnabled,
    ortho: s.cadOrtho,
    gridVisible: s.cadGridVisible,
    gridStep: s.cadGridStep,
    nudgeStep: s.cadNudgeStep,
    filletType: s.cadFilletType,
    filletMode: s.cadFilletMode,
    filletScope: s.cadFilletScope,
    filletRadius: s.cadFilletRadius,
    filletClearance: s.cadFilletClearance,
    offsetDistance: s.cadOffsetDistance,
    polygonSides: s.cadPolygonSides,
    chamferDist: s.cadChamferDist,
    sheet: s.cadSheet,
    millToolDia: s.cadMillToolDia,
    showMillability: s.cadShowMillability,
    showOpenEndpoints: s.cadShowOpenEndpoints,
    duplicateHighlight: s.cadDuplicateHighlight,
    arrayPreview: s.cadTool === 'array' ? s.cadArrayPreview : null,
  });
}

export function setCadWorkMode(mode: CadWorkMode): void {
  setState({ cadWorkMode: mode, cadCmdBuffer: '' });
  syncControllerConfig();
}

export function setCadTool(tool: CadTool): void {
  if (getState().cadSessionMode === 'nest' && tool !== 'select') return;
  const patch: Partial<ReturnType<typeof getState>> = { cadTool: tool, cadContextMenu: null, cadCmdBuffer: '' };
  if (['fillet', 'array', 'node', 'chamfer', 'polygon', 'offset'].includes(tool)) {
    patch.cadInspectorTab = 'props';
  }
  if (tool !== 'measure2d') patch.cadMeasureResult = null;
  setState(patch);
  syncControllerConfig();
}

export function setCadInspectorTab(tab: 'props' | 'check'): void {
  setState({ cadInspectorTab: tab });
}

export function setCadActiveLayer(name: string): void {
  setState({ cadActiveLayer: name });
  syncControllerConfig();
}

export function toggleCadSnap(): void {
  setState((s) => ({ cadSnapEnabled: !s.cadSnapEnabled }));
  syncControllerConfig();
}

export function toggleCadOrtho(): void {
  setState((s) => ({ cadOrtho: !s.cadOrtho }));
  syncControllerConfig();
}

export function toggleCadGrid(): void {
  setState((s) => ({ cadGridVisible: !s.cadGridVisible }));
  syncControllerConfig();
}

export function toggleCadToolbarCols(): void {
  setState((s) => ({ cadToolbarCols: s.cadToolbarCols === 2 ? 1 : 2 }));
}

export function setCadGridStep(step: number): void {
  if (!Number.isFinite(step) || step <= 0) return;
  setState({ cadGridStep: step });
  syncControllerConfig();
}

export function setCadNudgeStep(step: number): void {
  if (!Number.isFinite(step) || step <= 0) return;
  setState({ cadNudgeStep: step });
  syncControllerConfig();
}

export function setCadFilletSettings(patch: {
  type?: CncFilletType;
  mode?: FilletInteractionMode;
  scope?: FilletBatchScope;
  radius?: number;
  clearance?: number;
}): void {
  setState((s) => ({
    cadFilletType: patch.type ?? s.cadFilletType,
    cadFilletMode: patch.mode ?? s.cadFilletMode,
    cadFilletScope: patch.scope ?? s.cadFilletScope,
    cadFilletRadius: patch.radius !== undefined && Number.isFinite(patch.radius) ? Math.max(0.01, patch.radius) : s.cadFilletRadius,
    cadFilletClearance: patch.clearance !== undefined && Number.isFinite(patch.clearance) ? Math.max(0, patch.clearance) : s.cadFilletClearance,
  }));
  syncControllerConfig();
}

export function setCadOffsetDistance(d: number): void {
  if (!Number.isFinite(d) || d <= 0) return;
  setState({ cadOffsetDistance: d });
  syncControllerConfig();
}

export function setCadShowOpenEndpoints(on: boolean): void {
  setState({ cadShowOpenEndpoints: on });
  syncControllerConfig();
}

export function setCadDuplicateHighlight(on: boolean): void {
  setState({ cadDuplicateHighlight: on });
  syncControllerConfig();
}

export function setCadArrayPreview(patch: Partial<{ mode: 'rect' | 'polar'; rect: RectArrayOptions; polar: PolarArrayOptions }>): void {
  setState((s) => ({ cadArrayPreview: { ...s.cadArrayPreview, ...patch } }));
  syncControllerConfig();
}

function startCadSession(mode: 'edit' | 'nest'): void {
  const viewer = getViewer();
  if (!viewer) return;
  if (getState().cadEditMode) {
    switchCadSessionMode(mode);
    return;
  }
  const raw = viewer.getDrawingData() as DrawingData | null;
  const doc = raw ? CadDocument.fromDrawingData(raw) : CadDocument.createBlank('mm');

  // 如果当前处于测量/剖切模式先关闭
  const st = getState();
  if (st.panels.measure) viewer.setMeasureTool(null);

  resetNestingSession();
  const defaultLayer = doc.layers.find((l) => l.visible)?.name ?? doc.layers[0]?.name ?? '0';
  setState({
    cadEditMode: true,
    cadSessionMode: mode,
    cadDirty: false,
    cadTool: 'select',
    cadInspectorTab: 'props',
    cadActiveLayer: defaultLayer,
    cadSelectedIds: [],
    cadDocVersion: Date.now(),
    cadSheet: mode === 'nest' ? { ...st.cadSheet, enabled: true } : st.cadSheet,
    cadFilletHint: null,
    cadShowOpenEndpoints: false,
    cadDuplicateHighlight: false,
    cadContextMenu: null,
    cadTextPrompt: null,
    cadNestingProgress: null,
    cadNestingPlans: [],
    cadActiveNestingPlanId: null,
    canUndo: false,
    canRedo: false,
    panels: { ...st.panels, tree: true, info: true, measure: false, explode: false, clip: false },
  });

  viewer.setEditMode(true);
  const s = getState();
  controller = new CadEditorController(
    viewer,
    doc,
    {
      sessionMode: s.cadSessionMode,
      workMode: s.cadWorkMode,
      tool: s.cadTool,
      activeLayer: s.cadActiveLayer,
      snapEnabled: s.cadSnapEnabled,
      ortho: s.cadOrtho,
      gridVisible: s.cadGridVisible,
      gridStep: s.cadGridStep,
      nudgeStep: s.cadNudgeStep,
      filletType: s.cadFilletType,
      filletMode: s.cadFilletMode,
      filletScope: s.cadFilletScope,
      filletRadius: s.cadFilletRadius,
      filletClearance: s.cadFilletClearance,
      offsetDistance: s.cadOffsetDistance,
      polygonSides: s.cadPolygonSides,
      chamferDist: s.cadChamferDist,
      sheet: s.cadSheet,
      millToolDia: s.cadMillToolDia,
      showMillability: s.cadShowMillability,
      showOpenEndpoints: s.cadShowOpenEndpoints,
      duplicateHighlight: s.cadDuplicateHighlight,
      arrayPreview: null,
    },
    {
      onStateChange: (p) => {
        if (p.docVersion !== undefined && !nestingApplyingPlan && nestingBaseEntities) {
          nestingBaseEntities = null;
          nestingPartsSnapshot = null;
          nestingUndoRecorded = false;
          setState({ cadNestingPlans: [], cadActiveNestingPlanId: null });
        }
        setState((cur) => ({
          cadTool: p.tool ?? cur.cadTool,
          cadActiveLayer: p.activeLayer ?? cur.cadActiveLayer,
          cadSelectedIds: p.selectedIds ?? cur.cadSelectedIds,
          cadDirty: p.dirty ?? cur.cadDirty,
          canUndo: p.canUndo ?? cur.canUndo,
          canRedo: p.canRedo ?? cur.canRedo,
          cadDocVersion: p.docVersion ?? cur.cadDocVersion,
          cadCursor: p.cursor !== undefined ? p.cursor : cur.cadCursor,
          cadFilletHint: p.filletHint !== undefined ? p.filletHint : cur.cadFilletHint,
        }));
      },
      onToolChange: (t) => setCadTool(t),
      onToggleOrtho: () => toggleCadOrtho(),
      onToggleSnap: () => toggleCadSnap(),
      onToggleGrid: () => toggleCadGrid(),
      onSaveDxf: () => void saveCadDxf(),
      onContextMenu: (m) => setState({ cadContextMenu: m }),
      onPickPolarCenter: (pt) => {
        setState((cur) => ({
          cadArrayPreview: {
            ...cur.cadArrayPreview,
            polar: { ...cur.cadArrayPreview.polar, center: { x: Number(pt.x.toFixed(3)), y: Number(pt.y.toFixed(3)) } },
          },
        }));
        syncControllerConfig();
      },
      onRequestText: (pt) => setState({ cadTextPrompt: { x: pt.x, y: pt.y } }),
      onCmdBufferChange: (buf) => setState({ cadCmdBuffer: buf }),
      onRunCommand: (raw) => runCadCommand(raw),
      onMeasureResult: (res) => setState({ cadMeasureResult: res }),
      onSelectedNodesChange: (nodes) => setState({ cadSelectedNodes: nodes }),
      onGroupSelection: () => cadGroupSelection(),
      onUngroupSelection: () => cadUngroupSelection(),
    },
  );
}

export function enterCadEditMode(): void {
  startCadSession('edit');
}

export function enterCadNestMode(): void {
  startCadSession('nest');
}

export function switchCadSessionMode(mode: 'edit' | 'nest'): void {
  if (!getState().cadEditMode) {
    startCadSession(mode);
    return;
  }
  setState((cur) => ({
    cadSessionMode: mode,
    cadTool: 'select',
    cadContextMenu: null,
    cadCmdBuffer: '',
    cadMeasureResult: null,
    cadFilletHint: null,
    cadSheet: mode === 'nest' ? { ...cur.cadSheet, enabled: true } : cur.cadSheet,
    panels: { ...cur.panels, info: true },
  }));
  syncControllerConfig();
  controller?.scheduleDraw();
}

export async function exitCadEditMode(applyChanges = true): Promise<void> {
  const viewer = getViewer();
  const ctrl = controller;
  if (!ctrl) {
    setState({ cadEditMode: false, cadSessionMode: 'edit' });
    return;
  }
  const doc = ctrl.doc;
  const shouldRebuild = applyChanges && doc.dirty;

  ctrl.dispose();
  controller = null;

  if (viewer) {
    if (shouldRebuild) {
      try {
        const drawingData = doc.toDrawingData();
        const modelDoc = drawingToDoc(drawingData, getState().model?.name ?? 'Drawing');
        const newRoot = await buildObject(modelDoc);
        viewer.replaceDrawingRoot(newRoot, drawingData);
      } catch {
        // 如果文档全部被删空，仅清退编辑态不崩溃
      }
    }
    viewer.setEditMode(false);
  }

  resetNestingSession();
  setState({
    cadEditMode: false,
    cadSessionMode: 'edit',
    cadSelectedIds: [],
    cadContextMenu: null,
    cadTextPrompt: null,
    cadNestingProgress: null,
    cadNestingPlans: [],
    cadActiveNestingPlanId: null,
    cadShowOpenEndpoints: false,
    cadDuplicateHighlight: false,
    cadShowMillability: false,
    cadMeasureResult: null,
    cadSelectedNodes: [],
    cadCmdBuffer: '',
    cadFilletHint: null,
  });
  syncHistoryFlagsExternal();
}

export async function createNewBlankDxf(): Promise<void> {
  const viewer = getViewer();
  if (!viewer) return;
  if (getState().cadEditMode) await exitCadEditMode(false);

  const blank = CadDocument.createBlank('mm');
  // 放一个参考原点虚框或直接空画布（为了能构建有效空 ModelDoc，加一条默认 100x60 外框或空白占位后立即移除）
  const data = blank.toDrawingData();
  const placeholderData: DrawingData = {
    ...data,
    entities: [
      {
        type: 'LWPOLYLINE',
        layer: 'Outline',
        closed: true,
        elevation: 0,
        vertices: [
          { x: 0, y: 0 },
          { x: 100, y: 0 },
          { x: 100, y: 60 },
          { x: 0, y: 60 },
        ],
      },
    ],
  };
  const doc = drawingToDoc(placeholderData, 'Untitled');
  const root = await buildObject(doc);
  viewer.setModel(root, { name: 'Untitled', format: 'DXF', unit: 'mm', upAxis: 'Z', solid: false, drawing: true });
  document.title = 'Untitled · ShibaLens';
  enterCadEditMode();
  // 默认带一个 100x60mm 样板矩形方便立即体验 CNC 狗骨/圆角，或用户按 Delete 一键清空
  toast('info', 'cad.newDxfHint');
}

export async function saveCadDxf(): Promise<void> {
  const doc = getCadDocument();
  if (!doc) return;
  const data = doc.toDrawingData();
  const dxfText = writeDxf(data, { layerOrder: doc.layers.map((l) => l.name) });
  const baseName = (getState().model?.name || 'drawing').replace(/\.(dxf|dwg)$/i, '');
  const fileName = `${baseName}.dxf`;
  await getPlatform().saveFile(fileName, new Blob([dxfText], { type: 'application/dxf;charset=utf-8' }));
  doc.markSaved();
  setState({ cadDirty: false });
  toast('success', 'cad.saved', { name: fileName });
}

export function cadUndo(): void {
  controller?.undo();
}

export function cadRedo(): void {
  controller?.redo();
}

export function cadEscape(): void {
  if (getState().cadContextMenu) {
    setState({ cadContextMenu: null });
    return;
  }
  if (getState().cadTextPrompt) {
    setState({ cadTextPrompt: null });
    return;
  }
  controller?.escape();
}

export function cadFitAll(): void {
  controller?.fitAll();
}

export function cadFocusPoint(pt: Vec2): void {
  controller?.focusPoint(pt);
}

export function cadSubmitCommand(raw: string): boolean {
  return controller?.submitCommandInput(raw) ?? false;
}

export function cadCommitText(text: string, height: number): void {
  const prompt = getState().cadTextPrompt;
  setState({ cadTextPrompt: null });
  if (!controller || !prompt || !text.trim()) return;
  const created = controller.doc.addEntity({
    type: 'TEXT',
    layer: getState().cadActiveLayer,
    text: text.trim(),
    position: { x: prompt.x, y: prompt.y },
    height: Math.max(0.5, height || 5),
    rotationDeg: 0,
  });
  controller.setSelection([created.id]);
  controller.notifyDocMutated();
}

// ───────────────────────── 图层操作 ─────────────────────────

export function cadAddLayer(name: string, color = '#00c8ff'): void {
  if (!controller) return;
  const layer = controller.doc.addLayer(name, color);
  setState({ cadActiveLayer: layer.name });
  syncControllerConfig();
  controller.notifyDocMutated();
}

export function cadRenameLayer(oldName: string, newName: string): void {
  if (!controller) return;
  if (controller.doc.renameLayer(oldName, newName)) {
    if (getState().cadActiveLayer.toLowerCase() === oldName.toLowerCase()) {
      setState({ cadActiveLayer: newName.trim() });
      syncControllerConfig();
    }
    controller.notifyDocMutated();
  }
}

export function cadSetLayerColor(name: string, color: string): void {
  if (!controller) return;
  controller.doc.setLayerColor(name, color);
  controller.notifyDocMutated();
}

export function cadSetLayerVisible(name: string, visible: boolean): void {
  if (!controller) return;
  controller.doc.setLayerVisible(name, visible);
  controller.notifyDocMutated();
}

export function cadSetLayerLocked(name: string, locked: boolean): void {
  if (!controller) return;
  controller.doc.setLayerLocked(name, locked);
  controller.notifyDocMutated();
}

export function cadIsolateLayer(name: string): void {
  if (!controller) return;
  controller.doc.isolateLayer(name);
  setState({ cadActiveLayer: name });
  syncControllerConfig();
  controller.notifyDocMutated();
}

export function cadShowAllLayers(): void {
  if (!controller) return;
  controller.doc.showAllLayers();
  controller.notifyDocMutated();
}

export function cadHideAllLayers(): void {
  if (!controller) return;
  controller.doc.hideAllLayers();
  controller.notifyDocMutated();
}

export function cadMoveLayer(fromIdx: number, toIdx: number): void {
  if (!controller) return;
  if (controller.doc.moveLayer(fromIdx, toIdx)) {
    controller.notifyDocMutated();
  }
}

export function cadMoveLayerTo(name: string, pos: 'up' | 'down' | 'top' | 'bottom'): void {
  if (!controller) return;
  if (controller.doc.moveLayerTo(name, pos)) {
    controller.notifyDocMutated();
  }
}

export function cadDeleteLayer(name: string): void {
  if (!controller) return;
  if (controller.doc.deleteLayer(name, '0')) {
    if (getState().cadActiveLayer.toLowerCase() === name.toLowerCase()) {
      setState({ cadActiveLayer: '0' });
      syncControllerConfig();
    }
    controller.notifyDocMutated();
  }
}

export function cadSelectByLayer(name: string): void {
  if (!controller) return;
  const ids = controller.doc.selectByLayer(name).map((e) => e.id);
  controller.setSelection(ids);
}

// ───────────────────────── 选中图形操作与精调 ─────────────────────────

export function cadMoveSelectionToLayer(layerName: string): void {
  if (!controller) return;
  const ids = getState().cadSelectedIds;
  if (!ids.length) return;
  controller.doc.moveEntitiesToLayer(ids, layerName);
  controller.notifyDocMutated();
  toast('info', 'cad.movedToLayer', { layer: layerName, count: ids.length });
}

export function cadCopySelectionToLayer(layerName: string): void {
  if (!controller) return;
  const ids = getState().cadSelectedIds;
  if (!ids.length) return;
  const copies = controller.doc.copyEntitiesToLayer(ids, layerName);
  controller.setSelection(copies.map((c) => c.id));
  controller.notifyDocMutated();
}

export function cadNudgeSelection(dx: number, dy: number): void {
  if (!controller) return;
  const ids = getState().cadSelectedIds;
  if (!ids.length) return;
  controller.doc.translateEntities(ids, dx, dy, true);
  controller.notifyDocMutated();
}

export function cadRotateSelection(deg: number): void {
  if (!controller) return;
  const ids = getState().cadSelectedIds;
  if (!ids.length) return;
  const box = entitiesBBox(controller.doc.getEntities(ids));
  if (!box) return;
  const center = { x: (box.minX + box.maxX) * 0.5, y: (box.minY + box.maxY) * 0.5 };
  controller.doc.rotateEntities(ids, center, (deg * Math.PI) / 180, true);
  controller.notifyDocMutated();
}

export function cadMirrorSelection(axis: 'horizontal' | 'vertical', keepOriginal = false): void {
  if (!controller) return;
  const ids = getState().cadSelectedIds;
  if (!ids.length) return;
  const box = entitiesBBox(controller.doc.getEntities(ids));
  if (!box) return;
  const cx = (box.minX + box.maxX) * 0.5;
  const cy = (box.minY + box.maxY) * 0.5;
  const a = { x: cx, y: cy };
  const b = axis === 'horizontal' ? { x: cx + 1, y: cy } : { x: cx, y: cy + 1 };
  const created = controller.doc.mirrorEntities(ids, a, b, keepOriginal);
  if (keepOriginal && created.length) controller.setSelection(created.map((c) => c.id));
  controller.notifyDocMutated();
}

export function cadExplodeSelection(): void {
  if (!controller) return;
  const ids = getState().cadSelectedIds;
  if (!ids.length) return;
  const created = controller.doc.explodeEntities(ids);
  if (created.length) {
    controller.setSelection(created.map((c) => c.id));
    controller.notifyDocMutated();
  }
}

export function cadDeleteSelection(): void {
  if (!controller) return;
  const ids = getState().cadSelectedIds;
  if (!ids.length) return;
  controller.doc.removeEntities(ids, true);
  controller.setSelection([]);
  controller.notifyDocMutated();
}

export function cadOffsetSelection(distance: number, outward: boolean): void {
  if (!controller) return;
  const ids = getState().cadSelectedIds;
  if (!ids.length) return;
  const ents = controller.doc.getEntities(ids);
  const createdIds: number[] = [];
  let saved = false;
  for (const e of ents) {
    const box = entitiesBBox([e]);
    if (!box) continue;
    const cx = (box.minX + box.maxX) * 0.5;
    const cy = (box.minY + box.maxY) * 0.5;
    const sidePt = outward ? { x: box.maxX + Math.abs(distance) * 2 + 10, y: cy } : { x: cx, y: cy };
    const tpl = offsetEntity(e, distance, sidePt);
    if (tpl) {
      if (!saved) {
        controller.doc.saveUndo();
        saved = true;
      }
      const added = controller.doc.addEntity(tpl, false);
      createdIds.push(added.id);
    }
  }
  if (createdIds.length) {
    controller.setSelection(createdIds);
    controller.notifyDocMutated();
  }
}

export function cadUpdateSingleEntity(id: number, mutator: (e: CadEntity) => void): void {
  if (!controller) return;
  const e = controller.doc.getEntity(id);
  if (!e || !controller.doc.isLayerEditable(e.layer)) return;
  controller.doc.saveUndo();
  mutator(e);
  controller.notifyDocMutated();
}

// ───────────────────────── CNC 专项：批处理圆角 / 重线 / 闭合 / 阵列 ─────────────────────────

export function cadGetBatchFilletSummary(): { contourCount: number; cornerCount: number; invalidCount: number } {
  if (!controller) return { contourCount: 0, cornerCount: 0, invalidCount: 0 };
  const s = getState();
  if (!s.cadSelectedIds.length) return { contourCount: 0, cornerCount: 0, invalidCount: 0 };
  const previews = previewBatchFillet(
    controller.doc,
    s.cadSelectedIds,
    s.cadFilletType,
    s.cadFilletRadius,
    s.cadFilletClearance,
    s.cadFilletScope,
  );
  let cornerCount = 0;
  let invalidCount = 0;
  for (const p of previews) {
    cornerCount += p.appliedCount;
    invalidCount += p.invalidCorners.length;
  }
  return { contourCount: previews.length, cornerCount, invalidCount };
}

export function cadBatchFilletSelection(mode?: FilletBatchScope): void {
  if (!controller) return;
  const s = getState();
  const scope = mode ?? s.cadFilletScope;
  const ids = s.cadSelectedIds;
  if (!ids.length) {
    toast('warn', 'cad.selectContourFirst');
    return;
  }
  const count = batchApplyFilletToPolylines(controller.doc, ids, s.cadFilletType, s.cadFilletRadius, s.cadFilletClearance, scope);
  if (count > 0) {
    controller.notifyDocMutated();
    toast('success', s.cadFilletType === 'remove' ? 'cad.restoreSharpDone' : 'cad.batchFilletDone', { count });
  } else {
    toast('warn', 'cad.batchFilletNone');
  }
}

export function cadRestoreFilletToNormal(): void {
  if (!controller) return;
  const s = getState();
  const ids = s.cadSelectedIds;
  if (!ids.length) {
    toast('warn', 'cad.selectContourFirst');
    return;
  }
  const count = batchApplyFilletToPolylines(controller.doc, ids, 'normal', s.cadFilletRadius, 0, s.cadFilletScope);
  if (count > 0) {
    controller.notifyDocMutated();
    toast('success', 'cad.restoreNormalDone', { count });
  } else {
    toast('warn', 'cad.batchFilletNone');
  }
}

export function cadRestoreFilletToSharp(): void {
  if (!controller) return;
  const s = getState();
  const ids = s.cadSelectedIds;
  if (!ids.length) {
    toast('warn', 'cad.selectContourFirst');
    return;
  }
  const count = batchApplyFilletToPolylines(controller.doc, ids, 'remove', s.cadFilletRadius, 0, s.cadFilletScope);
  if (count > 0) {
    controller.notifyDocMutated();
    toast('success', 'cad.restoreSharpDone', { count });
  } else {
    toast('warn', 'cad.batchFilletNone');
  }
}

export function cadAnalyzeOverkill(opts: OverkillOptions): OverkillAnalysis | null {
  if (!controller) return null;
  const sel = new Set(getState().cadSelectedIds);
  return analyzeDuplicates(controller.doc, opts, sel);
}

export function cadApplyOverkill(opts: OverkillOptions): void {
  if (!controller) return;
  const sel = new Set(getState().cadSelectedIds);
  const res = applyOverkill(controller.doc, opts, sel);
  setState({ cadDuplicateHighlight: false });
  syncControllerConfig();
  controller.notifyDocMutated();
  toast('success', 'cad.overkillDone', {
    removed: res.removedCount,
    merged: res.mergedCount,
    micro: res.microRemovedCount,
  });
}

export function cadGetOpenEndpoints(tol = 0.001): Vec2[] {
  if (!controller) return [];
  return findOpenEndpoints(controller.doc, undefined, tol);
}

export function cadApplyAutoClose(opts: AutoCloseOptions): void {
  if (!controller) return;
  const sel = new Set(getState().cadSelectedIds);
  const res = autoCloseContours(controller.doc, opts, sel);
  controller.notifyDocMutated();
  toast('success', 'cad.autoCloseDone', {
    closed: res.closedContours,
    joined: res.joinedChains,
    open: res.remainingOpenEndpoints.length,
  });
}

export function cadApplyArray(): void {
  if (!controller) return;
  const s = getState();
  const ids = s.cadSelectedIds;
  if (!ids.length) {
    toast('warn', 'cad.selectEntityFirst');
    return;
  }
  const created =
    s.cadArrayPreview.mode === 'rect'
      ? applyRectangularArray(controller.doc, ids, s.cadArrayPreview.rect)
      : applyPolarArray(controller.doc, ids, s.cadArrayPreview.polar);
  if (created.length) {
    controller.notifyDocMutated();
    toast('success', 'cad.arrayDone', { count: created.length });
  }
}

// ───────────────────────── 双模式 + 平面设计 & CNC 生产增强 ─────────────────────────

export function runCadCommand(raw: string): void {
  const trimmed = raw.trim();
  if (trimmed && controller?.submitCommandInput(trimmed)) {
    setState({ cadCmdBuffer: '' });
    return;
  }
  const input = trimmed || getState().cadLastCommand || '';
  if (!input) return;
  const def = resolveCommand(input);
  if (!def) {
    toast('warn', 'cad.unknownCommand', { cmd: input });
    setState({ cadCmdBuffer: '' });
    return;
  }
  setState({ cadLastCommand: def.alias, cadCmdBuffer: '' });
  if (def.tool) {
    setCadTool(def.tool);
    return;
  }
  switch (def.action) {
    case 'fitAll':
      controller?.fitAll();
      break;
    case 'delete':
      cadDeleteSelection();
      break;
    case 'explode':
      cadExplodeSelection();
      break;
    case 'join':
      cadApplyAutoClose({ tolerance: 0.05, strategy: 'midpoint', onlySelection: true });
      break;
    case 'group':
      cadGroupSelection();
      break;
    case 'ungroup':
      cadUngroupSelection();
      break;
    case 'overkill':
      switchCadSessionMode('edit');
      setState((cur) => ({ cadInspectorTab: 'check', panels: { ...cur.panels, info: true } }));
      break;
    case 'nest':
      switchCadSessionMode('nest');
      break;
    case 'save':
      void saveCadDxf();
      break;
  }
}

export function cadGroupSelection(): void {
  if (!controller) return;
  const ids = getState().cadSelectedIds;
  const gid = controller.doc.groupEntities(ids);
  if (gid !== null) {
    controller.notifyDocMutated();
    toast('success', 'cad.grouped', { count: ids.length });
  }
}

export function cadUngroupSelection(): void {
  if (!controller) return;
  const ids = getState().cadSelectedIds;
  const count = controller.doc.ungroupEntities(ids);
  if (count > 0) {
    controller.notifyDocMutated();
    toast('info', 'cad.ungrouped', { count });
  }
}

export function cadAlign(mode: AlignMode): void {
  if (!controller) return;
  const ids = getState().cadSelectedIds;
  if (alignEntities(controller.doc, ids, mode)) {
    controller.notifyDocMutated();
  } else {
    toast('warn', 'cad.needTwoEntities');
  }
}

export function cadDistribute(axis: 'x' | 'y'): void {
  if (!controller) return;
  const ids = getState().cadSelectedIds;
  if (distributeEntities(controller.doc, ids, axis)) {
    controller.notifyDocMutated();
  } else {
    toast('warn', 'cad.needThreeEntities');
  }
}

export function cadBooleanOp(op: BooleanOp): void {
  if (!controller) return;
  const ids = getState().cadSelectedIds;
  if (ids.length < 2) {
    toast('warn', 'cad.needTwoContours');
    return;
  }
  const created = applyBooleanOp(controller.doc, ids, op);
  if (created.length) {
    controller.setSelection(created.map((e) => e.id));
    controller.notifyDocMutated();
    toast('success', 'cad.booleanDone');
  } else {
    toast('warn', 'cad.booleanFailed');
  }
}

export function cadSelectSimilar(mode: 'sameRadius' | 'sameType' | 'sameLayer'): void {
  if (!controller) return;
  const ids = getState().cadSelectedIds;
  if (!ids.length) {
    toast('warn', 'cad.selectEntityFirst');
    return;
  }
  const matched = selectSimilar(controller.doc, ids[0], mode);
  if (matched.length) {
    controller.setSelection(matched);
    toast('info', 'cad.selectedSimilar', { count: matched.length });
  }
}

export function cadBatchSetCircleRadius(radius: number): void {
  if (!controller || !(radius > 0)) return;
  const ids = getState().cadSelectedIds;
  const count = batchSetCircleRadius(controller.doc, ids, radius);
  if (count > 0) {
    controller.notifyDocMutated();
    toast('success', 'cad.batchHoleUpdated', { count, dia: (radius * 2).toFixed(2) });
  }
}

export function cadConvertPathToBiArc(): void {
  if (!controller) return;
  const ids = getState().cadSelectedIds;
  const targets = controller.doc.getEntities(ids).filter((e) => e.type === 'PATH' && controller!.doc.isLayerEditable(e.layer));
  if (!targets.length) return;
  controller.doc.saveUndo();
  const createdIds: number[] = [];
  for (const t of targets) {
    if (t.type !== 'PATH') continue;
    const poly = convertPathToBiArcPolyline(t, 0.05);
    controller.doc.removeEntities([t.id], false);
    const created = controller.doc.addEntity(poly, false);
    createdIds.push(created.id);
  }
  if (createdIds.length) {
    controller.setSelection(createdIds);
    controller.notifyDocMutated();
    toast('success', 'cad.biArcConverted', { count: createdIds.length });
  }
}

export function cadSplitPolylineAtSelectedNode(): void {
  if (!controller) return;
  if (!controller.splitSelectedPolylineAtNode()) {
    toast('warn', 'cad.selectNodeFirst');
  }
}

export function cadToggleSelectedNodeSmooth(): void {
  controller?.toggleSelectedNodesSmooth();
}

export function cadDeleteSelectedNode(): void {
  controller?.deleteSelectedNodes();
}

export function cadSetChamferDist(d: number): void {
  if (!Number.isFinite(d) || d <= 0) return;
  setState({ cadChamferDist: d });
  syncControllerConfig();
}

export function cadSetPolygonSides(n: number): void {
  if (!Number.isFinite(n)) return;
  setState({ cadPolygonSides: Math.max(3, Math.min(64, Math.round(n))) });
  syncControllerConfig();
}

export function cadSetSheet(patch: Partial<CadSheetConfig>): void {
  setState((s) => ({ cadSheet: { ...s.cadSheet, ...patch } }));
  syncControllerConfig();
}

export function cadAlignToSheet(): void {
  if (!controller) return;
  const margin = getState().cadSheet.margin;
  if (alignDrawingToSheetOrigin(controller.doc, margin)) {
    controller.notifyDocMutated();
    controller.fitAll();
    toast('success', 'cad.alignedToSheet');
  }
}

export function cadGetSheetStats(): { usedArea: number; sheetArea: number; utilization: number; fitsSheet: boolean } | null {
  if (!controller) return null;
  const stats = computeSheetUtilization(controller.doc, getState().cadSheet);
  return {
    usedArea: stats.usedArea,
    sheetArea: stats.sheetArea,
    utilization: stats.ratio * 100,
    fitsSheet: stats.outOfBoundsCount === 0,
  };
}

export function cadToggleMillability(on: boolean): void {
  setState({ cadShowMillability: on });
  syncControllerConfig();
}

export function cadSetMillToolDia(dia: number): void {
  if (!Number.isFinite(dia) || dia <= 0.1) return;
  setState({ cadMillToolDia: dia });
  syncControllerConfig();
}

export function cadAnalyzeMillabilityReport(): MillabilityReport | null {
  if (!controller) return null;
  return analyzeMillability(controller.doc, getState().cadMillToolDia);
}

export function cadCalibrateScale(measured: number, target: number): void {
  if (!controller || !(measured > 0) || !(target > 0)) return;
  const sel = getState().cadSelectedIds;
  const factor = calibrateDrawingScale(controller.doc, measured, target, sel.length ? sel : undefined);
  if (factor !== null) {
    controller.notifyDocMutated();
    controller.fitAll();
    toast('success', 'cad.scaleCalibrated', { factor: factor.toFixed(4) });
  }
}

export function cadInsertTemplate(
  kind: 'camlock3in1' | 'hinge35' | 'roundedRect' | 'polygon',
  params?: { width?: number; height?: number; radius?: number; sides?: number },
): void {
  if (!controller) return;
  const center = controller.getViewportCenter();
  const created = insertHardwareTemplate(controller.doc, kind, center, getState().cadActiveLayer, params);
  if (created.length) {
    controller.setSelection(created.map((e) => e.id));
    controller.notifyDocMutated();
  }
}

export function cadConvertTextToOutlines(): void {
  if (!controller) return;
  const ids = getState().cadSelectedIds;
  const created = convertTextToOutlines(controller.doc, ids);
  if (created.length) {
    controller.setSelection(created.map((e) => e.id));
    controller.notifyDocMutated();
    toast('success', 'cad.textOutlined', { count: created.length });
  }
}

export function cadImportSvgText(svgText: string): void {
  if (!controller) return;
  const created = importSvgToCad(svgText, controller.doc, getState().cadActiveLayer);
  if (created.length) {
    controller.setSelection(created.map((e) => e.id));
    controller.notifyDocMutated();
    controller.fitAll();
    toast('success', 'cad.svgImported', { count: created.length });
  }
}

export function cadImportSvgFile(): void {
  if (!controller) return;
  const input = document.createElement('input');
  input.type = 'file';
  input.accept = '.svg,image/svg+xml';
  input.onchange = async () => {
    const file = input.files?.[0];
    if (!file) return;
    const text = await file.text();
    cadImportSvgText(text);
  };
  input.click();
}

export async function cadExportSvg(): Promise<void> {
  const doc = getCadDocument();
  if (!doc) return;
  const svg = exportCadToSvg(doc);
  const baseName = (getState().model?.name || 'drawing').replace(/\.(dxf|dwg|svg)$/i, '');
  const fileName = `${baseName}.svg`;
  await getPlatform().saveFile(fileName, new Blob([svg], { type: 'image/svg+xml;charset=utf-8' }));
  toast('success', 'cad.svgExported', { name: fileName });
}

export async function cadExportPureMachiningDxf(): Promise<void> {
  const doc = getCadDocument();
  if (!doc) return;
  const data = doc.toDrawingData();
  const skipSet = new Set(['dim', 'dims', 'dimension', 'dimensions', 'text', 'annotation', 'annotations', 'defpoints']);
  for (const l of doc.layers) {
    if (!l.visible) skipSet.add(l.name.toLowerCase());
  }
  const filtered: DrawingData = {
    ...data,
    entities: data.entities.filter((e) => !skipSet.has((e.layer || '0').toLowerCase()) && e.type !== 'TEXT'),
  };
  const dxfText = writeDxf(filtered, { layerOrder: doc.layers.filter((l) => !skipSet.has(l.name.toLowerCase())).map((l) => l.name) });
  const baseName = (getState().model?.name || 'drawing').replace(/\.(dxf|dwg)$/i, '');
  const fileName = `${baseName}_cnc.dxf`;
  await getPlatform().saveFile(fileName, new Blob([dxfText], { type: 'application/dxf;charset=utf-8' }));
  toast('success', 'cad.pureDxfExported', { name: fileName });
}

export function cadApplyConstraint(kind: SketchConstraintKind): void {
  if (!controller) return;
  const ids = getState().cadSelectedIds;
  if (applySketchConstraint(controller.doc, ids, kind)) {
    controller.notifyDocMutated();
    toast('success', 'cad.constraint.applied');
  }
}

export function cadSetSelectionRelation(value: number): void {
  if (!controller) return;
  const ids = getState().cadSelectedIds;
  if (applySelectionRelation(controller.doc, ids, value)) {
    controller.notifyDocMutated();
  }
}

export function cadRunAutoNesting(opts: {
  partGap: number;
  allowRotate90: boolean;
  onlySelection: boolean;
}): NestingResult | null {
  if (!controller) return null;
  const s = getState();
  const sheet = s.cadSheet;
  const res = applyAutoNesting(
    controller.doc,
    {
      sheetWidth: sheet.width,
      sheetHeight: sheet.height,
      margin: sheet.margin,
      partGap: opts.partGap,
      allowRotate90: opts.allowRotate90,
      sheetSpacing: 80,
      onlySelection: opts.onlySelection,
    },
    s.cadSelectedIds,
  );
  if (res.partCount === 0) {
    toast('warn', 'cad.nest.empty');
    return res;
  }
  setState({
    cadSheet: { ...sheet, enabled: true, sheetCount: Math.max(1, res.sheetCount), sheetSpacing: 80 },
  });
  syncControllerConfig();
  controller.notifyDocMutated();
  controller.fitAll();
  if (res.unplacedCount > 0) {
    toast('warn', 'cad.nest.partial', {
      placed: res.placedCount,
      unplaced: res.unplacedCount,
      sheets: res.sheetCount,
      pct: res.utilizationPct.toFixed(1),
    });
  } else {
    toast('success', 'cad.nest.done', {
      count: res.placedCount,
      sheets: res.sheetCount,
      pct: res.utilizationPct.toFixed(1),
    });
  }
  return res;
}

export function cadSelectNestingPlan(planId: string): NestingResult | null {
  if (!controller || !nestingBaseEntities || !nestingPartsSnapshot) return null;
  const plan =
    getState().cadNestingPlans.find((p) => p.id === planId) ??
    nestingLatestPlans.find((p) => p.id === planId);
  if (!plan) return null;

  const doc = controller.doc;
  const sheet = getState().cadSheet;
  const recordUndo = !nestingUndoRecorded;
  if (recordUndo) {
    doc.saveUndo();
    nestingUndoRecorded = true;
  }

  nestingApplyingPlan = true;
  try {
    doc.entities = structuredClone(nestingBaseEntities);
    applyNestingPlanToDoc(doc, nestingPartsSnapshot, plan, 80, nestingActivePartGap, false);
    setState({
      cadSheet: {
        ...sheet,
        enabled: true,
        width: plan.sheetWidth,
        height: plan.sheetHeight,
        sheetCount: Math.max(1, plan.result.sheetCount),
        sheetSpacing: 80,
      },
      cadActiveNestingPlanId: plan.id,
    });
    syncControllerConfig();
    controller.notifyDocMutated();
    controller.fitAll();
  } finally {
    nestingApplyingPlan = false;
  }

  if (plan.result.unplacedCount > 0) {
    toast('warn', 'cad.nest.partial', {
      placed: plan.result.placedCount,
      unplaced: plan.result.unplacedCount,
      sheets: plan.result.sheetCount,
      pct: plan.result.utilizationPct.toFixed(1),
    });
  } else {
    toast('success', 'cad.nest.done', {
      count: plan.result.placedCount,
      sheets: plan.result.sheetCount,
      pct: plan.result.utilizationPct.toFixed(1),
    });
  }
  return plan.result;
}

export function cadStartMultiNesting(opts: {
  partGap: number;
  cutMode: NestingCutMode;
  rotationMode: NestingRotationMode;
  trueShape: boolean;
  compareSheetOrientations: boolean;
  grainLockedLayers: string[];
  onlySelection: boolean;
}): void {
  if (!controller) return;

  const s = getState();
  const sheet = s.cadSheet;
  const restrict = opts.onlySelection && s.cadSelectedIds.length > 0 ? s.cadSelectedIds : undefined;
  const options = {
    sheetWidth: sheet.width,
    sheetHeight: sheet.height,
    margin: sheet.margin,
    partGap: opts.partGap,
    allowRotate90: opts.rotationMode !== 'none',
    cutMode: opts.cutMode,
    rotationMode: opts.rotationMode,
    trueShape: opts.trueShape,
    compareSheetOrientations: opts.compareSheetOrientations,
    grainLockedLayers: opts.grainLockedLayers,
    sheetSpacing: 80,
    onlySelection: opts.onlySelection,
  };

  // 若已有旧排料方案且尚未手动改图，恢复排料前实体基准以保证旋转不累积误差
  const baseEntities = nestingBaseEntities
    ? structuredClone(nestingBaseEntities)
    : structuredClone(controller.doc.entities);

  if (nestingWorker) {
    nestingWorker.terminate();
    nestingWorker = null;
  }

  const workDoc = controller.doc;
  const currentEntities = workDoc.entities;
  workDoc.entities = structuredClone(baseEntities);
  const parts = extractSerializableParts(workDoc, options, restrict);
  workDoc.entities = currentEntities;

  if (!parts.length) {
    toast('warn', 'cad.nest.empty');
    return;
  }

  nestingBaseEntities = baseEntities;
  nestingPartsSnapshot = parts;
  nestingUndoRecorded = false;
  nestingLatestPlans = [];
  nestingActivePartGap = Math.max(0, opts.partGap);

  setState({
    cadNestingProgress: {
      running: true,
      completed: 0,
      total: opts.compareSheetOrientations && Math.abs(sheet.width - sheet.height) > 1 ? 12 : 11,
      roundKey: 'cad.nest.roundBaseline',
    },
    cadNestingPlans: [],
    cadActiveNestingPlanId: null,
  });

  const finishWithPlans = (topPlans: NestingPlanCandidate[]) => {
    nestingLatestPlans = topPlans;
    setState({
      cadNestingProgress: null,
      cadNestingPlans: topPlans,
    });
    if (topPlans.length > 0) {
      cadSelectNestingPlan(topPlans[0].id);
    }
  };

  if (typeof Worker === 'undefined') {
    const { topPlans } = runMultiStrategyNesting(parts, options);
    finishWithPlans(topPlans);
    return;
  }

  const worker = new Worker(new URL('./nesting.worker.ts', import.meta.url), { type: 'module' });
  nestingWorker = worker;

  worker.addEventListener('message', (e: MessageEvent<NestingWorkerResponse>) => {
    if (nestingWorker !== worker) return;
    const msg = e.data;
    if (msg.type === 'progress') {
      if (msg.progress.bestPlan) {
        const exists = nestingLatestPlans.some((p) => p.id === msg.progress.bestPlan!.id);
        if (!exists) nestingLatestPlans = [msg.progress.bestPlan, ...nestingLatestPlans].slice(0, 4);
      }
      setState({ cadNestingProgress: msg.progress });
    } else if (msg.type === 'done') {
      worker.terminate();
      nestingWorker = null;
      finishWithPlans(msg.topPlans);
    } else {
      worker.terminate();
      nestingWorker = null;
      setState({ cadNestingProgress: null });
    }
  });

  worker.addEventListener('error', () => {
    if (nestingWorker !== worker) return;
    worker.terminate();
    nestingWorker = null;
    const { topPlans } = runMultiStrategyNesting(parts, options);
    finishWithPlans(topPlans);
  });

  worker.postMessage({ parts, options });
}

export function cadStopMultiNesting(): void {
  if (nestingWorker) {
    nestingWorker.terminate();
    nestingWorker = null;
  }
  const bestSoFar = getState().cadNestingProgress?.bestPlan ?? nestingLatestPlans[0];
  if (bestSoFar) {
    nestingLatestPlans = [bestSoFar];
    setState({
      cadNestingProgress: null,
      cadNestingPlans: [bestSoFar],
    });
    cadSelectNestingPlan(bestSoFar.id);
  } else {
    setState({ cadNestingProgress: null });
  }
}
