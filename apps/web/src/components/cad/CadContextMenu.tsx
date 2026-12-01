import {
  Check,
  ChevronRight,
  Copy,
  Crosshair,
  Eye,
  FlipHorizontal,
  FlipVertical,
  FolderInput,
  Grid,
  Link2,
  Pencil,
  Plus,
  RotateCw,
  Scissors,
  Sparkles,
  Trash2,
} from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import {
  cadAddLayer,
  cadApplyAutoClose,
  cadBooleanOp,
  cadConvertPathToBiArc,
  cadCopySelectionToLayer,
  cadDeleteSelection,
  cadExplodeSelection,
  cadGroupSelection,
  cadIsolateLayer,
  cadMirrorSelection,
  cadMoveSelectionToLayer,
  cadRotateSelection,
  cadSelectByLayer,
  cadSelectSimilar,
  cadUngroupSelection,
  getCadDocument,
  setCadActiveLayer,
  setCadInspectorTab,
  setCadTool,
  switchCadSessionMode,
} from '../../cad/cadActions';
import { setState, useStore, useT } from '../../store';
import { cls } from '../ui';

export function CadContextMenu() {
  const t = useT();
  const menu = useStore((s) => s.cadContextMenu);
  const sessionMode = useStore((s) => s.cadSessionMode);
  const selectedIds = useStore((s) => s.cadSelectedIds);
  const docVersion = useStore((s) => s.cadDocVersion);
  const panels = useStore((s) => s.panels);
  const [sub, setSub] = useState<'move' | 'copy' | null>(null);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    setSub(null);
  }, [menu]);

  useEffect(() => {
    if (!menu) return;
    const onDown = (e: PointerEvent) => {
      if (!ref.current?.contains(e.target as Node)) setState({ cadContextMenu: null });
    };
    window.addEventListener('pointerdown', onDown, true);
    return () => window.removeEventListener('pointerdown', onDown, true);
  }, [menu]);

  if (!menu) return null;
  const doc = getCadDocument();
  if (!doc) return null;
  void docVersion;

  const layers = doc.layers;
  const selected = doc.getEntities(selectedIds);
  const hasSel = selected.length > 0;
  const firstLayer = selected[0]?.layer ?? layers[0]?.name ?? '0';
  const hasPoly = selected.some((e) => e.type === 'LWPOLYLINE');
  const hasPath = selected.some((e) => e.type === 'PATH');
  const hasCircle = selected.some((e) => e.type === 'CIRCLE');
  const hasGroup = selected.some((e) => e.groupId !== undefined);

  const close = () => setState({ cadContextMenu: null });
  const left = Math.min(menu.x, window.innerWidth - 230);
  const top = Math.min(menu.y, window.innerHeight - 360);
  const flipSubLeft = left > window.innerWidth - 430;

  return (
    <div ref={ref} className="panel menu cad-ctx-menu" style={{ position: 'fixed', left, top, zIndex: 90 }}>
      {hasSel && (
        <>
          <div className="cad-ctx-subanchor" onMouseEnter={() => setSub('move')}>
            <button type="button" className="menu-item" onClick={() => setSub((s) => (s === 'move' ? null : 'move'))}>
              <span className="menu-icon"><FolderInput size={14} /></span>
              <span className="menu-text">{t('cad.ctx.moveToLayer')}</span>
              <ChevronRight size={14} className="muted" />
            </button>
            {sub === 'move' && (
              <div className={cls('panel menu cad-ctx-submenu', flipSubLeft && 'flip-left')}>
                {layers.map((l) => (
                  <button
                    key={l.name}
                    type="button"
                    className="menu-item"
                    onClick={() => {
                      cadMoveSelectionToLayer(l.name);
                      close();
                    }}
                  >
                    <span className="menu-icon">
                      <span
                        className={cls('layer-swatch', l.color === 'auto' && 'auto')}
                        style={l.color === 'auto' ? undefined : { background: l.color }}
                      />
                    </span>
                    <span className="menu-text">{l.name}</span>
                  </button>
                ))}
                <div className="menu-sep" />
                <button
                  type="button"
                  className="menu-item"
                  onClick={() => {
                    cadAddLayer(t('cad.layer.defaultName'), '#00c8ff');
                    const newest = doc.layers[doc.layers.length - 1];
                    if (newest) cadMoveSelectionToLayer(newest.name);
                    close();
                  }}
                >
                  <span className="menu-icon"><Plus size={14} /></span>
                  <span className="menu-text">{t('cad.ctx.newLayerAndMove')}</span>
                </button>
              </div>
            )}
          </div>

          <div className="cad-ctx-subanchor" onMouseEnter={() => setSub('copy')}>
            <button type="button" className="menu-item" onClick={() => setSub((s) => (s === 'copy' ? null : 'copy'))}>
              <span className="menu-icon"><Copy size={14} /></span>
              <span className="menu-text">{t('cad.ctx.copyToLayer')}</span>
              <ChevronRight size={14} className="muted" />
            </button>
            {sub === 'copy' && (
              <div className={cls('panel menu cad-ctx-submenu', flipSubLeft && 'flip-left')}>
                {layers.map((l) => (
                  <button
                    key={l.name}
                    type="button"
                    className="menu-item"
                    onClick={() => {
                      cadCopySelectionToLayer(l.name);
                      close();
                    }}
                  >
                    <span className="menu-icon">
                      <span
                        className={cls('layer-swatch', l.color === 'auto' && 'auto')}
                        style={l.color === 'auto' ? undefined : { background: l.color }}
                      />
                    </span>
                    <span className="menu-text">{l.name}</span>
                  </button>
                ))}
              </div>
            )}
          </div>

          <button
            type="button"
            className="menu-item"
            onClick={() => {
              setCadActiveLayer(firstLayer);
              close();
            }}
          >
            <span className="menu-icon"><Check size={14} /></span>
            <span className="menu-text">{t('cad.ctx.setActiveLayer')}</span>
          </button>
          <button
            type="button"
            className="menu-item"
            onClick={() => {
              cadSelectByLayer(firstLayer);
              close();
            }}
          >
            <span className="menu-icon"><Crosshair size={14} /></span>
            <span className="menu-text">{t('cad.ctx.selectLayer')}</span>
          </button>
          <button
            type="button"
            className="menu-item"
            onClick={() => {
              cadIsolateLayer(firstLayer);
              close();
            }}
          >
            <span className="menu-icon"><Eye size={14} /></span>
            <span className="menu-text">{t('cad.ctx.isolateLayer')}</span>
          </button>

          <div className="menu-sep" />

          <button
            type="button"
            className="menu-item"
            onClick={() => {
              cadMirrorSelection('horizontal', false);
              close();
            }}
          >
            <span className="menu-icon"><FlipVertical size={14} /></span>
            <span className="menu-text">{t('cad.action.mirrorH')}</span>
          </button>
          <button
            type="button"
            className="menu-item"
            onClick={() => {
              cadMirrorSelection('vertical', false);
              close();
            }}
          >
            <span className="menu-icon"><FlipHorizontal size={14} /></span>
            <span className="menu-text">{t('cad.action.mirrorV')}</span>
          </button>
          <button
            type="button"
            className="menu-item"
            onClick={() => {
              cadRotateSelection(90);
              close();
            }}
          >
            <span className="menu-icon"><RotateCw size={14} /></span>
            <span className="menu-text">{t('cad.ctx.rotate90')}</span>
          </button>
          <button
            type="button"
            className="menu-item"
            onClick={() => {
              setState({ panels: { ...panels, info: true } });
              setCadTool('array');
              close();
            }}
          >
            <span className="menu-icon"><Grid size={14} /></span>
            <span className="menu-text">{t('cad.tool.array')}</span>
          </button>
          <button
            type="button"
            className="menu-item"
            onClick={() => {
              cadApplyAutoClose({ tolerance: 0.1, strategy: 'midpoint', onlySelection: true });
              close();
            }}
          >
            <span className="menu-icon"><Link2 size={14} /></span>
            <span className="menu-text">{t('cad.close.apply')}</span>
          </button>
          {(hasPoly || hasPath) && (
            <button
              type="button"
              className="menu-item"
              onClick={() => {
                setCadTool('node');
                close();
              }}
            >
              <span className="menu-icon"><Crosshair size={14} /></span>
              <span className="menu-text">{t('cad.tool.node')}</span>
            </button>
          )}
          {hasPath && (
            <button
              type="button"
              className="menu-item"
              onClick={() => {
                cadConvertPathToBiArc();
                close();
              }}
            >
              <span className="menu-icon"><Sparkles size={14} /></span>
              <span className="menu-text">{t('cad.pro.toBiArc')}</span>
            </button>
          )}
          {hasCircle && (
            <button
              type="button"
              className="menu-item"
              onClick={() => {
                cadSelectSimilar('sameRadius');
                close();
              }}
            >
              <span className="menu-icon"><Eye size={14} /></span>
              <span className="menu-text">{t('cad.pro.selectSameDia')}</span>
            </button>
          )}
          {selected.length >= 2 && (
            <>
              <button
                type="button"
                className="menu-item"
                onClick={() => {
                  cadGroupSelection();
                  close();
                }}
              >
                <span className="menu-icon"><Check size={14} /></span>
                <span className="menu-text">{t('cad.pro.group')}</span>
              </button>
              <button
                type="button"
                className="menu-item"
                onClick={() => {
                  cadBooleanOp('union');
                  close();
                }}
              >
                <span className="menu-icon"><Plus size={14} /></span>
                <span className="menu-text">{t('cad.pro.boolUnion')}</span>
              </button>
              <button
                type="button"
                className="menu-item"
                onClick={() => {
                  cadBooleanOp('subtract');
                  close();
                }}
              >
                <span className="menu-icon"><Scissors size={14} /></span>
                <span className="menu-text">{t('cad.pro.boolSubtract')}</span>
              </button>
            </>
          )}
          {hasGroup && (
            <button
              type="button"
              className="menu-item"
              onClick={() => {
                cadUngroupSelection();
                close();
              }}
            >
              <span className="menu-icon"><Crosshair size={14} /></span>
              <span className="menu-text">{t('cad.pro.ungroup')}</span>
            </button>
          )}
          {hasPoly && (
            <button
              type="button"
              className="menu-item"
              onClick={() => {
                cadExplodeSelection();
                close();
              }}
            >
              <span className="menu-icon"><Scissors size={14} /></span>
              <span className="menu-text">{t('cad.action.explode')}</span>
            </button>
          )}
          <div className="menu-sep" />
          <button
            type="button"
            className="menu-item danger"
            onClick={() => {
              cadDeleteSelection();
              close();
            }}
          >
            <span className="menu-icon"><Trash2 size={14} /></span>
            <span className="menu-text">{t('cad.action.delete')}</span>
          </button>
        </>
      )}

      {!hasSel && (
        sessionMode === 'nest' ? (
          <button
            type="button"
            className="menu-item"
            onClick={() => {
              switchCadSessionMode('edit');
              close();
            }}
          >
            <span className="menu-icon"><Pencil size={14} /></span>
            <span className="menu-text">{t('cad.switchToEdit')}</span>
          </button>
        ) : (
          <>
            <button
              type="button"
              className="menu-item"
              onClick={() => {
                setState({ panels: { ...panels, info: true } });
                setCadTool('fillet');
                close();
              }}
            >
              <span className="menu-icon"><Sparkles size={14} /></span>
              <span className="menu-text">{t('cad.tool.fillet')}</span>
            </button>
            <button
              type="button"
              className="menu-item"
              onClick={() => {
                setState({ panels: { ...panels, info: true } });
                setCadInspectorTab('check');
                close();
              }}
            >
              <span className="menu-icon"><Link2 size={14} /></span>
              <span className="menu-text">{t('cad.inspector.check')}</span>
            </button>
          </>
        )
      )}
    </div>
  );
}
