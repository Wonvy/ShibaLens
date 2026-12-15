import {
  Axis3d,
  Check,
  CircleDot,
  Eye,
  EyeOff,
  MoveDiagonal,
  Pencil,
  Radius,
  RotateCcw,
  SlidersHorizontal,
  Trash,
  X,
} from 'lucide-react';
import { useState } from 'react';
import type {
  DimensionArrow,
  DimensionDisplayUnit,
  DimensionItem,
  DimensionPreset,
  DimensionRole,
  DimensionTextPlacement,
  DimensionTool,
} from '@shibalens/core';
import {
  applyDimensionPreset,
  clearManualDimensions,
  removeDimension,
  resetAutoDimensionOffsets,
  selectDimension,
  setDimensionAuto,
  setDimensionStyle,
  setDimensionTool,
  setDimensionsVisible,
  togglePanel,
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

const COLOR_SWATCHES = ['#1a1f29', '#475569', '#ffffff', '#0d7cff', '#ea580c', '#dc2626', '#059669'] as const;

export function DimensionPanel() {
  const t = useT();
  const visible = useStore((s) => s.dimensionsVisible);
  const style = useStore((s) => s.dimensionStyle);
  const auto = useStore((s) => s.dimensionAuto);
  const tool = useStore((s) => s.dimensionTool);
  const items = useStore((s) => s.dimensions);
  const pending = useStore((s) => s.dimensionPending);
  const selectedId = useStore((s) => s.dimensionSelected);
  const selection = useStore((s) => s.selection);
  const model = useStore((s) => s.model);
  const unit = model?.unit ?? 'unknown';
  const lang = useStore((s) => s.lang);
  const isDrawing = !!model?.flat;

  const [styleOpen, setStyleOpen] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editLabel, setEditLabel] = useState('');
  const [editText, setEditText] = useState('');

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

  const hasCustomOffsets =
    Math.abs(auto.axisOffsets.x - 1) > 0.02 ||
    Math.abs(auto.axisOffsets.y - 1) > 0.02 ||
    Math.abs(auto.axisOffsets.z - 1) > 0.02;

  return (
    <div className="panel explode-panel dim-panel">
      {/* 顶行：标题、总显隐开关、手动标注工具、样式设置开关 */}
      <div className="explode-head">
        <DimensionIcon size={17} />
        <b>{t('dim.title')}</b>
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

      {/* 可折叠专业样式面板：预设、箭头、文字排布、颜色、小数位、线宽字号间距 */}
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

      {/* 选中自动长宽高时的快捷文案编辑条（双击胶囊或在画布上点击该尺寸线后点编辑） */}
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

      {/* 操作提示 */}
      <div className="explode-hint">
        {hintText()}
        {hasCustomOffsets && (
          <button type="button" className="dim-inline-reset" onClick={resetAutoDimensionOffsets}>
            <RotateCcw size={11} />
            {t('dim.resetOffsets')}
          </button>
        )}
      </div>

      {/* 手动尺寸列表 */}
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
    </div>
  );
}
