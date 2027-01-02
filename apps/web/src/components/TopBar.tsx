import { Aperture, ArrowUp, Bookmark, BookmarkPlus, Box, Camera, Check, Contrast, Copy, Crop, PanelsTopLeft, ClipboardCopy, FileDown, FileImage, FilePlus2, Film, FolderOpen, Grid2x2, ImageDown, Info, Languages, Layers, LayoutGrid, ListTree, Lock, Maximize, Minus, Monitor, Moon, Palette, Pencil, QrCode, Redo2, RefreshCw, Rotate3d, RotateCw, Ruler, Save, Scissors, Search, Settings, SlidersHorizontal, Sparkles, Square, Sun, Undo2, Unlock, Video, X } from 'lucide-react';
import { useEffect, useState, type MouseEvent, type ReactNode, type WheelEvent } from 'react';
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
  applySceneCamera,
  closeModel,
  copyImage,
  copySvg,
  copyToShibaCad,
  DISPLAY_MODES,
  exportPartsDxf,
  exportPdf,
  exportViewDxf,
  exportWorkspaceProject,
  fitAll,
  importWorkspaceProject,
  pickAndOpen,
  redo,
  removeBookmark,
  saveBookmark,
  saveSvg,
  screenshot,
  setDisplayMode,
  setDrawingBackground,
  setExportStudioOpen,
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
  triggerVersionUpdate,
  undo,
  updateBookmarkSnapshot,
} from '../actions';
import { listLanguages } from '../i18n';
import { setState, useStore, useT } from '../store';
import { THEME_PREFS, type ThemePref } from '../theme';
import { DimensionIcon, DisplayModeIcon, ExplodeIcon, Logo, PartsIcon } from './icons';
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
  const dimensionsVisible = useStore((s) => s.dimensionsVisible);
  const calloutsVisible = useStore((s) => s.calloutsVisible);
  const hasCallouts = useStore((s) => s.callouts.length > 0);
  const hasManualOffsets = useStore((s) => s.manualExplode.movedCount > 0);
  const activeBookmarkId = useStore((s) => s.activeBookmarkId);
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
        {!winControls && <span>{t('app.tagline')}</span>}
      </div>
    </>
  );

  const fileActions = (
    <>
      <button type="button" className="btn primary" onClick={() => void pickAndOpen()} data-tip={t('toolbar.openTip')}>
        <FolderOpen size={16} />
        <span>{t('toolbar.open')}</span>
      </button>
      <IconButton label={t('cad.newDxf')} onClick={() => void createNewBlankDxf()}>
        <FilePlus2 size={17} />
      </IconButton>
      <RecentMenu />
    </>
  );

  const appRightActions = (
    <>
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
    </>
  );

  return (
    <>
      {winControls && (
        <div className="window-titlebar" onMouseDown={handleTitlebarMouseDown}>
          <div className="wtb-left">
            {model ? (
              <button
                type="button"
                className="brand-home clickable"
                onClick={closeModel}
                title={t('toolbar.home')}
                aria-label={t('toolbar.home')}
              >
                {brandBody}
              </button>
            ) : (
              <div className="brand-home">{brandBody}</div>
            )}
            <VersionBadge />
            {!model && (
              <>
                <div className="divider-v" />
                <div className="wtb-actions">{fileActions}</div>
              </>
            )}
          </div>

          <div className="wtb-center">
            {model ? (
              <div className="model-chip wtb-model-chip" title={model.name}>
                <span className="model-name">{model.name}</span>
                <span className="badge">{model.format}</span>
                <IconButton label={t('toolbar.close')} onClick={closeModel} className="sm model-close-btn">
                  <X size={13} />
                </IconButton>
              </div>
            ) : (
              <span className="wtb-tagline">{t('app.tagline')}</span>
            )}
          </div>

          <div className="wtb-right">
            <div className="wtb-actions">{appRightActions}</div>
            <div className="window-controls">
              <button
                type="button"
                className="win-btn"
                onClick={() => void winControls.minimize()}
                title={t('window.minimize')}
                aria-label={t('window.minimize')}
              >
                <Minus size={16} strokeWidth={1.8} />
              </button>
              <button
                type="button"
                className="win-btn"
                onClick={() => void winControls.toggleMaximize()}
                title={t(maximized ? 'window.restore' : 'window.maximize')}
                aria-label={t(maximized ? 'window.restore' : 'window.maximize')}
              >
                {maximized ? <Copy size={13} strokeWidth={1.8} /> : <Square size={13} strokeWidth={1.8} />}
              </button>
              <button
                type="button"
                className="win-btn win-close"
                onClick={() => void winControls.close()}
                title={t('window.close')}
                aria-label={t('window.close')}
              >
                <X size={16} strokeWidth={1.9} />
              </button>
            </div>
          </div>
        </div>
      )}

      {(!winControls || model) && (
      <header className={winControls ? 'topbar topbar-below-titlebar' : 'topbar'}>
      {!winControls && (
        <div className="panel topbar-group brand">
          {model ? (
            <button
              type="button"
              className="brand-home clickable"
              onClick={closeModel}
              title={t('toolbar.home')}
              aria-label={t('toolbar.home')}
            >
              {brandBody}
            </button>
          ) : (
            <div className="brand-home">{brandBody}</div>
          )}
          <VersionBadge />
        </div>
      )}

      <div className="panel topbar-group">
        {fileActions}
        {!winControls && model && (
          <div className="model-chip" title={model.name}>
            <span className="model-name">{model.name}</span>
            <span className="badge">{model.format}</span>
            <IconButton label={t('toolbar.close')} onClick={closeModel} className="sm model-close-btn">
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
                {model.cameras && model.cameras.length > 0 && (
                  <>
                    <MenuSeparator />
                    <MenuLabel>{t('view.sceneCameras')}</MenuLabel>
                    {model.cameras.map((cam, idx) => (
                      <MenuItem
                        key={`${cam.name}-${idx}`}
                        icon={<Video size={14} />}
                        label={cam.name}
                        hint={cam.projection === 'orthographic' ? '2D' : undefined}
                        onClick={() => {
                          applySceneCamera(cam);
                          close();
                        }}
                      />
                    ))}
                  </>
                )}
                <MenuSeparator />
                <MenuLabel>{t('bookmark.title')}</MenuLabel>
                {modelBookmarks.map((bm) => (
                  <div key={bm.id} className="bookmark-row">
                    <button
                      type="button"
                      className={`menu-item${activeBookmarkId === bm.id ? ' checked' : ''}`}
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
                      title={t('bookmark.updateTip')}
                      aria-label={t('bookmark.updateTip')}
                      onClick={(e) => {
                        e.stopPropagation();
                        updateBookmarkSnapshot(bm.id);
                      }}
                    >
                      <RefreshCw size={12} />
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
                {(modelBookmarks.length > 0 || hasCallouts || hasManualOffsets) && (
                  <MenuItem
                    icon={<Save size={14} />}
                    label={t('workspace.export')}
                    onClick={() => {
                      void exportWorkspaceProject();
                      close();
                    }}
                  />
                )}
                <MenuItem
                  icon={<FolderOpen size={14} />}
                  label={t('workspace.import')}
                  onClick={() => {
                    void importWorkspaceProject();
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
            <>
              <IconButton label={t('toolbar.measure')} active={panels.measure} onClick={() => togglePanel('measure')}>
                <Ruler size={18} />
              </IconButton>
              <IconButton
                label={t('toolbar.dimension')}
                active={panels.dimension}
                className={(dimensionsVisible || (calloutsVisible && hasCallouts)) && !panels.dimension ? 'dim-btn-live' : undefined}
                onClick={() => togglePanel('dimension')}
              >
                <DimensionIcon size={18} />
              </IconButton>
            </>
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
            {!winControls && <div className="divider-v" />}
          </>
        )}
        {!winControls && appRightActions}
      </div>
      </header>
      )}
    </>
  );
}

export function VersionBadge() {
  const t = useT();
  const update = useStore((s) => s.update);
  const version = typeof __APP_VERSION__ !== 'undefined' ? __APP_VERSION__ : 'dev';
  const isDesktop = !!getPlatform().updater;
  const busy = update.state === 'checking' || update.state === 'downloading' || update.state === 'installing';
  const hasUpdate = update.state === 'available' || update.state === 'ready';

  let text = `v${version}`;
  let tip = t('version.clickToCheck', { version });
  let icon: ReactNode = null;

  if (update.state === 'checking') {
    icon = <RefreshCw size={11} className="spin" />;
    tip = t('update.checking');
  } else if (update.state === 'available') {
    text = `v${update.version}`;
    icon = <ArrowUp size={11} />;
    tip = t(isDesktop ? 'version.clickToUpdate' : 'version.clickToDownload', { version: update.version });
  } else if (update.state === 'downloading') {
    const pct = update.progress === null ? '' : `${Math.round(update.progress * 100)}%`;
    text = pct || t('version.updatingShort');
    icon = <RefreshCw size={11} className="spin" />;
    tip = t('update.downloading', { version: update.version, percent: pct });
  } else if (update.state === 'ready') {
    text = t('version.restartShort');
    icon = <RotateCw size={11} />;
    tip = t('version.clickToRestart', { version: update.version });
  } else if (update.state === 'installing') {
    const pct = update.progress === null ? '' : `${Math.round(update.progress * 100)}%`;
    text = pct || t('version.updatingShort');
    icon = <RefreshCw size={11} className="spin" />;
    tip = t('update.installing', { percent: pct });
  }

  return (
    <button
      type="button"
      className={`version-badge${hasUpdate ? ` has-update is-${update.state}` : ''}${busy ? ' busy' : ''}`}
      disabled={update.state === 'checking'}
      onClick={() => void triggerVersionUpdate()}
      data-tip={tip}
      aria-label={tip}
    >
      {icon}
      <span>{text}</span>
      {hasUpdate && <span className="version-dot" aria-hidden="true" />}
    </button>
  );
}

const LINE_WEIGHTS = [
  { key: 'illus.lineHairline', value: 0.2 },
  { key: 'illus.lineThin', value: 0.6 },
  { key: 'illus.lineMedium', value: 1.2 },
  { key: 'illus.lineBold', value: 2.0 },
] as const;

const MIN_ILLUS_LW = 0.1;
const MAX_ILLUS_LW = 3.0;

function clampIllusLineWidth(v: number): number {
  if (!Number.isFinite(v)) return 1.2;
  return Math.round(Math.min(MAX_ILLUS_LW, Math.max(MIN_ILLUS_LW, v)) * 100) / 100;
}

/** 说明书视图的选项：填充、精细线宽（滑块 + 滚轮数值框）、导出 */
function IllustrationMenu() {
  const t = useT();
  const illus = useStore((s) => s.illustration);
  const [draft, setDraft] = useState<string | null>(null);
  const lw = clampIllusLineWidth(illus.lineWidth);

  const stepByWheel = (e: WheelEvent) => {
    e.preventDefault();
    e.stopPropagation();
    const dir = e.deltaY < 0 ? 1 : -1;
    const step = e.shiftKey ? 0.1 : lw < 0.4 || (lw === 0.4 && dir < 0) ? 0.02 : 0.05;
    const next = clampIllusLineWidth(lw + dir * step);
    setDraft(null);
    setIllustration({ lineWidth: next });
  };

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
          <div className="illus-lw-box" onWheel={stepByWheel} title={t('illus.lineWheelHint')}>
            <div className="illus-lw-row">
              <input
                className="slider"
                type="range"
                min={MIN_ILLUS_LW}
                max={MAX_ILLUS_LW}
                step={0.05}
                value={lw}
                aria-label={t('illus.line')}
                onChange={(e) => {
                  setDraft(null);
                  setIllustration({ lineWidth: clampIllusLineWidth(Number(e.target.value)) });
                }}
                style={{ ['--fill' as string]: `${((lw - MIN_ILLUS_LW) / (MAX_ILLUS_LW - MIN_ILLUS_LW)) * 100}%` }}
              />
              <div className="illus-lw-input-wrap">
                <input
                  className="illus-lw-input"
                  type="number"
                  min={MIN_ILLUS_LW}
                  max={MAX_ILLUS_LW}
                  step={0.05}
                  value={draft ?? lw.toFixed(lw < 1 ? 2 : 1)}
                  aria-label={t('illus.line')}
                  onChange={(e) => {
                    const raw = e.target.value;
                    setDraft(raw);
                    const n = Number(raw);
                    if (raw.trim() !== '' && Number.isFinite(n) && n >= MIN_ILLUS_LW && n <= MAX_ILLUS_LW) {
                      setIllustration({ lineWidth: clampIllusLineWidth(n) });
                    }
                  }}
                  onBlur={() => {
                    if (draft !== null) {
                      const n = Number(draft);
                      if (Number.isFinite(n)) setIllustration({ lineWidth: clampIllusLineWidth(n) });
                      setDraft(null);
                    }
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') (e.currentTarget as HTMLInputElement).blur();
                  }}
                />
                <span>px</span>
              </div>
            </div>
            <div className="illus-lw-presets">
              {LINE_WEIGHTS.map((w) => (
                <button
                  key={w.key}
                  type="button"
                  className={`dim-mini-btn${Math.abs(lw - w.value) < 0.015 ? ' on' : ''}`}
                  onClick={() => {
                    setDraft(null);
                    setIllustration({ lineWidth: w.value });
                  }}
                >
                  {t(w.key)}
                </button>
              ))}
            </div>
          </div>
          <MenuSeparator />
          <MenuItem label={t('illus.tangent')} checked={illus.tangentEdges} onClick={() => setIllustration({ tangentEdges: !illus.tangentEdges })} />
          <MenuSeparator />
          <MenuLabel>{t('illus.simplify')}</MenuLabel>
          {(['off', 'auto', 'more', 'max'] as const).map((level) => (
            <MenuItem key={level} label={t(`illus.simplify.${level}`)} checked={(illus.simplify ?? 'auto') === level} onClick={() => setIllustration({ simplify: level })} />
          ))}
          <MenuSeparator />
          <MenuItem
            icon={<Crop size={16} />}
            label={t('export.studio')}
            onClick={() => {
              close();
              setExportStudioOpen(true);
            }}
          />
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
  const model = useStore((s) => s.model);
  const selection = useStore((s) => s.selection);
  const drawing = !!model?.flat;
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
          <MenuItem icon={<Crop size={16} />} label={t('export.studio')} onClick={run(close, () => setExportStudioOpen(true))} />
          <div className="menu-note">{t('export.studioHint')}</div>
          <MenuSeparator />
          {!drawing && (
            <>
              <MenuItem icon={<Box size={16} />} label={t('export3d.menu')} onClick={run(close, () => setState({ export3dOpen: true }))} />
              <div className="menu-note">{t('export3d.menuHint')}</div>
              <MenuSeparator />
              <MenuItem
                icon={<ClipboardCopy size={16} />}
                label={selection !== null ? t('export.copyCadSelected') : t('export.copyCadAll')}
                hint="Ctrl+C"
                onClick={run(close, () => void copyToShibaCad(selection !== null ? 'selected' : 'all'))}
              />
              <MenuItem
                icon={<FileDown size={16} />}
                label={selection !== null ? t('export.savePartsDxfSelected') : t('export.savePartsDxf')}
                onClick={run(close, () => void exportPartsDxf(selection !== null ? 'selected' : 'all'))}
              />
              <MenuItem icon={<FileDown size={16} />} label={t('export.saveViewDxf')} onClick={run(close, () => void exportViewDxf())} />
              <MenuSeparator />
            </>
          )}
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
