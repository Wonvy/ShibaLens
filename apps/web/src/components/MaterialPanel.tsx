import { Download, RotateCcw, Save, Trash, Upload } from 'lucide-react';
import { PRESET_MATERIALS, type MaterialCategory, type MaterialDef, type MaterialPattern } from '@shibalens/core';
import { useEffect, useMemo, useState } from 'react';
import {
  applyMaterialToSelection,
  exportMaterials,
  getSelectedMaterial,
  getViewer,
  importMaterials,
  MATERIAL_MIME,
  materialThumbnail,
  removeCustomMaterial,
  resetSelectedMaterial,
  saveCustomMaterial,
  updateSelectedMaterial,
} from '../actions';
import type { TFunction } from '../i18n';
import { useStore, useT } from '../store';
import { nodeLabel } from './ModelTree';
import { cls, IconButton, Segmented, SliderField } from './ui';

type Filter = 'all' | MaterialCategory;
const FILTERS: Filter[] = ['all', 'metal', 'plastic', 'glass', 'paint', 'other', 'custom'];
const PATTERNS: MaterialPattern[] = ['none', 'brushed', 'wood', 'carbon'];

export function materialName(def: MaterialDef, t: TFunction): string {
  return def.name || (def.nameKey ? t(def.nameKey as never) : def.id);
}

function MaterialTile({ def, t, active, onRemove }: { def: MaterialDef; t: TFunction; active: boolean; onRemove?: () => void }) {
  const name = materialName(def, t);
  // 缩略图渲染有一点开销，交给浏览器空闲时再做
  const [thumb, setThumb] = useState('');
  useEffect(() => {
    const id = requestAnimationFrame(() => setThumb(materialThumbnail(def)));
    return () => cancelAnimationFrame(id);
  }, [def]);
  return (
    <div
      className={cls('mat-tile', active && 'active')}
      draggable
      title={`${name} — ${t('material.dragHint')}`}
      onDragStart={(e) => {
        e.dataTransfer.setData(MATERIAL_MIME, JSON.stringify(def));
        e.dataTransfer.effectAllowed = 'copy';
      }}
      onClick={() => applyMaterialToSelection(def)}
    >
      <span className="mat-thumb">{thumb && <img src={thumb} alt="" draggable={false} />}</span>
      <span className="mat-name">{name}</span>
      {onRemove && (
        <button
          type="button"
          className="mat-remove"
          aria-label={t('material.remove')}
          onClick={(e) => {
            e.stopPropagation();
            onRemove();
          }}
        >
          <Trash size={12} />
        </button>
      )}
    </div>
  );
}

function MaterialEditor({ def, t }: { def: MaterialDef; t: TFunction }) {
  const [draft, setDraft] = useState(def);
  const [name, setName] = useState('');
  useEffect(() => setDraft(def), [def]);
  const set = (patch: Partial<MaterialDef>) => {
    const next = { ...draft, ...patch };
    setDraft(next);
    updateSelectedMaterial(next);
  };
  const pct = (v: number) => `${Math.round(v * 100)}%`;
  return (
    <div className="mat-editor">
      <label className="color-field">
        <span className="slider-label">{t('material.color')}</span>
        <input type="color" value={draft.color} onChange={(e) => set({ color: e.target.value })} />
        <code>{draft.color.toUpperCase()}</code>
      </label>
      <SliderField label={t('material.metalness')} value={draft.metalness} min={0} max={1} format={pct} onChange={(v) => set({ metalness: v })} />
      <SliderField label={t('material.roughness')} value={draft.roughness} min={0} max={1} format={pct} onChange={(v) => set({ roughness: v })} />
      <SliderField label={t('material.clearcoat')} value={draft.clearcoat ?? 0} min={0} max={1} format={pct} onChange={(v) => set({ clearcoat: v, clearcoatRoughness: draft.clearcoatRoughness ?? 0.05 })} />
      <SliderField label={t('material.transmission')} value={draft.transmission ?? 0} min={0} max={1} format={pct} onChange={(v) => set({ transmission: v })} />
      {(draft.transmission ?? 0) > 0 && (
        <SliderField label={t('material.ior')} value={draft.ior ?? 1.5} min={1} max={2.5} format={(v) => v.toFixed(2)} onChange={(v) => set({ ior: v })} />
      )}
      <SliderField label={t('material.opacity')} value={draft.opacity ?? 1} min={0.05} max={1} format={pct} onChange={(v) => set({ opacity: v })} />
      <SliderField label={t('material.sheen')} value={draft.sheen ?? 0} min={0} max={1} format={pct} onChange={(v) => set({ sheen: v, sheenColor: draft.sheenColor ?? '#ffffff' })} />
      <div className="color-field">
        <span className="slider-label">{t('material.emissive')}</span>
        <input type="color" value={draft.emissive ?? '#000000'} onChange={(e) => set({ emissive: e.target.value, emissiveIntensity: draft.emissiveIntensity ?? 1 })} />
        <input
          className="slider"
          type="range"
          min={0}
          max={10}
          step={0.1}
          value={draft.emissive ? draft.emissiveIntensity ?? 1 : 0}
          onChange={(e) => set({ emissive: draft.emissive ?? '#ffffff', emissiveIntensity: Number(e.target.value) })}
          style={{ ['--fill' as string]: `${((draft.emissive ? draft.emissiveIntensity ?? 1 : 0) / 10) * 100}%` }}
        />
      </div>
      <div className="setting-row">
        <span className="slider-label">{t('material.pattern')}</span>
        <Segmented
          size="sm"
          value={draft.pattern ?? 'none'}
          onChange={(p) => set({ pattern: p })}
          options={PATTERNS.map((p) => ({ value: p, label: t(`pattern.${p}`) }))}
        />
      </div>
      <div className="save-row">
        <input className="text-input" value={name} placeholder={t('material.namePlaceholder')} onChange={(e) => setName(e.target.value)} />
        <button
          type="button"
          className="btn sm"
          onClick={() => {
            saveCustomMaterial(draft, name || materialName(draft, t));
            setName('');
          }}
        >
          <Save size={13} />
          {t('material.save')}
        </button>
      </div>
    </div>
  );
}

/** 右侧面板「材质」标签页 */
export function MaterialContent() {
  const t = useT();
  const selection = useStore((s) => s.selection);
  const materialVersion = useStore((s) => s.materialVersion);
  const custom = useStore((s) => s.customMaterials);
  const [filter, setFilter] = useState<Filter>('all');

  const target = useMemo(() => (selection !== null ? getViewer()?.getObjectInfo(selection) ?? null : null), [selection]);
  const current = useMemo(() => getSelectedMaterial(), [selection, materialVersion]);
  const list = filter === 'custom' ? custom : PRESET_MATERIALS.filter((m) => filter === 'all' || m.category === filter);

  return (
    <div className="info-body material-body">
      <section>
        {target ? (
          <>
            <div className="section-head">
              <span>{t('material.current')}</span>
              <div className="spacer" />
              {current && (
                <IconButton label={t('material.reset')} onClick={resetSelectedMaterial} tipSide="none" className="sm">
                  <RotateCcw size={14} />
                </IconButton>
              )}
            </div>
            <div className="current-mat">
              {current ? <img src={materialThumbnail(current)} alt="" /> : <span className="mat-thumb empty" />}
              <div>
                <div className="selection-name">{nodeLabel(target, t)}</div>
                <div className="muted">{current ? materialName(current, t) : t('material.original')}</div>
              </div>
            </div>
            {current && <MaterialEditor def={current} t={t} />}
          </>
        ) : (
          <p className="empty-hint">{t('material.selectHint')}</p>
        )}
      </section>

      <section>
        <div className="section-head">
          <span>{t('material.library')}</span>
        </div>
        <div className="chip-tabs">
          {FILTERS.map((f) => (
            <button key={f} type="button" className={cls('chip-tab', filter === f && 'active')} onClick={() => setFilter(f)}>
              {t(`cat.${f}`)}
            </button>
          ))}
        </div>
        {list.length ? (
          <div className="mat-grid">
            {list.map((m) => (
              <MaterialTile key={m.id} def={m} t={t} active={current?.id === m.id} onRemove={filter === 'custom' ? () => removeCustomMaterial(m.id) : undefined} />
            ))}
          </div>
        ) : (
          <p className="hint">{t('material.emptyCustom')}</p>
        )}
        {filter === 'custom' && (
          <div className="button-row">
            <button type="button" className="btn sm" onClick={() => void importMaterials()}>
              <Upload size={13} />
              {t('material.import')}
            </button>
            <button type="button" className="btn sm" disabled={!custom.length} onClick={() => void exportMaterials()}>
              <Download size={13} />
              {t('material.export')}
            </button>
          </div>
        )}
      </section>
    </div>
  );
}
