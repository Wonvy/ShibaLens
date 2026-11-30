import { Check, Link2, MousePointer2, Pencil } from 'lucide-react';
import { useEffect, useState } from 'react';
import type { MessageKey } from '../i18n';
import { describeAgent, getSelf, setSelfName, type PresenceClient } from '../presence';
import { useStore, useT } from '../store';
import { isShareHost, setSyncEnabled, setSyncFollow } from '../sync';
import { Avatar } from './Avatar';
import { relativeTime } from './Recent';
import { cls } from './ui';

const VIA_COLOR: Record<PresenceClient['via'], string> = { host: '#2f6bff', lan: '#12a150', public: '#e08a00' };
const TRANSLATED: Record<string, MessageKey> = {
  androidPhone: 'presence.androidPhone',
  androidTablet: 'presence.androidTablet',
  wechat: 'presence.wechat',
  qq: 'presence.qq',
};

function PresenceCard({ client, isSelf }: { client: PresenceClient; isSelf: boolean }) {
  const t = useT();
  const lang = useStore((s) => s.lang);
  const [editing, setEditing] = useState(false);
  const [name, setName] = useState(client.name);
  const agent = client.userAgent ? describeAgent(client.userAgent) : null;
  const tr = (v: string) => (TRANSLATED[v] ? t(TRANSLATED[v]) : v);
  const hasDetails = client.ip !== undefined;

  return (
    <div className="panel presence-card" onClick={(e) => e.stopPropagation()}>
      <div className="presence-head">
        <Avatar id={client.id} name={client.name} size={44} />
        <div className="presence-title">
          {editing ? (
            <form
              className="presence-rename"
              onSubmit={(e) => {
                e.preventDefault();
                setSelfName(name);
                setEditing(false);
              }}
            >
              <input className="text-input" value={name} maxLength={40} autoFocus onChange={(e) => setName(e.target.value)} placeholder={t('presence.namePlaceholder')} />
              <button type="submit" className="icon-btn sm" aria-label={t('presence.rename')}>
                <Check size={14} />
              </button>
            </form>
          ) : (
            <b>
              {client.name}
              {isSelf && <span className="badge accent">{t('presence.you')}</span>}
              {isSelf && (
                <button type="button" className="link-btn" onClick={() => setEditing(true)} aria-label={t('presence.rename')}>
                  <Pencil size={12} />
                </button>
              )}
            </b>
          )}
          <span className="via-badge" style={{ ['--via' as string]: VIA_COLOR[client.via] }}>
            {t(`presence.via.${client.via}`)}
          </span>
        </div>
      </div>
      <dl className="fields">
        {hasDetails && (
          <>
            <dt>{t('presence.ip')}</dt>
            <dd>
              <code>{client.ip || '—'}</code>
            </dd>
            <dt>{t('presence.device')}</dt>
            <dd>{agent ? `${tr(agent.device)} · ${tr(agent.browser)}` : '—'}</dd>
            <dt>{t('presence.model')}</dt>
            <dd>{client.model || t('presence.noModel')}</dd>
          </>
        )}
        <dt>{t('presence.since')}</dt>
        <dd>{relativeTime(client.connectedAt, lang)}</dd>
      </dl>
      {!hasDetails && <p className="hint">{t('presence.hostOnly')}</p>}
    </div>
  );
}

/** 最近这么久内有操作的人头像保持点亮 */
const ACTIVE_MS = 2500;

/** 正在操作的人（访客 id → 是否点亮），到时间自动熄灭 */
function useActive(): (id: string) => boolean {
  const active = useStore((s) => s.presenceActive);
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const latest = Math.max(0, ...Object.values(active));
    const wait = latest + ACTIVE_MS - Date.now();
    setNow(Date.now());
    if (wait <= 0) return;
    const timer = window.setTimeout(() => setNow(Date.now()), wait + 20);
    return () => clearTimeout(timer);
  }, [active]);
  return (id) => now - (active[id] ?? 0) < ACTIVE_MS;
}

/** 工具栏上的在线头像：悬停（触屏上点按）显示详情；有人在操作时头像亮起来 */
export function PresenceBar() {
  const t = useT();
  const clients = useStore((s) => s.presence);
  const isActive = useActive();
  const [openId, setOpenId] = useState<string | null>(null);
  if (!clients.length) return null;
  const selfId = getSelf().id;
  // 自己排最后，其他人按进入时间
  const sorted = [...clients.filter((c) => c.id !== selfId), ...clients.filter((c) => c.id === selfId)];
  const shown = sorted.slice(0, 5);
  const more = sorted.length - shown.length;
  return (
    <div className="presence-bar" aria-label={t('presence.online', { count: clients.length })} onMouseLeave={() => setOpenId(null)}>
      {shown.map((c) => (
        <div
          key={c.id}
          className={cls('presence-item', openId === c.id && 'open', isActive(c.id) && 'active')}
          style={{ ['--via' as string]: VIA_COLOR[c.via] }}
          title={isActive(c.id) ? t('presence.activeNow', { name: c.name }) : undefined}
          onMouseEnter={() => setOpenId(c.id)}
          onClick={() => setOpenId(openId === c.id ? null : c.id)}
        >
          <Avatar id={c.id} name={c.name} size={30} ring={VIA_COLOR[c.via]} />
          {isActive(c.id) && (
            <span className="presence-active-badge" aria-hidden="true">
              <MousePointer2 size={9} />
            </span>
          )}
          {openId === c.id && <PresenceCard client={c} isSelf={c.id === selfId} />}
        </div>
      ))}
      {more > 0 && <span className="presence-more">+{more}</span>}
    </div>
  );
}

/** 画面同步开着时显示：主机点一下停止同步，访客点一下暂停 / 恢复跟随 */
export function SyncChip() {
  const t = useT();
  const sync = useStore((s) => s.sync);
  const follow = useStore((s) => s.syncFollow);
  const clients = useStore((s) => s.presence);
  const isActive = useActive();
  if (!sync) return null;
  const host = isShareHost();
  // 同步时谁在操作，一眼就能看到
  const driver = clients.find((c) => c.id !== getSelf().id && isActive(c.id));
  const label = driver && (host || follow) ? t('sync.driving', { name: driver.name }) : host ? t('sync.chipHost') : follow ? t('sync.chipFollowing') : t('sync.chipPaused');
  const tip = host ? t('sync.chipHostTip') : follow ? t('sync.chipFollowingTip') : t('sync.chipPausedTip');
  return (
    <button
      type="button"
      className={cls('sync-chip', (host || follow) && 'on')}
      data-tip={tip}
      onClick={() => (host ? void setSyncEnabled(false) : setSyncFollow(!follow))}
    >
      <Link2 size={14} />
      <span>{label}</span>
    </button>
  );
}
