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
  Tag,
  X,
} from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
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
  toggleAutoLayerCallouts,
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
  const callouts = useStore((s) => s.callouts);
  const calloutsVisible = useStore((s) => s.calloutsVisible);
  const activeBookmarkId = useStore((s) => s.activeBookmarkId);
  const expanded = explode > 0.5;
  const isManual = mode === 'manual';

  const unit = model?.unit ?? 'unknown';
  const unitScale = scaleOf(unit) || 1;
  const unitSuffix = suffixOf(unit);

  const hasLayerLabels = useMemo(
    () =>
      calloutsVisible &&
      callouts.some((c) => {
        if (c.kind !== 'part' || !c.visible) return false;
        if (!c.viewId || c.viewId === '*' || !activeBookmarkId) return true;
        return c.viewId === activeBookmarkId;
      }),
    [callouts, calloutsVisible, activeBookmarkId],
  );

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

  const handleSmartReset = () => {
    if (manual.selectedMovedCount > 0) resetSelectedManualOffsets();
    else resetAllManualOffsets();
  };

  return (
    <div className="panel explode-panel">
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
        <button
          type="button"
          className={cls('toggle-chip', hasLayerLabels && 'on')}
          aria-pressed={hasLayerLabels}
          onClick={() => void toggleAutoLayerCallouts()}
          title={t('callout.autoCodeTip')}
        >
          <Tag size={12} />
          <span>{t('explode.layerLabels')}</span>
        </button>
        <IconButton label={t('common.close')} onClick={() => togglePanel('explode')} tipSide="none" className="sm">
          <X size={15} />
        </IconButton>
      </div>

      {!isManual ? (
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
            <IconButton
              label={t('explode.bakeToManual')}
              onClick={bakeAutoExplodeToManual}
              tipSide="top"
              className="sm"
            >
              <Sparkles size={14} />
            </IconButton>
          )}
        </div>
      ) : (
        <div className="manual-explode-row">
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

          {selections.length > 0 ? (
            <>
              <span className="badge">{selections.length}</span>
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
              <IconButton
                label={t('explode.selectSameGroup')}
                onClick={() => void selectSameGroupParts()}
                tipSide="top"
                className="sm"
              >
                <Layers size={14} />
              </IconButton>
              <IconButton
                label={t('explode.goCallout')}
                onClick={() => openCalloutPanel('point')}
                tipSide="top"
                className="sm"
              >
                <MessageSquarePlus size={14} />
              </IconButton>
            </>
          ) : (
            <span className="manual-inline-hint">
              {t(manual.tool === 'box' ? 'explode.manualBoxShort' : 'explode.manualSelectShort')}
            </span>
          )}

          <div className="spacer" />

          <IconButton
            label={t('explode.trails')}
            active={manual.trails}
            onClick={() => setManualExplodeTrails(!manual.trails)}
            tipSide="top"
            className="sm"
          >
            <GitCommitHorizontal size={14} />
          </IconButton>

          {(manual.movedCount > 0 || selections.length > 0) && (
            <IconButton
              label={t('explode.saveSceneView')}
              onClick={() => saveBookmark()}
              tipSide="top"
              className="sm"
            >
              <BookmarkPlus size={14} />
            </IconButton>
          )}

          {manual.movedCount > 0 && (
            <IconButton
              label={t(manual.selectedMovedCount > 0 ? 'explode.resetSelected' : 'explode.resetAll')}
              onClick={handleSmartReset}
              tipSide="top"
              className="sm"
            >
              <RotateCcw size={14} />
            </IconButton>
          )}
        </div>
      )}
    </div>
  );
}
