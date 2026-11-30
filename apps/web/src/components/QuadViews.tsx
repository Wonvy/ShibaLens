import type { StandardView } from '@shibalens/core';
import { useEffect, useRef } from 'react';
import { attachQuadViews } from '../actions';
import { useT } from '../store';
import type { MessageKey } from '../i18n';
import { cls } from './ui';

/**
 * 四视图的三个辅助视图，按国标第一角画法排：主视图在左上，左视图在它右边，俯视图在它下面；右下角是可以旋转的三维视图。
 */
const PANES: { view: StandardView; pos: string; label: MessageKey }[] = [
  { view: 'front', pos: 'tl', label: 'quad.front' },
  { view: 'left', pos: 'tr', label: 'quad.left' },
  { view: 'top', pos: 'bl', label: 'quad.top' },
];

export function QuadViews() {
  const t = useT();
  const refs = useRef<(HTMLDivElement | null)[]>([]);

  useEffect(() => attachQuadViews(PANES.map((p, i) => ({ host: refs.current[i]!, view: p.view }))), []);

  return (
    <>
      {PANES.map((p, i) => (
        <div key={p.view} className={cls('quad-pane', p.pos)} title={t('quad.hint')}>
          <div
            className="quad-canvas"
            ref={(el) => {
              refs.current[i] = el;
            }}
          />
          <span className="quad-label">{t(p.label)}</span>
        </div>
      ))}
      <span className="quad-label quad-main-label">{t('quad.iso')}</span>
    </>
  );
}
