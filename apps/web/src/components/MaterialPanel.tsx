import { CircleHelp, Download, FolderPlus, KeyRound, Pencil, RefreshCw, RotateCcw, Save, ScanSearch, Search, Trash, Upload } from 'lucide-react';
import { hasTextures, PRESET_MATERIALS, type MaterialCategory, type MaterialDef, type MaterialPattern } from '@shibalens/core';
import { getPlatform, type DetectedFolder } from '@shibalens/platform';
import { useEffect, useMemo, useState } from 'react';
import {
  addDetectedLibrary,
  detectLibraries,
  addLibrary,
  applyMaterialToSelection,
  exportMaterials,
  getSelectedMaterial,
  getViewer,
  grantLibraryAccess,
  importMaterials,
  MATERIAL_MIME,
  materialThumbnail,
  refreshLibraries,
  removeCustomMaterial,
  removeLibrary,
  renameCustomMaterial,
  rescanLibrary,
  resetSelectedMaterial,
  saveCustomMaterial,
  updateSelectedMaterial,
} from '../actions';
import type { MessageKey, TFunction } from '../i18n';
import { useStore, useT } from '../store';
import { nodeLabel } from './ModelTree';
import { cls, IconButton, Segmented, SliderField } from './ui';

type Filter = 'all' | Exclude<MaterialCategory, 'custom' | 'library'>;
const FILTERS: Filter[] = ['all', 'metal', 'plastic', 'glass', 'paint', 'other'];
const PATTERNS: MaterialPattern[] = ['none', 'brushed', 'wood', 'carbon'];
const PAGE = 120;

/** 材质库选择：预设 / 我的材质 / 引用的文件夹 */
type Source = 'presets' | 'mine' | string;

export function materialName(def: MaterialDef, t: TFunction): string {
  return def.name || (def.nameKey ? t(def.nameKey as never) : def.id);
}

function useThumbnail(def: MaterialDef | null): string {
  const [thumb, setThumb] = useState('');
  useEffect(() => {
    if (!def) return;
    let alive = true;
    // 缩略图渲染有一点开销，放到下一帧再做
    const id = requestAnimationFrame(() => {
      void materialThumbnail(def).then((url) => alive && setThumb(url));
    });
    return () => {
      alive = false;
      cancelAnimationFrame(id);
    };
  }, [def]);
  return thumb;
}

function MaterialTile({ def, t, active, onRemove, onRename }: { def: MaterialDef; t: TFunction; active: boolean; onRemove?: () => void; onRename?: () => void }) {
  const name = materialName(def, t);
  const thumb = useThumbnail(def);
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
      {def.source?.approximate && <span className="mat-flag">{t('lib.approximate')}</span>}
      {(onRemove || onRename) && (
        <span className="mat-actions">
          {onRename && (
            <button
              type="button"
              aria-label={t('lib.rename')}
              onClick={(e) => {
                e.stopPropagation();
                onRename();
              }}
            >
              <Pencil size={11} />
            </button>
          )}
          {onRemove && (
            <button
              type="button"
              className="danger"
              aria-label={t('material.remove')}
              onClick={(e) => {
                e.stopPropagation();
                onRemove();
              }}
            >
              <Trash size={11} />
            </button>
          )}
        </span>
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
      {def.source?.approximate && <p className="hint warn">{t('lib.approximateHint')}</p>}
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
      {hasTextures(draft) ? (
        <SliderField
          label={t('lib.textureScale')}
          value={draft.textureScale ?? 1}
          min={0.1}
          max={8}
          step={0.05}
          format={(v) => `${v.toFixed(2)}×`}
          onChange={(v) => set({ textureScale: v })}
        />
      ) : (
        <div className="setting-row">
          <span className="slider-label">{t('material.pattern')}</span>
          <Segmented size="sm" value={draft.pattern ?? 'none'} onChange={(p) => set({ pattern: p })} options={PATTERNS.map((p) => ({ value: p, label: t(`pattern.${p}`) }))} />
        </div>
      )}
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

function MaterialGrid({ list, t, activeId, onRemove, onRename }: { list: MaterialDef[]; t: TFunction; activeId?: string; onRemove?: (m: MaterialDef) => void; onRename?: (m: MaterialDef) => void }) {
  const [limit, setLimit] = useState(PAGE);
  useEffect(() => setLimit(PAGE), [list]);
  return (
    <>
      <div className="mat-grid">
        {list.slice(0, limit).map((m) => (
          <MaterialTile
            key={m.id}
            def={m}
            t={t}
            active={activeId === m.id}
            onRemove={onRemove ? () => onRemove(m) : undefined}
            onRename={onRename ? () => onRename(m) : undefined}
          />
        ))}
      </div>
      {list.length > limit && (
        <button type="button" className="btn ghost sm show-more" onClick={() => setLimit((l) => l + PAGE)}>
          {t('lib.showMore', { count: list.length - limit })}
        </button>
      )}
    </>
  );
}

/** 一个引用的材质文件夹 */
function LibraryView({ id, t, activeId }: { id: string; t: TFunction; activeId?: string }) {
  const lib = useStore((s) => s.libraries.find((l) => l.id === id));
  const scan = useStore((s) => s.libraryScans[id]);
  const access = useStore((s) => s.libraryAccess[id]);
  const scanning = useStore((s) => s.libraryScanning[id]);
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<Filter>('all');
  const list = useMemo(() => {
    const q = query.trim().toLowerCase();
    return (scan?.materials ?? []).filter((m) => (filter === 'all' || m.category === filter) && (!q || (m.name ?? '').toLowerCase().includes(q) || (m.source?.path ?? '').toLowerCase().includes(q)));
  }, [scan, query, filter]);
  if (!lib) return null;
  const s = scan?.stats;
  return (
    <>
      <div className="lib-head">
        <div className="lib-title">
          <b title={lib.path ?? lib.name}>{lib.name}</b>
          <span className="badge subtle">{lib.kind === 'copy' ? t('lib.kindCopy') : t('lib.kindReference')}</span>
        </div>
        <IconButton label={t('lib.rescan')} tipSide="none" className="sm" disabled={scanning !== undefined || !access} onClick={() => void rescanLibrary(id)}>
          <RefreshCw size={14} />
        </IconButton>
        <IconButton label={`${t('lib.remove')}（${t('lib.removeHint')}）`} tipSide="none" className="sm" onClick={() => void removeLibrary(id)}>
          <Trash size={14} />
        </IconButton>
      </div>
      {lib.path && <p className="hint path-hint">{lib.path}</p>}
      {!access ? (
        <div className="lib-grant">
          <p className="hint">{t('lib.grantHint')}</p>
          <button type="button" className="btn primary sm" onClick={() => void grantLibraryAccess(id)}>
            <KeyRound size={13} />
            {t('lib.grant')}
          </button>
        </div>
      ) : scanning !== undefined ? (
        <div className="render-progress">
          <div className="progress">
            <div style={{ width: `${Math.round(scanning * 100)}%` }} />
          </div>
          <span>{t('lib.scanning', { percent: Math.round(scanning * 100) })}</span>
        </div>
      ) : null}
      {s && (
        <p className="hint">
          {t('lib.stats', { count: scan!.materials.length })} · {t('lib.statsDetail', { mtl: s.mtl, mtlx: s.mtlx, pbr: s.pbr, kmp: s.kmp, skm: s.skm ?? 0 })}
        </p>
      )}
      {s && s.unsupported > 0 && <p className="hint warn">{t('lib.unsupported', { count: s.unsupported })}</p>}
      {scan && scan.materials.length > 0 && (
        <>
          <div className="search lib-search">
            <Search size={14} />
            <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder={t('lib.search')} spellCheck={false} />
          </div>
          <div className="chip-tabs">
            {FILTERS.map((f) => (
              <button key={f} type="button" className={cls('chip-tab', filter === f && 'active')} onClick={() => setFilter(f)}>
                {t(`cat.${f}`)}
              </button>
            ))}
          </div>
          <MaterialGrid list={list} t={t} activeId={activeId} />
        </>
      )}
      {scan && scan.materials.length === 0 && scanning === undefined && <p className="hint">{t('lib.empty')}</p>}
    </>
  );
}

/** 各软件的常见材质文件夹（网页版不能自动查找，给出位置让用户手动选） */
const COMMON_LOCATIONS: { app: string; mac: string; win: string }[] = [
  { app: 'KeyShot', mac: '/Library/Application Support/KeyShot …/Materials', win: '文档 Documents\\KeyShot …\\Materials · C:\\Users\\Public\\Documents\\KeyShot …' },
  { app: 'SketchUp', mac: '/Applications/SketchUp 20xx/SketchUp.app/Contents/Resources/Content/Materials', win: 'C:\\ProgramData\\SketchUp\\SketchUp 20xx\\SketchUp\\Materials' },
  { app: 'Blender', mac: '~/Documents/Blender/Assets', win: '文档 Documents\\Blender\\Assets' },
];

const APP_NOTE: Record<string, MessageKey> = {
  'KeyShot:materials': 'lib.noteKeyShot',
  'KeyShot:textures': 'lib.noteTextures',
  'SketchUp:materials': 'lib.noteSketchUp',
  'Blender:assets': 'lib.noteBlender',
};

function DetectedLibraries({ detected, t, onAdded }: { detected: DetectedFolder[] | 'web'; t: TFunction; onAdded: (id: string) => void }) {
  const libraries = useStore((s) => s.libraries);
  if (detected === 'web') {
    const mac = /Mac/i.test(navigator.userAgent);
    return (
      <div className="lib-detected">
        <p className="hint">{t('lib.detectWeb')}</p>
        {COMMON_LOCATIONS.map((l) => (
          <div key={l.app} className="lib-detected-row">
            <b>{l.app}</b>
            <code>{mac ? l.mac : l.win}</code>
          </div>
        ))}
      </div>
    );
  }
  if (!detected.length) return <p className="hint lib-detected">{t('lib.detectNone')}</p>;
  return (
    <div className="lib-detected">
      {detected.map((f) => {
        const added = libraries.some((l) => l.path === f.path);
        const name = `${f.app} · ${t(`lib.kind_${f.kind}`)}`;
        const note = APP_NOTE[`${f.app}:${f.kind}`];
        return (
          <div key={f.path} className="lib-detected-row">
            <div className="lib-detected-text">
              <b>{name}</b>
              <code title={f.path}>{f.path}</code>
              {note && <span className="muted">{t(note)}</span>}
            </div>
            <button
              type="button"
              className="btn sm"
              disabled={added}
              onClick={async () => {
                const id = await addDetectedLibrary(f.path, name);
                if (id) onAdded(id);
              }}
            >
              {added ? t('lib.addedShort') : t('lib.addThis')}
            </button>
          </div>
        );
      })}
    </div>
  );
}

/** 右侧面板「材质」标签页 */
export function MaterialContent() {
  const t = useT();
  const selection = useStore((s) => s.selection);
  const materialVersion = useStore((s) => s.materialVersion);
  const custom = useStore((s) => s.customMaterials);
  const libraries = useStore((s) => s.libraries);
  const [source, setSource] = useState<Source>('presets');
  const [filter, setFilter] = useState<Filter>('all');

  useEffect(() => void refreshLibraries(), []);
  // 选中的材质库被移除后回到预设
  useEffect(() => {
    if (source !== 'presets' && source !== 'mine' && !libraries.some((l) => l.id === source)) setSource('presets');
  }, [libraries, source]);

  const target = useMemo(() => (selection !== null ? getViewer()?.getObjectInfo(selection) ?? null : null), [selection]);
  const current = useMemo(() => getSelectedMaterial(), [selection, materialVersion]);
  const currentThumb = useThumbnail(current);
  const presets = PRESET_MATERIALS.filter((m) => filter === 'all' || m.category === filter);
  const canReference = getPlatform().libraries.canReference;
  const detected = useStore((s) => s.detectedLibraries);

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
              {current && currentThumb ? <img src={currentThumb} alt="" /> : <span className="mat-thumb empty" />}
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
        <div className="lib-tabs">
          <button type="button" className={cls('lib-tab', source === 'presets' && 'active')} onClick={() => setSource('presets')}>
            {t('lib.presets')}
          </button>
          <button type="button" className={cls('lib-tab', source === 'mine' && 'active')} onClick={() => setSource('mine')}>
            {t('lib.mine')}
            {custom.length > 0 && <span className="tab-count">{custom.length}</span>}
          </button>
          {libraries.map((l) => (
            <button key={l.id} type="button" className={cls('lib-tab', source === l.id && 'active')} onClick={() => setSource(l.id)} title={l.path ?? l.name}>
              {l.name}
            </button>
          ))}
          <button
            type="button"
            className="lib-tab add"
            title={canReference ? t('lib.addHint') : t('lib.addHintCopy')}
            onClick={async () => {
              const id = await addLibrary();
              if (id) setSource(id);
            }}
          >
            <FolderPlus size={13} />
            {t('lib.add')}
          </button>
        </div>
        <div className="lib-tools">
          <span className="lib-formats" tabIndex={0}>
            <CircleHelp size={13} />
            {t('lib.formats')}
            <span className="panel lib-formats-card" role="tooltip">
              <b>{t('lib.formatsTitle')}</b>
              <span className="ok">{t('lib.fmtMtl')}</span>
              <span className="ok">{t('lib.fmtMtlx')}</span>
              <span className="ok">{t('lib.fmtPbr')}</span>
              <span className="ok">{t('lib.fmtSkm')}</span>
              <span className="part">{t('lib.fmtKmp')}</span>
              <span className="no">{t('lib.fmtNo')}</span>
            </span>
          </span>
          <button type="button" className="btn ghost sm" onClick={() => void detectLibraries()} disabled={detected === 'searching'}>
            <ScanSearch size={13} />
            {detected === 'searching' ? t('lib.detecting') : t('lib.detect')}
          </button>
        </div>
        {detected && detected !== 'searching' && (
          <DetectedLibraries
            detected={detected}
            t={t}
            onAdded={(id) => setSource(id)}
          />
        )}

        {source === 'presets' && (
          <>
            <div className="chip-tabs">
              {FILTERS.map((f) => (
                <button key={f} type="button" className={cls('chip-tab', filter === f && 'active')} onClick={() => setFilter(f)}>
                  {t(`cat.${f}`)}
                </button>
              ))}
            </div>
            <MaterialGrid list={presets} t={t} activeId={current?.id} />
          </>
        )}

        {source === 'mine' && (
          <>
            {custom.length ? (
              <MaterialGrid
                list={custom}
                t={t}
                activeId={current?.id}
                onRemove={(m) => removeCustomMaterial(m.id)}
                onRename={(m) => {
                  const name = window.prompt(t('lib.rename'), m.name ?? '');
                  if (name !== null) renameCustomMaterial(m.id, name);
                }}
              />
            ) : (
              <p className="hint">{t('material.emptyCustom')}</p>
            )}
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
          </>
        )}

        {source !== 'presets' && source !== 'mine' && <LibraryView id={source} t={t} activeId={current?.id} />}

        {source === 'presets' && <p className="hint">{canReference ? t('lib.addHint') : t('lib.addHintCopy')}</p>}
      </section>
    </div>
  );
}
