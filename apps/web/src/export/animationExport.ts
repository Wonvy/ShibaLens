import { clampAssemblySpeed, type AssemblyConfig, type AssemblyState, type Viewer } from '@shibalens/core';
import { drawAssemblyCaption, type AssemblyTextStyle } from './assemblyOverlay';
import { GifWriter } from './gif';

export type AnimationExportFormat = 'gif' | 'webm';

export interface AssemblyExportStepMeta {
  name: string;
  description: string;
}

export interface ExportAssemblyOptions {
  viewer: Viewer;
  config: AssemblyConfig;
  steps: AssemblyExportStepMeta[];
  format: AnimationExportFormat;
  width: number;
  fps: number;
  /** 播放倍速（默认 1） */
  speed?: number;
  loop: boolean;
  showText: boolean;
  textStyle: AssemblyTextStyle;
  completedTitle: string;
  completedDescription: string;
  signal?: AbortSignal;
  onProgress?: (ratio: number) => void;
}

export function webmExportSupported(): boolean {
  if (typeof window === 'undefined' || typeof MediaRecorder === 'undefined') return false;
  return (
    MediaRecorder.isTypeSupported('video/webm;codecs=vp9') ||
    MediaRecorder.isTypeSupported('video/webm;codecs=vp8') ||
    MediaRecorder.isTypeSupported('video/webm')
  );
}

function pickWebmMime(): string {
  for (const mime of ['video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/webm']) {
    if (typeof MediaRecorder !== 'undefined' && MediaRecorder.isTypeSupported(mime)) return mime;
  }
  return 'video/webm';
}

function yieldTick(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function buildOverlayPayload(
  state: AssemblyState,
  steps: AssemblyExportStepMeta[],
  opts: Pick<ExportAssemblyOptions, 'textStyle' | 'completedTitle' | 'completedDescription'>,
  anchor: { x: number; y: number; visible: boolean } | null,
) {
  if (state.completed) {
    return {
      badge: `${state.totalSteps} / ${state.totalSteps}`,
      title: opts.completedTitle,
      description: opts.completedDescription,
      progress: state.progress,
      style: opts.textStyle,
      anchor: null,
      completed: true,
    };
  }
  if (state.stepIndex < 0 || state.stepIndex >= steps.length) return null;
  const step = steps[state.stepIndex];
  if (!step) return null;
  return {
    badge: `${state.stepIndex + 1} / ${state.totalSteps}`,
    title: step.name,
    description: step.description,
    progress: state.progress,
    style: opts.textStyle,
    anchor,
    completed: false,
  };
}

export function computeExportTiming(
  baseDuration: number,
  fps: number,
  speed: number,
  format: AnimationExportFormat,
): {
  clampedFps: number;
  speed: number;
  baseDuration: number;
  effectiveDuration: number;
  frameCount: number;
  frameDelayMs: number;
} {
  const clampedFps = Math.max(5, Math.min(30, Math.round(fps)));
  const safeSpeed = clampAssemblySpeed(speed);
  const safeBase = Math.max(0.1, baseDuration);
  const effectiveDuration = Math.max(0.1, safeBase / safeSpeed);
  // 限制最大帧数，防止超长动画在导出 GIF 时内存或耗时失控
  const rawFrames = Math.max(2, Math.round(effectiveDuration * clampedFps));
  const maxFrames = format === 'gif' ? 360 : 900;
  const frameCount = Math.min(rawFrames, maxFrames);
  const frameDelayMs = (effectiveDuration * 1000) / frameCount;
  return { clampedFps, speed: safeSpeed, baseDuration: safeBase, effectiveDuration, frameCount, frameDelayMs };
}

/**
 * 离线逐帧导出装配动画（支持 GIF89a 与 WebM 视频）。
 * 每一帧同步渲染 3D 视口并按需叠加当前零件/分组的名称、说明与引线标注。
 */
export async function exportAssemblyBlob(options: ExportAssemblyOptions): Promise<Blob> {
  const { viewer, config, steps, format, width, fps, speed = 1, loop, showText, signal, onProgress } = options;
  if (!config.steps.length) throw new Error('No enabled parts to export');

  const session = viewer.beginAssemblyCapture(config, width);
  if (!session) throw new Error('Unable to initialize assembly capture');

  const canvas = document.createElement('canvas');
  canvas.width = session.width;
  canvas.height = session.height;
  const ctx = canvas.getContext('2d', { willReadFrequently: format === 'gif' });
  if (!ctx) {
    session.finish();
    throw new Error('Canvas 2D context unavailable');
  }

  const { clampedFps, baseDuration, frameCount, frameDelayMs } = computeExportTiming(session.duration, fps, speed, format);

  const renderFrameAt = (index: number) => {
    const denom = loop ? frameCount : Math.max(1, frameCount - 1);
    const t = frameCount <= 1 ? 0 : (index / denom) * baseDuration;
    const { state, anchor } = session.renderAt(t, ctx);
    if (showText) {
      const payload = buildOverlayPayload(state, steps, options, anchor);
      if (payload) {
        drawAssemblyCaption(ctx, session.width, session.height, payload, session.background);
      }
    }
  };

  try {
    if (format === 'gif') {
      const writer = new GifWriter(session.width, session.height, { loop, dither: true });
      for (let i = 0; i < frameCount; i++) {
        if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
        renderFrameAt(i);
        const imageData = ctx.getImageData(0, 0, session.width, session.height);
        writer.addFrame(imageData.data, frameDelayMs);
        onProgress?.((i + 1) / frameCount);
        await yieldTick();
      }
      if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
      return writer.finishBlob();
    }

    // WebM 视频导出
    if (!webmExportSupported()) {
      throw new Error('WebM video export is not supported in this browser');
    }
    const mimeType = pickWebmMime();
    const stream = canvas.captureStream(clampedFps);
    const recorder = new MediaRecorder(stream, {
      mimeType,
      videoBitsPerSecond: Math.max(2_000_000, Math.round(session.width * session.height * clampedFps * 0.22)),
    });
    const chunks: BlobPart[] = [];
    recorder.ondataavailable = (ev) => {
      if (ev.data && ev.data.size > 0) chunks.push(ev.data);
    };
    const stopped = new Promise<Blob>((resolve, reject) => {
      recorder.onerror = () => reject(new Error('MediaRecorder error'));
      recorder.onstop = () => resolve(new Blob(chunks, { type: mimeType }));
    });

    recorder.start();
    const targetIntervalMs = Math.max(16, Math.round(frameDelayMs));
    try {
      for (let i = 0; i < frameCount; i++) {
        if (signal?.aborted) {
          recorder.stop();
          throw new DOMException('Aborted', 'AbortError');
        }
        const t0 = performance.now();
        renderFrameAt(i);
        onProgress?.((i + 1) / frameCount);
        const spent = performance.now() - t0;
        const wait = Math.max(4, targetIntervalMs - spent);
        await sleep(wait);
      }
      recorder.stop();
      return await stopped;
    } finally {
      for (const track of stream.getTracks()) track.stop();
    }
  } finally {
    session.finish();
  }
}
