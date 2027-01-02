import { House } from 'lucide-react';
import { useEffect, useRef, useState, type CSSProperties } from 'react';
import { collectDroppedFiles } from '@shibalens/loaders';
import { getPlatform } from '@shibalens/platform';
import {
  applyMaterialAt,
  confirmCalloutPlacement,
  confirmDimensionPlacement,
  copyToShibaCad,
  startUpdateSchedule,
  DISPLAY_MODES,
  escape,
  fitAll,
  hideSelected,
  isolateSelected,
  MATERIAL_MIME,
  previewMaterialTarget,
  redo,
  refreshRecent,
  removeCallout,
  removeDimension,
  runViewCommand,
  mountViewer,
  openFiles,
  openUrl,
  pickAndOpen,
  selectAllVisibleParts,
  setDisplayMode,
  setManualExplodeTool,
  setView,
  showAll,
  syncSystemTheme,
  toggleDrawingSearch,
  toggleLayout,
  togglePanel,
  togglePartsMode,
  toggleProjection,
  undo,
} from './actions';
import { AccessGate } from './components/AccessGate';
import { AssemblyOverlay } from './components/AssemblyOverlay';
import { AssemblyPlaybackBar } from './components/AssemblyPlaybackBar';
import { ClipPanel } from './components/ClipPanel';
import { DimensionPanel } from './components/DimensionPanel';
import { DrawingSearch } from './components/DrawingSearch';
import { EmptyState } from './components/EmptyState';
import { ExplodePanel } from './components/ExplodePanel';
import { Export3dDialog } from './components/Export3dDialog';
import { ExportCropStudio } from './components/ExportCropStudio';
import { ExportPageDialog } from './components/ExportPageDialog';
import { ExportPdfDialog } from './components/ExportPdfDialog';
import { LayoutTabs } from './components/LayoutTabs';
import { MeasurePanel } from './components/MeasurePanel';
import { ModelAnimBar } from './components/ModelAnimBar';
import { ModelTree } from './components/ModelTree';
import { PartsPanel } from './components/PartsPanel';
import { TilePanel } from './components/TilePanel';
import { QuadViews } from './components/QuadViews';
import { matchKey, navPreset } from './navigation';
import { RightPanel } from './components/RightPanel';
import { DropOverlay, LoadingOverlay, StatusBar, Toasts } from './components/Overlays';
import { SettingsDialog } from './components/SettingsDialog';
import { ShareDialog } from './components/ShareDialog';
import { TopBar } from './components/TopBar';
import { UpdateDialog } from './components/UpdateDialog';
import { CadContextMenu } from './components/cad/CadContextMenu';
import { CadConstraintBar } from './components/cad/CadConstraintBar';
import { CadHudBar } from './components/cad/CadHudBar';
import { CadInspectorPanel } from './components/cad/CadInspectorPanel';
import { CadLayerPanel } from './components/cad/CadLayerPanel';
import { CadToolbar } from './components/cad/CadToolbar';
import { cls } from './components/ui';
import { startShare, whenShareAccessible } from './sync';
import { getState, useStore, useT } from './store';
import { onSystemThemeChange } from './theme';

function isTyping(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null;
  return !!el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT' || el.isContentEditable);
}

/** 键盘快捷键 */
function useShortcuts() {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (isTyping(e.target) || getState().settingsOpen || getState().updateDialogOpen || getState().cadEditMode || getState().exportPdfMode !== null) return;
      const mod = e.metaKey || e.ctrlKey;
      // 当前操作方式（Blender / Rhino / SolidWorks…）的视图快捷键优先
      if (getState().model) {
        const cmd = matchKey(navPreset(getState().navPreset), e);
        if (cmd) {
          e.preventDefault();
          runViewCommand(cmd);
          return;
        }
      }
      if (mod && e.key.toLowerCase() === 'c' && getState().model && !getState().model?.flat) {
        if (getState().selection !== null || getState().panels.parts) {
          e.preventDefault();
          void copyToShibaCad('selected');
          return;
        }
      }
      if (mod && e.key.toLowerCase() === 'a') {
        e.preventDefault();
        if (getState().model && !getState().model?.flat && getState().panels.explode && getState().explodeMode === 'manual') {
          selectAllVisibleParts();
        }
        return;
      }
      if (mod && e.key.toLowerCase() === 'o') {
        e.preventDefault();
        void pickAndOpen();
        return;
      }
      if (mod && e.key.toLowerCase() === 'z' && getState().model) {
        e.preventDefault();
        if (e.shiftKey) redo();
        else undo();
        return;
      }
      if (mod && e.key.toLowerCase() === 'y' && getState().model) {
        e.preventDefault();
        redo();
        return;
      }
      if (mod && e.key.toLowerCase() === 'f' && getState().model?.flat) {
        e.preventDefault();
        toggleDrawingSearch(true);
        return;
      }
      if (mod || e.altKey || !getState().model) return;
      const key = e.key.toLowerCase();
      const n = Number(e.key);
      const drawing = !!getState().model?.flat;
      if (!drawing && n >= 1 && n <= DISPLAY_MODES.length) return setDisplayMode(DISPLAY_MODES[n - 1]);
      if (key === 'f') return fitAll();
      if (key === 'e' && !drawing) return togglePanel('explode');
      if (key === 'c' && !drawing) return togglePanel('clip');
      if (key === 'l' && !drawing) return togglePartsMode();
      if (key === 'm') return togglePanel('measure');
      if (key === 'd') return togglePanel('dimension');
      if (key === 'p') return toggleProjection();
      if (key === 'q' && !drawing) return toggleLayout();
      if (key === 'h') return hideSelected();
      if (key === 'i') return isolateSelected();
      if (key === 'u') return showAll();
      if (key === 'b' && !drawing && getState().panels.explode && getState().explodeMode === 'manual') {
        setManualExplodeTool(getState().manualExplode.tool === 'box' ? 'select' : 'box');
        return;
      }
      if (key === 'enter' && (confirmCalloutPlacement() || confirmDimensionPlacement())) return e.preventDefault();
      if ((key === 'delete' || key === 'backspace') && getState().calloutSelected) {
        e.preventDefault();
        removeCallout(getState().calloutSelected!);
        return;
      }
      if ((key === 'delete' || key === 'backspace') && getState().dimensionSelected && !getState().dimensionSelected!.startsWith('auto-')) {
        e.preventDefault();
        removeDimension(getState().dimensionSelected!);
        return;
      }
      if (key === 'escape') return escape();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
}

/** 实时监测顶部工具栏下边缘，避免工具栏折行时遮挡左右侧边栏标签与视图立方体 */
function useTopbarBottom(hasModel: boolean): number {
  const [bottom, setBottom] = useState(70);
  useEffect(() => {
    const bar = document.querySelector('.topbar') ?? document.querySelector('.window-titlebar');
    if (!bar) return;
    const update = () => {
      const rect = bar.getBoundingClientRect();
      setBottom(Math.max(52, Math.round(rect.bottom + 10)));
    };
    update();
    const ro = new ResizeObserver(update);
    ro.observe(bar);
    window.addEventListener('resize', update);
    return () => {
      ro.disconnect();
      window.removeEventListener('resize', update);
    };
  }, [hasModel]);
  return bottom;
}

/**
 * 四视图的可用区域：避开顶栏、左右面板和底部状态栏（面板是浮在视口上的，四视图不应该被挡住）。
 * 结果写成 CSS 变量，四个格子的位置在 styles.css 里用 calc 算。
 */
function useQuadInsets(active: boolean, left: false | number, right: false | number): CSSProperties | undefined {
  const [top, setTop] = useState(70);
  const [narrow, setNarrow] = useState(() => window.innerWidth < 760);
  useEffect(() => {
    if (!active) return;
    const bar = document.querySelector('.topbar');
    const update = () => {
      setNarrow(window.innerWidth < 760);
      if (bar) setTop(Math.round(bar.getBoundingClientRect().bottom + 8));
    };
    update();
    const ro = new ResizeObserver(update);
    if (bar) ro.observe(bar);
    window.addEventListener('resize', update);
    return () => {
      ro.disconnect();
      window.removeEventListener('resize', update);
    };
  }, [active]);
  if (!active) return undefined;
  const side = (width: false | number) => (narrow ? 6 : width ? 12 + width + 8 : 12);
  return {
    ['--qa-top' as string]: `${top}px`,
    ['--qa-left' as string]: `${side(left)}px`,
    ['--qa-right' as string]: `${side(right)}px`,
    ['--qa-bottom' as string]: narrow ? '48px' : '52px',
  };
}

/** 整个窗口都可以拖入文件 */
function useFileDrop(): boolean {
  const [dragging, setDragging] = useState(false);
  useEffect(() => {
    let depth = 0;
    const hasFiles = (e: DragEvent) => !!e.dataTransfer && Array.from(e.dataTransfer.types).includes('Files');
    const onEnter = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      depth++;
      setDragging(true);
    };
    const onOver = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
    };
    const onLeave = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      depth = Math.max(0, depth - 1);
      if (depth === 0) setDragging(false);
    };
    const onDrop = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      depth = 0;
      setDragging(false);
      void collectDroppedFiles(e.dataTransfer).then((files) => {
        if (files.length) void openFiles(files);
      });
    };
    window.addEventListener('dragenter', onEnter);
    window.addEventListener('dragover', onOver);
    window.addEventListener('dragleave', onLeave);
    window.addEventListener('drop', onDrop);
    return () => {
      window.removeEventListener('dragenter', onEnter);
      window.removeEventListener('dragover', onOver);
      window.removeEventListener('dragleave', onLeave);
      window.removeEventListener('drop', onDrop);
    };
  }, []);
  return dragging;
}

export function App() {
  const t = useT();
  const viewportRef = useRef<HTMLDivElement>(null);
  const cubeRef = useRef<HTMLDivElement>(null);
  const model = useStore((s) => s.model);
  const cadEditMode = useStore((s) => s.cadEditMode);
  const cadSessionMode = useStore((s) => s.cadSessionMode);
  const drawing2dLock = useStore((s) => s.drawing2dLock);
  const displayMode = useStore((s) => s.displayMode);
  const renderMode = useStore((s) => s.renderMode);
  const layout = useStore((s) => s.layout);
  const quad = layout === 'quad' && !!model && !model.flat;
  const paperBg = !!model && !model.flat && displayMode === 'illustration' && renderMode === 'raster';
  const loading = useStore((s) => s.loading);
  const panels = useStore((s) => s.panels);
  const leftTab = useStore((s) => s.leftTab);
  const assemblyActive = useStore((s) => s.assemblyState.active);
  const assemblyExporting = useStore((s) => s.assemblyExporting);
  const modelAnim = useStore((s) => s.modelAnim);
  const animSubTab = useStore((s) => s.animSubTab);
  const exportStudioOpen = useStore((s) => s.exportStudioOpen);
  const panelWidths = useStore((s) => s.panelWidths);
  const shareAuth = useStore((s) => s.shareAuth);
  const hasModelClips = modelAnim.clips.length > 0;
  const dockFree =
    !!model &&
    !model.flat &&
    !cadEditMode &&
    !exportStudioOpen &&
    !panels.parts &&
    !panels.explode &&
    !panels.clip &&
    !panels.measure &&
    !panels.dimension;
  const showModelAnimDock =
    dockFree &&
    hasModelClips &&
    !assemblyActive &&
    assemblyExporting === null &&
    (modelAnim.playing || (panels.tree && leftTab === 'animation' && animSubTab === 'model') || (!panels.tree && hasModelClips));
  const showAssemblyDock =
    dockFree &&
    !showModelAnimDock &&
    ((panels.tree && leftTab === 'animation' && (!hasModelClips || animSubTab === 'assembly')) || assemblyActive || assemblyExporting !== null);
  const topbarBottom = useTopbarBottom(!!model);
  const quadInsets = useQuadInsets(quad, (panels.parts || panels.tree) && panelWidths.left, panels.info && panelWidths.right);
  const appStyle: CSSProperties = {
    ...quadInsets,
    ['--panel-top' as string]: `${topbarBottom}px`,
    ['--right-panel-w' as string]: `${panelWidths.right}px`,
  };
  const dragging = useFileDrop();
  useShortcuts();

  useEffect(() => mountViewer(viewportRef.current!, cubeRef.current!), []);
  useEffect(() => void refreshRecent(), []);

  // 共享：页面由 ShibaLens 的服务提供时（局域网 / 外网 / 桌面版内置服务）连接在线列表和画面同步
  useEffect(() => startShare(), []);

  // 桌面版：双击关联文件、拖到程序图标上打开
  useEffect(() => getPlatform().onOpenFiles?.((files) => void openFiles(files)), []);

  // 桌面版：启动几秒后静默检查一次更新，之后每 6 小时再查一次
  useEffect(() => startUpdateSchedule(), []);
  useEffect(() => onSystemThemeChange(syncSystemTheme), []);

  // 支持 ?model=<url> 直接打开模型（分享链接、桌面端文件关联都可以复用）
  useEffect(() => {
    const url = new URLSearchParams(location.search).get('model');
    // 共享的页面要先输对访问密码才能取模型
    if (url) void whenShareAccessible().then(() => openUrl(url));
  }, []);

  return (
    <div className={cls('app', quad && 'quad', paperBg && 'paper-bg')} style={appStyle}>
      <div
        className="viewport"
        ref={viewportRef}
        onDragOver={(e) => {
          // 从材质库拖材质到模型上：经过的零件会被选中，作为放下的目标
          if (!e.dataTransfer.types.includes(MATERIAL_MIME)) return;
          e.preventDefault();
          e.dataTransfer.dropEffect = 'copy';
          previewMaterialTarget(e);
        }}
        onDrop={(e) => {
          const raw = e.dataTransfer.getData(MATERIAL_MIME);
          if (!raw) return;
          e.preventDefault();
          try {
            applyMaterialAt(e, JSON.parse(raw));
          } catch {
            /* 不是有效的材质数据 */
          }
        }}
      />
      {quad && <QuadViews />}
      {/* 视图立方体：画布由 Viewer 放进去；没有模型或图纸处于 2D 锁定时隐藏 */}
      <div className={cls('viewcube', (!model || (model.flat && drawing2dLock)) && 'hidden', panels.info && 'shifted', renderMode === 'pathtrace' && 'dim')}>
        <div ref={cubeRef} />
        <button type="button" className="viewcube-home" aria-label={t('viewcube.home')} data-tip={t('viewcube.home')} onClick={() => setView('iso')}>
          <House size={14} />
        </button>
      </div>
      <TopBar />
      {!cadEditMode && <DrawingSearch />}
      {!cadEditMode && <LayoutTabs />}
      {model && cadEditMode && cadSessionMode === 'edit' && <CadToolbar />}
      {model && panels.tree && !panels.parts && (cadEditMode ? <CadLayerPanel /> : <ModelTree />)}
      {model && panels.parts && !model.flat && <PartsPanel />}
      {model && panels.info && (cadEditMode ? <CadInspectorPanel /> : <RightPanel />)}
      {model && panels.explode && !model.flat && <ExplodePanel />}
      {model && panels.clip && !model.flat && <ClipPanel />}
      {model && panels.measure && !cadEditMode && <MeasurePanel />}
      {model && panels.dimension && !cadEditMode && <DimensionPanel />}
      {model && exportStudioOpen && !cadEditMode && <ExportCropStudio />}
      {model && panels.parts && !panels.measure && !panels.dimension && !exportStudioOpen && !model.flat && <TilePanel />}
      {showModelAnimDock && <ModelAnimBar />}
      {showAssemblyDock && <AssemblyPlaybackBar />}
      {model && !cadEditMode && !model.flat && <AssemblyOverlay dockVisible={showAssemblyDock} />}
      {!model && !loading && <EmptyState />}
      {model && (cadEditMode ? <CadHudBar /> : <StatusBar />)}
      {model && cadEditMode && cadSessionMode === 'edit' && <CadConstraintBar />}
      {model && cadEditMode && <CadContextMenu />}
      <LoadingOverlay />
      {dragging && <DropOverlay />}
      <SettingsDialog />
      <UpdateDialog />
      <ShareDialog />
      <Export3dDialog />
      <ExportPageDialog />
      <ExportPdfDialog />
      {shareAuth === 'required' && <AccessGate />}
      <Toasts />
    </div>
  );
}
