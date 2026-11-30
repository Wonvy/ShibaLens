import type { StandardView } from '@shibalens/core';
import { ChevronDown } from 'lucide-react';
import { useEffect, useRef } from 'react';
import { attachQuadViews, resetQuadViews, setQuadView } from '../actions';
import type { MessageKey } from '../i18n';
import { useStore, useT } from '../store';
import { cls, Menu, MenuItem, MenuSeparator } from './ui';

/**
 * 四视图的三个辅助视图。默认按国标第一角画法排：主视图在左上，左视图在它右边，俯视图在它下面；
 * 右下角是可以旋转的三维视图。点每一格左上角的标签可以换成别的方向。
 */
const POSITIONS = ['tl', 'tr', 'bl'] as const;
const VIEWS: StandardView[] = ['front', 'back', 'left', 'right', 'top', 'bottom', 'iso'];
export const VIEW_LABEL: Record<StandardView, MessageKey> = {
  front: 'quad.front',
  back: 'quad.back',
  left: 'quad.left',
  right: 'quad.right',
  top: 'quad.top',
  bottom: 'quad.bottom',
  iso: 'quad.isoView',
};

export function QuadViews() {
  const t = useT();
  const views = useStore((s) => s.quadViews);
  const refs = useRef<(HTMLDivElement | null)[]>([]);

  useEffect(() => attachQuadViews(refs.current.map((el) => el!)), []);

  return (
    <>
      {POSITIONS.map((pos, i) => (
        <div key={pos} className={cls('quad-pane', pos)} title={t('quad.hint')}>
          <div
            className="quad-canvas"
            ref={(el) => {
              refs.current[i] = el;
            }}
          />
          <Menu
            align="start"
            trigger={({ open, toggle }) => (
              <button type="button" className={cls('quad-label', 'quad-pick', open && 'open')} onClick={toggle} aria-label={t('quad.switch')}>
                {t(VIEW_LABEL[views[i]])}
                <ChevronDown size={12} />
              </button>
            )}
          >
            {(close) => (
              <>
                {VIEWS.map((v) => (
                  <MenuItem
                    key={v}
                    label={t(VIEW_LABEL[v])}
                    checked={views[i] === v}
                    onClick={() => {
                      setQuadView(i, v);
                      close();
                    }}
                  />
                ))}
                <MenuSeparator />
                <MenuItem
                  label={t('quad.reset')}
                  onClick={() => {
                    resetQuadViews();
                    close();
                  }}
                />
              </>
            )}
          </Menu>
        </div>
      ))}
      <span className="quad-label quad-main-label">{t('quad.iso')}</span>
    </>
  );
}
