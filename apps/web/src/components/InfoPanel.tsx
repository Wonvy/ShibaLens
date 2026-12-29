import { Crosshair, EyeOff, Focus, X } from 'lucide-react';
import { useMemo, type ReactNode } from 'react';
import { focusObject, focusObjects, getViewer, hideSelected, isolate, isolateSelected, select, setPointSize } from '../actions';
import { formatArea, formatSize, formatVolume } from '../format';
import type { TFunction } from '../i18n';
import { useStore, useT } from '../store';
import { nodeLabel } from './ModelTree';
import { IconButton, SliderField } from './ui';

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <>
      <dt>{label}</dt>
      <dd>{children}</dd>
    </>
  );
}

function propLabel(key: string, t: TFunction): string {
  if (key === '@layer') return t('prop.layer');
  if (key === '@definition') return t('prop.definition');
  return key;
}

/** 右侧面板「属性」标签页的内容 */
export function InfoContent() {
  const t = useT();
  const lang = useStore((s) => s.lang);
  const model = useStore((s) => s.model);
  const stats = useStore((s) => s.stats);
  const selection = useStore((s) => s.selection);
  const selections = useStore((s) => s.selections);
  const materialVersion = useStore((s) => s.materialVersion);
  const pointSize = useStore((s) => s.pointSize);
  const nf = useMemo(() => new Intl.NumberFormat(lang), [lang]);

  const info = useMemo(
    () => (selection !== null ? getViewer()?.getObjectInfo(selection) ?? null : null),
    // 材质修改时刷新材质名；显隐切换不触发几何统计重算
    [selection, materialVersion],
  );

  if (!model) return null;

  return (
      <div className="info-body">
        {info ? (
          <section>
            <div className="section-head">
              <span>
                {selections.length > 1
                  ? t('explode.selectedCount', { count: selections.length })
                  : t('info.selection')}
              </span>
              <div className="spacer" />
              <IconButton
                label={t('tree.focus')}
                onClick={() => (selections.length > 1 ? focusObjects(selections) : focusObject(info.id))}
                tipSide="none"
                className="sm"
              >
                <Focus size={15} />
              </IconButton>
              <IconButton
                label={t('tree.isolate')}
                onClick={() => (selections.length > 1 ? isolateSelected() : isolate(info.id))}
                tipSide="none"
                className="sm"
              >
                <Crosshair size={15} />
              </IconButton>
              <IconButton label={t('tree.hide')} onClick={hideSelected} tipSide="none" className="sm">
                <EyeOff size={15} />
              </IconButton>
              <IconButton label={t('info.clearSelection')} onClick={() => select(null)} tipSide="none" className="sm">
                <X size={15} />
              </IconButton>
            </div>
            <div className="selection-name">{nodeLabel(info, t)}</div>
            <dl className="fields">
              <Field label={t('info.type')}>{info.kind === 'part' ? t('info.kindPart') : t('info.kindAssembly')}</Field>
              {info.kind === 'assembly' && <Field label={t('info.parts')}>{nf.format(info.parts)}</Field>}
              {info.triangles > 0 && <Field label={t('info.triangles')}>{nf.format(info.triangles)}</Field>}
              {info.segments > 0 && <Field label={t('info.segments')}>{nf.format(info.segments)}</Field>}
              {info.points > 0 && <Field label={t('info.points')}>{nf.format(info.points)}</Field>}
              <Field label={t('info.size')}>{formatSize(info.size, model.unit, lang)}</Field>
              {info.area !== undefined && <Field label={t('info.area')}>{formatArea(info.area, model.unit, lang)}</Field>}
              {info.volume !== undefined && <Field label={t('info.volume')}>{formatVolume(info.volume, model.unit, lang)}</Field>}
              {info.path.length > 1 && <Field label={t('info.path')}>{info.path.slice(1).filter(Boolean).join(' / ') || '—'}</Field>}
              {info.materials.length > 0 && <Field label={t('info.materials')}>{info.materials.join(', ')}</Field>}
            </dl>
            {Object.keys(info.properties).length > 0 && (
              <>
                <div className="section-head sub">{t('info.attributes')}</div>
                <dl className="fields">
                  {Object.entries(info.properties).map(([k, v]) => (
                    <Field key={k} label={propLabel(k, t)}>
                      {v}
                    </Field>
                  ))}
                </dl>
              </>
            )}
          </section>
        ) : (
          <p className="empty-hint">{t('info.nothingSelected')}</p>
        )}

        <section>
          <div className="section-head">{t('info.model')}</div>
          <dl className="fields">
            <Field label={t('info.name')}>{model.name}</Field>
            <Field label={t('info.format')}>{model.format}</Field>
            {stats && (
              <>
                <Field label={model.flat ? t('tree.layers') : t('info.parts')}>{nf.format(stats.parts)}</Field>
                {stats.triangles > 0 && <Field label={t('info.triangles')}>{nf.format(stats.triangles)}</Field>}
                {stats.segments > 0 && <Field label={t('info.segments')}>{nf.format(stats.segments)}</Field>}
                {stats.points > 0 && <Field label={t('info.points')}>{nf.format(stats.points)}</Field>}
                <Field label={t('info.size')}>{formatSize(stats.size, model.unit, lang)}</Field>
              </>
            )}
            <Field label={t('info.unit')}>{t(`unit.${model.unit}`)}</Field>
            <Field label={t('view.upAxis')}>{model.upAxis === 'Z' ? t('view.upZ') : t('view.upY')}</Field>
          </dl>
          {stats && stats.points > 0 && (
            <div style={{ marginTop: 10 }}>
              <SliderField
                label={t('info.pointSize')}
                value={pointSize}
                min={1}
                max={12}
                step={0.5}
                format={(v) => `${v.toFixed(1)}px`}
                onChange={setPointSize}
              />
            </div>
          )}
        </section>
      </div>
  );
}
