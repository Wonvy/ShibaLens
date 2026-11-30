import { Box, Boxes, ChevronDown, ChevronRight, ChevronsDownUp, ChevronsUpDown, Eye, EyeOff, Layers, ListTree, Search, X } from 'lucide-react';
import type { TreeNode } from '@shibalens/core';
import { useEffect, useMemo, useRef, useState } from 'react';
import { focusObject, select, setVisible, showAll } from '../actions';
import type { TFunction } from '../i18n';
import { useStore, useT } from '../store';
import { cls, IconButton } from './ui';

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
  const [expanded, setExpanded] = useState<Set<number>>(() => new Set());
  const [query, setQuery] = useState('');
  const listRef = useRef<HTMLDivElement>(null);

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

  // 在视口里点选零件时：展开它的上级并滚动到可见位置
  useEffect(() => {
    if (selection === null) return;
    setExpanded((prev) => {
      const next = new Set(prev);
      for (let p = parents.get(selection); p !== undefined; p = parents.get(p)) next.add(p);
      return next;
    });
    requestAnimationFrame(() => {
      listRef.current?.querySelector(`[data-node-id="${selection}"]`)?.scrollIntoView({ block: 'nearest' });
    });
  }, [selection, parents]);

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

  if (!tree) return null;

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
    <aside className="panel side-panel left">
      <div className="panel-head">
        {drawing ? <Layers size={16} /> : <ListTree size={16} />}
        <b>{drawing ? t('tree.layers') : t('tree.title')}</b>
        <span className="muted">{countParts(tree)}</span>
        <div className="spacer" />
        <IconButton label={t('tree.expandAll')} onClick={expandAll} tipSide="none" className="sm">
          <ChevronsUpDown size={15} />
        </IconButton>
        <IconButton label={t('tree.collapseAll')} onClick={() => setExpanded(new Set([tree.id]))} tipSide="none" className="sm">
          <ChevronsDownUp size={15} />
        </IconButton>
        <IconButton label={t('tree.showAll')} onClick={showAll} tipSide="none" className="sm">
          <Eye size={15} />
        </IconButton>
      </div>
      <div className="search">
        <Search size={14} />
        <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder={t('tree.search')} spellCheck={false} />
        {query && (
          <button type="button" className="search-clear" onClick={() => setQuery('')} aria-label={t('common.close')}>
            <X size={13} />
          </button>
        )}
      </div>
      <div className="tree-list" ref={listRef} role="tree">
        {rows.length === 0 && <div className="empty-hint">{t('tree.noMatch')}</div>}
        {rows.map(({ node, depth, expanded: isOpen, effectiveVisible }) => {
          const hasChildren = node.children.length > 0;
          const label = nodeLabel(node, t);
          return (
            <div
              key={node.id}
              role="treeitem"
              aria-selected={selection === node.id}
              aria-expanded={hasChildren ? isOpen : undefined}
              data-node-id={node.id}
              className={cls('tree-row', selection === node.id && 'selected', !effectiveVisible && 'is-hidden')}
              style={{ paddingLeft: 6 + depth * 14 }}
              onClick={() => select(node.id)}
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
    </aside>
  );
}
