import { Film, Pause, Play, Repeat, RotateCcw } from 'lucide-react';
import {
  seekModelAnimation,
  selectModelAnimation,
  setModelAnimationLoop,
  setModelAnimationSpeed,
  stopModelAnimation,
  toggleModelAnimationPlay,
} from '../actions';
import { useStore, useT } from '../store';
import { cls, IconButton } from './ui';

const SPEEDS = [0.25, 0.5, 1, 1.5, 2] as const;

function fmtSec(sec: number): string {
  const s = Math.max(0, sec);
  const m = Math.floor(s / 60);
  const rem = s - m * 60;
  return m > 0 ? `${m}:${rem.toFixed(1).padStart(4, '0')}` : `${rem.toFixed(1)}s`;
}

/** 底部浮动播放条：控制 glTF / FBX / Collada 模型自带的骨骼与关键帧动画 */
export function ModelAnimBar() {
  const t = useT();
  const state = useStore((s) => s.modelAnim);

  if (!state.clips.length) return null;

  const pct = Math.round(state.progress * 1000);
  const fillPct = `${(state.progress * 100).toFixed(1)}%`;

  return (
    <div className="panel explode-panel model-anim-bar">
      <div className="explode-head">
        <Film size={15} />
        <b>{t('modelAnim.tabModel')}</b>
        {state.clips.length > 1 ? (
          <select
            className="model-anim-select"
            value={state.clipIndex}
            onChange={(e) => selectModelAnimation(Number(e.target.value), state.playing)}
            aria-label={t('modelAnim.clipsTitle')}
          >
            {state.clips.map((c) => (
              <option key={c.index} value={c.index}>
                {c.name} ({fmtSec(c.duration)})
              </option>
            ))}
          </select>
        ) : (
          <span className="muted model-anim-name">{state.clips[0]?.name}</span>
        )}
        <div className="spacer" />
        <div className="dim-unit-group" role="group" aria-label={t('modelAnim.speed')}>
          {SPEEDS.map((sp) => (
            <button
              key={sp}
              type="button"
              className={cls('dim-mini-btn', Math.abs(state.speed - sp) < 0.01 && 'on')}
              onClick={() => setModelAnimationSpeed(sp)}
            >
              {sp}×
            </button>
          ))}
        </div>
        <button
          type="button"
          className={cls('toggle-chip', state.loop && 'on')}
          aria-pressed={state.loop}
          onClick={() => setModelAnimationLoop(!state.loop)}
          title={t('modelAnim.loop')}
        >
          <Repeat size={13} />
        </button>
      </div>
      <div className="explode-row">
        <button
          type="button"
          className="btn primary sm"
          onClick={toggleModelAnimationPlay}
          title={t(state.playing ? 'modelAnim.pause' : 'modelAnim.play')}
        >
          {state.playing ? <Pause size={14} /> : <Play size={14} />}
          <span>{t(state.playing ? 'modelAnim.pause' : 'modelAnim.play')}</span>
        </button>
        <IconButton label={t('modelAnim.stop')} onClick={stopModelAnimation} tipSide="top" className="sm">
          <RotateCcw size={14} />
        </IconButton>
        <input
          className="slider"
          type="range"
          min={0}
          max={1000}
          value={pct}
          aria-label={t('modelAnim.tabModel')}
          onChange={(e) => seekModelAnimation(Number(e.target.value) / 1000, true)}
          style={{ ['--fill' as string]: fillPct }}
        />
        <span className="explode-value model-anim-time">
          {fmtSec(state.time)} / {fmtSec(state.duration)}
        </span>
      </div>
    </div>
  );
}
