import { Aperture, Bookmark, BookmarkPlus, Camera, Check, Contrast, Copy, PanelsTopLeft, ClipboardCopy, FileDown, FileImage, FilePlus2, Film, FolderOpen, Grid2x2, ImageDown, Info, Languages, Layers, LayoutGrid, ListTree, Lock, Maximize, Minus, Monitor, Moon, Palette, Pencil, QrCode, Redo2, Rotate3d, Ruler, Save, Scissors, Search, Settings, SlidersHorizontal, Sparkles, Square, Sun, Undo2, Unlock, X } from 'lucide-react';
import { useEffect, useState, type MouseEvent } from 'react';
import type { StandardView } from '@shibalens/core';
import { getPlatform } from '@shibalens/platform';
import {
  cadExportPureMachiningDxf,
  cadExportSvg,
  cadImportSvgFile,
  createNewBlankDxf,
  enterCadEditMode,
  enterCadNestMode,
  exitCadEditMode,
  saveCadDxf,
  setCadWorkMode,
  switchCadSessionMode,
} from '../cad/cadActions';
import {
  applyBookmark,
  closeModel,
  copyImage,
  copySvg,
  DISPLAY_MODES,
  exportPdf,
  fitAll,
  pickAndOpen,
  redo,
  removeBookmark,
  saveBookmark,
  saveSvg,
  screenshot,
  setDisplayMode,
  setDrawingBackground,
  setIllustration,
  setLanguage,
  setProjection,
  setThemePref,
  setUpAxis,
  setView,
  toggleDrawing2dLock,
  toggleDrawingSearch,
  toggleLayout,
  toggleLeftTab,
  togglePanel,
  togglePartsMode,
  toggleRightTab,
  undo,
} from '../actions';
import { listLanguages } from '../i18n';
import { setState, useStore, useT } from '../store';
import { THEME_PREFS, type ThemePref } from '../theme';
import { DisplayModeIcon, ExplodeIcon, Logo, PartsIcon } from './icons';
import { PresenceBar, SyncChip } from './PresenceBar';
import { RecentMenu } from './Recent';
import { IconButton, Menu, MenuItem, MenuLabel, MenuSeparator, Segmented } from './ui';

const VIEWS: StandardView[] = ['iso', 'front', 'back', 'left', 'right', 'top', 'bottom'];

export const THEME_ICONS: Record<ThemePref, typeof Sun> = {
  system: Monitor,
  light: Sun,
  dark: Moon,
  texture: Sparkles,
};

export function TopBar() {
  const t = useT();
  const model = useStore((s) => s.model);
  const displayMode = useStore((s) => s.displayMode);
  const projection = useStore((s) => s.projection);
  const panels = useStore((s) => s.panels);
  const leftTab = useStore((s) => s.leftTab);
  const rightTab = useStore((s) => s.rightTab);
  const assemblyActive = useStore((s) => s.assemblyState.active);
  const themePref = useStore((s) => s.themePref);
  const lang = useStore((s) => s.lang);
  const customPacks = useStore((s) => s.customPacks);
  const layout = useStore((s) => s.layout);
  const canUndo = useStore((s) => s.canUndo);
  const canRedo = useStore((s) => s.canRedo);
  const drawingBg = useStore((s) => s.drawingBg);
  const drawing2dLock = useStore((s) => s.drawing2dLock);
  const drawingSearchOpen = useStore((s) => s.drawingSearchOpen);
  const cadEditMode = useStore((s) => s.cadEditMode);
  const cadSessionMode = useStore((s) => s.cadSessionMode);
  const workMode = useStore((s) => s.cadWorkMode);
  const cadDirty = useStore((s) => s.cadDirty);
  const bookmarksMap = useStore((s) => s.bookmarks);
  const modelBookmarks = model ? bookmarksMap[model.name] ?? [] : [];
  /** 二维图纸（DXF / DWG）：只留和图纸有关的按钮 */
  const drawing = !!model?.flat;
  const ThemeIcon = THEME_ICONS[themePref];
  const winControls = getPlatform().windowControls;
  const [maximized, setMaximized] = useState(false);

  useEffect(() => {
    if (!winControls) return;
    return winControls.onMaximizedChange(setMaximized);
  }, [winControls]);

  const handleTitlebarMouseDown = (e: MouseEvent) => {
    if (!winControls || e.buttons !== 1) return;
    if ((e.target as HTMLElement).closest('button, a, input, select, textarea, [role="button"], [role="menu"]')) return;
    e.preventDefault();
    if (e.detail === 2) {
      void winControls.toggleMaximize();
    } else {
      void winControls.startDragging();
    }
  };

  const brandBody = (
    <>
      <Logo />
      <div className="brand-text">
        <b>ShibaLens</b>
        <span>{t('app.tagline')}</span>
      </div>
    </>
  );

  return (
    <>
      {winControls && <div className="window-drag-strip" onMouseDown={handleTitlebarMouseDown} />}
      <header className="topbar">
      {model ? (
        <button
          type="button"
          className="panel topbar-group brand clickable"
          onClick={closeModel}
          title={t('toolbar.home')}
          aria-label={t('toolbar.home')}
        >
          {brandBody}
        </button>
      ) : (
        <div className="panel topbar-group brand" onMouseDown={handleTitlebarMouseDown}>
          {brandBody}
        </div>
      )}

      <div className="panel topbar-group">
        <button type="button" className="btn primary" onClick={() => void pickAndOpen()} data-tip={t('toolbar.openTip')}>
          <FolderOpen size={16} />
          <span>{t('toolbar.open')}</span>
        </button>
        <IconButton label={t('cad.newDxf')} onClick={() => void createNewBlankDxf()}>
          <FilePlus2 size={17} />
        </IconButton>
        <RecentMenu />
        {model && (
          <div className="model-chip" title={model.name}>
            <span className="model-name">{model.name}</span>
            <span className="badge">{model.format}</span>
            <IconButton label={t('toolbar.close')} onClick={closeModel} className="sm">
              <X size={14} />
            </IconButton>
          </div>
        )}
      </div>

      {model && (
        <div className="panel topbar-group topbar-center">
          {!drawing && (
            <>
          <div className="hide-narrow">
            <Segmented
              value={displayMode}
              onChange={setDisplayMode}
              options={DISPLAY_MODES.map((m, i) => ({ value: m, label: `${t(`mode.${m}`)} · ${i + 1}`, icon: <DisplayModeIcon mode={m} /> }))}
            />
          </div>
          {/* 手机上放不下 5 个按钮：收成一个下拉菜单 */}
          <div className="show-narrow">
            <Menu
              align="start"
              trigger={({ open, toggle }) => (
                <IconButton label={t('toolbar.displayMode')} active={open} onClick={toggle} tipSide="none">
                  <DisplayModeIcon mode={displayMode} />
                </IconButton>
              )}
            >
              {(close) =>
                DISPLAY_MODES.map((m) => (
                  <MenuItem
                    key={m}
                    icon={<DisplayModeIcon mode={m} />}
                    label={t(`mode.${m}`)}
                    checked={displayMode === m}
                    onClick={() => {
                      setDisplayMode(m);
                      close();
                    }}
                  />
                ))
              }
            </Menu>
          </div>
          {displayMode === 'illustration' && <IllustrationMenu />}
            </>
          )}
          {!drawing && (
            <>
          <div className="divider-v" />
          <Menu
            align="center"
            trigger={({ open, toggle }) => (
              <IconButton label={t('toolbar.views')} active={open} onClick={toggle} tipSide={open ? 'none' : 'bottom'}>
                <Rotate3d size={18} />
              </IconButton>
            )}
          >
            {(close) => (
              <>
                <MenuLabel>{t('toolbar.views')}</MenuLabel>
                <div className="view-grid">
                  {VIEWS.map((v) => (
                    <button
                      key={v}
                      type="button"
                      className="view-btn"
                      onClick={() => {
                        setView(v);
                        close();
                      }}
                    >
                      {t(`view.${v}`)}
                    </button>
                  ))}
                </div>
                <MenuSeparator />
                <MenuLabel>{t('view.projection')}</MenuLabel>
                <MenuItem label={t('view.perspective')} checked={projection === 'perspective'} onClick={() => setProjection('perspective')} hint="P" />
                <MenuItem label={t('view.orthographic')} checked={projection === 'orthographic'} onClick={() => setProjection('orthographic')} hint="P" />
                <MenuSeparator />
                <MenuLabel>{t('view.upAxis')}</MenuLabel>
                <MenuItem label={t('view.upY')} checked={model.upAxis === 'Y'} onClick={() => setUpAxis('Y')} />
                <MenuItem label={t('view.upZ')} checked={model.upAxis === 'Z'} onClick={() => setUpAxis('Z')} />
                <MenuSeparator />
                <MenuLabel>{t('bookmark.title')}</MenuLabel>
                {modelBookmarks.map((bm) => (
                  <div key={bm.id} className="bookmark-row">
                    <button
                      type="button"
                      className="menu-item"
                      onClick={() => {
                        applyBookmark(bm);
                        close();
                      }}
                    >
                      <span className="menu-icon">
                        <Bookmark size={14} />
                      </span>
                      <span className="menu-text">{bm.name}</span>
                    </button>
                    <button
                      type="button"
                      className="bookmark-remove"
                      aria-label={t('bookmark.remove')}
                      onClick={(e) => {
                        e.stopPropagation();
                        removeBookmark(bm.id);
                      }}
                    >
                      <X size={12} />
                    </button>
                  </div>
                ))}
                <MenuItem
                  icon={<BookmarkPlus size={14} />}
                  label={t('bookmark.save')}
                  onClick={() => {
                    saveBookmark();
                    close();
                  }}
                />
              </>
            )}
          </Menu>
            </>
          )}
          <IconButton label={t('view.fit')} onClick={fitAll}>
            <Maximize size={17} />
          </IconButton>
          {drawing && !cadEditMode && (
            <>
              <IconButton label={drawing2dLock ? t('drawing.unlock3d') : t('drawing.lock2d')} active={drawing2dLock} onClick={toggleDrawing2dLock}>
                {drawing2dLock ? <Lock size={17} /> : <Unlock size={17} />}
              </IconButton>
              <Menu
                align="center"
                trigger={({ open, toggle }) => (
                  <IconButton label={t('drawing.bg')} active={open || drawingBg !== 'theme'} onClick={toggle} tipSide={open ? 'none' : 'bottom'}>
                    <Contrast size={17} />
                  </IconButton>
                )}
              >
                {(close) => (
                  <>
                    <MenuLabel>{t('drawing.bg')}</MenuLabel>
                    <MenuItem icon={<Monitor size={15} />} label={t('drawing.bgTheme')} checked={drawingBg === 'theme'} onClick={() => { setDrawingBackground('theme'); close(); }} />
                    <MenuItem icon={<Moon size={15} />} label={t('drawing.bgDark')} checked={drawingBg === 'dark'} onClick={() => { setDrawingBackground('dark'); close(); }} />
                    <MenuItem icon={<Sun size={15} />} label={t('drawing.bgLight')} checked={drawingBg === 'light'} onClick={() => { setDrawingBackground('light'); close(); }} />
                  </>
                )}
              </Menu>
              <IconButton label={t('drawing.search')} active={drawingSearchOpen} onClick={() => toggleDrawingSearch()}>
                <Search size={17} />
              </IconButton>
              <div className="divider-v" />
              <button type="button" className="btn ghost sm cad-enter-btn" onClick={enterCadEditMode}>
                <Pencil size={14} />
                <span>{t('cad.enterEdit')}</span>
              </button>
              <button type="button" className="btn ghost sm cad-enter-btn" onClick={enterCadNestMode}>
                <LayoutGrid size={14} />
                <span>{t('cad.enterNest')}</span>
              </button>
            </>
          )}
          {drawing && cadEditMode && cadSessionMode === 'edit' && (
            <>
              <div className="cad-mode-switch" title={t('cad.workMode.hint')}>
                <button
                  type="button"
                  className={workMode === 'design' ? 'active' : ''}
                  onClick={() => setCadWorkMode('design')}
                >
                  {t('cad.workMode.design')}
                </button>
                <button
                  type="button"
                  className={workMode === 'cad' ? 'active' : ''}
                  onClick={() => setCadWorkMode('cad')}
                >
                  {t('cad.workMode.cad')}
                </button>
              </div>
              <Menu
                align="center"
                trigger={({ open, toggle }) => (
                  <IconButton label={t('drawing.bg')} active={open || drawingBg !== 'theme'} onClick={toggle} tipSide={open ? 'none' : 'bottom'}>
                    <Contrast size={17} />
                  </IconButton>
                )}
              >
                {(close) => (
                  <>
                    <MenuLabel>{t('drawing.bg')}</MenuLabel>
                    <MenuItem icon={<Monitor size={15} />} label={t('drawing.bgTheme')} checked={drawingBg === 'theme'} onClick={() => { setDrawingBackground('theme'); close(); }} />
                    <MenuItem icon={<Moon size={15} />} label={t('drawing.bgDark')} checked={drawingBg === 'dark'} onClick={() => { setDrawingBackground('dark'); close(); }} />
                    <MenuItem icon={<Sun size={15} />} label={t('drawing.bgLight')} checked={drawingBg === 'light'} onClick={() => { setDrawingBackground('light'); close(); }} />
                  </>
                )}
              </Menu>
              <div className="divider-v" />
              <Menu
                align="end"
                trigger={({ toggle }) => (
                  <button type="button" className="btn ghost sm" onClick={toggle}>
                    <FileDown size={14} />
                    <span>{t('cad.exportMenu')}</span>
                  </button>
                )}
              >
                {(close) => (
                  <>
                    <MenuItem icon={<Save size={14} />} label={t('cad.saveDxf')} onClick={() => { void saveCadDxf(); close(); }} />
                    <MenuItem icon={<Scissors size={14} />} label={t('cad.exportPureDxf')} onClick={() => { void cadExportPureMachiningDxf(); close(); }} />
                    <MenuSeparator />
                    <MenuItem icon={<FolderOpen size={14} />} label={t('cad.importSvg')} onClick={() => { cadImportSvgFile(); close(); }} />
                    <MenuItem icon={<FileImage size={14} />} label={t('cad.exportSvg')} onClick={() => { void cadExportSvg(); close(); }} />
                  </>
                )}
              </Menu>
              <button type="button" className="btn ghost sm" onClick={() => void saveCadDxf()}>
                <Save size={14} />
                <span>{t('cad.saveDxf')}</span>
                {cadDirty && <span className="cad-dirty-dot" />}
              </button>
              <button type="button" className="btn ghost sm" title={t('cad.enterNest')} onClick={() => switchCadSessionMode('nest')}>
                <LayoutGrid size={14} />
                <span>{t('cad.switchToNest')}</span>
              </button>
              <button type="button" className="btn primary sm" onClick={() => void exitCadEditMode(true)}>
                <Check size={14} />
                <span>{t('cad.exitEdit')}</span>
              </button>
            </>
          )}
          {drawing && cadEditMode && cadSessionMode === 'nest' && (
            <>
              <Menu
                align="center"
                trigger={({ open, toggle }) => (
                  <IconButton label={t('drawing.bg')} active={open || drawingBg !== 'theme'} onClick={toggle} tipSide={open ? 'none' : 'bottom'}>
                    <Contrast size={17} />
                  </IconButton>
                )}
              >
                {(close) => (
                  <>
                    <MenuLabel>{t('drawing.bg')}</MenuLabel>
                    <MenuItem icon={<Monitor size={15} />} label={t('drawing.bgTheme')} checked={drawingBg === 'theme'} onClick={() => { setDrawingBackground('theme'); close(); }} />
                    <MenuItem icon={<Moon size={15} />} label={t('drawing.bgDark')} checked={drawingBg === 'dark'} onClick={() => { setDrawingBackground('dark'); close(); }} />
                    <MenuItem icon={<Sun size={15} />} label={t('drawing.bgLight')} checked={drawingBg === 'light'} onClick={() => { setDrawingBackground('light'); close(); }} />
                  </>
                )}
              </Menu>
              <div className="divider-v" />
              <Menu
                align="end"
                trigger={({ toggle }) => (
                  <button type="button" className="btn ghost sm" onClick={toggle}>
                    <FileDown size={14} />
                    <span>{t('cad.exportMenu')}</span>
                  </button>
                )}
              >
                {(close) => (
                  <>
                    <MenuItem icon={<Save size={14} />} label={t('cad.saveDxf')} onClick={() => { void saveCadDxf(); close(); }} />
                    <MenuItem icon={<Scissors size={14} />} label={t('cad.exportPureDxf')} onClick={() => { void cadExportPureMachiningDxf(); close(); }} />
                    <MenuSeparator />
                    <MenuItem icon={<FileImage size={14} />} label={t('cad.exportSvg')} onClick={() => { void cadExportSvg(); close(); }} />
                  </>
                )}
              </Menu>
              <button type="button" className="btn ghost sm" onClick={() => void saveCadDxf()}>
                <Save size={14} />
                <span>{t('cad.saveDxf')}</span>
                {cadDirty && <span className="cad-dirty-dot" />}
              </button>
              <button type="button" className="btn ghost sm" onClick={() => switchCadSessionMode('edit')}>
                <Pencil size={14} />
                <span>{t('cad.switchToEdit')}</span>
              </button>
              <button type="button" className="btn primary sm" onClick={() => void exitCadEditMode(true)}>
                <Check size={14} />
                <span>{t('cad.exitNest')}</span>
              </button>
            </>
          )}
          {!drawing && (
            <>
              <IconButton label={t('toolbar.quad')} active={layout === 'quad'} onClick={toggleLayout}>
                <Grid2x2 size={17} />
              </IconButton>
              <IconButton label={t('toolbar.explode')} active={panels.explode} onClick={() => togglePanel('explode')}>
                <ExplodeIcon />
              </IconButton>
              <IconButton label={t('toolbar.clip')} active={panels.clip} onClick={() => togglePanel('clip')}>
                <Scissors size={17} />
              </IconButton>
              <IconButton label={t('toolbar.parts')} active={panels.parts} onClick={togglePartsMode}>
                <PartsIcon />
              </IconButton>
            </>
          )}
          {!cadEditMode && (
            <IconButton label={t('toolbar.measure')} active={panels.measure} onClick={() => togglePanel('measure')}>
              <Ruler size={18} />
            </IconButton>
          )}
          <div className="divider-v hide-narrow" />
          <IconButton label={t('toolbar.undo')} disabled={!canUndo} onClick={undo} className="hide-narrow">
            <Undo2 size={17} />
          </IconButton>
          <IconButton label={t('toolbar.redo')} disabled={!canRedo} onClick={redo} className="hide-narrow">
            <Redo2 size={17} />
          </IconButton>
        </div>
      )}

      <div className="panel topbar-group topbar-right">
        {model && (
          <>
            <IconButton
              label={drawing ? t('tree.layers') : t('toolbar.tree')}
              active={panels.tree && !panels.parts && (drawing || leftTab === 'tree')}
              onClick={() => (drawing ? togglePanel('tree') : toggleLeftTab('tree'))}
            >
              {drawing ? <Layers size={18} /> : <ListTree size={18} />}
            </IconButton>
            {!drawing && (
              <IconButton
                label={t('toolbar.animation')}
                active={(panels.tree && !panels.parts && leftTab === 'animation') || assemblyActive}
                onClick={() => toggleLeftTab('animation')}
              >
                <Film size={18} />
              </IconButton>
            )}
            <IconButton label={t('toolbar.info')} active={panels.info && rightTab === 'info'} onClick={() => toggleRightTab('info')}>
              <Info size={18} />
            </IconButton>
            {!drawing && (
              <>
                <IconButton label={t('toolbar.material')} active={panels.info && rightTab === 'material'} onClick={() => toggleRightTab('material')}>
                  <Palette size={18} />
                </IconButton>
                <IconButton label={t('toolbar.render')} active={panels.info && rightTab === 'render'} onClick={() => toggleRightTab('render')}>
                  <Aperture size={18} />
                </IconButton>
              </>
            )}
            <ExportMenu />
            <div className="divider-v" />
          </>
        )}
        <SyncChip />
        <PresenceBar />
        <IconButton label={t('toolbar.share')} onClick={() => setState({ shareOpen: true })}>
          <QrCode size={18} />
        </IconButton>
        <Menu
          align="end"
          trigger={({ open, toggle }) => (
            <IconButton label={t('toolbar.theme')} active={open} onClick={toggle} tipSide={open ? 'none' : 'bottom'} className="hide-narrow">
              <ThemeIcon size={18} />
            </IconButton>
          )}
        >
          {(close) =>
            THEME_PREFS.map((p) => {
              const Icon = THEME_ICONS[p];
              return (
                <MenuItem
                  key={p}
                  icon={<Icon size={16} />}
                  label={t(`theme.${p}`)}
                  checked={themePref === p}
                  onClick={() => {
                    setThemePref(p);
                    close();
                  }}
                />
              );
            })
          }
        </Menu>
        <Menu
          align="end"
          trigger={({ open, toggle }) => (
            <IconButton label={t('toolbar.language')} active={open} onClick={toggle} tipSide={open ? 'none' : 'bottom'} className="hide-narrow">
              <Languages size={18} />
            </IconButton>
          )}
        >
          {(close) => (
            <>
              {listLanguages(customPacks).map((l) => (
                <MenuItem
                  key={l.code}
                  label={l.name}
                  hint={l.code}
                  checked={lang === l.code}
                  onClick={() => {
                    setLanguage(l.code);
                    close();
                  }}
                />
              ))}
              <MenuSeparator />
              <MenuItem
                icon={<Settings size={15} />}
                label={`${t('lang.import')} / ${t('lang.export')}…`}
                onClick={() => {
                  setState({ settingsOpen: true });
                  close();
                }}
              />
            </>
          )}
        </Menu>
        <IconButton label={t('toolbar.settings')} onClick={() => setState({ settingsOpen: true })}>
          <Settings size={18} />
        </IconButton>
        {winControls && (
          <>
            <div className="divider-v" />
            <div className="window-controls">
              <button
                type="button"
                className="win-btn"
                onClick={() => void winControls.minimize()}
                title={t('window.minimize')}
                aria-label={t('window.minimize')}
              >
                <Minus size={15} />
              </button>
              <button
                type="button"
                className="win-btn"
                onClick={() => void winControls.toggleMaximize()}
                title={t(maximized ? 'window.restore' : 'window.maximize')}
                aria-label={t(maximized ? 'window.restore' : 'window.maximize')}
              >
                {maximized ? <Copy size={13} /> : <Square size={13} />}
              </button>
              <button
                type="button"
                className="win-btn win-close"
                onClick={() => void winControls.close()}
                title={t('window.close')}
                aria-label={t('window.close')}
              >
                <X size={15} />
              </button>
            </div>
          </>
        )}
      </div>
      </header>
    </>
  );
}

const LINE_WEIGHTS = [
  { key: 'illus.lineThin', value: 1 },
  { key: 'illus.lineMedium', value: 1.5 },
  { key: 'illus.lineBold', value: 2.2 },
] as const;

/** 说明书视图的选项：填充、线宽、导出白底图片 */
function IllustrationMenu() {
  const t = useT();
  const illus = useStore((s) => s.illustration);
  return (
    <Menu
      align="center"
      trigger={({ open, toggle }) => (
        <IconButton label={t('illus.options')} active={open} onClick={toggle} tipSide={open ? 'none' : 'bottom'}>
          <SlidersHorizontal size={17} />
        </IconButton>
      )}
    >
      {(close) => (
        <>
          <MenuLabel>{t('illus.fill')}</MenuLabel>
          <MenuItem label={t('illus.fillWhite')} checked={illus.fill === 'white'} onClick={() => setIllustration({ fill: 'white' })} />
          <MenuItem label={t('illus.fillShaded')} checked={illus.fill === 'shaded'} onClick={() => setIllustration({ fill: 'shaded' })} />
          <MenuItem label={t('illus.fillColor')} checked={illus.fill === 'color'} onClick={() => setIllustration({ fill: 'color' })} />
          <MenuSeparator />
          <MenuLabel>{t('illus.line')}</MenuLabel>
          {LINE_WEIGHTS.map((w) => (
            <MenuItem key={w.key} label={t(w.key)} checked={Math.abs(illus.lineWidth - w.value) < 0.01} onClick={() => setIllustration({ lineWidth: w.value })} />
          ))}
          <MenuSeparator />
          <MenuItem label={t('illus.tangent')} checked={illus.tangentEdges} onClick={() => setIllustration({ tangentEdges: !illus.tangentEdges })} />
          <MenuSeparator />
          <MenuLabel>{t('illus.simplify')}</MenuLabel>
          {(['off', 'auto', 'more', 'max'] as const).map((level) => (
            <MenuItem key={level} label={t(`illus.simplify.${level}`)} checked={(illus.simplify ?? 'auto') === level} onClick={() => setIllustration({ simplify: level })} />
          ))}
          <MenuSeparator />
          <MenuItem
            icon={<ImageDown size={16} />}
            label={t('illus.export')}
            onClick={() => {
              close();
              void screenshot();
            }}
          />
        </>
      )}
    </Menu>
  );
}

/** 导出：截图、透明 PNG / SVG 线稿到剪贴板、PDF */
function ExportMenu() {
  const t = useT();
  const run = (close: () => void, fn: () => void) => () => {
    close();
    fn();
  };
  return (
    <Menu
      align="end"
      trigger={({ open, toggle }) => (
        <IconButton label={t('toolbar.export')} active={open} onClick={toggle} tipSide={open ? 'none' : 'bottom'}>
          <Camera size={18} />
        </IconButton>
      )}
    >
      {(close) => (
        <>
          <MenuItem icon={<ClipboardCopy size={16} />} label={t('export.copyPng')} onClick={run(close, copyImage)} />
          <MenuItem icon={<ClipboardCopy size={16} />} label={t('export.copySvg')} onClick={run(close, copySvg)} />
          <MenuSeparator />
          <MenuItem icon={<ImageDown size={16} />} label={t('export.savePng')} onClick={run(close, () => void screenshot())} />
          <MenuItem icon={<FileImage size={16} />} label={t('export.saveSvg')} onClick={run(close, () => void saveSvg())} />
          <MenuItem icon={<FileDown size={16} />} label={t('export.pdf')} onClick={run(close, () => void exportPdf())} />
          <div className="menu-note">{t('export.pdfHint')}</div>
          <MenuSeparator />
          <MenuItem icon={<PanelsTopLeft size={16} />} label={t('page.export')} onClick={run(close, () => setState({ exportPageOpen: true }))} />
          <div className="menu-note">{t('page.exportHint')}</div>
        </>
      )}
    </Menu>
  );
}
