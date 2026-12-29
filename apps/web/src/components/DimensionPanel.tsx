import {
  AlignHorizontalDistributeCenter,
  Axis3d,
  BookmarkPlus,
  Check,
  CircleDot,
  Eye,
  EyeOff,
  Hash,
  Layers,
  MessageSquarePlus,
  MoveDiagonal,
  Pencil,
  Radius,
  RotateCcw,
  SlidersHorizontal,
  StickyNote,
  Trash,
  X,
} from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import type {
  CalloutLabelSource,
  CalloutStylePreset,
  DimensionArrow,
  DimensionDisplayUnit,
  DimensionItem,
  DimensionPreset,
  DimensionRole,
  DimensionTextPlacement,
  DimensionTool,
} from '@shibalens/core';
import {
  alignCalloutsToColumns,
  applyDimensionPreset,
  clearActiveViewCallouts,
  clearManualDimensions,
  generateAutoPartCodes,
  getCalloutPartTokens,
  removeCallout,
  removeDimension,
  resetAutoDimensionOffsets,
  saveBookmark,
  selectCallout,
  selectDimension,
  setAnnotationSubTab,
  setCalloutEditingId,
  setCalloutStyle,
  setCalloutsVisible,
  setCalloutTool,
  setDimensionAuto,
  setDimensionStyle,
  setDimensionTool,
  setDimensionsVisible,
  togglePanel,
  updateCallout,
  updateDimension,
} from '../actions';
import { formatDimensionValue } from '../format';
import type { MessageKey } from '../i18n';
import { useStore, useT } from '../store';
import { DimensionIcon } from './icons';
import { cls, IconButton, Segmented } from './ui';

const MANUAL_TOOLS: { tool: DimensionTool; icon: typeof MoveDiagonal; key: MessageKey }[] = [
  { tool: 'aligned', icon: MoveDiagonal, key: 'dim.tool.aligned' },
  { tool: 'orthogonal', icon: Axis3d, key: 'dim.tool.orthogonal' },
  { tool: 'diameter', icon: CircleDot, key: 'dim.tool.diameter' },
  { tool: 'radius', icon: Radius, key: 'dim.tool.radius' },
];

const PRESETS: { value: DimensionPreset; key: MessageKey }[] = [
  { value: 'engineering', key: 'dim.preset.engineering' },
  { value: 'minimal', key: 'dim.preset.minimal' },
  { value: 'architectural', key: 'dim.preset.architectural' },
  { value: 'accent', key: 'dim.preset.accent' },
];

const ARROWS: { value: DimensionArrow; key: MessageKey }[] = [
  { value: 'arrow', key: 'dim.arrow.arrow' },
  { value: 'open', key: 'dim.arrow.open' },
  { value: 'tick', key: 'dim.arrow.tick' },
  { value: 'dot', key: 'dim.arrow.dot' },
];

const PLACEMENTS: { value: DimensionTextPlacement; key: MessageKey }[] = [
  { value: 'inline', key: 'dim.place.inline' },
  { value: 'above', key: 'dim.place.above' },
  { value: 'badge', key: 'dim.place.badge' },
];

const UNITS: { value: DimensionDisplayUnit; label: string }[] = [
  { value: 'auto', label: 'dim.unit.auto' },
  { value: 'mm', label: 'mm' },
  { value: 'cm', label: 'cm' },
  { value: 'm', label: 'm' },
  { value: 'inch', label: 'in' },
];

const DECIMALS: { value: -1 | 0 | 1 | 2; label: string }[] = [
  { value: -1, label: 'dim.decimals.auto' },
  { value: 0, label: '0' },
  { value: 1, label: '0.0' },
  { value: 2, label: '0.00' },
];

const COLOR_SWATCHES = ['#1a1f29', '#dc2626', '#0d7cff', '#ea580c', '#059669', '#475569', '#ffffff'] as const;

const CALLOUT_PRESETS: { value: CalloutStylePreset; key: MessageKey }[] = [
  { value: 'leader', key: 'callout.style.leader' },
  { value: 'card', key: 'callout.style.card' },
  { value: 'balloon', key: 'callout.style.balloon' },
];

export function DimensionPanel() {
  const t = useT();
  const subTab = useStore((s) => s.annotationSubTab);
  const visible = useStore((s) => s.dimensionsVisible);
  const style = useStore((s) => s.dimensionStyle);
  const auto = useStore((s) => s.dimensionAuto);
  const tool = useStore((s) => s.dimensionTool);
  const items = useStore((s) => s.dimensions);
  const pending = useStore((s) => s.dimensionPending);
  const selectedId = useStore((s) => s.dimensionSelected);
  const selection = useStore((s) => s.selection);
  const selections = useStore((s) => s.selections);
  const model = useStore((s) => s.model);
  const unit = model?.unit ?? 'unknown';
  const lang = useStore((s) => s.lang);
  const isDrawing = !!model?.flat;

  // 引线标注状态
  const calloutsVisible = useStore((s) => s.calloutsVisible);
  const calloutStyle = useStore((s) => s.calloutStyle);
  const calloutTool = useStore((s) => s.calloutTool);
  const allCallouts = useStore((s) => s.callouts);
  const calloutPending = useStore((s) => s.calloutPending);
  const calloutSelectedId = useStore((s) => s.calloutSelected);
  const calloutEditingId = useStore((s) => s.calloutEditingId);
  const activeBookmarkId = useStore((s) => s.activeBookmarkId);
  const bookmarksMap = useStore((s) => s.bookmarks);
  const partsAnalyzing = useStore((s) => s.partsAnalyzing);

  const modelBookmarks = model ? (bookmarksMap[model.name] ?? []) : [];
  const activeBookmark = activeBookmarkId ? modelBookmarks.find((b) => b.id === activeBookmarkId) ?? null : null;

  const activeTab = isDrawing ? 'dimension' : subTab;

  const [styleOpen, setStyleOpen] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editLabel, setEditLabel] = useState('');
  const [editText, setEditText] = useState('');

  // 一键图层/物件名称批量标注快捷抽屉（默认直接采用模型默认图层名称）
  const [autoCodeOpen, setAutoCodeOpen] = useState(false);
  const [labelSource, setLabelSource] = useState<CalloutLabelSource>('layer');
  const [codeScope, setCodeScope] = useState<'all' | 'selected'>('all');
  const [codeDedupe, setCodeDedupe] = useState<'each' | 'group'>('each');
  const [codeLeader, setCodeLeader] = useState(false);
  const [codeWithName, setCodeWithName] = useState(false);

  // 当前视图可见的引线标注列表
  const viewCallouts = useMemo(
    () =>
      allCallouts.filter((c) => {
        if (!c.viewId || c.viewId === '*') return true;
        if (!activeBookmarkId) return true;
        return c.viewId === activeBookmarkId;
      }),
    [allCallouts, activeBookmarkId],
  );

  const selectedCallout = useMemo(
    () => (calloutSelectedId ? allCallouts.find((c) => c.id === calloutSelectedId) ?? null : null),
    [allCallouts, calloutSelectedId],
  );

  const partTokens = useMemo(
    () => (selectedCallout ? getCalloutPartTokens(selectedCallout) : null),
    [selectedCallout],
  );

  const [calCode, setCalCode] = useState('');
  const [calTitle, setCalTitle] = useState('');
  const [calDetail, setCalDetail] = useState('');

  useEffect(() => {
    if (!selectedCallout) return;
    setCalCode(selectedCallout.code ?? '');
    setCalTitle(selectedCallout.title ?? '');
    setCalDetail(selectedCallout.detail ?? '');
  }, [selectedCallout?.id, selectedCallout?.code, selectedCallout?.title, selectedCallout?.detail]);

  const autoItems = items.filter((i) => i.kind === 'auto');
  const manualItems = items.filter((i) => i.kind !== 'auto');
  const selectedAuto = selectedId?.startsWith('auto-') ? autoItems.find((i) => i.id === selectedId) ?? null : null;

  const startEdit = (item: DimensionItem) => {
    setEditingId(item.id);
    setEditLabel(item.label ?? '');
    setEditText(item.overrideText ?? '');
  };

  const saveEdit = (id: string) => {
    updateDimension(id, { label: editLabel.trim(), overrideText: editText.trim() });
    setEditingId(null);
  };

  const roleLabel = (role: DimensionRole) =>
    role === 'length' ? t('dim.length') : role === 'width' ? t('dim.width') : t('dim.height');

  const toggleRole = (role: DimensionRole) => {
    if (!auto.enabled) {
      setDimensionAuto({
        enabled: true,
        showLength: role === 'length',
        showWidth: role === 'width',
        showHeight: role === 'height',
      });
      return;
    }
    if (role === 'length') setDimensionAuto({ showLength: !auto.showLength });
    else if (role === 'width') setDimensionAuto({ showWidth: !auto.showWidth });
    else setDimensionAuto({ showHeight: !auto.showHeight });
  };

  const isRoleOn = (role: DimensionRole) =>
    auto.enabled && (role === 'length' ? auto.showLength : role === 'width' ? auto.showWidth : auto.showHeight);

  const hintText = () => {
    if (!tool) return t('dim.dragHint');
    if (tool === 'aligned' || tool === 'orthogonal') {
      if (pending === 0) return t(tool === 'aligned' ? 'dim.hint.aligned0' : 'dim.hint.orthogonal0');
      if (pending === 1) return t('dim.hint.pickSecond');
      return t('dim.hint.placeOffset');
    }
    if (pending === 0) return t(isDrawing ? 'dim.hint.circleDrawing' : 'dim.hint.circle3d');
    return t('dim.hint.circleProgress', { count: pending });
  };

  const calloutHintText = () => {
    if (calloutTool === 'point') {
      return calloutPending ? t('callout.hintPlaceLeader') : t('callout.hintPickPart');
    }
    if (calloutTool === 'note') {
      return t('callout.hintPlaceNote');
    }
    return t('callout.dragHint');
  };

  const hasCustomOffsets =
    Math.abs(auto.axisOffsets.x - 1) > 0.02 ||
    Math.abs(auto.axisOffsets.y - 1) > 0.02 ||
    Math.abs(auto.axisOffsets.z - 1) > 0.02;

  const appendDetailToken = (tokenText: string) => {
    if (!selectedCallout || !tokenText) return;
    const next = calDetail.trim() ? `${calDetail.trim()} · ${tokenText}` : tokenText;
    setCalDetail(next);
    updateCallout(selectedCallout.id, { detail: next });
  };

  return (
    <div className="panel explode-panel dim-panel">
      {/* 顶行：子标签切换（三维模型支持「尺寸标注 | 引线与细节」）、总显隐、工具栏、样式抽屉 */}
      <div className="explode-head">
        <DimensionIcon size={17} />
        {!isDrawing ? (
          <Segmented<'dimension' | 'callout'>
            size="sm"
            value={activeTab}
            onChange={setAnnotationSubTab}
            options={[
              { value: 'dimension', label: t('dim.title'), text: t('dim.title') },
              {
                value: 'callout',
                label: t('callout.tabTitle'),
                text: viewCallouts.length > 0 ? `${t('callout.tabTitle')} (${viewCallouts.length})` : t('callout.tabTitle'),
              },
            ]}
          />
        ) : (
          <b>{t('dim.title')}</b>
        )}

        {activeTab === 'dimension' ? (
          <>
            <button
              type="button"
              className={cls('toggle-chip', visible && 'on')}
              aria-pressed={visible}
              onClick={() => setDimensionsVisible(!visible)}
              title={t(visible ? 'dim.hideAll' : 'dim.showAll')}
            >
              {visible ? <Eye size={13} /> : <EyeOff size={13} />}
              <span>{t(visible ? 'dim.visible' : 'dim.hidden')}</span>
            </button>
            <div className="spacer" />
            <div className="dim-tools" role="group" aria-label={t('dim.manual')}>
              {MANUAL_TOOLS.map(({ tool: toolId, icon: Icon, key }) => (
                <button
                  key={toolId}
                  type="button"
                  className={cls('toggle-chip', tool === toolId && 'on')}
                  aria-pressed={tool === toolId}
                  onClick={() => setDimensionTool(toolId)}
                  title={t(key)}
                >
                  <Icon size={13} />
                  <span>{t(key)}</span>
                </button>
              ))}
            </div>
          </>
        ) : (
          <>
            <button
              type="button"
              className={cls('toggle-chip', calloutsVisible && 'on')}
              aria-pressed={calloutsVisible}
              onClick={() => setCalloutsVisible(!calloutsVisible)}
            >
              {calloutsVisible ? <Eye size={13} /> : <EyeOff size={13} />}
              <span>{t(calloutsVisible ? 'dim.visible' : 'dim.hidden')}</span>
            </button>
            <div className="spacer" />
            <div className="dim-tools" role="group" aria-label={t('callout.tabTitle')}>
              <button
                type="button"
                className={cls('toggle-chip', calloutTool === 'point' && 'on')}
                aria-pressed={calloutTool === 'point'}
                onClick={() => setCalloutTool('point')}
                title={t('callout.toolLeaderTip')}
              >
                <MessageSquarePlus size={13} />
                <span>{t('callout.toolLeader')}</span>
              </button>
              <button
                type="button"
                className={cls('toggle-chip', autoCodeOpen && 'on')}
                aria-pressed={autoCodeOpen}
                onClick={() => setAutoCodeOpen((v) => !v)}
                title={t('callout.autoCodeTip')}
              >
                <Layers size={13} />
                <span>{t('callout.autoCode')}</span>
              </button>
              <button
                type="button"
                className={cls('toggle-chip', calloutTool === 'note' && 'on')}
                aria-pressed={calloutTool === 'note'}
                onClick={() => setCalloutTool('note')}
                title={t('callout.toolNoteTip')}
              >
                <StickyNote size={13} />
                <span>{t('callout.toolNote')}</span>
              </button>
              <button
                type="button"
                className="toggle-chip"
                disabled={viewCallouts.filter((c) => c.showLeader && c.kind !== 'note').length === 0}
                onClick={alignCalloutsToColumns}
                title={t('callout.alignColsTip')}
              >
                <AlignHorizontalDistributeCenter size={13} />
                <span>{t('callout.alignCols')}</span>
              </button>
            </div>
          </>
        )}

        <button
          type="button"
          className={cls('toggle-chip', styleOpen && 'on')}
          aria-pressed={styleOpen}
          onClick={() => setStyleOpen((v) => !v)}
          title={t('dim.style')}
        >
          <SlidersHorizontal size={13} />
          <span>{t('dim.style')}</span>
        </button>
        <IconButton label={t('common.close')} onClick={() => togglePanel('dimension')} tipSide="none" className="sm">
          <X size={15} />
        </IconButton>
      </div>

      {activeTab === 'dimension' ? (
        <>
          {/* 自动长宽高快捷控制条 + 单位切换 */}
          <div className="dim-auto-bar">
            <button
              type="button"
              className={cls('toggle-chip', auto.enabled && 'on')}
              aria-pressed={auto.enabled}
              onClick={() => setDimensionAuto({ enabled: !auto.enabled })}
            >
              <span>{t('dim.autoLwh')}</span>
            </button>
            <div className="dim-lwh-pills">
              {autoItems.map((item) => {
                const role = item.role!;
                const on = isRoleOn(role);
                const valStr = item.overrideText?.trim() || formatDimensionValue(item.value, unit, style, lang);
                return (
                  <button
                    key={item.id}
                    type="button"
                    className={cls('dim-pill', on && 'on', selectedId === item.id && 'selected')}
                    onClick={() => toggleRole(role)}
                    onDoubleClick={() => startEdit(item)}
                    title={t('dim.pillTip')}
                  >
                    <span className="dim-pill-role">{item.label?.trim() || roleLabel(role)}</span>
                    <span className="dim-pill-val">{valStr}</span>
                  </button>
                );
              })}
            </div>
            <div className="spacer" />
            {!isDrawing && (
              <Segmented<'model' | 'selection'>
                size="sm"
                tipSide="top"
                value={auto.scope}
                onChange={(scope) => setDimensionAuto({ scope })}
                options={[
                  { value: 'model', label: t('dim.scope.model'), text: t('dim.scope.model') },
                  {
                    value: 'selection',
                    label: selection === null ? t('dim.scope.selectionEmpty') : t('dim.scope.selection'),
                    text: t('dim.scope.selection'),
                  },
                ]}
              />
            )}
            <div className="dim-unit-group" role="group" aria-label={t('dim.unit')}>
              {UNITS.map((u) => (
                <button
                  key={u.value}
                  type="button"
                  className={cls('dim-mini-btn', style.displayUnit === u.value && 'on')}
                  onClick={() => setDimensionStyle({ displayUnit: u.value })}
                >
                  {u.value === 'auto' ? t(u.label as MessageKey) : u.label}
                </button>
              ))}
            </div>
          </div>

          {styleOpen && (
            <div className="dim-style-drawer">
              <div className="dim-style-row">
                <span className="dim-style-label">{t('dim.preset')}</span>
                <Segmented<DimensionPreset>
                  size="sm"
                  value={style.preset}
                  onChange={applyDimensionPreset}
                  options={PRESETS.map((p) => ({ value: p.value, label: t(p.key), text: t(p.key) }))}
                />
                <div className="spacer" />
                <span className="dim-style-label">{t('dim.arrow')}</span>
                <Segmented<DimensionArrow>
                  size="sm"
                  value={style.arrow}
                  onChange={(arrow) => setDimensionStyle({ arrow })}
                  options={ARROWS.map((a) => ({ value: a.value, label: t(a.key), text: t(a.key) }))}
                />
              </div>

              <div className="dim-style-row">
                <span className="dim-style-label">{t('dim.placement')}</span>
                <Segmented<DimensionTextPlacement>
                  size="sm"
                  value={style.textPlacement}
                  onChange={(textPlacement) => setDimensionStyle({ textPlacement })}
                  options={PLACEMENTS.map((p) => ({ value: p.value, label: t(p.key), text: t(p.key) }))}
                />
                <div className="spacer" />
                <span className="dim-style-label">{t('dim.decimals')}</span>
                <div className="dim-unit-group">
                  {DECIMALS.map((d) => (
                    <button
                      key={d.value}
                      type="button"
                      className={cls('dim-mini-btn', style.decimals === d.value && 'on')}
                      onClick={() => setDimensionStyle({ decimals: d.value })}
                    >
                      {d.value === -1 ? t(d.label as MessageKey) : d.label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="dim-style-row">
                <span className="dim-style-label">{t('dim.color')}</span>
                <div className="dim-swatches">
                  <button
                    type="button"
                    className={cls('dim-swatch-auto', style.color === 'auto' && 'on')}
                    onClick={() => setDimensionStyle({ color: 'auto' })}
                  >
                    {t('dim.colorAuto')}
                  </button>
                  {COLOR_SWATCHES.map((hex) => (
                    <button
                      key={hex}
                      type="button"
                      className={cls('dim-swatch', style.color.toLowerCase() === hex && 'on')}
                      style={{ background: hex }}
                      aria-label={hex}
                      onClick={() => setDimensionStyle({ color: hex })}
                    />
                  ))}
                  <label className="dim-color-pick" title={t('dim.colorCustom')}>
                    <input
                      type="color"
                      value={style.color === 'auto' ? '#1a1f29' : style.color}
                      onChange={(e) => setDimensionStyle({ color: e.target.value })}
                    />
                  </label>
                </div>
                <div className="spacer" />
                <button
                  type="button"
                  className={cls('toggle-chip', style.showAxisPrefix && 'on')}
                  onClick={() => setDimensionStyle({ showAxisPrefix: !style.showAxisPrefix })}
                >
                  <span>{t('dim.showPrefix')}</span>
                </button>
                <button
                  type="button"
                  className={cls('toggle-chip', style.showUnit && 'on')}
                  onClick={() => setDimensionStyle({ showUnit: !style.showUnit })}
                >
                  <span>{t('dim.showUnit')}</span>
                </button>
                <button
                  type="button"
                  className={cls('toggle-chip', style.extensionStyle === 'dashed' && 'on')}
                  onClick={() => setDimensionStyle({ extensionStyle: style.extensionStyle === 'dashed' ? 'solid' : 'dashed' })}
                >
                  <span>{t('dim.dashedExt')}</span>
                </button>
              </div>

              <div className="dim-style-row dim-sliders">
                <label className="dim-slider-item">
                  <span>{t('dim.offset')}</span>
                  <input
                    className="slider"
                    type="range"
                    min={40}
                    max={240}
                    value={Math.round(style.offsetScale * 100)}
                    onChange={(e) => setDimensionStyle({ offsetScale: Number(e.target.value) / 100 })}
                    style={{ ['--fill' as string]: `${((style.offsetScale - 0.4) / 2.0) * 100}%` }}
                  />
                  <b>{Math.round(style.offsetScale * 100)}%</b>
                </label>
                <label className="dim-slider-item">
                  <span>{t('dim.fontSize')}</span>
                  <input
                    className="slider"
                    type="range"
                    min={10}
                    max={18}
                    step={0.5}
                    value={style.fontSize}
                    onChange={(e) => setDimensionStyle({ fontSize: Number(e.target.value) })}
                    style={{ ['--fill' as string]: `${((style.fontSize - 10) / 8) * 100}%` }}
                  />
                  <b>{style.fontSize}px</b>
                </label>
                <label className="dim-slider-item">
                  <span>{t('dim.lineWidth')}</span>
                  <input
                    className="slider"
                    type="range"
                    min={8}
                    max={24}
                    value={Math.round(style.lineWidth * 10)}
                    onChange={(e) => setDimensionStyle({ lineWidth: Number(e.target.value) / 10 })}
                    style={{ ['--fill' as string]: `${((style.lineWidth - 0.8) / 1.6) * 100}%` }}
                  />
                  <b>{style.lineWidth.toFixed(1)}</b>
                </label>
              </div>
            </div>
          )}

          {editingId && editingId.startsWith('auto-') && (
            <div className="dim-edit-bar">
              <input
                className="text-input dim-edit-input"
                value={editLabel}
                placeholder={t('dim.labelPh')}
                onChange={(e) => setEditLabel(e.target.value)}
                onKeyDown={(e) => e.key === 'Enter' && saveEdit(editingId)}
              />
              <input
                className="text-input dim-edit-input"
                value={editText}
                placeholder={t('dim.overridePh')}
                onChange={(e) => setEditText(e.target.value)}
                onKeyDown={(e) => e.key === 'Enter' && saveEdit(editingId)}
              />
              <button type="button" className="btn primary sm" onClick={() => saveEdit(editingId)}>
                <Check size={13} />
              </button>
              <button type="button" className="btn ghost sm" onClick={() => setEditingId(null)}>
                <X size={13} />
              </button>
            </div>
          )}

          {selectedAuto && editingId !== selectedAuto.id && (
            <div className="dim-selected-bar">
              <span className="muted">
                {t('dim.selectedAuto', { name: selectedAuto.label?.trim() || roleLabel(selectedAuto.role!) })}
              </span>
              <div className="spacer" />
              <button type="button" className="btn ghost sm" onClick={() => startEdit(selectedAuto)}>
                <Pencil size={12} />
                {t('dim.editText')}
              </button>
            </div>
          )}

          <div className="explode-hint">
            {hintText()}
            {hasCustomOffsets && (
              <button type="button" className="dim-inline-reset" onClick={resetAutoDimensionOffsets}>
                <RotateCcw size={11} />
                {t('dim.resetOffsets')}
              </button>
            )}
          </div>

          {manualItems.length > 0 && (
            <>
              <div className="measure-list dim-list">
                {[...manualItems].reverse().map((item) => {
                  const Icon = MANUAL_TOOLS.find((x) => x.tool === item.kind)?.icon ?? MoveDiagonal;
                  const formatted = formatDimensionValue(item.value, unit, style, lang);
                  const sym = item.kind === 'diameter' ? 'Ø ' : item.kind === 'radius' ? 'R ' : '';
                  const display = item.overrideText?.trim() || `${item.label?.trim() ? `${item.label.trim()} ` : ''}${sym}${formatted}`;
                  const isEditing = editingId === item.id;
                  return (
                    <div
                      key={item.id}
                      className={cls('measure-row dim-row', selectedId === item.id && 'selected', !item.visible && 'dim-row-hidden')}
                      onClick={() => selectDimension(item.id)}
                    >
                      <span className="measure-kind">
                        <Icon size={13} />
                      </span>
                      {isEditing ? (
                        <div className="dim-row-edit" onClick={(e) => e.stopPropagation()}>
                          <input
                            className="text-input dim-edit-input"
                            value={editLabel}
                            placeholder={t('dim.labelPh')}
                            onChange={(e) => setEditLabel(e.target.value)}
                            onKeyDown={(e) => e.key === 'Enter' && saveEdit(item.id)}
                            autoFocus
                          />
                          <input
                            className="text-input dim-edit-input"
                            value={editText}
                            placeholder={t('dim.overridePh')}
                            onChange={(e) => setEditText(e.target.value)}
                            onKeyDown={(e) => e.key === 'Enter' && saveEdit(item.id)}
                          />
                          <IconButton label={t('dim.save')} onClick={() => saveEdit(item.id)} tipSide="none" className="sm">
                            <Check size={13} />
                          </IconButton>
                          <IconButton label={t('common.cancel')} onClick={() => setEditingId(null)} tipSide="none" className="sm">
                            <X size={13} />
                          </IconButton>
                        </div>
                      ) : (
                        <>
                          <span className="measure-value">{display}</span>
                          <span className="measure-detail">
                            {t(`dim.tool.${item.kind}` as MessageKey)}
                            {item.axis ? ` · ${item.axis.toUpperCase()}` : ''}
                          </span>
                          <div className="dim-row-actions" onClick={(e) => e.stopPropagation()}>
                            <IconButton label={t('dim.editText')} onClick={() => startEdit(item)} tipSide="none" className="sm">
                              <Pencil size={12} />
                            </IconButton>
                            <IconButton
                              label={t(item.visible ? 'tree.hide' : 'tree.show')}
                              onClick={() => updateDimension(item.id, { visible: !item.visible })}
                              tipSide="none"
                              className="sm"
                            >
                              {item.visible ? <Eye size={13} /> : <EyeOff size={13} />}
                            </IconButton>
                            <IconButton label={t('measure.delete')} onClick={() => removeDimension(item.id)} tipSide="none" className="sm">
                              <Trash size={13} />
                            </IconButton>
                          </div>
                        </>
                      )}
                    </div>
                  );
                })}
              </div>
              <div className="measure-foot">
                <span className="muted">{t('dim.manualCount', { count: manualItems.length })}</span>
                <button type="button" className="btn ghost sm" onClick={clearManualDimensions}>
                  <Trash size={13} />
                  {t('dim.clearManual')}
                </button>
              </div>
            </>
          )}
        </>
      ) : (
        /* ═══════════════════════════ 引线标注与零件编号标签页 ═══════════════════════════ */
        <>
          {/* 一键生成默认图层名 / 物件名称标注配置栏 */}
          {autoCodeOpen && (
            <div className="dim-style-drawer callout-autocode-bar">
              <div className="dim-style-row">
                <span className="dim-style-label">{t('callout.labelSource')}</span>
                <Segmented<CalloutLabelSource>
                  size="sm"
                  value={labelSource}
                  onChange={setLabelSource}
                  options={[
                    { value: 'layer', label: t('callout.sourceLayerTip'), text: t('callout.sourceLayer') },
                    { value: 'name', label: t('callout.sourceNameTip'), text: t('callout.sourceName') },
                    { value: 'code', label: t('callout.sourceCodeTip'), text: t('callout.sourceCode') },
                  ]}
                />
                <span className="dim-style-label">{t('callout.codeScope')}</span>
                <Segmented<'all' | 'selected'>
                  size="sm"
                  value={codeScope}
                  onChange={setCodeScope}
                  options={[
                    { value: 'all', label: t('callout.scopeAll'), text: t('callout.scopeAll') },
                    {
                      value: 'selected',
                      label: t('callout.scopeSelected'),
                      text: selections.length > 0 ? `${t('callout.scopeSelected')} (${selections.length})` : t('callout.scopeSelected'),
                    },
                  ]}
                />
                <span className="dim-style-label">{t('callout.codeDedupe')}</span>
                <Segmented<'each' | 'group'>
                  size="sm"
                  value={codeDedupe}
                  onChange={setCodeDedupe}
                  options={[
                    { value: 'each', label: t('callout.dedupeEachTip'), text: t('callout.dedupeEach') },
                    { value: 'group', label: t('callout.dedupeGroupTip'), text: t('callout.dedupeGroup') },
                  ]}
                />
                <button
                  type="button"
                  className={cls('toggle-chip', codeLeader && 'on')}
                  onClick={() => setCodeLeader((v) => !v)}
                >
                  <span>{t('callout.withLeader')}</span>
                </button>
                {labelSource !== 'name' && (
                  <button
                    type="button"
                    className={cls('toggle-chip', codeWithName && 'on')}
                    onClick={() => setCodeWithName((v) => !v)}
                  >
                    <span>{t('callout.withPartName')}</span>
                  </button>
                )}
                <div className="spacer" />
                <button
                  type="button"
                  className="btn primary sm"
                  disabled={
                    (labelSource === 'code' && partsAnalyzing !== null) ||
                    (codeScope === 'selected' && selections.length === 0)
                  }
                  onClick={() =>
                    void generateAutoPartCodes({
                      source: labelSource,
                      scope: codeScope,
                      dedupe: codeDedupe,
                      showLeader: codeLeader,
                      includeName: codeWithName,
                    })
                  }
                >
                  <Layers size={13} />
                  <span>
                    {labelSource === 'code' && partsAnalyzing !== null ? t('parts.analyzing') : t('callout.generateBtn')}
                  </span>
                </button>
              </div>
            </div>
          )}

          {/* 引线样式抽屉 */}
          {styleOpen && (
            <div className="dim-style-drawer">
              <div className="dim-style-row">
                <span className="dim-style-label">{t('dim.preset')}</span>
                <Segmented<CalloutStylePreset>
                  size="sm"
                  value={calloutStyle.preset}
                  onChange={(preset) => setCalloutStyle({ preset })}
                  options={CALLOUT_PRESETS.map((p) => ({ value: p.value, label: t(p.key), text: t(p.key) }))}
                />
                <div className="spacer" />
                <span className="dim-style-label">{t('dim.arrow')}</span>
                <Segmented<'arrow' | 'dot'>
                  size="sm"
                  value={calloutStyle.terminator}
                  onChange={(terminator) => setCalloutStyle({ terminator })}
                  options={[
                    { value: 'arrow', label: t('dim.arrow.arrow'), text: t('dim.arrow.arrow') },
                    { value: 'dot', label: t('dim.arrow.dot'), text: t('dim.arrow.dot') },
                  ]}
                />
              </div>

              <div className="dim-style-row">
                <span className="dim-style-label">{t('dim.color')}</span>
                <div className="dim-swatches">
                  <button
                    type="button"
                    className={cls('dim-swatch-auto', calloutStyle.color === 'auto' && 'on')}
                    onClick={() => setCalloutStyle({ color: 'auto' })}
                  >
                    {t('dim.colorAuto')}
                  </button>
                  {COLOR_SWATCHES.map((hex) => (
                    <button
                      key={hex}
                      type="button"
                      className={cls('dim-swatch', calloutStyle.color.toLowerCase() === hex && 'on')}
                      style={{ background: hex }}
                      aria-label={hex}
                      onClick={() => setCalloutStyle({ color: hex })}
                    />
                  ))}
                  <label className="dim-color-pick" title={t('dim.colorCustom')}>
                    <input
                      type="color"
                      value={calloutStyle.color === 'auto' ? '#dc2626' : calloutStyle.color}
                      onChange={(e) => setCalloutStyle({ color: e.target.value })}
                    />
                  </label>
                </div>
                <div className="spacer" />
                <label className="dim-slider-item">
                  <span>{t('dim.fontSize')}</span>
                  <input
                    className="slider"
                    type="range"
                    min={10}
                    max={20}
                    step={0.5}
                    value={calloutStyle.fontSize}
                    onChange={(e) => setCalloutStyle({ fontSize: Number(e.target.value) })}
                    style={{ ['--fill' as string]: `${((calloutStyle.fontSize - 10) / 10) * 100}%` }}
                  />
                  <b>{calloutStyle.fontSize}px</b>
                </label>
              </div>
            </div>
          )}

          {/* 选中标注实时图文编辑器（支持一键插入编号 / 零件名 / 尺寸 / 材质芯片） */}
          {selectedCallout && (
            <div className="callout-editor-card">
              <div className="callout-editor-top">
                <input
                  className="text-input callout-code-input"
                  value={calCode}
                  placeholder={t('callout.codePh')}
                  onChange={(e) => {
                    setCalCode(e.target.value);
                    updateCallout(selectedCallout.id, { code: e.target.value.trim() || undefined });
                  }}
                />
                <input
                  className="text-input callout-title-input"
                  value={calTitle}
                  placeholder={t('callout.titlePh')}
                  autoFocus={calloutEditingId === selectedCallout.id}
                  onChange={(e) => {
                    setCalTitle(e.target.value);
                    updateCallout(selectedCallout.id, { title: e.target.value });
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') setCalloutEditingId(null);
                  }}
                />
                {selectedCallout.kind !== 'note' && (
                  <button
                    type="button"
                    className={cls('toggle-chip', selectedCallout.showLeader && 'on')}
                    onClick={() => updateCallout(selectedCallout.id, { showLeader: !selectedCallout.showLeader })}
                  >
                    <span>{t('callout.withLeader')}</span>
                  </button>
                )}
                <IconButton
                  label={t('measure.delete')}
                  onClick={() => removeCallout(selectedCallout.id)}
                  tipSide="none"
                  className="sm"
                >
                  <Trash size={13} />
                </IconButton>
              </div>

              <textarea
                className="text-input callout-detail-input"
                rows={2}
                value={calDetail}
                placeholder={t('callout.detailPh')}
                onChange={(e) => {
                  setCalDetail(e.target.value);
                  updateCallout(selectedCallout.id, { detail: e.target.value });
                }}
              />

              {partTokens && (
                <div className="callout-token-row">
                  <span className="muted">{t('callout.quickInsert')}</span>
                  {partTokens.layer && (
                    <button
                      type="button"
                      className="dim-mini-btn"
                      onClick={() => {
                        setCalTitle(partTokens.layer!);
                        updateCallout(selectedCallout.id, { title: partTokens.layer! });
                      }}
                    >
                      +{t('callout.layerPrefix')} {partTokens.layer}
                    </button>
                  )}
                  {partTokens.name && (
                    <button
                      type="button"
                      className="dim-mini-btn"
                      onClick={() => {
                        setCalTitle(partTokens.name!);
                        updateCallout(selectedCallout.id, { title: partTokens.name! });
                      }}
                    >
                      +{partTokens.name}
                    </button>
                  )}
                  {partTokens.size && (
                    <button type="button" className="dim-mini-btn" onClick={() => appendDetailToken(partTokens.size!)}>
                      +{partTokens.size}
                    </button>
                  )}
                  {partTokens.material && (
                    <button type="button" className="dim-mini-btn" onClick={() => appendDetailToken(partTokens.material!)}>
                      +{partTokens.material}
                    </button>
                  )}
                  {partTokens.qty && partTokens.qty > 1 && (
                    <button type="button" className="dim-mini-btn" onClick={() => appendDetailToken(`×${partTokens.qty}`)}>
                      +×{partTokens.qty}
                    </button>
                  )}
                  {partTokens.code && (
                    <button
                      type="button"
                      className="dim-mini-btn"
                      onClick={() => {
                        setCalCode(partTokens.code!);
                        updateCallout(selectedCallout.id, { code: partTokens.code });
                      }}
                    >
                      +{t('bom.code')} {partTokens.code}
                    </button>
                  )}
                </div>
              )}
            </div>
          )}

          {/* 场景视图上下文与操作提示 */}
          <div className="callout-context-bar">
            <span className="explode-hint">{calloutHintText()}</span>
            <div className="spacer" />
            {activeBookmark && (
              <span className="badge subtle" title={t('callout.viewScopedTip')}>
                {activeBookmark.name}
              </span>
            )}
            <button type="button" className="btn ghost sm" onClick={() => saveBookmark()} title={t('bookmark.saveTip')}>
              <BookmarkPlus size={13} />
              <span>{t('explode.saveSceneView')}</span>
            </button>
          </div>

          {viewCallouts.length > 0 && (
            <>
              <div className="measure-list dim-list">
                {[...viewCallouts].reverse().map((c) => {
                  const heading = [c.code, c.title].filter(Boolean).join(' · ') || '—';
                  return (
                    <div
                      key={c.id}
                      className={cls('measure-row dim-row', calloutSelectedId === c.id && 'selected', !c.visible && 'dim-row-hidden')}
                      onClick={() => selectCallout(c.id)}
                    >
                      <span className="measure-kind">
                        {c.kind === 'part' ? <Hash size={13} /> : c.kind === 'note' ? <StickyNote size={13} /> : <MessageSquarePlus size={13} />}
                      </span>
                      <span className="measure-value">{heading}</span>
                      {c.detail && <span className="measure-detail">{c.detail.replace(/\s+/g, ' ')}</span>}
                      <div className="dim-row-actions" onClick={(e) => e.stopPropagation()}>
                        <IconButton
                          label={t(c.visible ? 'tree.hide' : 'tree.show')}
                          onClick={() => updateCallout(c.id, { visible: !c.visible })}
                          tipSide="none"
                          className="sm"
                        >
                          {c.visible ? <Eye size={13} /> : <EyeOff size={13} />}
                        </IconButton>
                        <IconButton label={t('measure.delete')} onClick={() => removeCallout(c.id)} tipSide="none" className="sm">
                          <Trash size={13} />
                        </IconButton>
                      </div>
                    </div>
                  );
                })}
              </div>
              <div className="measure-foot">
                <span className="muted">{t('callout.count', { count: viewCallouts.length })}</span>
                <button type="button" className="btn ghost sm" onClick={clearActiveViewCallouts}>
                  <Trash size={13} />
                  {t('callout.clearView')}
                </button>
              </div>
            </>
          )}
        </>
      )}
    </div>
  );
}
