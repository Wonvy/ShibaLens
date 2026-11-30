import { Check, Download, FileDown, Keyboard, Languages, Palette, Shapes, Trash, Upload, X } from 'lucide-react';
import type { MeshQuality } from '@shibalens/loaders';
import { useEffect, useRef } from 'react';
import { getPlatform } from '@shibalens/platform';
import {
  checkForUpdates,
  exportCurrentLanguage,
  exportLanguageTemplate,
  importLanguagePack,
  installUpdate,
  removeLanguagePack,
  setLanguage,
  setQuality,
  setThemePref,
} from '../actions';
import { listLanguages, type MessageKey } from '../i18n';
import { setState, useStore, useT } from '../store';
import { THEME_PREFS } from '../theme';
import { THEME_ICONS } from './TopBar';
import { cls, IconButton, Segmented } from './ui';

const SHORTCUTS: [string, MessageKey][] = [
  ['Ctrl / ⌘ + O', 'shortcut.open'],
  ['F', 'shortcut.fit'],
  ['1 – 5', 'shortcut.modes'],
  ['E', 'shortcut.explode'],
  ['M', 'shortcut.measure'],
  ['P', 'shortcut.projection'],
  ['H', 'shortcut.hide'],
  ['I', 'shortcut.isolate'],
  ['U', 'shortcut.showAll'],
  ['Esc', 'shortcut.deselect'],
];

export function SettingsDialog() {
  const t = useT();
  const open = useStore((s) => s.settingsOpen);
  const themePref = useStore((s) => s.themePref);
  const lang = useStore((s) => s.lang);
  const customPacks = useStore((s) => s.customPacks);
  const quality = useStore((s) => s.quality);
  const update = useStore((s) => s.update);
  const dialogRef = useRef<HTMLDivElement>(null);

  const close = () => setState({ settingsOpen: false });

  useEffect(() => {
    if (!open) return;
    dialogRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') close();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open]);

  if (!open) return null;

  return (
    <div className="dialog-backdrop" onPointerDown={(e) => e.target === e.currentTarget && close()}>
      <div className="panel dialog" role="dialog" aria-modal="true" aria-label={t('settings.title')} tabIndex={-1} ref={dialogRef}>
        <div className="dialog-head">
          <b>{t('settings.title')}</b>
          <div className="spacer" />
          <IconButton label={t('common.close')} onClick={close} tipSide="none">
            <X size={18} />
          </IconButton>
        </div>

        <div className="dialog-body">
          <section>
            <h3>
              <Palette size={16} />
              {t('settings.theme')}
            </h3>
            <div className="theme-grid">
              {THEME_PREFS.map((p) => {
                const Icon = THEME_ICONS[p];
                return (
                  <button key={p} type="button" className={cls('theme-card', themePref === p && 'active')} onClick={() => setThemePref(p)}>
                    <span className={`theme-preview preview-${p}`}>
                      <span className="pv-panel" />
                      <span className="pv-panel small" />
                      <span className="pv-cube" />
                    </span>
                    <span className="theme-name">
                      <Icon size={14} />
                      {t(`theme.${p}`)}
                    </span>
                    {p === 'texture' && <span className="theme-desc">{t('theme.textureDesc')}</span>}
                  </button>
                );
              })}
            </div>
          </section>

          <section>
            <h3>
              <Languages size={16} />
              {t('settings.language')}
            </h3>
            <div className="lang-list">
              {listLanguages(customPacks).map((l) => (
                <div key={l.code} className={cls('lang-row', lang === l.code && 'active')}>
                  <button type="button" className="lang-pick" onClick={() => setLanguage(l.code)}>
                    <span className="radio">{lang === l.code && <Check size={12} />}</span>
                    <span className="lang-name">{l.name}</span>
                    <span className="lang-code">{l.code}</span>
                    {l.builtin && !l.imported && <span className="badge subtle">{t('lang.builtin')}</span>}
                    {l.imported && <span className="badge accent">{l.builtin ? t('lang.overrides') : t('lang.custom')}</span>}
                  </button>
                  {l.imported && (
                    <IconButton label={t('lang.remove')} onClick={() => removeLanguagePack(l.code)} tipSide="none" className="sm">
                      <Trash size={14} />
                    </IconButton>
                  )}
                </div>
              ))}
            </div>
            <div className="button-row">
              <button type="button" className="btn" onClick={() => void importLanguagePack()}>
                <Upload size={15} />
                {t('lang.import')}
              </button>
              <button type="button" className="btn" onClick={() => void exportCurrentLanguage()}>
                <Download size={15} />
                {t('lang.export')}
              </button>
              <button type="button" className="btn ghost" onClick={() => void exportLanguageTemplate()}>
                <FileDown size={15} />
                {t('lang.exportTemplate')}
              </button>
            </div>
            <p className="hint">{t('settings.languageHint')}</p>
          </section>

          <section>
            <h3>
              <Shapes size={16} />
              {t('settings.cad')}
            </h3>
            <div className="setting-row">
              <span>{t('settings.quality')}</span>
              <Segmented<MeshQuality>
                size="sm"
                value={quality}
                onChange={setQuality}
                options={(['draft', 'normal', 'fine'] as const).map((q) => ({ value: q, label: t(`quality.${q}`) }))}
              />
            </div>
            <p className="hint">{t('settings.qualityHint')}</p>
          </section>

          <section>
            <h3>
              <Keyboard size={16} />
              {t('settings.shortcuts')}
            </h3>
            <dl className="shortcuts">
              {SHORTCUTS.map(([keys, label]) => (
                <div key={label}>
                  <dt>
                    <kbd>{keys}</kbd>
                  </dt>
                  <dd>{t(label)}</dd>
                </div>
              ))}
            </dl>
            <p className="hint">{t('shortcut.mouse')}</p>
          </section>

          <section>
            <h3>{t('settings.about')}</h3>
            <div className="setting-row">
              <span>
                ShibaLens · {t('about.version', { version: __APP_VERSION__ })} · {getPlatform().kind === 'desktop' ? t('about.desktop') : t('about.web')}
              </span>
              {getPlatform().updater &&
                (update.state === 'available' ? (
                  <button type="button" className="btn primary sm" onClick={() => void installUpdate()}>
                    {t('update.install')} {update.version}
                  </button>
                ) : update.state === 'installing' ? (
                  <span className="muted">{t('update.installing', { percent: update.progress === null ? '' : `${Math.round(update.progress * 100)}%` })}</span>
                ) : (
                  <button type="button" className="btn sm" disabled={update.state === 'checking'} onClick={() => void checkForUpdates()}>
                    {update.state === 'checking' ? t('update.checking') : t('update.check')}
                  </button>
                ))}
            </div>
            {!getPlatform().updater && <p className="hint">{t('update.webHint')}</p>}
            {update.state === 'none' && <p className="hint">{t('update.none')}</p>}
            <p className="hint">{t('settings.aboutText')}</p>
          </section>
        </div>
      </div>
    </div>
  );
}
