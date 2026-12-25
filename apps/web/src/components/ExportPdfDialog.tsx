import {
  ArrowLeftRight,
  Bookmark,
  ChevronLeft,
  ChevronRight,
  FileDown,
  FileText,
  Frame,
  Grid2x2,
  ListChecks,
  Maximize2,
  Move,
  Rotate3d,
  Scan,
  SlidersHorizontal,
  Tag,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent, type WheelEvent as ReactWheelEvent } from 'react';
import type { LineArt, ProjectedTileAnchor, StandardView } from '@shibalens/core';
import {
  adjustPdfCamera,
  applyPdfBookmark,
  buildBomPdfPages,
  captureBomOverviewForPdf,
  captureLivePdfPreview,
  captureRasterForPdf,
  closeExportPdf,
  extractRawLineArtForPdf,
  fitPdfView,
  getCurrentViewKindForPdf,
  getPdfViewportSize,
  getViewPartLabelsForPdf,
  openExportPdf,
  setPdfLayout,
  setPdfProjection,
  setPdfStandardView,
  optimizeLineArtForPdf,
  saveBomPdfFromOptions,
  saveRasterImagePdf,
  saveVectorLineArtPdf,
  setPdfPrefs,
} from '../actions';
import type { RenderedBomPages } from '../export/bom';
import { lineArtToPreviewSvg, renderPartLabelsSvg } from '../export/pdf';
import {
  buildPdfFrameLayout,
  PDF_LINE_COLORS,
  PDF_PAPER_PRESETS,
  renderPdfFrameSvg,
  resolvePaperSize,
  type BomOverviewLabelMode,
  type PdfBomOptions,
  type PdfFrameConfig,
  type PdfFrameLabels,
  type PdfFrameStyle,
  type PdfLineConfig,
  type PdfLineWeightMode,
  type PdfOrientation,
  type PdfPageSpec,
  type PdfPaperSizeId,
  type PdfSimplifyLevel,
} from '../export/pdfTemplate';
import { formatDimensionValue } from '../format';
import type { MessageKey } from '../i18n';
import { useStore, useT } from '../store';
import { VIEW_LABEL } from './QuadViews';
import { cls, IconButton, Menu, MenuItem, Segmented } from './ui';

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

const LINE_WEIGHT_PRESETS = [
  { key: 'pdf.lineHairline' as MessageKey, value: 0.25 },
  { key: 'pdf.lineThin' as MessageKey, value: 0.5 },
  { key: 'pdf.lineStd' as MessageKey, value: 0.8 },
  { key: 'pdf.lineBold' as MessageKey, value: 1.4 },
] as const;

const MARGIN_PRESETS = [
  { key: 'pdf.marginTight' as MessageKey, value: 6 },
  { key: 'pdf.marginStd' as MessageKey, value: 10 },
  { key: 'pdf.marginWide' as MessageKey, value: 16 },
] as const;

const PT_TO_PX = 96 / 72;
const STD_VIEWS: StandardView[] = ['iso', 'front', 'back', 'left', 'right', 'top', 'bottom'];
const MIN_ZOOM = 0.25;
const MAX_ZOOM = 8.0;

function todayIsoDate(): string {
  const d = new Date();
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function clampPt(v: number): number {
  if (!Number.isFinite(v)) return 0.65;
  return Math.round(Math.min(4.0, Math.max(0.1, v)) * 100) / 100;
}

function clampMm(v: number, lo: number, hi: number): number {
  if (!Number.isFinite(v)) return lo;
  return Math.round(Math.min(hi, Math.max(lo, v)));
}

/** 交互式 PDF 实时预览与配置工作室（支持矢量线稿、高清图像与零件清单多页 PDF） */
export function ExportPdfDialog() {
  const t = useT();
  const mode = useStore((s) => s.exportPdfMode);
  const model = useStore((s) => s.model);
  const stats = useStore((s) => s.stats);
  const displayMode = useStore((s) => s.displayMode);
  const renderMode = useStore((s) => s.renderMode);
  const illustration = useStore((s) => s.illustration);
  const projection = useStore((s) => s.projection);
  const layout = useStore((s) => s.layout);
  const quadViews = useStore((s) => s.quadViews);
  const dimensionsVisible = useStore((s) => s.dimensionsVisible);
  const dimensions = useStore((s) => s.dimensions);
  const dimStyle = useStore((s) => s.dimensionStyle);
  const lang = useStore((s) => s.lang);
  const tile = useStore((s) => s.tile);
  const partsReport = useStore((s) => s.partsReport);
  const partsAnalyzing = useStore((s) => s.partsAnalyzing);
  const pdfPrefs = useStore((s) => s.pdfPrefs);
  const bookmarksMap = useStore((s) => s.bookmarks);
  const modelBookmarks = model ? (bookmarksMap[model.name] ?? []) : [];

  const open = mode !== null && !!model;
  const isBom = mode === 'bom';
  const quad = layout === 'quad' && !!model && !model.flat;
  const hasVisibleDims = dimensionsVisible && dimensions.some((d) => d.visible);

  // ── 视图内容类型（矢量线稿 / 当前画面图）
  const defaultContentMode = (): 'vector' | 'raster' => {
    if (!model) return 'vector';
    if (model.flat) return 'vector';
    return renderMode === 'raster' && (displayMode === 'illustration' || displayMode === 'hiddenLine') ? 'vector' : 'raster';
  };
  const [contentMode, setContentMode] = useState<'vector' | 'raster'>('vector');

  // ── 纸张规格（持久化纸张尺寸与边距，方向按 view/bom 给合理初始值）
  const [paperSize, setPaperSize] = useState<PdfPaperSizeId>(pdfPrefs.paperSize);
  const [orientation, setOrientation] = useState<PdfOrientation>(pdfPrefs.orientation);
  const [customWidthMm, setCustomWidthMm] = useState(pdfPrefs.customWidthMm);
  const [customHeightMm, setCustomHeightMm] = useState(pdfPrefs.customHeightMm);
  const [marginMm, setMarginMm] = useState(pdfPrefs.marginMm);

  // ── 线条样式
  const [weightMode, setWeightMode] = useState<PdfLineWeightMode>(pdfPrefs.weightMode);
  const [lineWidthPt, setLineWidthPt] = useState(pdfPrefs.lineWidthPt);
  const [silhouetteWidthPt, setSilhouetteWidthPt] = useState(pdfPrefs.silhouetteWidthPt);
  const [creaseWidthPt, setCreaseWidthPt] = useState(pdfPrefs.creaseWidthPt);
  const [lineColor, setLineColor] = useState(pdfPrefs.lineColor);
  const [simplify, setSimplify] = useState<PdfSimplifyLevel>(pdfPrefs.simplify);
  const [tangentEdges, setTangentEdges] = useState(illustration.tangentEdges);
  const [showDimensions, setShowDimensions] = useState(true);

  // ── BOM 选项
  const [includeOverview, setIncludeOverview] = useState(true);
  const [overviewLabelMode, setOverviewLabelMode] = useState<BomOverviewLabelMode>(pdfPrefs.bomOverviewLabelMode);
  const [showPartName, setShowPartName] = useState(pdfPrefs.bomShowPartName);
  const [showMaterial, setShowMaterial] = useState(pdfPrefs.bomShowMaterial);
  const [showThumbnails, setShowThumbnails] = useState(pdfPrefs.bomShowThumbnails);

  // ── 工程框架模板（可选）
  const [frameEnabled, setFrameEnabled] = useState(pdfPrefs.frameEnabled);
  const [frameStyle, setFrameStyle] = useState<PdfFrameStyle>(pdfPrefs.frameStyle);
  const [company, setCompany] = useState(pdfPrefs.company);
  const [productName, setProductName] = useState('');
  const [productInfo, setProductInfo] = useState('');
  const [version, setVersion] = useState('V1.0');
  const [drawingNo, setDrawingNo] = useState('');
  const [author, setAuthor] = useState(pdfPrefs.author);
  const [date, setDate] = useState(todayIsoDate);
  const [viewInfo, setViewInfo] = useState('');
  const [specDims, setSpecDims] = useState('');
  const [notes, setNotes] = useState('');

  // ── 捕获数据与预览缓存
  const [rawArt, setRawArt] = useState<LineArt | null>(null);
  const [raster, setRaster] = useState<{ blob: Blob; url: string; width: number; height: number } | null>(null);
  const [bomOverview, setBomOverview] = useState<{ blob: Blob | null; anchors: ProjectedTileAnchor[] }>({ blob: null, anchors: [] });
  const [bomRendered, setBomRendered] = useState<RenderedBomPages | null>(null);
  const [bomPageIndex, setBomPageIndex] = useState(0);
  const [loadingPreview, setLoadingPreview] = useState(false);
  const [exporting, setExporting] = useState(false);

  // ── 交互缩放与平移
  const stageRef = useRef<HTMLDivElement>(null);
  const bomCanvasHostRef = useRef<HTMLDivElement>(null);
  const [stageSize, setStageSize] = useState({ w: 800, h: 640 });
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [panning, setPanning] = useState(false);
  const [fitPending, setFitPending] = useState(true);
  const panDragRef = useRef<{ startX: number; startY: number; origX: number; origY: number } | null>(null);

  // ── 在预览里直接调视角：拖动时先显示低清快照，松开后重新生成精确预览
  const [stageMode, setStageMode] = useState<'camera' | 'paper'>('camera');
  const [camVersion, setCamVersion] = useState(0);
  const [camAdjusting, setCamAdjusting] = useState(false);
  const [liveShot, setLiveShot] = useState<{ url: string; width: number; height: number } | null>(null);
  const liveBusyRef = useRef(false);
  const livePendingRef = useRef(false);
  const settleTimerRef = useRef(0);
  const lastAutoViewRef = useRef('');
  const cameraActive = !isBom && stageMode === 'camera';
  const currentViewKind = useMemo(() => (open ? getCurrentViewKindForPdf() : 'iso'), [open, camVersion, layout]);

  const autoViewText = useMemo(() => {
    if (isBom) return t('bom.title');
    if (quad) return [...quadViews.map((v) => t(VIEW_LABEL[v])), t('quad.iso')].join(' · ');
    const vk = getCurrentViewKindForPdf();
    const base = t(VIEW_NAME_KEY[vk]);
    const proj = t(projection === 'orthographic' ? 'view.orthographic' : 'view.perspective');
    return `${base} · ${proj}`;
  }, [isBom, quad, quadViews, projection, t, open, camVersion]);

  // 视角变了：图框里的「视图」栏如果还是自动填的内容，就跟着更新
  useEffect(() => {
    if (!open) return;
    setViewInfo((cur) => (cur === lastAutoViewRef.current || !cur.trim() ? autoViewText : cur));
    lastAutoViewRef.current = autoViewText;
  }, [autoViewText, open]);

  const autoSpecText = useMemo(() => {
    if (!stats || !model) return '';
    const vals = stats.size.map((v) => formatDimensionValue(v, model.unit, { ...dimStyle, showUnit: false }, lang));
    const unitSample = formatDimensionValue(stats.size[0] || 1, model.unit, { ...dimStyle, showUnit: true }, lang);
    const unitPart = unitSample.includes(' ') ? unitSample.slice(unitSample.lastIndexOf(' ')) : '';
    return `${vals.join(' × ')}${unitPart}`;
  }, [stats, model, dimStyle, lang]);

  // ── 打开工作室时初始化上下文与偏好
  useEffect(() => {
    if (!open || !model) {
      setRawArt(null);
      setBomRendered(null);
      setBomOverview({ blob: null, anchors: [] });
      setRaster((prev) => {
        if (prev) URL.revokeObjectURL(prev.url);
        return null;
      });
      return;
    }
    const nextContent = defaultContentMode();
    setContentMode(nextContent);
    setPaperSize(pdfPrefs.paperSize);
    setOrientation(isBom ? 'portrait' : pdfPrefs.orientation);
    setCustomWidthMm(pdfPrefs.customWidthMm);
    setCustomHeightMm(pdfPrefs.customHeightMm);
    setMarginMm(pdfPrefs.marginMm);
    setWeightMode(pdfPrefs.weightMode);
    setLineWidthPt(pdfPrefs.lineWidthPt);
    setSilhouetteWidthPt(pdfPrefs.silhouetteWidthPt);
    setCreaseWidthPt(pdfPrefs.creaseWidthPt);
    setLineColor(pdfPrefs.lineColor);
    setSimplify(pdfPrefs.simplify);
    setTangentEdges(illustration.tangentEdges);
    setShowDimensions(hasVisibleDims);
    setIncludeOverview(tile > 0.5);
    setOverviewLabelMode(pdfPrefs.bomOverviewLabelMode);
    setShowPartName(pdfPrefs.bomShowPartName);
    setShowMaterial(pdfPrefs.bomShowMaterial);
    setShowThumbnails(pdfPrefs.bomShowThumbnails);
    setFrameEnabled(pdfPrefs.frameEnabled);
    setFrameStyle(pdfPrefs.frameStyle);
    setCompany(pdfPrefs.company);
    setAuthor(pdfPrefs.author);
    setProductName(model.name);
    setDate(todayIsoDate());
    setViewInfo(autoViewText);
    lastAutoViewRef.current = autoViewText;
    setSpecDims(autoSpecText);
    setStageMode(isBom ? 'paper' : 'camera');
    setCamAdjusting(false);
    setBomPageIndex(0);
    setFitPending(true);
    setPan({ x: 0, y: 0 });
  }, [open, mode, model?.name]);

  // ── 组合配置对象（先于预览提取 effect 计算目标纸张宽高比）
  const pageSpec: PdfPageSpec = useMemo(
    () => ({
      paperSize,
      orientation,
      customWidthMm,
      customHeightMm,
      marginMm,
    }),
    [paperSize, orientation, customWidthMm, customHeightMm, marginMm],
  );

  const lineConfig: PdfLineConfig = useMemo(
    () => ({
      weightMode,
      lineWidthPt,
      silhouetteWidthPt,
      creaseWidthPt,
      tangentEdges,
      tangentWidthRatio: 0.55,
      tangentOpacity: 0.45,
      color: lineColor,
      simplify,
      showDimensions: showDimensions && hasVisibleDims,
    }),
    [weightMode, lineWidthPt, silhouetteWidthPt, creaseWidthPt, tangentEdges, lineColor, simplify, showDimensions, hasVisibleDims],
  );

  const frameConfig: PdfFrameConfig = useMemo(
    () => ({
      enabled: frameEnabled,
      style: frameStyle,
      company,
      productName,
      productInfo,
      version,
      drawingNo,
      author,
      date,
      viewInfo,
      dimensions: specDims,
      notes,
    }),
    [frameEnabled, frameStyle, company, productName, productInfo, version, drawingNo, author, date, viewInfo, specDims, notes],
  );

  const frameLabels: PdfFrameLabels = useMemo(
    () => ({
      company: t('pdf.fieldCompany'),
      product: t('pdf.fieldProduct'),
      info: t('pdf.fieldInfo'),
      version: t('pdf.fieldVersion'),
      drawingNo: t('pdf.fieldDrawingNo'),
      author: t('pdf.fieldAuthor'),
      date: t('pdf.fieldDate'),
      view: t('pdf.fieldView'),
      spec: t('pdf.fieldSpec'),
      notes: t('pdf.fieldNotes'),
      page: t('pdf.fieldPage'),
    }),
    [t],
  );

  const bomOptions: PdfBomOptions = useMemo(
    () => ({
      includeOverview: includeOverview && !!bomOverview.blob,
      overviewLabelMode,
      showPartName,
      showMaterial,
      showThumbnails,
    }),
    [includeOverview, bomOverview.blob, overviewLabelMode, showPartName, showMaterial, showThumbnails],
  );

  // ── 纸张物理尺寸与内容区目标宽高比（与 rawArt 解耦，避免循环更新）
  const basePaperAspect = useMemo(() => {
    if (isBom) return 0.707;
    const vp = open ? getPdfViewportSize() : { width: 1414, height: 1000 };
    return vp.width / Math.max(1, vp.height);
  }, [isBom, open]);

  const resolvedPage = useMemo(() => resolvePaperSize(pageSpec, basePaperAspect), [pageSpec, basePaperAspect]);

  const pdfContentAspect = useMemo(() => {
    const fl = buildPdfFrameLayout(resolvedPage.pw, resolvedPage.ph, resolvedPage.marginPt, frameConfig, frameLabels, '1 / 1');
    return Math.round((fl.contentRect.w / Math.max(1, fl.contentRect.h)) * 1000) / 1000;
  }, [resolvedPage, frameConfig, frameLabels]);

  // ── 视图模式：按需提取原始矢量线稿或截取高清图（按纸张内容区宽高比提取，绝不裁切视口边缘）
  const activeAspect = quad ? undefined : pdfContentAspect;
  useEffect(() => {
    if (!open || isBom) return;
    let cancelled = false;
    if (contentMode === 'vector') {
      if (rawArt) return;
      setLoadingPreview(true);
      const id = requestAnimationFrame(() => {
        if (cancelled) return;
        try {
          const art = extractRawLineArtForPdf(activeAspect);
          if (!cancelled) setRawArt(art);
        } finally {
          if (!cancelled) setLoadingPreview(false);
        }
      });
      return () => {
        cancelled = true;
        cancelAnimationFrame(id);
      };
    } else {
      if (raster) return;
      setLoadingPreview(true);
      void captureRasterForPdf(activeAspect)
        .then((res) => {
          if (cancelled || !res) return;
          const url = URL.createObjectURL(res.blob);
          setRaster({ ...res, url });
        })
        .finally(() => {
          if (!cancelled) setLoadingPreview(false);
        });
      return () => {
        cancelled = true;
      };
    }
  }, [open, isBom, contentMode, rawArt, raster, activeAspect]);

  // 纸张尺寸/方向/图框变化引起内容区宽高比变化时，按新比例重提取，避免画面被裁切或留白不均
  const prevAspectRef = useRef<number | undefined>(undefined);
  useEffect(() => {
    if (!open || isBom) {
      prevAspectRef.current = undefined;
      return;
    }
    if (prevAspectRef.current !== undefined && Math.abs((prevAspectRef.current ?? 0) - (activeAspect ?? 0)) > 0.015) {
      setRawArt(null);
      setRaster((prev) => {
        if (prev) URL.revokeObjectURL(prev.url);
        return null;
      });
    }
    prevAspectRef.current = activeAspect;
  }, [open, isBom, activeAspect]);

  // ── BOM 模式：打开时一次性截取平铺总览图与零件锚点
  useEffect(() => {
    if (!open || !isBom) return;
    let cancelled = false;
    setLoadingPreview(true);
    void captureBomOverviewForPdf(pdfContentAspect)
      .then((res) => {
        if (!cancelled) setBomOverview(res);
      })
      .finally(() => {
        if (!cancelled) setLoadingPreview(false);
      });
    return () => {
      cancelled = true;
    };
  }, [open, isBom, pdfContentAspect]);

  // ── 监听预览舞台尺寸变化
  useEffect(() => {
    if (!open) return;
    const el = stageRef.current;
    if (!el) return;
    const update = () => setStageSize({ w: Math.max(200, el.clientWidth), h: Math.max(200, el.clientHeight) });
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, [open]);

  /** 立即刷新矢量/高清预览（供点击标准视图、投影、四视图、书签等离散操作 0ms 响应） */
  const refreshPreviewNow = useCallback((waitLayoutFrames = false) => {
    window.clearTimeout(settleTimerRef.current);
    setCamAdjusting(false);
    const trigger = () => {
      setCamVersion((v) => v + 1);
      setRawArt(null);
      setRaster((prev) => {
        if (prev) URL.revokeObjectURL(prev.url);
        return null;
      });
    };
    if (waitLayoutFrames) {
      requestAnimationFrame(() => requestAnimationFrame(trigger));
    } else {
      trigger();
    }
  }, []);

  /** 快速切换到指定标准视图（四视图模式下自动切回单视图，按纸张比例居中适应并立即刷新预览） */
  const switchStandardView = useCallback(
    (v: StandardView) => {
      const wasQuad = layout === 'quad';
      if (wasQuad) setPdfLayout('single');
      setPdfStandardView(v, pdfContentAspect);
      refreshPreviewNow(wasQuad);
    },
    [layout, pdfContentAspect, refreshPreviewNow],
  );

  const togglePdfQuad = useCallback(() => {
    if (!model || model.flat) return;
    setPdfLayout(layout === 'quad' ? 'single' : 'quad');
    refreshPreviewNow(true);
  }, [model, layout, refreshPreviewNow]);

  // ── 快捷键：Esc 关闭；视图 PDF 下支持 1~7 切标准视图、P 切投影、Q 切四视图、F 居中适应
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        closeExportPdf();
        return;
      }
      if (isBom || !model || model.flat) return;
      const el = e.target as HTMLElement | null;
      if (el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT' || el.isContentEditable)) return;
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      const idx = Number(e.key) - 1;
      if (e.key >= '1' && e.key <= '7' && STD_VIEWS[idx]) {
        e.preventDefault();
        switchStandardView(STD_VIEWS[idx]);
        return;
      }
      const k = e.key.toLowerCase();
      if (k === 'p') {
        e.preventDefault();
        setPdfProjection(projection === 'perspective' ? 'orthographic' : 'perspective');
        refreshPreviewNow();
      } else if (k === 'q') {
        e.preventDefault();
        togglePdfQuad();
      } else if (k === 'f') {
        e.preventDefault();
        fitPdfView(activeAspect);
        refreshPreviewNow();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, isBom, model, projection, activeAspect, switchStandardView, refreshPreviewNow, togglePdfQuad]);

  // ── 平铺视图下叠加在视图 PDF 里的零件标注（编号 / 名称 / 尺寸 / 数量）
  const viewPartLabels = useMemo(() => {
    if (!open || isBom || !model || model.flat || tile <= 0.5 || !partsReport) return [];
    return getViewPartLabelsForPdf(overviewLabelMode, quad ? undefined : pdfContentAspect);
  }, [open, isBom, model, tile, partsReport, overviewLabelMode, quad, pdfContentAspect, camVersion, rawArt, raster]);

  // ── 矢量线稿优化（仅当原始线稿、线宽或清理模式变动时重新计算）
  const optimizedArt = useMemo(() => {
    if (isBom || contentMode !== 'vector' || !rawArt) return null;
    return optimizeLineArtForPdf(rawArt, lineConfig);
  }, [isBom, contentMode, rawArt, lineConfig.simplify, lineConfig.weightMode, lineConfig.lineWidthPt, lineConfig.silhouetteWidthPt, lineConfig.tangentWidthRatio]);

  // ── 矢量视图实时 SVG 预览（1:1 对应最终导出 PDF）
  const vectorPreview = useMemo(() => {
    if (isBom || contentMode !== 'vector' || !optimizedArt) return null;
    return lineArtToPreviewSvg(optimizedArt, lineConfig.lineWidthPt, {
      page: pageSpec,
      line: lineConfig,
      frame: frameConfig,
      frameLabels,
      showDimensions: lineConfig.showDimensions,
      partLabels: viewPartLabels,
    });
  }, [isBom, contentMode, optimizedArt, lineConfig, pageSpec, frameConfig, frameLabels, viewPartLabels]);

  // ── 栅格视图实时 SVG 预览（白纸 + 图片 + 1:1 矢量图框 + 可选零件标注）
  const buildImageSheetSvg = useCallback(
    (url: string, imgW: number, imgH: number, withPartLabels = true) => {
      const { pw, ph, marginPt } = resolvedPage;
      const frameLayout = buildPdfFrameLayout(pw, ph, marginPt, frameConfig, frameLabels, '1 / 1');
      const rect = frameLayout.contentRect;
      const scale = Math.min(rect.w / Math.max(1, imgW), rect.h / Math.max(1, imgH));
      const w = imgW * scale;
      const h = imgH * scale;
      const ox = rect.x + (rect.w - w) * 0.5;
      const oy = rect.y + (rect.h - h) * 0.5;
      const frameSvg = renderPdfFrameSvg(frameLayout);
      const labelSvg = withPartLabels && viewPartLabels.length ? renderPartLabelsSvg(viewPartLabels, ox, oy, w, h, rect) : '';
      return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${pw.toFixed(2)} ${ph.toFixed(2)}" width="${pw.toFixed(2)}" height="${ph.toFixed(2)}">
  <rect x="0" y="0" width="${pw.toFixed(2)}" height="${ph.toFixed(2)}" fill="#ffffff"/>
  <image href="${url}" x="${ox.toFixed(2)}" y="${oy.toFixed(2)}" width="${w.toFixed(2)}" height="${h.toFixed(2)}" preserveAspectRatio="none"/>
  ${frameSvg}
  ${labelSvg}
</svg>`;
    },
    [resolvedPage, frameConfig, frameLabels, viewPartLabels],
  );

  const rasterPreviewSvg = useMemo(() => {
    if (isBom || contentMode !== 'raster' || !raster) return null;
    return buildImageSheetSvg(raster.url, raster.width, raster.height, true);
  }, [isBom, contentMode, raster, buildImageSheetSvg]);

  const liveSheetSvg = useMemo(() => {
    if (isBom || !liveShot) return null;
    return buildImageSheetSvg(liveShot.url, liveShot.width, liveShot.height, false);
  }, [isBom, liveShot, buildImageSheetSvg]);

  // ── 调视角：拍低清快照（节流，同一时间只有一张在生成）
  const requestLiveShot = useCallback(() => {
    if (liveBusyRef.current) {
      livePendingRef.current = true;
      return;
    }
    liveBusyRef.current = true;
    void captureLivePdfPreview(activeAspect)
      .then((res) => {
        if (!res) return;
        const url = URL.createObjectURL(res.blob);
        setLiveShot((prev) => {
          if (prev) URL.revokeObjectURL(prev.url);
          return { url, width: res.width, height: res.height };
        });
      })
      .finally(() => {
        liveBusyRef.current = false;
        if (livePendingRef.current) {
          livePendingRef.current = false;
          requestAnimationFrame(() => requestLiveShot());
        }
      });
  }, [activeAspect]);

  /** 相机变了：立刻显示快照，停手 320ms 后重新提取矢量线稿 / 高清图 */
  const onCameraChanged = useCallback(() => {
    setCamAdjusting(true);
    requestLiveShot();
    window.clearTimeout(settleTimerRef.current);
    settleTimerRef.current = window.setTimeout(() => {
      setCamAdjusting(false);
      setCamVersion((v) => v + 1);
      setRawArt(null);
      setRaster((prev) => {
        if (prev) URL.revokeObjectURL(prev.url);
        return null;
      });
    }, 320);
  }, [requestLiveShot]);

  // 精确预览生成好以后去掉快照
  useEffect(() => {
    if (camAdjusting || loadingPreview || !liveShot) return;
    const ready = contentMode === 'vector' ? !!rawArt : !!raster;
    if (!ready) return;
    setLiveShot((prev) => {
      if (prev) URL.revokeObjectURL(prev.url);
      return null;
    });
  }, [camAdjusting, loadingPreview, liveShot, contentMode, rawArt, raster]);

  // 关闭时清理
  useEffect(() => {
    if (open) return;
    window.clearTimeout(settleTimerRef.current);
    setLiveShot((prev) => {
      if (prev) URL.revokeObjectURL(prev.url);
      return null;
    });
  }, [open]);

  /** 纸面上 1 个屏幕像素对应多少个视口像素（平移模型时让模型跟手） */
  const viewportPxPerScreenPx = useCallback(() => {
    const vp = getPdfViewportSize();
    const { pw, ph, marginPt } = resolvedPage;
    const rect = buildPdfFrameLayout(pw, ph, marginPt, frameConfig, frameLabels, '1 / 1').contentRect;
    const s = Math.min(rect.w / Math.max(1, vp.width), rect.h / Math.max(1, vp.height)) * PT_TO_PX * zoom;
    return s > 1e-6 ? 1 / s : 1;
  }, [resolvedPage, frameConfig, frameLabels, zoom]);

  // ── BOM 多页实时渲染（防抖 90ms，防竞态）
  const bomRenderSeq = useRef(0);
  useEffect(() => {
    if (!open || !isBom || !partsReport) return;
    const seq = ++bomRenderSeq.current;
    const timer = window.setTimeout(() => {
      void buildBomPdfPages({
        title: productName,
        overview: bomOverview.blob,
        overviewAnchors: bomOverview.anchors,
        page: pageSpec,
        frame: frameConfig,
        frameLabels,
        bom: bomOptions,
        renderScale: 1.75,
      }).then((res) => {
        if (seq !== bomRenderSeq.current || !res) return;
        setBomRendered(res);
        setBomPageIndex((prev) => Math.min(prev, Math.max(0, res.pages.length - 1)));
      });
    }, 90);
    return () => window.clearTimeout(timer);
  }, [open, isBom, partsReport, productName, bomOverview, pageSpec, frameConfig, frameLabels, bomOptions]);

  // ── 把当前 BOM 页 Canvas 挂载到纸张预览容器
  useEffect(() => {
    const host = bomCanvasHostRef.current;
    if (!host || !isBom) return;
    host.innerHTML = '';
    const page = bomRendered?.pages[bomPageIndex];
    if (!page) return;
    page.canvas.className = 'pdf-page-canvas';
    host.appendChild(page.canvas);
  }, [isBom, bomRendered, bomPageIndex]);

  // ── 自动适应页面缩放计算（给顶部视角条与底部提示栏留足空间，保证整张纸完全可见不被遮挡）
  const fitZoom = useMemo(() => {
    const pageCssW = resolvedPage.pw * PT_TO_PX;
    const pageCssH = resolvedPage.ph * PT_TO_PX;
    const availW = Math.max(120, stageSize.w - 64);
    const availH = Math.max(120, stageSize.h - (isBom ? 96 : 144));
    return Math.max(MIN_ZOOM, Math.min(1.5, Math.min(availW / pageCssW, availH / pageCssH)));
  }, [resolvedPage.pw, resolvedPage.ph, stageSize.w, stageSize.h, isBom]);

  const resetToFit = useCallback(() => {
    setZoom(fitZoom);
    setPan({ x: 0, y: 0 });
  }, [fitZoom]);

  useEffect(() => {
    if (!open || !fitPending) return;
    setZoom(fitZoom);
    setPan({ x: 0, y: 0 });
    setFitPending(false);
  }, [open, fitPending, fitZoom]);

  // 纸张尺寸或方向变化时重新自动适应舞台
  useEffect(() => {
    if (!open) return;
    setZoom(fitZoom);
    setPan({ x: 0, y: 0 });
  }, [resolvedPage.pw, resolvedPage.ph]);

  const stepZoom = (factor: number) => {
    setZoom((z) => Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, Math.round(z * factor * 100) / 100)));
  };

  const handleStageWheel = (e: ReactWheelEvent<HTMLDivElement>) => {
    e.preventDefault();
    if (cameraActive) {
      adjustPdfCamera({ dolly: e.deltaY < 0 ? 1.12 : 1 / 1.12 });
      onCameraChanged();
      return;
    }
    const factor = e.deltaY < 0 ? 1.15 : 1 / 1.15;
    setZoom((z) => Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, z * factor)));
  };

  const handleStagePointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if ((e.target as HTMLElement).closest('button, input, .pdf-view-toolbar, .pdf-page-pills')) return;
    if (cameraActive) {
      if (e.button !== 0 && e.button !== 1 && e.button !== 2) return;
      e.preventDefault();
      const panMode = e.button !== 0 || e.shiftKey || !!model?.flat;
      const scale = viewportPxPerScreenPx();
      let lastX = e.clientX;
      let lastY = e.clientY;
      setPanning(true);
      const onMove = (ev: PointerEvent) => {
        const dx = ev.clientX - lastX;
        const dy = ev.clientY - lastY;
        lastX = ev.clientX;
        lastY = ev.clientY;
        if (!dx && !dy) return;
        if (panMode) {
          adjustPdfCamera({ truck: [-dx * scale, -dy * scale] });
        } else {
          const h = Math.max(200, stageSize.h);
          adjustPdfCamera({ rotate: [(-2 * Math.PI * dx) / h, (-2 * Math.PI * dy) / h] });
        }
        onCameraChanged();
      };
      const onUp = () => {
        setPanning(false);
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', onUp);
        window.removeEventListener('pointercancel', onUp);
      };
      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', onUp);
      window.addEventListener('pointercancel', onUp);
      return;
    }
    if (e.button !== 0) return;
    e.preventDefault();
    setPanning(true);
    panDragRef.current = { startX: e.clientX, startY: e.clientY, origX: pan.x, origY: pan.y };
    const onMove = (ev: PointerEvent) => {
      const drag = panDragRef.current;
      if (!drag) return;
      setPan({ x: drag.origX + (ev.clientX - drag.startX), y: drag.origY + (ev.clientY - drag.startY) });
    };
    const onUp = () => {
      panDragRef.current = null;
      setPanning(false);
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
  };

  // ── 持久化偏好辅助
  const updatePaperSize = (id: PdfPaperSizeId) => {
    setPaperSize(id);
    setPdfPrefs({ paperSize: id });
  };
  const updateOrientation = (o: PdfOrientation) => {
    setOrientation(o);
    if (!isBom) setPdfPrefs({ orientation: o });
  };
  const updateCustomMm = (w: number, h: number) => {
    const nw = clampMm(w, 50, 2000);
    const nh = clampMm(h, 50, 2000);
    setCustomWidthMm(nw);
    setCustomHeightMm(nh);
    setPaperSize('custom');
    setPdfPrefs({ paperSize: 'custom', customWidthMm: nw, customHeightMm: nh });
  };
  const updateMarginMm = (m: number) => {
    const nm = clampMm(m, 0, 40);
    setMarginMm(nm);
    setPdfPrefs({ marginMm: nm });
  };
  const updateWeightMode = (m: PdfLineWeightMode) => {
    setWeightMode(m);
    setPdfPrefs({ weightMode: m });
  };
  const updateLineWidth = (v: number) => {
    const nv = clampPt(v);
    setLineWidthPt(nv);
    setPdfPrefs({ lineWidthPt: nv });
  };
  const updateSilhouetteWidth = (v: number) => {
    const nv = clampPt(v);
    setSilhouetteWidthPt(nv);
    setPdfPrefs({ silhouetteWidthPt: nv });
  };
  const updateCreaseWidth = (v: number) => {
    const nv = clampPt(v);
    setCreaseWidthPt(nv);
    setPdfPrefs({ creaseWidthPt: nv });
  };
  const updateLineColor = (hex: string) => {
    setLineColor(hex);
    setPdfPrefs({ lineColor: hex });
  };
  const updateSimplify = (s: PdfSimplifyLevel) => {
    setSimplify(s);
    setPdfPrefs({ simplify: s });
  };
  const updateFrameEnabled = (on: boolean) => {
    setFrameEnabled(on);
    setPdfPrefs({ frameEnabled: on });
  };
  const updateFrameStyle = (st: PdfFrameStyle) => {
    setFrameStyle(st);
    setPdfPrefs({ frameStyle: st });
  };
  const updateCompany = (v: string) => {
    setCompany(v);
    setPdfPrefs({ company: v });
  };
  const updateAuthor = (v: string) => {
    setAuthor(v);
    setPdfPrefs({ author: v });
  };
  const updateBomLabelMode = (m: BomOverviewLabelMode) => {
    setOverviewLabelMode(m);
    setPdfPrefs({ bomOverviewLabelMode: m });
  };
  const updateBomShowPartName = (on: boolean) => {
    setShowPartName(on);
    setPdfPrefs({ bomShowPartName: on });
  };
  const updateBomShowMaterial = (on: boolean) => {
    setShowMaterial(on);
    setPdfPrefs({ bomShowMaterial: on });
  };
  const updateBomShowThumbs = (on: boolean) => {
    setShowThumbnails(on);
    setPdfPrefs({ bomShowThumbnails: on });
  };

  // ── 最终导出 PDF
  const handleExport = async () => {
    if (!model || exporting) return;
    setExporting(true);
    try {
      const fileBase = productName.trim() || model.name;
      if (isBom) {
        await saveBomPdfFromOptions(
          {
            title: productName,
            overview: bomOverview.blob,
            overviewAnchors: bomOverview.anchors,
            page: pageSpec,
            frame: frameConfig,
            frameLabels,
            bom: bomOptions,
          },
          fileBase,
        );
      } else if (contentMode === 'vector') {
        if (!optimizedArt) return;
        await saveVectorLineArtPdf(optimizedArt, lineConfig.lineWidthPt, fileBase, {
          page: pageSpec,
          line: lineConfig,
          frame: frameConfig,
          frameLabels,
          showDimensions: lineConfig.showDimensions,
          partLabels: viewPartLabels,
        });
      } else {
        if (!raster) return;
        await saveRasterImagePdf(raster.blob, fileBase, {
          page: pageSpec,
          frame: frameConfig,
          frameLabels,
          partLabels: viewPartLabels,
        });
      }
      closeExportPdf();
    } finally {
      setExporting(false);
    }
  };

  if (!open || !model) return null;

  const pageCssW = resolvedPage.pw * PT_TO_PX;
  const pageCssH = resolvedPage.ph * PT_TO_PX;
  const totalBomPages = bomRendered?.pages.length ?? 1;
  const paperSummary = `${paperSize === 'custom' ? t('pdf.paperCustom') : paperSize} ${t(resolvedPage.orientation === 'landscape' ? 'pdf.orientLandscape' : 'pdf.orientPortrait')} · ${Math.round(resolvedPage.widthMm)} × ${Math.round(resolvedPage.heightMm)} mm`;
  const badgeLabel = isBom ? t('pdf.badgeBom') : contentMode === 'vector' ? t('pdf.badgeVector') : t('pdf.badgeRaster');

  return (
    <div className="pdf-studio-overlay" role="dialog" aria-modal="true" aria-label={t(isBom ? 'pdf.titleBom' : 'pdf.titleView')}>
      {/* 顶栏 */}
      <div className="pdf-studio-bar">
        <div className="pdf-bar-left">
          <IconButton label={t('common.close')} onClick={closeExportPdf} tipSide="bottom" className="sm">
            <X size={16} />
          </IconButton>
          <FileText size={16} className="pdf-bar-icon" />
          <b>{t(isBom ? 'pdf.titleBom' : 'pdf.titleView')}</b>
          {!model.flat && (
            <Segmented<'view' | 'bom'>
              size="sm"
              value={isBom ? 'bom' : 'view'}
              onChange={(m) => openExportPdf(m)}
              options={[
                { value: 'view', label: t('pdf.tabView'), text: t('pdf.tabView') },
                { value: 'bom', label: t('pdf.tabBom'), text: t('pdf.tabBom') },
              ]}
            />
          )}
          <span className="badge hide-narrow">{badgeLabel}</span>
          <span className="badge subtle hide-narrow">{paperSummary}</span>
        </div>

        <div className="pdf-bar-center">
          <div className="pdf-zoom-group">
            <IconButton label={t('pdf.zoomOut')} onClick={() => stepZoom(1 / 1.25)} tipSide="bottom" className="sm">
              <ZoomOut size={15} />
            </IconButton>
            <button type="button" className="pdf-zoom-readout" onClick={resetToFit} title={t('pdf.zoomFit')}>
              {Math.round(zoom * 100)}%
            </button>
            <IconButton label={t('pdf.zoomIn')} onClick={() => stepZoom(1.25)} tipSide="bottom" className="sm">
              <ZoomIn size={15} />
            </IconButton>
            <button type="button" className="dim-mini-btn" onClick={resetToFit} title={t('pdf.zoomFit')}>
              <Maximize2 size={12} />
            </button>
            {!isBom && contentMode === 'vector' && (
              <>
                <button type="button" className={cls('dim-mini-btn', Math.abs(zoom - 1) < 0.05 && 'on')} onClick={() => setZoom(1)}>
                  100%
                </button>
                <button type="button" className={cls('dim-mini-btn', Math.abs(zoom - 3) < 0.15 && 'on')} onClick={() => setZoom(3)}>
                  300%
                </button>
              </>
            )}
          </div>

          {isBom && totalBomPages > 1 && (
            <div className="pdf-pager">
              <IconButton
                label="Prev"
                disabled={bomPageIndex <= 0}
                onClick={() => setBomPageIndex((p) => Math.max(0, p - 1))}
                tipSide="none"
                className="sm"
              >
                <ChevronLeft size={15} />
              </IconButton>
              <span>{t('pdf.pageOf', { page: bomPageIndex + 1, total: totalBomPages })}</span>
              <IconButton
                label="Next"
                disabled={bomPageIndex >= totalBomPages - 1}
                onClick={() => setBomPageIndex((p) => Math.min(totalBomPages - 1, p + 1))}
                tipSide="none"
                className="sm"
              >
                <ChevronRight size={15} />
              </IconButton>
            </div>
          )}
        </div>

        <div className="pdf-bar-right">
          <button
            type="button"
            className="btn primary sm"
            disabled={exporting || loadingPreview || camAdjusting || (isBom && !partsReport) || (!isBom && contentMode === 'vector' && !optimizedArt) || (!isBom && contentMode === 'raster' && !raster)}
            onClick={() => void handleExport()}
          >
            <FileDown size={14} />
            <span>{exporting ? t('pdf.exporting') : t('pdf.exportBtn')}</span>
          </button>
        </div>
      </div>

      {/* 主区域：左侧可缩放纸张预览 + 右侧参数控制面板 */}
      <div className="pdf-studio-body">
        <div
          ref={stageRef}
          className={cls('pdf-preview-stage', panning && 'is-panning', cameraActive && 'is-camera')}
          onWheel={handleStageWheel}
          onPointerDown={handleStagePointerDown}
          onDoubleClick={(e) => {
            if ((e.target as HTMLElement).closest('.pdf-view-toolbar')) return;
            if (cameraActive) {
              fitPdfView(activeAspect);
              refreshPreviewNow();
            } else resetToFit();
          }}
        >
          {(loadingPreview && !liveSheetSvg) || (isBom && !partsReport) ? (
            <div className="pdf-stage-loading">
              <div className="spinner" />
              <span>{isBom && partsAnalyzing !== null ? t('parts.analyzing') : t('pdf.preparing')}</span>
            </div>
          ) : (
            <div
              className="pdf-sheet-transform"
              style={{
                transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom})`,
              }}
            >
              <div className="pdf-paper-sheet" style={{ width: pageCssW, height: pageCssH }}>
                {isBom ? (
                  <div ref={bomCanvasHostRef} className="pdf-bom-canvas-host" />
                ) : liveSheetSvg ? (
                  <div className="pdf-svg-host" dangerouslySetInnerHTML={{ __html: liveSheetSvg }} />
                ) : contentMode === 'vector' && vectorPreview ? (
                  <div className="pdf-svg-host" dangerouslySetInnerHTML={{ __html: vectorPreview.svg }} />
                ) : contentMode === 'raster' && rasterPreviewSvg ? (
                  <div className="pdf-svg-host" dangerouslySetInnerHTML={{ __html: rasterPreviewSvg }} />
                ) : null}
              </div>
            </div>
          )}

          {!isBom && (
            <div className="pdf-view-toolbar" onPointerDown={(e) => e.stopPropagation()} onDoubleClick={(e) => e.stopPropagation()}>
              <Segmented<'camera' | 'paper'>
                size="sm"
                value={stageMode}
                onChange={setStageMode}
                options={[
                  { value: 'camera', label: t('pdf.stageCamera'), icon: <Rotate3d size={13} />, text: t('pdf.stageCamera') },
                  { value: 'paper', label: t('pdf.stagePaper'), icon: <Move size={13} />, text: t('pdf.stagePaper') },
                ]}
              />
              {!model.flat && (
                <>
                  <span className="pdf-tb-divider" />
                  {STD_VIEWS.map((v, i) => (
                    <button
                      key={v}
                      type="button"
                      className={cls('dim-mini-btn', !quad && currentViewKind === v && 'on')}
                      title={`${t(`view.${v}` as MessageKey)} (${i + 1})`}
                      onClick={() => switchStandardView(v)}
                    >
                      {t(`view.${v}` as MessageKey)}
                    </button>
                  ))}
                  <span className="pdf-tb-divider" />
                  <button
                    type="button"
                    className={cls('dim-mini-btn', quad && 'on')}
                    title={t('toolbar.quad')}
                    onClick={togglePdfQuad}
                  >
                    <Grid2x2 size={12} />
                    <span>{t('shortcut.quad')}</span>
                  </button>
                  <span className="pdf-tb-divider" />
                  <button
                    type="button"
                    className={cls('dim-mini-btn', projection === 'perspective' && 'on')}
                    title={`${t('view.perspective')} (P)`}
                    onClick={() => {
                      setPdfProjection('perspective');
                      refreshPreviewNow();
                    }}
                  >
                    {t('view.perspective')}
                  </button>
                  <button
                    type="button"
                    className={cls('dim-mini-btn', projection === 'orthographic' && 'on')}
                    title={`${t('view.orthographic')} (P)`}
                    onClick={() => {
                      setPdfProjection('orthographic');
                      refreshPreviewNow();
                    }}
                  >
                    {t('view.orthographic')}
                  </button>
                  {modelBookmarks.length > 0 && (
                    <>
                      <span className="pdf-tb-divider" />
                      <Menu
                        align="end"
                        trigger={({ open: menuOpen, toggle }) => (
                          <button type="button" className={cls('dim-mini-btn', menuOpen && 'on')} onClick={toggle} title={t('bookmark.title')}>
                            <Bookmark size={12} />
                            <span>{t('bookmark.title')}</span>
                          </button>
                        )}
                      >
                        {(closeMenu) =>
                          modelBookmarks.map((bm) => (
                            <MenuItem
                              key={bm.id}
                              icon={<Bookmark size={14} />}
                              label={bm.name}
                              onClick={() => {
                                const wasQuad = layout === 'quad';
                                if (wasQuad) setPdfLayout('single');
                                applyPdfBookmark(bm);
                                refreshPreviewNow(wasQuad);
                                closeMenu();
                              }}
                            />
                          ))
                        }
                      </Menu>
                    </>
                  )}
                </>
              )}
              <span className="pdf-tb-divider" />
              <button
                type="button"
                className="dim-mini-btn"
                title={`${t('pdf.viewFit')} (F)`}
                onClick={() => {
                  fitPdfView(activeAspect);
                  refreshPreviewNow();
                }}
              >
                <Scan size={12} />
                <span>{t('pdf.viewFit')}</span>
              </button>
            </div>
          )}

          {!isBom && (camAdjusting || (loadingPreview && liveSheetSvg)) && (
            <div className="pdf-updating-badge">
              <div className="spinner sm" />
              <span>{t('pdf.updating')}</span>
            </div>
          )}

          {isBom && totalBomPages > 1 && (
            <div className="pdf-page-pills">
              {Array.from({ length: totalBomPages }, (_, idx) => (
                <button
                  key={idx}
                  type="button"
                  className={cls('pdf-page-pill', idx === bomPageIndex && 'on')}
                  onClick={() => setBomPageIndex(idx)}
                >
                  {idx + 1}
                </button>
              ))}
            </div>
          )}

          <div className="pdf-stage-hint">{t(cameraActive ? (model.flat ? 'pdf.cameraHintFlat' : 'pdf.cameraHint') : 'pdf.stageHint')}</div>
        </div>

        {/* 右侧设置面板 */}
        <aside className="pdf-studio-sidebar">
          {/* ─── 区块 1：线条控制（视图模式）或 清单与名称选项（BOM 模式）─── */}
          {!isBom ? (
            <>
            <section className="pdf-sec">
              <div className="pdf-sec-head">
                <SlidersHorizontal size={14} />
                <b>{t('pdf.sectionContent')}</b>
              </div>

              {!model.flat && (
                <div className="pdf-field-row">
                  <span className="pdf-label">{t('pdf.contentMode')}</span>
                  <Segmented<'vector' | 'raster'>
                    size="sm"
                    value={contentMode}
                    onChange={setContentMode}
                    options={[
                      { value: 'vector', label: t('pdf.modeVector'), text: t('pdf.modeVector') },
                      { value: 'raster', label: t('pdf.modeRaster'), text: t('pdf.modeRaster') },
                    ]}
                  />
                </div>
              )}

              {contentMode === 'vector' && (
                <>
                  <div className="pdf-field-row">
                    <span className="pdf-label">{t('pdf.weightMode')}</span>
                    <Segmented<PdfLineWeightMode>
                      size="sm"
                      value={weightMode}
                      onChange={updateWeightMode}
                      options={[
                        { value: 'uniform', label: t('pdf.weightUniform'), text: t('pdf.weightUniform') },
                        { value: 'hierarchical', label: t('pdf.weightHierarchical'), text: t('pdf.weightHierarchical') },
                      ]}
                    />
                  </div>

                  {weightMode === 'uniform' ? (
                    <div className="pdf-slider-block">
                      <div className="pdf-slider-top">
                        <span className="pdf-label">{t('pdf.lineWidth')}</span>
                        <div className="pdf-num-inline">
                          <input
                            className="illus-lw-input"
                            type="number"
                            min={0.1}
                            max={4.0}
                            step={0.05}
                            value={lineWidthPt}
                            onChange={(e) => updateLineWidth(Number(e.target.value))}
                          />
                          <span>pt</span>
                        </div>
                      </div>
                      <input
                        className="slider"
                        type="range"
                        min={0.1}
                        max={3.0}
                        step={0.05}
                        value={Math.min(3.0, lineWidthPt)}
                        onChange={(e) => updateLineWidth(Number(e.target.value))}
                        style={{ ['--fill' as string]: `${((Math.min(3.0, lineWidthPt) - 0.1) / 2.9) * 100}%` }}
                      />
                      <div className="pdf-preset-row">
                        {LINE_WEIGHT_PRESETS.map((p) => (
                          <button
                            key={p.key}
                            type="button"
                            className={cls('dim-mini-btn', Math.abs(lineWidthPt - p.value) < 0.02 && 'on')}
                            onClick={() => updateLineWidth(p.value)}
                          >
                            {t(p.key)}
                          </button>
                        ))}
                      </div>
                    </div>
                  ) : (
                    <>
                      <div className="pdf-slider-block">
                        <div className="pdf-slider-top">
                          <span className="pdf-label">{t('pdf.silhouetteWidth')}</span>
                          <div className="pdf-num-inline">
                            <input
                              className="illus-lw-input"
                              type="number"
                              min={0.1}
                              max={4.0}
                              step={0.05}
                              value={silhouetteWidthPt}
                              onChange={(e) => updateSilhouetteWidth(Number(e.target.value))}
                            />
                            <span>pt</span>
                          </div>
                        </div>
                        <input
                          className="slider"
                          type="range"
                          min={0.1}
                          max={3.0}
                          step={0.05}
                          value={Math.min(3.0, silhouetteWidthPt)}
                          onChange={(e) => updateSilhouetteWidth(Number(e.target.value))}
                          style={{ ['--fill' as string]: `${((Math.min(3.0, silhouetteWidthPt) - 0.1) / 2.9) * 100}%` }}
                        />
                      </div>
                      <div className="pdf-slider-block">
                        <div className="pdf-slider-top">
                          <span className="pdf-label">{t('pdf.creaseWidth')}</span>
                          <div className="pdf-num-inline">
                            <input
                              className="illus-lw-input"
                              type="number"
                              min={0.1}
                              max={4.0}
                              step={0.05}
                              value={creaseWidthPt}
                              onChange={(e) => updateCreaseWidth(Number(e.target.value))}
                            />
                            <span>pt</span>
                          </div>
                        </div>
                        <input
                          className="slider"
                          type="range"
                          min={0.1}
                          max={3.0}
                          step={0.05}
                          value={Math.min(3.0, creaseWidthPt)}
                          onChange={(e) => updateCreaseWidth(Number(e.target.value))}
                          style={{ ['--fill' as string]: `${((Math.min(3.0, creaseWidthPt) - 0.1) / 2.9) * 100}%` }}
                        />
                      </div>
                    </>
                  )}

                  {/* 线条颜色 */}
                  <div className="pdf-field-row">
                    <span className="pdf-label">{t('pdf.lineColor')}</span>
                    <div className="pdf-swatches">
                      {PDF_LINE_COLORS.map((c) => (
                        <button
                          key={c.id}
                          type="button"
                          className={cls('pdf-swatch', lineColor.toLowerCase() === c.hex && 'on')}
                          style={{ background: c.hex }}
                          aria-label={c.hex}
                          onClick={() => updateLineColor(c.hex)}
                        />
                      ))}
                      <label className="pdf-color-picker" title={t('pdf.lineColor')}>
                        <input type="color" value={lineColor} onChange={(e) => updateLineColor(e.target.value)} />
                      </label>
                    </div>
                  </div>

                  {/* 重叠线清理 */}
                  <div className="pdf-stack-field">
                    <span className="pdf-label">{t('pdf.cleanup')}</span>
                    <div className="pdf-chip-grid cols-4">
                      {(['off', 'auto', 'more', 'max'] as const).map((lvl) => (
                        <button
                          key={lvl}
                          type="button"
                          className={cls('dim-mini-btn', simplify === lvl && 'on')}
                          onClick={() => updateSimplify(lvl)}
                        >
                          {t(`pdf.cleanup${lvl[0].toUpperCase()}${lvl.slice(1)}` as MessageKey)}
                        </button>
                      ))}
                    </div>
                    <div className="pdf-hint-text">{t('pdf.cleanupHint')}</div>
                  </div>

                  {/* 相切边 / 尺寸标注开关 */}
                  <div className="pdf-toggle-row">
                    {!model.flat && (
                      <button
                        type="button"
                        className={cls('toggle-chip', tangentEdges && 'on')}
                        aria-pressed={tangentEdges}
                        onClick={() => setTangentEdges((v) => !v)}
                      >
                        <span>{t('pdf.tangentEdges')}</span>
                      </button>
                    )}
                    {hasVisibleDims && (
                      <button
                        type="button"
                        className={cls('toggle-chip', showDimensions && 'on')}
                        aria-pressed={showDimensions}
                        onClick={() => setShowDimensions((v) => !v)}
                      >
                        <span>{t('pdf.showDimensions')}</span>
                      </button>
                    )}
                  </div>
                </>
              )}
            </section>

            {/* ─── 零件信息与图面标注（三维模型：平铺时可叠加编号/名称/尺寸，一键切到完整零件清单）─── */}
            {!model.flat && (
              <section className="pdf-sec">
                <div className="pdf-sec-head">
                  <Tag size={14} />
                  <b>{t('pdf.sectionParts')}</b>
                  <div className="spacer" />
                  {partsReport && (
                    <span className="muted">
                      {t('pdf.partsSummary', { kinds: partsReport.groups.length, pieces: partsReport.parts.length })}
                    </span>
                  )}
                </div>

                {tile > 0.5 && partsReport ? (
                  <div className="pdf-stack-field">
                    <span className="pdf-label">{t('pdf.viewPartLabels')}</span>
                    <div className="pdf-chip-grid cols-2">
                      {(
                        [
                          ['none', 'pdf.bomLabelNone'],
                          ['code', 'pdf.bomLabelCode'],
                          ['codeName', 'pdf.bomLabelCodeName'],
                          ['codeNameSize', 'pdf.bomLabelCodeNameSize'],
                        ] as const
                      ).map(([val, key]) => (
                        <button
                          key={val}
                          type="button"
                          className={cls('dim-mini-btn', overviewLabelMode === val && 'on')}
                          onClick={() => updateBomLabelMode(val)}
                        >
                          {t(key)}
                        </button>
                      ))}
                    </div>
                  </div>
                ) : (
                  <div className="pdf-hint-text">{t('pdf.viewPartLabelsNoTile')}</div>
                )}

                <button
                  type="button"
                  className="btn ghost sm pdf-bom-jump-btn"
                  onClick={() => openExportPdf('bom')}
                >
                  <ListChecks size={14} />
                  <span>{t('pdf.openBomTab')}</span>
                </button>
              </section>
            )}
            </>
          ) : (
            <section className="pdf-sec">
              <div className="pdf-sec-head">
                <SlidersHorizontal size={14} />
                <b>{t('pdf.sectionBom')}</b>
              </div>

              {bomOverview.blob ? (
                <>
                  <div className="pdf-toggle-row">
                    <button
                      type="button"
                      className={cls('toggle-chip', includeOverview && 'on')}
                      aria-pressed={includeOverview}
                      onClick={() => setIncludeOverview((v) => !v)}
                    >
                      <span>{t('pdf.bomOverview')}</span>
                    </button>
                  </div>

                  {includeOverview && bomOverview.anchors.length > 0 && (
                    <div className="pdf-stack-field">
                      <span className="pdf-label">{t('pdf.bomOverviewLabels')}</span>
                      <div className="pdf-chip-grid cols-2">
                        {(
                          [
                            ['none', 'pdf.bomLabelNone'],
                            ['code', 'pdf.bomLabelCode'],
                            ['codeName', 'pdf.bomLabelCodeName'],
                            ['codeNameSize', 'pdf.bomLabelCodeNameSize'],
                          ] as const
                        ).map(([val, key]) => (
                          <button
                            key={val}
                            type="button"
                            className={cls('dim-mini-btn', overviewLabelMode === val && 'on')}
                            onClick={() => updateBomLabelMode(val)}
                          >
                            {t(key)}
                          </button>
                        ))}
                      </div>
                    </div>
                  )}
                </>
              ) : (
                <div className="pdf-hint-text">{t('pdf.bomOverviewNoTile')}</div>
              )}

              <div className="pdf-stack-field">
                <span className="pdf-label">{t('pdf.bomColumns')}</span>
                <div className="pdf-toggle-row">
                  <button
                    type="button"
                    className={cls('toggle-chip', showPartName && 'on')}
                    aria-pressed={showPartName}
                    onClick={() => updateBomShowPartName(!showPartName)}
                  >
                    <span>{t('pdf.bomShowPartName')}</span>
                  </button>
                  <button
                    type="button"
                    className={cls('toggle-chip', showMaterial && 'on')}
                    aria-pressed={showMaterial}
                    onClick={() => updateBomShowMaterial(!showMaterial)}
                  >
                    <span>{t('pdf.bomShowMaterial')}</span>
                  </button>
                  <button
                    type="button"
                    className={cls('toggle-chip', showThumbnails && 'on')}
                    aria-pressed={showThumbnails}
                    onClick={() => updateBomShowThumbs(!showThumbnails)}
                  >
                    <span>{t('pdf.bomShowThumbs')}</span>
                  </button>
                </div>
              </div>
            </section>
          )}

          {/* ─── 区块 2：纸张尺寸与版面 ─── */}
          <section className="pdf-sec">
            <div className="pdf-sec-head">
              <FileText size={14} />
              <b>{t('pdf.sectionPaper')}</b>
            </div>

            <div className="pdf-stack-field">
              <span className="pdf-label">{t('pdf.paperSize')}</span>
              <div className="pdf-chip-grid cols-4">
                {PDF_PAPER_PRESETS.map((p) => (
                  <button
                    key={p.id}
                    type="button"
                    className={cls('dim-mini-btn', paperSize === p.id && 'on')}
                    onClick={() => updatePaperSize(p.id)}
                  >
                    {p.label}
                  </button>
                ))}
                <button
                  type="button"
                  className={cls('dim-mini-btn', paperSize === 'custom' && 'on')}
                  onClick={() => updatePaperSize('custom')}
                >
                  {t('pdf.paperCustom')}
                </button>
              </div>
            </div>

            {paperSize === 'custom' && (
              <div className="pdf-custom-size">
                <input
                  className="text-input studio-num-input"
                  type="number"
                  min={50}
                  max={2000}
                  value={customWidthMm}
                  aria-label={t('studio.width')}
                  onChange={(e) => updateCustomMm(Number(e.target.value), customHeightMm)}
                />
                <span className="muted">×</span>
                <input
                  className="text-input studio-num-input"
                  type="number"
                  min={50}
                  max={2000}
                  value={customHeightMm}
                  aria-label={t('studio.height')}
                  onChange={(e) => updateCustomMm(customWidthMm, Number(e.target.value))}
                />
                <span className="muted">mm</span>
                <IconButton
                  label={t('studio.swapSize')}
                  onClick={() => updateCustomMm(customHeightMm, customWidthMm)}
                  tipSide="top"
                  className="sm"
                >
                  <ArrowLeftRight size={13} />
                </IconButton>
              </div>
            )}

            <div className="pdf-field-row">
              <span className="pdf-label">{t('pdf.orientation')}</span>
              <Segmented<PdfOrientation>
                size="sm"
                value={orientation}
                onChange={updateOrientation}
                options={
                  isBom
                    ? [
                        { value: 'portrait', label: t('pdf.orientPortrait'), text: t('pdf.orientPortrait') },
                        { value: 'landscape', label: t('pdf.orientLandscape'), text: t('pdf.orientLandscape') },
                      ]
                    : [
                        { value: 'auto', label: t('pdf.orientAuto'), text: t('pdf.orientAuto') },
                        { value: 'landscape', label: t('pdf.orientLandscape'), text: t('pdf.orientLandscape') },
                        { value: 'portrait', label: t('pdf.orientPortrait'), text: t('pdf.orientPortrait') },
                      ]
                }
              />
            </div>

            <div className="pdf-slider-block">
              <div className="pdf-slider-top">
                <span className="pdf-label">{t('pdf.margin')}</span>
                <span className="pdf-val-muted">{marginMm} mm</span>
              </div>
              <input
                className="slider"
                type="range"
                min={0}
                max={30}
                step={1}
                value={Math.min(30, marginMm)}
                onChange={(e) => updateMarginMm(Number(e.target.value))}
                style={{ ['--fill' as string]: `${(Math.min(30, marginMm) / 30) * 100}%` }}
              />
              <div className="pdf-preset-row">
                {MARGIN_PRESETS.map((p) => (
                  <button
                    key={p.key}
                    type="button"
                    className={cls('dim-mini-btn', marginMm === p.value && 'on')}
                    onClick={() => updateMarginMm(p.value)}
                  >
                    {t(p.key)}
                  </button>
                ))}
              </div>
            </div>
          </section>

          {/* ─── 区块 3：工程框架模板（可选：公司名、产品信息、版本等）─── */}
          <section className="pdf-sec">
            <div className="pdf-sec-head">
              <Frame size={14} />
              <b>{t('pdf.sectionFrame')}</b>
              <div className="spacer" />
              <button
                type="button"
                className={cls('toggle-chip', frameEnabled && 'on')}
                aria-pressed={frameEnabled}
                onClick={() => updateFrameEnabled(!frameEnabled)}
              >
                <span>{frameEnabled ? t('clip.enabled') : t('clip.disabled')}</span>
              </button>
            </div>

            {frameEnabled && (
              <div className="pdf-frame-form">
                <div className="pdf-stack-field">
                  <span className="pdf-label">{t('pdf.frameStyle')}</span>
                  <Segmented<PdfFrameStyle>
                    size="sm"
                    value={frameStyle}
                    onChange={updateFrameStyle}
                    options={[
                      { value: 'engineering', label: t('pdf.styleEngineering'), text: t('pdf.styleEngineering') },
                      { value: 'minimal', label: t('pdf.styleMinimal'), text: t('pdf.styleMinimal') },
                      { value: 'bottomBar', label: t('pdf.styleBottomBar'), text: t('pdf.styleBottomBar') },
                    ]}
                  />
                </div>

                <label className="pdf-input-field">
                  <span>{t('pdf.fieldCompany')}</span>
                  <input
                    className="text-input"
                    value={company}
                    placeholder={t('pdf.fieldCompanyPh')}
                    onChange={(e) => updateCompany(e.target.value)}
                  />
                </label>

                <label className="pdf-input-field">
                  <span>{t('pdf.fieldProduct')}</span>
                  <input
                    className="text-input"
                    value={productName}
                    placeholder={t('pdf.fieldProductPh')}
                    onChange={(e) => setProductName(e.target.value)}
                  />
                </label>

                <label className="pdf-input-field">
                  <span>{t('pdf.fieldInfo')}</span>
                  <input
                    className="text-input"
                    value={productInfo}
                    placeholder={t('pdf.fieldInfoPh')}
                    onChange={(e) => setProductInfo(e.target.value)}
                  />
                </label>

                <div className="pdf-form-grid-2">
                  <label className="pdf-input-field">
                    <span>{t('pdf.fieldVersion')}</span>
                    <input
                      className="text-input"
                      value={version}
                      placeholder={t('pdf.fieldVersionPh')}
                      onChange={(e) => setVersion(e.target.value)}
                    />
                  </label>
                  <label className="pdf-input-field">
                    <span>{t('pdf.fieldDrawingNo')}</span>
                    <input
                      className="text-input"
                      value={drawingNo}
                      placeholder={t('pdf.fieldDrawingNoPh')}
                      onChange={(e) => setDrawingNo(e.target.value)}
                    />
                  </label>
                </div>

                <div className="pdf-form-grid-2">
                  <label className="pdf-input-field">
                    <span>{t('pdf.fieldAuthor')}</span>
                    <input
                      className="text-input"
                      value={author}
                      placeholder={t('pdf.fieldAuthorPh')}
                      onChange={(e) => updateAuthor(e.target.value)}
                    />
                  </label>
                  <label className="pdf-input-field">
                    <span>{t('pdf.fieldDate')}</span>
                    <input className="text-input" value={date} onChange={(e) => setDate(e.target.value)} />
                  </label>
                </div>

                <div className="pdf-form-grid-2">
                  <label className="pdf-input-field">
                    <span>{t('pdf.fieldView')}</span>
                    <input className="text-input" value={viewInfo} onChange={(e) => setViewInfo(e.target.value)} />
                  </label>
                  <label className="pdf-input-field">
                    <span>{t('pdf.fieldSpec')}</span>
                    <input className="text-input" value={specDims} onChange={(e) => setSpecDims(e.target.value)} />
                  </label>
                </div>

                <label className="pdf-input-field">
                  <span>{t('pdf.fieldNotes')}</span>
                  <input
                    className="text-input"
                    value={notes}
                    placeholder={t('pdf.fieldNotesPh')}
                    onChange={(e) => setNotes(e.target.value)}
                  />
                </label>
              </div>
            )}
          </section>
        </aside>
      </div>
    </div>
  );
}
