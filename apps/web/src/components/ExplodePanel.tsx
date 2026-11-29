import { Pause, Play, X } from 'lucide-react';
import type { ExplodeMode } from '@shibalens/core';
import { setExplode, setExplodeMode, togglePanel } from '../actions';
import { useStore, useT } from '../store';
import { ExplodeIcon } from './icons';
import { IconButton, Segmented } from './ui';

const MODES: ExplodeMode[] = ['hierarchical', 'radial', 'axisX', 'axisY', 'axisZ'];

export function ExplodePanel() {
  const t = useT();
  const explode = useStore((s) => s.explode);
  const mode = useStore((s) => s.explodeMode);
  const expanded = explode > 0.5;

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
        <IconButton label={t('common.close')} onClick={() => togglePanel('explode')} tipSide="none" className="sm">
          <X size={15} />
        </IconButton>
      </div>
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
      </div>
      {mode === 'hierarchical' && <div className="explode-hint">{t('explode.hint')}</div>}
    </div>
  );
}
