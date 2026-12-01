import { useState } from 'react';
import {
  cadCommitText,
  cadSubmitCommand,
  runCadCommand,
  setCadNudgeStep,
  toggleCadGrid,
  toggleCadOrtho,
  toggleCadSnap,
} from '../../cad/cadActions';
import { matchCommands } from '../../cad/commands';
import { setState, useStore, useT } from '../../store';
import { cls } from '../ui';

export function CadHudBar() {
  const t = useT();
  const lang = useStore((s) => s.lang);
  const sessionMode = useStore((s) => s.cadSessionMode);
  const isNestMode = sessionMode === 'nest';
  const selectedCount = useStore((s) => s.cadSelectedIds.length);
  const workMode = useStore((s) => s.cadWorkMode);
  const cmdBuffer = useStore((s) => s.cadCmdBuffer);
  const lastCommand = useStore((s) => s.cadLastCommand);
  const measureResult = useStore((s) => s.cadMeasureResult);
  const cursor = useStore((s) => s.cadCursor);
  const snap = useStore((s) => s.cadSnapEnabled);
  const ortho = useStore((s) => s.cadOrtho);
  const grid = useStore((s) => s.cadGridVisible);
  const nudge = useStore((s) => s.cadNudgeStep);
  const activeLayer = useStore((s) => s.cadActiveLayer);
  const textPrompt = useStore((s) => s.cadTextPrompt);
  const unit = useStore((s) => s.model?.unit ?? 'mm');

  const [cmd, setCmd] = useState('');
  const [textVal, setTextVal] = useState('');
  const [textH, setTextH] = useState(5);
  const matches = cmdBuffer ? matchCommands(cmdBuffer, 5) : [];

  return (
    <>
      {!isNestMode && (cmdBuffer || (workMode === 'cad' && lastCommand)) && (
        <div className="panel cad-cmd-capsule">
          {cmdBuffer ? (
            <>
              <div className="cad-cmd-typed">
                <span className="muted">CMD:</span> <b>{cmdBuffer}</b>
              </div>
              {matches.length > 0 && (
                <div className="cad-cmd-suggest">
                  {matches.map((m) => (
                    <button key={m.alias} type="button" className="cad-chip" onClick={() => runCadCommand(m.alias)}>
                      <b>{m.alias}</b> {lang.startsWith('zh') ? m.labelZh : m.labelEn}
                    </button>
                  ))}
                </div>
              )}
            </>
          ) : (
            <span className="muted cad-cmd-repeat">
              {t('cad.hud.lastCmd', { cmd: lastCommand ?? '' })}
            </span>
          )}
        </div>
      )}

      {measureResult && (
        <div className="panel cad-measure-capsule">
          <b>D = {measureResult.dist.toFixed(3)} {unit}</b>
          <span className="muted">ΔX {measureResult.dx.toFixed(2)}</span>
          <span className="muted">ΔY {measureResult.dy.toFixed(2)}</span>
          <span className="muted">∠ {measureResult.angleDeg.toFixed(1)}°</span>
        </div>
      )}

      <div className="panel status-bar cad-hud">
        <span className="cad-coords">
          X: {cursor ? cursor[0].toFixed(2) : '0.00'} &nbsp; Y: {cursor ? cursor[1].toFixed(2) : '0.00'} {unit !== 'unknown' ? unit : ''}
        </span>
        <span className="dot" />
        <span className="muted cad-hud-layer" title={activeLayer}>
          {activeLayer}
        </span>
        {isNestMode && selectedCount > 0 && (
          <>
            <span className="dot" />
            <span className="muted">{t('cad.hud.selectedCount', { count: selectedCount })}</span>
          </>
        )}
        {!isNestMode && (
          <>
            <span className="dot" />
            <form
              className="cad-cmd-form"
              onSubmit={(e) => {
                e.preventDefault();
                if (cadSubmitCommand(cmd)) setCmd('');
              }}
            >
              <input
                value={cmd}
                onChange={(e) => setCmd(e.target.value)}
                placeholder={t('cad.hud.cmdPlaceholder')}
                spellCheck={false}
              />
            </form>
          </>
        )}
        <span className="dot" />
        <button type="button" className={cls('status-toggle', snap && 'active')} onClick={toggleCadSnap} title="F3">
          OSNAP
        </button>
        <button type="button" className={cls('status-toggle', ortho && 'active')} onClick={toggleCadOrtho} title="F8">
          {t('cad.hud.ortho')}
        </button>
        <button type="button" className={cls('status-toggle', grid && 'active')} onClick={toggleCadGrid} title="F7">
          {t('cad.hud.grid')}
        </button>
        <span className="dot" />
        <label className="cad-hud-nudge">
          <span>{t('cad.hud.step')}:</span>
          <select value={nudge} onChange={(e) => setCadNudgeStep(Number(e.target.value))}>
            <option value={0.1}>0.1</option>
            <option value={0.5}>0.5</option>
            <option value={1}>1</option>
            <option value={5}>5</option>
            <option value={10}>10</option>
          </select>
        </label>
      </div>

      {!isNestMode && textPrompt && (
        <div className="overlay" onClick={() => setState({ cadTextPrompt: null })}>
          <form
            className="panel cad-text-modal"
            onClick={(e) => e.stopPropagation()}
            onSubmit={(e) => {
              e.preventDefault();
              cadCommitText(textVal, textH);
              setTextVal('');
            }}
          >
            <b>{t('cad.text.title')}</b>
            <input
              autoFocus
              value={textVal}
              onChange={(e) => setTextVal(e.target.value)}
              placeholder={t('cad.text.placeholder')}
            />
            <div className="cad-field-row">
              <label>{t('cad.props.textHeight')}</label>
              <input type="number" step="0.5" min="0.5" value={textH} onChange={(e) => setTextH(Number(e.target.value) || 5)} />
            </div>
            <div className="cad-btn-grid">
              <button type="button" className="btn ghost sm" onClick={() => setState({ cadTextPrompt: null })}>
                {t('common.cancel')}
              </button>
              <button type="submit" className="btn primary sm">
                {t('cad.text.insert')}
              </button>
            </div>
          </form>
        </div>
      )}
    </>
  );
}
