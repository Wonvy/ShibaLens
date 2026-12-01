import { ArrowLeftRight, Eye, EyeOff, RotateCcw, Scissors, X } from 'lucide-react';
import type { ClipAxis } from '@shibalens/core';
import { resetClip, setClip, togglePanel } from '../actions';
import { useStore, useT } from '../store';
import { cls, IconButton, Segmented } from './ui';

const AXES: ClipAxis[] = ['x', 'y', 'z'];

export function ClipPanel() {
  const t = useT();
  const clip = useStore((s) => s.clip);

  return (
    <div className="panel explode-panel clip-panel">
      <div className="explode-head">
        <Scissors size={16} />
        <b>{t('clip.title')}</b>
        <div className="spacer" />
        <Segmented
          size="sm"
          tipSide="top"
          value={clip.axis}
          onChange={(axis) => setClip({ axis, enabled: true })}
          options={AXES.map((a) => ({ value: a, label: a.toUpperCase(), text: a.toUpperCase() }))}
        />
        <button
          type="button"
          className={cls('toggle-chip', clip.flip && 'on')}
          onClick={() => setClip({ flip: !clip.flip, enabled: true })}
          title={t('clip.flip')}
        >
          <ArrowLeftRight size={13} />
          <span>{t('clip.flip')}</span>
        </button>
        <button
          type="button"
          className={cls('toggle-chip', clip.showPlane && 'on')}
          onClick={() => setClip({ showPlane: !clip.showPlane })}
          title={t('clip.showPlane')}
        >
          {clip.showPlane ? <Eye size={13} /> : <EyeOff size={13} />}
          <span>{t('clip.showPlane')}</span>
        </button>
        <IconButton label={t('common.close')} onClick={() => togglePanel('clip')} tipSide="none" className="sm">
          <X size={15} />
        </IconButton>
      </div>
      <div className="explode-row">
        <button type="button" className={cls('btn sm', clip.enabled ? 'primary' : 'ghost')} onClick={() => setClip({ enabled: !clip.enabled })}>
          <span>{clip.enabled ? t('clip.enabled') : t('clip.disabled')}</span>
        </button>
        <input
          className="slider"
          type="range"
          min={0}
          max={1000}
          value={Math.round(clip.position * 1000)}
          aria-label={t('clip.position')}
          onChange={(e) => setClip({ position: Number(e.target.value) / 1000, enabled: true })}
          style={{ ['--fill' as string]: `${clip.position * 100}%` }}
        />
        <span className="explode-value">{Math.round(clip.position * 100)}%</span>
        <IconButton label={t('clip.reset')} onClick={resetClip} tipSide="top" className="sm">
          <RotateCcw size={14} />
        </IconButton>
      </div>
    </div>
  );
}
