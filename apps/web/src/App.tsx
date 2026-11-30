import { useEffect, useRef, useState } from 'react';
import { getPlatform } from '@shibalens/platform';
import {
  applyMaterialAt,
  checkForUpdates,
  DISPLAY_MODES,
  escape,
  fetchShareInfo,
  fitAll,
  hideSelected,
  isolateSelected,
  MATERIAL_MIME,
  previewMaterialTarget,
  refreshRecent,
  mountViewer,
  openFiles,
  openUrl,
  pickAndOpen,
  setDisplayMode,
  showAll,
  syncSystemTheme,
  togglePanel,
  toggleProjection,
} from './actions';
import { EmptyState } from './components/EmptyState';
import { ExplodePanel } from './components/ExplodePanel';
import { MeasurePanel } from './components/MeasurePanel';
import { ModelTree } from './components/ModelTree';
import { RightPanel } from './components/RightPanel';
import { DropOverlay, LoadingOverlay, StatusBar, Toasts } from './components/Overlays';
import { SettingsDialog } from './components/SettingsDialog';
import { ShareDialog } from './components/ShareDialog';
import { TopBar } from './components/TopBar';
import { reportModel, startPresence } from './presence';
import { getState, setState, useStore } from './store';
import { onSystemThemeChange } from './theme';

function isTyping(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null;
  return !!el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT' || el.isContentEditable);
}

/** 键盘快捷键 */
function useShortcuts() {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (isTyping(e.target) || getState().settingsOpen) return;
      const mod = e.metaKey || e.ctrlKey;
      if (mod && e.key.toLowerCase() === 'o') {
        e.preventDefault();
        void pickAndOpen();
        return;
      }
      if (mod || e.altKey || !getState().model) return;
      const key = e.key.toLowerCase();
      const n = Number(e.key);
      if (n >= 1 && n <= DISPLAY_MODES.length) return setDisplayMode(DISPLAY_MODES[n - 1]);
      if (key === 'f') return fitAll();
      if (key === 'e') return togglePanel('explode');
      if (key === 'm') return togglePanel('measure');
      if (key === 'p') return toggleProjection();
      if (key === 'h') return hideSelected();
      if (key === 'i') return isolateSelected();
      if (key === 'u') return showAll();
      if (key === 'escape') return escape();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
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
      const files = Array.from(e.dataTransfer?.files ?? []);
      if (files.length) void openFiles(files);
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
  const viewportRef = useRef<HTMLDivElement>(null);
  const model = useStore((s) => s.model);
  const loading = useStore((s) => s.loading);
  const panels = useStore((s) => s.panels);
  const dragging = useFileDrop();
  useShortcuts();

  useEffect(() => mountViewer(viewportRef.current!), []);
  useEffect(() => void refreshRecent(), []);

  // 在线访客：页面由 ShibaLens 服务提供时（局域网 / 外网）连接在线列表，并告诉主机自己在看哪个模型
  useEffect(() => {
    let stop: (() => void) | null = null;
    let unsub: (() => void) | null = null;
    let cancelled = false;
    void fetchShareInfo().then((info) => {
      if (!info || cancelled) return;
      stop = startPresence((list) => setState({ presence: list }));
      reportModel(getState().model?.name ?? null);
      unsub = useStore.subscribe((s, prev) => {
        if (s.model !== prev.model) reportModel(s.model?.name ?? null);
      });
    });
    return () => {
      cancelled = true;
      stop?.();
      unsub?.();
    };
  }, []);

  // 桌面版：双击关联文件、拖到程序图标上打开
  useEffect(() => getPlatform().onOpenFiles?.((files) => void openFiles(files)), []);

  // 桌面版：启动几秒后静默检查一次更新
  useEffect(() => {
    if (!getPlatform().updater) return;
    const timer = setTimeout(() => void checkForUpdates(true), 4000);
    return () => clearTimeout(timer);
  }, []);
  useEffect(() => onSystemThemeChange(syncSystemTheme), []);

  // 支持 ?model=<url> 直接打开模型（分享链接、桌面端文件关联都可以复用）
  useEffect(() => {
    const url = new URLSearchParams(location.search).get('model');
    if (url) void openUrl(url);
  }, []);

  return (
    <div className="app">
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
      <TopBar />
      {model && panels.tree && <ModelTree />}
      {model && panels.info && <RightPanel />}
      {model && panels.explode && <ExplodePanel />}
      {model && panels.measure && <MeasurePanel />}
      {!model && !loading && <EmptyState />}
      {model && <StatusBar />}
      <LoadingOverlay />
      {dragging && <DropOverlay />}
      <SettingsDialog />
      <ShareDialog />
      <Toasts />
    </div>
  );
}
