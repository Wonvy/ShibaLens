import type { DisplayMode } from '@shibalens/core';
import type { SVGProps } from 'react';

/** ShibaLens 标志：带柴犬耳朵的镜头 */
export function Logo({ size = 28 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 32 32" aria-hidden="true">
      <defs>
        <linearGradient id="sl-logo" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#ffb547" />
          <stop offset="1" stopColor="#ff6d3a" />
        </linearGradient>
      </defs>
      <path d="M6.5 12 8.6 3.2 14.2 8.4Z" fill="url(#sl-logo)" />
      <path d="M25.5 12 23.4 3.2 17.8 8.4Z" fill="url(#sl-logo)" />
      <circle cx="16" cy="17.5" r="11" fill="url(#sl-logo)" />
      <circle cx="16" cy="17.5" r="6.6" fill="#fff" />
      <circle cx="16" cy="17.5" r="3.4" fill="#1d2433" />
      <circle cx="17.4" cy="16.1" r="1.1" fill="#fff" />
    </svg>
  );
}

// 等轴测立方体的三个面
const TOP = '12,3 20,7.5 12,12 4,7.5';
const LEFT = '4,7.5 12,12 12,21 4,16.5';
const RIGHT = '12,12 20,7.5 20,16.5 12,21';
const VISIBLE_EDGES = 'M12 3 20 7.5 20 16.5 12 21 4 16.5 4 7.5Z M4 7.5 12 12 20 7.5 M12 12V21';
const HIDDEN_EDGES = 'M12 3V12 M12 12 4 16.5 M12 12 20 16.5';

function Cube({ mode, ...props }: { mode: DisplayMode } & SVGProps<SVGSVGElement>) {
  const faces = (opacity: [number, number, number]) => (
    <>
      <polygon points={TOP} fill="currentColor" opacity={opacity[0]} />
      <polygon points={LEFT} fill="currentColor" opacity={opacity[1]} />
      <polygon points={RIGHT} fill="currentColor" opacity={opacity[2]} />
    </>
  );
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeLinejoin="round" strokeLinecap="round" aria-hidden="true" {...props}>
      {mode === 'shaded' && faces([0.35, 0.65, 0.95])}
      {mode === 'shadedEdges' && (
        <>
          {faces([0.25, 0.45, 0.7])}
          <path d={VISIBLE_EDGES} strokeWidth="1.6" />
        </>
      )}
      {mode === 'wireframe' && (
        <>
          <path d={VISIBLE_EDGES} strokeWidth="1.4" />
          <path d={HIDDEN_EDGES} strokeWidth="1" strokeDasharray="1.6 1.6" opacity="0.7" />
          <path d="M4 7.5 20 7.5 M4 7.5 12 21 M20 7.5 12 21" strokeWidth="0.8" opacity="0.55" />
        </>
      )}
      {mode === 'hiddenLine' && <path d={VISIBLE_EDGES} strokeWidth="1.6" />}
      {mode === 'illustration' && (
        <>
          <polygon points={TOP} fill="currentColor" opacity={0.12} stroke="none" />
          <path d="M12 3 20 7.5 20 16.5 12 21 4 16.5 4 7.5Z" strokeWidth="2.3" />
          <path d="M4 7.5 12 12 20 7.5 M12 12V21" strokeWidth="1.1" />
        </>
      )}
      {mode === 'xray' && (
        <>
          {faces([0.12, 0.18, 0.24])}
          <path d={VISIBLE_EDGES} strokeWidth="1.3" opacity="0.85" />
          <path d={HIDDEN_EDGES} strokeWidth="1.3" opacity="0.5" />
        </>
      )}
    </svg>
  );
}

export function DisplayModeIcon({ mode }: { mode: DisplayMode }) {
  return <Cube mode={mode} />;
}

/** 爆炸图：四个小方块向外散开 */
export function ExplodeIcon() {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinejoin="round" aria-hidden="true">
      <rect x="2.5" y="2.5" width="7" height="7" rx="1.6" />
      <rect x="14.5" y="2.5" width="7" height="7" rx="1.6" />
      <rect x="2.5" y="14.5" width="7" height="7" rx="1.6" />
      <rect x="14.5" y="14.5" width="7" height="7" rx="1.6" fill="currentColor" fillOpacity="0.35" />
    </svg>
  );
}

/** 零件清单：平铺开的几块零件 + 下面的清单线 */
export function PartsIcon({ size = 18 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <rect x="2.5" y="3" width="8.5" height="9.5" rx="1.6" />
      <rect x="13.5" y="3" width="8" height="4.5" rx="1.4" />
      <rect x="13.5" y="9.5" width="8" height="3" rx="1.2" fill="currentColor" fillOpacity="0.35" />
      <path d="M3 16.5h18M3 20.5h11" />
    </svg>
  );
}
