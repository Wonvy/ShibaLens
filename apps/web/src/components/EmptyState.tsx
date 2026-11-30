import { FolderOpen, ShieldCheck } from 'lucide-react';
import { FORMATS } from '@shibalens/loaders';
import { openUrl, pickAndOpen } from '../actions';
import type { MessageKey } from '../i18n';
import { useT } from '../store';
import { Logo } from './icons';
import { RecentGrid } from './Recent';

const SAMPLES: { key: MessageKey; file: string; format: string }[] = [
  { key: 'sample.cabin', file: 'cabin.skp', format: 'SKP' },
  { key: 'sample.robot', file: 'robot-arm.glb', format: 'glTF' },
  { key: 'sample.gearbox', file: 'gearbox.obj', format: 'OBJ' },
  { key: 'sample.bracket', file: 'bracket.stl', format: 'STL' },
  { key: 'sample.plate', file: 'plate.dxf', format: 'DXF' },
];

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
