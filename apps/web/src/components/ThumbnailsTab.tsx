import {
  ChevronDown,
  ChevronRight,
  Copy,
  FolderOpen,
  Image,
  RefreshCw,
  Search,
  X,
} from 'lucide-react';
import {
  getPlatform,
  type FormatThumbnailEntry,
  type ThumbnailHandlerInfo,
  type ThumbnailHandlerSource,
  type ThumbnailInspection,
} from '@shibalens/platform';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { copyText } from '../actions';
import { type MessageKey } from '../i18n';
import { toast, useT } from '../store';
import { cls, IconButton } from './ui';

type FilterMode = 'all' | 'configured' | 'unconfigured' | 'cad' | '3d';

const SOURCE_KEYS: Record<ThumbnailHandlerSource, MessageKey> = {
  extension: 'thumb.src.extension',
  userChoice: 'thumb.src.userChoice',
  progId: 'thumb.src.progId',
  systemAssoc: 'thumb.src.systemAssoc',
  openWith: 'thumb.src.openWith',
  wildcard: 'thumb.src.wildcard',
  quicklook: 'thumb.src.quicklook',
  thumbnailer: 'thumb.src.thumbnailer',
};

function baseName(path: string): string {
  return path.split(/[\\/]/).pop() ?? path;
}

function statusClass(active: ThumbnailHandlerInfo | null): string {
  if (!active) return 'none';
  if (!active.fileExists) return 'err';
  if (active.source === 'wildcard') return 'warn';
  return 'ok';
}

function PathActions({ path, fileExists }: { path: string; fileExists: boolean }) {
  const t = useT();
  const reveal = getPlatform().revealInFolder;
  return (
    <span className="thumb-path-actions">
      <button
        type="button"
        className="btn ghost sm thumb-action-btn"
        title={t('thumb.copyPath')}
        onClick={async () => {
          if (await copyText(path)) toast('success', 'thumb.copied');
        }}
      >
        <Copy size={12} />
        {t('thumb.copyPath')}
      </button>
      {reveal && fileExists && (
        <button
          type="button"
          className="btn ghost sm thumb-action-btn"
          title={t('thumb.reveal')}
          onClick={() => void reveal(path)}
        >
          <FolderOpen size={12} />
          {t('thumb.reveal')}
        </button>
      )}
    </span>
  );
}

export function ThumbnailsTab() {
  const t = useT();
  const inspect = getPlatform().inspectThumbnails;
  const [data, setData] = useState<ThumbnailInspection | null>(null);
  const [loading, setLoading] = useState<boolean>(!!inspect);
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useState<FilterMode>('all');
  const [programFilter, setProgramFilter] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});

  const load = useCallback(async () => {
    if (!inspect) return;
    setLoading(true);
    setError(null);
    try {
      const res = await inspect();
      setData(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, [inspect]);

  useEffect(() => {
    let active = true;
    if (!inspect) return;
    setLoading(true);
    setError(null);
    inspect()
      .then((res) => {
        if (active) setData(res);
      })
      .catch((err) => {
        if (active) setError(err instanceof Error ? err.message : String(err));
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [inspect]);

  const stats = useMemo(() => {
    const entries = data?.entries ?? [];
    let dedicated = 0;
    let wildcard = 0;
    const progCounts = new Map<string, { count: number; wildcardOnly: boolean }>();

    for (const e of entries) {
      if (!e.active) continue;
      if (e.active.source === 'wildcard') {
        wildcard++;
      } else {
        dedicated++;
      }
      const prev = progCounts.get(e.active.program);
      if (prev) {
        prev.count++;
        if (e.active.source !== 'wildcard') prev.wildcardOnly = false;
      } else {
        progCounts.set(e.active.program, {
          count: 1,
          wildcardOnly: e.active.source === 'wildcard',
        });
      }
    }

    const programs = Array.from(progCounts.entries())
      .map(([name, meta]) => ({ name, ...meta }))
      .sort((a, b) => {
        if (a.wildcardOnly !== b.wildcardOnly) return a.wildcardOnly ? 1 : -1;
        return b.count - a.count || a.name.localeCompare(b.name);
      });

    return { total: entries.length, dedicated, wildcard, programs };
  }, [data]);

  const filtered = useMemo(() => {
    const entries = data?.entries ?? [];
    const q = query.trim().toLowerCase();
    return entries.filter((entry) => {
      if (filter === 'configured' && !entry.active) return false;
      if (filter === 'unconfigured' && entry.active) return false;
      if (filter === 'cad' && entry.category !== 'cad') return false;
      if (filter === '3d' && entry.category !== '3d') return false;
      if (programFilter && entry.active?.program !== programFilter) return false;
      if (!q) return true;
      return (
        entry.ext.toLowerCase().includes(q) ||
        entry.label.toLowerCase().includes(q) ||
        (entry.progId?.toLowerCase().includes(q) ?? false) ||
        (entry.active?.program.toLowerCase().includes(q) ?? false) ||
        (entry.active?.description?.toLowerCase().includes(q) ?? false) ||
        (entry.active?.binaryPath?.toLowerCase().includes(q) ?? false) ||
        entry.alternates.some(
          (a) =>
            a.program.toLowerCase().includes(q) ||
            (a.binaryPath?.toLowerCase().includes(q) ?? false),
        )
      );
    });
  }, [data, filter, programFilter, query]);

  if (!inspect) {
    return (
      <section className="thumb-section">
        <div className="thumb-web-notice">
          <div className="thumb-web-icon">
            <Image size={24} />
          </div>
          <h4>{t('thumb.webOnlyTitle')}</h4>
          <p className="hint">{t('thumb.webOnlyHint')}</p>
        </div>
      </section>
    );
  }

  const toggleExpand = (ext: string) =>
    setExpanded((prev) => ({ ...prev, [ext]: !prev[ext] }));

  return (
    <section className="thumb-section">
      <div className="thumb-head">
        <div>
          <h3>
            <Image size={16} />
            {t('thumb.title')}
          </h3>
          <p className="hint thumb-subtitle">{t('thumb.subtitle')}</p>
        </div>
        <button
          type="button"
          className="btn sm"
          disabled={loading}
          onClick={() => void load()}
        >
          <RefreshCw size={14} className={cls(loading && 'spin')} />
          {t('thumb.refresh')}
        </button>
      </div>

      {data && (
        <div className="thumb-stats">
          <span>
            {t('thumb.stats', { total: stats.total, dedicated: stats.dedicated })}
            {stats.wildcard > 0 && t('thumb.statsWildcard', { count: stats.wildcard })}
          </span>
        </div>
      )}

      {stats.programs.length > 0 && (
        <div className="thumb-programs-wrap">
          <span className="thumb-programs-label">{t('thumb.programs')}</span>
          <div className="thumb-programs">
            {stats.programs.map((p) => (
              <button
                key={p.name}
                type="button"
                className={cls(
                  'thumb-prog-pill',
                  p.wildcardOnly && 'wildcard',
                  programFilter === p.name && 'active',
                )}
                onClick={() =>
                  setProgramFilter((cur) => (cur === p.name ? null : p.name))
                }
              >
                <span>{p.name}</span>
                <span className="thumb-prog-count">{p.count}</span>
              </button>
            ))}
          </div>
        </div>
      )}

      <div className="thumb-controls">
        <div className="chip-tabs">
          {(
            [
              ['all', 'thumb.filterAll'],
              ['configured', 'thumb.filterConfigured'],
              ['unconfigured', 'thumb.filterUnconfigured'],
              ['cad', 'thumb.filterCad'],
              ['3d', 'thumb.filter3d'],
            ] as const
          ).map(([id, key]) => (
            <button
              key={id}
              type="button"
              className={cls('chip-tab', filter === id && 'active')}
              onClick={() => setFilter(id)}
            >
              {t(key)}
            </button>
          ))}
        </div>

        <div className="thumb-search">
          <Search size={14} />
          <input
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={t('thumb.search')}
          />
          {query && (
            <IconButton
              label={t('common.close')}
              onClick={() => setQuery('')}
              tipSide="none"
              className="sm"
            >
              <X size={12} />
            </IconButton>
          )}
        </div>
      </div>

      {loading && !data ? (
        <div className="thumb-empty">{t('thumb.loading')}</div>
      ) : error ? (
        <div className="thumb-empty error">{t('thumb.error', { detail: error })}</div>
      ) : filtered.length === 0 ? (
        <div className="thumb-empty">{t('thumb.noMatch')}</div>
      ) : (
        <div className="thumb-list">
          {filtered.map((entry) => (
            <FormatRow
              key={entry.ext}
              entry={entry}
              isOpen={!!expanded[entry.ext]}
              onToggle={() => toggleExpand(entry.ext)}
            />
          ))}
        </div>
      )}

      {data && (
        <p className="hint">
          {data.platform === 'windows' ? t('thumb.hintWindows') : t('thumb.hintOther')}
        </p>
      )}
    </section>
  );
}

function FormatRow({
  entry,
  isOpen,
  onToggle,
}: {
  entry: FormatThumbnailEntry;
  isOpen: boolean;
  onToggle: () => void;
}) {
  const t = useT();
  const active = entry.active;
  const dot = statusClass(active);

  return (
    <div className={cls('thumb-item', isOpen && 'open')}>
      <button type="button" className="thumb-row" onClick={onToggle} aria-expanded={isOpen}>
        <span className="thumb-chevron">
          {isOpen ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
        </span>
        <code className="thumb-ext">{entry.ext}</code>
        <span className="thumb-meta">
          <span className="thumb-label">{entry.label}</span>
          <span className={cls('thumb-cat', entry.category)}>{entry.category.toUpperCase()}</span>
          {entry.supportedByApp && (
            <span className="badge accent">{t('thumb.appSupported')}</span>
          )}
        </span>
        <span className="thumb-handler">
          <span className="thumb-handler-main">
            <span className={cls('thumb-dot', dot)} />
            <span className={cls('thumb-program', !active && 'muted')}>
              {active ? active.program : t('thumb.none')}
            </span>
            {active?.source === 'wildcard' && (
              <span className="badge subtle">{t('thumb.wildcard')}</span>
            )}
            {active && !active.fileExists && (
              <span className="badge warn">{t('thumb.missing')}</span>
            )}
            {entry.alternates.length > 0 && (
              <span className="badge subtle">
                {t('thumb.alternatesBadge', { count: entry.alternates.length })}
              </span>
            )}
          </span>
          {active?.binaryPath && (
            <span className="thumb-dll" title={active.binaryPath}>
              {baseName(active.binaryPath)}
            </span>
          )}
        </span>
      </button>

      {isOpen && (
        <div className="thumb-detail">
          <dl className="thumb-dl">
            {active && (
              <>
                <div>
                  <dt>{t('thumb.detailProgram')}</dt>
                  <dd>{active.program}</dd>
                </div>
                {active.company && (
                  <div>
                    <dt>{t('thumb.detailCompany')}</dt>
                    <dd>{active.company}</dd>
                  </div>
                )}
                {active.description && (
                  <div>
                    <dt>{t('thumb.detailDesc')}</dt>
                    <dd>{active.description}</dd>
                  </div>
                )}
                <div>
                  <dt>{t('thumb.detailInterface')}</dt>
                  <dd>
                    {active.kind} · {t(SOURCE_KEYS[active.source])}
                    {active.sourceDetail ? ` (${active.sourceDetail})` : ''}
                  </dd>
                </div>
              </>
            )}
            {entry.progId && (
              <div>
                <dt>{t('thumb.detailProgId')}</dt>
                <dd className="mono">{entry.progId}</dd>
              </div>
            )}
            {active?.clsid && (
              <div>
                <dt>{t('thumb.detailClsid')}</dt>
                <dd className="mono">{active.clsid}</dd>
              </div>
            )}
            {active?.binaryPath && (
              <div className="full">
                <dt>{t('thumb.detailPath')}</dt>
                <dd className="thumb-path-cell">
                  <code className="thumb-path">{active.binaryPath}</code>
                  <PathActions path={active.binaryPath} fileExists={active.fileExists} />
                </dd>
              </div>
            )}
          </dl>

          {entry.alternates.length > 0 && (
            <div className="thumb-alternates">
              <div className="thumb-alternates-title">{t('thumb.alternatesTitle')}</div>
              {entry.alternates.map((alt, i) => (
                <div key={`${alt.clsid ?? alt.program}-${i}`} className="thumb-alt-row">
                  <div className="thumb-alt-head">
                    <span className={cls('thumb-dot', statusClass(alt))} />
                    <b>{alt.program}</b>
                    <span className="muted">
                      {alt.kind} · {t(SOURCE_KEYS[alt.source])}
                      {alt.sourceDetail ? ` (${alt.sourceDetail})` : ''}
                    </span>
                    {!alt.fileExists && (
                      <span className="badge warn">{t('thumb.missing')}</span>
                    )}
                  </div>
                  {alt.binaryPath && (
                    <div className="thumb-path-cell">
                      <code className="thumb-path">{alt.binaryPath}</code>
                      <PathActions path={alt.binaryPath} fileExists={alt.fileExists} />
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
