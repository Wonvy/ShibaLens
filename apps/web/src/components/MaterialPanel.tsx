import { Bookmark, ChevronDown, CircleHelp, Download, Folder, FolderPlus, KeyRound, Layers, Palette, Pencil, RefreshCw, RotateCcw, Save, ScanSearch, Search, Trash, Upload, X } from 'lucide-react';
import { hasTextures, isWoodPattern, PRESET_MATERIALS, WOOD_PATTERNS, type MaterialCategory, type MaterialDef, type TreeNode, type WoodPattern } from '@shibalens/core';
import { getPlatform, type DetectedFolder } from '@shibalens/platform';
import { useEffect, useMemo, useRef, useState } from 'react';
import {
  addDetectedLibrary,
  detectLibraries,
  addLibrary,
  applyMaterialToMatchingSelection,
  applyMaterialToSelection,
  exportMaterials,
  getSelectedMaterial,
  grantLibraryAccess,
  importMaterials,
  MATERIAL_MIME,
  peekMaterialThumbnail,
  refreshLibraries,
  removeCustomMaterial,
  removeLibrary,
  renameCustomMaterial,
  rescanLibrary,
  resetSelectedMaterial,
  saveCustomMaterial,
  setMaterialVariant,
  updateSelectedMaterial,
} from '../actions';
import { nextPaint, renderThumbnailQueued } from '../materials/thumbQueue';
import type { MessageKey, TFunction } from '../i18n';
import { setState, useStore, useT } from '../store';
import { nodeLabel } from './ModelTree';
import { cls, IconButton, Menu, MenuItem, MenuLabel, MenuSeparator, Segmented, SliderField } from './ui';

type Filter = 'all' | Exclude<MaterialCategory, 'custom' | 'library'>;
const FILTERS: Filter[] = ['all', 'metal', 'plastic', 'glass', 'paint', 'wood', 'other'];
const PATTERNS: ('none' | 'brushed' | 'wood' | 'carbon')[] = ['none', 'brushed', 'wood', 'carbon'];
const PAGE = 120;

/** 材质库选择：预设 / 我的材质 / 引用的文件夹 */
type Source = 'presets' | 'mine' | string;

export function materialName(def: MaterialDef, t: TFunction): string {
  return def.name || (def.nameKey ? t(def.nameKey as never) : def.id);
}

function findTreeNode(node: TreeNode | null, id: number): TreeNode | null {
  if (!node) return null;
  if (node.id === id) return node;
  for (const c of node.children) {
    const hit = findTreeNode(c, id);
    if (hit) return hit;
  }
  return null;
}

function useThumbnail(def: MaterialDef | null): string {
  const [thumb, setThumb] = useState(() => (def ? peekMaterialThumbnail(def) ?? '' : ''));
  useEffect(() => {
    if (!def) {
      setThumb('');
      return;
    }
    const cached = peekMaterialThumbnail(def);
    if (cached) {
      setThumb(cached);
      return;
    }
    setThumb('');
    const controller = new AbortController();
    void nextPaint().then(() => {
      if (controller.signal.aborted) return;
      return renderThumbnailQueued(def, controller.signal).then((url) => {
        if (!controller.signal.aborted && url) setThumb(url);
      });
    });
    return () => controller.abort();
  }, [def]);
  return thumb;
}

function MaterialTile({ def, thumb, loading, t, active, onApply, onRemove, onRename }: { def: MaterialDef; thumb: string; loading?: boolean; t: TFunction; active: boolean; onApply: (m: MaterialDef) => void; onRemove?: () => void; onRename?: () => void }) {
  const name = materialName(def, t);
  return (
    <div
      className={cls('mat-tile', active && 'active')}
      data-mat-id={def.id}
      draggable
      title={`${name} — ${t('material.dragHint')}`}
      onDragStart={(e) => {
        e.dataTransfer.setData(MATERIAL_MIME, JSON.stringify(def));
        e.dataTransfer.effectAllowed = 'copy';
      }}
      onClick={() => onApply(def)}
    >
      <span className={cls('mat-thumb', !thumb && loading && 'loading')}>{thumb && <img src={thumb} alt="" draggable={false} />}</span>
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
        <>
          <div className="setting-row">
            <span className="slider-label">{t('material.pattern')}</span>
            <Segmented
              size="sm"
              value={isWoodPattern(draft.pattern) ? 'wood' : (draft.pattern ?? 'none')}
              onChange={(p) => set({ pattern: p === 'wood' ? (isWoodPattern(draft.pattern) ? draft.pattern : 'wood-oak') : p })}
              options={PATTERNS.map((p) => ({ value: p, label: t(`pattern.${p}`) }))}
            />
          </div>
          {isWoodPattern(draft.pattern) && (
            <div className="setting-row">
              <span className="slider-label">{t('material.woodGrain')}</span>
              <select
                className="text-input mat-wood-select"
                value={draft.pattern === 'wood' ? 'wood-oak' : draft.pattern}
                onChange={(e) => set({ pattern: e.target.value as WoodPattern })}
              >
                {WOOD_PATTERNS.map(({ pattern, nameKey }) => (
                  <option key={pattern} value={pattern}>
                    {t(nameKey as never)}
                  </option>
                ))}
              </select>
            </div>
          )}
        </>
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

function MaterialGrid({ list, t, activeId, canLoad = true, onApply = applyMaterialToSelection, onRemove, onRename }: { list: MaterialDef[]; t: TFunction; activeId?: string; canLoad?: boolean; onApply?: (m: MaterialDef) => void; onRemove?: (m: MaterialDef) => void; onRename?: (m: MaterialDef) => void }) {
  const [limit, setLimit] = useState(PAGE);
  useEffect(() => setLimit(PAGE), [list]);
  const visible = useMemo(() => list.slice(0, limit), [list, limit]);
  const gridRef = useRef<HTMLDivElement>(null);
  const [observed, setObserved] = useState<Set<string>>(() => new Set());
  const [thumbs, setThumbs] = useState<Record<string, string>>({});
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);

  useEffect(() => {
    const grid = gridRef.current;
    const seed = new Set(visible.slice(0, 12).map((m) => m.id));
    setObserved(seed);
    if (!grid || typeof IntersectionObserver === 'undefined') {
      setObserved(new Set(visible.map((m) => m.id)));
      return;
    }
    const root = grid.closest('.info-body');
    const io = new IntersectionObserver(
      (entries) => {
        const added: string[] = [];
        for (const e of entries) {
          if (!e.isIntersecting) continue;
          const id = (e.target as HTMLElement).dataset.matId;
          if (id) added.push(id);
          io.unobserve(e.target);
        }
        if (added.length) {
          setObserved((prev) => {
            let changed = false;
            const next = new Set(prev);
            for (const id of added) {
              if (!next.has(id)) {
                next.add(id);
                changed = true;
              }
            }
            return changed ? next : prev;
          });
        }
      },
      { root, rootMargin: '160px 0px' },
    );
    for (const child of Array.from(grid.children)) io.observe(child);
    return () => io.disconnect();
  }, [visible]);

  useEffect(() => {
    const initial: Record<string, string> = {};
    const missing: MaterialDef[] = [];
    let observedTotal = 0;
    for (const m of visible) {
      const hit = peekMaterialThumbnail(m);
      if (hit) initial[m.id] = hit;
      if (observed.has(m.id)) {
        observedTotal++;
        if (!hit) missing.push(m);
      }
    }
    setThumbs((prev) => ({ ...prev, ...initial }));
    if (!canLoad || !missing.length) {
      setProgress(null);
      return;
    }
    let doneCount = observedTotal - missing.length;
    setProgress({ done: doneCount, total: observedTotal });
    const controller = new AbortController();
    void (async () => {
      await nextPaint();
      for (const m of missing) {
        if (controller.signal.aborted) return;
        const url = await renderThumbnailQueued(m, controller.signal);
        if (controller.signal.aborted) return;
        doneCount++;
        setThumbs((prev) => (url ? { ...prev, [m.id]: url } : prev));
        setProgress(doneCount < observedTotal ? { done: doneCount, total: observedTotal } : null);
      }
      if (!controller.signal.aborted) setProgress(null);
    })();
    return () => controller.abort();
  }, [visible, observed, canLoad]);

  const pct = progress ? Math.round((progress.done / Math.max(progress.total, 1)) * 100) : 100;

  return (
    <>
      {progress && (
        <div className="mat-loading-bar">
          <div className="render-progress">
            <div className="progress">
              <div style={{ width: `${pct}%` }} />
            </div>
            <span>{t('material.loadingThumbs', { done: progress.done, total: progress.total, percent: pct })}</span>
          </div>
        </div>
      )}
      <div className="mat-grid" ref={gridRef}>
        {visible.map((m) => (
          <MaterialTile
            key={m.id}
            def={m}
            thumb={thumbs[m.id] ?? peekMaterialThumbnail(m) ?? ''}
            loading={canLoad && observed.has(m.id)}
            t={t}
            active={activeId === m.id}
            onApply={onApply}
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
function LibraryView({ id, t, activeId, onApply }: { id: string; t: TFunction; activeId?: string; onApply: (m: MaterialDef) => void }) {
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
      <div className="lib-meta-bar">
        <span className="badge subtle">{lib.kind === 'copy' ? t('lib.kindCopy') : t('lib.kindReference')}</span>
        {s && <span className="muted lib-meta-count">{t('lib.stats', { count: scan!.materials.length })}</span>}
        <div className="spacer" />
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
          {t('lib.statsDetail', { mtl: s.mtl, mtlx: s.mtlx, pbr: s.pbr, kmp: s.kmp, skm: s.skm ?? 0 })}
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
          <MaterialGrid list={list} t={t} activeId={activeId} canLoad={!!access} onApply={onApply} />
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
  const dismiss = (
    <IconButton label={t('common.close')} tipSide="none" className="sm" onClick={() => setState({ detectedLibraries: null })}>
      <X size={13} />
    </IconButton>
  );
  if (detected === 'web') {
    const mac = /Mac/i.test(navigator.userAgent);
    return (
      <div className="lib-detected">
        <div className="lib-detected-head">
          <p className="hint">{t('lib.detectWeb')}</p>
          {dismiss}
        </div>
        {COMMON_LOCATIONS.map((l) => (
          <div key={l.app} className="lib-detected-row">
            <b>{l.app}</b>
            <code>{mac ? l.mac : l.win}</code>
          </div>
        ))}
      </div>
    );
  }
  if (!detected.length) {
    return (
      <div className="lib-detected">
        <div className="lib-detected-head">
          <p className="hint">{t('lib.detectNone')}</p>
          {dismiss}
        </div>
      </div>
    );
  }
  return (
    <div className="lib-detected">
      <div className="lib-detected-head">
        <span className="muted">{t('lib.sourceLocal')}</span>
        {dismiss}
      </div>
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
  const model = useStore((s) => s.model);
  const activeVariant = useStore((s) => s.materialVariant);
  const selection = useStore((s) => s.selection);
  const tree = useStore((s) => s.tree);
  const materialVersion = useStore((s) => s.materialVersion);
  const custom = useStore((s) => s.customMaterials);
  const libraries = useStore((s) => s.libraries);
  const libraryAccess = useStore((s) => s.libraryAccess);
  const libraryScans = useStore((s) => s.libraryScans);
  const [source, setSource] = useState<Source>('presets');
  const [filter, setFilter] = useState<Filter>('all');
  const [applySame, setApplySame] = useState(false);
  const onApply = applySame ? applyMaterialToMatchingSelection : applyMaterialToSelection;

  useEffect(() => void refreshLibraries(), []);
  // 选中的材质库被移除后回到预设
  useEffect(() => {
    if (source !== 'presets' && source !== 'mine' && !libraries.some((l) => l.id === source)) setSource('presets');
  }, [libraries, source]);

  const target = useMemo(() => (selection !== null ? findTreeNode(tree, selection) : null), [tree, selection]);
  const current = useMemo(() => getSelectedMaterial(), [selection, materialVersion]);
  const currentThumb = useThumbnail(current);
  const presets = useMemo(() => PRESET_MATERIALS.filter((m) => filter === 'all' || m.category === filter), [filter]);
  const canReference = getPlatform().libraries.canReference;
  const detected = useStore((s) => s.detectedLibraries);

  const activeLib = source !== 'presets' && source !== 'mine' ? libraries.find((l) => l.id === source) : undefined;
  const SourceIcon = source === 'presets' ? Palette : source === 'mine' ? Bookmark : Folder;
  const sourceLabel = source === 'presets' ? t('lib.presets') : source === 'mine' ? t('lib.mine') : activeLib?.name ?? '';
  const sourceCount =
    source === 'presets'
      ? PRESET_MATERIALS.length
      : source === 'mine'
        ? custom.length
        : activeLib
          ? libraryScans[activeLib.id]?.materials.length
          : undefined;

  return (
    <div className="info-body material-body">
      {model?.materialVariants && model.materialVariants.length > 0 && (
        <section>
          <div className="section-head">{t('material.variants')}</div>
          <div className="chip-tabs variant-chips">
            <button
              type="button"
              className={cls('chip-tab', activeVariant === null && 'active')}
              onClick={() => setMaterialVariant(null)}
            >
              {t('material.variantDefault')}
            </button>
            {model.materialVariants.map((name, idx) => (
              <button
                key={`${name}-${idx}`}
                type="button"
                className={cls('chip-tab', activeVariant === idx && 'active')}
                onClick={() => setMaterialVariant(idx)}
              >
                {name}
              </button>
            ))}
          </div>
        </section>
      )}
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
          <div className="spacer" />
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
        </div>

        <div className="lib-source-row">
          <Menu
            className="lib-source-anchor"
            menuClassName="lib-source-menu"
            align="start"
            trigger={({ open, toggle }) => (
              <button type="button" className={cls('lib-source-trigger', open && 'open')} onClick={toggle}>
                <SourceIcon size={14} />
                <span className="lib-source-name">{sourceLabel}</span>
                {sourceCount !== undefined && <span className="tab-count">{sourceCount}</span>}
                <ChevronDown size={14} className={cls('lib-source-chevron', open && 'open')} />
              </button>
            )}
          >
            {(close) => (
              <>
                <MenuLabel>{t('lib.sourceBuiltin')}</MenuLabel>
                <MenuItem
                  icon={<Palette size={14} />}
                  label={t('lib.presets')}
                  hint={String(PRESET_MATERIALS.length)}
                  checked={source === 'presets'}
                  onClick={() => {
                    setSource('presets');
                    close();
                  }}
                />
                <MenuItem
                  icon={<Bookmark size={14} />}
                  label={t('lib.mine')}
                  hint={custom.length ? String(custom.length) : undefined}
                  checked={source === 'mine'}
                  onClick={() => {
                    setSource('mine');
                    close();
                  }}
                />
                {libraries.length > 0 && (
                  <>
                    <MenuSeparator />
                    <MenuLabel>{t('lib.sourceLocal')}</MenuLabel>
                    {libraries.map((l) => {
                      const cnt = libraryScans[l.id]?.materials.length;
                      const locked = libraryAccess[l.id] === false;
                      return (
                        <MenuItem
                          key={l.id}
                          icon={locked ? <KeyRound size={14} /> : <Folder size={14} />}
                          label={l.name}
                          hint={cnt !== undefined ? String(cnt) : undefined}
                          checked={source === l.id}
                          onClick={() => {
                            setSource(l.id);
                            close();
                          }}
                        />
                      );
                    })}
                  </>
                )}
                <MenuSeparator />
                <MenuItem
                  icon={<FolderPlus size={14} />}
                  label={t('lib.add')}
                  onClick={async () => {
                    close();
                    const id = await addLibrary();
                    if (id) setSource(id);
                  }}
                />
                <MenuItem
                  icon={<ScanSearch size={14} />}
                  label={detected === 'searching' ? t('lib.detecting') : t('lib.detect')}
                  onClick={() => {
                    close();
                    if (detected !== 'searching') void detectLibraries();
                  }}
                />
              </>
            )}
          </Menu>
          <IconButton
            label={t('lib.add')}
            tipSide="none"
            className="sm lib-source-add"
            onClick={async () => {
              const id = await addLibrary();
              if (id) setSource(id);
            }}
          >
            <FolderPlus size={14} />
          </IconButton>
        </div>

        {detected && detected !== 'searching' && (
          <DetectedLibraries
            detected={detected}
            t={t}
            onAdded={(id) => setSource(id)}
          />
        )}

        {target && (
          <div className="mat-batch-row">
            <button type="button" className={cls('toggle-chip', applySame && 'on')} onClick={() => setApplySame((v) => !v)}>
              <Layers size={12} />
              {t('material.applySame')}
            </button>
          </div>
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
            <MaterialGrid list={presets} t={t} activeId={current?.id} onApply={onApply} />
          </>
        )}

        {source === 'mine' && (
          <>
            {custom.length ? (
              <MaterialGrid
                list={custom}
                t={t}
                activeId={current?.id}
                onApply={onApply}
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

        {source !== 'presets' && source !== 'mine' && <LibraryView id={source} t={t} activeId={current?.id} onApply={onApply} />}

        {source === 'presets' && <p className="hint">{canReference ? t('lib.addHint') : t('lib.addHintCopy')}</p>}
      </section>
    </div>
  );
}
