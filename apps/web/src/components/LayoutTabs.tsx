import { setDrawingLayout } from '../actions';
import { useStore, useT } from '../store';
import { cls } from './ui';

export function LayoutTabs() {
  const t = useT();
  const model = useStore((s) => s.model);
  const layouts = model?.layouts;
  if (!layouts || layouts.length <= 1) return null;
  const active = model?.activeLayout ?? layouts[0];

  return (
    <div className="panel layout-tabs" role="tablist" aria-label={t('drawing.layouts')}>
      {layouts.map((name) => (
        <button
          key={name}
          type="button"
          role="tab"
          aria-selected={name === active}
          className={cls('layout-tab', name === active && 'active')}
          onClick={() => setDrawingLayout(name)}
        >
          {name === 'Model' ? t('drawing.modelSpace') : name}
        </button>
      ))}
    </div>
  );
}
