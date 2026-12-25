import { ClipboardCopy, FileDown, FileSpreadsheet, FileText, Layers3, Search, X } from 'lucide-react';
import { memo, useEffect, useMemo, useRef, useState } from 'react';
import type { PartGroup, PartsReport } from '@shibalens/core';
import { copyToShibaCad, exportBomCsv, exportBomPdf, exportPartsDxf, focusObject, partThumbnail, selectGroup, setPartsMode } from '../actions';
import { formatNumber, formatSize, groupLabel, materialName, scaleOf, suffixOf } from '../format';
import { DEFAULT_PANEL_WIDTHS, setState, useStore, useT } from '../store';
import { PartsIcon } from './icons';
import { cls, IconButton, Menu, MenuItem, MenuSeparator, ResizeHandle } from './ui';

// ───────────────────────── 缩略图：排队渲染，每帧只花十几毫秒 ─────────────────────────

const queue: (() => void)[] = [];
let pumping = false;

function enqueue(job: () => void): void {
  queue.push(job);
  if (!pumping) pump();
}

function pump(): void {
  pumping = true;
  requestAnimationFrame(() => {
    const start = performance.now();
    while (queue.length && performance.now() - start < 12) queue.shift()!();
    if (queue.length) pump();
    else pumping = false;
  });
}

const PartThumb = memo(function PartThumb({ group, report }: { group: number; report: PartsReport }) {
  const [url, setUrl] = useState('');
  useEffect(() => {
    let alive = true;
    setUrl('');
    enqueue(() => {
      if (alive) setUrl(partThumbnail(group, 128, 96));
    });
    return () => {
      alive = false;
    };
  }, [group, report]);
  return <div className="part-thumb">{url && <img src={url} alt="" draggable={false} />}</div>;
});

// ───────────────────────── 清单 ─────────────────────────

interface Section {
  key: string;
  kind: 'board' | 'other';
  thickness?: number;
  groups: PartGroup[];
}

/** 板件按厚度分段，其他零件一段（清单本身已经按这个顺序排好） */
function sectionsOf(groups: PartGroup[]): Section[] {
  const out: Section[] = [];
  for (const g of groups) {
    const last = out[out.length - 1];
    if (g.kind === 'board') {
      const t = g.size[2];
      if (last?.kind === 'board' && Math.abs((last.thickness ?? 0) - t) <= Math.max(t * 1e-3, 1e-9)) last.groups.push(g);
      else out.push({ key: `b${out.length}`, kind: 'board', thickness: t, groups: [g] });
    } else if (last?.kind === 'other') last.groups.push(g);
    else out.push({ key: 'other', kind: 'other', groups: [g] });
  }
  return out;
}

/** 左侧面板：零件清单（打开时模型平铺开） */
export function PartsPanel() {
  const t = useT();
  const report = useStore((s) => s.partsReport);
  const panelWidths = useStore((s) => s.panelWidths);
  const analyzing = useStore((s) => s.partsAnalyzing);
  const model = useStore((s) => s.model);
  const lang = useStore((s) => s.lang);
  const selection = useStore((s) => s.selection);
  const [query, setQuery] = useState('');
  const listRef = useRef<HTMLDivElement>(null);
  const unit = model?.unit ?? 'unknown';

  const selectedGroup = useMemo(() => {
    if (!report || selection === null) return -1;
    return report.parts.find((p) => p.id === selection)?.group ?? -1;
  }, [report, selection]);

  // 在三维视图里点了零件：清单滚到那一种
  useEffect(() => {
    if (selectedGroup < 0) return;
    listRef.current?.querySelector(`[data-group="${selectedGroup}"]`)?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }, [selectedGroup]);

  const filtered = useMemo(() => {
    if (!report) return [];
    const q = query.trim().toLowerCase();
    if (!q) return report.groups;
    return report.groups.filter((g) => g.code.toLowerCase() === q || [groupLabel(g, t), ...g.names].some((n) => n.toLowerCase().includes(q)));
  }, [report, query, t]);
  const sections = useMemo(() => sectionsOf(filtered), [filtered]);

  const totals = useMemo(() => {
    if (!report) return null;
    const s = scaleOf(unit);
    const metric = suffixOf(unit) === 'mm';
    let area = 0;
    for (const g of report.groups) if (g.kind === 'board') area += g.size[0] * g.size[1] * g.ids.length;
    // 公制显示 m²，英制 ft²，未知单位显示原始数值
    const value = metric ? (area * s * s) / 1e6 : suffixOf(unit) === 'in' ? area / 144 : area;
    const label = metric ? 'm²' : suffixOf(unit) === 'in' ? 'ft²' : '²';
    return { kinds: report.groups.length, pieces: report.parts.length, area: `${formatNumber(value, lang, 2)} ${label}` };
  }, [report, unit, lang]);

  const thicknessText = (v: number) => {
    const suffix = suffixOf(unit);
    return `${formatNumber(v * scaleOf(unit), lang)}${suffix ? ` ${suffix}` : ''}`;
  };

  return (
    <aside className="panel side-panel left parts-panel" style={{ width: panelWidths.left }}>
      <ResizeHandle
        side="left"
        value={panelWidths.left}
        defaultValue={DEFAULT_PANEL_WIDTHS.left}
        min={220}
        max={520}
        label={t('panel.resize')}
        onChange={(left) => setState({ panelWidths: { ...panelWidths, left } })}
      />
      <div className="panel-head">
        <PartsIcon size={17} />
        <b>{t('parts.title')}</b>
        {totals && <span className="muted">{t('parts.piecesCount', { count: totals.pieces })}</span>}
        <div className="spacer" />
        <Menu
          align="end"
          trigger={({ open, toggle }) => (
            <IconButton label={t('parts.export')} active={open} onClick={toggle} tipSide="none" className="sm" disabled={!report?.groups.length}>
              <FileDown size={15} />
            </IconButton>
          )}
        >
          {(close) => (
            <>
              <MenuItem icon={<ClipboardCopy size={16} />} label={t('parts.copyCad')} onClick={() => (close(), void copyToShibaCad('all'))} />
              <MenuItem icon={<FileDown size={16} />} label={t('parts.exportDxf')} onClick={() => (close(), void exportPartsDxf('all'))} />
              <div className="menu-note">{t('parts.exportDxfHint')}</div>
              <MenuSeparator />
              <MenuItem icon={<FileSpreadsheet size={16} />} label={t('parts.exportCsv')} onClick={() => (close(), void exportBomCsv())} />
              <MenuItem icon={<FileText size={16} />} label={t('parts.exportPdf')} onClick={() => (close(), void exportBomPdf())} />
              <div className="menu-note">{t('parts.exportPdfHint')}</div>
            </>
          )}
        </Menu>
        <IconButton label={t('common.close')} onClick={() => void setPartsMode(false)} tipSide="none" className="sm">
          <X size={15} />
        </IconButton>
      </div>

      {!report && analyzing !== null && (
        <div className="parts-loading">
          <div className="spinner" />
          <span>{t('parts.analyzing')}</span>
          <div className="progress">
            <div style={{ width: `${Math.round(analyzing * 100)}%` }} />
          </div>
        </div>
      )}

      {report && totals && (
        <>
          <div className="parts-summary">
            <div>
              <span>{t('parts.kinds')}</span>
              <b>{formatNumber(totals.kinds, lang, 0)}</b>
            </div>
            <div>
              <span>{t('parts.pieces')}</span>
              <b>{formatNumber(totals.pieces, lang, 0)}</b>
            </div>
            <div>
              <span>{t('parts.boardArea')}</span>
              <b>{totals.area}</b>
            </div>
          </div>
          <label className="search">
            <Search size={14} />
            <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder={t('parts.search')} spellCheck={false} />
            {query && (
              <button type="button" className="search-clear" aria-label={t('common.close')} onClick={() => setQuery('')}>
                <X size={13} />
              </button>
            )}
          </label>
          <div className="parts-list" ref={listRef}>
            {sections.map((sec) => (
              <section key={sec.key}>
                <div className="parts-section-head">
                  {sec.kind === 'board' ? <PartsIcon size={13} /> : <Layers3 size={13} />}
                  <span>{sec.kind === 'board' ? t('parts.sectionBoard', { thickness: thicknessText(sec.thickness ?? 0) }) : t('parts.sectionOther')}</span>
                  <div className="spacer" />
                  <span className="parts-section-count">
                    {t('parts.sectionCount', { kinds: sec.groups.length, pieces: sec.groups.reduce((n, g) => n + g.ids.length, 0) })}
                  </span>
                </div>
                {sec.groups.map((g) => (
                  <button
                    key={g.index}
                    type="button"
                    data-group={g.index}
                    className={cls('part-card', g.index === selectedGroup && 'selected')}
                    onClick={() => selectGroup(g)}
                    onDoubleClick={() => focusObject(selection !== null && g.ids.includes(selection) ? selection : g.ids[0])}
                    title={g.names.length > 1 ? g.names.join(' / ') : undefined}
                  >
                    <PartThumb group={g.index} report={report} />
                    <div className="part-main">
                      <div className="part-title">
                        <span className="part-code">{g.code}</span>
                        <span className="part-name">{groupLabel(g, t)}</span>
                      </div>
                      <div className="part-size">{formatSize(g.size, unit, lang)}</div>
                      <div className="part-meta">
                        {g.materials.length > 0 && <span className="part-chip">{materialName(g.materials[0], t)}</span>}
                        {g.features === 'both' && (
                          <span className="part-chip warn" title={t('parts.bothSidesTip')}>
                            {t('parts.bothSides')}
                          </span>
                        )}
                        {g.names.length > 1 && <span className="part-chip subtle">{t('parts.moreNames', { count: g.names.length })}</span>}
                      </div>
                    </div>
                    <div className="part-qty-col">
                      <div className="part-qty">
                        <small>×</small>
                        {g.ids.length}
                      </div>
                      <span
                        role="button"
                        tabIndex={-1}
                        className="part-copy-btn"
                        title={t('parts.copyOneCad')}
                        aria-label={t('parts.copyOneCad')}
                        onClick={(e) => {
                          e.stopPropagation();
                          void copyToShibaCad('group', g.index);
                        }}
                      >
                        <ClipboardCopy size={13} />
                      </span>
                    </div>
                  </button>
                ))}
              </section>
            ))}
            {report.groups.length === 0 && <p className="empty-hint">{t('parts.empty')}</p>}
            {report.groups.length > 0 && sections.length === 0 && <p className="empty-hint">{t('parts.noMatch')}</p>}
          </div>
          <div className="parts-foot">{unit === 'unknown' ? t('parts.unitUnknown') : t('parts.sizeHint')}</div>
        </>
      )}
    </aside>
  );
}
