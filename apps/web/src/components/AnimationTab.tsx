import {
  ArrowUpDown,
  Boxes,
  ChevronDown,
  ChevronRight,
  Eye,
  EyeOff,
  Film,
  LayoutGrid,
  LayoutList,
  List,
  ListOrdered,
  Pause,
  Pencil,
  Play,
  Ungroup,
  X,
} from 'lucide-react';
import { memo, useEffect, useMemo, useRef, useState } from 'react';
import {
  focusObject,
  focusObjects,
  groupAssemblyByModel,
  groupAssemblyBySimilarName,
  groupAssemblySteps,
  mergeIntoAssemblyStep,
  movePartFromAssemblyGroup,
  objectThumbnail,
  pauseModelAnimation,
  removePartFromAssemblyGroup,
  reorderAssemblySteps,
  reorderAssemblyStepsByPickOrder,
  resolveAssemblyPartName,
  resolveAssemblyStepDefaultName,
  resolveAssemblyStepName,
  select,
  selectModelAnimation,
  setAllAssemblyStepsEnabled,
  setAssemblySettings,
  sortAssemblySteps,
  ungroupAllAssemblySteps,
  ungroupAssemblyStep,
  updateAssemblyStep,
} from '../actions';
import { setState, useStore, useT, type AssemblyListView } from '../store';
import { cls, IconButton, Menu, MenuItem, MenuSeparator } from './ui';

const STEP_MIME = 'application/x-shibalens-anim-step';

type DragPayload =
  | { kind: 'step'; stepId: string }
  | { kind: 'member'; fromStepId: string; partId: number };

type DropHint = { stepId: string; pos: 'before' | 'after' | 'into' };

// ───────────────────────── 分帧懒加载缩略图队列 ─────────────────────────

const thumbQueue: (() => void)[] = [];
let thumbPumping = false;

function enqueueThumb(job: () => void): void {
  thumbQueue.push(job);
  if (!thumbPumping) pumpThumbs();
}

function pumpThumbs(): void {
  thumbPumping = true;
  requestAnimationFrame(() => {
    const start = performance.now();
    while (thumbQueue.length && performance.now() - start < 10) {
      thumbQueue.shift()!();
    }
    if (thumbQueue.length) pumpThumbs();
    else thumbPumping = false;
  });
}

const StepThumb = memo(function StepThumb({
  ids,
  width,
  height,
  className,
  revision,
}: {
  ids: number[];
  width: number;
  height: number;
  className?: string;
  revision: string;
}) {
  const hostRef = useRef<HTMLDivElement>(null);
  const [visible, setVisible] = useState(() => typeof IntersectionObserver === 'undefined');
  const [url, setUrl] = useState('');
  const idsKey = ids.join(',');

  useEffect(() => {
    if (visible) return;
    const el = hostRef.current;
    if (!el || typeof IntersectionObserver === 'undefined') {
      setVisible(true);
      return;
    }
    const io = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          setVisible(true);
          io.disconnect();
        }
      },
      { rootMargin: '120px' },
    );
    io.observe(el);
    return () => io.disconnect();
  }, [visible]);

  useEffect(() => {
    if (!visible) return;
    let alive = true;
    const idList = idsKey ? idsKey.split(',').map(Number) : [];
    enqueueThumb(() => {
      if (!alive) return;
      setUrl(objectThumbnail(idList, width, height));
    });
    return () => {
      alive = false;
    };
  }, [visible, idsKey, width, height, revision]);

  return (
    <div ref={hostRef} className={cls('anim-thumb', !url && 'loading', className)}>
      {url && <img src={url} alt="" draggable={false} />}
    </div>
  );
});

/**
 * 左侧「动画」选项卡：专注于零件顺序、视图切换（紧凑列表 / 缩略图列表 / 缩略图网格）、
 * 整行拖拽排序、点选快速排序、零件分组与名称说明编辑；播放控制、参数与导出由底部独立浮动播放条承载。
 */
export function AnimationTab() {
  const t = useT();
  const steps = useStore((s) => s.assemblySteps);
  const state = useStore((s) => s.assemblyState);
  const settings = useStore((s) => s.assemblySettings);
  const modelAnim = useStore((s) => s.modelAnim);
  const animSubTab = useStore((s) => s.animSubTab);
  const hasModelClips = modelAnim.clips.length > 0;
  const activeSubTab = hasModelClips ? animSubTab : 'assembly';
  const selection = useStore((s) => s.selection);
  const exporting = useStore((s) => s.assemblyExporting);
  const materialVersion = useStore((s) => s.materialVersion);
  const upAxis = useStore((s) => s.model?.upAxis ?? 'Y');
  const thumbRevision = `${materialVersion}:${upAxis}`;

  const [editingStepId, setEditingStepId] = useState<string | null>(null);
  const [expandedGroups, setExpandedGroups] = useState<Set<string>>(() => new Set());
  const [selectMode, setSelectMode] = useState(false);
  /** 有序点选列表：记录点击顺序，既可「按选序排」也可「成组」 */
  const [selectedOrder, setSelectedOrder] = useState<string[]>([]);
  const lastClickedStepId = useRef<string | null>(null);
  const prevSelectionRef = useRef<number | null>(selection);

  const [dragState, setDragState] = useState<DragPayload | null>(null);
  const dragRef = useRef<DragPayload | null>(null);
  const [dropHint, setDropHint] = useState<DropHint | null>(null);

  const listRef = useRef<HTMLDivElement>(null);

  const listView: AssemblyListView =
    settings.listView === 'list' || settings.listView === 'grid' || settings.listView === 'thumbs'
      ? settings.listView
      : 'thumbs';
  const isGrid = listView === 'grid';
  const showThumbs = listView !== 'list';

  const pickIndexByStep = useMemo(() => {
    const map = new Map<string, number>();
    selectedOrder.forEach((id, i) => map.set(id, i + 1));
    return map;
  }, [selectedOrder]);

  // 统计每个启用步骤的序号（1..S）
  const enabledOrder = useMemo(() => {
    const map = new Map<string, number>();
    let n = 0;
    for (const s of steps) {
      if (s.enabled && s.parts.length > 0) map.set(s.stepId, ++n);
    }
    return map;
  }, [steps]);

  const enabledSteps = useMemo(() => steps.filter((s) => s.enabled && s.parts.length > 0), [steps]);
  const enabledCount = enabledSteps.length;
  const hasAnyGroup = useMemo(() => steps.some((s) => s.parts.length > 1), [steps]);
  const hasAssemblies = useMemo(() => steps.some((s) => s.parts.some((p) => p.assemblyName.trim() !== '')), [steps]);
  const activeStepId =
    state.active && state.stepIndex >= 0 && state.stepIndex < enabledSteps.length
      ? enabledSteps[state.stepIndex].stepId
      : null;

  // 在点选排序/多选模式下，直接在 3D 视口点选零件也会按点击顺序加入点选队列
  useEffect(() => {
    const prevSel = prevSelectionRef.current;
    prevSelectionRef.current = selection;
    if (!selectMode || selection === null || selection === prevSel) return;
    const hit = steps.find((s) => s.parts.some((p) => p.id === selection));
    if (!hit) return;
    setSelectedOrder((prev) => (prev.includes(hit.stepId) ? prev : [...prev, hit.stepId]));
    lastClickedStepId.current = hit.stepId;
  }, [selectMode, selection, steps]);

  // 播放时自动把当前正在插入的步骤/分组滚入可见区域
  useEffect(() => {
    if (!state.playing || !activeStepId || dragState !== null || editingStepId !== null) return;
    const row = listRef.current?.querySelector(`[data-step-id="${activeStepId}"]`);
    row?.scrollIntoView({ block: 'nearest' });
  }, [state.playing, activeStepId, dragState, editingStepId]);

  // 步骤变化时清理失效的编辑与点选状态
  useEffect(() => {
    const valid = new Set(steps.map((s) => s.stepId));
    if (editingStepId !== null && !valid.has(editingStepId)) setEditingStepId(null);
    setSelectedOrder((prev) => {
      if (prev.length === 0) return prev;
      const filtered = prev.filter((id) => valid.has(id));
      return filtered.length === prev.length ? prev : filtered;
    });
  }, [steps, editingStepId]);

  if (activeSubTab === 'model' && hasModelClips) {
    return (
      <div className="anim-panel">
        <div className="anim-subtabs">
          <button type="button" className="anim-subtab active" onClick={() => setState({ animSubTab: 'model' })}>
            <Film size={13} />
            <span>{t('modelAnim.tabModel')}</span>
            <span className="tab-count">{modelAnim.clips.length}</span>
          </button>
          <button type="button" className="anim-subtab" onClick={() => setState({ animSubTab: 'assembly' })}>
            <Boxes size={13} />
            <span>{t('modelAnim.tabAssembly')}</span>
          </button>
        </div>
        <div className="anim-list-head">
          <span>{t('modelAnim.clipsTitle')}</span>
          <span className="muted">{modelAnim.clips.length}</span>
        </div>
        <div className="model-anim-list">
          {modelAnim.clips.map((clip) => {
            const isCurrent = modelAnim.clipIndex === clip.index;
            const isPlaying = isCurrent && modelAnim.playing;
            return (
              <button
                key={clip.index}
                type="button"
                className={cls('model-anim-row', isCurrent && 'active')}
                onClick={() => {
                  if (isPlaying) pauseModelAnimation();
                  else selectModelAnimation(clip.index, true);
                }}
              >
                <span className="model-anim-play-icon">{isPlaying ? <Pause size={13} /> : <Play size={13} />}</span>
                <span className="model-anim-clip-name" title={clip.name}>
                  {clip.name}
                </span>
                <span className="model-anim-clip-dur">{clip.duration.toFixed(1)}s</span>
              </button>
            );
          })}
        </div>
      </div>
    );
  }

  if (steps.length === 0) {
    return (
      <div className="anim-panel">
        {hasModelClips && (
          <div className="anim-subtabs">
            <button type="button" className="anim-subtab" onClick={() => setState({ animSubTab: 'model' })}>
              <Film size={13} />
              <span>{t('modelAnim.tabModel')}</span>
              <span className="tab-count">{modelAnim.clips.length}</span>
            </button>
            <button type="button" className="anim-subtab active" onClick={() => setState({ animSubTab: 'assembly' })}>
              <Boxes size={13} />
              <span>{t('modelAnim.tabAssembly')}</span>
            </button>
          </div>
        )}
        <div className="empty-hint anim-empty">{t('anim.empty')}</div>
      </div>
    );
  }

  const resolveDropPos = (
    payload: DragPayload,
    targetStepId: string,
    targetIsGroup: boolean,
    clientX: number,
    clientY: number,
    rect: DOMRect,
  ): 'before' | 'after' | 'into' => {
    const relX = (clientX - rect.left) / Math.max(1, rect.width);
    const relY = (clientY - rect.top) / Math.max(1, rect.height);
    if (targetIsGroup) {
      const canMergeInto = payload.kind === 'step' ? payload.stepId !== targetStepId : payload.fromStepId !== targetStepId;
      const inCenter = isGrid ? relX > 0.2 && relX < 0.8 && relY > 0.2 && relY < 0.8 : relY > 0.22 && relY < 0.78;
      if (canMergeInto && inCenter) return 'into';
    }
    if (payload.kind === 'step') {
      const fromIdx = steps.findIndex((s) => s.stepId === payload.stepId);
      const toIdx = steps.findIndex((s) => s.stepId === targetStepId);
      if (fromIdx >= 0 && toIdx >= 0 && !targetIsGroup) {
        if (toIdx === fromIdx - 1) return 'before';
        if (toIdx === fromIdx + 1) return 'after';
      }
    }
    return (isGrid ? relX : relY) <= 0.5 ? 'before' : 'after';
  };

  const toggleGroupExpand = (stepId: string) => {
    setExpandedGroups((prev) => {
      const next = new Set(prev);
      if (next.has(stepId)) next.delete(stepId);
      else next.add(stepId);
      return next;
    });
  };

  const enterSelectMode = () => {
    setSelectedOrder([]);
    setSelectMode(true);
    // 清空当前 3D 选中，确保在视口中点任意零件都能立即触发 #1 点选
    prevSelectionRef.current = null;
    select(null);
  };

  const toggleStepSelected = (stepId: string, shiftKey = false) => {
    setSelectedOrder((prev) => {
      if (shiftKey && lastClickedStepId.current) {
        const a = steps.findIndex((s) => s.stepId === lastClickedStepId.current);
        const b = steps.findIndex((s) => s.stepId === stepId);
        if (a >= 0 && b >= 0) {
          const next = [...prev];
          const dir = a <= b ? 1 : -1;
          for (let i = a; dir > 0 ? i <= b : i >= b; i += dir) {
            const id = steps[i].stepId;
            if (!next.includes(id)) next.push(id);
          }
          return next;
        }
      }
      if (prev.includes(stepId)) return prev.filter((id) => id !== stepId);
      return [...prev, stepId];
    });
    lastClickedStepId.current = stepId;
  };

  const handleApplyPickOrder = () => {
    if (selectedOrder.length === 0) return;
    reorderAssemblyStepsByPickOrder(selectedOrder);
    setSelectedOrder([]);
    setSelectMode(false);
  };

  const handleGroupSelected = () => {
    const createdId = groupAssemblySteps(selectedOrder);
    if (createdId) {
      setExpandedGroups((prev) => new Set(prev).add(createdId));
    }
    setSelectedOrder([]);
    setSelectMode(false);
  };

  const clearSelection = () => {
    setSelectedOrder([]);
    setSelectMode(false);
  };

  const showSelectionUi = selectMode || selectedOrder.length > 0;

  const viewOptions: { id: AssemblyListView; icon: typeof List; label: string }[] = [
    { id: 'list', icon: List, label: t('anim.viewList') },
    { id: 'thumbs', icon: LayoutList, label: t('anim.viewThumbs') },
    { id: 'grid', icon: LayoutGrid, label: t('anim.viewGrid') },
  ];

  return (
    <div className="anim-panel">
      {hasModelClips && (
        <div className="anim-subtabs">
          <button type="button" className="anim-subtab" onClick={() => setState({ animSubTab: 'model' })}>
            <Film size={13} />
            <span>{t('modelAnim.tabModel')}</span>
            <span className="tab-count">{modelAnim.clips.length}</span>
          </button>
          <button type="button" className="anim-subtab active" onClick={() => setState({ animSubTab: 'assembly' })}>
            <Boxes size={13} />
            <span>{t('modelAnim.tabAssembly')}</span>
          </button>
        </div>
      )}
      {/* 零件排序、视图切换与点选排序/分组工具栏 */}
      <div className="anim-list-head">
        <span>{t('anim.partsTitle')}</span>
        <span className="muted">
          {enabledCount}/{steps.length}
        </span>
        <div className="spacer" />
        <div className="anim-view-switch" role="radiogroup" aria-label={t('anim.partsTitle')}>
          {viewOptions.map(({ id, icon: Icon, label }) => (
            <button
              key={id}
              type="button"
              role="radio"
              aria-checked={listView === id}
              aria-label={label}
              title={label}
              className={cls('anim-view-btn', listView === id && 'active')}
              onClick={() => setAssemblySettings({ listView: id })}
            >
              <Icon size={13} />
            </button>
          ))}
        </div>
        <IconButton
          label={t('anim.selectForGroup')}
          active={showSelectionUi}
          onClick={() => {
            if (showSelectionUi) clearSelection();
            else enterSelectMode();
          }}
          disabled={steps.length < 2 || exporting !== null}
          tipSide="none"
          className="sm"
        >
          <ListOrdered size={14} />
        </IconButton>
        <Menu
          align="end"
          trigger={({ open, toggle }) => (
            <IconButton label={t('anim.sort')} active={open} onClick={toggle} tipSide="none" className="sm">
              <ArrowUpDown size={14} />
            </IconButton>
          )}
        >
          {(close) => (
            <>
              <MenuItem label={t('anim.sortByPick')} onClick={() => (close(), enterSelectMode())} />
              <MenuSeparator />
              {hasAssemblies && (
                <MenuItem label={t('anim.groupByAssembly')} onClick={() => (close(), groupAssemblyByModel())} />
              )}
              <MenuItem label={t('anim.groupByName')} onClick={() => (close(), groupAssemblyBySimilarName())} />
              {hasAnyGroup && (
                <MenuItem label={t('anim.ungroupAll')} onClick={() => (close(), ungroupAllAssemblySteps())} />
              )}
              <MenuSeparator />
              <MenuItem label={t('anim.sortOriginal')} onClick={() => (close(), sortAssemblySteps('original'))} />
              <MenuItem label={t('anim.sortBottomUp')} onClick={() => (close(), sortAssemblySteps('bottomUp'))} />
              <MenuItem label={t('anim.sortTopDown')} onClick={() => (close(), sortAssemblySteps('topDown'))} />
              <MenuItem label={t('anim.sortInsideOut')} onClick={() => (close(), sortAssemblySteps('insideOut'))} />
              <MenuItem label={t('anim.sortReverse')} onClick={() => (close(), sortAssemblySteps('reverse'))} />
              <MenuSeparator />
              <MenuItem label={t('anim.enableAll')} onClick={() => (close(), setAllAssemblyStepsEnabled(true))} />
              <MenuItem label={t('anim.disableAll')} onClick={() => (close(), setAllAssemblyStepsEnabled(false))} />
            </>
          )}
        </Menu>
      </div>

      {/* 点选排序 / 多选分组快捷栏 */}
      {showSelectionUi && (
        <div className="anim-select-bar">
          <span className="anim-select-label">
            {selectedOrder.length > 0 ? t('anim.selectedCount', { count: selectedOrder.length }) : t('anim.pickHint')}
          </span>
          <div className="spacer" />
          <button
            type="button"
            className="btn primary xs"
            disabled={selectedOrder.length < 1}
            onClick={handleApplyPickOrder}
            title={t('anim.sortByPick')}
          >
            <ListOrdered size={12} />
            <span>{t('anim.applyPickOrder')}</span>
          </button>
          <button
            type="button"
            className="btn ghost xs"
            disabled={selectedOrder.length < 2}
            onClick={handleGroupSelected}
          >
            <Boxes size={12} />
            <span>{t('anim.groupSelected')}</span>
          </button>
          <button type="button" className="anim-select-close" aria-label={t('anim.cancelSelect')} onClick={clearSelection}>
            <X size={13} />
          </button>
        </div>
      )}

      {/* 全高零件与分组列表（紧凑列表 / 缩略图列表 / 缩略图网格） */}
      <div className={cls('anim-list', `view-${listView}`)} ref={listRef} title={t('anim.dragHint')}>
        {steps.map((step) => {
          const isGroup = step.parts.length > 1;
          const isExpanded = isGroup && expandedGroups.has(step.stepId);
          const orderNo = enabledOrder.get(step.stepId);
          const pickNo = pickIndexByStep.get(step.stepId);
          const isChecked = pickNo !== undefined;
          const displayName = resolveAssemblyStepName(step, t);
          const defaultName = resolveAssemblyStepDefaultName(step, t);
          const isEditing = editingStepId === step.stepId;
          const isActive = activeStepId === step.stepId;
          const isInserted = state.active && orderNo !== undefined && (state.completed || orderNo - 1 < state.stepIndex);
          const isSelected3d = !isGroup && !showSelectionUi && selection === step.parts[0]?.id;
          const isDragging = dragState?.kind === 'step' && dragState.stepId === step.stepId;
          const isDropBefore = dropHint?.stepId === step.stepId && dropHint.pos === 'before' && !isDragging;
          const isDropAfter = dropHint?.stepId === step.stepId && dropHint.pos === 'after' && !isDragging;
          const isDropInto = dropHint?.stepId === step.stepId && dropHint.pos === 'into' && !isDragging;
          const hasNote = Boolean(step.customName.trim() || step.description.trim());
          const partIds = step.parts.map((p) => p.id);
          const isWideGrid = isGrid && (isExpanded || isEditing);

          const onSelectRow = (e: React.MouseEvent) => {
            if (showSelectionUi || e.ctrlKey || e.metaKey || e.shiftKey) {
              e.preventDefault();
              toggleStepSelected(step.stepId, e.shiftKey);
              return;
            }
            lastClickedStepId.current = step.stepId;
            if (step.parts.length > 0) select(step.parts[0].id);
          };

          const onFocusRow = () => {
            if (showSelectionUi) return;
            focusObjects(partIds);
          };

          return (
            <div
              key={step.stepId}
              data-step-id={step.stepId}
              className={cls(
                'anim-step',
                isGroup && 'is-group',
                isWideGrid && 'is-wide',
                !step.enabled && 'is-disabled',
                (isSelected3d || isChecked) && 'is-selected',
                isActive && 'is-active',
                isInserted && 'is-inserted',
                isDragging && 'is-dragging',
                isDropBefore && 'drop-before',
                isDropAfter && 'drop-after',
                isDropInto && 'drop-into',
              )}
              draggable={!isEditing && exporting === null}
              onDragStart={(e) => {
                if (isEditing) {
                  e.preventDefault();
                  return;
                }
                const payload: DragPayload = { kind: 'step', stepId: step.stepId };
                dragRef.current = payload;
                setDragState(payload);
                e.dataTransfer.setData(STEP_MIME, JSON.stringify(payload));
                e.dataTransfer.effectAllowed = 'move';
              }}
              onDragOver={(e) => {
                const payload = dragRef.current ?? dragState;
                if (!payload) return;
                if (payload.kind === 'step' && payload.stepId === step.stepId) return;
                e.preventDefault();
                e.dataTransfer.dropEffect = 'move';
                const pos = resolveDropPos(payload, step.stepId, isGroup, e.clientX, e.clientY, e.currentTarget.getBoundingClientRect());
                setDropHint((prev) => (prev?.stepId === step.stepId && prev.pos === pos ? prev : { stepId: step.stepId, pos }));
              }}
              onDragLeave={(e) => {
                if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
                  setDropHint((prev) => (prev?.stepId === step.stepId ? null : prev));
                }
              }}
              onDrop={(e) => {
                e.preventDefault();
                let payload = dragRef.current ?? dragState;
                if (!payload) {
                  try {
                    const raw = e.dataTransfer.getData(STEP_MIME);
                    if (raw) payload = JSON.parse(raw) as DragPayload;
                  } catch {
                    /* ignore */
                  }
                }
                if (payload) {
                  const pos = resolveDropPos(payload, step.stepId, isGroup, e.clientX, e.clientY, e.currentTarget.getBoundingClientRect());
                  if (payload.kind === 'step' && payload.stepId !== step.stepId) {
                    if (pos === 'into') {
                      mergeIntoAssemblyStep(payload.stepId, step.stepId);
                      setExpandedGroups((prev) => new Set(prev).add(step.stepId));
                    } else {
                      reorderAssemblySteps(payload.stepId, step.stepId, pos);
                    }
                  } else if (payload.kind === 'member') {
                    movePartFromAssemblyGroup(payload.fromStepId, payload.partId, step.stepId, pos);
                  }
                }
                dragRef.current = null;
                setDragState(null);
                setDropHint(null);
              }}
              onDragEnd={() => {
                dragRef.current = null;
                setDragState(null);
                setDropHint(null);
              }}
            >
              {isGrid ? (
                <div className={cls('anim-grid-card', isEditing && 'is-editing')} onClick={onSelectRow} onDoubleClick={onFocusRow}>
                  <div className="anim-grid-media">
                    <StepThumb ids={partIds} width={160} height={120} className="grid" revision={thumbRevision} />
                    <div className="anim-grid-top">
                      {showSelectionUi ? (
                        <button
                          type="button"
                          className={cls('anim-check', isChecked && 'checked')}
                          aria-pressed={isChecked}
                          onClick={(e) => {
                            e.stopPropagation();
                            toggleStepSelected(step.stepId, e.shiftKey);
                          }}
                        >
                          {pickNo ?? ''}
                        </button>
                      ) : (
                        <span className="anim-order">{orderNo ?? '—'}</span>
                      )}
                      <div className="spacer" />
                      <div className={cls('anim-grid-actions', isEditing && 'pinned')}>
                        <button
                          type="button"
                          className={cls('anim-row-btn', (isEditing || hasNote) && 'accent')}
                          aria-label={t('anim.editText')}
                          title={t('anim.editText')}
                          onClick={(e) => {
                            e.stopPropagation();
                            setEditingStepId((cur) => (cur === step.stepId ? null : step.stepId));
                          }}
                        >
                          <Pencil size={11} />
                        </button>
                        {isGroup && (
                          <button
                            type="button"
                            className="anim-row-btn"
                            aria-label={t('anim.ungroup')}
                            title={t('anim.ungroup')}
                            onClick={(e) => {
                              e.stopPropagation();
                              ungroupAssemblyStep(step.stepId);
                            }}
                          >
                            <Ungroup size={11} />
                          </button>
                        )}
                        <button
                          type="button"
                          className={cls('anim-row-btn', !step.enabled && 'off')}
                          aria-label={step.enabled ? t('anim.excludePart') : t('anim.includePart')}
                          title={step.enabled ? t('anim.excludePart') : t('anim.includePart')}
                          onClick={(e) => {
                            e.stopPropagation();
                            updateAssemblyStep(step.stepId, { enabled: !step.enabled });
                          }}
                        >
                          {step.enabled ? <Eye size={12} /> : <EyeOff size={12} />}
                        </button>
                      </div>
                    </div>
                    {isGroup && (
                      <button
                        type="button"
                        className="anim-grid-group-chip"
                        title={t('anim.groupSimultaneousHint', { count: step.parts.length })}
                        onClick={(e) => {
                          e.stopPropagation();
                          toggleGroupExpand(step.stepId);
                        }}
                      >
                        <Boxes size={11} />
                        <span>{t('anim.groupCountBadge', { count: step.parts.length })}</span>
                        {isExpanded ? <ChevronDown size={11} /> : <ChevronRight size={11} />}
                      </button>
                    )}
                  </div>
                  <div className="anim-grid-foot">
                    <div className="anim-step-name" title={displayName}>
                      {displayName}
                    </div>
                    {step.description.trim() && (
                      <div className="anim-step-desc" title={step.description}>
                        {step.description}
                      </div>
                    )}
                  </div>
                </div>
              ) : (
                <div
                  className={cls('anim-step-row', showThumbs && 'with-thumb', isEditing && 'is-editing')}
                  onClick={onSelectRow}
                  onDoubleClick={onFocusRow}
                >
                  {showSelectionUi ? (
                    <button
                      type="button"
                      className={cls('anim-check', isChecked && 'checked')}
                      aria-pressed={isChecked}
                      onClick={(e) => {
                        e.stopPropagation();
                        toggleStepSelected(step.stepId, e.shiftKey);
                      }}
                    >
                      {pickNo ?? ''}
                    </button>
                  ) : (
                    <span className="anim-order">{orderNo ?? '—'}</span>
                  )}
                  {isGroup && (
                    <button
                      type="button"
                      className="anim-twisty"
                      tabIndex={-1}
                      onClick={(e) => {
                        e.stopPropagation();
                        toggleGroupExpand(step.stepId);
                      }}
                    >
                      {isExpanded ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
                    </button>
                  )}
                  {showThumbs ? (
                    <StepThumb ids={partIds} width={112} height={84} className="row" revision={thumbRevision} />
                  ) : (
                    isGroup && <Boxes size={13} className="anim-group-icon" />
                  )}
                  <div className="anim-step-text">
                    <div className="anim-step-title-line">
                      <span className="anim-step-name" title={displayName}>
                        {displayName}
                      </span>
                      {isGroup && (
                        <span
                          className="anim-group-pill"
                          title={t('anim.groupSimultaneousHint', { count: step.parts.length })}
                        >
                          {t('anim.groupCountBadge', { count: step.parts.length })}
                        </span>
                      )}
                    </div>
                    {step.description.trim() && (
                      <div className={cls('anim-step-desc', showThumbs && 'two-lines')} title={step.description}>
                        {step.description}
                      </div>
                    )}
                  </div>
                  {!step.enabled && <EyeOff size={12} className="anim-skipped-mark" aria-hidden="true" />}
                  <div className={cls('anim-row-actions', isEditing && 'pinned')}>
                    <button
                      type="button"
                      className={cls('anim-row-btn', (isEditing || hasNote) && 'accent')}
                      aria-label={t('anim.editText')}
                      title={t('anim.editText')}
                      onClick={(e) => {
                        e.stopPropagation();
                        setEditingStepId((cur) => (cur === step.stepId ? null : step.stepId));
                      }}
                    >
                      <Pencil size={12} />
                    </button>
                    {isGroup && (
                      <button
                        type="button"
                        className="anim-row-btn"
                        aria-label={t('anim.ungroup')}
                        title={t('anim.ungroup')}
                        onClick={(e) => {
                          e.stopPropagation();
                          ungroupAssemblyStep(step.stepId);
                        }}
                      >
                        <Ungroup size={12} />
                      </button>
                    )}
                    <button
                      type="button"
                      className={cls('anim-row-btn', !step.enabled && 'off')}
                      aria-label={step.enabled ? t('anim.excludePart') : t('anim.includePart')}
                      title={step.enabled ? t('anim.excludePart') : t('anim.includePart')}
                      onClick={(e) => {
                        e.stopPropagation();
                        updateAssemblyStep(step.stepId, { enabled: !step.enabled });
                      }}
                    >
                      {step.enabled ? <Eye size={13} /> : <EyeOff size={13} />}
                    </button>
                  </div>
                </div>
              )}

              {/* 展开的分组内零件成员（直接整行可拖拽，操作按钮悬停显示） */}
              {isGroup && isExpanded && (
                <div className={cls('anim-group-members', isGrid && 'in-grid')}>
                  {step.parts.map((part) => {
                    const partName = resolveAssemblyPartName(part, t);
                    const memberDragging =
                      dragState?.kind === 'member' &&
                      dragState.fromStepId === step.stepId &&
                      dragState.partId === part.id;
                    return (
                      <div
                        key={part.id}
                        className={cls(
                          'anim-member-row',
                          showThumbs && 'with-thumb',
                          selection === part.id && 'is-selected',
                          memberDragging && 'is-dragging',
                        )}
                        draggable={exporting === null}
                        onDragStart={(e) => {
                          e.stopPropagation();
                          const payload: DragPayload = { kind: 'member', fromStepId: step.stepId, partId: part.id };
                          dragRef.current = payload;
                          setDragState(payload);
                          e.dataTransfer.setData(STEP_MIME, JSON.stringify(payload));
                          e.dataTransfer.effectAllowed = 'move';
                        }}
                        onDragEnd={(e) => {
                          e.stopPropagation();
                          dragRef.current = null;
                          setDragState(null);
                          setDropHint(null);
                        }}
                        onClick={(e) => {
                          e.stopPropagation();
                          select(part.id);
                        }}
                        onDoubleClick={(e) => {
                          e.stopPropagation();
                          focusObject(part.id);
                        }}
                      >
                        {showThumbs && (
                          <StepThumb ids={[part.id]} width={64} height={48} className="mini" revision={thumbRevision} />
                        )}
                        <span className="anim-member-name" title={partName}>
                          {partName}
                        </span>
                        <button
                          type="button"
                          className="anim-row-btn anim-member-remove"
                          aria-label={t('anim.removeFromGroup')}
                          title={t('anim.removeFromGroup')}
                          onClick={(e) => {
                            e.stopPropagation();
                            removePartFromAssemblyGroup(step.stepId, part.id);
                          }}
                        >
                          <X size={11} />
                        </button>
                      </div>
                    );
                  })}
                </div>
              )}

              {isEditing && (
                <div
                  className={cls('anim-step-editor', isGrid && 'in-grid')}
                  onClick={(e) => e.stopPropagation()}
                  onDoubleClick={(e) => e.stopPropagation()}
                >
                  <label className="anim-field">
                    <div className="anim-field-head">
                      <span>{isGroup ? t('anim.groupName') : t('anim.partName')}</span>
                      {step.customName && (
                        <button
                          type="button"
                          className="anim-link-btn"
                          onClick={() => updateAssemblyStep(step.stepId, { customName: '' })}
                        >
                          {t('anim.resetName')}
                        </button>
                      )}
                    </div>
                    <input
                      type="text"
                      value={step.customName}
                      placeholder={defaultName}
                      onChange={(e) => updateAssemblyStep(step.stepId, { customName: e.target.value })}
                    />
                  </label>
                  <label className="anim-field">
                    <span>{isGroup ? t('anim.groupDesc') : t('anim.partDesc')}</span>
                    <textarea
                      rows={2}
                      value={step.description}
                      placeholder={isGroup ? t('anim.groupDescPlaceholder') : t('anim.partDescPlaceholder')}
                      onChange={(e) => updateAssemblyStep(step.stepId, { description: e.target.value })}
                    />
                  </label>
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}
