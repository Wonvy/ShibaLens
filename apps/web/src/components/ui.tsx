import { Check } from 'lucide-react';
import { useEffect, useRef, useState, type ReactNode } from 'react';

export function cls(...parts: (string | false | null | undefined)[]): string {
  return parts.filter(Boolean).join(' ');
}

export function IconButton({
  label,
  onClick,
  active,
  disabled,
  tipSide = 'bottom',
  className,
  children,
}: {
  label: string;
  onClick?: () => void;
  active?: boolean;
  disabled?: boolean;
  tipSide?: 'bottom' | 'top' | 'none';
  className?: string;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      className={cls('icon-btn', active && 'active', className)}
      aria-label={label}
      aria-pressed={active}
      data-tip={tipSide === 'none' ? undefined : label}
      data-tip-side={tipSide}
      title={tipSide === 'none' ? label : undefined}
      disabled={disabled}
      onClick={onClick}
    >
      {children}
    </button>
  );
}

/** 下拉菜单：点击外部或按 Esc 关闭 */
export function Menu({
  trigger,
  children,
  align = 'start',
  className,
  menuClassName,
}: {
  trigger: (props: { open: boolean; toggle: () => void }) => ReactNode;
  children: (close: () => void) => ReactNode;
  align?: 'start' | 'end' | 'center';
  className?: string;
  menuClassName?: string;
}) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => {
      if (!ref.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    window.addEventListener('pointerdown', onDown, true);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('pointerdown', onDown, true);
      window.removeEventListener('keydown', onKey);
    };
  }, [open]);

  return (
    <div className={cls('menu-anchor', open && 'open', className)} ref={ref}>
      {trigger({ open, toggle: () => setOpen((o) => !o) })}
      {open && (
        <div className={cls('panel menu', `align-${align}`, menuClassName)} role="menu">
          {children(() => setOpen(false))}
        </div>
      )}
    </div>
  );
}

export function MenuItem({
  icon,
  label,
  checked,
  hint,
  onClick,
}: {
  icon?: ReactNode;
  label: string;
  checked?: boolean;
  hint?: string;
  onClick: () => void;
}) {
  return (
    <button type="button" role="menuitem" className={cls('menu-item', checked && 'checked')} onClick={onClick}>
      <span className="menu-icon">{icon ?? (checked ? <Check size={15} /> : null)}</span>
      <span className="menu-text">{label}</span>
      {hint && <span className="menu-hint">{hint}</span>}
      {icon && checked && <Check size={15} className="menu-check" />}
    </button>
  );
}

export function MenuLabel({ children }: { children: ReactNode }) {
  return <div className="menu-label">{children}</div>;
}

export function MenuSeparator() {
  return <div className="menu-sep" />;
}

export function Segmented<T extends string>({
  value,
  options,
  onChange,
  size = 'md',
  tipSide = 'bottom',
}: {
  value: T;
  options: { value: T; label: string; icon?: ReactNode; text?: string }[];
  onChange: (v: T) => void;
  size?: 'sm' | 'md';
  tipSide?: 'bottom' | 'top';
}) {
  return (
    <div className={cls('segmented', `seg-${size}`)} role="radiogroup">
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          role="radio"
          aria-checked={o.value === value}
          aria-label={o.label}
          data-tip={o.icon ? o.label : undefined}
          data-tip-side={tipSide}
          className={cls('seg-item', o.value === value && 'active')}
          onClick={() => onChange(o.value)}
        >
          {o.icon}
          {(o.text ?? (o.icon ? null : o.label)) && <span>{o.text ?? o.label}</span>}
        </button>
      ))}
    </div>
  );
}

/** 带标签和数值的滑块 */
export function SliderField({
  label,
  value,
  min,
  max,
  step = 0.01,
  format,
  onChange,
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  step?: number;
  format?: (v: number) => string;
  onChange: (v: number) => void;
}) {
  const pct = ((value - min) / (max - min)) * 100;
  return (
    <label className="slider-field">
      <span className="slider-label">{label}</span>
      <input
        className="slider"
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        onChange={(e) => onChange(Number(e.target.value))}
        style={{ ['--fill' as string]: `${pct}%` }}
      />
      <span className="slider-value">{format ? format(value) : value.toFixed(2)}</span>
    </label>
  );
}

export function Toggle({ label, checked, onChange }: { label: string; checked: boolean; onChange: (v: boolean) => void }) {
  return (
    <label className="toggle-field">
      <span>{label}</span>
      <input type="checkbox" className="switch" checked={checked} onChange={(e) => onChange(e.target.checked)} />
    </label>
  );
}

/** 侧边栏边缘拖拽调整宽度手柄（双击恢复默认宽度） */
export function ResizeHandle({
  side,
  value,
  defaultValue,
  min,
  max,
  label,
  onChange,
}: {
  side: 'left' | 'right';
  value: number;
  defaultValue: number;
  min: number;
  max: number;
  label: string;
  onChange: (width: number) => void;
}) {
  const onPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    const el = e.currentTarget;
    el.setPointerCapture(e.pointerId);
    const startX = e.clientX;
    const startW = value;
    el.dataset.dragging = '1';
    document.body.style.cursor = 'col-resize';
    document.body.style.userSelect = 'none';

    const onMove = (ev: PointerEvent) => {
      const dx = ev.clientX - startX;
      const next = Math.min(max, Math.max(min, Math.round(startW + (side === 'left' ? dx : -dx))));
      onChange(next);
    };
    const cleanup = () => {
      el.removeEventListener('pointermove', onMove);
      el.removeEventListener('pointerup', cleanup);
      el.removeEventListener('pointercancel', cleanup);
      delete el.dataset.dragging;
      document.body.style.cursor = '';
      document.body.style.userSelect = '';
    };
    el.addEventListener('pointermove', onMove);
    el.addEventListener('pointerup', cleanup);
    el.addEventListener('pointercancel', cleanup);
  };

  return (
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label={label}
      aria-valuenow={value}
      aria-valuemin={min}
      aria-valuemax={max}
      title={label}
      className={cls('resize-handle', side)}
      onPointerDown={onPointerDown}
      onDoubleClick={() => onChange(defaultValue)}
    />
  );
}
