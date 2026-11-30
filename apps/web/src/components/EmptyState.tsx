import { FolderOpen, ShieldCheck, Smartphone } from 'lucide-react';
import { useEffect, useState } from 'react';
import { FORMATS } from '@shibalens/loaders';
import { fetchShareInfo, openUrl, pickAndOpen, type ShareInfo } from '../actions';
import type { MessageKey } from '../i18n';
import { setState, useT } from '../store';
import { Logo } from './icons';
import { RecentGrid } from './Recent';
import { QrImage } from './ShareDialog';

const SAMPLES: { key: MessageKey; file: string; format: string }[] = [
  { key: 'sample.cabin', file: 'cabin.skp', format: 'SKP' },
  { key: 'sample.cabinet', file: 'cabinet.skp', format: 'SKP' },
  { key: 'sample.robot', file: 'robot-arm.glb', format: 'glTF' },
  { key: 'sample.gearbox', file: 'gearbox.obj', format: 'OBJ' },
  { key: 'sample.bracket', file: 'bracket.stl', format: 'STL' },
  { key: 'sample.plate', file: 'plate.dxf', format: 'DXF' },
];

/** 在运行服务的电脑上打开时，欢迎页直接给出局域网二维码，手机一扫就能打开 */
function PhoneQr() {
  const t = useT();
  const [info, setInfo] = useState<ShareInfo | null>(null);
  useEffect(() => {
    void fetchShareInfo().then(setInfo);
  }, []);
  const url = info?.isHost ? info.lan[0] : undefined;
  if (!url) return null;
  return (
    <div className="empty-section phone-qr">
      <QrImage text={url} size={124} />
      <div className="phone-qr-text">
        <div className="section-label with-icon">
          <Smartphone size={14} />
          {t('empty.phoneTitle')}
        </div>
        <p className="hint">{t('empty.phoneHint')}</p>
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
  return (
    <div className="empty-state">
      <div className="panel empty-card">
        <Logo size={56} />
        <h1>{t('empty.title')}</h1>
        <p className="muted with-icon">
          <ShieldCheck size={15} />
          {t('empty.subtitle')}
        </p>
        <button type="button" className="btn primary lg" onClick={() => void pickAndOpen()}>
          <FolderOpen size={18} />
          {t('empty.open')}
        </button>

        <RecentGrid />

        <PhoneQr />

        <div className="empty-section">
          <div className="section-label">{t('empty.samples')}</div>
          <div className="sample-grid">
            {SAMPLES.map((s) => (
              <button key={s.file} type="button" className="sample-card" onClick={() => void openUrl(`${base}samples/${s.file}`)}>
                <span>{t(s.key)}</span>
                <span className="badge">{s.format}</span>
              </button>
            ))}
          </div>
        </div>

        <div className="empty-section">
          <div className="section-label">{t('empty.formats')}</div>
          <div className="format-chips">
            {FORMATS.map((f) => (
              <span key={f.id} className="chip" title={f.extensions.map((e) => `.${e}`).join(' ')}>
                {f.label}
              </span>
            ))}
          </div>
          <p className="hint">{t('empty.multiHint')}</p>
        </div>
      </div>
    </div>
  );
}
