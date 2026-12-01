import type { ExportQuality } from '@shibalens/core';
import { ArrowLeft, ExternalLink, FileDown, Monitor, PanelsTopLeft, Smartphone, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { buildExportPageBlob, saveExportedPage } from '../actions';
import { setState, useStore, useT } from '../store';
import { cls, IconButton, Segmented } from './ui';

/** 导出交互式展示网页（HTML）配置弹窗 + 内嵌全屏实时预览 */
export function ExportPageDialog() {
  const t = useT();
  const open = useStore((s) => s.exportPageOpen);
  const model = useStore((s) => s.model);
  const displayMode = useStore((s) => s.displayMode);
  const projection = useStore((s) => s.projection);
  const explode = useStore((s) => s.explode);
  const bookmarksMap = useStore((s) => s.bookmarks);
  const bookmarks = model ? bookmarksMap[model.name] ?? [] : [];

  const [title, setTitle] = useState('');
  const [subtitle, setSubtitle] = useState('');
  const [quality, setQuality] = useState<ExportQuality>('balanced');
  const [busy, setBusy] = useState<'preview' | 'save' | null>(null);
  const [stage, setStage] = useState<'geometry' | 'pack' | null>(null);
  const [device, setDevice] = useState<'desktop' | 'mobile'>('desktop');
  const [preview, setPreview] = useState<{ url: string; blob: Blob; name: string } | null>(null);
  const dialogRef = useRef<HTMLDivElement>(null);

  const clearPreview = () => {
    setDevice('desktop');
    setPreview((prev) => {
      if (prev) URL.revokeObjectURL(prev.url);
      return null;
    });
  };

  const close = () => {
    clearPreview();
    setState({ exportPageOpen: false });
  };

  useEffect(() => {
    if (!open) {
      clearPreview();
      return;
    }
    setTitle(model?.name ?? '');
    dialogRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      if (preview) clearPreview();
      else close();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, model?.name, preview]);

  if (!open || !model) return null;

  const opts = () => ({
    title: title.trim() || model.name,
    subtitle: subtitle.trim() || undefined,
    includeBookmarks: true,
    quality,
    onStage: (s: 'geometry' | 'pack') => setStage(s),
    features: {
      explode: !model.flat,
      viewCube: !model.flat,
      screenshot: true,
      annotations: true,
      partsList: false,
      guide: true,
    },
  });

  const runPreview = async () => {
    setBusy('preview');
    try {
      const built = await buildExportPageBlob(opts());
      if (!built) return;
      clearPreview();
      setPreview({ url: URL.createObjectURL(built.blob), blob: built.blob, name: built.name });
    } finally {
      setBusy(null);
      setStage(null);
    }
  };

  const runSave = async () => {
    setBusy('save');
    try {
      if (preview) {
        await saveExportedPage(preview.blob, preview.name);
        close();
        return;
      }
      const built = await buildExportPageBlob(opts());
      if (!built) return;
      await saveExportedPage(built.blob, built.name);
      close();
    } finally {
      setBusy(null);
      setStage(null);
    }
  };

  const stageLabel = stage === 'geometry' ? t('page.stageGeometry') : stage === 'pack' ? t('page.stagePack') : null;

  if (preview) {
    const sizeText =
      preview.blob.size >= 1048576
        ? `${(preview.blob.size / 1048576).toFixed(1)} MB`
        : `${Math.max(1, Math.round(preview.blob.size / 1024))} KB`;
    return (
      <div className="page-preview-overlay" role="dialog" aria-modal="true" aria-label={t('page.dialogTitle')}>
        <div className="page-preview-bar">
          <button type="button" className="btn sm" onClick={clearPreview}>
            <ArrowLeft size={14} />
            {t('page.previewBack')}
          </button>
          <b>{preview.name}</b>
          <span className="badge subtle">{sizeText}</span>
          <div className="spacer" />
          <Segmented<'desktop' | 'mobile'>
            size="sm"
            value={device}
            onChange={setDevice}
            options={[
              { value: 'desktop', label: t('page.previewDesktop'), icon: <Monitor size={14} />, text: t('page.previewDesktop') },
              { value: 'mobile', label: t('page.previewMobile'), icon: <Smartphone size={14} />, text: t('page.previewMobile') },
            ]}
          />
          <button type="button" className="btn primary sm" disabled={busy !== null} onClick={() => void runSave()}>
            <FileDown size={14} />
            {t('page.download')}
          </button>
        </div>
        <div className={cls('page-preview-stage', device === 'mobile' && 'is-mobile')}>
          <iframe className="page-preview-frame" title={preview.name} src={preview.url} />
        </div>
      </div>
    );
  }

  return (
    <div className="dialog-backdrop" onPointerDown={(e) => e.target === e.currentTarget && close()}>
      <div className="panel dialog" role="dialog" aria-modal="true" aria-label={t('page.dialogTitle')} tabIndex={-1} ref={dialogRef}>
        <div className="dialog-head">
          <PanelsTopLeft size={17} />
          <b>{t('page.dialogTitle')}</b>
          <div className="spacer" />
          <IconButton label={t('common.close')} onClick={close} tipSide="none">
            <X size={18} />
          </IconButton>
        </div>

        <div className="dialog-body">
          <div className="export-summary">
            <span className="muted">{t('page.dialogSummary')}</span>
            <div className="export-badges">
              <span className="badge">{t(`mode.${displayMode}`)}</span>
              <span className="badge subtle">{t(projection === 'perspective' ? 'view.perspective' : 'view.orthographic')}</span>
              {!model.flat && explode > 0 && <span className="badge subtle">{t('toolbar.explode')} {Math.round(explode * 100)}%</span>}
              {bookmarks.length > 0 && <span className="badge subtle">{t('bookmark.title')} {bookmarks.length}</span>}
            </div>
          </div>

          <section>
            <div className="setting-row">
              <span className="slider-label">{t('page.dialogName')}</span>
              <input className="text-input" value={title} onChange={(e) => setTitle(e.target.value)} style={{ flex: 1 }} />
            </div>
            <div className="setting-row" style={{ marginTop: 8 }}>
              <span className="slider-label">{t('page.dialogSubtitle')}</span>
              <input
                className="text-input"
                value={subtitle}
                placeholder={t('page.dialogSubtitlePh')}
                onChange={(e) => setSubtitle(e.target.value)}
                style={{ flex: 1 }}
              />
            </div>
            <div className="setting-row" style={{ marginTop: 10 }}>
              <span className="slider-label">{t('page.quality')}</span>
              <Segmented<ExportQuality>
                size="sm"
                value={quality}
                onChange={setQuality}
                options={[
                  { value: 'compact', label: t('page.qualityCompact') },
                  { value: 'balanced', label: t('page.qualityBalanced') },
                  { value: 'high', label: t('page.qualityHigh') },
                ]}
              />
            </div>
            <div className="muted" style={{ fontSize: 12, marginTop: 6 }}>
              {t('page.qualityHint')}
            </div>
          </section>

          <div className="export-actions">
            <button type="button" className="btn" disabled={busy !== null} onClick={() => void runPreview()}>
              <ExternalLink size={15} />
              {busy === 'preview' && stageLabel ? stageLabel : t('page.preview')}
            </button>
            <button type="button" className="btn primary" disabled={busy !== null} onClick={() => void runSave()}>
              <FileDown size={15} />
              {busy === 'save' && stageLabel ? stageLabel : t('page.download')}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
