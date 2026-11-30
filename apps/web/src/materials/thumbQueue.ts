import type { MaterialDef } from '@shibalens/core';
import { materialThumbnail, peekMaterialThumbnail } from '../actions';

interface Job {
  def: MaterialDef;
  signal?: AbortSignal;
  resolve: (url: string) => void;
}

const queue: Job[] = [];
let running = false;

/** 等两帧绘制完成，确保标签页切换和加载进度条先渲染出来 */
export function nextPaint(): Promise<void> {
  return new Promise((resolve) => {
    requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
  });
}

async function drain(): Promise<void> {
  if (running) return;
  running = true;
  try {
    while (queue.length) {
      const job = queue.shift()!;
      if (job.signal?.aborted) {
        job.resolve('');
        continue;
      }
      try {
        const url = await materialThumbnail(job.def);
        job.resolve(job.signal?.aborted ? '' : url);
      } catch {
        job.resolve('');
      }
      if (queue.length) await new Promise((r) => setTimeout(r, 0));
    }
  } finally {
    running = false;
  }
}

export function renderThumbnailQueued(def: MaterialDef, signal?: AbortSignal): Promise<string> {
  if (signal?.aborted) return Promise.resolve('');
  const hit = peekMaterialThumbnail(def);
  if (hit) return Promise.resolve(hit);
  return new Promise((resolve) => {
    queue.push({ def, signal, resolve });
    void drain();
  });
}
