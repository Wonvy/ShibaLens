import { Copy, Download, FolderOpen, Search, Terminal, Trash2 } from 'lucide-react';
import { useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import {
  clearLogs,
  formatLogsText,
  formatTimestamp,
  getLogs,
  getPlatform,
  LOG_LEVEL_WEIGHT,
  subscribeLogs,
  type LogLevel,
} from '@shibalens/platform';
import { toast, useT } from '../store';
import { cls, Segmented } from './ui';

type LevelFilter = 'all' | 'info' | 'warn' | 'error';

const FILTER_MIN: Record<LevelFilter, number> = {
  all: LOG_LEVEL_WEIGHT.debug,
  info: LOG_LEVEL_WEIGHT.info,
  warn: LOG_LEVEL_WEIGHT.warn,
  error: LOG_LEVEL_WEIGHT.error,
};

function shortTime(ts: number): string {
  const full = formatTimestamp(ts);
  return full.slice(11); // HH:MM:SS.mmm
}

function logFileName(): string {
  const d = new Date();
  const p = (n: number) => (n < 10 ? `0${n}` : `${n}`);
  return `shibalens-${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}.log`;
}

export function LogsTab() {
  const t = useT();
  const entries = useSyncExternalStore(subscribeLogs, getLogs, getLogs);
  const [filter, setFilter] = useState<LevelFilter>('all');
  const [query, setQuery] = useState('');
  const [dirPath, setDirPath] = useState<string | null>(null);

  useEffect(() => {
    const fn = getPlatform().logDir;
    if (!fn) return;
    let alive = true;
    void fn().then((p) => {
      if (alive && p) setDirPath(p);
    });
    return () => {
      alive = false;
    };
  }, []);

  const filtered = useMemo(() => {
    const minW = FILTER_MIN[filter];
    const q = query.trim().toLowerCase();
    const out = [];
    for (let i = entries.length - 1; i >= 0; i--) {
      const e = entries[i];
      if (LOG_LEVEL_WEIGHT[e.level] < minW) continue;
      if (q) {
        const hay = `${e.scope} ${e.message} ${e.detail ?? ''} ${e.stack ?? ''}`.toLowerCase();
        if (!hay.includes(q)) continue;
      }
      out.push(e);
    }
    return out;
  }, [entries, filter, query]);

  const errorCount = useMemo(() => entries.filter((e) => e.level === 'error').length, [entries]);

  const buildReport = () =>
    formatLogsText(entries, {
      Version: __APP_VERSION__,
      Platform: getPlatform().kind,
    });

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(buildReport());
      toast('success', 'logs.copied');
    } catch {
      toast('error', 'logs.copyFailed');
    }
  };

  const handleExport = async () => {
    const blob = new Blob([buildReport()], { type: 'text/plain;charset=utf-8' });
    await getPlatform().saveFile(logFileName(), blob);
    toast('success', 'logs.exported');
  };

  const handleOpenDir = async () => {
    if (!dirPath || !getPlatform().revealInFolder) return;
    await getPlatform().revealInFolder!(dirPath);
  };

  return (
    <section className="logs-tab">
      <h3>
        <Terminal size={16} />
        {t('logs.title')}
        <span className="logs-count muted">
          {t('logs.count', { shown: filtered.length, total: entries.length })}
          {errorCount > 0 && <span className="logs-err-pill">{t('logs.errors', { count: errorCount })}</span>}
        </span>
      </h3>

      <div className="logs-toolbar">
        <Segmented<LevelFilter>
          size="sm"
          value={filter}
          onChange={setFilter}
          options={[
            { value: 'all', label: t('logs.levelAll') },
            { value: 'info', label: 'Info+' },
            { value: 'warn', label: 'Warn+' },
            { value: 'error', label: 'Error' },
          ]}
        />
        <div className="logs-search">
          <Search size={13} />
          <input
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={t('logs.searchPlaceholder')}
          />
        </div>
      </div>

      <div className="logs-actions">
        <button type="button" className="btn sm" onClick={() => void handleCopy()} disabled={!entries.length}>
          <Copy size={13} />
          {t('logs.copy')}
        </button>
        <button type="button" className="btn sm" onClick={() => void handleExport()} disabled={!entries.length}>
          <Download size={13} />
          {t('logs.export')}
        </button>
        {dirPath && getPlatform().revealInFolder && (
          <button type="button" className="btn sm" onClick={() => void handleOpenDir()} title={dirPath}>
            <FolderOpen size={13} />
            {t('logs.openDir')}
          </button>
        )}
        <div className="spacer" />
        <button type="button" className="btn ghost sm" onClick={clearLogs} disabled={!entries.length}>
          <Trash2 size={13} />
          {t('logs.clear')}
        </button>
      </div>

      {dirPath && <p className="hint logs-dir-hint">{t('logs.dirHint', { path: dirPath })}</p>}

      <div className="logs-list" role="log" aria-live="off">
        {!filtered.length ? (
          <div className="logs-empty muted">{t('logs.empty')}</div>
        ) : (
          filtered.map((e) => (
            <div key={e.id} className={cls('log-row', `log-${e.level as LogLevel}`)}>
              <div className="log-head">
                <span className="log-time" title={formatTimestamp(e.ts)}>
                  {shortTime(e.ts)}
                </span>
                <span className={cls('log-badge', `log-badge-${e.level}`)}>{e.level.toUpperCase()}</span>
                <span className="log-scope">{e.scope}</span>
                <span className="log-msg">{e.message}</span>
              </div>
              {e.detail && <div className="log-detail">{e.detail}</div>}
              {e.stack && (
                <details className="log-stack-wrap">
                  <summary>{t('logs.stack')}</summary>
                  <pre className="log-stack">{e.stack}</pre>
                </details>
              )}
            </div>
          ))
        )}
      </div>
    </section>
  );
}
