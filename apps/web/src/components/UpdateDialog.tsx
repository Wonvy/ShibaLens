import { Fragment, useEffect, useRef, type ReactNode } from 'react';
import { ArrowDownToLine, ExternalLink, Loader2, MessageCircle, RotateCw, SkipForward, X } from 'lucide-react';
import { getPlatform } from '@shibalens/platform';
import {
  closeUpdateDialog,
  installUpdate,
  openExternalUrl,
  openUpdateReleasePage,
  skipUpdateVersion,
} from '../actions';
import { useStore, useT } from '../store';
import { AD_CONTACT_WECHAT, UPDATE_DIALOG_AD, type UpdateAdSlotConfig } from '../updateAd';
import { IconButton } from './ui';

interface UpdateDialogProps {
  adSlot?: UpdateAdSlotConfig;
}

export function UpdateDialog({ adSlot = UPDATE_DIALOG_AD }: UpdateDialogProps) {
  const t = useT();
  const open = useStore((s) => s.updateDialogOpen);
  const update = useStore((s) => s.update);
  const dialogRef = useRef<HTMLDivElement>(null);

  const hasVersion =
    update.state === 'available' ||
    update.state === 'downloading' ||
    update.state === 'ready' ||
    update.state === 'installing' ||
    (update.state === 'error' && Boolean(update.version));

  const installing = update.state === 'installing';
  const downloading = update.state === 'downloading';
  const busy = installing || downloading;

  useEffect(() => {
    if (!open) return;
    dialogRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !installing) closeUpdateDialog();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, installing]);

  if (!open || !hasVersion) return null;

  const latestVersion = update.version!;
  const notes = update.notes;
  const publishedDate = update.date;
  const currentVersion = typeof __APP_VERSION__ !== 'undefined' ? __APP_VERSION__ : '0.0.0';
  const canAutoUpdate = Boolean(getPlatform().updater);

  const showProgress = update.state === 'downloading' || update.state === 'installing' || update.state === 'ready';
  const progressRatio =
    update.state === 'ready'
      ? 1
      : update.state === 'downloading' || update.state === 'installing'
        ? update.progress
        : null;
  const pct = progressRatio === null ? null : Math.max(0, Math.min(100, Math.round(progressRatio * 100)));

  const phaseLabel =
    update.state === 'ready'
      ? t('update.readyShort')
      : update.state === 'installing'
        ? t('update.installingPhase')
        : t('update.downloadingPhase');

  const errorMsg = update.state === 'error' ? update.error : null;

  return (
    <div
      className="dialog-backdrop"
      onPointerDown={(e) => {
        if (e.target === e.currentTarget && !installing) closeUpdateDialog();
      }}
    >
      <div
        className="panel dialog update-dialog"
        role="dialog"
        aria-modal="true"
        aria-label={t('update.dialogTitle')}
        tabIndex={-1}
        ref={dialogRef}
      >
        <div className="dialog-head update-dialog-head">
          <ArrowDownToLine size={16} className="update-head-icon" />
          <b>{t('update.dialogTitle')}</b>
          <div className="spacer" />
          <IconButton label={t('common.close')} disabled={installing} onClick={closeUpdateDialog} tipSide="none" className="sm">
            <X size={17} />
          </IconButton>
        </div>

        <div className="update-dialog-body">
          <UpdateAdSlotBanner ad={adSlot} />

          <div className="update-version-card">
            <span className="update-version-change">
              {t('update.versionChange', { cur: currentVersion, latest: latestVersion })}
            </span>
            {publishedDate && (
              <span className="update-published-at">
                {t('update.publishedAt', { date: publishedDate.slice(0, 10) })}
              </span>
            )}
          </div>

          <div className="update-notes-box select-text">
            <ReleaseNotesView notes={notes} emptyText={t('update.notesEmpty')} />
          </div>

          {showProgress && (
            <div className="update-progress-wrap">
              <div className="update-progress-meta">
                <span>{phaseLabel}</span>
                {pct !== null && <span className="update-progress-pct">{pct}%</span>}
              </div>
              <div className={`update-progress-track${pct === null ? ' indeterminate' : ''}`}>
                <div className="update-progress-fill" style={pct === null ? undefined : { width: `${pct}%` }} />
              </div>
            </div>
          )}

          {errorMsg && <div className="update-error-box">{errorMsg}</div>}

          <div className="update-footer">
            <button
              type="button"
              className="btn ghost sm update-skip-btn"
              disabled={busy}
              onClick={() => skipUpdateVersion(latestVersion)}
            >
              <SkipForward size={13} />
              <span>{t('update.skipVersion')}</span>
            </button>

            <div className="update-footer-right">
              <button type="button" className="btn ghost sm" disabled={installing} onClick={closeUpdateDialog}>
                {t('update.later')}
              </button>

              {canAutoUpdate ? (
                <button
                  type="button"
                  className="btn primary sm"
                  disabled={busy}
                  onClick={() => void installUpdate()}
                >
                  {busy ? (
                    <Loader2 size={13} className="spin" />
                  ) : update.state === 'ready' ? (
                    <RotateCw size={13} />
                  ) : (
                    <ArrowDownToLine size={13} />
                  )}
                  <span>{t(update.state === 'ready' ? 'update.restart' : 'update.confirmInstall')}</span>
                </button>
              ) : (
                <button type="button" className="btn primary sm" onClick={() => void openUpdateReleasePage()}>
                  <ExternalLink size={13} />
                  <span>{t('update.openReleaseFull')}</span>
                </button>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

function renderInlineMarkdown(text: string): ReactNode {
  const parts = text.split(/(\*\*[^*]+\*\*|`[^`]+`)/g);
  return parts.map((part, idx) => {
    if (part.startsWith('**') && part.endsWith('**') && part.length > 4) {
      return (
        <strong key={idx} className="update-md-strong">
          {part.slice(2, -2)}
        </strong>
      );
    }
    if (part.startsWith('`') && part.endsWith('`') && part.length > 2) {
      return (
        <code key={idx} className="update-md-code">
          {part.slice(1, -1)}
        </code>
      );
    }
    return <Fragment key={idx}>{part}</Fragment>;
  });
}

function ReleaseNotesView({ notes, emptyText }: { notes?: string; emptyText: string }) {
  const trimmed = notes?.trim();
  if (!trimmed) {
    return <span className="muted">{emptyText}</span>;
  }

  const lines = trimmed.replace(/\r\n/g, '\n').split('\n');
  return (
    <div className="update-md">
      {lines.map((rawLine, idx) => {
        const line = rawLine.trim();
        if (!line) return <div key={idx} className="update-md-gap" />;
        if (line === '---' || line === '***') return <hr key={idx} className="update-md-hr" />;
        if (line.startsWith('### ')) {
          return (
            <div key={idx} className="update-md-h3">
              {renderInlineMarkdown(line.slice(4))}
            </div>
          );
        }
        if (line.startsWith('## ') || line.startsWith('# ')) {
          return (
            <div key={idx} className="update-md-h2">
              {renderInlineMarkdown(line.replace(/^#{1,2}\s+/, ''))}
            </div>
          );
        }
        if (line.startsWith('- ') || line.startsWith('* ')) {
          return (
            <div key={idx} className="update-md-li">
              <span className="update-md-dot" />
              <span className="update-md-li-text">{renderInlineMarkdown(line.slice(2))}</span>
            </div>
          );
        }
        return (
          <p key={idx} className="update-md-p">
            {renderInlineMarkdown(line)}
          </p>
        );
      })}
    </div>
  );
}

function UpdateAdSlotBanner({ ad }: { ad: UpdateAdSlotConfig }) {
  const t = useT();
  const customImage = ad.imageUrl.trim();
  const linkUrl = ad.linkUrl.trim();
  const clickable = /^https?:\/\//i.test(linkUrl);

  if (customImage) {
    const inner = (
      <>
        <img
          src={customImage}
          alt={ad.title?.trim() || t('update.adForRent')}
          draggable={false}
          className="update-ad-img"
        />
        <span className="update-ad-tag">{t('update.adTag')}</span>
        {clickable && (
          <span className="update-ad-visit">
            <ExternalLink size={10} />
            <span>{t('update.adVisit')}</span>
          </span>
        )}
      </>
    );

    if (clickable) {
      return (
        <button
          type="button"
          onClick={() => void openExternalUrl(linkUrl)}
          title={ad.title?.trim() || linkUrl}
          className="update-ad-slot is-image is-clickable"
        >
          {inner}
        </button>
      );
    }

    return (
      <div title={ad.title?.trim() || t('update.adTag')} className="update-ad-slot is-image">
        {inner}
      </div>
    );
  }

  const placeholderBody = (
    <div className="update-ad-placeholder-body">
      <div className="update-ad-title-row">
        <span className="update-ad-title">{t('update.adForRent')}</span>
        <span className="update-ad-ratio">16:9</span>
      </div>
      <div className="update-ad-contact select-text">
        <MessageCircle size={13} className="update-ad-mail-icon" />
        <span>{t('update.adWechat', { wechat: AD_CONTACT_WECHAT })}</span>
      </div>
    </div>
  );

  if (clickable) {
    return (
      <button
        type="button"
        onClick={() => void openExternalUrl(linkUrl)}
        title={ad.title?.trim() || linkUrl}
        className="update-ad-slot is-placeholder is-clickable"
      >
        {placeholderBody}
        <span className="update-ad-visit is-soft">
          <ExternalLink size={10} />
          <span>{t('update.adVisit')}</span>
        </span>
      </button>
    );
  }

  return <div className="update-ad-slot is-placeholder">{placeholderBody}</div>;
}
