import { Crosshair, EyeOff, Focus, Info, X } from 'lucide-react';
import type { LengthUnit } from '@shibalens/core';
import { useMemo, type ReactNode } from 'react';
import { focusObject, getViewer, hideSelected, isolate, select } from '../actions';
import type { TFunction } from '../i18n';
import { useStore, useT } from '../store';
import { nodeLabel } from './ModelTree';
import { IconButton } from './ui';

/** 尺寸统一显示成毫米（英寸和未知单位保持原值） */
export function formatSize(size: [number, number, number], unit: LengthUnit, lang: string): string {
  const scale = unit === 'm' ? 1000 : unit === 'cm' ? 10 : 1;
  const suffix = unit === 'm' || unit === 'cm' || unit === 'mm' ? ' mm' : unit === 'inch' ? ' in' : '';
  const values = size.map((v) => v * scale);
  const max = Math.max(...values.map(Math.abs));
  const digits = max >= 100 ? 1 : max >= 1 ? 2 : 4;
  const nf = new Intl.NumberFormat(lang, { maximumFractionDigits: digits });
  return values.map((v) => nf.format(v)).join(' × ') + suffix;
}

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

export function InfoPanel() {
  const t = useT();
  const lang = useStore((s) => s.lang);
  const model = useStore((s) => s.model);
  const stats = useStore((s) => s.stats);
  const selection = useStore((s) => s.selection);
  const treeVersion = useStore((s) => s.treeVersion);
  const nf = useMemo(() => new Intl.NumberFormat(lang), [lang]);

  const info = useMemo(
    () => (selection !== null ? getViewer()?.getObjectInfo(selection) ?? null : null),
    // treeVersion：可见性变化后重新取（尺寸不变，但保持一致）
    [selection, treeVersion],
  );

  if (!model) return null;

  return (
    <aside className="panel side-panel right">
      <div className="panel-head">
        <Info size={16} />
        <b>{t('info.title')}</b>
      </div>
      <div className="info-body">
        {info ? (
          <section>
            <div className="section-head">
              <span>{t('info.selection')}</span>
              <div className="spacer" />
              <IconButton label={t('tree.focus')} onClick={() => focusObject(info.id)} tipSide="none" className="sm">
                <Focus size={15} />
              </IconButton>
              <IconButton label={t('tree.isolate')} onClick={() => isolate(info.id)} tipSide="none" className="sm">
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
              <Field label={t('info.triangles')}>{nf.format(info.triangles)}</Field>
              <Field label={t('info.size')}>{formatSize(info.size, model.unit, lang)}</Field>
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
                <Field label={t('info.parts')}>{nf.format(stats.parts)}</Field>
                <Field label={t('info.triangles')}>{nf.format(stats.triangles)}</Field>
                <Field label={t('info.size')}>{formatSize(stats.size, model.unit, lang)}</Field>
              </>
            )}
            <Field label={t('info.unit')}>{t(`unit.${model.unit}`)}</Field>
            <Field label={t('view.upAxis')}>{model.upAxis === 'Z' ? t('view.upZ') : t('view.upY')}</Field>
          </dl>
        </section>
      </div>
    </aside>
  );
}
