/**
 * 四视图里的辅助视图（主视图 / 左视图 / 俯视图）：固定方向的正交相机，自动缩放到整个模型。
 *
 * 每个辅助视图用自己的小画布渲染同一个场景，所以显示模式、选中、爆炸、隐藏都和主视口一致；
 * 主视口还是原来那块画布（只是变小了），旋转、测量、视图立方体都不受影响。
 * 点一下选中零件，双击把主视口转到这个方向。
 */
import * as THREE from 'three';
import type { OutlinePass } from './outline';
import type { StandardView } from './types';

const SVG_NS = 'http://www.w3.org/2000/svg';

export interface AuxViewHandlers {
  onResize(): void;
  onClick(view: AuxView, e: PointerEvent): void;
  onDoubleClick(view: AuxView): void;
}

export class AuxView {
  readonly renderer: THREE.WebGLRenderer;
  readonly camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.01, 100);
  readonly dimOverlay: SVGSVGElement;
  readonly calloutOverlay: SVGSVGElement;
  outline: OutlinePass | null = null;
  private readonly observer: ResizeObserver;
  private down: { x: number; y: number; id: number } | null = null;

  constructor(
    readonly host: HTMLElement,
    public view: StandardView,
    private readonly handlers: AuxViewHandlers,
  ) {
    this.renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.renderer.setClearColor(0x000000, 0);
    const canvas = this.renderer.domElement;
    Object.assign(canvas.style, { display: 'block', width: '100%', height: '100%', touchAction: 'manipulation' });
    host.appendChild(canvas);
    this.dimOverlay = document.createElementNS(SVG_NS, 'svg');
    this.dimOverlay.setAttribute('class', 'sl-dim-layer');
    Object.assign(this.dimOverlay.style, {
      position: 'absolute',
      inset: '0',
      width: '100%',
      height: '100%',
      pointerEvents: 'none',
      overflow: 'visible',
    });
    host.appendChild(this.dimOverlay);
    this.calloutOverlay = document.createElementNS(SVG_NS, 'svg');
    this.calloutOverlay.setAttribute('class', 'sl-callout-layer');
    Object.assign(this.calloutOverlay.style, {
      position: 'absolute',
      inset: '0',
      width: '100%',
      height: '100%',
      pointerEvents: 'none',
      overflow: 'hidden',
    });
    host.appendChild(this.calloutOverlay);
    this.resize();
    this.observer = new ResizeObserver(() => {
      this.resize();
      handlers.onResize();
    });
    this.observer.observe(host);
    canvas.addEventListener('pointerdown', this.onDown);
    canvas.addEventListener('pointerup', this.onUp);
    canvas.addEventListener('dblclick', this.onDbl);
  }

  size(): { width: number; height: number } {
    return { width: Math.max(1, this.host.clientWidth), height: Math.max(1, this.host.clientHeight) };
  }

  resize(): void {
    const { width, height } = this.size();
    this.renderer.setSize(width, height, false);
  }

  private readonly onDown = (e: PointerEvent): void => {
    this.down = { x: e.clientX, y: e.clientY, id: e.pointerId };
  };

  private readonly onUp = (e: PointerEvent): void => {
    const d = this.down;
    this.down = null;
    if (!d || d.id !== e.pointerId || Math.hypot(e.clientX - d.x, e.clientY - d.y) > 5) return;
    this.handlers.onClick(this, e);
  };

  private readonly onDbl = (): void => {
    this.handlers.onDoubleClick(this);
  };

  dispose(): void {
    this.observer.disconnect();
    const canvas = this.renderer.domElement;
    canvas.removeEventListener('pointerdown', this.onDown);
    canvas.removeEventListener('pointerup', this.onUp);
    canvas.removeEventListener('dblclick', this.onDbl);
    this.outline?.dispose();
    this.dimOverlay.remove();
    this.calloutOverlay.remove();
    this.renderer.dispose();
    this.camera.removeFromParent();
    canvas.remove();
  }
}
