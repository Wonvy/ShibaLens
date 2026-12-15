import {
  ArrowLeftRight,
  ClipboardCopy,
  Crop,
  FileDown,
  ImageDown,
  Move,
  Printer,
  Scan,
  X,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import type { StandardView } from '@shibalens/core';
import {
  copyExportSheetPng,
  getViewer,
  printExportSheet,
  saveExportSheetPdf,
  saveExportSheetPng,
  setExportStudioOpen,
  type ExportSheetRequest,
} from '../actions';
import {
  computeSheetOutputSize,
  effectiveAspect,
  expandBoundsWithPadding,
  EXPORT_FRAME_PRESETS,
  fitCropToAspect,
  hasSheetHeader,
  type CropRect,
  type ExportFramePreset,
  type ExportHeaderPosition,
  type ExportSheetBackground,
  type SheetHeaderConfig,
} from '../export/sheet';
import { formatDimensionValue } from '../format';
import type { MessageKey } from '../i18n';
import { useStore, useT } from '../store';
import { VIEW_LABEL } from './QuadViews';
import { cls, IconButton, Segmented } from './ui';

type DragHandle = 'move' | 'n' | 's' | 'e' | 'w' | 'nw' | 'ne' | 'sw' | 'se';

const MIN_CROP_PX = 64;

const VIEW_NAME_KEY: Record<StandardView | 'custom', MessageKey> = {
  front: 'studio.viewFront',
  back: 'studio.viewBack',
  left: 'studio.viewLeft',
  right: 'studio.viewRight',
  top: 'studio.viewTop',
  bottom: 'studio.viewBottom',
  iso: 'studio.viewIso',
  custom: 'studio.view3d',
};

const PRESET_LABEL_KEY: Record<ExportFramePreset, MessageKey> = {
  product: 'studio.preset.product',
  free: 'studio.preset.free',
  'a4-portrait': 'studio.preset.a4Portrait',
  'a4-landscape': 'studio.preset.a4Landscape',
  '9:16': 'studio.preset.r916',
  '16:9': 'studio.preset.r169',
  '1:1': 'studio.preset.r11',
  '3:4': 'studio.preset.r34',
  '4:3': 'studio.preset.r43',
  custom: 'studio.preset.custom',
};

function clampVal(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

/** 交互式框选裁剪与产品说明页导出工作室（支持 PNG / PDF / 打印） */
export function ExportCropStudio() {
  const t = useT();
  const open = useStore((s) => s.exportStudioOpen);
  const model = useStore((s) => s.model);
  const stats = useStore((s) => s.stats);
  const layout = useStore((s) => s.layout);
  const quadViews = useStore((s) => s.quadViews);
  const projection = useStore((s) => s.projection);
  const displayMode = useStore((s) => s.displayMode);
  const dimStyle = useStore((s) => s.dimensionStyle);
  const lang = useStore((s) => s.lang);
  const quad = layout === 'quad' && !!model && !model.flat;

  const [stage, setStage] = useState({ left: 0, top: 0, width: 1200, height: 800 });
  const [preset, setPreset] = useState<ExportFramePreset>('product');
  const [crop, setCrop] = useState<CropRect>({ x: 0.14, y: 0.12, w: 0.72, h: 0.68 });
  const [customWidth, setCustomWidth] = useState(1200);
  const [customHeight, setCustomHeight] = useState(1600);
  const [scale, setScale] = useState<1 | 2 | 3>(2);
  const [background, setBackground] = useState<ExportSheetBackground>('white');
  const [headerPosition, setHeaderPosition] = useState<ExportHeaderPosition>('top');
  const [showViewInfo, setShowViewInfo] = useState(true);
  const [customViewText, setCustomViewText] = useState('');
  const [showTitle, setShowTitle] = useState(true);
  const [title, setTitle] = useState('');
  const [subtitle, setSubtitle] = useState('');
  const [showSpecSummary, setShowSpecSummary] = useState(true);
  const [viewKind, setViewKind] = useState<StandardView | 'custom'>('iso');
  const [dragging, setDragging] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);

  const stageRef = useRef(stage);
  stageRef.current = stage;

  const syncStage = useCallback(() => {
    const v = getViewer();
    if (!v) return;
    setStage(v.getCaptureStageRect());
    setViewKind(v.getCurrentViewKind());
  }, []);

  const safeInsets = useCallback((s: { top: number; height: number }) => {
    // 避开浮在视口顶部的工具栏，让选框上沿与拖动胶囊始终清晰可操作
    const topBarBottom = document.querySelector('.topbar')?.getBoundingClientRect().bottom ?? 66;
    return { top: Math.max(0, Math.round(topBarBottom + 10 - s.top)), bottom: 16 };
  }, []);

  const snapToProduct = useCallback(
    (nextPreset: ExportFramePreset = 'product', cw = customWidth, ch = customHeight) => {
      const v = getViewer();
      if (!v) return;
      const s = v.getCaptureStageRect();
      setStage(s);
      const bounds = v.getVisibleScreenBounds();
      const base: CropRect = bounds ? expandBoundsWithPadding(bounds, 0.08) : { x: 0.14, y: 0.12, w: 0.72, h: 0.66 };
      const asp = effectiveAspect(nextPreset, cw, ch);
      if (asp) {
        setCrop(fitCropToAspect(base, asp, s.width, s.height, safeInsets(s)));
      } else {
        setCrop(base);
      }
    },
    [customWidth, customHeight, safeInsets],
  );

  // 打开时自动贴合当前产品与尺寸标注范围，并按当前显示模式选舒适底色
  useEffect(() => {
    if (!open || !model) return;
    setTitle(model.name);
    setBackground(displayMode === 'illustration' ? 'white' : 'white');
    setPreset('product');
    snapToProduct('product');

    const v = getViewer();
    const offCam = v?.events.on('camera', () => {
      if (v) setViewKind(v.getCurrentViewKind());
    });
    const onResize = () => syncStage();
    window.addEventListener('resize', onResize);
    return () => {
      offCam?.();
      window.removeEventListener('resize', onResize);
    };
  }, [open, model?.name]);

  // 布局切换（单视图 ↔ 四视图）时刷新舞台区域
  useEffect(() => {
    if (!open) return;
    const id = requestAnimationFrame(() => syncStage());
    return () => cancelAnimationFrame(id);
  }, [open, quad, syncStage]);

  const autoViewText = useMemo(() => {
    if (quad) {
      return [...quadViews.map((v) => t(VIEW_LABEL[v])), t('quad.iso')].join(' · ');
    }
    const base = t(VIEW_NAME_KEY[viewKind]);
    const proj = t(projection === 'orthographic' ? 'view.orthographic' : 'view.perspective');
    return `${base} · ${proj}`;
  }, [quad, quadViews, viewKind, projection, t]);

  const specSummaryText = useMemo(() => {
    if (!stats || !model) return '';
    const vals = stats.size.map((v) =>
      formatDimensionValue(v, model.unit, { ...dimStyle, showUnit: false }, lang),
    );
    const unitSample = formatDimensionValue(stats.size[0] || 1, model.unit, { ...dimStyle, showUnit: true }, lang);
    const unitPart = unitSample.includes(' ') ? unitSample.slice(unitSample.lastIndexOf(' ')) : '';
    return `${vals.join(' × ')}${unitPart}`;
  }, [stats, model, dimStyle, lang]);

  const headerConfig: SheetHeaderConfig = useMemo(
    () => ({
      showViewInfo,
      viewInfoText: customViewText.trim() || autoViewText,
      showTitle,
      title,
      subtitle,
      showSpecSummary,
      specSummaryText,
      headerPosition,
    }),
    [showViewInfo, customViewText, autoViewText, showTitle, title, subtitle, showSpecSummary, specSummaryText, headerPosition],
  );

  const cropPx = useMemo(
    () => ({
      x: crop.x * stage.width,
      y: crop.y * stage.height,
      w: crop.w * stage.width,
      h: crop.h * stage.height,
    }),
    [crop, stage],
  );

  const outputSize = useMemo(
    () =>
      computeSheetOutputSize({
        preset,
        cropCssW: cropPx.w,
        cropCssH: cropPx.h,
        scale,
        customWidth,
        customHeight,
        dpr: typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1,
      }),
    [preset, cropPx.w, cropPx.h, scale, customWidth, customHeight],
  );

  const selectPreset = (next: ExportFramePreset) => {
    setPreset(next);
    if (next === 'product') {
      snapToProduct('product');
      return;
    }
    const asp = effectiveAspect(next, customWidth, customHeight);
    if (asp) {
      setCrop((cur) => fitCropToAspect(cur, asp, stageRef.current.width, stageRef.current.height, safeInsets(stageRef.current)));
    }
  };

  const applyCustomDimensions = (w: number, h: number) => {
    const nw = Math.max(160, Math.min(4096, Math.round(w || 160)));
    const nh = Math.max(160, Math.min(4096, Math.round(h || 160)));
    setCustomWidth(nw);
    setCustomHeight(nh);
    setPreset('custom');
    setCrop((cur) => fitCropToAspect(cur, nw / nh, stageRef.current.width, stageRef.current.height, safeInsets(stageRef.current)));
  };

  const startDrag = (handle: DragHandle) => (e: ReactPointerEvent) => {
    e.preventDefault();
    e.stopPropagation();
    const startX = e.clientX;
    const startY = e.clientY;
    const s = stageRef.current;
    const init = {
      x: crop.x * s.width,
      y: crop.y * s.height,
      w: crop.w * s.width,
      h: crop.h * s.height,
    };
    const lockedAspect = effectiveAspect(preset, customWidth, customHeight);
    setDragging(true);

    const onMove = (ev: PointerEvent) => {
      const dx = ev.clientX - startX;
      const dy = ev.clientY - startY;

      if (handle === 'move') {
        const nx = clampVal(init.x + dx, 0, Math.max(0, s.width - init.w));
        const ny = clampVal(init.y + dy, 0, Math.max(0, s.height - init.h));
        setCrop({ x: nx / s.width, y: ny / s.height, w: init.w / s.width, h: init.h / s.height });
        return;
      }

      if (preset === 'product') setPreset('free');

      let left = init.x;
      let top = init.y;
      let right = init.x + init.w;
      let bottom = init.y + init.h;

      if (!lockedAspect) {
        if (handle.includes('w')) left = clampVal(init.x + dx, 0, right - MIN_CROP_PX);
        if (handle.includes('e')) right = clampVal(init.x + init.w + dx, left + MIN_CROP_PX, s.width);
        if (handle.includes('n')) top = clampVal(init.y + dy, 0, bottom - MIN_CROP_PX);
        if (handle.includes('s')) bottom = clampVal(init.y + init.h + dy, top + MIN_CROP_PX, s.height);
      } else {
        const cx = init.x + init.w * 0.5;
        const cy = init.y + init.h * 0.5;
        const anchorX = handle.includes('w') ? right : handle.includes('e') ? left : cx;
        const anchorY = handle.includes('n') ? bottom : handle.includes('s') ? top : cy;
        let newW = init.w;
        let newH = init.h;

        if (handle === 'n' || handle === 's') {
          newH = clampVal(handle === 'n' ? init.h - dy : init.h + dy, MIN_CROP_PX, s.height);
          newW = newH * lockedAspect;
        } else if (handle === 'e' || handle === 'w') {
          newW = clampVal(handle === 'w' ? init.w - dx : init.w + dx, MIN_CROP_PX, s.width);
          newH = newW / lockedAspect;
        } else {
          const candW = Math.max(MIN_CROP_PX, handle.includes('w') ? init.w - dx : init.w + dx);
          const candH = Math.max(MIN_CROP_PX, handle.includes('n') ? init.h - dy : init.h + dy);
          if (Math.abs(candW - init.w) / init.w >= Math.abs(candH - init.h) / init.h) {
            newW = candW;
            newH = newW / lockedAspect;
          } else {
            newH = candH;
            newW = newH * lockedAspect;
          }
        }

        // 限制在视口内并严格保持宽高比
        const maxW = handle.includes('w') ? anchorX : handle.includes('e') ? s.width - anchorX : Math.min(anchorX, s.width - anchorX) * 2;
        const maxH = handle.includes('n') ? anchorY : handle.includes('s') ? s.height - anchorY : Math.min(anchorY, s.height - anchorY) * 2;
        if (newW > maxW) {
          newW = Math.max(MIN_CROP_PX, maxW);
          newH = newW / lockedAspect;
        }
        if (newH > maxH) {
          newH = Math.max(MIN_CROP_PX, maxH);
          newW = newH * lockedAspect;
        }

        left = handle.includes('w') ? anchorX - newW : handle.includes('e') ? anchorX : anchorX - newW * 0.5;
        top = handle.includes('n') ? anchorY - newH : handle.includes('s') ? anchorY : anchorY - newH * 0.5;
        right = left + newW;
        bottom = top + newH;
      }

      left = clampVal(left, 0, s.width - MIN_CROP_PX);
      top = clampVal(top, 0, s.height - MIN_CROP_PX);
      right = clampVal(right, left + MIN_CROP_PX, s.width);
      bottom = clampVal(bottom, top + MIN_CROP_PX, s.height);
      setCrop({
        x: left / s.width,
        y: top / s.height,
        w: (right - left) / s.width,
        h: (bottom - top) / s.height,
      });
    };

    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
      setDragging(false);
    };

    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
  };

  const buildRequest = (): ExportSheetRequest => ({
    crop,
    preset,
    scale,
    customWidth,
    customHeight,
    background,
    header: headerConfig,
    quadLabels: quad && showViewInfo ? [t('quad.iso'), ...quadViews.map((v) => t(VIEW_LABEL[v]))] : undefined,
  });

  const runAction = async (kind: string, fn: () => void | Promise<void>) => {
    setBusy(kind);
    try {
      await fn();
    } finally {
      setBusy(null);
    }
  };

  if (!open || !model) return null;

  const showPreviewHeader = hasSheetHeader(headerConfig);

  return (
    <>
      {/* 覆盖在实时 3D 视口上的交互式框选裁剪层 */}
      <div
        className="crop-stage"
        style={{
          left: stage.left,
          top: stage.top,
          width: stage.width,
          height: stage.height,
        }}
      >
        {/* 四周半透明遮罩（不阻挡底层 3D 视角旋转/缩放） */}
        <div className="crop-scrim" style={{ left: 0, top: 0, width: '100%', height: cropPx.y }} />
        <div
          className="crop-scrim"
          style={{ left: 0, top: cropPx.y + cropPx.h, width: '100%', height: Math.max(0, stage.height - cropPx.y - cropPx.h) }}
        />
        <div className="crop-scrim" style={{ left: 0, top: cropPx.y, width: cropPx.x, height: cropPx.h }} />
        <div
          className="crop-scrim"
          style={{
            left: cropPx.x + cropPx.w,
            top: cropPx.y,
            width: Math.max(0, stage.width - cropPx.x - cropPx.w),
            height: cropPx.h,
          }}
        />

        {/* 可拖拽调整大小的实时选框 */}
        <div
          className={cls('crop-box', dragging && 'is-dragging')}
          style={{
            left: cropPx.x,
            top: cropPx.y,
            width: cropPx.w,
            height: cropPx.h,
          }}
        >
          {/* 拖拽移动把手胶囊 */}
          <div className={cls('crop-move-bar', cropPx.y < 104 && 'inside')} onPointerDown={startDrag('move')} title={t('studio.dragMove')}>
            <Move size={11} />
            <span>
              {outputSize.width} × {outputSize.height} px
            </span>
          </div>

          {/* 拖动时显示的三分辅助线 */}
          <div className="crop-grid" aria-hidden="true">
            <span className="cg-v1" />
            <span className="cg-v2" />
            <span className="cg-h1" />
            <span className="cg-h2" />
          </div>

          {/* 所见即所得：选框内的标题/副标题/视图信息实时预览条 */}
          {showPreviewHeader && (
            <div className={cls('crop-sheet-bar', headerPosition === 'top' ? 'pos-top' : 'pos-bottom', background === 'theme' && 'bg-theme')}>
              <div className="crop-sheet-left">
                {showTitle && title.trim() && <b className="crop-sheet-title">{title.trim()}</b>}
                {showTitle && subtitle.trim() && <span className="crop-sheet-sub">{subtitle.trim()}</span>}
              </div>
              <div className="crop-sheet-right">
                {showSpecSummary && specSummaryText && <span className="crop-sheet-pill">{specSummaryText}</span>}
                {showViewInfo && headerConfig.viewInfoText && (
                  <span className="crop-sheet-pill accent">{headerConfig.viewInfoText}</span>
                )}
              </div>
            </div>
          )}

          {/* 四条可拖动边 + 八个控制点 */}
          <div className="crop-edge edge-n" onPointerDown={startDrag('n')} />
          <div className="crop-edge edge-s" onPointerDown={startDrag('s')} />
          <div className="crop-edge edge-e" onPointerDown={startDrag('e')} />
          <div className="crop-edge edge-w" onPointerDown={startDrag('w')} />
          {(['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w'] as const).map((h) => (
            <div key={h} className={`crop-handle h-${h}`} onPointerDown={startDrag(h)} />
          ))}
        </div>
      </div>

      {/* 底部框选出图与排版控制条 */}
      <div className="panel explode-panel export-studio-panel">
        <div className="explode-head">
          <Crop size={16} />
          <b>{t('studio.title')}</b>
          <span className="badge subtle">
            {outputSize.width} × {outputSize.height}
          </span>
          <button
            type="button"
            className="toggle-chip"
            onClick={() => snapToProduct(preset)}
            title={t('studio.fitProductTip')}
          >
            <Scan size={13} />
            <span>{t('studio.fitProduct')}</span>
          </button>
          <div className="spacer" />
          <div className="studio-export-btns">
            <button
              type="button"
              className="btn ghost sm"
              disabled={busy !== null}
              onClick={() => void runAction('copy', () => copyExportSheetPng(buildRequest()))}
            >
              <ClipboardCopy size={13} />
              <span>{t('studio.copyPng')}</span>
            </button>
            <button
              type="button"
              className="btn primary sm"
              disabled={busy !== null}
              onClick={() => void runAction('png', () => saveExportSheetPng(buildRequest()))}
            >
              <ImageDown size={13} />
              <span>{t('studio.savePng')}</span>
            </button>
            <button
              type="button"
              className="btn sm"
              disabled={busy !== null}
              onClick={() => void runAction('pdf', () => saveExportSheetPdf(buildRequest()))}
            >
              <FileDown size={13} />
              <span>PDF</span>
            </button>
            <button
              type="button"
              className="btn sm"
              disabled={busy !== null}
              onClick={() => void runAction('print', () => printExportSheet(buildRequest()))}
            >
              <Printer size={13} />
              <span>{t('studio.print')}</span>
            </button>
          </div>
          <IconButton label={t('common.close')} onClick={() => setExportStudioOpen(false)} tipSide="none" className="sm">
            <X size={15} />
          </IconButton>
        </div>

        {/* 画幅比例 + 自定义像素 + 背景与清晰度 */}
        <div className="studio-row">
          <div className="studio-presets" role="group" aria-label={t('studio.ratio')}>
            {EXPORT_FRAME_PRESETS.map((p) => (
              <button
                key={p.id}
                type="button"
                className={cls('dim-mini-btn', preset === p.id && 'on')}
                onClick={() => selectPreset(p.id)}
              >
                {t(PRESET_LABEL_KEY[p.id])}
              </button>
            ))}
          </div>
          <div className="spacer" />
          <Segmented<ExportSheetBackground>
            size="sm"
            tipSide="top"
            value={background}
            onChange={setBackground}
            options={[
              { value: 'white', label: t('studio.bgWhite'), text: t('studio.bgWhite') },
              { value: 'transparent', label: t('studio.bgTransparent'), text: t('studio.bgTransparent') },
              { value: 'theme', label: t('studio.bgCanvas'), text: t('studio.bgCanvas') },
            ]}
          />
          <div className="dim-unit-group" role="group" aria-label={t('studio.clarity')}>
            {([1, 2, 3] as const).map((sc) => (
              <button
                key={sc}
                type="button"
                className={cls('dim-mini-btn', scale === sc && 'on')}
                onClick={() => setScale(sc)}
              >
                {sc}×
              </button>
            ))}
          </div>
        </div>

        {/* 自定义尺寸输入行 */}
        {preset === 'custom' && (
          <div className="studio-row studio-custom-row">
            <span className="dim-style-label">{t('studio.customSize')}</span>
            <input
              className="text-input studio-num-input"
              type="number"
              min={160}
              max={4096}
              value={customWidth}
              aria-label={t('studio.width')}
              onChange={(e) => applyCustomDimensions(Number(e.target.value), customHeight)}
            />
            <span className="muted">×</span>
            <input
              className="text-input studio-num-input"
              type="number"
              min={160}
              max={4096}
              value={customHeight}
              aria-label={t('studio.height')}
              onChange={(e) => applyCustomDimensions(customWidth, Number(e.target.value))}
            />
            <span className="muted">px</span>
            <IconButton
              label={t('studio.swapSize')}
              onClick={() => applyCustomDimensions(customHeight, customWidth)}
              tipSide="top"
              className="sm"
            >
              <ArrowLeftRight size={13} />
            </IconButton>
          </div>
        )}

        {/* 视图信息、标题/副标题、位置配置 */}
        <div className="studio-row studio-meta-row">
          <button
            type="button"
            className={cls('toggle-chip', showViewInfo && 'on')}
            aria-pressed={showViewInfo}
            onClick={() => setShowViewInfo((v) => !v)}
          >
            <span>{t('studio.showViewInfo')}</span>
          </button>
          <button
            type="button"
            className={cls('toggle-chip', showTitle && 'on')}
            aria-pressed={showTitle}
            onClick={() => setShowTitle((v) => !v)}
          >
            <span>{t('studio.showTitle')}</span>
          </button>
          <button
            type="button"
            className={cls('toggle-chip', showSpecSummary && 'on')}
            aria-pressed={showSpecSummary}
            onClick={() => setShowSpecSummary((v) => !v)}
          >
            <span>{t('studio.showSpec')}</span>
          </button>
          <Segmented<ExportHeaderPosition>
            size="sm"
            tipSide="top"
            value={headerPosition}
            onChange={setHeaderPosition}
            options={[
              { value: 'top', label: t('studio.posTop'), text: t('studio.posTop') },
              { value: 'bottom', label: t('studio.posBottom'), text: t('studio.posBottom') },
            ]}
          />
          {showViewInfo && (
            <input
              className="text-input studio-view-input"
              value={customViewText}
              placeholder={autoViewText}
              onChange={(e) => setCustomViewText(e.target.value)}
            />
          )}
        </div>

        {/* 主标题与副标题（发给客户的备注） */}
        {showTitle && (
          <div className="studio-row studio-text-row">
            <input
              className="text-input studio-title-input"
              value={title}
              placeholder={t('studio.titlePh')}
              onChange={(e) => setTitle(e.target.value)}
            />
            <input
              className="text-input studio-subtitle-input"
              value={subtitle}
              placeholder={t('studio.subtitlePh')}
              onChange={(e) => setSubtitle(e.target.value)}
            />
          </div>
        )}

        <div className="explode-hint">{t('studio.hint')}</div>
      </div>
    </>
  );
}
