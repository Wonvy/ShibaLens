import {
  ArrowLeft,
  ArrowLeftRight,
  ArrowRight,
  Bookmark,
  BookOpen,
  ChevronLeft,
  ChevronRight,
  CopyPlus,
  FileDown,
  FilePlus2,
  FileText,
  Frame,
  Grid2x2,
  Layers,
  ListChecks,
  Maximize2,
  Move,
  Rotate3d,
  Scan,
  SlidersHorizontal,
  Sparkles,
  Tag,
  Trash2,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent, type WheelEvent as ReactWheelEvent } from 'react';
import type { LineArt, ProjectedTileAnchor, StandardView } from '@shibalens/core';
import {
  adjustPdfCamera,
  applyPdfBookmark,
  applySceneViewSnapshot,
  buildBomPdfPages,
  captureBomOverviewForPdf,
  captureCurrentSceneViewSnapshot,
  captureLivePdfPreview,
  captureRasterForPdf,
  closeExportPdf,
  compileFullBleedJpegPage,
  compileImagePdfPage,
  compileLineArtPdfPage,
  ensurePartsReportForPdf,
  extractRawLineArtForPdf,
  fitPdfView,
  getCurrentViewKindForPdf,
  getPdfViewportSize,
  getViewPartLabelsForPdf,
  openExportPdf,
  optimizeLineArtForPdf,
  saveBomPdfFromOptions,
  saveCompiledBookletPdf,
  setPdfLayout,
  setPdfPrefs,
  setPdfProjection,
  setPdfStandardView,
  type CompiledPdfPage,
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
import { getState, setState, useStore, useT, type CameraBookmark } from '../store';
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

interface BookletViewPage {
  uid: string;
  snapshot: CameraBookmark;
  contentMode: 'vector' | 'raster';
  viewInfo: string;
  notes: string;
  showDimensions: boolean;
  showCallouts: boolean;
  showTrails: boolean;
  autoNamed: boolean;
  rawArt: LineArt | null;
  raster: { blob: Blob; url: string; width: number; height: number } | null;
}

let pageUidSeq = 1;
const nextPageUid = () => `pdf-pg-${pageUidSeq++}`;

const waitTwoFrames = () =>
  new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r())));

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

function revokePagesRasters(pages: BookletViewPage[]) {
  for (const p of pages) {
    if (p.raster) URL.revokeObjectURL(p.raster.url);
  }
}

/** 交互式多角度多页 PDF 图册实时预览与配置工作室（支持矢量线稿、高清图像与零件清单合一导出） */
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
  const dimensionsVisible = useStore((s) => s.dimensionsVisible);
  const dimensions = useStore((s) => s.dimensions);
  const calloutsVisible = useStore((s) => s.calloutsVisible);
  const callouts = useStore((s) => s.callouts);
  const manualExplode = useStore((s) => s.manualExplode);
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
  const hasAnyCallouts = callouts.some((c) => c.visible);

  const defaultContentModeFor = (disp: string, rMode: string, isFlat?: boolean): 'vector' | 'raster' => {
    if (isFlat) return 'vector';
    return rMode === 'raster' && (disp === 'illustration' || disp === 'hiddenLine') ? 'vector' : 'raster';
  };

  // ── 多页视图图册状态
  const [viewPages, setViewPages] = useState<BookletViewPage[]>([]);
  const [activePageIdx, setActivePageIdx] = useState(0);
  /** 在视图图册中勾选「末尾合并零件清单 (BOM)」 */
  const [appendBom, setAppendBom] = useState(false);
  /** 当点击图册末尾的 BOM 页缩略胶囊时，预览第几张 BOM 页（null 表示正在预览视图页） */
  const [previewBomIdx, setPreviewBomIdx] = useState<number | null>(null);
  const initialWorkspaceRef = useRef<{ snapshot: CameraBookmark | null; activeBookmarkId: string | null } | null>(null);

  const currentPage = viewPages[activePageIdx] ?? null;
  const contentMode = currentPage?.contentMode ?? 'vector';

  // ── 纸张规格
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

  // ── BOM 选项
  const [includeOverview, setIncludeOverview] = useState(true);
  const [overviewLabelMode, setOverviewLabelMode] = useState<BomOverviewLabelMode>(pdfPrefs.bomOverviewLabelMode);
  const [showPartName, setShowPartName] = useState(pdfPrefs.bomShowPartName);
  const [showMaterial, setShowMaterial] = useState(pdfPrefs.bomShowMaterial);
  const [showThumbnails, setShowThumbnails] = useState(pdfPrefs.bomShowThumbnails);

  // ── 工程框架模板（全局共享字段；视图名称与备注按页独立保存）
  const [frameEnabled, setFrameEnabled] = useState(pdfPrefs.frameEnabled);
  const [frameStyle, setFrameStyle] = useState<PdfFrameStyle>(pdfPrefs.frameStyle);
  const [company, setCompany] = useState(pdfPrefs.company);
  const [productName, setProductName] = useState('');
  const [productInfo, setProductInfo] = useState('');
  const [version, setVersion] = useState('V1.0');
  const [drawingNo, setDrawingNo] = useState('');
  const [author, setAuthor] = useState(pdfPrefs.author);
  const [date, setDate] = useState(todayIsoDate);
  const [specDims, setSpecDims] = useState('');
  const [bomNotes, setBomNotes] = useState('');

  // ── BOM 渲染缓存与加载状态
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

  // ── 在预览里直接调视角
  const [stageMode, setStageMode] = useState<'camera' | 'paper'>('camera');
  const [camVersion, setCamVersion] = useState(0);
  const [camAdjusting, setCamAdjusting] = useState(false);
  const [liveShot, setLiveShot] = useState<{ url: string; width: number; height: number } | null>(null);
  const liveBusyRef = useRef(false);
  const livePendingRef = useRef(false);
  const settleTimerRef = useRef(0);

  const showingBomOnStage = isBom || (appendBom && previewBomIdx !== null);
  const cameraActive = !showingBomOnStage && stageMode === 'camera';
  const currentViewKind = useMemo(() => (open ? getCurrentViewKindForPdf() : 'iso'), [open, camVersion, layout, activePageIdx]);

  const computeAutoViewText = useCallback(() => {
    const st = getState();
    if (st.layout === 'quad' && st.model && !st.model.flat) {
      return [...st.quadViews.map((v) => t(VIEW_LABEL[v])), t('quad.iso')].join(' · ');
    }
    const vk = getCurrentViewKindForPdf();
    const base = t(VIEW_NAME_KEY[vk]);
    const proj = t(st.projection === 'orthographic' ? 'view.orthographic' : 'view.perspective');
    return `${base} · ${proj}`;
  }, [t]);

  const autoSpecText = useMemo(() => {
    if (!stats || !model) return '';
    const vals = stats.size.map((v) => formatDimensionValue(v, model.unit, { ...dimStyle, showUnit: false }, lang));
    const unitSample = formatDimensionValue(stats.size[0] || 1, model.unit, { ...dimStyle, showUnit: true }, lang);
    const unitPart = unitSample.includes(' ') ? unitSample.slice(unitSample.lastIndexOf(' ')) : '';
    return `${vals.join(' × ')}${unitPart}`;
  }, [stats, model, dimStyle, lang]);

  /** 关闭弹窗并恢复多页预览前的主界面工作状态 */
  const handleClose = useCallback(() => {
    const saved = initialWorkspaceRef.current;
    if (saved?.snapshot && viewPages.length > 1) {
      applySceneViewSnapshot(saved.snapshot, false);
      setState({ activeBookmarkId: saved.activeBookmarkId });
    }
    initialWorkspaceRef.current = null;
    closeExportPdf();
  }, [viewPages.length]);

  // ── 打开工作室时初始化上下文与首张视图页
  useEffect(() => {
    if (!open || !model) {
      setViewPages((prev) => {
        revokePagesRasters(prev);
        return [];
      });
      setBomRendered(null);
      setBomOverview({ blob: null, anchors: [] });
      setPreviewBomIdx(null);
      return;
    }

    const activeBmId = getState().activeBookmarkId;
    const activeBm = activeBmId ? (getState().bookmarks[model.name] ?? []).find((b) => b.id === activeBmId) : undefined;
    const initSnap = captureCurrentSceneViewSnapshot(
      activeBm?.name || computeAutoViewText(),
      activeBmId ?? '__live__',
      activeBm?.notes,
    );
    initialWorkspaceRef.current = { snapshot: initSnap, activeBookmarkId: activeBmId };

    const initContent = defaultContentModeFor(displayMode, renderMode, model.flat);
    if (initSnap && !isBom) {
      setViewPages((prev) => {
        revokePagesRasters(prev);
        return [
          {
            uid: nextPageUid(),
            snapshot: initSnap,
            contentMode: initContent,
            viewInfo: activeBm?.name || computeAutoViewText(),
            notes: activeBm?.notes || '',
            showDimensions: hasVisibleDims,
            showCallouts: calloutsVisible && hasAnyCallouts,
            showTrails: manualExplode.trails,
            autoNamed: !activeBm,
            rawArt: null,
            raster: null,
          },
        ];
      });
      setActivePageIdx(0);
    }

    setAppendBom(false);
    setPreviewBomIdx(null);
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
    setSpecDims(autoSpecText);
    setBomNotes('');
    setStageMode(isBom ? 'paper' : 'camera');
    setCamAdjusting(false);
    setBomPageIndex(0);
    setFitPending(true);
    setPan({ x: 0, y: 0 });
  }, [open, mode, model?.name]);

  // ── 更新当前活动视图页属性的通用辅助
  const patchActivePage = useCallback(
    (patch: Partial<BookletViewPage>, clearPreview = false) => {
      setViewPages((prev) =>
        prev.map((p, idx) => {
          if (idx !== activePageIdx) return p;
          if (clearPreview && p.raster) URL.revokeObjectURL(p.raster.url);
          return {
            ...p,
            ...patch,
            ...(clearPreview ? { rawArt: null, raster: null } : {}),
          };
        }),
      );
    },
    [activePageIdx],
  );

  /** 把当前视口的最新相机状态回写到当前活动页的 snapshot */
  const syncLiveToCurrentPage = useCallback(() => {
    setViewPages((prev) => {
      const cur = prev[activePageIdx];
      if (!cur) return prev;
      const snap = captureCurrentSceneViewSnapshot(cur.viewInfo, cur.snapshot.id, cur.notes);
      if (!snap) return prev;
      const next = [...prev];
      next[activePageIdx] = { ...cur, snapshot: snap };
      return next;
    });
  }, [activePageIdx]);

  // ── 纸张与配置对象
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

  const bomPageCount = isBom ? (bomRendered?.pages.length ?? 1) : appendBom ? (bomRendered?.pages.length ?? 0) : 0;
  const totalBookletPages = isBom ? bomPageCount : Math.max(1, viewPages.length + bomPageCount);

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
      showDimensions: (currentPage?.showDimensions ?? true) && hasVisibleDims,
    }),
    [weightMode, lineWidthPt, silhouetteWidthPt, creaseWidthPt, tangentEdges, lineColor, simplify, currentPage?.showDimensions, hasVisibleDims],
  );

  const activeFrameConfig: PdfFrameConfig = useMemo(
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
      viewInfo: isBom || showingBomOnStage ? t('bom.title') : (currentPage?.viewInfo ?? ''),
      dimensions: specDims,
      notes: isBom || showingBomOnStage ? bomNotes : (currentPage?.notes ?? ''),
    }),
    [frameEnabled, frameStyle, company, productName, productInfo, version, drawingNo, author, date, isBom, showingBomOnStage, t, currentPage?.viewInfo, currentPage?.notes, specDims, bomNotes],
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

  const basePaperAspect = useMemo(() => {
    if (isBom) return 0.707;
    const vp = open ? getPdfViewportSize() : { width: 1414, height: 1000 };
    return vp.width / Math.max(1, vp.height);
  }, [isBom, open]);

  const resolvedPage = useMemo(() => resolvePaperSize(pageSpec, basePaperAspect), [pageSpec, basePaperAspect]);

  const pdfContentAspect = useMemo(() => {
    const fl = buildPdfFrameLayout(resolvedPage.pw, resolvedPage.ph, resolvedPage.marginPt, activeFrameConfig, frameLabels, '1 / 1');
    return Math.round((fl.contentRect.w / Math.max(1, fl.contentRect.h)) * 1000) / 1000;
  }, [resolvedPage, activeFrameConfig, frameLabels]);

  const activeAspect = quad ? undefined : pdfContentAspect;

  // ── 纸张比例变化时，清空所有视图页缓存以便按新纸面比例重新提取
  const prevAspectRef = useRef<number | undefined>(undefined);
  useEffect(() => {
    if (!open || isBom) {
      prevAspectRef.current = undefined;
      return;
    }
    if (prevAspectRef.current !== undefined && Math.abs((prevAspectRef.current ?? 0) - (activeAspect ?? 0)) > 0.015) {
      setViewPages((prev) =>
        prev.map((p) => {
          if (p.raster) URL.revokeObjectURL(p.raster.url);
          return { ...p, rawArt: null, raster: null };
        }),
      );
    }
    prevAspectRef.current = activeAspect;
  }, [open, isBom, activeAspect]);

  // ── 当前活动视图页按需提取原始矢量线稿或高清栅格图
  useEffect(() => {
    if (!open || isBom || showingBomOnStage || !currentPage) return;
    const targetUid = currentPage.uid;
    let cancelled = false;

    if (currentPage.contentMode === 'vector') {
      if (currentPage.rawArt) return;
      setLoadingPreview(true);
      const id = requestAnimationFrame(() => {
        if (cancelled) return;
        try {
          const art = extractRawLineArtForPdf(activeAspect);
          if (!cancelled && art) {
            setViewPages((prev) => prev.map((p) => (p.uid === targetUid ? { ...p, rawArt: art } : p)));
          }
        } finally {
          if (!cancelled) setLoadingPreview(false);
        }
      });
      return () => {
        cancelled = true;
        cancelAnimationFrame(id);
      };
    } else {
      if (currentPage.raster) return;
      setLoadingPreview(true);
      void captureRasterForPdf(activeAspect)
        .then((res) => {
          if (cancelled || !res) return;
          const url = URL.createObjectURL(res.blob);
          setViewPages((prev) =>
            prev.map((p) => {
              if (p.uid !== targetUid) return p;
              if (p.raster) URL.revokeObjectURL(p.raster.url);
              return { ...p, raster: { ...res, url } };
            }),
          );
        })
        .finally(() => {
          if (!cancelled) setLoadingPreview(false);
        });
      return () => {
        cancelled = true;
      };
    }
  }, [open, isBom, showingBomOnStage, currentPage?.uid, currentPage?.contentMode, currentPage?.rawArt, currentPage?.raster, activeAspect]);

  // ── BOM 模式（或视图图册勾选了 appendBom）：按需分析零件与截取总览图
  useEffect(() => {
    if (!open || (!isBom && !appendBom)) return;
    let cancelled = false;
    if (!partsReport) {
      void ensurePartsReportForPdf();
    }
    void captureBomOverviewForPdf(pdfContentAspect).then((res) => {
      if (!cancelled) setBomOverview(res);
    });
    return () => {
      cancelled = true;
    };
  }, [open, isBom, appendBom, pdfContentAspect]);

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

  /** 切换当前活动视图页（先保存上一页的相机调整，再将目标页快照应用到 Viewer） */
  const selectViewPage = useCallback(
    (nextIdx: number) => {
      setPreviewBomIdx(null);
      if (nextIdx === activePageIdx && !showingBomOnStage) return;
      setViewPages((prev) => {
        if (nextIdx < 0 || nextIdx >= prev.length) return prev;
        const copy = [...prev];
        if (!showingBomOnStage && copy[activePageIdx]) {
          const cur = copy[activePageIdx];
          const snap = captureCurrentSceneViewSnapshot(cur.viewInfo, cur.snapshot.id, cur.notes);
          if (snap) copy[activePageIdx] = { ...cur, snapshot: snap };
        }
        const target = copy[nextIdx];
        if (target) {
          const layoutChanged = target.snapshot.layout && target.snapshot.layout !== getState().layout;
          applySceneViewSnapshot(target.snapshot, false);
          if (layoutChanged) {
            requestAnimationFrame(() => setCamVersion((v) => v + 1));
          } else {
            setCamVersion((v) => v + 1);
          }
        }
        return copy;
      });
      setActivePageIdx(nextIdx);
    },
    [activePageIdx, showingBomOnStage],
  );

  /** 在图册末尾或当前页后新增一张视图页（默认复制当前画面，用户可直接切新角度） */
  const handleAddViewPage = useCallback(() => {
    if (!model) return;
    setPreviewBomIdx(null);
    const cur = viewPages[activePageIdx];
    const freshId = `pdf-view-${Date.now().toString(36)}-${pageUidSeq}`;
    // 继承当前可见标注：若当前页有专属 viewId，保持同一个 snapshot.id 让当前画面标注依然可见，用户也可改角度
    const snapId = cur?.snapshot.id ?? freshId;
    const label = t('pdf.defaultPageTitle', { index: viewPages.length + 1 });
    const snap = captureCurrentSceneViewSnapshot(label, snapId);
    if (!snap) return;

    const newPage: BookletViewPage = {
      uid: nextPageUid(),
      snapshot: snap,
      contentMode: cur?.contentMode ?? defaultContentModeFor(displayMode, renderMode, model.flat),
      viewInfo: computeAutoViewText(),
      notes: '',
      showDimensions: cur?.showDimensions ?? hasVisibleDims,
      showCallouts: cur?.showCallouts ?? (calloutsVisible && hasAnyCallouts),
      showTrails: cur?.showTrails ?? manualExplode.trails,
      autoNamed: true,
      rawArt: null,
      raster: null,
    };

    setViewPages((prev) => {
      const copy = [...prev];
      if (copy[activePageIdx]) {
        const curSnap = captureCurrentSceneViewSnapshot(copy[activePageIdx].viewInfo, copy[activePageIdx].snapshot.id, copy[activePageIdx].notes);
        if (curSnap) copy[activePageIdx] = { ...copy[activePageIdx], snapshot: curSnap };
      }
      copy.push(newPage);
      return copy;
    });
    setActivePageIdx(viewPages.length);
  }, [model, viewPages, activePageIdx, t, displayMode, renderMode, computeAutoViewText, hasVisibleDims, calloutsVisible, hasAnyCallouts, manualExplode.trails]);

  /** 一键把所有已保存的「场景视图页」载入为多页 PDF 图册 */
  const handleImportAllBookmarks = useCallback(() => {
    if (!model || !modelBookmarks.length) return;
    setPreviewBomIdx(null);
    const built: BookletViewPage[] = modelBookmarks.map((bm) => ({
      uid: nextPageUid(),
      snapshot: bm,
      contentMode: defaultContentModeFor(bm.displayMode ?? displayMode, renderMode, model.flat),
      viewInfo: bm.name,
      notes: bm.notes ?? '',
      showDimensions: bm.dimensionsVisible ?? hasVisibleDims,
      showCallouts: bm.calloutsVisible ?? true,
      showTrails: manualExplode.trails,
      autoNamed: false,
      rawArt: null,
      raster: null,
    }));
    setViewPages((prev) => {
      revokePagesRasters(prev);
      return built;
    });
    setActivePageIdx(0);
    applySceneViewSnapshot(built[0].snapshot, false);
    setCamVersion((v) => v + 1);
  }, [model, modelBookmarks, displayMode, renderMode, hasVisibleDims, manualExplode.trails]);

  /** 追加某一个已保存的「场景视图页」到图册末尾 */
  const handleAppendBookmarkPage = useCallback(
    (bm: CameraBookmark) => {
      if (!model) return;
      syncLiveToCurrentPage();
      setPreviewBomIdx(null);
      const added: BookletViewPage = {
        uid: nextPageUid(),
        snapshot: bm,
        contentMode: defaultContentModeFor(bm.displayMode ?? displayMode, renderMode, model.flat),
        viewInfo: bm.name,
        notes: bm.notes ?? '',
        showDimensions: bm.dimensionsVisible ?? hasVisibleDims,
        showCallouts: bm.calloutsVisible ?? true,
        showTrails: manualExplode.trails,
        autoNamed: false,
        rawArt: null,
        raster: null,
      };
      setViewPages((prev) => [...prev, added]);
      setActivePageIdx(viewPages.length);
      applySceneViewSnapshot(bm, false);
      setCamVersion((v) => v + 1);
    },
    [model, syncLiveToCurrentPage, displayMode, renderMode, hasVisibleDims, manualExplode.trails, viewPages.length],
  );

  /** 一键生成「等轴测 + 正视 + 左视 + 俯视」标准 4 页工程图册 */
  const handleQuickFourAngles = useCallback(() => {
    if (!model || model.flat) return;
    setPreviewBomIdx(null);
    const curId = currentPage?.snapshot.id ?? '__live__';
    const baseMode = currentPage?.contentMode ?? defaultContentModeFor(displayMode, renderMode, false);
    const specs: { view: StandardView; proj: 'perspective' | 'orthographic' }[] = [
      { view: 'iso', proj: projection },
      { view: 'front', proj: 'orthographic' },
      { view: 'left', proj: 'orthographic' },
      { view: 'top', proj: 'orthographic' },
    ];
    if (layout === 'quad') setPdfLayout('single');
    const pages: BookletViewPage[] = [];
    for (const sp of specs) {
      setPdfProjection(sp.proj);
      setPdfStandardView(sp.view, pdfContentAspect);
      const label = `${t(VIEW_NAME_KEY[sp.view])} · ${t(sp.proj === 'orthographic' ? 'view.orthographic' : 'view.perspective')}`;
      const snap = captureCurrentSceneViewSnapshot(label, curId);
      if (!snap) continue;
      pages.push({
        uid: nextPageUid(),
        snapshot: snap,
        contentMode: baseMode,
        viewInfo: label,
        notes: '',
        showDimensions: hasVisibleDims,
        showCallouts: calloutsVisible && hasAnyCallouts,
        showTrails: manualExplode.trails,
        autoNamed: false,
        rawArt: null,
        raster: null,
      });
    }
    if (!pages.length) return;
    setViewPages((prev) => {
      revokePagesRasters(prev);
      return pages;
    });
    setActivePageIdx(0);
    applySceneViewSnapshot(pages[0].snapshot, false);
    setCamVersion((v) => v + 1);
  }, [model, currentPage, displayMode, renderMode, projection, layout, pdfContentAspect, t, hasVisibleDims, calloutsVisible, hasAnyCallouts, manualExplode.trails]);

  const moveActivePage = (dir: -1 | 1) => {
    const targetIdx = activePageIdx + dir;
    if (targetIdx < 0 || targetIdx >= viewPages.length) return;
    syncLiveToCurrentPage();
    setViewPages((prev) => {
      const copy = [...prev];
      const [item] = copy.splice(activePageIdx, 1);
      copy.splice(targetIdx, 0, item);
      return copy;
    });
    setActivePageIdx(targetIdx);
  };

  const removeActivePage = () => {
    if (viewPages.length <= 1) return;
    const nextIdx = Math.max(0, activePageIdx - 1);
    setViewPages((prev) => {
      const removed = prev[activePageIdx];
      if (removed?.raster) URL.revokeObjectURL(removed.raster.url);
      const copy = prev.filter((_, i) => i !== activePageIdx);
      const nextTarget = copy[nextIdx];
      if (nextTarget) applySceneViewSnapshot(nextTarget.snapshot, false);
      return copy;
    });
    setActivePageIdx(nextIdx);
    setCamVersion((v) => v + 1);
  };

  /** 立即刷新当前页的矢量/高清预览 */
  const refreshPreviewNow = useCallback(
    (waitLayoutFrames = false) => {
      window.clearTimeout(settleTimerRef.current);
      setCamAdjusting(false);
      const trigger = () => {
        setCamVersion((v) => v + 1);
        setViewPages((prev) =>
          prev.map((p, idx) => {
            if (idx !== activePageIdx) return p;
            if (p.raster) URL.revokeObjectURL(p.raster.url);
            const snap = captureCurrentSceneViewSnapshot(p.viewInfo, p.snapshot.id, p.notes);
            return {
              ...p,
              snapshot: snap ?? p.snapshot,
              viewInfo: p.autoNamed ? computeAutoViewText() : p.viewInfo,
              rawArt: null,
              raster: null,
            };
          }),
        );
      };
      if (waitLayoutFrames) {
        requestAnimationFrame(() => requestAnimationFrame(trigger));
      } else {
        trigger();
      }
    },
    [activePageIdx, computeAutoViewText],
  );

  const switchStandardView = useCallback(
    (v: StandardView) => {
      if (showingBomOnStage) setPreviewBomIdx(null);
      const wasQuad = layout === 'quad';
      if (wasQuad) setPdfLayout('single');
      setPdfStandardView(v, pdfContentAspect);
      refreshPreviewNow(wasQuad);
    },
    [showingBomOnStage, layout, pdfContentAspect, refreshPreviewNow],
  );

  const togglePdfQuad = useCallback(() => {
    if (!model || model.flat) return;
    if (showingBomOnStage) setPreviewBomIdx(null);
    setPdfLayout(layout === 'quad' ? 'single' : 'quad');
    refreshPreviewNow(true);
  }, [model, showingBomOnStage, layout, refreshPreviewNow]);

  // ── 快捷键
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        handleClose();
        return;
      }
      if (showingBomOnStage || !model || model.flat) return;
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
  }, [open, showingBomOnStage, model, projection, activeAspect, switchStandardView, refreshPreviewNow, togglePdfQuad, handleClose]);

  const viewPartLabels = useMemo(() => {
    if (!open || showingBomOnStage || !model || model.flat || tile <= 0.5 || !partsReport) return [];
    return getViewPartLabelsForPdf(overviewLabelMode, quad ? undefined : pdfContentAspect);
  }, [open, showingBomOnStage, model, tile, partsReport, overviewLabelMode, quad, pdfContentAspect, camVersion, currentPage?.rawArt, currentPage?.raster]);

  const optimizedArt = useMemo(() => {
    if (showingBomOnStage || contentMode !== 'vector' || !currentPage?.rawArt) return null;
    return optimizeLineArtForPdf(currentPage.rawArt, lineConfig);
  }, [showingBomOnStage, contentMode, currentPage?.rawArt, lineConfig.simplify, lineConfig.weightMode, lineConfig.lineWidthPt, lineConfig.silhouetteWidthPt, lineConfig.tangentWidthRatio]);

  const currentPageText = `${activePageIdx + 1} / ${totalBookletPages}`;

  const vectorPreview = useMemo(() => {
    if (showingBomOnStage || contentMode !== 'vector' || !optimizedArt) return null;
    return lineArtToPreviewSvg(optimizedArt, lineConfig.lineWidthPt, {
      page: pageSpec,
      line: lineConfig,
      frame: activeFrameConfig,
      frameLabels,
      pageText: currentPageText,
      showDimensions: lineConfig.showDimensions,
      showCallouts: currentPage?.showCallouts ?? true,
      showTrails: currentPage?.showTrails ?? true,
      partLabels: viewPartLabels,
    });
  }, [showingBomOnStage, contentMode, optimizedArt, lineConfig, pageSpec, activeFrameConfig, frameLabels, currentPageText, currentPage?.showCallouts, currentPage?.showTrails, viewPartLabels]);

  const buildImageSheetSvg = useCallback(
    (url: string, imgW: number, imgH: number, withPartLabels = true) => {
      const { pw, ph, marginPt } = resolvedPage;
      const frameLayout = buildPdfFrameLayout(pw, ph, marginPt, activeFrameConfig, frameLabels, currentPageText);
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
    [resolvedPage, activeFrameConfig, frameLabels, currentPageText, viewPartLabels],
  );

  const rasterPreviewSvg = useMemo(() => {
    if (showingBomOnStage || contentMode !== 'raster' || !currentPage?.raster) return null;
    return buildImageSheetSvg(currentPage.raster.url, currentPage.raster.width, currentPage.raster.height, true);
  }, [showingBomOnStage, contentMode, currentPage?.raster, buildImageSheetSvg]);

  const liveSheetSvg = useMemo(() => {
    if (showingBomOnStage || !liveShot) return null;
    return buildImageSheetSvg(liveShot.url, liveShot.width, liveShot.height, false);
  }, [showingBomOnStage, liveShot, buildImageSheetSvg]);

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

  const onCameraChanged = useCallback(() => {
    setCamAdjusting(true);
    requestLiveShot();
    window.clearTimeout(settleTimerRef.current);
    settleTimerRef.current = window.setTimeout(() => {
      refreshPreviewNow(false);
    }, 320);
  }, [requestLiveShot, refreshPreviewNow]);

  useEffect(() => {
    if (camAdjusting || loadingPreview || !liveShot) return;
    const ready = contentMode === 'vector' ? !!currentPage?.rawArt : !!currentPage?.raster;
    if (!ready) return;
    setLiveShot((prev) => {
      if (prev) URL.revokeObjectURL(prev.url);
      return null;
    });
  }, [camAdjusting, loadingPreview, liveShot, contentMode, currentPage?.rawArt, currentPage?.raster]);

  useEffect(() => {
    if (open) return;
    window.clearTimeout(settleTimerRef.current);
    setLiveShot((prev) => {
      if (prev) URL.revokeObjectURL(prev.url);
      return null;
    });
  }, [open]);

  const viewportPxPerScreenPx = useCallback(() => {
    const vp = getPdfViewportSize();
    const { pw, ph, marginPt } = resolvedPage;
    const rect = buildPdfFrameLayout(pw, ph, marginPt, activeFrameConfig, frameLabels, '1 / 1').contentRect;
    const s = Math.min(rect.w / Math.max(1, vp.width), rect.h / Math.max(1, vp.height)) * PT_TO_PX * zoom;
    return s > 1e-6 ? 1 / s : 1;
  }, [resolvedPage, activeFrameConfig, frameLabels, zoom]);

  // ── BOM 多页实时渲染（独立 BOM 模式，或视图图册开启 appendBom）
  const bomRenderSeq = useRef(0);
  useEffect(() => {
    if (!open || (!isBom && !appendBom) || !partsReport) return;
    const seq = ++bomRenderSeq.current;
    const bomFrame: PdfFrameConfig = {
      ...activeFrameConfig,
      viewInfo: t('bom.title'),
      notes: bomNotes,
    };
    const timer = window.setTimeout(() => {
      void buildBomPdfPages({
        title: productName,
        overview: bomOverview.blob,
        overviewAnchors: bomOverview.anchors,
        page: pageSpec,
        frame: bomFrame,
        frameLabels,
        bom: bomOptions,
        renderScale: 1.75,
        pageNumberOffset: isBom ? 0 : viewPages.length,
      }).then((res) => {
        if (seq !== bomRenderSeq.current || !res) return;
        setBomRendered(res);
        setBomPageIndex((prev) => Math.min(prev, Math.max(0, res.pages.length - 1)));
        setPreviewBomIdx((prev) => (prev === null ? null : Math.min(prev, Math.max(0, res.pages.length - 1))));
      });
    }, 90);
    return () => window.clearTimeout(timer);
  }, [open, isBom, appendBom, partsReport, productName, bomOverview, pageSpec, activeFrameConfig, bomNotes, frameLabels, bomOptions, viewPages.length, t]);

  // ── 把当前预览的 BOM 页 Canvas 挂载到纸张预览容器
  const effectiveBomIdx = isBom ? bomPageIndex : (previewBomIdx ?? 0);
  useEffect(() => {
    const host = bomCanvasHostRef.current;
    if (!host || !showingBomOnStage) return;
    host.innerHTML = '';
    const page = bomRendered?.pages[effectiveBomIdx];
    if (!page) return;
    page.canvas.className = 'pdf-page-canvas';
    host.appendChild(page.canvas);
  }, [showingBomOnStage, bomRendered, effectiveBomIdx]);

  // ── 自动适应页面缩放
  const fitZoom = useMemo(() => {
    const pageCssW = resolvedPage.pw * PT_TO_PX;
    const pageCssH = resolvedPage.ph * PT_TO_PX;
    const availW = Math.max(120, stageSize.w - 64);
    const availH = Math.max(120, stageSize.h - 156);
    return Math.max(MIN_ZOOM, Math.min(1.5, Math.min(availW / pageCssW, availH / pageCssH)));
  }, [resolvedPage.pw, resolvedPage.ph, stageSize.w, stageSize.h]);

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
    if ((e.target as HTMLElement).closest('button, input, .pdf-view-toolbar, .pdf-page-pills, .pdf-booklet-strip')) return;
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

  // ── 偏好更新辅助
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

  // ── 最终导出单个多页合并 PDF（支持任意数量矢量线稿页 + 渲染图像页 + 末尾 BOM 清单页合一）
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
            frame: activeFrameConfig,
            frameLabels,
            bom: bomOptions,
          },
          fileBase,
        );
        handleClose();
        return;
      }

      // 先确保当前正在编辑的活动页相机状态已同步进列表
      const pagesSnapshot = viewPages.map((p, idx) => {
        if (idx === activePageIdx && !showingBomOnStage) {
          const snap = captureCurrentSceneViewSnapshot(p.viewInfo, p.snapshot.id, p.notes);
          return snap ? { ...p, snapshot: snap } : p;
        }
        return p;
      });

      // 若勾选了附带 BOM，先渲染高清 BOM 页以确定精确总页数
      let highResBom: RenderedBomPages | null = null;
      if (appendBom) {
        if (!getState().partsReport) await ensurePartsReportForPdf();
        const bomFrame: PdfFrameConfig = {
          ...activeFrameConfig,
          viewInfo: t('bom.title'),
          notes: bomNotes,
        };
        // 先跑一次拿 BOM 页数，从而算出精确的 totalPages
        const preBom = await buildBomPdfPages({
          title: productName,
          overview: bomOverview.blob,
          overviewAnchors: bomOverview.anchors,
          page: pageSpec,
          frame: bomFrame,
          frameLabels,
          bom: bomOptions,
          renderScale: 2.5,
          pageNumberOffset: pagesSnapshot.length,
        });
        highResBom = preBom;
      }

      const finalTotalPages = pagesSnapshot.length + (highResBom?.pages.length ?? 0);
      const compiled: CompiledPdfPage[] = [];

      for (let i = 0; i < pagesSnapshot.length; i++) {
        const pg = pagesSnapshot[i];
        const pgFrame: PdfFrameConfig = {
          ...activeFrameConfig,
          viewInfo: pg.viewInfo,
          notes: pg.notes,
        };
        const pgText = `${i + 1} / ${finalTotalPages}`;
        const pgIsQuad = pg.snapshot.layout === 'quad';
        const pgAspect = pgIsQuad ? undefined : pdfContentAspect;

        if (pg.contentMode === 'vector') {
          let raw = pg.rawArt;
          if (!raw) {
            const layoutChanged = pg.snapshot.layout && pg.snapshot.layout !== getState().layout;
            applySceneViewSnapshot(pg.snapshot, false);
            if (layoutChanged) await waitTwoFrames();
            raw = extractRawLineArtForPdf(pgAspect);
          }
          if (!raw) continue;
          const pgLineCfg: PdfLineConfig = {
            ...lineConfig,
            showDimensions: pg.showDimensions,
          };
          const optArt = optimizeLineArtForPdf(raw, pgLineCfg);
          compiled.push(
            compileLineArtPdfPage(optArt, pgLineCfg.lineWidthPt, {
              page: pageSpec,
              line: pgLineCfg,
              frame: pgFrame,
              frameLabels,
              pageText: pgText,
              showDimensions: pg.showDimensions,
              showCallouts: pg.showCallouts,
              showTrails: pg.showTrails,
              partLabels: i === activePageIdx ? viewPartLabels : undefined,
            }),
          );
        } else {
          let blob = pg.raster?.blob ?? null;
          if (!blob) {
            const layoutChanged = pg.snapshot.layout && pg.snapshot.layout !== getState().layout;
            applySceneViewSnapshot(pg.snapshot, false);
            if (layoutChanged) await waitTwoFrames();
            const cap = await captureRasterForPdf(pgAspect);
            blob = cap?.blob ?? null;
          }
          if (!blob) continue;
          compiled.push(
            await compileImagePdfPage(blob, {
              page: pageSpec,
              frame: pgFrame,
              frameLabels,
              pageText: pgText,
              partLabels: i === activePageIdx ? viewPartLabels : undefined,
            }),
          );
        }
      }

      if (highResBom) {
        for (const bp of highResBom.pages) {
          const jpg = await bp.jpeg();
          compiled.push(compileFullBleedJpegPage(jpg, highResBom.pw, highResBom.ph));
        }
      }

      if (compiled.length > 0) {
        const docTitle = frameEnabled && productName.trim() ? productName.trim() : fileBase;
        await saveCompiledBookletPdf(compiled, fileBase, docTitle);
      }
      handleClose();
    } finally {
      setExporting(false);
    }
  };

  if (!open || !model) return null;

  const pageCssW = resolvedPage.pw * PT_TO_PX;
  const pageCssH = resolvedPage.ph * PT_TO_PX;
  const totalBomPages = bomRendered?.pages.length ?? 1;
  const paperSummary = `${paperSize === 'custom' ? t('pdf.paperCustom') : paperSize} ${t(resolvedPage.orientation === 'landscape' ? 'pdf.orientLandscape' : 'pdf.orientPortrait')} · ${Math.round(resolvedPage.widthMm)} × ${Math.round(resolvedPage.heightMm)} mm`;
  const badgeLabel = showingBomOnStage
    ? t('pdf.badgeBom')
    : contentMode === 'vector'
      ? t('pdf.badgeVector')
      : t('pdf.badgeRaster');

  return (
    <div className="pdf-studio-overlay" role="dialog" aria-modal="true" aria-label={t(isBom ? 'pdf.titleBom' : 'pdf.titleView')}>
      {/* 顶栏 */}
      <div className="pdf-studio-bar">
        <div className="pdf-bar-left">
          <IconButton label={t('common.close')} onClick={handleClose} tipSide="bottom" className="sm">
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
            {!showingBomOnStage && contentMode === 'vector' && (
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
            disabled={
              exporting ||
              loadingPreview ||
              camAdjusting ||
              (isBom && !partsReport) ||
              (!isBom && !showingBomOnStage && contentMode === 'vector' && !optimizedArt) ||
              (!isBom && !showingBomOnStage && contentMode === 'raster' && !currentPage?.raster)
            }
            onClick={() => void handleExport()}
          >
            <FileDown size={14} />
            <span>
              {exporting
                ? t('pdf.exporting')
                : !isBom && totalBookletPages > 1
                  ? t('pdf.exportBookletBtn', { count: totalBookletPages })
                  : t('pdf.exportBtn')}
            </span>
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
            if ((e.target as HTMLElement).closest('.pdf-view-toolbar, .pdf-booklet-strip')) return;
            if (cameraActive) {
              fitPdfView(activeAspect);
              refreshPreviewNow();
            } else resetToFit();
          }}
        >
          {(loadingPreview && !liveSheetSvg) || (showingBomOnStage && !partsReport) ? (
            <div className="pdf-stage-loading">
              <div className="spinner" />
              <span>{showingBomOnStage && partsAnalyzing !== null ? t('parts.analyzing') : t('pdf.preparing')}</span>
            </div>
          ) : (
            <div
              className="pdf-sheet-transform"
              style={{
                transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom})`,
              }}
            >
              <div className="pdf-paper-sheet" style={{ width: pageCssW, height: pageCssH }}>
                {showingBomOnStage ? (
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

          {!showingBomOnStage && (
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
                                applyPdfBookmark(bm);
                                patchActivePage({ snapshot: bm, viewInfo: bm.name, notes: bm.notes ?? '', autoNamed: false }, true);
                                refreshPreviewNow(wasQuad !== (bm.layout === 'quad'));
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

          {!showingBomOnStage && (camAdjusting || (loadingPreview && liveSheetSvg)) && (
            <div className="pdf-updating-badge">
              <div className="spinner sm" />
              <span>{t('pdf.updating')}</span>
            </div>
          )}

          {/* ─── 多角度多页面图册编排胶片轨道（底部悬浮） ─── */}
          {!isBom && !model.flat && (
            <div className="pdf-booklet-strip" onPointerDown={(e) => e.stopPropagation()} onDoubleClick={(e) => e.stopPropagation()}>
              <div className="pdf-booklet-pages">
                {viewPages.map((pg, idx) => {
                  const isCurrent = !showingBomOnStage && idx === activePageIdx;
                  return (
                    <button
                      key={pg.uid}
                      type="button"
                      className={cls('pdf-booklet-chip', isCurrent && 'on')}
                      onClick={() => selectViewPage(idx)}
                      title={pg.viewInfo || `${idx + 1}`}
                    >
                      <span className="pdf-booklet-num">{idx + 1}</span>
                      <span className="pdf-booklet-title">{pg.viewInfo || t('pdf.defaultPageTitle', { index: idx + 1 })}</span>
                      <span className="pdf-booklet-kind">{pg.contentMode === 'vector' ? 'VEC' : 'IMG'}</span>
                    </button>
                  );
                })}

                {appendBom &&
                  Array.from({ length: Math.max(1, bomRendered?.pages.length ?? 1) }, (_, j) => {
                    const pageNo = viewPages.length + j + 1;
                    const isCurrent = showingBomOnStage && (previewBomIdx ?? 0) === j;
                    return (
                      <button
                        key={`bom-${j}`}
                        type="button"
                        className={cls('pdf-booklet-chip is-bom', isCurrent && 'on')}
                        onClick={() => setPreviewBomIdx(j)}
                      >
                        <span className="pdf-booklet-num">{pageNo}</span>
                        <span className="pdf-booklet-title">{t('bom.title')}</span>
                        <span className="pdf-booklet-kind">BOM</span>
                      </button>
                    );
                  })}
              </div>

              <span className="pdf-tb-divider" />

              <button
                type="button"
                className="dim-mini-btn"
                onClick={handleAddViewPage}
                title={t('pdf.addPageTip')}
              >
                <FilePlus2 size={12} />
                <span>{t('pdf.addPage')}</span>
              </button>

              {modelBookmarks.length > 0 && (
                <Menu
                  align="end"
                  trigger={({ open: mOpen, toggle }) => (
                    <button type="button" className={cls('dim-mini-btn', mOpen && 'on')} onClick={toggle} title={t('pdf.importViewsTip')}>
                      <Layers size={12} />
                      <span>{t('pdf.importViews', { count: modelBookmarks.length })}</span>
                    </button>
                  )}
                >
                  {(closeMenu) => (
                    <>
                      <MenuItem
                        icon={<Layers size={14} />}
                        label={t('pdf.importAllViews', { count: modelBookmarks.length })}
                        onClick={() => {
                          handleImportAllBookmarks();
                          closeMenu();
                        }}
                      />
                      {modelBookmarks.map((bm) => (
                        <MenuItem
                          key={bm.id}
                          icon={<CopyPlus size={14} />}
                          label={`+ ${bm.name}`}
                          onClick={() => {
                            handleAppendBookmarkPage(bm);
                            closeMenu();
                          }}
                        />
                      ))}
                    </>
                  )}
                </Menu>
              )}

              <button
                type="button"
                className="dim-mini-btn"
                onClick={handleQuickFourAngles}
                title={t('pdf.quickAnglesTip')}
              >
                <Sparkles size={12} />
                <span>{t('pdf.quickAngles')}</span>
              </button>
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
          {/* ─── 区块 0：多页图册与当前页专属控制（三维视图模式下提供） ─── */}
          {!isBom && !model.flat && (
            <section className="pdf-sec">
              <div className="pdf-sec-head">
                <BookOpen size={14} />
                <b>{t('pdf.sectionBooklet')}</b>
                <div className="spacer" />
                <span className="muted">{t('pdf.pageOf', { page: showingBomOnStage ? viewPages.length + effectiveBomIdx + 1 : activePageIdx + 1, total: totalBookletPages })}</span>
              </div>

              {!showingBomOnStage && viewPages.length > 1 && (
                <div className="pdf-field-row">
                  <span className="pdf-label">{t('pdf.currentPageOps')}</span>
                  <div className="pdf-page-ops">
                    <IconButton
                      label={t('pdf.movePagePrev')}
                      disabled={activePageIdx <= 0}
                      onClick={() => moveActivePage(-1)}
                      tipSide="top"
                      className="sm"
                    >
                      <ArrowLeft size={13} />
                    </IconButton>
                    <IconButton
                      label={t('pdf.movePageNext')}
                      disabled={activePageIdx >= viewPages.length - 1}
                      onClick={() => moveActivePage(1)}
                      tipSide="top"
                      className="sm"
                    >
                      <ArrowRight size={13} />
                    </IconButton>
                    <IconButton
                      label={t('pdf.deletePage')}
                      onClick={removeActivePage}
                      tipSide="top"
                      className="sm"
                    >
                      <Trash2 size={13} />
                    </IconButton>
                  </div>
                </div>
              )}

              <div className="pdf-toggle-row">
                <button
                  type="button"
                  className={cls('toggle-chip', appendBom && 'on')}
                  aria-pressed={appendBom}
                  onClick={() => {
                    const next = !appendBom;
                    setAppendBom(next);
                    if (!next) setPreviewBomIdx(null);
                  }}
                >
                  <ListChecks size={13} />
                  <span>{t('pdf.appendBomInBooklet')}</span>
                </button>
              </div>
              <div className="pdf-hint-text">{t('pdf.bookletHint')}</div>
            </section>
          )}

          {/* ─── 区块 1：线条控制（视图页）或 清单与名称选项（BOM 页）─── */}
          {!showingBomOnStage ? (
            <>
              <section className="pdf-sec">
                <div className="pdf-sec-head">
                  <SlidersHorizontal size={14} />
                  <b>{t('pdf.sectionContent')}</b>
                </div>

                {!model.flat && currentPage && (
                  <div className="pdf-field-row">
                    <span className="pdf-label">{t('pdf.contentMode')}</span>
                    <Segmented<'vector' | 'raster'>
                      size="sm"
                      value={currentPage.contentMode}
                      onChange={(m) => patchActivePage({ contentMode: m }, false)}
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
                      {hasVisibleDims && currentPage && (
                        <button
                          type="button"
                          className={cls('toggle-chip', currentPage.showDimensions && 'on')}
                          aria-pressed={currentPage.showDimensions}
                          onClick={() => patchActivePage({ showDimensions: !currentPage.showDimensions })}
                        >
                          <span>{t('pdf.showDimensions')}</span>
                        </button>
                      )}
                      {hasAnyCallouts && currentPage && (
                        <button
                          type="button"
                          className={cls('toggle-chip', currentPage.showCallouts && 'on')}
                          aria-pressed={currentPage.showCallouts}
                          onClick={() => patchActivePage({ showCallouts: !currentPage.showCallouts })}
                        >
                          <span>{t('pdf.showCallouts')}</span>
                        </button>
                      )}
                    </div>
                  </>
                )}
              </section>

              {!model.flat && tile > 0.5 && partsReport && (
                <section className="pdf-sec">
                  <div className="pdf-sec-head">
                    <Tag size={14} />
                    <b>{t('pdf.sectionParts')}</b>
                  </div>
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

          {/* ─── 区块 3：工程框架模板（视图名称与备注按页独立保存）─── */}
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
                    <input
                      className="text-input"
                      value={showingBomOnStage ? t('bom.title') : (currentPage?.viewInfo ?? '')}
                      readOnly={showingBomOnStage}
                      onChange={(e) => patchActivePage({ viewInfo: e.target.value, autoNamed: false })}
                    />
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
                    value={showingBomOnStage ? bomNotes : (currentPage?.notes ?? '')}
                    placeholder={t('pdf.fieldNotesPh')}
                    onChange={(e) =>
                      showingBomOnStage ? setBomNotes(e.target.value) : patchActivePage({ notes: e.target.value })
                    }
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
