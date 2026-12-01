import {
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
import { useState, type MouseEvent, type ReactNode } from 'react';
import { setCadInspectorTab, setCadTool } from '../../cad/cadActions';
import type { CadTool } from '../../cad/types';
import { setState, useStore, useT } from '../../store';
import { cls } from '../ui';

interface ToolBtn {
  id: CadTool;
  icon: ReactNode;
  labelKey: string;
  hint?: string;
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

const DRAW_TOOLS: ToolBtn[] = [
  { id: 'select', icon: <MousePointer2 size={16} />, labelKey: 'cad.tool.select', hint: 'V' },
  { id: 'node', icon: <NodeEditIcon />, labelKey: 'cad.tool.node', hint: 'A' },
  { id: 'pen', icon: <PenTool size={16} />, labelKey: 'cad.tool.pen', hint: 'P' },
  { id: 'line', icon: <Minus size={16} />, labelKey: 'cad.tool.line', hint: 'L' },
  { id: 'polyline', icon: <Waypoints size={16} />, labelKey: 'cad.tool.polyline', hint: 'PL' },
  { id: 'rect', icon: <Square size={16} />, labelKey: 'cad.tool.rect', hint: 'R' },
  { id: 'polygon', icon: <PolygonIcon />, labelKey: 'cad.tool.polygon', hint: 'POL' },
  { id: 'circle', icon: <Circle size={16} />, labelKey: 'cad.tool.circle', hint: 'C' },
  { id: 'arc', icon: <Spline size={16} />, labelKey: 'cad.tool.arc', hint: 'ARC' },
  { id: 'slot', icon: <SlotIcon />, labelKey: 'cad.tool.slot' },
  { id: 'text', icon: <Type size={16} />, labelKey: 'cad.tool.text', hint: 'T' },
];

const EDIT_TOOLS: ToolBtn[] = [
  { id: 'trim', icon: <Scissors size={16} />, labelKey: 'cad.tool.trim', hint: 'TR' },
  { id: 'extend', icon: <ExtendIcon />, labelKey: 'cad.tool.extend', hint: 'EX' },
  { id: 'chamfer', icon: <ChamferIcon />, labelKey: 'cad.tool.chamfer', hint: 'CHA' },
  { id: 'offset', icon: <PencilRuler size={16} />, labelKey: 'cad.tool.offset', hint: 'O' },
  { id: 'move', icon: <Move size={16} />, labelKey: 'cad.tool.move', hint: 'M' },
  { id: 'copy', icon: <Copy size={16} />, labelKey: 'cad.tool.copy', hint: 'CO' },
  { id: 'rotate', icon: <RotateCw size={16} />, labelKey: 'cad.tool.rotate', hint: 'RO' },
  { id: 'mirror', icon: <FlipHorizontal size={16} />, labelKey: 'cad.tool.mirror', hint: 'MI' },
  { id: 'scale', icon: <Scaling size={16} />, labelKey: 'cad.tool.scale', hint: 'SC' },
  { id: 'measure2d', icon: <Ruler size={16} />, labelKey: 'cad.tool.measure2d', hint: 'DI' },
  { id: 'matchProp', icon: <Layers size={16} />, labelKey: 'cad.tool.matchProp', hint: 'MA' },
];

/** CNC 专属角部图标 */
function CornerFilletIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
      <path d="M2.5 2.5V9.5A4 4 0 0 0 6.5 13.5H13.5" />
      <path d="M2.5 13.5L5.5 10.5" strokeDasharray="1.5 1.5" opacity="0.55" />
    </svg>
  );
}

export function CadToolbar() {
  const t = useT();
  const active = useStore((s) => s.cadTool);
  const panels = useStore((s) => s.panels);
  const leftWidth = useStore((s) => s.panelWidths.left);
  const leftOffset = panels.tree ? leftWidth + 20 : 12;
  const [hoveredTip, setHoveredTip] = useState<{ label: string; hint?: string; left: number; top: number } | null>(null);

  const showTip = (e: MouseEvent<HTMLButtonElement>, label: string, hint?: string) => {
    const rect = e.currentTarget.getBoundingClientRect();
    setHoveredTip({ label, hint, left: rect.right + 10, top: rect.top + rect.height / 2 });
  };

  const hideTip = () => setHoveredTip(null);

  const renderBtn = (item: ToolBtn) => {
    const label = t(item.labelKey as never);
    const aria = item.hint ? `${label} (${item.hint})` : label;
    return (
      <button
        key={item.id}
        type="button"
        className={cls('icon-btn cad-tool-btn', active === item.id && 'active')}
        aria-label={aria}
        onMouseEnter={(e) => showTip(e, label, item.hint)}
        onMouseLeave={hideTip}
        onClick={() => setCadTool(item.id)}
      >
        {item.icon}
      </button>
    );
  };

  return (
    <>
      <div className="panel cad-toolbar" style={{ left: leftOffset }} onScroll={hideTip}>
        {DRAW_TOOLS.map(renderBtn)}
        <div className="cad-tool-sep" />
        {EDIT_TOOLS.map(renderBtn)}
        <div className="cad-tool-sep" />
        <button
          type="button"
          className={cls('icon-btn cad-tool-btn', active === 'fillet' && 'active')}
          aria-label={`${t('cad.tool.fillet')} (F)`}
          onMouseEnter={(e) => showTip(e, t('cad.tool.fillet'), 'F')}
          onMouseLeave={hideTip}
          onClick={() => {
            setState({ panels: { ...panels, info: true } });
            setCadTool('fillet');
          }}
        >
          <CornerFilletIcon />
        </button>
        <button
          type="button"
          className={cls('icon-btn cad-tool-btn', active === 'array' && 'active')}
          aria-label={t('cad.tool.array')}
          onMouseEnter={(e) => showTip(e, t('cad.tool.array'))}
          onMouseLeave={hideTip}
          onClick={() => {
            setState({ panels: { ...panels, info: true } });
            setCadTool('array');
          }}
        >
          <Grid size={16} />
        </button>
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
      {hoveredTip && (
        <div className="cad-floating-tip" style={{ left: hoveredTip.left, top: hoveredTip.top }}>
          <span>{hoveredTip.label}</span>
          {hoveredTip.hint && <kbd className="cad-tip-kbd">{hoveredTip.hint}</kbd>}
        </div>
      )}
    </>
  );
}
