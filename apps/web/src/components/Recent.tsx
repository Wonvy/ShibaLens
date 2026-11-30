import { Box, History, Trash, X } from 'lucide-react';
import type { RecentEntry } from '@shibalens/platform';
import { clearRecent, openRecent, removeRecent } from '../actions';
import { useStore, useT } from '../store';
import { cls, IconButton, Menu, MenuItem, MenuLabel, MenuSeparator } from './ui';

export function relativeTime(ts: number, lang: string): string {
  const rtf = new Intl.RelativeTimeFormat(lang, { numeric: 'auto' });
  const sec = Math.round((ts - Date.now()) / 1000);
  const abs = Math.abs(sec);
  if (abs < 60) return rtf.format(sec, 'second');
  if (abs < 3600) return rtf.format(Math.round(sec / 60), 'minute');
  if (abs < 86400) return rtf.format(Math.round(sec / 3600), 'hour');
  if (abs < 86400 * 30) return rtf.format(Math.round(sec / 86400), 'day');
  return new Date(ts).toLocaleDateString(lang);
}

function RecentCard({ entry }: { entry: RecentEntry }) {
  const t = useT();
  const lang = useStore((s) => s.lang);
  return (
    <div className={cls('recent-card', !entry.available && 'unavailable')}>
      <button type="button" className="recent-open" onClick={() => void openRecent(entry.id)} title={entry.fileNames.join(', ')}>
        <span className="recent-thumb">{entry.thumbnail ? <img src={entry.thumbnail} alt="" /> : <Box size={22} />}</span>
        <span className="recent-name">{entry.name}</span>
        <span className="recent-meta">
          {entry.format && <span className="badge">{entry.format}</span>}
          {relativeTime(entry.openedAt, lang)}
        </span>
      </button>
      <button type="button" className="recent-remove" aria-label={t('recent.remove')} title={t('recent.remove')} onClick={() => void removeRecent(entry.id)}>
        <X size={13} />
      </button>
    </div>
  );
}

/** 欢迎页上的最近打开 */
export function RecentGrid() {
  const t = useT();
  const recent = useStore((s) => s.recent);
  if (!recent.length) return null;
  return (
    <div className="empty-section">
      <div className="section-label-row">
        <span className="section-label">{t('recent.title')}</span>
        <button type="button" className="link-btn" onClick={() => void clearRecent()}>
          {t('recent.clear')}
        </button>
      </div>
      <div className="recent-grid">
        {recent.slice(0, 8).map((e) => (
          <RecentCard key={e.id} entry={e} />
        ))}
      </div>
    </div>
  );
}

/** 工具栏上的最近打开菜单 */
export function RecentMenu() {
  const t = useT();
  const lang = useStore((s) => s.lang);
  const recent = useStore((s) => s.recent);
  return (
    <Menu
      align="start"
      trigger={({ open, toggle }) => (
        <IconButton label={t('toolbar.recent')} active={open} onClick={toggle} tipSide={open ? 'none' : 'bottom'}>
          <History size={18} />
        </IconButton>
      )}
    >
      {(close) => (
        <>
          <MenuLabel>{t('recent.title')}</MenuLabel>
          {recent.length === 0 && <div className="menu-empty">{t('recent.empty')}</div>}
          {recent.map((e) => (
            <MenuItem
              key={e.id}
              icon={e.thumbnail ? <img className="menu-thumb" src={e.thumbnail} alt="" /> : <Box size={15} />}
              label={e.name}
              hint={relativeTime(e.openedAt, lang)}
              onClick={() => {
                close();
                void openRecent(e.id);
              }}
            />
          ))}
          {recent.length > 0 && (
            <>
              <MenuSeparator />
              <MenuItem
                icon={<Trash size={15} />}
                label={t('recent.clear')}
                onClick={() => {
                  close();
                  void clearRecent();
                }}
              />
            </>
          )}
        </>
      )}
    </Menu>
  );
}
