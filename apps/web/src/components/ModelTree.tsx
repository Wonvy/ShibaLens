import { ArrowLeftRight, Box, Boxes, ChevronDown, ChevronRight, ChevronsDownUp, ChevronsUpDown, Crosshair, Eye, EyeOff, Film, Layers, ListTree, Search, X } from 'lucide-react';
import type { TreeNode } from '@shibalens/core';
import { useEffect, useMemo, useRef, useState } from 'react';
import { focusObject, hideAll, invertVisibility, isolate, select, setLeftTab, setSelections, setVisible, showAll, toggleSelect } from '../actions';
import type { TFunction } from '../i18n';
import { DEFAULT_PANEL_WIDTHS, setState, useStore, useT } from '../store';
import { AnimationTab } from './AnimationTab';
import { cls, IconButton, ResizeHandle } from './ui';

interface Row {
  node: TreeNode;
  depth: number;
  expanded: boolean;
  /** 祖先都可见时才算真正可见 */
  effectiveVisible: boolean;
}

export function nodeLabel(n: { name: string; nameKey?: string; kind: 'part' | 'assembly' }, t: TFunction): string {
  if (n.name) return n.name;
  if (n.nameKey) return t(n.nameKey as never);
  return t(n.kind === 'part' ? 'tree.unnamedPart' : 'tree.unnamedAssembly');
}

function countParts(n: TreeNode): number {
  return n.kind === 'part' ? 1 : n.children.reduce((s, c) => s + countParts(c), 0);
}

export function ModelTree() {
  const t = useT();
  const drawing = useStore((s) => !!s.model?.flat);
  const tree = useStore((s) => s.tree);
  const selection = useStore((s) => s.selection);
  const selections = useStore((s) => s.selections);
  const selectedSet = useMemo(() => new Set(selections), [selections]);
  const lastClickedIdxRef = useRef<number | null>(null);
  const panels = useStore((s) => s.panels);
  const panelWidths = useStore((s) => s.panelWidths);
  const storedTab = useStore((s) => s.leftTab);
  const tab = drawing ? 'tree' : storedTab;
  const [expanded, setExpanded] = useState<Set<number>>(() => new Set());
  const [query, setQuery] = useState('');
  const listRef = useRef<HTMLDivElement>(null);
  const [scrollTop, setScrollTop] = useState(0);
  const [viewHeight, setViewHeight] = useState(500);
  const rowHeight = typeof window !== 'undefined' && window.matchMedia?.('(pointer: coarse)').matches ? 40 : 28;

  const parents = useMemo(() => {
    const map = new Map<number, number>();
    const walk = (n: TreeNode) => n.children.forEach((c) => (map.set(c.id, n.id), walk(c)));
    if (tree) walk(tree);
    return map;
  }, [tree]);

  // 换模型时：展开根节点和第一层
  const rootId = tree?.id;
  useEffect(() => {
    if (!tree) return;
    const ids = new Set<number>([tree.id]);
    if (tree.children.length <= 12) tree.children.forEach((c) => c.children.length && ids.add(c.id));
    setExpanded(ids);
    setQuery('');
  }, [rootId]);

  useEffect(() => {
    const el = listRef.current;
    if (!el) return;
    const update = () => setViewHeight(el.clientHeight || 500);
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, [tree, tab]);

  const rows = useMemo(() => {
    const out: Row[] = [];
    if (!tree) return out;
    const q = query.trim().toLowerCase();
    const matches = new Map<number, boolean>();
    const match = (n: TreeNode): boolean => {
      const self = nodeLabel(n, t).toLowerCase().includes(q);
      const child = n.children.map(match).some(Boolean);
      matches.set(n.id, self || child);
      return self || child;
    };
    if (q) match(tree);
    const walk = (n: TreeNode, depth: number, parentVisible: boolean) => {
      if (q && !matches.get(n.id)) return;
      const isOpen = q ? true : expanded.has(n.id);
      const effectiveVisible = parentVisible && n.visible;
      out.push({ node: n, depth, expanded: isOpen, effectiveVisible });
      if (isOpen) n.children.forEach((c) => walk(c, depth + 1, effectiveVisible));
    };
    walk(tree, 0, true);
    return out;
  }, [tree, expanded, query, t]);

  // 在视口里点选零件时：展开它的上级并滚动到可见位置（兼容虚拟列表）
  useEffect(() => {
    if (selection === null) return;
    setExpanded((prev) => {
      const next = new Set(prev);
      for (let p = parents.get(selection); p !== undefined; p = parents.get(p)) next.add(p);
      return next;
    });
  }, [selection, parents]);

  useEffect(() => {
    if (selection === null) return;
    requestAnimationFrame(() => {
      const el = listRef.current;
      if (!el) return;
      const domRow = el.querySelector(`[data-node-id="${selection}"]`);
      if (domRow) {
        domRow.scrollIntoView({ block: 'nearest' });
        return;
      }
      const idx = rows.findIndex((r) => r.node.id === selection);
      if (idx < 0) return;
      const top = idx * rowHeight;
      if (top < el.scrollTop) el.scrollTop = top;
      else if (top + rowHeight > el.scrollTop + el.clientHeight) el.scrollTop = top + rowHeight - el.clientHeight;
    });
  }, [selection, rows, rowHeight]);

  if (!tree) return null;

  const virtualized = rows.length > 80;
  const overscan = 12;
  const start = virtualized ? Math.max(0, Math.floor(scrollTop / rowHeight) - overscan) : 0;
  const end = virtualized ? Math.min(rows.length, Math.ceil((scrollTop + viewHeight) / rowHeight) + overscan) : rows.length;
  const visibleRows = virtualized ? rows.slice(start, end) : rows;

  const toggle = (id: number) =>
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  const expandAll = () => {
    const ids = new Set<number>();
    const walk = (n: TreeNode) => {
      if (n.children.length) ids.add(n.id);
      n.children.forEach(walk);
    };
    walk(tree);
    setExpanded(ids);
  };

  return (
    <aside className="panel side-panel left" style={{ width: panelWidths.left }}>
      <ResizeHandle
        side="left"
        value={panelWidths.left}
        defaultValue={DEFAULT_PANEL_WIDTHS.left}
        min={220}
        max={520}
        label={t('panel.resize')}
        onChange={(left) => setState({ panelWidths: { ...panelWidths, left } })}
      />
      {drawing ? (
        <div className="panel-head">
          <Layers size={16} />
          <b>{t('tree.layers')}</b>
          <span className="muted">{countParts(tree)}</span>
          <div className="spacer" />
          <IconButton label={t('tree.showAll')} onClick={showAll} tipSide="none" className="sm">
            <Eye size={15} />
          </IconButton>
          <IconButton label={t('tree.hideAll')} onClick={hideAll} tipSide="none" className="sm">
            <EyeOff size={15} />
          </IconButton>
          <IconButton label={t('tree.invertVisibility')} onClick={invertVisibility} tipSide="none" className="sm">
            <ArrowLeftRight size={15} />
          </IconButton>
        </div>
      ) : (
        <div className="panel-head tabs-head">
          <button type="button" className={cls('tab', tab === 'tree' && 'active')} onClick={() => setLeftTab('tree')}>
            <ListTree size={14} />
            {t('tab.tree')}
          </button>
          <button type="button" className={cls('tab', tab === 'animation' && 'active')} onClick={() => setLeftTab('animation')}>
            <Film size={14} />
            {t('tab.animation')}
          </button>
          <div className="spacer" />
          {selections.length > 1 && (
            <span className="badge">{t('explode.selectedCount', { count: selections.length })}</span>
          )}
          <span className="muted">{countParts(tree)}</span>
          <IconButton label={t('common.close')} onClick={() => setState({ panels: { ...panels, tree: false } })} tipSide="none" className="sm">
            <X size={15} />
          </IconButton>
        </div>
      )}
      {tab === 'animation' ? (
        <AnimationTab />
      ) : (
        <>
          <div className={cls('tree-search-row', drawing && 'drawing-only')}>
            <div className="search">
              <Search size={14} />
              <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder={t('tree.search')} spellCheck={false} />
              {query && (
                <button type="button" className="search-clear" onClick={() => setQuery('')} aria-label={t('common.close')}>
                  <X size={13} />
                </button>
              )}
            </div>
            {!drawing && (
              <div className="tree-actions">
                <IconButton label={t('tree.expandAll')} onClick={expandAll} tipSide="none" className="sm">
                  <ChevronsUpDown size={14} />
                </IconButton>
                <IconButton label={t('tree.collapseAll')} onClick={() => setExpanded(new Set([tree.id]))} tipSide="none" className="sm">
                  <ChevronsDownUp size={14} />
                </IconButton>
                <IconButton label={t('tree.showAll')} onClick={showAll} tipSide="none" className="sm">
                  <Eye size={14} />
                </IconButton>
              </div>
            )}
          </div>
          <div className="tree-list" ref={listRef} role="tree" onScroll={(e) => setScrollTop(e.currentTarget.scrollTop)}>
            {rows.length === 0 && <div className="empty-hint">{t('tree.noMatch')}</div>}
            <div style={virtualized ? { height: rows.length * rowHeight, position: 'relative' } : undefined}>
              <div style={virtualized ? { transform: `translateY(${start * rowHeight}px)` } : undefined}>
                {visibleRows.map(({ node, depth, expanded: isOpen, effectiveVisible }, localIdx) => {
                  const rowIndex = start + localIdx;
                  const isRowSelected = selectedSet.has(node.id);
                  const hasChildren = node.children.length > 0;
                  const label = nodeLabel(node, t);
                  return (
                    <div
                      key={node.id}
                      role="treeitem"
                      aria-selected={isRowSelected}
                      aria-expanded={hasChildren ? isOpen : undefined}
                      data-node-id={node.id}
                      className={cls('tree-row', isRowSelected && 'selected', !effectiveVisible && 'is-hidden')}
                      style={{ paddingLeft: 6 + depth * 14 }}
                      onClick={(e) => {
                        if (e.shiftKey && lastClickedIdxRef.current !== null && rows.length > 0) {
                          const lo = Math.max(0, Math.min(lastClickedIdxRef.current, rowIndex));
                          const hi = Math.min(rows.length - 1, Math.max(lastClickedIdxRef.current, rowIndex));
                          const rangeIds = rows.slice(lo, hi + 1).map((r) => r.node.id);
                          const base = e.ctrlKey || e.metaKey ? new Set(selections) : new Set<number>();
                          for (const rid of rangeIds) base.add(rid);
                          setSelections([...base]);
                          return;
                        }
                        lastClickedIdxRef.current = rowIndex;
                        if (e.ctrlKey || e.metaKey) toggleSelect(node.id);
                        else select(node.id);
                      }}
                      onDoubleClick={() => focusObject(node.id)}
                      title={label}
                    >
                      <button
                        type="button"
                        className="twisty"
                        tabIndex={-1}
                        onClick={(e) => {
                          e.stopPropagation();
                          if (hasChildren) toggle(node.id);
                        }}
                      >
                        {hasChildren && (isOpen ? <ChevronDown size={14} /> : <ChevronRight size={14} />)}
                      </button>
                      {node.color ? (
                        // 图纸图层：显示图层颜色（7 号色跟随主题）
                        <span className={cls('layer-swatch', node.color === 'auto' && 'auto')} style={node.color === 'auto' ? undefined : { background: node.color }} />
                      ) : node.kind === 'part' ? (
                        <Box size={14} className="kind-icon" />
                      ) : (
                        <Boxes size={14} className="kind-icon" />
                      )}
                      <span className="tree-label">{label}</span>
                      {hasChildren && <span className="tree-count">{node.children.length}</span>}
                      {drawing && node.kind === 'part' && (
                        <button
                          type="button"
                          className="eye isolate-btn"
                          aria-label={t('tree.isolate')}
                          title={t('tree.isolate')}
                          onClick={(e) => {
                            e.stopPropagation();
                            isolate(node.id);
                          }}
                        >
                          <Crosshair size={13} />
                        </button>
                      )}
                      <button
                        type="button"
                        className={cls('eye', !node.visible && 'off')}
                        aria-label={node.visible ? t('tree.hide') : t('tree.show')}
                        onClick={(e) => {
                          e.stopPropagation();
                          setVisible(node.id, !node.visible);
                        }}
                      >
                        {node.visible ? <Eye size={14} /> : <EyeOff size={14} />}
                      </button>
                    </div>
                  );
                })}
              </div>
            </div>
          </div>
        </>
      )}
    </aside>
  );
}
