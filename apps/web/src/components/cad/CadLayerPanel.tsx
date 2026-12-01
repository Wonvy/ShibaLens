import {
  ArrowDown,
  ArrowDownToLine,
  ArrowUp,
  ArrowUpToLine,
  Check,
  Crosshair,
  Eye,
  EyeOff,
  GripVertical,
  Layers,
  Lock,
  Plus,
  Search,
  Trash2,
  Unlock,
  X,
} from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import {
  cadAddLayer,
  cadDeleteLayer,
  cadHideAllLayers,
  cadIsolateLayer,
  cadMoveLayer,
  cadMoveLayerTo,
  cadRenameLayer,
  cadSelectByLayer,
  cadSetLayerColor,
  cadSetLayerLocked,
  cadSetLayerVisible,
  cadShowAllLayers,
  getCadDocument,
  setCadActiveLayer,
} from '../../cad/cadActions';
import { DEFAULT_PANEL_WIDTHS, setState, useStore, useT } from '../../store';
import { cls, IconButton, ResizeHandle } from '../ui';

const PRESET_COLORS = ['auto', '#ff4d4f', '#faad14', '#52c41a', '#13c2c2', '#1677ff', '#eb2f96', '#a855f7'];

export function CadLayerPanel() {
  const t = useT();
  const docVersion = useStore((s) => s.cadDocVersion);
  const activeLayer = useStore((s) => s.cadActiveLayer);
  const panelWidths = useStore((s) => s.panelWidths);

  const [query, setQuery] = useState('');
  const [dragIdx, setDragIdx] = useState<number | null>(null);
  const [dropIdx, setDropIdx] = useState<number | null>(null);
  const [editingName, setEditingName] = useState<string | null>(null);
  const [draftName, setDraftName] = useState('');
  const [colorPickerLayer, setColorPickerLayer] = useState<string | null>(null);
  const [layerMenu, setLayerMenu] = useState<{ name: string; idx: number; x: number; y: number } | null>(null);
  const menuRef = useRef<HTMLDivElement>(null);

  const doc = getCadDocument();

  const { layers, counts } = useMemo(() => {
    void docVersion;
    if (!doc) return { layers: [], counts: new Map<string, number>() };
    const map = new Map<string, number>();
    for (const e of doc.entities) {
      const k = e.layer.toLowerCase();
      map.set(k, (map.get(k) ?? 0) + 1);
    }
    return { layers: [...doc.layers], counts: map };
  }, [doc, docVersion]);

  useEffect(() => {
    if (!layerMenu) return;
    const onDown = (e: PointerEvent) => {
      if (!menuRef.current?.contains(e.target as Node)) setLayerMenu(null);
    };
    window.addEventListener('pointerdown', onDown, true);
    return () => window.removeEventListener('pointerdown', onDown, true);
  }, [layerMenu]);

  if (!doc) return null;

  const q = query.trim().toLowerCase();
  const filtered = layers
    .map((layer, index) => ({ layer, index }))
    .filter(({ layer }) => !q || layer.name.toLowerCase().includes(q));

  const commitRename = () => {
    if (editingName && draftName.trim()) {
      cadRenameLayer(editingName, draftName.trim());
    }
    setEditingName(null);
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
      <div className="panel-head">
        <Layers size={16} />
        <b>{t('tree.layers')}</b>
        <span className="muted">{layers.length}</span>
        <div className="spacer" />
        <IconButton
          label={t('cad.layer.new')}
          onClick={() => cadAddLayer(t('cad.layer.defaultName'), '#00c8ff')}
          tipSide="none"
          className="sm"
        >
          <Plus size={15} />
        </IconButton>
        <IconButton label={t('tree.showAll')} onClick={cadShowAllLayers} tipSide="none" className="sm">
          <Eye size={15} />
        </IconButton>
        <IconButton label={t('tree.hideAll')} onClick={cadHideAllLayers} tipSide="none" className="sm">
          <EyeOff size={15} />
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

      <div className="cad-layer-hint muted">{t('cad.layer.dragHint')}</div>

      <div className="tree-list">
        {filtered.length === 0 && <div className="empty-hint">{t('tree.noMatch')}</div>}
        {filtered.map(({ layer, index }) => {
          const isActive = layer.name.toLowerCase() === activeLayer.toLowerCase();
          const count = counts.get(layer.name.toLowerCase()) ?? 0;
          const isEditing = editingName === layer.name;
          return (
            <div
              key={layer.name}
              draggable={!q && !isEditing}
              onDragStart={() => setDragIdx(index)}
              onDragOver={(e) => {
                if (dragIdx === null) return;
                e.preventDefault();
                setDropIdx(index);
              }}
              onDragLeave={() => setDropIdx((cur) => (cur === index ? null : cur))}
              onDrop={(e) => {
                e.preventDefault();
                if (dragIdx !== null && dragIdx !== index) cadMoveLayer(dragIdx, index);
                setDragIdx(null);
                setDropIdx(null);
              }}
              onDragEnd={() => {
                setDragIdx(null);
                setDropIdx(null);
              }}
              onClick={() => setCadActiveLayer(layer.name)}
              onDoubleClick={() => {
                if (layer.name.toLowerCase() !== '0') {
                  setEditingName(layer.name);
                  setDraftName(layer.name);
                }
              }}
              onContextMenu={(e) => {
                e.preventDefault();
                setLayerMenu({ name: layer.name, idx: index, x: e.clientX, y: e.clientY });
              }}
              className={cls(
                'tree-row cad-layer-row',
                isActive && 'selected',
                !layer.visible && 'is-hidden',
                dropIdx === index && dragIdx !== index && 'drop-target',
              )}
            >
              <GripVertical size={13} className="cad-drag-handle" />
              <button
                type="button"
                className={cls('layer-swatch cad-swatch-btn', layer.color === 'auto' && 'auto')}
                style={layer.color === 'auto' ? undefined : { background: layer.color }}
                title={t('cad.layer.color')}
                onClick={(e) => {
                  e.stopPropagation();
                  setColorPickerLayer((cur) => (cur === layer.name ? null : layer.name));
                }}
              />
              {isEditing ? (
                <input
                  className="cad-inline-input"
                  value={draftName}
                  autoFocus
                  onClick={(e) => e.stopPropagation()}
                  onChange={(e) => setDraftName(e.target.value)}
                  onBlur={commitRename}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') commitRename();
                    if (e.key === 'Escape') setEditingName(null);
                  }}
                />
              ) : (
                <span className="tree-label">
                  {layer.name}
                  {isActive && <Check size={12} className="cad-active-mark" />}
                </span>
              )}
              <span className="tree-count">{count}</span>
              <button
                type="button"
                className={cls('eye', layer.locked && 'locked')}
                aria-label={layer.locked ? t('cad.layer.unlock') : t('cad.layer.lock')}
                title={layer.locked ? t('cad.layer.unlock') : t('cad.layer.lock')}
                onClick={(e) => {
                  e.stopPropagation();
                  cadSetLayerLocked(layer.name, !layer.locked);
                }}
              >
                {layer.locked ? <Lock size={13} /> : <Unlock size={13} />}
              </button>
              <button
                type="button"
                className={cls('eye', !layer.visible && 'off')}
                aria-label={layer.visible ? t('tree.hide') : t('tree.show')}
                onClick={(e) => {
                  e.stopPropagation();
                  cadSetLayerVisible(layer.name, !layer.visible);
                }}
              >
                {layer.visible ? <Eye size={14} /> : <EyeOff size={14} />}
              </button>

              {colorPickerLayer === layer.name && (
                <div className="panel cad-color-pop" onClick={(e) => e.stopPropagation()}>
                  {PRESET_COLORS.map((c) => (
                    <button
                      key={c}
                      type="button"
                      className={cls('cad-color-dot', c === 'auto' && 'auto')}
                      style={c === 'auto' ? undefined : { background: c }}
                      onClick={() => {
                        cadSetLayerColor(layer.name, c);
                        setColorPickerLayer(null);
                      }}
                    />
                  ))}
                  <input
                    type="color"
                    value={layer.color === 'auto' ? '#ffffff' : layer.color}
                    onChange={(e) => cadSetLayerColor(layer.name, e.target.value)}
                  />
                </div>
              )}
            </div>
          );
        })}
      </div>

      {layerMenu && (
        <div
          ref={menuRef}
          className="panel menu cad-layer-menu"
          style={{
            position: 'fixed',
            left: Math.min(layerMenu.x, window.innerWidth - 210),
            top: Math.min(layerMenu.y, window.innerHeight - 280),
            zIndex: 80,
          }}
        >
          <button
            type="button"
            className="menu-item"
            onClick={() => {
              setCadActiveLayer(layerMenu.name);
              setLayerMenu(null);
            }}
          >
            <span className="menu-icon"><Check size={14} /></span>
            <span className="menu-text">{t('cad.ctx.setActiveLayer')}</span>
          </button>
          <button
            type="button"
            className="menu-item"
            onClick={() => {
              cadSelectByLayer(layerMenu.name);
              setLayerMenu(null);
            }}
          >
            <span className="menu-icon"><Crosshair size={14} /></span>
            <span className="menu-text">{t('cad.ctx.selectLayer')}</span>
          </button>
          <button
            type="button"
            className="menu-item"
            onClick={() => {
              cadIsolateLayer(layerMenu.name);
              setLayerMenu(null);
            }}
          >
            <span className="menu-icon"><Eye size={14} /></span>
            <span className="menu-text">{t('cad.ctx.isolateLayer')}</span>
          </button>
          <div className="menu-sep" />
          <button
            type="button"
            className="menu-item"
            disabled={layerMenu.idx === 0}
            onClick={() => {
              cadMoveLayerTo(layerMenu.name, 'top');
              setLayerMenu(null);
            }}
          >
            <span className="menu-icon"><ArrowUpToLine size={14} /></span>
            <span className="menu-text">{t('cad.layer.moveTop')}</span>
          </button>
          <button
            type="button"
            className="menu-item"
            disabled={layerMenu.idx === 0}
            onClick={() => {
              cadMoveLayerTo(layerMenu.name, 'up');
              setLayerMenu(null);
            }}
          >
            <span className="menu-icon"><ArrowUp size={14} /></span>
            <span className="menu-text">{t('cad.layer.moveUp')}</span>
          </button>
          <button
            type="button"
            className="menu-item"
            disabled={layerMenu.idx >= layers.length - 1}
            onClick={() => {
              cadMoveLayerTo(layerMenu.name, 'down');
              setLayerMenu(null);
            }}
          >
            <span className="menu-icon"><ArrowDown size={14} /></span>
            <span className="menu-text">{t('cad.layer.moveDown')}</span>
          </button>
          <button
            type="button"
            className="menu-item"
            disabled={layerMenu.idx >= layers.length - 1}
            onClick={() => {
              cadMoveLayerTo(layerMenu.name, 'bottom');
              setLayerMenu(null);
            }}
          >
            <span className="menu-icon"><ArrowDownToLine size={14} /></span>
            <span className="menu-text">{t('cad.layer.moveBottom')}</span>
          </button>
          {layerMenu.name.toLowerCase() !== '0' && (
            <>
              <div className="menu-sep" />
              <button
                type="button"
                className="menu-item"
                onClick={() => {
                  setEditingName(layerMenu.name);
                  setDraftName(layerMenu.name);
                  setLayerMenu(null);
                }}
              >
                <span className="menu-icon" />
                <span className="menu-text">{t('lib.rename')}</span>
              </button>
              <button
                type="button"
                className="menu-item danger"
                onClick={() => {
                  cadDeleteLayer(layerMenu.name);
                  setLayerMenu(null);
                }}
              >
                <span className="menu-icon"><Trash2 size={14} /></span>
                <span className="menu-text">{t('cad.layer.delete')}</span>
              </button>
            </>
          )}
        </div>
      )}
    </aside>
  );
}
