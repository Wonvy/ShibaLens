import { useEffect, useMemo, useState } from 'react';
import { resolveAssemblyStepName } from '../actions';
import { useStore, useT } from '../store';
import { cls } from './ui';

/**
 * 视口中的装配动画文本浮层：实时展示当前插入零件或分组的名称、说明与进度（支持底部/顶部卡片与 3D 跟随引线标注）。
 */
export function AssemblyOverlay({ dockVisible = false }: { dockVisible?: boolean }) {
  const t = useT();
  const model = useStore((s) => s.model);
  const state = useStore((s) => s.assemblyState);
  const steps = useStore((s) => s.assemblySteps);
  const settings = useStore((s) => s.assemblySettings);
  const anchor = useStore((s) => s.assemblyAnchor);
  const [vp, setVp] = useState(() => ({
    w: typeof window !== 'undefined' ? window.innerWidth : 1280,
    h: typeof window !== 'undefined' ? window.innerHeight : 800,
  }));

  useEffect(() => {
    const onResize = () => setVp({ w: window.innerWidth, h: window.innerHeight });
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  const enabledSteps = useMemo(() => steps.filter((s) => s.enabled && s.parts.length > 0), [steps]);
  const activeStep = useMemo(() => {
    if (state.stepIndex < 0 || state.stepIndex >= enabledSteps.length) return null;
    return enabledSteps[state.stepIndex] ?? null;
  }, [enabledSteps, state.stepIndex]);

  if (!model || model.flat || !state.active || !settings.showText) return null;
  if (!state.completed && !activeStep) return null;

  const badge = state.completed
    ? `${state.totalSteps} / ${state.totalSteps}`
    : `${state.stepIndex + 1} / ${state.totalSteps}`;
  const groupCount = !state.completed && activeStep && activeStep.parts.length > 1 ? activeStep.parts.length : 0;
  const title = state.completed
    ? `${model.name} · ${t('anim.completed')}`
    : resolveAssemblyStepName(activeStep!, t);
  const description = state.completed
    ? t('anim.completedSummary', { count: state.totalParts || state.totalSteps })
    : activeStep!.description.trim();

  const useCallout = settings.textStyle === 'callout' && !state.completed && !!anchor?.visible;

  if (useCallout && anchor) {
    const ax = Math.round(anchor.x * vp.w);
    const ay = Math.round(anchor.y * vp.h);
    const cardW = Math.min(300, Math.max(200, vp.w - 40));
    const estH = description ? 78 : 48;
    const padX = 24;
    const padTop = 74;
    const padBottom = 68;
    const preferRight = ax < vp.w * 0.55;
    const preferUp = ay > vp.h * 0.38;

    let cardX = preferRight ? ax + 34 : ax - 34 - cardW;
    let cardY = preferUp ? ay - 28 - estH : ay + 28;
    cardX = Math.max(padX, Math.min(vp.w - cardW - padX, cardX));
    cardY = Math.max(padTop, Math.min(vp.h - estH - padBottom, cardY));

    const attachX = ax < cardX ? cardX : ax > cardX + cardW ? cardX + cardW : cardX + cardW / 2;
    const attachY = Math.max(cardY + 14, Math.min(cardY + estH - 14, ay));
    const elbowX = ax + (attachX - ax) * 0.45;

    return (
      <div className="assembly-callout-layer" aria-live="polite">
        <svg className="assembly-callout-svg" width={vp.w} height={vp.h}>
          <polyline
            className="assembly-callout-line"
            points={`${ax},${ay} ${elbowX},${attachY} ${attachX},${attachY}`}
          />
          <circle className="assembly-callout-dot" cx={ax} cy={ay} r={4.5} />
        </svg>
        <div
          className="panel assembly-caption is-callout"
          style={{ left: cardX, top: cardY, maxWidth: cardW }}
        >
          <div className="assembly-caption-head">
            <span className="assembly-caption-badge">{badge}</span>
            <b className="assembly-caption-title">{title}</b>
            {groupCount > 1 && <span className="assembly-caption-count">×{groupCount}</span>}
          </div>
          {description && <p className="assembly-caption-desc">{description}</p>}
          <div className="assembly-caption-bar">
            <div style={{ width: `${Math.round(state.progress * 100)}%` }} />
          </div>
        </div>
      </div>
    );
  }

  return (
    <div
      className={cls(
        'panel assembly-caption',
        settings.textStyle === 'top' ? 'pos-top' : 'pos-bottom',
        dockVisible && settings.textStyle !== 'top' && 'above-dock',
        state.completed && 'is-completed',
      )}
      aria-live="polite"
    >
      <div className="assembly-caption-head">
        <span className="assembly-caption-badge">{badge}</span>
        <b className="assembly-caption-title">{title}</b>
        {groupCount > 1 && <span className="assembly-caption-count">×{groupCount}</span>}
      </div>
      {description && <p className="assembly-caption-desc">{description}</p>}
      <div className="assembly-caption-bar">
        <div style={{ width: `${Math.round(state.progress * 100)}%` }} />
      </div>
    </div>
  );
}
