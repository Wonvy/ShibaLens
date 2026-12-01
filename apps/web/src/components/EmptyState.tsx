import { FolderOpen, ShieldCheck, Smartphone, Trash2, X } from 'lucide-react';
import { useEffect, useState } from 'react';
import { FORMATS } from '@shibalens/loaders';
import { fetchShareInfo, openUrl, pickAndOpen } from '../actions';
import type { MessageKey } from '../i18n';
import { setState, useStore, useT } from '../store';
import { Logo } from './icons';
import { RecentGrid } from './Recent';
import { QrImage } from './ShareDialog';
import { cls } from './ui';

const SAMPLES: { key: MessageKey; file: string; format: string }[] = [
  { key: 'sample.cabin', file: 'cabin.skp', format: 'SKP' },
  { key: 'sample.cabinet', file: 'cabinet.skp', format: 'SKP' },
  { key: 'sample.robot', file: 'robot-arm.glb', format: 'glTF' },
  { key: 'sample.gearbox', file: 'gearbox.obj', format: 'OBJ' },
  { key: 'sample.bracket', file: 'bracket.stl', format: 'STL' },
  { key: 'sample.plate', file: 'plate.dxf', format: 'DXF' },
];

/** 在运行服务的电脑上打开时，欢迎页直接给出局域网二维码，手机一扫就能打开 */
function PhoneQr({ urls, index, onSelect }: { urls: string[]; index: number; onSelect: (i: number) => void }) {
  const t = useT();
  const url = urls[Math.min(index, urls.length - 1)];
  if (!url) return null;
  return (
    <div className="phone-qr">
      <QrImage text={url} size={92} />
      <div className="phone-qr-text">
        <div className="section-label with-icon">
          <Smartphone size={14} />
          {t('empty.phoneTitle')}
        </div>
        <p className="hint">{t('empty.phoneHint')}</p>
        {urls.length > 1 && (
          <div className="phone-qr-ips" title={t('empty.switchLan')}>
            {urls.map((u, i) => (
              <button key={u} type="button" className={cls('chip-tab', i === index && 'active')} onClick={() => onSelect(i)}>
                {new URL(u).hostname}
              </button>
            ))}
          </div>
        )}
        <code>{url}</code>
        <button type="button" className="link-btn" onClick={() => setState({ shareOpen: true })}>
          {t('empty.moreShare')}
        </button>
      </div>
    </div>
  );
}

export function EmptyState() {
  const t = useT();
  const base = import.meta.env.BASE_URL;
  const hiddenSamples = useStore((s) => s.hiddenSamples);
  const [lanUrls, setLanUrls] = useState<string[]>([]);
  const [lanIndex, setLanIndex] = useState(0);

  useEffect(() => {
    let alive = true;
    void fetchShareInfo().then((info) => {
      if (!alive) return;
      setLanUrls(info?.isHost ? info.lan : []);
    });
    return () => {
      alive = false;
    };
  }, []);

  const visibleSamples = SAMPLES.filter((s) => !hiddenSamples.includes(s.file));

  return (
    <div className="empty-state">
      <div className="empty-shell">
        <div className="empty-hero">
          <Logo size={54} />
          <h1>{t('empty.title')}</h1>
          <p className="muted with-icon">
            <ShieldCheck size={15} />
            {t('empty.subtitle')}
          </p>
          <button type="button" className="btn primary lg" onClick={() => void pickAndOpen()}>
            <FolderOpen size={18} />
            {t('empty.open')}
          </button>
        </div>

        <RecentGrid />

        {visibleSamples.length > 0 && (
          <div className="empty-section">
            <div className="section-label-row">
              <span className="section-label">{t('empty.samples')}</span>
              <button
                type="button"
                className="link-btn with-icon"
                onClick={() => setState({ hiddenSamples: SAMPLES.map((s) => s.file) })}
              >
                <Trash2 size={12} />
                {t('empty.clearSamples')}
              </button>
            </div>
            <div className="sample-grid">
              {visibleSamples.map((s) => (
                <div key={s.file} className="sample-item">
                  <button type="button" className="sample-card" onClick={() => void openUrl(`${base}samples/${s.file}`)}>
                    <span className="sample-name">{t(s.key)}</span>
                    <span className="badge">{s.format}</span>
                  </button>
                  <button
                    type="button"
                    className="sample-remove"
                    aria-label={t('empty.removeSample')}
                    title={t('empty.removeSample')}
                    onClick={() => setState({ hiddenSamples: [...hiddenSamples, s.file] })}
                  >
                    <X size={12} />
                  </button>
                </div>
              ))}
            </div>
          </div>
        )}

        <div className={`empty-section empty-footer${lanUrls.length ? ' has-qr' : ''}`}>
          <div className="empty-formats">
            <div className="section-label">{t('empty.formats')}</div>
            <div className="format-chips">
              {FORMATS.map((f) => (
                <span key={f.id} className="chip" title={f.extensions.map((e) => `.${e}`).join(' ')}>
                  {f.label}
                </span>
              ))}
            </div>
            <div className="empty-formats-foot">
              <p className="hint">{t('empty.multiHint')}</p>
              {hiddenSamples.length > 0 && (
                <button type="button" className="link-btn restore-samples-btn" onClick={() => setState({ hiddenSamples: [] })}>
                  {t('empty.restoreSamples')}
                </button>
              )}
            </div>
          </div>
          {lanUrls.length > 0 && <PhoneQr urls={lanUrls} index={lanIndex} onSelect={setLanIndex} />}
        </div>
      </div>
    </div>
  );
}
