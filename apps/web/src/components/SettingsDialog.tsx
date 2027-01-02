import {
  Check,
  Download,
  FileDown,
  Image,
  Info,
  Keyboard,
  Languages,
  Mouse,
  Palette,
  Shapes,
  SlidersHorizontal,
  Terminal,
  Trash,
  Upload,
  X,
} from 'lucide-react';
import type { MeshQuality } from '@shibalens/loaders';
import { useEffect, useRef } from 'react';
import { getPlatform } from '@shibalens/platform';
import {
  checkForUpdates,
  clearSkippedUpdateVersion,
  exportCurrentLanguage,
  exportLanguageTemplate,
  importLanguagePack,
  openUpdateDialog,
  removeLanguagePack,
  setAutoUpdate,
  setInvertWheel,
  setLanguage,
  setNavPreset,
  setQuality,
  setThemePref,
  triggerVersionUpdate,
} from '../actions';
import { listLanguages, type MessageKey } from '../i18n';
import { keyLabel, NAV_PRESETS, navPreset, type ViewCommand } from '../navigation';
import { setState, useStore, useT, type SettingsTab } from '../store';
import { THEME_PREFS } from '../theme';
import { LogsTab } from './LogsTab';
import { ThumbnailsTab } from './ThumbnailsTab';
import { THEME_ICONS } from './TopBar';
import { cls, IconButton, Segmented, Toggle } from './ui';

const SETTINGS_TABS: { id: SettingsTab; icon: typeof SlidersHorizontal; key: MessageKey }[] = [
  { id: 'general', icon: SlidersHorizontal, key: 'settings.tabGeneral' },
  { id: 'navigation', icon: Mouse, key: 'settings.tabNavigation' },
  { id: 'shortcuts', icon: Keyboard, key: 'settings.tabShortcuts' },
  { id: 'thumbnails', icon: Image, key: 'settings.tabThumbnails' },
  { id: 'logs', icon: Terminal, key: 'settings.tabLogs' },
  { id: 'about', icon: Info, key: 'settings.tabAbout' },
];

const SHORTCUTS: [string, MessageKey][] = [
  ['Ctrl / ⌘ + O', 'shortcut.open'],
  ['F', 'shortcut.fit'],
  ['1 – 6', 'shortcut.modes'],
  ['Q', 'shortcut.quad'],
  ['E', 'shortcut.explode'],
  ['C', 'shortcut.clip'],
  ['L', 'shortcut.parts'],
  ['M', 'shortcut.measure'],
  ['D', 'shortcut.dimension'],
  ['P', 'shortcut.projection'],
  ['H', 'shortcut.hide'],
  ['I', 'shortcut.isolate'],
  ['U', 'shortcut.showAll'],
  ['Ctrl / ⌘ + Z', 'shortcut.undo'],
  ['Ctrl / ⌘ + Y', 'shortcut.redo'],
  ['Esc', 'shortcut.deselect'],
];

const isMac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform);
const MOD_LABEL = { shift: 'Shift', ctrl: isMac ? '⌃ / ⌘' : 'Ctrl', alt: isMac ? '⌥' : 'Alt' } as const;

const COMMAND_LABEL: Record<ViewCommand, MessageKey> = {
  front: 'view.front',
  back: 'view.back',
  left: 'view.left',
  right: 'view.right',
  top: 'view.top',
  bottom: 'view.bottom',
  iso: 'view.iso',
  fitAll: 'shortcut.fit',
  fitSelection: 'nav.fitSelection',
  toggleProjection: 'shortcut.projection',
  toggleQuad: 'shortcut.quad',
  orbitLeft: 'nav.orbitLeft',
  orbitRight: 'nav.orbitRight',
  orbitUp: 'nav.orbitUp',
  orbitDown: 'nav.orbitDown',
  zoomIn: 'nav.zoomIn',
  zoomOut: 'nav.zoomOut',
};

export function SettingsDialog() {
  const t = useT();
  const open = useStore((s) => s.settingsOpen);
  const themePref = useStore((s) => s.themePref);
  const lang = useStore((s) => s.lang);
  const customPacks = useStore((s) => s.customPacks);
  const quality = useStore((s) => s.quality);
  const update = useStore((s) => s.update);
  const navId = useStore((s) => s.navPreset);
  const invertWheel = useStore((s) => s.invertWheel);
  const autoUpdate = useStore((s) => s.autoUpdate);
  const skippedUpdateVersion = useStore((s) => s.skippedUpdateVersion);
  const preset = navPreset(navId);
  const tab = useStore((s) => s.settingsTab);
  const setTab = (next: SettingsTab) => setState({ settingsTab: next });
  const dialogRef = useRef<HTMLDivElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);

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

  useEffect(() => {
    if (bodyRef.current) bodyRef.current.scrollTop = 0;
  }, [tab]);

  if (!open) return null;

  const onTabListKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
    e.preventDefault();
    const idx = SETTINGS_TABS.findIndex((x) => x.id === tab);
    const delta = e.key === 'ArrowRight' ? 1 : -1;
    const next = SETTINGS_TABS[(idx + delta + SETTINGS_TABS.length) % SETTINGS_TABS.length];
    setTab(next.id);
    const btn = e.currentTarget.querySelector<HTMLButtonElement>(`[data-tab="${next.id}"]`);
    btn?.focus();
  };

  return (
    <div className="dialog-backdrop" onPointerDown={(e) => e.target === e.currentTarget && close()}>
      <div
        className="panel dialog settings-dialog"
        role="dialog"
        aria-modal="true"
        aria-label={t('settings.title')}
        tabIndex={-1}
        ref={dialogRef}
      >
        <div className="dialog-head">
          <b>{t('settings.title')}</b>
          <div className="spacer" />
          <IconButton label={t('common.close')} onClick={close} tipSide="none">
            <X size={18} />
          </IconButton>
        </div>

        <div className="settings-tabs" role="tablist" aria-label={t('settings.title')} onKeyDown={onTabListKeyDown}>
          {SETTINGS_TABS.map(({ id, icon: Icon, key }) => (
            <button
              key={id}
              type="button"
              role="tab"
              data-tab={id}
              aria-selected={tab === id}
              tabIndex={tab === id ? 0 : -1}
              className={cls('tab', tab === id && 'active')}
              onClick={() => setTab(id)}
            >
              <Icon size={14} />
              <span>{t(key)}</span>
            </button>
          ))}
        </div>

        <div className="dialog-body" role="tabpanel" ref={bodyRef}>
          {tab === 'general' && (
            <>
              <section>
                <h3>
                  <Palette size={16} />
                  {t('settings.theme')}
                </h3>
                <div className="theme-grid">
                  {THEME_PREFS.map((p) => {
                    const Icon = THEME_ICONS[p];
                    return (
                      <button
                        key={p}
                        type="button"
                        className={cls('theme-card', themePref === p && 'active')}
                        onClick={() => setThemePref(p)}
                      >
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
                        {l.imported && (
                          <span className="badge accent">{l.builtin ? t('lang.overrides') : t('lang.custom')}</span>
                        )}
                      </button>
                      {l.imported && (
                        <IconButton
                          label={t('lang.remove')}
                          onClick={() => removeLanguagePack(l.code)}
                          tipSide="none"
                          className="sm"
                        >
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
                    options={(['draft', 'normal', 'fine'] as const).map((q) => ({
                      value: q,
                      label: t(`quality.${q}`),
                    }))}
                  />
                </div>
                <p className="hint">{t('settings.qualityHint')}</p>
              </section>
            </>
          )}

          {tab === 'navigation' && (
            <section>
              <h3>
                <Mouse size={16} />
                {t('settings.navigation')}
              </h3>
              <div className="chip-tabs nav-presets">
                {NAV_PRESETS.map((p) => (
                  <button
                    key={p.id}
                    type="button"
                    className={cls('chip-tab', navId === p.id && 'active')}
                    onClick={() => setNavPreset(p.id)}
                  >
                    {p.id === 'default' ? t('nav.default') : p.name}
                  </button>
                ))}
              </div>
              <Toggle label={t('nav.invertWheel')} checked={invertWheel} onChange={setInvertWheel} />
              <dl className="shortcuts">
                {preset.mouse.map((b) => (
                  <div key={`${b.modifier ?? ''}${b.button}`}>
                    <dt>
                      <kbd>{(b.modifier ? `${MOD_LABEL[b.modifier]} + ` : '') + t(`nav.${b.button}`)}</kbd>
                    </dt>
                    <dd>{t(`nav.${b.action}` as MessageKey)}</dd>
                  </div>
                ))}
                <div>
                  <dt>
                    <kbd>{t('nav.wheel')}</kbd>
                  </dt>
                  <dd>{t('nav.zoom')}</dd>
                </div>
                {preset.keys.map((k) => (
                  <div key={keyLabel(k, '') + k.command}>
                    <dt>
                      <kbd>{keyLabel(k, t('nav.numpad'))}</kbd>
                    </dt>
                    <dd>{t(COMMAND_LABEL[k.command])}</dd>
                  </div>
                ))}
              </dl>
              <p className="hint">{t('nav.hint')}</p>
            </section>
          )}

          {tab === 'shortcuts' && (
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
            </section>
          )}

          {tab === 'thumbnails' && <ThumbnailsTab />}

          {tab === 'logs' && <LogsTab />}

          {tab === 'about' && (
            <section>
              <h3>
                <Info size={16} />
                {t('settings.about')}
              </h3>
              <div className="setting-row">
                <span>
                  ShibaLens · {t('about.version', { version: __APP_VERSION__ })} ·{' '}
                  {getPlatform().kind === 'desktop' ? t('about.desktop') : t('about.web')}
                </span>
                {update.state === 'available' ? (
                  <button type="button" className="btn primary sm" onClick={() => void triggerVersionUpdate()}>
                    {t(getPlatform().updater ? 'update.install' : 'update.openRelease')} {update.version}
                  </button>
                ) : update.state === 'ready' ? (
                  <button type="button" className="btn primary sm" onClick={openUpdateDialog}>
                    {t('update.restart')} {update.version}
                  </button>
                ) : update.state === 'downloading' ? (
                  <button type="button" className="btn sm" onClick={openUpdateDialog}>
                    {t('update.downloading', {
                      version: update.version,
                      percent: update.progress === null ? '' : `${Math.round(update.progress * 100)}%`,
                    })}
                  </button>
                ) : update.state === 'installing' ? (
                  <button type="button" className="btn sm" onClick={openUpdateDialog}>
                    {t('update.installing', {
                      percent: update.progress === null ? '' : `${Math.round(update.progress * 100)}%`,
                    })}
                  </button>
                ) : (
                  <button
                    type="button"
                    className="btn sm"
                    disabled={update.state === 'checking'}
                    onClick={() => void checkForUpdates()}
                  >
                    {update.state === 'checking' ? t('update.checking') : t('update.check')}
                  </button>
                )}
              </div>
              {skippedUpdateVersion && (
                <div className="setting-row">
                  <span className="muted">{t('update.skippedVersion', { version: skippedUpdateVersion })}</span>
                  <button type="button" className="btn ghost sm" onClick={clearSkippedUpdateVersion}>
                    {t('update.clearSkipped')}
                  </button>
                </div>
              )}
              {getPlatform().updater && (
                <Toggle label={t('update.auto')} checked={autoUpdate} onChange={setAutoUpdate} />
              )}
              {!getPlatform().updater && <p className="hint">{t('update.webHint')}</p>}
              {update.state === 'none' && <p className="hint">{t('update.none')}</p>}
              <p className="hint">{t('settings.aboutText')}</p>
            </section>
          )}
        </div>
      </div>
    </div>
  );
}
