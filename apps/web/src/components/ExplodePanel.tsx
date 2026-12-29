import {
  BookmarkPlus,
  BoxSelect,
  GitCommitHorizontal,
  Layers,
  MessageSquarePlus,
  MousePointer,
  Pause,
  Play,
  RotateCcw,
  Sparkles,
  X,
} from 'lucide-react';
import { useEffect, useState } from 'react';
import type { ExplodeMode, ManualExplodeTool } from '@shibalens/core';
import {
  bakeAutoExplodeToManual,
  openCalloutPanel,
  resetAllManualOffsets,
  resetSelectedManualOffsets,
  saveBookmark,
  selectSameGroupParts,
  setExplode,
  setExplodeMode,
  setManualExplodeTool,
  setManualExplodeTrails,
  setSelectedManualOffsetDisplay,
  togglePanel,
} from '../actions';
import { scaleOf, suffixOf } from '../format';
import { useStore, useT } from '../store';
import { ExplodeIcon } from './icons';
import { cls, IconButton, Segmented } from './ui';

const MODES: ExplodeMode[] = ['hierarchical', 'radial', 'axisX', 'axisY', 'axisZ', 'manual'];

function roundDisp(v: number): string {
  const r = Math.round(v * 10) / 10;
  return Object.is(r, -0) ? '0' : String(r);
}

export function ExplodePanel() {
  const t = useT();
  const explode = useStore((s) => s.explode);
  const mode = useStore((s) => s.explodeMode);
  const manual = useStore((s) => s.manualExplode);
  const selections = useStore((s) => s.selections);
  const model = useStore((s) => s.model);
  const expanded = explode > 0.5;
  const isManual = mode === 'manual';

  const unit = model?.unit ?? 'unknown';
  const unitScale = scaleOf(unit) || 1;
  const unitSuffix = suffixOf(unit);

  const [draftX, setDraftX] = useState('0');
  const [draftY, setDraftY] = useState('0');
  const [draftZ, setDraftZ] = useState('0');

  useEffect(() => {
    const off = manual.selectionOffset;
    if (!off) {
      setDraftX('0');
      setDraftY('0');
      setDraftZ('0');
      return;
    }
    setDraftX(roundDisp(off[0] * unitScale));
    setDraftY(roundDisp(off[1] * unitScale));
    setDraftZ(roundDisp(off[2] * unitScale));
  }, [manual.selectionOffset?.[0], manual.selectionOffset?.[1], manual.selectionOffset?.[2], unitScale]);

  const commitOffsetInputs = () => {
    if (!selections.length) return;
    const x = Number(draftX);
    const y = Number(draftY);
    const z = Number(draftZ);
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) return;
    setSelectedManualOffsetDisplay([x, y, z]);
  };

  return (
    <div className={cls('panel explode-panel', isManual && 'explode-panel-manual')}>
      <div className="explode-head">
        <ExplodeIcon />
        <b>{t('explode.title')}</b>
        <div className="spacer" />
        <Segmented
          size="sm"
          tipSide="top"
          value={mode}
          onChange={setExplodeMode}
          options={MODES.map((m) => ({
            value: m,
            label: t(`explode.${m}`),
            text: m.startsWith('axis') ? m.slice(4) : t(`explode.${m}`),
          }))}
        />
        <IconButton label={t('common.close')} onClick={() => togglePanel('explode')} tipSide="none" className="sm">
          <X size={15} />
        </IconButton>
      </div>

      {!isManual ? (
        <>
          <div className="explode-row">
            <button type="button" className="btn primary sm" onClick={() => setExplode(expanded ? 0 : 1, true)}>
              {expanded ? <Pause size={14} /> : <Play size={14} />}
              <span>{expanded ? t('explode.collapse') : t('explode.play')}</span>
            </button>
            <input
              className="slider"
              type="range"
              min={0}
              max={1000}
              value={Math.round(explode * 1000)}
              aria-label={t('explode.distance')}
              onChange={(e) => setExplode(Number(e.target.value) / 1000)}
              style={{ ['--fill' as string]: `${explode * 100}%` }}
            />
            <span className="explode-value">{Math.round(explode * 100)}%</span>
            {explode > 0.01 && (
              <button
                type="button"
                className="btn ghost sm"
                onClick={bakeAutoExplodeToManual}
                title={t('explode.bakeToManualTip')}
              >
                <Sparkles size={13} />
                <span>{t('explode.bakeToManual')}</span>
              </button>
            )}
          </div>
          {mode === 'hierarchical' && <div className="explode-hint">{t('explode.hint')}</div>}
        </>
      ) : (
        <div className="manual-explode-body">
          <div className="manual-explode-toolbar">
            <Segmented<ManualExplodeTool>
              size="sm"
              tipSide="top"
              value={manual.tool}
              onChange={setManualExplodeTool}
              options={[
                {
                  value: 'select',
                  label: t('explode.toolSelectTip'),
                  icon: <MousePointer size={13} />,
                  text: t('explode.toolSelect'),
                },
                {
                  value: 'box',
                  label: t('explode.toolBoxTip'),
                  icon: <BoxSelect size={13} />,
                  text: t('explode.toolBox'),
                },
              ]}
            />

            <button
              type="button"
              className="toggle-chip"
              disabled={selections.length === 0}
              onClick={() => void selectSameGroupParts()}
              title={t('explode.selectSameGroupTip')}
            >
              <Layers size={13} />
              <span>{t('explode.selectSameGroup')}</span>
            </button>

            <button
              type="button"
              className={cls('toggle-chip', manual.trails && 'on')}
              aria-pressed={manual.trails}
              onClick={() => setManualExplodeTrails(!manual.trails)}
              title={t('explode.trailsTip')}
            >
              <GitCommitHorizontal size={13} />
              <span>{t('explode.trails')}</span>
            </button>

            <div className="spacer" />

            <button
              type="button"
              className="btn ghost sm"
              disabled={manual.selectedMovedCount === 0}
              onClick={resetSelectedManualOffsets}
              title={t('explode.resetSelectedTip')}
            >
              <RotateCcw size={13} />
              <span>{t('explode.resetSelected')}</span>
            </button>
            <button
              type="button"
              className="btn ghost sm"
              disabled={manual.movedCount === 0}
              onClick={resetAllManualOffsets}
            >
              <span>{t('explode.resetAll')}</span>
            </button>
          </div>

          {selections.length > 0 ? (
            <div className="manual-explode-xyz-row">
              <span className="badge">{t('explode.selectedCount', { count: selections.length })}</span>
              <div className="manual-xyz-inputs">
                <label className="manual-axis-field axis-x">
                  <b>X</b>
                  <input
                    className="text-input manual-num-input"
                    type="number"
                    step="any"
                    value={draftX}
                    onChange={(e) => setDraftX(e.target.value)}
                    onBlur={commitOffsetInputs}
                    onKeyDown={(e) => e.key === 'Enter' && commitOffsetInputs()}
                  />
                </label>
                <label className="manual-axis-field axis-y">
                  <b>Y</b>
                  <input
                    className="text-input manual-num-input"
                    type="number"
                    step="any"
                    value={draftY}
                    onChange={(e) => setDraftY(e.target.value)}
                    onBlur={commitOffsetInputs}
                    onKeyDown={(e) => e.key === 'Enter' && commitOffsetInputs()}
                  />
                </label>
                <label className="manual-axis-field axis-z">
                  <b>Z</b>
                  <input
                    className="text-input manual-num-input"
                    type="number"
                    step="any"
                    value={draftZ}
                    onChange={(e) => setDraftZ(e.target.value)}
                    onBlur={commitOffsetInputs}
                    onKeyDown={(e) => e.key === 'Enter' && commitOffsetInputs()}
                  />
                </label>
                {unitSuffix && <span className="muted manual-unit">{unitSuffix}</span>}
              </div>
              <div className="spacer" />
              <button
                type="button"
                className="btn ghost sm"
                onClick={() => openCalloutPanel('point')}
                title={t('explode.goCalloutTip')}
              >
                <MessageSquarePlus size={13} />
                <span>{t('explode.goCallout')}</span>
              </button>
              <button
                type="button"
                className="btn ghost sm"
                onClick={() => saveBookmark()}
                title={t('bookmark.saveTip')}
              >
                <BookmarkPlus size={13} />
                <span>{t('explode.saveSceneView')}</span>
              </button>
            </div>
          ) : (
            <div className="manual-explode-foot">
              <span className="explode-hint">{t(manual.tool === 'box' ? 'explode.manualBoxHint' : 'explode.manualSelectHint')}</span>
              {manual.movedCount > 0 && (
                <div className="manual-foot-actions">
                  <span className="muted">{t('explode.movedSummary', { count: manual.movedCount })}</span>
                  <button type="button" className="btn ghost sm" onClick={() => openCalloutPanel('point')}>
                    <MessageSquarePlus size={13} />
                    <span>{t('explode.goCallout')}</span>
                  </button>
                  <button type="button" className="btn ghost sm" onClick={() => saveBookmark()}>
                    <BookmarkPlus size={13} />
                    <span>{t('explode.saveSceneView')}</span>
                  </button>
                </div>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
