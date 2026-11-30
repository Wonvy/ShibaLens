import { Aperture, Info, Palette, X } from 'lucide-react';
import { setState, useStore, useT } from '../store';
import { InfoContent } from './InfoPanel';
import { MaterialContent } from './MaterialPanel';
import { RenderContent } from './RenderPanel';
import { cls, IconButton } from './ui';

const TABS = [
  { id: 'info', icon: Info, key: 'tab.info' },
  { id: 'material', icon: Palette, key: 'tab.material' },
  { id: 'render', icon: Aperture, key: 'tab.render' },
] as const;

/** 右侧面板：属性 / 材质 / 渲染 */
export function RightPanel() {
  const t = useT();
  const drawing = useStore((s) => !!s.model?.flat);
  // 二维图纸用不到材质和渲染
  const tabs = drawing ? TABS.filter((x) => x.id === 'info') : TABS;
  const stored = useStore((s) => s.rightTab);
  const tab = tabs.some((x) => x.id === stored) ? stored : 'info';
  const panels = useStore((s) => s.panels);
  return (
    <aside className="panel side-panel right">
      <div className="panel-head tabs-head">
        {tabs.map(({ id, icon: Icon, key }) => (
          <button key={id} type="button" className={cls('tab', tab === id && 'active')} onClick={() => setState({ rightTab: id })}>
            <Icon size={14} />
            {t(key)}
          </button>
        ))}
        <div className="spacer" />
        <IconButton label={t('common.close')} onClick={() => setState({ panels: { ...panels, info: false } })} tipSide="none" className="sm">
          <X size={15} />
        </IconButton>
      </div>
      {tab === 'info' && <InfoContent />}
      {tab === 'material' && <MaterialContent />}
      {tab === 'render' && <RenderContent />}
    </aside>
  );
}
