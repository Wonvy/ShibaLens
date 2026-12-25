import { AlertTriangle, CheckCircle2, Info, Upload, X, XCircle } from 'lucide-react';
import { cancelLoading, toggleProjection } from '../actions';
import { dismissToast, useStore, useT } from '../store';
import { formatSize } from '../format';
import { cls } from './ui';

export function LoadingOverlay() {
  const t = useT();
  const loading = useStore((s) => s.loading);
  if (!loading) return null;
  return (
    <div className="overlay">
      <div className="panel loading-card" role="status" aria-live="polite">
        <div className="spinner" />
        <div className="loading-name" title={loading.fileName}>
          {loading.fileName}
        </div>
        <div className="muted">{t(`loading.${loading.stage}`)}</div>
        <div className={cls('progress', loading.ratio === undefined && 'indeterminate')}>
          <div style={loading.ratio !== undefined ? { width: `${Math.round(loading.ratio * 100)}%` } : undefined} />
        </div>
        <button type="button" className="btn ghost sm" onClick={cancelLoading}>
          {t('loading.cancel')}
        </button>
      </div>
    </div>
  );
}

export function DropOverlay() {
  const t = useT();
  return (
    <div className="drop-overlay">
      <Upload size={36} />
      <div>{t('drop.title')}</div>
    </div>
  );
}

const TOAST_ICONS = { info: Info, success: CheckCircle2, warn: AlertTriangle, error: XCircle };

export function Toasts() {
  const t = useT();
  const toasts = useStore((s) => s.toasts);
  return (
    <div className="toasts" aria-live="polite">
      {toasts.map((toast) => {
        const Icon = TOAST_ICONS[toast.kind];
        return (
          <div key={toast.id} className={cls('panel toast', toast.kind)}>
            <Icon size={17} />
            <span>{t(toast.key, toast.params)}</span>
            {toast.action && (
              <button
                type="button"
                className="btn primary sm"
                onClick={() => {
                  dismissToast(toast.id);
                  toast.action?.run();
                }}
              >
                {t(toast.action.key)}
              </button>
            )}
            <button type="button" className="toast-close" onClick={() => dismissToast(toast.id)} aria-label={t('common.close')}>
              <X size={14} />
            </button>
          </div>
        );
      })}
    </div>
  );
}

export function StatusBar() {
  const t = useT();
  const lang = useStore((s) => s.lang);
  const model = useStore((s) => s.model);
  const stats = useStore((s) => s.stats);
  const projection = useStore((s) => s.projection);
  if (!model || !stats) return null;
  const nf = new Intl.NumberFormat(lang);
  return (
    <div className="panel status-bar">
      <span className="badge">{model.format}</span>
      <span>{t('status.parts', { count: nf.format(stats.parts) })}</span>
      <span className="dot" />
      {stats.triangles > 0 && (
        <>
          <span>{t('status.triangles', { count: nf.format(stats.triangles) })}</span>
          <span className="dot" />
        </>
      )}
      {stats.segments > 0 && (
        <>
          <span>{t('status.segments', { count: nf.format(stats.segments) })}</span>
          <span className="dot" />
        </>
      )}
      {stats.points > 0 && (
        <>
          <span>{t('status.points', { count: nf.format(stats.points) })}</span>
          <span className="dot" />
        </>
      )}
      <span>{formatSize(stats.size, model.unit, lang)}</span>
      <span className="dot" />
      <button type="button" className="status-toggle" onClick={toggleProjection} title={`${t('view.projection')} (P)`}>
        {t(projection === 'perspective' ? 'view.perspective' : 'view.orthographic')}
      </button>
    </div>
  );
}
