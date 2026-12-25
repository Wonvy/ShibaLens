import type { Export3dFormat, Export3dQuality, UpAxis } from '@shibalens/core';
import { Box, FileDown, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { export3dModel } from '../actions';
import type { MessageKey } from '../i18n';
import { setState, useStore, useT } from '../store';
import { cls, IconButton, Segmented, Toggle } from './ui';

const FORMAT_ITEMS: { id: Export3dFormat; label: string; descKey: MessageKey; defaultUp: UpAxis; pointCloudOk?: boolean }[] = [
  { id: 'glb', label: 'GLB', descKey: 'export3d.desc.glb', defaultUp: 'Y' },
  { id: 'gltf', label: 'glTF', descKey: 'export3d.desc.gltf', defaultUp: 'Y' },
  { id: 'stl', label: 'STL', descKey: 'export3d.desc.stl', defaultUp: 'Z' },
  { id: 'obj', label: 'OBJ', descKey: 'export3d.desc.obj', defaultUp: 'Y' },
  { id: 'ply', label: 'PLY', descKey: 'export3d.desc.ply', defaultUp: 'Y', pointCloudOk: true },
  { id: '3mf', label: '3MF', descKey: 'export3d.desc.3mf', defaultUp: 'Z' },
  { id: 'usdz', label: 'USDZ', descKey: 'export3d.desc.usdz', defaultUp: 'Y' },
];

/** 多格式 3D 模型转换与导出弹窗（GLB / glTF / STL / OBJ+MTL / PLY / 3MF / USDZ） */
export function Export3dDialog() {
  const t = useT();
  const open = useStore((s) => s.export3dOpen);
  const model = useStore((s) => s.model);
  const stats = useStore((s) => s.stats);
  const selection = useStore((s) => s.selection);
  const explode = useStore((s) => s.explode);
  const lang = useStore((s) => s.lang);
  const isPointCloud = !!model?.pointCloud;

  const [format, setFormat] = useState<Export3dFormat>('glb');
  const [scope, setScope] = useState<'all' | 'selected'>('all');
  const [quality, setQuality] = useState<Export3dQuality>('original');
  const [binary, setBinary] = useState(true);
  const [includeMtl, setIncludeMtl] = useState(true);
  const [upAxis, setUpAxis] = useState<UpAxis>('Y');
  const [resetExplode, setResetExplode] = useState(true);
  const [busy, setBusy] = useState(false);
  const dialogRef = useRef<HTMLDivElement>(null);

  const close = () => {
    if (!busy) setState({ export3dOpen: false });
  };

  useEffect(() => {
    if (!open) return;
    if (isPointCloud) {
      setFormat('ply');
      setUpAxis('Y');
    }
    if (selection === null) setScope('all');
    dialogRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') close();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, isPointCloud, selection]);

  if (!open || !model) return null;

  const availableFormats = isPointCloud ? FORMAT_ITEMS.filter((f) => f.pointCloudOk) : FORMAT_ITEMS;
  const activeMeta = availableFormats.find((f) => f.id === format) ?? availableFormats[0];
  const nf = new Intl.NumberFormat(lang);

  const selectFormat = (next: Export3dFormat) => {
    setFormat(next);
    const meta = FORMAT_ITEMS.find((f) => f.id === next);
    if (meta) setUpAxis(meta.defaultUp);
  };

  const runExport = async () => {
    setBusy(true);
    try {
      const ok = await export3dModel({
        format: activeMeta.id,
        scope: selection !== null ? scope : 'all',
        quality,
        binary,
        includeMtl,
        upAxis,
        resetExplode,
      });
      if (ok) setState({ export3dOpen: false });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="dialog-backdrop" onPointerDown={(e) => e.target === e.currentTarget && close()}>
      <div
        className="panel dialog export3d-dialog"
        role="dialog"
        aria-modal="true"
        aria-label={t('export3d.title')}
        tabIndex={-1}
        ref={dialogRef}
      >
        <div className="dialog-head">
          <Box size={17} />
          <b>{t('export3d.title')}</b>
          <div className="spacer" />
          <IconButton label={t('common.close')} onClick={close} tipSide="none" disabled={busy}>
            <X size={18} />
          </IconButton>
        </div>

        <div className="dialog-body">
          <div className="export-summary">
            <span className="muted">{model.name}</span>
            <div className="export-badges">
              <span className="badge">{model.format}</span>
              {stats && stats.triangles > 0 && (
                <span className="badge subtle">{t('status.triangles', { count: nf.format(stats.triangles) })}</span>
              )}
              {stats && stats.points > 0 && (
                <span className="badge subtle">{t('status.points', { count: nf.format(stats.points) })}</span>
              )}
            </div>
          </div>

          <section>
            <div className="section-head">{t('export3d.format')}</div>
            <div className="export3d-grid">
              {availableFormats.map((f) => (
                <button
                  key={f.id}
                  type="button"
                  className={cls('export3d-card', activeMeta.id === f.id && 'active')}
                  onClick={() => selectFormat(f.id)}
                >
                  <b>.{f.id}</b>
                  <span>{f.label}</span>
                </button>
              ))}
            </div>
            <p className="hint">{t(activeMeta.descKey)}</p>
          </section>

          <section className="export3d-opts">
            {selection !== null && (
              <div className="setting-row">
                <span className="slider-label">{t('export3d.scope')}</span>
                <Segmented<'all' | 'selected'>
                  size="sm"
                  value={scope}
                  onChange={setScope}
                  options={[
                    { value: 'all', label: t('export3d.scopeAll') },
                    { value: 'selected', label: t('export3d.scopeSelected') },
                  ]}
                />
              </div>
            )}

            {(activeMeta.id === 'glb' || activeMeta.id === 'gltf') && (
              <div className="setting-row">
                <span className="slider-label">{t('export3d.quality')}</span>
                <Segmented<Export3dQuality>
                  size="sm"
                  value={quality}
                  onChange={setQuality}
                  options={[
                    { value: 'original', label: t('export3d.qualityOriginal') },
                    { value: 'high', label: t('export3d.qualityHigh') },
                    { value: 'balanced', label: t('export3d.qualityBalanced') },
                    { value: 'compact', label: t('export3d.qualityCompact') },
                  ]}
                />
              </div>
            )}

            {(activeMeta.id === 'stl' || activeMeta.id === 'ply') && (
              <div className="setting-row">
                <span className="slider-label">{t('export3d.encoding')}</span>
                <Segmented<'binary' | 'ascii'>
                  size="sm"
                  value={binary ? 'binary' : 'ascii'}
                  onChange={(v) => setBinary(v === 'binary')}
                  options={[
                    { value: 'binary', label: t('export3d.binary') },
                    { value: 'ascii', label: t('export3d.ascii') },
                  ]}
                />
              </div>
            )}

            {activeMeta.id === 'obj' && (
              <Toggle label={t('export3d.includeMtl')} checked={includeMtl} onChange={setIncludeMtl} />
            )}

            {activeMeta.id !== 'usdz' && (
              <div className="setting-row">
                <span className="slider-label">{t('export3d.upAxis')}</span>
                <Segmented<UpAxis>
                  size="sm"
                  value={upAxis}
                  onChange={setUpAxis}
                  options={[
                    { value: 'Y', label: t('view.upY') },
                    { value: 'Z', label: t('view.upZ') },
                  ]}
                />
              </div>
            )}

            {explode > 0 && (
              <Toggle label={t('export3d.resetExplode')} checked={resetExplode} onChange={setResetExplode} />
            )}
          </section>

          <div className="export-actions">
            <button type="button" className="btn" disabled={busy} onClick={close}>
              {t('common.cancel')}
            </button>
            <button type="button" className="btn primary" disabled={busy} onClick={() => void runExport()}>
              <FileDown size={15} />
              {busy ? t('export3d.exporting') : `${t('export3d.submit')} (.${activeMeta.id === 'obj' && includeMtl ? 'zip' : activeMeta.id})`}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
