import { runMultiStrategyNesting, type SerializablePart } from './nestingCore';
import type { NestingOptions, NestingPlanCandidate, NestingProgress } from './types';

export interface NestingWorkerRequest {
  parts: SerializablePart[];
  options: NestingOptions;
}

export type NestingWorkerResponse =
  | { type: 'progress'; progress: NestingProgress }
  | { type: 'done'; topPlans: NestingPlanCandidate[] }
  | { type: 'error'; message: string };

self.addEventListener('message', (e: MessageEvent<NestingWorkerRequest>) => {
  try {
    const { parts, options } = e.data;
    const { topPlans } = runMultiStrategyNesting(parts, options, (progress) => {
      self.postMessage({ type: 'progress', progress } satisfies NestingWorkerResponse);
    });
    self.postMessage({ type: 'done', topPlans } satisfies NestingWorkerResponse);
  } catch (err) {
    self.postMessage({
      type: 'error',
      message: err instanceof Error ? err.message : String(err),
    } satisfies NestingWorkerResponse);
  }
});
