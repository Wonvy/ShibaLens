/**
 * CAD 线型（LTYPE）虚线 / 点划线切分。
 */
import type { DrawingLType } from './ir';
import type { Pt3 } from './geometry';

const MAX_DASH_SUBSEGS_PER_POLYLINE = 800;

/**
 * 把连续折线按 CAD 线型 pattern 切分为实线段列表（成对端点）。
 * 若线型为 CONTINUOUS、pattern 为空或周期相对图纸过小导致爆炸，直接按实线输出。
 */
export function applyLineTypeSegments(
  pts: Pt3[],
  closed: boolean,
  ltype: DrawingLType | undefined,
  scale: number,
  drawingExtent: number,
): Pt3[] {
  const n = pts.length;
  if (n < 2) return [];
  const segCount = closed && n > 2 ? n : n - 1;

  const plain = (): Pt3[] => {
    const out: Pt3[] = [];
    for (let i = 0; i < segCount; i++) {
      out.push(pts[i], pts[(i + 1) % n]);
    }
    return out;
  };

  if (!ltype || !ltype.pattern.length || scale <= 0) return plain();
  const pat = ltype.pattern.map((v) => v * scale);
  const cycle = pat.reduce((s, v) => s + Math.abs(v), 0);
  if (cycle <= 0 || (drawingExtent > 0 && cycle < drawingExtent * 2e-5)) return plain();

  // 估算总长度，防止超密虚线耗尽内存
  let totalLen = 0;
  for (let i = 0; i < segCount; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % n];
    totalLen += Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
  }
  if (totalLen / cycle > MAX_DASH_SUBSEGS_PER_POLYLINE) return plain();

  const out: Pt3[] = [];
  let patIdx = 0;
  let patRemain = Math.abs(pat[0]);
  let isDraw = pat[0] >= 0;
  const dotLen = Math.max(cycle * 0.015, 1e-4);

  for (let i = 0; i < segCount; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % n];
    const dx = b[0] - a[0];
    const dy = b[1] - a[1];
    const dz = b[2] - a[2];
    const segLen = Math.hypot(dx, dy, dz);
    if (segLen < 1e-10) continue;

    let cursor = 0;
    while (cursor < segLen - 1e-10) {
      if (patRemain <= 1e-10) {
        // 点元素（0 长度）
        if (pat[patIdx] === 0) {
          const t0 = cursor / segLen;
          const t1 = Math.min(1, (cursor + dotLen) / segLen);
          out.push(
            [a[0] + dx * t0, a[1] + dy * t0, a[2] + dz * t0],
            [a[0] + dx * t1, a[1] + dy * t1, a[2] + dz * t1],
          );
        }
        patIdx = (patIdx + 1) % pat.length;
        isDraw = pat[patIdx] >= 0;
        patRemain = Math.abs(pat[patIdx]);
        if (patRemain <= 1e-10 && pat[patIdx] === 0) continue;
      }

      const step = Math.min(segLen - cursor, patRemain);
      if (isDraw && step > 1e-10) {
        const t0 = cursor / segLen;
        const t1 = (cursor + step) / segLen;
        out.push(
          [a[0] + dx * t0, a[1] + dy * t0, a[2] + dz * t0],
          [a[0] + dx * t1, a[1] + dy * t1, a[2] + dz * t1],
        );
      }
      cursor += step;
      patRemain -= step;
    }
  }
  return out;
}
