import {
  Download,
  Gauge,
  GripVertical,
  Pause,
  Play,
  Repeat,
  SkipBack,
  SkipForward,
  SlidersHorizontal,
  Square,
  Type,
  X,
} from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import {
  clampAssemblySpeed,
  MAX_ASSEMBLY_SPEED,
  MIN_ASSEMBLY_SPEED,
  type AssemblyInsertMode,
  type AssemblyRotationAxis,
} from '@shibalens/core';
import {
  cancelAssemblyExport,
  exportAssemblyAnimation,
  seekAssembly,
  setAssemblySettings,
  setLeftTab,
  stepAssembly,
  stopAssembly,
  toggleAssemblyPlay,
} from '../actions';
import { webmExportSupported, type AnimationExportFormat } from '../export/animationExport';
import type { AssemblyTextStyle } from '../export/assemblyOverlay';
import { useStore, useT } from '../store';
import { cls, IconButton, Segmented, SliderField, Toggle } from './ui';

type OpenPopover = 'speed' | 'settings' | 'export' | null;

const SPEED_PRESETS = [0.25, 0.5, 0.75, 1, 1.5, 2, 3, 4] as const;

function formatSec(sec: number): string {
  return `${sec.toFixed(1)}s`;
}

function formatSpeed(speed: number): string {
  return `${Number(speed.toFixed(2))}×`;
}

/**
 * 独立的装配动画浮动播放条：默认居中位于视口下方，支持拖拽调整位置（双击拖拽柄复位），
 * 内置上一步 / 下一步 / 播放 / 停止 / 循环 / 时间轴，以及「参数」和「导出」弹出菜单。
 */
export function AssemblyPlaybackBar() {
  const t = useT();
  const steps = useStore((s) => s.assemblySteps);
  const state = useStore((s) => s.assemblyState);
  const settings = useStore((s) => s.assemblySettings);
  const exporting = useStore((s) => s.assemblyExporting);

  const dockRef = useRef<HTMLDivElement>(null);
  const [offset, setOffset] = useState({ x: 0, y: 0 });
  const [dragging, setDragging] = useState(false);
  const [popover, setPopover] = useState<OpenPopover>(null);
  const [openDownward, setOpenDownward] = useState(false);

  const canWebm = useMemo(() => webmExportSupported(), []);
  const enabledCount = useMemo(() => steps.filter((s) => s.enabled && s.parts.length > 0).length, [steps]);
  const effectiveFormat: AnimationExportFormat =
    settings.exportFormat === 'webm' && !canWebm ? 'gif' : settings.exportFormat;

  // 窗口缩放时自动把浮动条限制在视口安全范围内
  useEffect(() => {
    const clampToViewport = () => {
      const el = dockRef.current;
      if (!el) return;
      const rect = el.getBoundingClientRect();
      const pad = 8;
      let dx = 0;
      let dy = 0;
      if (rect.left < pad) dx = pad - rect.left;
      else if (rect.right > window.innerWidth - pad) dx = window.innerWidth - pad - rect.right;
      if (rect.top < pad) dy = pad - rect.top;
      else if (rect.bottom > window.innerHeight - pad) dy = window.innerHeight - pad - rect.bottom;
      if (dx !== 0 || dy !== 0) {
        setOffset((prev) => ({ x: Math.round(prev.x + dx), y: Math.round(prev.y + dy) }));
      }
    };
    window.addEventListener('resize', clampToViewport);
    return () => window.removeEventListener('resize', clampToViewport);
  }, []);

  // 点击浮动条外部或按 Esc 关闭弹出菜单
  useEffect(() => {
    if (!popover) return;
    const onPointerDown = (e: PointerEvent) => {
      if (!dockRef.current?.contains(e.target as Node)) setPopover(null);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setPopover(null);
    };
    window.addEventListener('pointerdown', onPointerDown, true);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('pointerdown', onPointerDown, true);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [popover]);

  if (steps.length === 0) return null;

  const togglePopover = (kind: Exclude<OpenPopover, null>) => {
    setPopover((cur) => {
      if (cur === kind) return null;
      const rect = dockRef.current?.getBoundingClientRect();
      setOpenDownward(!!rect && rect.top < window.innerHeight * 0.46);
      return kind;
    });
  };

  const onDragStart = (e: React.PointerEvent<HTMLElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    const handle = e.currentTarget;
    const el = dockRef.current;
    if (!el) return;
    handle.setPointerCapture(e.pointerId);
    const startX = e.clientX;
    const startY = e.clientY;
    const originX = offset.x;
    const originY = offset.y;
    const baseRect = el.getBoundingClientRect();
    const pad = 8;
    const minDx = pad - baseRect.left;
    const maxDx = window.innerWidth - pad - baseRect.right;
    const minDy = pad - baseRect.top;
    const maxDy = window.innerHeight - pad - baseRect.bottom;

    setDragging(true);
    setPopover(null);
    document.body.style.userSelect = 'none';

    const onMove = (ev: PointerEvent) => {
      const dx = Math.max(minDx, Math.min(maxDx, ev.clientX - startX));
      const dy = Math.max(minDy, Math.min(maxDy, ev.clientY - startY));
      setOffset({ x: Math.round(originX + dx), y: Math.round(originY + dy) });
    };
    const onEnd = () => {
      handle.removeEventListener('pointermove', onMove);
      handle.removeEventListener('pointerup', onEnd);
      handle.removeEventListener('pointercancel', onEnd);
      setDragging(false);
      document.body.style.userSelect = '';
    };
    handle.addEventListener('pointermove', onMove);
    handle.addEventListener('pointerup', onEnd);
    handle.addEventListener('pointercancel', onEnd);
  };

  const activeSummary = state.active
    ? state.completed
      ? t('anim.completed')
      : `${state.stepIndex + 1} / ${state.totalSteps}`
    : `0 / ${enabledCount}`;

  const rotationSummary = settings.rotate ? `${settings.rotationAxis.toUpperCase()} ${settings.rotationDegrees}°` : '0°';
  const speed = clampAssemblySpeed(settings.playbackSpeed);
  const effectiveTime = state.time / speed;
  const effectiveDuration = state.duration / speed;

  const handleCloseDock = () => {
    setPopover(null);
    if (state.active) stopAssembly();
    setLeftTab('tree');
  };

  return (
    <div
      ref={dockRef}
      className={cls('panel assembly-dock', dragging && 'is-dragging')}
      style={{ transform: `translate(calc(-50% + ${offset.x}px), ${offset.y}px)` }}
    >
      {/* 弹出菜单：播放速度（快捷倍速 + 精细滑块） */}
      {popover === 'speed' && (
        <div
          className={cls('panel anim-popover anim-speed-popover', openDownward ? 'dir-down' : 'dir-up')}
          role="dialog"
          aria-label={t('anim.speed')}
        >
          <div className="anim-pop-head">
            <Gauge size={13} />
            <b>{t('anim.speed')}</b>
            <span className="anim-speed-current">{formatSpeed(speed)}</span>
            <div className="spacer" />
            {speed !== 1 && (
              <button
                type="button"
                className="btn ghost sm anim-speed-reset"
                onClick={() => setAssemblySettings({ playbackSpeed: 1 })}
              >
                {t('anim.speedReset')}
              </button>
            )}
            <IconButton label={t('common.close')} onClick={() => setPopover(null)} tipSide="none" className="sm">
              <X size={14} />
            </IconButton>
          </div>
          <div className="anim-pop-body">
            <div className="anim-speed-grid">
              {SPEED_PRESETS.map((preset) => (
                <button
                  key={preset}
                  type="button"
                  className={cls('anim-speed-pill', Math.abs(speed - preset) < 0.005 && 'active')}
                  onClick={() => setAssemblySettings({ playbackSpeed: preset })}
                >
                  {formatSpeed(preset)}
                </button>
              ))}
            </div>
            <SliderField
              label={t('anim.speedFine')}
              value={speed}
              min={MIN_ASSEMBLY_SPEED}
              max={MAX_ASSEMBLY_SPEED}
              step={0.05}
              format={formatSpeed}
              onChange={(playbackSpeed) => setAssemblySettings({ playbackSpeed })}
            />
            <div className="anim-speed-hint">
              {t('anim.speedHint', { duration: formatSec(effectiveDuration) })}
            </div>
          </div>
        </div>
      )}

      {/* 弹出菜单：动画与旋转 / 文本显示参数 */}
      {popover === 'settings' && (
        <div className={cls('panel anim-popover', openDownward ? 'dir-down' : 'dir-up')} role="dialog">
          <div className="anim-pop-head">
            <SlidersHorizontal size={13} />
            <b>{t('anim.paramsTitle')}</b>
            <div className="spacer" />
            <IconButton label={t('common.close')} onClick={() => setPopover(null)} tipSide="none" className="sm">
              <X size={14} />
            </IconButton>
          </div>
          <div className="anim-pop-body">
            <div className="anim-row-ctrl">
              <span className="slider-label">{t('anim.insertMode')}</span>
              <Segmented<AssemblyInsertMode>
                size="sm"
                value={settings.insertMode}
                onChange={(insertMode) => setAssemblySettings({ insertMode })}
                options={[
                  { value: 'radial', label: t('anim.insertRadial') },
                  { value: 'top', label: t('anim.insertTop') },
                  { value: 'front', label: t('anim.insertFront') },
                  { value: 'scale', label: t('anim.insertScale') },
                ]}
              />
            </div>
            {settings.insertMode !== 'scale' && (
              <SliderField
                label={t('anim.insertDistance')}
                value={settings.insertDistance}
                min={0.2}
                max={2}
                step={0.1}
                format={(v) => `${v.toFixed(1)}×`}
                onChange={(insertDistance) => setAssemblySettings({ insertDistance })}
              />
            )}
            <SliderField
              label={t('anim.stepDuration')}
              value={settings.stepDuration}
              min={0.2}
              max={2.5}
              step={0.1}
              format={(v) => `${v.toFixed(1)}s`}
              onChange={(stepDuration) => setAssemblySettings({ stepDuration })}
            />
            <SliderField
              label={t('anim.endHold')}
              value={settings.endHold}
              min={0}
              max={3}
              step={0.2}
              format={(v) => `${v.toFixed(1)}s`}
              onChange={(endHold) => setAssemblySettings({ endHold })}
            />
            <div className="anim-pop-sep" />
            <Toggle
              label={t('anim.rotate')}
              checked={settings.rotate}
              onChange={(rotate) => setAssemblySettings({ rotate })}
            />
            {settings.rotate && (
              <>
                <div className="anim-row-ctrl">
                  <span className="slider-label">{t('anim.rotationAxis')}</span>
                  <Segmented<AssemblyRotationAxis>
                    size="sm"
                    value={settings.rotationAxis}
                    onChange={(rotationAxis) => setAssemblySettings({ rotationAxis })}
                    options={[
                      { value: 'y', label: 'Y' },
                      { value: 'x', label: 'X' },
                      { value: 'z', label: 'Z' },
                    ]}
                  />
                </div>
                <SliderField
                  label={t('anim.rotationAngle')}
                  value={settings.rotationDegrees}
                  min={0}
                  max={720}
                  step={15}
                  format={(v) => `${Math.round(v)}°`}
                  onChange={(rotationDegrees) => setAssemblySettings({ rotationDegrees })}
                />
                <div className="anim-row-ctrl">
                  <span className="slider-label">{t('anim.rotationDir')}</span>
                  <Segmented<'cw' | 'ccw'>
                    size="sm"
                    value={settings.rotationDirection === 1 ? 'cw' : 'ccw'}
                    onChange={(dir) => setAssemblySettings({ rotationDirection: dir === 'cw' ? 1 : -1 })}
                    options={[
                      { value: 'cw', label: t('anim.dirCw') },
                      { value: 'ccw', label: t('anim.dirCcw') },
                    ]}
                  />
                </div>
              </>
            )}
            <div className="anim-pop-sep" />
            <div className="anim-pop-subhead">
              <Type size={12} />
              <span>{t('anim.textTitle')}</span>
            </div>
            <Toggle
              label={t('anim.showText')}
              checked={settings.showText}
              onChange={(showText) => setAssemblySettings({ showText })}
            />
            {settings.showText && (
              <div className="anim-row-ctrl">
                <span className="slider-label">{t('anim.textStyle')}</span>
                <Segmented<AssemblyTextStyle>
                  size="sm"
                  value={settings.textStyle}
                  onChange={(textStyle) => setAssemblySettings({ textStyle })}
                  options={[
                    { value: 'bottom', label: t('anim.textBottom') },
                    { value: 'top', label: t('anim.textTop') },
                    { value: 'callout', label: t('anim.textCallout') },
                  ]}
                />
              </div>
            )}
          </div>
        </div>
      )}

      {/* 弹出菜单：导出动画（GIF / WebM） */}
      {popover === 'export' && (
        <div className={cls('panel anim-popover align-end', openDownward ? 'dir-down' : 'dir-up')} role="dialog">
          <div className="anim-pop-head">
            <Download size={13} />
            <b>{t('anim.exportTitle')}</b>
            <div className="spacer" />
            <IconButton label={t('common.close')} onClick={() => setPopover(null)} tipSide="none" className="sm">
              <X size={14} />
            </IconButton>
          </div>
          <div className="anim-pop-body">
            {canWebm && (
              <div className="anim-row-ctrl">
                <span className="slider-label">{t('anim.exportFormat')}</span>
                <Segmented<AnimationExportFormat>
                  size="sm"
                  value={effectiveFormat}
                  onChange={(exportFormat) => setAssemblySettings({ exportFormat })}
                  options={[
                    { value: 'gif', label: 'GIF' },
                    { value: 'webm', label: 'WebM' },
                  ]}
                />
              </div>
            )}
            <div className="anim-row-ctrl">
              <span className="slider-label">{t('anim.exportWidth')}</span>
              <Segmented<string>
                size="sm"
                value={String(settings.exportWidth)}
                onChange={(v) => setAssemblySettings({ exportWidth: Number(v) })}
                options={['480', '640', '800', '1080'].map((w) => ({ value: w, label: w }))}
              />
            </div>
            <div className="anim-row-ctrl">
              <span className="slider-label">{t('anim.exportFps')}</span>
              <Segmented<string>
                size="sm"
                value={String(settings.exportFps)}
                onChange={(v) => setAssemblySettings({ exportFps: Number(v) })}
                options={['12', '15', '24'].map((f) => ({ value: f, label: `${f}` }))}
              />
            </div>
            <div className="anim-export-meta">
              <span>{t('anim.exportSummary', { duration: formatSec(effectiveDuration), speed: formatSpeed(speed) })}</span>
            </div>
            {exporting === null ? (
              <button
                type="button"
                className="btn primary anim-export-btn"
                disabled={enabledCount === 0}
                onClick={() => void exportAssemblyAnimation()}
              >
                <Download size={15} />
                <span>{effectiveFormat === 'webm' ? t('anim.exportWebm') : t('anim.exportGif')}</span>
              </button>
            ) : (
              <div className="anim-export-progress">
                <div className="progress">
                  <div style={{ width: `${Math.round(exporting * 100)}%` }} />
                </div>
                <div className="anim-export-progress-row">
                  <span>{t('anim.exporting', { percent: Math.round(exporting * 100) })}</span>
                  <button type="button" className="btn ghost sm" onClick={cancelAssemblyExport}>
                    <X size={13} />
                    {t('anim.cancelExport')}
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {/* 主控制行 */}
      <div className="assembly-dock-top">
        <div
          className="assembly-dock-grip"
          title={t('anim.dragDock')}
          onPointerDown={onDragStart}
          onDoubleClick={() => setOffset({ x: 0, y: 0 })}
        >
          <GripVertical size={15} />
        </div>

        <button
          type="button"
          className="btn primary sm anim-play-btn"
          disabled={enabledCount === 0 || exporting !== null}
          onClick={toggleAssemblyPlay}
        >
          {state.playing ? <Pause size={14} /> : <Play size={14} />}
          <span>{state.playing ? t('anim.pause') : t('anim.play')}</span>
        </button>

        <IconButton
          label={t('anim.prevStep')}
          onClick={() => stepAssembly(-1)}
          disabled={enabledCount === 0 || exporting !== null}
          tipSide="top"
          className="sm"
        >
          <SkipBack size={14} />
        </IconButton>

        <IconButton
          label={t('anim.nextStep')}
          onClick={() => stepAssembly(1)}
          disabled={enabledCount === 0 || exporting !== null}
          tipSide="top"
          className="sm"
        >
          <SkipForward size={14} />
        </IconButton>

        <IconButton
          label={t('anim.stopBtn')}
          onClick={stopAssembly}
          disabled={!state.active || exporting !== null}
          tipSide="top"
          className="sm"
        >
          <Square size={12} />
        </IconButton>

        <IconButton
          label={t('anim.loop')}
          active={settings.loop}
          onClick={() => setAssemblySettings({ loop: !settings.loop })}
          tipSide="top"
          className="sm"
        >
          <Repeat size={14} />
        </IconButton>

        <div className="divider-v" />

        <button
          type="button"
          className={cls(
            'btn sm assembly-dock-btn assembly-speed-btn',
            popover === 'speed' && 'active',
            speed !== 1 && popover !== 'speed' && 'is-tinted',
          )}
          aria-label={t('anim.speed')}
          aria-expanded={popover === 'speed'}
          title={t('anim.speed')}
          onClick={() => togglePopover('speed')}
        >
          <Gauge size={13} />
          <span className="assembly-speed-val">{formatSpeed(speed)}</span>
        </button>

        <button
          type="button"
          className={cls('btn sm assembly-dock-btn', popover === 'settings' && 'active')}
          aria-expanded={popover === 'settings'}
          onClick={() => togglePopover('settings')}
        >
          <SlidersHorizontal size={13} />
          <span>{t('anim.settingsBtn')}</span>
          <span className="assembly-dock-chip">{rotationSummary}</span>
        </button>

        {exporting === null ? (
          <button
            type="button"
            className={cls('btn sm assembly-dock-btn', popover === 'export' && 'active')}
            aria-expanded={popover === 'export'}
            disabled={enabledCount === 0}
            onClick={() => togglePopover('export')}
          >
            <Download size={13} />
            <span>{t('anim.exportBtn')}</span>
            <span className="assembly-dock-chip">{effectiveFormat.toUpperCase()}</span>
          </button>
        ) : (
          <div className="assembly-dock-exporting">
            <button type="button" className="btn sm assembly-dock-btn active" onClick={() => togglePopover('export')}>
              <Download size={13} />
              <span>{Math.round(exporting * 100)}%</span>
            </button>
            <IconButton label={t('anim.cancelExport')} onClick={cancelAssemblyExport} tipSide="top" className="sm">
              <X size={13} />
            </IconButton>
          </div>
        )}

        <div className="spacer" />

        <IconButton
          label={t('common.close')}
          onClick={handleCloseDock}
          disabled={exporting !== null}
          tipSide="top"
          className="sm"
        >
          <X size={15} />
        </IconButton>
      </div>

      {/* 时间轴行 */}
      <div className="assembly-dock-timeline">
        <span className="assembly-dock-step">{activeSummary}</span>
        <input
          className="slider"
          type="range"
          min={0}
          max={1000}
          disabled={enabledCount === 0 || exporting !== null}
          value={Math.round(state.progress * 1000)}
          aria-label={t('anim.progress')}
          onChange={(e) => seekAssembly(Number(e.target.value) / 1000)}
          style={{ ['--fill' as string]: `${state.progress * 100}%` }}
        />
        <span className="assembly-dock-time">
          {formatSec(effectiveTime)} / {formatSec(effectiveDuration)}
        </span>
      </div>
    </div>
  );
}
