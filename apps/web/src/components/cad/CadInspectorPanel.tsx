import {
  AlertTriangle,
  ArrowDown,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  CheckCircle2,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  CopyCheck,
  Crosshair,
  Eye,
  EyeOff,
  FlipHorizontal,
  FlipVertical,
  Grid,
  LayoutGrid,
  Link2,
  RotateCcw,
  RotateCw,
  Ruler,
  ScanSearch,
  Scissors,
  ShieldCheck,
  Sliders,
  Sparkles,
  Square,
  Trash2,
  Trophy,
  X,
} from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import {
  cadAlign,
  cadAlignToSheet,
  cadAnalyzeMillabilityReport,
  cadAnalyzeOverkill,
  cadApplyArray,
  cadApplyAutoClose,
  cadApplyOverkill,
  cadBatchFilletSelection,
  cadBatchSetCircleRadius,
  cadBooleanOp,
  cadCalibrateScale,
  cadConvertPathToBiArc,
  cadConvertTextToOutlines,
  cadDeleteSelectedNode,
  cadDeleteSelection,
  cadDistribute,
  cadExplodeSelection,
  cadFocusPoint,
  cadGetBatchFilletSummary,
  cadGetOpenEndpoints,
  cadGetSheetStats,
  cadGroupSelection,
  cadInsertTemplate,
  cadMirrorSelection,
  cadMoveSelectionToLayer,
  cadNudgeSelection,
  cadOffsetSelection,
  cadRestoreFilletToNormal,
  cadRestoreFilletToSharp,
  cadRotateSelection,
  cadSelectNestingPlan,
  cadSelectSimilar,
  cadSetChamferDist,
  cadSetMillToolDia,
  cadSetPolygonSides,
  cadSetSheet,
  cadSplitPolylineAtSelectedNode,
  cadStartMultiNesting,
  cadStopMultiNesting,
  cadToggleMillability,
  cadToggleSelectedNodeSmooth,
  cadUngroupSelection,
  cadUpdateSingleEntity,
  getCadDocument,
  setCadArrayPreview,
  setCadDuplicateHighlight,
  setCadFilletSettings,
  setCadInspectorTab,
  setCadNudgeStep,
  setCadOffsetDistance,
  setCadShowOpenEndpoints,
  setCadTool,
  switchCadSessionMode,
} from '../../cad/cadActions';
import { dist, entitiesBBox } from '../../cad/geometry2d';
import type {
  AutoCloseGapStrategy,
  CncFilletType,
  NestingCutMode,
  NestingRotationMode,
  NestingStrategyKey,
} from '../../cad/types';
import type { MessageKey } from '../../i18n';
import { DEFAULT_PANEL_WIDTHS, setState, useStore, useT } from '../../store';
import { cls, IconButton, ResizeHandle, Segmented, Toggle } from '../ui';

const SHEET_PRESETS = [
  { label: '1220×2440', w: 1220, h: 2440 },
  { label: '2440×1220', w: 2440, h: 1220 },
  { label: '600×400', w: 600, h: 400 },
];

const STRATEGY_LABEL_KEYS: Record<NestingStrategyKey, MessageKey> = {
  maxRects: 'cad.nest.stratMaxRects',
  guillotine: 'cad.nest.stratGuillotine',
  commonLine: 'cad.nest.stratCommonLine',
  lns: 'cad.nest.stratLns',
  trueShape: 'cad.nest.stratTrueShape',
  rotatedSheet: 'cad.nest.stratRotatedSheet',
};

/** 支持清空重输、失焦或回车时规范化提交的带单位数值输入框 */
function NumInput({
  value,
  min,
  step = 'any',
  unit,
  onCommit,
}: {
  value: number;
  min?: number;
  step?: number | 'any';
  unit?: string;
  onCommit: (v: number) => void;
}) {
  const [text, setText] = useState(() => String(value));
  const [focused, setFocused] = useState(false);

  useEffect(() => {
    if (!focused) setText(String(value));
  }, [value, focused]);

  const commit = (raw: string) => {
    const n = Number(raw);
    if (raw.trim() !== '' && Number.isFinite(n) && (min === undefined || n >= min)) {
      onCommit(n);
      setText(String(n));
    } else {
      setText(String(value));
    }
  };

  return (
    <div className="cad-num-field">
      <input
        type="number"
        step={step}
        min={min}
        value={text}
        onFocus={() => setFocused(true)}
        onChange={(e) => {
          const raw = e.target.value;
          setText(raw);
          const n = Number(raw);
          if (raw.trim() !== '' && Number.isFinite(n) && (min === undefined || n >= min)) {
            onCommit(n);
          }
        }}
        onBlur={() => {
          setFocused(false);
          commit(text);
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            commit(text);
            (e.currentTarget as HTMLInputElement).blur();
          }
        }}
      />
      {unit && <span>{unit}</span>}
    </div>
  );
}

const CUTTER_PRESETS = [
  { label: 'Ø3.175', r: 1.5875 },
  { label: 'Ø4', r: 2 },
  { label: 'Ø6', r: 3 },
  { label: 'Ø8', r: 4 },
];

const NUDGE_STEPS = [0.1, 0.5, 1, 5, 10];

function FilletDiagram({ kind }: { kind: CncFilletType }) {
  if (kind === 'normal') {
    return (
      <svg width="38" height="38" viewBox="0 0 38 38" className="cad-fillet-svg">
        <path d="M8 6 V22 Q8 30 16 30 H22 Q30 30 30 22 V6" fill="none" stroke="currentColor" strokeWidth="3.2" strokeLinecap="round" />
      </svg>
    );
  }
  if (kind === 'dogbone') {
    return (
      <svg width="38" height="38" viewBox="0 0 38 38" className="cad-fillet-svg">
        <path
          d="M8 6 V23 C5.2 26.2 7.2 31 11.4 30 C13 29.6 14 28.4 15 28 H23 C24 28.4 25 29.6 26.6 30 C30.8 31 32.8 26.2 30 23 V6"
          fill="none"
          stroke="currentColor"
          strokeWidth="2.8"
          strokeLinecap="round"
        />
      </svg>
    );
  }
  if (kind === 'tbone') {
    return (
      <svg width="38" height="38" viewBox="0 0 38 38" className="cad-fillet-svg">
        <path
          d="M9 6 V21 C5 21.5 5 29 9.5 29 H28.5 C33 29 33 21.5 29 21 V6"
          fill="none"
          stroke="currentColor"
          strokeWidth="2.8"
          strokeLinecap="round"
        />
      </svg>
    );
  }
  if (kind === 'plasma') {
    return (
      <svg width="38" height="38" viewBox="0 0 38 38" className="cad-fillet-svg">
        <path d="M9 32 L21 15" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" />
        <path d="M29 32 L17 15" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" />
        <path d="M21 15 C25 8 13 8 17 15" fill="none" stroke="#e5484d" strokeWidth="2.6" strokeLinecap="round" />
      </svg>
    );
  }
  return (
    <svg width="38" height="38" viewBox="0 0 38 38" className="cad-fillet-svg">
      <path d="M8 6 V30 H30" fill="none" stroke="currentColor" strokeWidth="2.8" strokeLinecap="round" />
      <path d="M14 24 L24 14 M24 24 L14 14" stroke="#e5484d" strokeWidth="2.2" strokeLinecap="round" />
    </svg>
  );
}

export function CadInspectorPanel() {
  const t = useT();
  const sessionMode = useStore((s) => s.cadSessionMode);
  const isNestMode = sessionMode === 'nest';
  const tab = useStore((s) => s.cadInspectorTab);
  const selectedIds = useStore((s) => s.cadSelectedIds);
  const docVersion = useStore((s) => s.cadDocVersion);
  const nudgeStep = useStore((s) => s.cadNudgeStep);
  const offsetDist = useStore((s) => s.cadOffsetDistance);
  const filletType = useStore((s) => s.cadFilletType);
  const filletMode = useStore((s) => s.cadFilletMode);
  const filletScope = useStore((s) => s.cadFilletScope);
  const filletRadius = useStore((s) => s.cadFilletRadius);
  const filletClearance = useStore((s) => s.cadFilletClearance);
  const filletHint = useStore((s) => s.cadFilletHint);
  const arrayPreview = useStore((s) => s.cadArrayPreview);
  const showOpenEndpoints = useStore((s) => s.cadShowOpenEndpoints);
  const dupHighlight = useStore((s) => s.cadDuplicateHighlight);
  const cadTool = useStore((s) => s.cadTool);
  const polygonSides = useStore((s) => s.cadPolygonSides);
  const chamferDist = useStore((s) => s.cadChamferDist);
  const sheet = useStore((s) => s.cadSheet);
  const millToolDia = useStore((s) => s.cadMillToolDia);
  const showMillability = useStore((s) => s.cadShowMillability);
  const selectedNodes = useStore((s) => s.cadSelectedNodes);
  const nestProgress = useStore((s) => s.cadNestingProgress);
  const nestPlans = useStore((s) => s.cadNestingPlans);
  const activeNestPlanId = useStore((s) => s.cadActiveNestingPlanId);
  const panelWidths = useStore((s) => s.panelWidths);
  const panels = useStore((s) => s.panels);

  // Overkill & Auto-Close 参数
  const [okTol, setOkTol] = useState(0.01);
  const [okMinLen, setOkMinLen] = useState(0.02);
  const [okIgnoreLayer, setOkIgnoreLayer] = useState(false);
  const [okMerge, setOkMerge] = useState(true);

  const [closeTol, setCloseTol] = useState(0.1);
  const [closeStrategy, setCloseStrategy] = useState<AutoCloseGapStrategy>('midpoint');
  const [openAcc, setOpenAcc] = useState<Record<'overkill' | 'close' | 'mill' | 'calibrate', boolean>>({
    overkill: false,
    close: false,
    mill: true,
    calibrate: false,
  });
  const [openFocusIdx, setOpenFocusIdx] = useState(0);
  const [cornerFocusIdx, setCornerFocusIdx] = useState(0);
  const [gapFocusIdx, setGapFocusIdx] = useState(0);
  const [batchDia, setBatchDia] = useState(6);
  const [calMeasured, setCalMeasured] = useState(100);
  const [calTarget, setCalTarget] = useState(100);
  const [nestGap, setNestGap] = useState(6);
  const [nestCutMode, setNestCutMode] = useState<NestingCutMode>('cnc');
  const [nestRotMode, setNestRotMode] = useState<NestingRotationMode>('90');
  const [nestTrueShape, setNestTrueShape] = useState(true);
  const [nestCompareSheet, setNestCompareSheet] = useState(true);
  const [nestGrainLayers, setNestGrainLayers] = useState<string[]>([]);
  const [nestOnlySel, setNestOnlySel] = useState(false);

  const doc = getCadDocument();

  const { selectedEntities, layers, overkillReport, openEndpoints, millReport, sheetStats } = useMemo(() => {
    void docVersion;
    if (!doc) {
      return { selectedEntities: [], layers: [], overkillReport: null, openEndpoints: [], millReport: null, sheetStats: null };
    }
    return {
      selectedEntities: doc.getEntities(selectedIds),
      layers: [...doc.layers],
      overkillReport:
        !isNestMode && tab === 'check'
          ? cadAnalyzeOverkill({
              tolerance: okTol,
              minLength: okMinLen,
              ignoreLayer: okIgnoreLayer,
              mergeCollinear: okMerge,
              removeMicro: true,
              onlySelection: false,
            })
          : null,
      openEndpoints: !isNestMode && tab === 'check' ? cadGetOpenEndpoints() : [],
      millReport: !isNestMode && tab === 'check' ? cadAnalyzeMillabilityReport() : null,
      sheetStats: isNestMode && sheet.enabled ? cadGetSheetStats() : null,
    };
  }, [doc, selectedIds, docVersion, isNestMode, tab, millToolDia, sheet, okTol, okMinLen, okIgnoreLayer, okMerge]);

  const batchSummary = useMemo(() => {
    void docVersion;
    if (isNestMode || tab !== 'props' || cadTool !== 'fillet' || filletMode !== 'batch') {
      return { contourCount: 0, cornerCount: 0, invalidCount: 0 };
    }
    return cadGetBatchFilletSummary();
  }, [isNestMode, tab, cadTool, filletMode, filletType, filletScope, filletRadius, filletClearance, selectedIds, docVersion]);

  if (!doc) return null;

  const single = selectedEntities.length === 1 ? selectedEntities[0] : null;
  const selBBox = entitiesBBox(selectedEntities);
  const hasPath = selectedEntities.some((e) => e.type === 'PATH');
  const hasText = selectedEntities.some((e) => e.type === 'TEXT');
  const hasCircle = selectedEntities.some((e) => e.type === 'CIRCLE');
  const hasGroup = selectedEntities.some((e) => e.groupId !== undefined);
  const propsTabIcon = cadTool === 'fillet' ? Sparkles : cadTool === 'array' ? Grid : Sliders;
  const propsTabLabel =
    cadTool === 'fillet'
      ? t('cad.inspector.fillet')
      : cadTool === 'array'
        ? t('cad.inspector.array')
        : t('cad.inspector.props');
  const tabs: { id: typeof tab; icon: typeof Sliders; label: string }[] = [
    { id: 'props', icon: propsTabIcon, label: propsTabLabel },
    { id: 'check', icon: ShieldCheck, label: t('cad.inspector.check') },
  ];

  const filletModes: { id: CncFilletType; titleKey: string; descKey: string }[] = [
    { id: 'normal', titleKey: 'cad.fillet.normal', descKey: 'cad.fillet.normalDesc' },
    { id: 'dogbone', titleKey: 'cad.fillet.dogbone', descKey: 'cad.fillet.dogboneDesc' },
    { id: 'tbone', titleKey: 'cad.fillet.tbone', descKey: 'cad.fillet.tboneDesc' },
    { id: 'plasma', titleKey: 'cad.fillet.plasma', descKey: 'cad.fillet.plasmaDesc' },
    { id: 'remove', titleKey: 'cad.fillet.remove', descKey: 'cad.fillet.removeDesc' },
  ];

  const toggleAcc = (key: 'overkill' | 'close' | 'mill' | 'calibrate') => {
    setOpenAcc((prev) => ({ ...prev, [key]: !prev[key] }));
  };

  const calibrateAccordion = (
    <div className="cad-acc-item">
      <div className="cad-acc-head">
        <button type="button" className="cad-acc-trigger" onClick={() => toggleAcc('calibrate')}>
          <ChevronDown size={14} className={cls('cad-acc-chevron', openAcc.calibrate && 'open')} />
          <Ruler size={14} />
          <span className="cad-acc-title">{t('cad.pro.calibrateTitle')}</span>
        </button>
      </div>
      {openAcc.calibrate && (
        <div className="cad-acc-body">
          <div className="cad-num-grid">
            <label>
              {t('cad.pro.calMeasured')}
              <NumInput value={calMeasured} min={0.001} step="any" unit="mm" onCommit={setCalMeasured} />
            </label>
            <label>
              {t('cad.pro.calTarget')}
              <NumInput value={calTarget} min={0.001} step="any" unit="mm" onCommit={setCalTarget} />
            </label>
          </div>
          <div className="muted cad-small-hint">
            {t('cad.check.calFactor', {
              factor: calMeasured > 0 ? (calTarget / calMeasured).toFixed(4) : '1.0000',
            })}
          </div>
          <button type="button" className="btn sm" onClick={() => cadCalibrateScale(calMeasured, calTarget)}>
            {t('cad.pro.calApply')}
          </button>
        </div>
      )}
    </div>
  );

  return (
    <aside className="panel side-panel right cad-inspector" style={{ width: panelWidths.right }}>
      <ResizeHandle
        side="right"
        value={panelWidths.right}
        defaultValue={DEFAULT_PANEL_WIDTHS.right}
        min={260}
        max={560}
        label={t('panel.resize')}
        onChange={(right) => setState({ panelWidths: { ...panelWidths, right } })}
      />
      {isNestMode ? (
        <div className="panel-head">
          <LayoutGrid size={15} />
          <b>{t('cad.nest.workbenchTitle')}</b>
          <div className="spacer" />
          <IconButton label={t('common.close')} onClick={() => setState({ panels: { ...panels, info: false } })} tipSide="none" className="sm">
            <X size={15} />
          </IconButton>
        </div>
      ) : (
        <div className="panel-head tabs-head">
          {tabs.map(({ id, icon: Icon, label }) => (
            <button
              key={id}
              type="button"
              className={cls('tab', tab === id && 'active')}
              onClick={() => setCadInspectorTab(id)}
            >
              <Icon size={14} />
              {label}
            </button>
          ))}
          <div className="spacer" />
          <IconButton label={t('common.close')} onClick={() => setState({ panels: { ...panels, info: false } })} tipSide="none" className="sm">
            <X size={15} />
          </IconButton>
        </div>
      )}

      <div className="panel-body cad-panel-scroll">
        {/* ─────────── TAB 1: 当前工具上下文 / 对象属性 ─────────── */}
        {!isNestMode && tab === 'props' && cadTool !== 'fillet' && cadTool !== 'array' && (
          <div className="cad-section">
            {/* 当前工具专属参数置于顶部 */}
            {cadTool === 'polygon' && (
              <div className="cad-card">
                <div className="cad-tool-banner">
                  <b>{t('cad.tool.polygon')}</b>
                  <button type="button" className="btn ghost sm" onClick={() => setCadTool('select')}>{t('cad.inspector.exitTool')}</button>
                </div>
                <div className="cad-field-row">
                  <label>{t('cad.pro.sides')}</label>
                  <input
                    type="number"
                    min="3"
                    max="64"
                    value={polygonSides}
                    onChange={(e) => cadSetPolygonSides(Number(e.target.value) || 6)}
                  />
                </div>
              </div>
            )}

            {cadTool === 'chamfer' && (
              <div className="cad-card">
                <div className="cad-tool-banner">
                  <b>{t('cad.tool.chamfer')}</b>
                  <button type="button" className="btn ghost sm" onClick={() => setCadTool('select')}>{t('cad.inspector.exitTool')}</button>
                </div>
                <div className="cad-field-row">
                  <label>{t('cad.pro.chamferDist')}</label>
                  <div className="cad-unit-input">
                    <input
                      type="number"
                      step="0.5"
                      min="0.1"
                      value={chamferDist}
                      onChange={(e) => cadSetChamferDist(Number(e.target.value) || 3)}
                    />
                    <span>mm</span>
                  </div>
                </div>
              </div>
            )}

            {cadTool === 'offset' && (
              <div className="cad-card">
                <div className="cad-tool-banner">
                  <b>{t('cad.tool.offset')}</b>
                  <button type="button" className="btn ghost sm" onClick={() => setCadTool('select')}>{t('cad.inspector.exitTool')}</button>
                </div>
                <div className="cad-field-row">
                  <label>{t('cad.tool.offset')}</label>
                  <div className="cad-unit-input">
                    <input
                      type="number"
                      step="0.5"
                      min="0.01"
                      value={offsetDist}
                      onChange={(e) => setCadOffsetDistance(Number(e.target.value))}
                    />
                    <span>mm</span>
                  </div>
                </div>
              </div>
            )}

            {cadTool === 'node' && (
              <div className="cad-card">
                <div className="cad-tool-banner">
                  <b>{t('cad.tool.node')}</b>
                  <button type="button" className="btn ghost sm" onClick={() => setCadTool('select')}>{t('cad.inspector.exitTool')}</button>
                </div>
                <div className="muted cad-small-hint">{t('cad.pro.nodeHint')}</div>
                <div className="cad-btn-grid">
                  <button
                    type="button"
                    className="btn ghost sm"
                    disabled={selectedNodes.length === 0}
                    onClick={cadToggleSelectedNodeSmooth}
                  >
                    {t('cad.pro.toggleSmooth')}
                  </button>
                  <button
                    type="button"
                    className="btn ghost sm"
                    disabled={selectedNodes.length !== 1}
                    onClick={cadSplitPolylineAtSelectedNode}
                  >
                    {t('cad.pro.splitNode')}
                  </button>
                  <button
                    type="button"
                    className="btn ghost sm danger-text"
                    disabled={selectedNodes.length === 0}
                    onClick={cadDeleteSelectedNode}
                  >
                    {t('cad.pro.deleteNode')}
                  </button>
                </div>
              </div>
            )}

            <div className="cad-card">
              <div className="cad-card-title">
                {selectedEntities.length === 0
                  ? t('cad.props.noneSelected')
                  : t('cad.props.selectedCount', { count: selectedEntities.length })}
              </div>
              {selBBox && (
                <div className="cad-kv-grid muted">
                  <span>W: {(selBBox.maxX - selBBox.minX).toFixed(3)}</span>
                  <span>H: {(selBBox.maxY - selBBox.minY).toFixed(3)}</span>
                  <span>X: {selBBox.minX.toFixed(2)}</span>
                  <span>Y: {selBBox.minY.toFixed(2)}</span>
                </div>
              )}
            </div>

            {selectedEntities.length > 0 && (
              <>
                {/* 所属图层移动 */}
                <div className="cad-field-row">
                  <label>{t('cad.props.layer')}</label>
                  <select
                    value={single ? single.layer : ''}
                    onChange={(e) => {
                      if (e.target.value) cadMoveSelectionToLayer(e.target.value);
                    }}
                  >
                    {!single && <option value="">{t('cad.props.mixedLayers')}</option>}
                    {layers.map((l) => (
                      <option key={l.name} value={l.name}>
                        {l.name}
                      </option>
                    ))}
                  </select>
                </div>

                {/* 精确几何属性 */}
                {single?.type === 'LINE' && (
                  <div className="cad-card">
                    <div className="cad-card-title">LINE ({dist(single.start, single.end).toFixed(3)})</div>
                    <div className="cad-num-grid">
                      <label>
                        X1
                        <input
                          type="number"
                          step="any"
                          value={Number(single.start.x.toFixed(4))}
                          onChange={(e) => {
                            const v = Number(e.target.value);
                            if (Number.isFinite(v)) cadUpdateSingleEntity(single.id, (ent) => { if (ent.type === 'LINE') ent.start.x = v; });
                          }}
                        />
                      </label>
                      <label>
                        Y1
                        <input
                          type="number"
                          step="any"
                          value={Number(single.start.y.toFixed(4))}
                          onChange={(e) => {
                            const v = Number(e.target.value);
                            if (Number.isFinite(v)) cadUpdateSingleEntity(single.id, (ent) => { if (ent.type === 'LINE') ent.start.y = v; });
                          }}
                        />
                      </label>
                      <label>
                        X2
                        <input
                          type="number"
                          step="any"
                          value={Number(single.end.x.toFixed(4))}
                          onChange={(e) => {
                            const v = Number(e.target.value);
                            if (Number.isFinite(v)) cadUpdateSingleEntity(single.id, (ent) => { if (ent.type === 'LINE') ent.end.x = v; });
                          }}
                        />
                      </label>
                      <label>
                        Y2
                        <input
                          type="number"
                          step="any"
                          value={Number(single.end.y.toFixed(4))}
                          onChange={(e) => {
                            const v = Number(e.target.value);
                            if (Number.isFinite(v)) cadUpdateSingleEntity(single.id, (ent) => { if (ent.type === 'LINE') ent.end.y = v; });
                          }}
                        />
                      </label>
                    </div>
                  </div>
                )}

                {single?.type === 'CIRCLE' && (
                  <div className="cad-card">
                    <div className="cad-card-title">CIRCLE (Ø {(single.radius * 2).toFixed(3)})</div>
                    <div className="cad-num-grid">
                      <label>
                        CX
                        <input
                          type="number"
                          step="any"
                          value={Number(single.center.x.toFixed(4))}
                          onChange={(e) => {
                            const v = Number(e.target.value);
                            if (Number.isFinite(v)) cadUpdateSingleEntity(single.id, (ent) => { if (ent.type === 'CIRCLE') ent.center.x = v; });
                          }}
                        />
                      </label>
                      <label>
                        CY
                        <input
                          type="number"
                          step="any"
                          value={Number(single.center.y.toFixed(4))}
                          onChange={(e) => {
                            const v = Number(e.target.value);
                            if (Number.isFinite(v)) cadUpdateSingleEntity(single.id, (ent) => { if (ent.type === 'CIRCLE') ent.center.y = v; });
                          }}
                        />
                      </label>
                      <label>
                        R
                        <input
                          type="number"
                          step="any"
                          min="0.001"
                          value={Number(single.radius.toFixed(4))}
                          onChange={(e) => {
                            const v = Number(e.target.value);
                            if (Number.isFinite(v) && v > 0) cadUpdateSingleEntity(single.id, (ent) => { if (ent.type === 'CIRCLE') ent.radius = v; });
                          }}
                        />
                      </label>
                      <label>
                        Ø
                        <input
                          type="number"
                          step="any"
                          min="0.002"
                          value={Number((single.radius * 2).toFixed(4))}
                          onChange={(e) => {
                            const v = Number(e.target.value);
                            if (Number.isFinite(v) && v > 0) cadUpdateSingleEntity(single.id, (ent) => { if (ent.type === 'CIRCLE') ent.radius = v * 0.5; });
                          }}
                        />
                      </label>
                    </div>
                  </div>
                )}

                {single?.type === 'ARC' && (
                  <div className="cad-card">
                    <div className="cad-card-title">ARC (R {single.radius.toFixed(3)})</div>
                    <div className="cad-num-grid">
                      <label>
                        CX
                        <input
                          type="number"
                          step="any"
                          value={Number(single.center.x.toFixed(4))}
                          onChange={(e) => {
                            const v = Number(e.target.value);
                            if (Number.isFinite(v)) cadUpdateSingleEntity(single.id, (ent) => { if (ent.type === 'ARC') ent.center.x = v; });
                          }}
                        />
                      </label>
                      <label>
                        CY
                        <input
                          type="number"
                          step="any"
                          value={Number(single.center.y.toFixed(4))}
                          onChange={(e) => {
                            const v = Number(e.target.value);
                            if (Number.isFinite(v)) cadUpdateSingleEntity(single.id, (ent) => { if (ent.type === 'ARC') ent.center.y = v; });
                          }}
                        />
                      </label>
                      <label>
                        R
                        <input
                          type="number"
                          step="any"
                          min="0.001"
                          value={Number(single.radius.toFixed(4))}
                          onChange={(e) => {
                            const v = Number(e.target.value);
                            if (Number.isFinite(v) && v > 0) cadUpdateSingleEntity(single.id, (ent) => { if (ent.type === 'ARC') ent.radius = v; });
                          }}
                        />
                      </label>
                    </div>
                  </div>
                )}

                {single?.type === 'LWPOLYLINE' && (
                  <div className="cad-card">
                    <div className="cad-card-title">LWPOLYLINE ({single.vertices.length} pts)</div>
                    <label className="cad-checkbox">
                      <input
                        type="checkbox"
                        checked={single.closed}
                        onChange={(e) =>
                          cadUpdateSingleEntity(single.id, (ent) => {
                            if (ent.type === 'LWPOLYLINE') ent.closed = e.target.checked;
                          })
                        }
                      />
                      <span>{t('cad.props.closed')}</span>
                    </label>
                  </div>
                )}

                {single?.type === 'TEXT' && (
                  <div className="cad-card">
                    <div className="cad-card-title">TEXT</div>
                    <div className="cad-field-col">
                      <input
                        type="text"
                        value={single.text}
                        onChange={(e) =>
                          cadUpdateSingleEntity(single.id, (ent) => {
                            if (ent.type === 'TEXT') ent.text = e.target.value;
                          })
                        }
                      />
                      <div className="cad-num-grid">
                        <label>
                          {t('cad.props.textHeight')}
                          <input
                            type="number"
                            step="any"
                            min="0.1"
                            value={single.height}
                            onChange={(e) => {
                              const v = Number(e.target.value);
                              if (Number.isFinite(v) && v > 0) cadUpdateSingleEntity(single.id, (ent) => { if (ent.type === 'TEXT') ent.height = v; });
                            }}
                          />
                        </label>
                        <label>
                          {t('cad.props.rotation')}
                          <input
                            type="number"
                            step="any"
                            value={single.rotationDeg}
                            onChange={(e) => {
                              const v = Number(e.target.value);
                              if (Number.isFinite(v)) cadUpdateSingleEntity(single.id, (ent) => { if (ent.type === 'TEXT') ent.rotationDeg = v; });
                            }}
                          />
                        </label>
                      </div>
                    </div>
                  </div>
                )}

                {/* 图形微调（方向键 / 步长） */}
                <div className="cad-card">
                  <div className="cad-card-title">{t('cad.nudge.title')}</div>
                  <div className="cad-chip-row">
                    {NUDGE_STEPS.map((st) => (
                      <button
                        key={st}
                        type="button"
                        className={cls('cad-chip', nudgeStep === st && 'active')}
                        onClick={() => setCadNudgeStep(st)}
                      >
                        {st}
                      </button>
                    ))}
                  </div>
                  <div className="cad-nudge-pad">
                    <div />
                    <button type="button" className="btn ghost sm" onClick={() => cadNudgeSelection(0, nudgeStep)} title="↑">
                      <ArrowUp size={15} />
                    </button>
                    <div />
                    <button type="button" className="btn ghost sm" onClick={() => cadNudgeSelection(-nudgeStep, 0)} title="←">
                      <ArrowLeft size={15} />
                    </button>
                    <span className="muted cad-nudge-center">{nudgeStep}</span>
                    <button type="button" className="btn ghost sm" onClick={() => cadNudgeSelection(nudgeStep, 0)} title="→">
                      <ArrowRight size={15} />
                    </button>
                    <div />
                    <button type="button" className="btn ghost sm" onClick={() => cadNudgeSelection(0, -nudgeStep)} title="↓">
                      <ArrowDown size={15} />
                    </button>
                    <div />
                  </div>
                  <div className="muted cad-small-hint">{t('cad.nudge.hint')}</div>
                </div>

                {/* 快捷变换与偏移 */}
                <div className="cad-card">
                  <div className="cad-card-title">{t('cad.props.quickActions')}</div>
                  <div className="cad-btn-grid">
                    <button type="button" className="btn ghost sm" onClick={() => cadMirrorSelection('horizontal')}>
                      <FlipVertical size={14} /> {t('cad.action.mirrorH')}
                    </button>
                    <button type="button" className="btn ghost sm" onClick={() => cadMirrorSelection('vertical')}>
                      <FlipHorizontal size={14} /> {t('cad.action.mirrorV')}
                    </button>
                    <button type="button" className="btn ghost sm" onClick={() => cadRotateSelection(90)}>
                      <RotateCcw size={14} /> +90°
                    </button>
                    <button type="button" className="btn ghost sm" onClick={() => cadRotateSelection(-90)}>
                      <RotateCw size={14} /> -90°
                    </button>
                    {single?.type === 'LWPOLYLINE' && (
                      <button type="button" className="btn ghost sm" onClick={cadExplodeSelection}>
                        <Scissors size={14} /> {t('cad.action.explode')}
                      </button>
                    )}
                    <button type="button" className="btn ghost sm danger" onClick={cadDeleteSelection}>
                      <Trash2 size={14} /> {t('cad.action.delete')}
                    </button>
                  </div>
                  <div className="cad-offset-row">
                    <span>{t('cad.tool.offset')}</span>
                    <input
                      type="number"
                      step="0.5"
                      min="0.01"
                      value={offsetDist}
                      onChange={(e) => setCadOffsetDistance(Number(e.target.value))}
                    />
                    <button type="button" className="btn ghost sm" onClick={() => cadOffsetSelection(offsetDist, true)}>
                      {t('cad.offset.out')}
                    </button>
                    <button type="button" className="btn ghost sm" onClick={() => cadOffsetSelection(offsetDist, false)}>
                      {t('cad.offset.in')}
                    </button>
                  </div>
                </div>

                {/* 平面设计：编组 / 对齐分布 / 布尔路径查找器 */}
                <div className="cad-card">
                  <div className="cad-card-title">{t('cad.pro.layoutTitle')}</div>
                  <div className="cad-btn-grid">
                    <button type="button" className="btn ghost sm" disabled={selectedEntities.length < 2} onClick={cadGroupSelection}>
                      {t('cad.pro.group')}
                    </button>
                    <button type="button" className="btn ghost sm" disabled={!hasGroup} onClick={cadUngroupSelection}>
                      {t('cad.pro.ungroup')}
                    </button>
                  </div>
                  {selectedEntities.length >= 2 && (
                    <>
                      <div className="cad-align-grid">
                        <button type="button" className="btn ghost sm" onClick={() => cadAlign('left')} title={t('cad.pro.alignLeft')}>⇤</button>
                        <button type="button" className="btn ghost sm" onClick={() => cadAlign('centerX')} title={t('cad.pro.alignCenterX')}>⇔</button>
                        <button type="button" className="btn ghost sm" onClick={() => cadAlign('right')} title={t('cad.pro.alignRight')}>⇥</button>
                        <button type="button" className="btn ghost sm" onClick={() => cadAlign('top')} title={t('cad.pro.alignTop')}>⤒</button>
                        <button type="button" className="btn ghost sm" onClick={() => cadAlign('centerY')} title={t('cad.pro.alignCenterY')}>⇕</button>
                        <button type="button" className="btn ghost sm" onClick={() => cadAlign('bottom')} title={t('cad.pro.alignBottom')}>⤓</button>
                      </div>
                      {selectedEntities.length >= 3 && (
                        <div className="cad-btn-grid">
                          <button type="button" className="btn ghost sm" onClick={() => cadDistribute('x')}>
                            {t('cad.pro.distX')}
                          </button>
                          <button type="button" className="btn ghost sm" onClick={() => cadDistribute('y')}>
                            {t('cad.pro.distY')}
                          </button>
                        </div>
                      )}
                      <div className="cad-bool-grid">
                        <button type="button" className="btn ghost sm" onClick={() => cadBooleanOp('union')}>{t('cad.pro.boolUnion')}</button>
                        <button type="button" className="btn ghost sm" onClick={() => cadBooleanOp('subtract')}>{t('cad.pro.boolSubtract')}</button>
                        <button type="button" className="btn ghost sm" onClick={() => cadBooleanOp('intersect')}>{t('cad.pro.boolIntersect')}</button>
                        <button type="button" className="btn ghost sm" onClick={() => cadBooleanOp('xor')}>{t('cad.pro.boolXor')}</button>
                      </div>
                    </>
                  )}
                </div>

                {/* 同特征选择 & 批量改孔径 & 曲线/文字转换 */}
                <div className="cad-card">
                  <div className="cad-card-title">{t('cad.pro.batchTitle')}</div>
                  <div className="cad-chip-row">
                    {hasCircle && (
                      <button type="button" className="cad-chip" onClick={() => cadSelectSimilar('sameRadius')}>
                        {t('cad.pro.selectSameDia')}
                      </button>
                    )}
                    <button type="button" className="cad-chip" onClick={() => cadSelectSimilar('sameType')}>
                      {t('cad.pro.selectSameType')}
                    </button>
                    <button type="button" className="cad-chip" onClick={() => cadSelectSimilar('sameLayer')}>
                      {t('cad.pro.selectSameLayer')}
                    </button>
                  </div>
                  {hasCircle && (
                    <div className="cad-offset-row">
                      <input
                        type="number"
                        step="0.5"
                        min="0.2"
                        value={batchDia}
                        onChange={(e) => setBatchDia(Number(e.target.value) || 6)}
                      />
                      <button type="button" className="btn primary sm" onClick={() => cadBatchSetCircleRadius(batchDia * 0.5)}>
                        {t('cad.pro.applyHoleDia')}
                      </button>
                    </div>
                  )}
                  {(hasPath || hasText) && (
                    <div className="cad-btn-grid">
                      {hasPath && (
                        <button type="button" className="btn primary sm" onClick={cadConvertPathToBiArc}>
                          {t('cad.pro.toBiArc')}
                        </button>
                      )}
                      {hasText && (
                        <button type="button" className="btn ghost sm" onClick={cadConvertTextToOutlines}>
                          {t('cad.pro.textToOutlines')}
                        </button>
                      )}
                    </div>
                  )}
                </div>
              </>
            )}

            {/* 家具/CNC 标准五金与参数化模板库（未选中具体图形时展示，避免干扰编辑） */}
            {selectedEntities.length === 0 && (
              <div className="cad-card">
                <div className="cad-card-title">{t('cad.pro.templatesTitle')}</div>
                <div className="cad-tpl-grid">
                  <button type="button" className="btn ghost sm" onClick={() => cadInsertTemplate('camlock3in1')}>
                    {t('cad.pro.tplCamlock')}
                  </button>
                  <button type="button" className="btn ghost sm" onClick={() => cadInsertTemplate('hinge35')}>
                    {t('cad.pro.tplHinge35')}
                  </button>
                  <button type="button" className="btn ghost sm" onClick={() => cadInsertTemplate('roundedRect', { width: 120, height: 80, radius: 10 })}>
                    {t('cad.pro.tplRoundedRect')}
                  </button>
                  <button type="button" className="btn ghost sm" onClick={() => cadInsertTemplate('polygon', { sides: polygonSides, radius: 30 })}>
                    {t('cad.pro.tplPolygon')}
                  </button>
                </div>
              </div>
            )}
          </div>
        )}

        {/* ─────────── 上下文工具视图：CNC 角部/顶点处理 ─────────── */}
        {!isNestMode && tab === 'props' && cadTool === 'fillet' && (
          <div className="cad-section">
            <div className="cad-tool-banner">
              <b>{t('cad.tool.fillet')}</b>
              <button type="button" className="btn ghost sm" onClick={() => setCadTool('select')}>{t('cad.inspector.exitTool')}</button>
            </div>
            <div className="cad-seg-row">
              <button
                type="button"
                className={cls('cad-chip', filletMode === 'manual' && 'active')}
                onClick={() => {
                  setCadFilletSettings({ mode: 'manual' });
                  setCadTool('fillet');
                }}
              >
                {t('cad.fillet.modeManual')}
              </button>
              <button
                type="button"
                className={cls('cad-chip', filletMode === 'batch' && 'active')}
                onClick={() => {
                  setCadFilletSettings({ mode: 'batch' });
                  setCadTool('fillet');
                }}
              >
                {t('cad.fillet.modeBatch')}
              </button>
            </div>

            <div className="cad-card">
              <div className="cad-field-row">
                <label>{t('cad.fillet.toolRadius')}</label>
                <div className="cad-unit-input">
                  <input
                    type="number"
                    step="0.1"
                    min="0.05"
                    value={filletRadius}
                    onChange={(e) => setCadFilletSettings({ radius: Number(e.target.value) })}
                  />
                  <span>mm</span>
                </div>
              </div>
              <div className="cad-chip-row">
                {CUTTER_PRESETS.map((p) => (
                  <button
                    key={p.label}
                    type="button"
                    className={cls('cad-chip', Math.abs(filletRadius - p.r) < 1e-4 && 'active')}
                    onClick={() => setCadFilletSettings({ radius: p.r })}
                  >
                    {p.label}
                  </button>
                ))}
              </div>
              <div className="cad-field-row">
                <label>{t('cad.fillet.clearance')}</label>
                <div className="cad-unit-input">
                  <input
                    type="number"
                    step="0.01"
                    min="0"
                    value={filletClearance}
                    onChange={(e) => setCadFilletSettings({ clearance: Number(e.target.value) })}
                  />
                  <span>mm</span>
                </div>
              </div>
              <div className="muted cad-small-hint">
                {filletMode === 'manual' ? t('cad.fillet.manualHint') : t('cad.fillet.batchPreviewHint')}
              </div>
            </div>

            {filletHint && <div className="cad-warn-banner">{filletHint}</div>}

            <div className="cad-fillet-list">
              {filletModes.map((m) => {
                const active = filletType === m.id;
                return (
                  <button
                    key={m.id}
                    type="button"
                    className={cls('cad-fillet-card', active && 'active')}
                    onClick={() => {
                      setCadFilletSettings({ type: m.id });
                      setCadTool('fillet');
                    }}
                  >
                    <div className="cad-fillet-thumb">
                      <FilletDiagram kind={m.id} />
                    </div>
                    <div className="cad-fillet-info">
                      <div className="cad-fillet-head">
                        <span className={cls('cad-radio', active && 'checked')} />
                        <b>{t(m.titleKey as never)}</b>
                      </div>
                      <p>{t(m.descKey as never)}</p>
                    </div>
                  </button>
                );
              })}
            </div>

            {filletMode === 'batch' && (
              <div className="cad-card">
                <div className="cad-card-title">{t('cad.fillet.batchScopeTitle')}</div>
                <div className="cad-seg-row">
                  <button
                    type="button"
                    className={cls('cad-chip', filletScope === 'innerRightAngles' && 'active')}
                    onClick={() => setCadFilletSettings({ scope: 'innerRightAngles' })}
                  >
                    {t('cad.fillet.scopeInner90')}
                  </button>
                  <button
                    type="button"
                    className={cls('cad-chip', filletScope === 'allCorners' && 'active')}
                    onClick={() => setCadFilletSettings({ scope: 'allCorners' })}
                  >
                    {t('cad.fillet.scopeAll')}
                  </button>
                </div>
                <div className="cad-report-box">
                  {selectedEntities.length === 0 ? (
                    <span>{t('cad.fillet.selectContourHint')}</span>
                  ) : (
                    <span>
                      {t('cad.fillet.previewSummary', {
                        contours: batchSummary.contourCount,
                        corners: batchSummary.cornerCount,
                      })}
                    </span>
                  )}
                </div>
                <button
                  type="button"
                  className="btn primary sm"
                  disabled={selectedEntities.length === 0}
                  onClick={() => cadBatchFilletSelection()}
                >
                  {t('cad.fillet.applyPreview')}
                </button>
              </div>
            )}

            <div className="cad-card">
              <div className="cad-card-title">{t('cad.fillet.restoreTitle')}</div>
              <div className="cad-btn-grid">
                <button
                  type="button"
                  className="btn ghost sm"
                  disabled={selectedEntities.length === 0}
                  onClick={cadRestoreFilletToNormal}
                >
                  {t('cad.fillet.restoreNormal')}
                </button>
                <button
                  type="button"
                  className="btn ghost sm"
                  disabled={selectedEntities.length === 0}
                  onClick={cadRestoreFilletToSharp}
                >
                  {t('cad.fillet.restoreSharp')}
                </button>
              </div>
            </div>
          </div>
        )}

        {/* ─────────── 上下文工具视图：矩形 / 环形阵列 ─────────── */}
        {!isNestMode && tab === 'props' && cadTool === 'array' && (
          <div className="cad-section">
            <div className="cad-tool-banner">
              <b>{t('cad.tool.array')}</b>
              <button type="button" className="btn ghost sm" onClick={() => setCadTool('select')}>{t('cad.inspector.exitTool')}</button>
            </div>
            <div className="cad-seg-row">
              <button
                type="button"
                className={cls('cad-chip', arrayPreview.mode === 'rect' && 'active')}
                onClick={() => setCadArrayPreview({ mode: 'rect' })}
              >
                {t('cad.array.rect')}
              </button>
              <button
                type="button"
                className={cls('cad-chip', arrayPreview.mode === 'polar' && 'active')}
                onClick={() => setCadArrayPreview({ mode: 'polar' })}
              >
                {t('cad.array.polar')}
              </button>
            </div>

            {arrayPreview.mode === 'rect' ? (
              <div className="cad-card">
                <div className="cad-num-grid">
                  <label>
                    {t('cad.array.rows')}
                    <input
                      type="number"
                      min="1"
                      max="100"
                      value={arrayPreview.rect.rows}
                      onChange={(e) =>
                        setCadArrayPreview({ rect: { ...arrayPreview.rect, rows: Math.max(1, Number(e.target.value) || 1) } })
                      }
                    />
                  </label>
                  <label>
                    {t('cad.array.cols')}
                    <input
                      type="number"
                      min="1"
                      max="100"
                      value={arrayPreview.rect.cols}
                      onChange={(e) =>
                        setCadArrayPreview({ rect: { ...arrayPreview.rect, cols: Math.max(1, Number(e.target.value) || 1) } })
                      }
                    />
                  </label>
                </div>
                <div className="cad-field-row">
                  <label>{t('cad.array.spacingMode')}</label>
                  <select
                    value={arrayPreview.rect.spacingMode}
                    onChange={(e) =>
                      setCadArrayPreview({ rect: { ...arrayPreview.rect, spacingMode: e.target.value as 'center' | 'gap' } })
                    }
                  >
                    <option value="gap">{t('cad.array.gapMode')}</option>
                    <option value="center">{t('cad.array.centerMode')}</option>
                  </select>
                </div>
                <div className="cad-num-grid">
                  <label>
                    ΔX
                    <input
                      type="number"
                      step="1"
                      value={arrayPreview.rect.dx}
                      onChange={(e) => setCadArrayPreview({ rect: { ...arrayPreview.rect, dx: Number(e.target.value) || 0 } })}
                    />
                  </label>
                  <label>
                    ΔY
                    <input
                      type="number"
                      step="1"
                      value={arrayPreview.rect.dy}
                      onChange={(e) => setCadArrayPreview({ rect: { ...arrayPreview.rect, dy: Number(e.target.value) || 0 } })}
                    />
                  </label>
                </div>
                <label className="cad-checkbox">
                  <input
                    type="checkbox"
                    checked={arrayPreview.rect.stagger}
                    onChange={(e) => setCadArrayPreview({ rect: { ...arrayPreview.rect, stagger: e.target.checked } })}
                  />
                  <span>{t('cad.array.stagger')}</span>
                </label>
              </div>
            ) : (
              <div className="cad-card">
                <div className="cad-num-grid">
                  <label>
                    {t('cad.array.centerX')}
                    <input
                      type="number"
                      step="any"
                      value={arrayPreview.polar.center.x}
                      onChange={(e) =>
                        setCadArrayPreview({
                          polar: { ...arrayPreview.polar, center: { ...arrayPreview.polar.center, x: Number(e.target.value) || 0 } },
                        })
                      }
                    />
                  </label>
                  <label>
                    {t('cad.array.centerY')}
                    <input
                      type="number"
                      step="any"
                      value={arrayPreview.polar.center.y}
                      onChange={(e) =>
                        setCadArrayPreview({
                          polar: { ...arrayPreview.polar, center: { ...arrayPreview.polar.center, y: Number(e.target.value) || 0 } },
                        })
                      }
                    />
                  </label>
                  <label>
                    {t('cad.array.count')}
                    <input
                      type="number"
                      min="2"
                      max="360"
                      value={arrayPreview.polar.count}
                      onChange={(e) =>
                        setCadArrayPreview({ polar: { ...arrayPreview.polar, count: Math.max(2, Number(e.target.value) || 2) } })
                      }
                    />
                  </label>
                  <label>
                    {t('cad.array.totalAngle')}
                    <input
                      type="number"
                      step="15"
                      value={arrayPreview.polar.totalAngleDeg}
                      onChange={(e) =>
                        setCadArrayPreview({ polar: { ...arrayPreview.polar, totalAngleDeg: Number(e.target.value) || 360 } })
                      }
                    />
                  </label>
                </div>
                <label className="cad-checkbox">
                  <input
                    type="checkbox"
                    checked={arrayPreview.polar.rotateItems}
                    onChange={(e) => setCadArrayPreview({ polar: { ...arrayPreview.polar, rotateItems: e.target.checked } })}
                  />
                  <span>{t('cad.array.rotateItems')}</span>
                </label>
                <div className="muted cad-small-hint">{t('cad.array.pickCenterHint')}</div>
              </div>
            )}

            <button type="button" className="btn primary" onClick={cadApplyArray} disabled={selectedEntities.length === 0}>
              {t('cad.array.apply')}
            </button>
          </div>
        )}

        {/* ─────────── TAB 2: 加工体检（编辑模式下） ─────────── */}
        {!isNestMode && tab === 'check' && (() => {
          const okTotal = overkillReport
            ? overkillReport.duplicateCount + overkillReport.overlapCount + overkillReport.microCount
            : 0;
          const openCount = openEndpoints.length;
          const tightCount = millReport?.tightCorners.length ?? 0;
          const gapCount = millReport?.narrowPassages.length ?? 0;
          const millTotal = tightCount + gapCount;
          const totalIssues = okTotal + openCount + millTotal;
          const anyHighlightOn = dupHighlight || showOpenEndpoints || showMillability;

          const focusItem = <T,>(list: T[], idx: number, setIdx: (n: number) => void, delta: number, getPt: (item: T) => { x: number; y: number }) => {
            if (!list.length) return;
            const next = ((idx + delta) % list.length + list.length) % list.length;
            setIdx(next);
            cadFocusPoint(getPt(list[next]));
          };

          return (
            <div className="cad-section">
              {/* 体检总览 */}
              <div className="cad-card cad-health-card">
                    <div className="cad-health-head">
                      {totalIssues === 0 ? (
                        <CheckCircle2 size={15} className="cad-health-icon ok" />
                      ) : (
                        <AlertTriangle size={15} className={cls('cad-health-icon', openCount > 0 || gapCount > 0 ? 'err' : 'warn')} />
                      )}
                      <b>
                        {totalIssues === 0
                          ? t('cad.check.overviewReady')
                          : t('cad.check.overviewIssues', { count: totalIssues })}
                      </b>
                    </div>

                    <div className="cad-health-grid">
                      <button
                        type="button"
                        className="cad-health-tile"
                        onClick={() => setOpenAcc((p) => ({ ...p, overkill: true }))}
                      >
                        <span>{t('cad.check.metricOverkill')}</span>
                        <b className={okTotal === 0 ? 'ok' : 'warn'}>{okTotal}</b>
                      </button>
                      <button
                        type="button"
                        className="cad-health-tile"
                        onClick={() => setOpenAcc((p) => ({ ...p, close: true }))}
                      >
                        <span>{t('cad.check.metricOpen')}</span>
                        <b className={openCount === 0 ? 'ok' : 'err'}>{openCount}</b>
                      </button>
                      <button
                        type="button"
                        className="cad-health-tile"
                        onClick={() => setOpenAcc((p) => ({ ...p, mill: true }))}
                      >
                        <span>{t('cad.check.metricMill')}</span>
                        <b className={millTotal === 0 ? 'ok' : gapCount > 0 ? 'err' : 'warn'}>{millTotal}</b>
                      </button>
                    </div>

                    <button
                      type="button"
                      className="btn primary sm"
                      onClick={() => {
                        if (anyHighlightOn) {
                          setCadDuplicateHighlight(false);
                          setCadShowOpenEndpoints(false);
                          cadToggleMillability(false);
                          return;
                        }
                        setCadDuplicateHighlight(okTotal > 0);
                        setCadShowOpenEndpoints(openCount > 0);
                        cadToggleMillability(millTotal > 0);
                        setOpenAcc((p) => ({
                          ...p,
                          overkill: okTotal > 0,
                          close: openCount > 0,
                          mill: millTotal > 0 || p.mill,
                        }));
                      }}
                    >
                      <ScanSearch size={14} />
                      <span>{anyHighlightOn ? t('cad.check.clearAllHighlights') : t('cad.check.scanAll')}</span>
                    </button>
                  </div>

                  {/* 1. 重复线检查与清理 */}
                  <div className="cad-acc-item">
                    <div className="cad-acc-head">
                      <button type="button" className="cad-acc-trigger" onClick={() => toggleAcc('overkill')}>
                        <ChevronDown size={14} className={cls('cad-acc-chevron', openAcc.overkill && 'open')} />
                        <CopyCheck size={14} />
                        <span className="cad-acc-title">{t('cad.overkill.title')}</span>
                        <span className={cls('cad-status-pill', okTotal === 0 ? 'ok' : 'warn')}>
                          {okTotal === 0 ? t('cad.check.pass') : t('cad.check.countUnit', { count: okTotal })}
                        </span>
                      </button>
                      <button
                        type="button"
                        className={cls('cad-acc-eye', dupHighlight && 'active')}
                        title={t('cad.check.toggleHighlight')}
                        aria-label={t('cad.check.toggleHighlight')}
                        onClick={(e) => {
                          e.stopPropagation();
                          setCadDuplicateHighlight(!dupHighlight);
                        }}
                      >
                        {dupHighlight ? <Eye size={14} /> : <EyeOff size={14} />}
                      </button>
                    </div>
                    {openAcc.overkill && (
                      <div className="cad-acc-body">
                        <div className="cad-report-box">
                          <span>
                            {okTotal > 0 && overkillReport
                              ? t('cad.overkill.report', {
                                  dup: overkillReport.duplicateCount,
                                  ov: overkillReport.overlapCount,
                                  micro: overkillReport.microCount,
                                })
                              : t('cad.check.overkillClean')}
                          </span>
                        </div>
                        <Toggle label={t('cad.check.overkillHighlight')} checked={dupHighlight} onChange={setCadDuplicateHighlight} />
                        <button
                          type="button"
                          className="btn sm"
                          disabled={okTotal === 0}
                          onClick={() => {
                            cadApplyOverkill({
                              tolerance: okTol,
                              minLength: okMinLen,
                              ignoreLayer: okIgnoreLayer,
                              mergeCollinear: okMerge,
                              removeMicro: true,
                              onlySelection: false,
                            });
                          }}
                        >
                          {t('cad.overkill.clean')}
                        </button>
                        <details className="cad-adv-details">
                          <summary>{t('cad.check.advancedParams')}</summary>
                          <div className="cad-adv-body">
                            <div className="cad-field-row">
                              <label>{t('cad.check.tolerance')}</label>
                              <NumInput value={okTol} min={0.0001} step={0.005} unit="mm" onCommit={setOkTol} />
                            </div>
                            <div className="cad-field-row">
                              <label>{t('cad.overkill.minLen')}</label>
                              <NumInput value={okMinLen} min={0} step={0.01} unit="mm" onCommit={setOkMinLen} />
                            </div>
                            <Toggle label={t('cad.overkill.mergeCollinear')} checked={okMerge} onChange={setOkMerge} />
                            <Toggle label={t('cad.overkill.ignoreLayer')} checked={okIgnoreLayer} onChange={setOkIgnoreLayer} />
                          </div>
                        </details>
                      </div>
                    )}
                  </div>

                  {/* 2. 自动合并与闭合轮廓 */}
                  <div className="cad-acc-item">
                    <div className="cad-acc-head">
                      <button type="button" className="cad-acc-trigger" onClick={() => toggleAcc('close')}>
                        <ChevronDown size={14} className={cls('cad-acc-chevron', openAcc.close && 'open')} />
                        <Link2 size={14} />
                        <span className="cad-acc-title">{t('cad.close.title')}</span>
                        <span className={cls('cad-status-pill', openCount === 0 ? 'ok' : 'err')}>
                          {openCount === 0 ? t('cad.check.pass') : t('cad.check.countUnit', { count: openCount })}
                        </span>
                      </button>
                      <button
                        type="button"
                        className={cls('cad-acc-eye', showOpenEndpoints && 'active')}
                        title={t('cad.check.toggleHighlight')}
                        aria-label={t('cad.check.toggleHighlight')}
                        onClick={(e) => {
                          e.stopPropagation();
                          setCadShowOpenEndpoints(!showOpenEndpoints);
                        }}
                      >
                        {showOpenEndpoints ? <Eye size={14} /> : <EyeOff size={14} />}
                      </button>
                    </div>
                    {openAcc.close && (
                      <div className="cad-acc-body">
                        {openCount > 0 ? (
                          <div className="cad-issue-row">
                            <div className="cad-issue-meta">
                              <span>{t('cad.close.openCount', { count: openCount })}</span>
                            </div>
                            <div className="cad-stepper">
                              <button
                                type="button"
                                className="btn ghost sm"
                                title={t('cad.check.prevIssue')}
                                onClick={() => {
                                  if (!showOpenEndpoints) setCadShowOpenEndpoints(true);
                                  focusItem(openEndpoints, openFocusIdx, setOpenFocusIdx, -1, (pt) => pt);
                                }}
                              >
                                <ChevronLeft size={13} />
                              </button>
                              <span>
                                {(openFocusIdx % openCount) + 1}/{openCount}
                              </span>
                              <button
                                type="button"
                                className="btn ghost sm"
                                title={t('cad.check.nextIssue')}
                                onClick={() => {
                                  if (!showOpenEndpoints) setCadShowOpenEndpoints(true);
                                  focusItem(openEndpoints, openFocusIdx, setOpenFocusIdx, 1, (pt) => pt);
                                }}
                              >
                                <ChevronRight size={13} />
                              </button>
                            </div>
                          </div>
                        ) : (
                          <div className="cad-report-box">
                            <span>{t('cad.check.closeClean')}</span>
                          </div>
                        )}
                        <Toggle label={t('cad.close.showOpenEndpoints')} checked={showOpenEndpoints} onChange={setCadShowOpenEndpoints} />
                        <button
                          type="button"
                          className="btn sm"
                          disabled={openCount === 0}
                          onClick={() =>
                            cadApplyAutoClose({
                              tolerance: closeTol,
                              strategy: closeStrategy,
                              onlySelection: selectedEntities.length > 1,
                            })
                          }
                        >
                          {t('cad.close.apply')}
                        </button>
                        <details className="cad-adv-details">
                          <summary>{t('cad.check.advancedParams')}</summary>
                          <div className="cad-adv-body">
                            <div className="cad-field-row">
                              <label>{t('cad.check.tolerance')}</label>
                              <NumInput value={closeTol} min={0.001} step={0.05} unit="mm" onCommit={setCloseTol} />
                            </div>
                            <div className="cad-field-row">
                              <label>{t('cad.close.strategy')}</label>
                              <select value={closeStrategy} onChange={(e) => setCloseStrategy(e.target.value as AutoCloseGapStrategy)}>
                                <option value="midpoint">{t('cad.close.midpoint')}</option>
                                <option value="extend">{t('cad.close.extend')}</option>
                                <option value="bridge">{t('cad.close.bridge')}</option>
                              </select>
                            </div>
                          </div>
                        </details>
                      </div>
                    )}
                  </div>

                  {/* 3. CNC 刀具干涉体检 */}
                  <div className="cad-acc-item">
                    <div className="cad-acc-head">
                      <button type="button" className="cad-acc-trigger" onClick={() => toggleAcc('mill')}>
                        <ChevronDown size={14} className={cls('cad-acc-chevron', openAcc.mill && 'open')} />
                        <ShieldCheck size={14} />
                        <span className="cad-acc-title">{t('cad.pro.millTitle')}</span>
                        <span className={cls('cad-status-pill', millTotal === 0 ? 'ok' : gapCount > 0 ? 'err' : 'warn')}>
                          {millTotal === 0 ? t('cad.check.pass') : t('cad.check.countUnit', { count: millTotal })}
                        </span>
                      </button>
                      <button
                        type="button"
                        className={cls('cad-acc-eye', showMillability && 'active')}
                        title={t('cad.check.toggleHighlight')}
                        aria-label={t('cad.check.toggleHighlight')}
                        onClick={(e) => {
                          e.stopPropagation();
                          cadToggleMillability(!showMillability);
                        }}
                      >
                        {showMillability ? <Eye size={14} /> : <EyeOff size={14} />}
                      </button>
                    </div>
                    {openAcc.mill && (
                      <div className="cad-acc-body">
                        <div className="cad-field-row">
                          <label>{t('cad.pro.millDia')}</label>
                          <NumInput value={millToolDia} min={0.5} step={0.5} unit="mm" onCommit={cadSetMillToolDia} />
                        </div>
                        <div className="cad-chip-row">
                          {CUTTER_PRESETS.map((p) => {
                            const d = p.r * 2;
                            return (
                              <button
                                key={p.label}
                                type="button"
                                className={cls('cad-chip', Math.abs(millToolDia - d) < 1e-3 && 'active')}
                                onClick={() => cadSetMillToolDia(d)}
                              >
                                {p.label}
                              </button>
                            );
                          })}
                        </div>
                        <Toggle label={t('cad.pro.millShow')} checked={showMillability} onChange={cadToggleMillability} />

                        {millTotal === 0 ? (
                          <div className="cad-report-box">
                            <span>{t('cad.check.millClean', { dia: millToolDia })}</span>
                          </div>
                        ) : (
                          <>
                            {tightCount > 0 && millReport && (
                              <div className="cad-issue-block">
                                <div className="cad-issue-row">
                                  <div className="cad-issue-meta">
                                    <span>{t('cad.check.tightCorners')}</span>
                                    <span className="cad-status-pill warn">{t('cad.check.countUnit', { count: tightCount })}</span>
                                  </div>
                                  <div className="cad-stepper">
                                    <button
                                      type="button"
                                      className="btn ghost sm"
                                      title={t('cad.check.prevIssue')}
                                      onClick={() => {
                                        if (!showMillability) cadToggleMillability(true);
                                        focusItem(millReport.tightCorners, cornerFocusIdx, setCornerFocusIdx, -1, (pt) => pt);
                                      }}
                                    >
                                      <ChevronLeft size={13} />
                                    </button>
                                    <span>
                                      {(cornerFocusIdx % tightCount) + 1}/{tightCount}
                                    </span>
                                    <button
                                      type="button"
                                      className="btn ghost sm"
                                      title={t('cad.check.nextIssue')}
                                      onClick={() => {
                                        if (!showMillability) cadToggleMillability(true);
                                        focusItem(millReport.tightCorners, cornerFocusIdx, setCornerFocusIdx, 1, (pt) => pt);
                                      }}
                                    >
                                      <ChevronRight size={13} />
                                    </button>
                                  </div>
                                </div>
                                <button
                                  type="button"
                                  className="btn sm"
                                  onClick={() => {
                                    setCadFilletSettings({
                                      type: 'dogbone',
                                      mode: 'batch',
                                      scope: 'innerRightAngles',
                                      radius: Math.max(0.5, Number((millToolDia * 0.5).toFixed(3))),
                                    });
                                    setCadTool('fillet');
                                  }}
                                >
                                  <Sparkles size={13} />
                                  <span>{t('cad.check.fixDogbone')}</span>
                                </button>
                              </div>
                            )}

                            {gapCount > 0 && millReport && (
                              <div className="cad-issue-block">
                                <div className="cad-issue-row">
                                  <div className="cad-issue-meta">
                                    <span>{t('cad.check.narrowPassages')}</span>
                                    <span className="cad-status-pill err">{t('cad.check.countUnit', { count: gapCount })}</span>
                                  </div>
                                  <div className="cad-stepper">
                                    <button
                                      type="button"
                                      className="btn ghost sm"
                                      title={t('cad.check.prevIssue')}
                                      onClick={() => {
                                        if (!showMillability) cadToggleMillability(true);
                                        focusItem(millReport.narrowPassages, gapFocusIdx, setGapFocusIdx, -1, (p) => ({
                                          x: (p.a.x + p.b.x) * 0.5,
                                          y: (p.a.y + p.b.y) * 0.5,
                                        }));
                                      }}
                                    >
                                      <ChevronLeft size={13} />
                                    </button>
                                    <span>
                                      {(gapFocusIdx % gapCount) + 1}/{gapCount}
                                    </span>
                                    <button
                                      type="button"
                                      className="btn ghost sm"
                                      title={t('cad.check.nextIssue')}
                                      onClick={() => {
                                        if (!showMillability) cadToggleMillability(true);
                                        focusItem(millReport.narrowPassages, gapFocusIdx, setGapFocusIdx, 1, (p) => ({
                                          x: (p.a.x + p.b.x) * 0.5,
                                          y: (p.a.y + p.b.y) * 0.5,
                                        }));
                                      }}
                                    >
                                      <ChevronRight size={13} />
                                    </button>
                                  </div>
                                </div>
                                <div className="muted cad-small-hint">
                                  <Crosshair size={11} className="inline-icon" />{' '}
                                  {t('cad.check.gapDetail', {
                                    gap: millReport.narrowPassages[gapFocusIdx % gapCount].gap.toFixed(2),
                                  })}
                                </div>
                              </div>
                            )}
                          </>
                        )}
                      </div>
                    )}
                  </div>

                  {calibrateAccordion}

                  <button type="button" className="btn ghost sm" onClick={() => switchCadSessionMode('nest')}>
                    <LayoutGrid size={14} />
                    <span>{t('cad.check.goToNesting')}</span>
                  </button>
            </div>
          );
        })()}

        {/* ─────────── 独立工作台：排料下料 ─────────── */}
        {isNestMode && (
          <div className="cad-section">
            {/* CNC 板材画板与工业化自动排料 */}
            <div className="cad-card">
              <div className="cad-card-title">
                <LayoutGrid size={14} /> {t('cad.pro.sheetTitle')}
              </div>
              <Toggle label={t('cad.pro.sheetEnable')} checked={sheet.enabled} onChange={(v) => cadSetSheet({ enabled: v })} />
              <div className="cad-chip-row">
                {SHEET_PRESETS.map((p) => {
                  const active = Math.abs(sheet.width - p.w) < 0.5 && Math.abs(sheet.height - p.h) < 0.5;
                  return (
                    <button
                      key={p.label}
                      type="button"
                      className={cls('cad-chip', active && 'active')}
                      onClick={() => cadSetSheet({ enabled: true, width: p.w, height: p.h, sheetCount: 1 })}
                    >
                      {p.label}
                    </button>
                  );
                })}
              </div>
              <div className="cad-num-grid">
                <label>
                  {t('cad.check.sheetWidth')}
                  <NumInput value={sheet.width} min={10} step={10} unit="mm" onCommit={(w) => cadSetSheet({ width: w })} />
                </label>
                <label>
                  {t('cad.check.sheetHeight')}
                  <NumInput value={sheet.height} min={10} step={10} unit="mm" onCommit={(h) => cadSetSheet({ height: h })} />
                </label>
                <label>
                  {t('cad.check.sheetMarginLabel')}
                  <NumInput value={sheet.margin} min={0} step={1} unit="mm" onCommit={(m) => cadSetSheet({ margin: m })} />
                </label>
                <label>
                  {t('cad.check.kerfLabel')}
                  <NumInput value={nestGap} min={0} step={1} unit="mm" onCommit={setNestGap} />
                </label>
              </div>
              <div className="cad-chip-row">
                {[4, 6, 8, 10].map((g) => (
                  <button
                    key={g}
                    type="button"
                    className={cls('cad-chip', nestGap === g && 'active')}
                    onClick={() => setNestGap(g)}
                  >
                    {g}mm
                  </button>
                ))}
              </div>

              <div className="cad-field-col" style={{ gap: 5 }}>
                <span className="muted" style={{ fontSize: 11 }}>{t('cad.nest.cutMode')}</span>
                <div className="cad-check-subtabs">
                  <Segmented
                    size="sm"
                    value={nestCutMode}
                    onChange={setNestCutMode}
                    options={[
                      { value: 'cnc', label: t('cad.nest.cutCnc') },
                      { value: 'guillotine', label: t('cad.nest.cutGuillotine') },
                      { value: 'commonLine', label: t('cad.nest.cutCommonLine') },
                    ]}
                  />
                </div>
              </div>

              <div className="cad-field-col" style={{ gap: 5 }}>
                <span className="muted" style={{ fontSize: 11 }}>{t('cad.nest.rotMode')}</span>
                <div className="cad-check-subtabs">
                  <Segmented
                    size="sm"
                    value={nestRotMode}
                    onChange={setNestRotMode}
                    options={[
                      { value: 'none', label: t('cad.nest.rotNone') },
                      { value: '90', label: t('cad.nest.rot90') },
                      { value: 'free', label: t('cad.nest.rotFree') },
                    ]}
                  />
                </div>
              </div>

              <details className="cad-adv-details">
                <summary>{t('cad.nest.industrialParams')}</summary>
                <div className="cad-adv-body">
                  <Toggle label={t('cad.nest.trueShape')} checked={nestTrueShape} onChange={setNestTrueShape} />
                  <Toggle label={t('cad.nest.compareSheet')} checked={nestCompareSheet} onChange={setNestCompareSheet} />
                  {selectedEntities.length > 0 && (
                    <Toggle label={t('cad.nest.onlySelection')} checked={nestOnlySel} onChange={setNestOnlySel} />
                  )}
                  {nestRotMode !== 'none' && layers.length > 1 && (
                    <div className="cad-field-col" style={{ gap: 4 }}>
                      <span className="muted" style={{ fontSize: 11 }}>{t('cad.nest.grainLockLayers')}</span>
                      <div className="cad-chip-row">
                        {layers.map((l) => {
                          const locked = nestGrainLayers.includes(l.name);
                          return (
                            <button
                              key={l.name}
                              type="button"
                              className={cls('cad-chip', locked && 'active')}
                              onClick={() =>
                                setNestGrainLayers((prev) =>
                                  prev.includes(l.name) ? prev.filter((x) => x !== l.name) : [...prev, l.name],
                                )
                              }
                            >
                              {l.name}
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  )}
                </div>
              </details>

              {sheetStats && (
                <div className="cad-report-box">
                  <span>{t('cad.pro.sheetStats', { pct: sheetStats.utilization.toFixed(1) })}</span>
                  <span className={cls('cad-status-pill', sheetStats.fitsSheet ? 'ok' : 'err')}>
                    {sheetStats.fitsSheet ? t('cad.pro.sheetFits') : t('cad.pro.sheetOverflow')}
                  </span>
                </div>
              )}

              {nestProgress?.running ? (
                <div className="cad-nest-progress">
                  <div className="cad-nest-progress-head">
                    <span>{t('cad.nest.running', { done: nestProgress.completed, total: nestProgress.total })}</span>
                    <span>{t(nestProgress.roundKey as MessageKey)}</span>
                  </div>
                  <div className="progress">
                    <div
                      style={{
                        width: `${Math.round((nestProgress.completed / Math.max(1, nestProgress.total)) * 100)}%`,
                      }}
                    />
                  </div>
                  {nestProgress.bestResult && (
                    <div className="muted" style={{ fontSize: 11 }}>
                      {t('cad.nest.planMetrics', {
                        pct: nestProgress.bestResult.utilizationPct.toFixed(1),
                        uw: nestProgress.bestResult.lastSheetUsedWidth ?? 0,
                        uh: nestProgress.bestResult.lastSheetUsedHeight ?? 0,
                        rw: nestProgress.bestResult.remnantWidth ?? 0,
                        rh: nestProgress.bestResult.remnantHeight ?? 0,
                      })}
                    </div>
                  )}
                  <button type="button" className="btn ghost sm" onClick={cadStopMultiNesting}>
                    <Square size={12} />
                    <span>{t('cad.nest.stopUseBest')}</span>
                  </button>
                </div>
              ) : (
                <div className="cad-nest-actions">
                  <button
                    type="button"
                    className="btn primary sm"
                    onClick={() =>
                      cadStartMultiNesting({
                        partGap: nestGap,
                        cutMode: nestCutMode,
                        rotationMode: nestRotMode,
                        trueShape: nestTrueShape,
                        compareSheetOrientations: nestCompareSheet,
                        grainLockedLayers: nestGrainLayers,
                        onlySelection: nestOnlySel,
                      })
                    }
                  >
                    <Sparkles size={13} />
                    <span>{t('cad.nest.runMulti')}</span>
                  </button>
                  <button type="button" className="btn ghost sm" onClick={cadAlignToSheet}>
                    {t('cad.check.alignShort')}
                  </button>
                </div>
              )}
            </div>

            {/* 多轮自动寻优 Top-K 方案推荐 */}
            {nestPlans.length > 0 && (
              <div className="cad-card">
                <div className="cad-card-title">
                  <Trophy size={14} /> {t('cad.nest.plansTitle')}
                </div>
                <div className="cad-nest-plans">
                  {nestPlans.map((plan, idx) => {
                    const active = plan.id === activeNestPlanId;
                    const stratLabel =
                      plan.strategyKey === 'rotatedSheet'
                        ? `${t(STRATEGY_LABEL_KEYS[plan.strategyKey])} ${Math.round(plan.sheetWidth)}×${Math.round(plan.sheetHeight)}`
                        : t(STRATEGY_LABEL_KEYS[plan.strategyKey]);
                    return (
                      <button
                        key={plan.id}
                        type="button"
                        className={cls('cad-plan-card', active && 'active')}
                        onClick={() => cadSelectNestingPlan(plan.id)}
                      >
                        <div className="cad-plan-top">
                          <span className={cls('cad-plan-rank', idx === 0 && 'best')}>
                            {idx === 0 ? `🏆 ${t('cad.nest.bestBadge')}` : `#${idx + 1}`}
                          </span>
                          <span className="cad-plan-strat">{stratLabel}</span>
                          <span className="cad-status-pill ok">
                            {t('cad.nest.sheetsBadge', { count: plan.result.sheetCount })}
                          </span>
                        </div>
                        <div className="cad-plan-metrics">
                          {t('cad.nest.planMetrics', {
                            pct: plan.result.utilizationPct.toFixed(1),
                            uw: plan.result.lastSheetUsedWidth ?? 0,
                            uh: plan.result.lastSheetUsedHeight ?? 0,
                            rw: plan.result.remnantWidth ?? 0,
                            rh: plan.result.remnantHeight ?? 0,
                          })}
                        </div>
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            {calibrateAccordion}
          </div>
        )}
      </div>
    </aside>
  );
}
