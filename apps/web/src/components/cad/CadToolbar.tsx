import {
  ChevronsLeft,
  ChevronsRight,
  Circle,
  Copy,
  FlipHorizontal,
  Grid,
  Layers,
  Minus,
  MousePointer2,
  Move,
  PencilRuler,
  PenTool,
  RotateCw,
  Ruler,
  Scaling,
  Scissors,
  ShieldCheck,
  Spline,
  Square,
  Type,
  Waypoints,
} from 'lucide-react';
import { useEffect, useRef, useState, type MouseEvent, type PointerEvent, type ReactNode } from 'react';
import { setCadInspectorTab, setCadTool, toggleCadToolbarCols } from '../../cad/cadActions';
import type { CadTool } from '../../cad/types';
import { setState, useStore, useT } from '../../store';
import { cls } from '../ui';

interface ToolBtn {
  id: CadTool;
  icon: ReactNode;
  labelKey: string;
  hint?: string;
}

interface ToolSlot {
  slotId: string;
  group: 'draw' | 'edit' | 'util';
  tools: ToolBtn[];
}

function NodeEditIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round">
      <path d="M3 13 C5 5 11 11 13 3" />
      <rect x="2" y="11" width="3" height="3" fill="currentColor" />
      <rect x="11" y="2" width="3" height="3" fill="currentColor" />
      <circle cx="7" cy="4.5" r="1.3" />
    </svg>
  );
}

function PolygonIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round">
      <polygon points="8,1.8 13.5,5 13.5,11 8,14.2 2.5,11 2.5,5" />
    </svg>
  );
}

function SlotIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round">
      <rect x="2" y="5" width="12" height="6" rx="3" />
    </svg>
  );
}

function ExtendIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round">
      <path d="M13 2.5V13.5" />
      <path d="M2.5 8H10.5" />
      <path d="M8 5.5L10.8 8L8 10.5" />
    </svg>
  );
}

function ChamferIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
      <path d="M2.5 2.5V8.5L7.5 13.5H13.5" />
      <path d="M2.5 13.5H4.5M2.5 11.5V13.5" strokeDasharray="1.5 1.5" opacity="0.55" />
    </svg>
  );
}

/** CNC 专属角部图标 */
function CornerFilletIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
      <path d="M2.5 2.5V9.5A4 4 0 0 0 6.5 13.5H13.5" />
      <path d="M2.5 13.5L5.5 10.5" strokeDasharray="1.5 1.5" opacity="0.55" />
    </svg>
  );
}

const TOOL_SLOTS: ToolSlot[] = [
  {
    slotId: 'select',
    group: 'draw',
    tools: [
      { id: 'select', icon: <MousePointer2 size={16} />, labelKey: 'cad.tool.select', hint: 'V' },
      { id: 'node', icon: <NodeEditIcon />, labelKey: 'cad.tool.node', hint: 'A' },
    ],
  },
  {
    slotId: 'line',
    group: 'draw',
    tools: [
      { id: 'line', icon: <Minus size={16} />, labelKey: 'cad.tool.line', hint: 'L' },
      { id: 'polyline', icon: <Waypoints size={16} />, labelKey: 'cad.tool.polyline', hint: 'PL' },
      { id: 'pen', icon: <PenTool size={16} />, labelKey: 'cad.tool.pen', hint: 'P' },
    ],
  },
  {
    slotId: 'shape',
    group: 'draw',
    tools: [
      { id: 'rect', icon: <Square size={16} />, labelKey: 'cad.tool.rect', hint: 'R' },
      { id: 'polygon', icon: <PolygonIcon />, labelKey: 'cad.tool.polygon', hint: 'POL' },
      { id: 'slot', icon: <SlotIcon />, labelKey: 'cad.tool.slot' },
    ],
  },
  {
    slotId: 'circle',
    group: 'draw',
    tools: [
      { id: 'circle', icon: <Circle size={16} />, labelKey: 'cad.tool.circle', hint: 'C' },
      { id: 'arc', icon: <Spline size={16} />, labelKey: 'cad.tool.arc', hint: 'ARC' },
    ],
  },
  {
    slotId: 'text',
    group: 'draw',
    tools: [{ id: 'text', icon: <Type size={16} />, labelKey: 'cad.tool.text', hint: 'T' }],
  },
  {
    slotId: 'trim',
    group: 'edit',
    tools: [
      { id: 'trim', icon: <Scissors size={16} />, labelKey: 'cad.tool.trim', hint: 'TR' },
      { id: 'extend', icon: <ExtendIcon />, labelKey: 'cad.tool.extend', hint: 'EX' },
    ],
  },
  {
    slotId: 'corner',
    group: 'edit',
    tools: [
      { id: 'fillet', icon: <CornerFilletIcon />, labelKey: 'cad.tool.fillet', hint: 'F' },
      { id: 'chamfer', icon: <ChamferIcon />, labelKey: 'cad.tool.chamfer', hint: 'CHA' },
    ],
  },
  {
    slotId: 'offset',
    group: 'edit',
    tools: [{ id: 'offset', icon: <PencilRuler size={16} />, labelKey: 'cad.tool.offset', hint: 'O' }],
  },
  {
    slotId: 'move',
    group: 'edit',
    tools: [
      { id: 'move', icon: <Move size={16} />, labelKey: 'cad.tool.move', hint: 'M' },
      { id: 'copy', icon: <Copy size={16} />, labelKey: 'cad.tool.copy', hint: 'CO' },
    ],
  },
  {
    slotId: 'xform',
    group: 'edit',
    tools: [
      { id: 'rotate', icon: <RotateCw size={16} />, labelKey: 'cad.tool.rotate', hint: 'RO' },
      { id: 'mirror', icon: <FlipHorizontal size={16} />, labelKey: 'cad.tool.mirror', hint: 'MI' },
      { id: 'scale', icon: <Scaling size={16} />, labelKey: 'cad.tool.scale', hint: 'SC' },
    ],
  },
  {
    slotId: 'array',
    group: 'edit',
    tools: [{ id: 'array', icon: <Grid size={16} />, labelKey: 'cad.tool.array', hint: 'AR' }],
  },
  {
    slotId: 'measure',
    group: 'util',
    tools: [
      { id: 'measure2d', icon: <Ruler size={16} />, labelKey: 'cad.tool.measure2d', hint: 'DI' },
      { id: 'matchProp', icon: <Layers size={16} />, labelKey: 'cad.tool.matchProp', hint: 'MA' },
    ],
  },
];

export function CadToolbar() {
  const t = useT();
  const active = useStore((s) => s.cadTool);
  const cols = useStore((s) => s.cadToolbarCols);
  const panels = useStore((s) => s.panels);
  const leftWidth = useStore((s) => s.panelWidths.left);
  const leftOffset = panels.tree ? leftWidth + 20 : 12;

  const [hoveredTip, setHoveredTip] = useState<{ label: string; hint?: string; hasSub?: boolean; left: number; top: number } | null>(null);
  const [openFlyout, setOpenFlyout] = useState<{ slotId: string; left: number; top: number } | null>(null);
  const [slotActiveTool, setSlotActiveTool] = useState<Record<string, CadTool>>(() =>
    Object.fromEntries(TOOL_SLOTS.map((s) => [s.slotId, s.tools[0].id])),
  );

  const flyoutRef = useRef<HTMLDivElement>(null);
  const longPressTimer = useRef<number | null>(null);
  const longPressFired = useRef(false);

  // 通过快捷键或命令栏切换工具时，同步对应分组槽位显示的当前子工具图标
  useEffect(() => {
    const owner = TOOL_SLOTS.find((slot) => slot.tools.some((tool) => tool.id === active));
    if (!owner) return;
    setSlotActiveTool((prev) => (prev[owner.slotId] === active ? prev : { ...prev, [owner.slotId]: active }));
  }, [active]);

  useEffect(() => {
    if (!openFlyout) return;
    const onDown = (e: globalThis.PointerEvent) => {
      if (!flyoutRef.current?.contains(e.target as Node)) setOpenFlyout(null);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpenFlyout(null);
    };
    window.addEventListener('pointerdown', onDown, true);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('pointerdown', onDown, true);
      window.removeEventListener('keydown', onKey);
    };
  }, [openFlyout]);

  const clearLongPress = () => {
    if (longPressTimer.current !== null) {
      window.clearTimeout(longPressTimer.current);
      longPressTimer.current = null;
    }
  };

  const showTip = (e: MouseEvent<HTMLButtonElement>, label: string, hint?: string, hasSub = false) => {
    if (openFlyout) return;
    const rect = e.currentTarget.getBoundingClientRect();
    setHoveredTip({ label, hint, hasSub, left: rect.right + 10, top: rect.top + rect.height / 2 });
  };

  const hideTip = () => setHoveredTip(null);

  const selectTool = (slotId: string, toolId: CadTool) => {
    setSlotActiveTool((prev) => ({ ...prev, [slotId]: toolId }));
    if (toolId === 'fillet' || toolId === 'array') {
      setState({ panels: { ...panels, info: true } });
    }
    setCadTool(toolId);
    setOpenFlyout(null);
  };

  const openSlotFlyout = (rect: DOMRect, slotId: string) => {
    hideTip();
    setOpenFlyout({
      slotId,
      left: rect.right + 6,
      top: Math.max(60, Math.min(window.innerHeight - 160, rect.top)),
    });
  };

  const drawSlots = TOOL_SLOTS.filter((s) => s.group === 'draw');
  const editSlots = TOOL_SLOTS.filter((s) => s.group === 'edit');
  const utilSlots = TOOL_SLOTS.filter((s) => s.group === 'util');

  const renderSlot = (slot: ToolSlot) => {
    const hasSub = slot.tools.length > 1;
    const curId = slotActiveTool[slot.slotId] ?? slot.tools[0].id;
    const curTool = slot.tools.find((x) => x.id === curId) ?? slot.tools[0];
    const isSlotActive = slot.tools.some((x) => x.id === active);
    const label = t(curTool.labelKey as never);
    const aria = curTool.hint ? `${label} (${curTool.hint})` : label;

    return (
      <button
        key={slot.slotId}
        type="button"
        className={cls('icon-btn cad-tool-btn', isSlotActive && 'active')}
        aria-label={aria}
        onMouseEnter={(e) => showTip(e, label, curTool.hint, hasSub)}
        onMouseLeave={() => {
          hideTip();
          clearLongPress();
        }}
        onPointerDown={(e: PointerEvent<HTMLButtonElement>) => {
          if (e.button !== 0 || !hasSub) return;
          const btnEl = e.currentTarget;
          longPressFired.current = false;
          clearLongPress();
          longPressTimer.current = window.setTimeout(() => {
            longPressTimer.current = null;
            longPressFired.current = true;
            openSlotFlyout(btnEl.getBoundingClientRect(), slot.slotId);
          }, 280);
        }}
        onPointerUp={clearLongPress}
        onContextMenu={(e) => {
          if (!hasSub) return;
          e.preventDefault();
          e.stopPropagation();
          clearLongPress();
          openSlotFlyout(e.currentTarget.getBoundingClientRect(), slot.slotId);
        }}
        onClick={() => {
          clearLongPress();
          if (longPressFired.current) {
            longPressFired.current = false;
            return;
          }
          selectTool(slot.slotId, curTool.id);
        }}
      >
        {curTool.icon}
        {hasSub && <span className="cad-tool-sub-mark" aria-hidden="true" />}
      </button>
    );
  };

  const flyoutSlot = openFlyout ? TOOL_SLOTS.find((s) => s.slotId === openFlyout.slotId) ?? null : null;

  return (
    <>
      <div
        className={cls('panel cad-toolbar', cols === 2 && 'cols-2')}
        style={{ left: leftOffset }}
        onScroll={hideTip}
      >
        <button
          type="button"
          className="cad-toolbar-toggle"
          aria-label={t('cad.toolbar.toggleCols')}
          onMouseEnter={(e) => showTip(e, t('cad.toolbar.toggleCols'))}
          onMouseLeave={hideTip}
          onClick={() => {
            hideTip();
            setOpenFlyout(null);
            toggleCadToolbarCols();
          }}
        >
          {cols === 2 ? <ChevronsLeft size={13} /> : <ChevronsRight size={13} />}
        </button>

        {drawSlots.map(renderSlot)}
        <div className="cad-tool-sep" />
        {editSlots.map(renderSlot)}
        <div className="cad-tool-sep" />
        {utilSlots.map(renderSlot)}
        <button
          type="button"
          className="icon-btn cad-tool-btn"
          aria-label={t('cad.inspector.check')}
          onMouseEnter={(e) => showTip(e, t('cad.inspector.check'))}
          onMouseLeave={hideTip}
          onClick={() => {
            setState({ panels: { ...panels, info: true } });
            setCadInspectorTab('check');
          }}
        >
          <ShieldCheck size={16} />
        </button>
      </div>

      {flyoutSlot && openFlyout && (
        <div
          ref={flyoutRef}
          className="panel menu cad-sub-flyout"
          style={{ left: openFlyout.left, top: openFlyout.top }}
        >
          {flyoutSlot.tools.map((tool) => {
            const label = t(tool.labelKey as never);
            return (
              <button
                key={tool.id}
                type="button"
                className={cls('menu-item cad-sub-item', active === tool.id && 'active')}
                onClick={() => selectTool(flyoutSlot.slotId, tool.id)}
              >
                <span className="menu-icon">{tool.icon}</span>
                <span className="menu-text">{label}</span>
                {tool.hint && <kbd className="cad-tip-kbd">{tool.hint}</kbd>}
              </button>
            );
          })}
        </div>
      )}

      {hoveredTip && !openFlyout && (
        <div className="cad-floating-tip" style={{ left: hoveredTip.left, top: hoveredTip.top }}>
          <span>{hoveredTip.label}</span>
          {hoveredTip.hint && <kbd className="cad-tip-kbd">{hoveredTip.hint}</kbd>}
          {hoveredTip.hasSub && <span className="cad-tip-sub">{t('cad.toolbar.subHint')}</span>}
        </div>
      )}
    </>
  );
}
