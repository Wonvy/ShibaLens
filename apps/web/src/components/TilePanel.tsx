import { Layers2, Pause, Play, Tag, X } from 'lucide-react';
import { playTile, setPartsMode, setTileFactor, setTileLabelsVisible, setTileStack } from '../actions';
import { useStore, useT } from '../store';
import { PartsIcon } from './icons';
import { cls, IconButton } from './ui';

/** 底部控制条：装配状态 ↔ 零件平铺 */
export function TilePanel() {
  const t = useT();
  const tile = useStore((s) => s.tile);
  const stack = useStore((s) => s.tileStack);
  const labels = useStore((s) => s.tileLabels);
  const ready = useStore((s) => !!s.partsReport);
  const expanded = tile > 0.5;

  return (
    <div className="panel explode-panel tile-panel">
      <div className="explode-head">
        <PartsIcon />
        <b>{t('tile.title')}</b>
        <div className="spacer" />
        <button type="button" className={cls('toggle-chip', stack && 'on')} aria-pressed={stack} onClick={() => setTileStack(!stack)} title={t('tile.stackTip')}>
          <Layers2 size={14} />
          <span>{t('tile.stack')}</span>
        </button>
        <button type="button" className={cls('toggle-chip', labels && 'on')} aria-pressed={labels} onClick={() => setTileLabelsVisible(!labels)}>
          <Tag size={14} />
          <span>{t('tile.labels')}</span>
        </button>
        <IconButton label={t('common.close')} onClick={() => void setPartsMode(false)} tipSide="none" className="sm">
          <X size={15} />
        </IconButton>
      </div>
      <div className="explode-row">
        <button type="button" className="btn primary sm" disabled={!ready} onClick={() => playTile(!expanded)}>
          {expanded ? <Pause size={14} /> : <Play size={14} />}
          <span>{expanded ? t('tile.collapse') : t('tile.play')}</span>
        </button>
        <input
          className="slider"
          type="range"
          min={0}
          max={1000}
          disabled={!ready}
          value={Math.round(tile * 1000)}
          aria-label={t('tile.progress')}
          onChange={(e) => setTileFactor(Number(e.target.value) / 1000)}
          style={{ ['--fill' as string]: `${tile * 100}%` }}
        />
        <span className="explode-value">{Math.round(tile * 100)}%</span>
      </div>
    </div>
  );
}
