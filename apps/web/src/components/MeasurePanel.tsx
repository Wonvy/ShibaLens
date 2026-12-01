import { MapPin, Radius, Ruler, ScanLine, Trash, TriangleRight, X } from 'lucide-react';
import type { MeasureTool, Measurement } from '@shibalens/core';
import { clearMeasurements, removeMeasurement, setMeasureTool, togglePanel } from '../actions';
import { formatAngle, formatLength, formatPoint } from '../format';
import type { MessageKey } from '../i18n';
import { useStore, useT } from '../store';
import { IconButton, Segmented } from './ui';

const TOOLS: { tool: MeasureTool; icon: typeof Ruler; hint: MessageKey; points: number }[] = [
  { tool: 'quick', icon: ScanLine, hint: 'measure.hintQuick', points: 0 },
  { tool: 'distance', icon: Ruler, hint: 'measure.hintDistance', points: 2 },
  { tool: 'angle', icon: TriangleRight, hint: 'measure.hintAngle', points: 3 },
  { tool: 'radius', icon: Radius, hint: 'measure.hintRadius', points: 3 },
  { tool: 'point', icon: MapPin, hint: 'measure.hintPoint', points: 1 },
];

export function MeasurePanel() {
  const t = useT();
  const tool = useStore((s) => s.measureTool);
  const list = useStore((s) => s.measurements);
  const pending = useStore((s) => s.measurePending);
  const unit = useStore((s) => s.model?.unit ?? 'unknown');
  const lang = useStore((s) => s.lang);
  // 快速测量只对图纸（平面的线）有意义
  const drawing = useStore((s) => !!s.model?.flat);
  const tools = drawing ? TOOLS : TOOLS.filter((x) => x.tool !== 'quick');
  const current = tools.find((x) => x.tool === tool) ?? tools[0];

  const describe = (m: Measurement): { value: string; detail: string } => {
    const len = (v: number) => formatLength(v, unit, lang);
    switch (m.tool) {
      case 'distance': {
        const [dx, dy, dz] = m.delta ?? [0, 0, 0];
        return { value: len(m.distance ?? 0), detail: `ΔX ${len(dx)}  ΔY ${len(dy)}  ΔZ ${len(dz)}` };
      }
      case 'angle':
        return { value: formatAngle(m.angle ?? 0, lang), detail: '' };
      case 'radius':
        return {
          value: `R ${len(m.radius ?? 0)}`,
          detail:
            m.arcLength !== undefined && m.sweepAngle !== undefined
              ? `${formatAngle(m.sweepAngle, lang)} · L ${len(m.arcLength)} · Ø ${len((m.radius ?? 0) * 2)} · ${t('measure.center')} ${m.center ? formatPoint(m.center, unit, lang) : ''}`
              : `Ø ${len((m.radius ?? 0) * 2)} · ${t('measure.center')} ${m.center ? formatPoint(m.center, unit, lang) : ''}`,
        };
      case 'point':
      case 'quick':
        return { value: formatPoint(m.points[0], unit, lang), detail: '' };
    }
  };

  return (
    <div className="panel explode-panel measure-panel">
      <div className="explode-head">
        <Ruler size={17} />
        <b>{t('measure.title')}</b>
        <div className="spacer" />
        <Segmented
          size="sm"
          tipSide="top"
          value={current.tool}
          onChange={setMeasureTool}
          options={tools.map(({ tool: value, icon: Icon }) => ({
            value,
            label: t(`measure.${value}`),
            icon: <Icon size={14} />,
            text: t(`measure.${value}`),
          }))}
        />
        <IconButton label={t('common.close')} onClick={() => togglePanel('measure')} tipSide="none" className="sm">
          <X size={15} />
        </IconButton>
      </div>

      <div className="explode-hint">
        {pending > 0 ? t('measure.progress', { count: pending, total: current.points }) : t(current.hint)}
        <span className="muted"> · {t('measure.snapHint')}</span>
      </div>

      {list.length > 0 && (
        <>
          <div className="measure-list">
            {[...list].reverse().map((m) => {
              const Icon = TOOLS.find((x) => x.tool === m.tool)?.icon ?? Ruler;
              const { value, detail } = describe(m);
              return (
                <div key={m.id} className="measure-row">
                  <span className="measure-kind">
                    <Icon size={13} />
                  </span>
                  <span className="measure-value">{value}</span>
                  <span className="measure-detail" title={detail}>
                    {detail}
                  </span>
                  <IconButton label={t('measure.delete')} onClick={() => removeMeasurement(m.id)} tipSide="none" className="sm">
                    <Trash size={13} />
                  </IconButton>
                </div>
              );
            })}
          </div>
          <div className="measure-foot">
            <span className="muted">{t('measure.count', { count: list.length })}</span>
            <button type="button" className="btn ghost sm" onClick={clearMeasurements}>
              <Trash size={13} />
              {t('measure.clear')}
            </button>
          </div>
        </>
      )}
    </div>
  );
}
