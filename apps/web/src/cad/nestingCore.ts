import { boxesOverlap, pointToSegmentDist, segmentSegmentIntersection } from './geometry2d';
import type {
  BBox,
  NestingCutMode,
  NestingOptions,
  NestingPlanCandidate,
  NestingPlacement,
  NestingProgress,
  NestingResult,
  NestingRotationMode,
  NestingStrategyKey,
  Vec2,
} from './types';

export interface PartShape {
  /** 平移到局部 (0, 0) 的外轮廓线段 */
  localSegs: [Vec2, Vec2][];
  /** 平移到局部 (0, 0) 的外轮廓闭合多边形 */
  localPolys: Vec2[][];
  /** 足够大且无内部特征冲突的闭合内孔多边形（供孔内套裁使用） */
  innerHoles: Vec2[][];
  fillRatio: number;
  isNonRect: boolean;
  /** 最小外接矩形对齐角（弧度，[0, π)） */
  bestAngleRad: number;
  orientedW: number;
  orientedH: number;
}

export interface SerializablePart {
  entityIds: number[];
  layer: string;
  grainLocked: boolean;
  bbox: BBox;
  width: number;
  height: number;
  area: number;
  shape: PartShape;
}

interface WorkingPart {
  orig: SerializablePart;
  width: number;
  height: number;
  area: number;
  grainLocked: boolean;
  baseAngleRad: number;
  localSegs: [Vec2, Vec2][];
  localPolys: Vec2[][];
  innerHoles: Vec2[][];
  isNonRect: boolean;
}

interface FreeRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

type RotSteps = 0 | 1 | 2 | 3;

interface InternalPlacement {
  partIdx: number;
  sheetIndex: number;
  x: number;
  y: number;
  w: number;
  h: number;
  rotSteps: RotSteps;
  /** 绝对角度（弧度，含任意角主轴对齐 + 90° 倍数旋转） */
  angleRad: number;
}

interface SheetScore {
  unplacedCount: number;
  sheetCount: number;
  wasteScore: number;
  lastUsedW: number;
  lastUsedH: number;
  remnantW: number;
  remnantH: number;
  largestRemnantArea: number;
}

interface InternalSolution {
  placements: InternalPlacement[];
  unplaced: number[];
  sheetCount: number;
  score: SheetScore;
  isGuillotine: boolean;
}

interface TransformedShape {
  bbox: BBox;
  segs: [Vec2, Vec2][];
  polys: Vec2[][];
  holes: Vec2[][];
}

type SortOrder =
  | 'areaDesc'
  | 'maxSideDesc'
  | 'minSideDesc'
  | 'perimeterDesc'
  | 'heightDesc'
  | 'widthDesc'
  | 'aspectDesc'
  | 'diffSideDesc'
  | 'dimMatchGroup';

type MaxRectsHeuristic = 'bssf' | 'blsf' | 'baf' | 'cp' | 'bl' | 'lb';
type GuillotineSplitRule = 'sas' | 'las' | 'minArea' | 'maxArea';

export function padBox(b: BBox, pad: number): BBox {
  return {
    minX: b.minX - pad,
    minY: b.minY - pad,
    maxX: b.maxX + pad,
    maxY: b.maxY + pad,
  };
}

export function pointInPolygon(pt: Vec2, poly: Vec2[]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const xi = poly[i].x;
    const yi = poly[i].y;
    const xj = poly[j].x;
    const yj = poly[j].y;
    const intersect = yi > pt.y !== yj > pt.y && pt.x < ((xj - xi) * (pt.y - yi)) / (yj - yi + 1e-18) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

export function segmentsIntersectOrTouch(segsA: [Vec2, Vec2][], segsB: [Vec2, Vec2][], tol: number): boolean {
  for (const [a1, a2] of segsA) {
    const aMinX = Math.min(a1.x, a2.x) - tol;
    const aMaxX = Math.max(a1.x, a2.x) + tol;
    const aMinY = Math.min(a1.y, a2.y) - tol;
    const aMaxY = Math.max(a1.y, a2.y) + tol;

    for (const [b1, b2] of segsB) {
      if (
        Math.max(b1.x, b2.x) < aMinX ||
        Math.min(b1.x, b2.x) > aMaxX ||
        Math.max(b1.y, b2.y) < aMinY ||
        Math.min(b1.y, b2.y) > aMaxY
      ) {
        continue;
      }
      if (segmentSegmentIntersection(a1, a2, b1, b2)) return true;
      if (
        pointToSegmentDist(a1, b1, b2).dist <= tol ||
        pointToSegmentDist(a2, b1, b2).dist <= tol ||
        pointToSegmentDist(b1, a1, a2).dist <= tol ||
        pointToSegmentDist(b2, a1, a2).dist <= tol
      ) {
        return true;
      }
    }
  }
  return false;
}

function rotatePointOrigin(p: Vec2, angleRad: number): Vec2 {
  const c = Math.cos(angleRad);
  const s = Math.sin(angleRad);
  return { x: p.x * c - p.y * s, y: p.x * s + p.y * c };
}

function rotateAndNormalizeShape(
  segs: [Vec2, Vec2][],
  polys: Vec2[][],
  holes: Vec2[][],
  angleRad: number,
  targetX: number,
  targetY: number,
): TransformedShape {
  const normAngle = ((angleRad % (Math.PI * 2)) + Math.PI * 2) % (Math.PI * 2);
  const nearZero = Math.abs(normAngle) < 1e-6 || Math.abs(normAngle - Math.PI * 2) < 1e-6;
  const rotPt = (p: Vec2): Vec2 => (nearZero ? { x: p.x, y: p.y } : rotatePointOrigin(p, normAngle));

  const rawSegs: [Vec2, Vec2][] = segs.map(([a, b]) => [rotPt(a), rotPt(b)]);
  const rawPolys: Vec2[][] = polys.map((poly) => poly.map(rotPt));
  const rawHoles: Vec2[][] = holes.map((poly) => poly.map(rotPt));

  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const [a, b] of rawSegs) {
    if (a.x < minX) minX = a.x;
    if (b.x < minX) minX = b.x;
    if (a.y < minY) minY = a.y;
    if (b.y < minY) minY = b.y;
    if (a.x > maxX) maxX = a.x;
    if (b.x > maxX) maxX = b.x;
    if (a.y > maxY) maxY = a.y;
    if (b.y > maxY) maxY = b.y;
  }

  const shiftX = Number.isFinite(minX) ? targetX - minX : targetX;
  const shiftY = Number.isFinite(minY) ? targetY - minY : targetY;
  const w = Number.isFinite(maxX - minX) ? maxX - minX : 0;
  const h = Number.isFinite(maxY - minY) ? maxY - minY : 0;

  return {
    bbox: { minX: targetX, minY: targetY, maxX: targetX + w, maxY: targetY + h },
    segs: rawSegs.map(([a, b]) => [
      { x: a.x + shiftX, y: a.y + shiftY },
      { x: b.x + shiftX, y: b.y + shiftY },
    ]),
    polys: rawPolys.map((poly) => poly.map((p) => ({ x: p.x + shiftX, y: p.y + shiftY }))),
    holes: rawHoles.map((poly) => poly.map((p) => ({ x: p.x + shiftX, y: p.y + shiftY }))),
  };
}

function buildWorkingParts(
  parts: SerializablePart[],
  rotMode: NestingRotationMode,
): WorkingPart[] {
  return parts.map((p) => {
    const useOriented =
      rotMode === 'free' &&
      !p.grainLocked &&
      Math.abs(p.shape.bestAngleRad) > 1e-4 &&
      p.shape.orientedW * p.shape.orientedH < 0.92 * p.width * p.height;

    if (!useOriented) {
      return {
        orig: p,
        width: p.width,
        height: p.height,
        area: p.area,
        grainLocked: p.grainLocked,
        baseAngleRad: 0,
        localSegs: p.shape.localSegs,
        localPolys: p.shape.localPolys,
        innerHoles: p.shape.innerHoles,
        isNonRect: p.shape.isNonRect,
      };
    }

    const aligned = rotateAndNormalizeShape(
      p.shape.localSegs,
      p.shape.localPolys,
      p.shape.innerHoles,
      p.shape.bestAngleRad,
      0,
      0,
    );
    const w = Math.max(0.01, aligned.bbox.maxX - aligned.bbox.minX);
    const h = Math.max(0.01, aligned.bbox.maxY - aligned.bbox.minY);
    const fillRatio = p.area / (w * h);
    return {
      orig: p,
      width: w,
      height: h,
      area: p.area,
      grainLocked: p.grainLocked,
      baseAngleRad: p.shape.bestAngleRad,
      localSegs: aligned.segs,
      localPolys: aligned.polys,
      innerHoles: aligned.holes,
      isNonRect: fillRatio < 0.88 && aligned.segs.length > 0 && aligned.segs.length <= 160,
    };
  });
}

function shapesClearByGap(a: TransformedShape, b: TransformedShape, partGap: number): boolean {
  const tol = partGap - 1e-3;
  if (!boxesOverlap(padBox(a.bbox, tol), b.bbox)) return true;

  for (const poly of b.polys) {
    for (const [a1] of a.segs) {
      if (pointInPolygon(a1, poly)) return false;
    }
  }
  for (const poly of a.polys) {
    for (const [b1] of b.segs) {
      if (pointInPolygon(b1, poly)) return false;
    }
  }
  return !segmentsIntersectOrTouch(a.segs, b.segs, tol);
}

function subtractFreeRect(free: FreeRect, used: FreeRect): FreeRect[] {
  if (
    used.x >= free.x + free.w - 1e-6 ||
    used.x + used.w <= free.x + 1e-6 ||
    used.y >= free.y + free.h - 1e-6 ||
    used.y + used.h <= free.y + 1e-6
  ) {
    return [free];
  }
  const out: FreeRect[] = [];
  if (used.x > free.x + 1e-6) {
    out.push({ x: free.x, y: free.y, w: used.x - free.x, h: free.h });
  }
  if (used.x + used.w < free.x + free.w - 1e-6) {
    out.push({ x: used.x + used.w, y: free.y, w: free.x + free.w - (used.x + used.w), h: free.h });
  }
  if (used.y > free.y + 1e-6) {
    out.push({ x: free.x, y: free.y, w: free.w, h: used.y - free.y });
  }
  if (used.y + used.h < free.y + free.h - 1e-6) {
    out.push({ x: free.x, y: used.y + used.h, w: free.w, h: free.y + free.h - (used.y + used.h) });
  }
  return out;
}

function pruneFreeRects(rects: FreeRect[]): FreeRect[] {
  const out: FreeRect[] = [];
  for (let i = 0; i < rects.length; i++) {
    const a = rects[i];
    if (a.w <= 1e-4 || a.h <= 1e-4) continue;
    let contained = false;
    for (let j = 0; j < rects.length; j++) {
      if (i === j) continue;
      const b = rects[j];
      if (
        a.x >= b.x - 1e-6 &&
        a.y >= b.y - 1e-6 &&
        a.x + a.w <= b.x + b.w + 1e-6 &&
        a.y + a.h <= b.y + b.h + 1e-6
      ) {
        if (
          i > j ||
          Math.abs(a.w - b.w) > 1e-5 ||
          Math.abs(a.h - b.h) > 1e-5 ||
          Math.abs(a.x - b.x) > 1e-5 ||
          Math.abs(a.y - b.y) > 1e-5
        ) {
          contained = true;
          break;
        }
      }
    }
    if (!contained) out.push(a);
  }
  return out;
}

function scoreSolution(
  placements: InternalPlacement[],
  unplacedCount: number,
  usableW: number,
  usableH: number,
  margin: number,
  partGap: number,
): SheetScore {
  let maxSheet = 0;
  for (const pl of placements) {
    if (pl.sheetIndex > maxSheet) maxSheet = pl.sheetIndex;
  }
  const sheetCount = placements.length > 0 ? maxSheet + 1 : 1;
  const lastIdx = sheetCount - 1;

  let lastMaxX = margin;
  let lastMaxY = margin;
  let free: FreeRect[] = [{ x: margin, y: margin, w: usableW, h: usableH }];

  for (const pl of placements) {
    if (pl.sheetIndex !== lastIdx) continue;
    lastMaxX = Math.max(lastMaxX, pl.x + pl.w);
    lastMaxY = Math.max(lastMaxY, pl.y + pl.h);

    const x0 = pl.x > margin + 1e-4 ? Math.max(margin, pl.x - partGap) : margin;
    const y0 = pl.y > margin + 1e-4 ? Math.max(margin, pl.y - partGap) : margin;
    const x1 = Math.min(margin + usableW, pl.x + pl.w + partGap);
    const y1 = Math.min(margin + usableH, pl.y + pl.h + partGap);
    const occ: FreeRect = { x: x0, y: y0, w: Math.max(0, x1 - x0), h: Math.max(0, y1 - y0) };
    if (occ.w > 1e-4 && occ.h > 1e-4) {
      const next: FreeRect[] = [];
      for (const r of free) next.push(...subtractFreeRect(r, occ));
      free = pruneFreeRects(next);
    }
  }

  const lastUsedW = Math.max(0, lastMaxX - margin);
  const lastUsedH = Math.max(0, lastMaxY - margin);

  let remnantW = 0;
  let remnantH = 0;
  let largestRemnantArea = 0;
  for (const r of free) {
    const a = r.w * r.h;
    if (a > largestRemnantArea) {
      largestRemnantArea = a;
      remnantW = r.w;
      remnantH = r.h;
    }
  }

  const horizRemH = Math.max(0, usableH - lastUsedH - (lastUsedH > 0 ? partGap : 0));
  const vertRemW = Math.max(0, usableW - lastUsedW - (lastUsedW > 0 ? partGap : 0));
  const guillotineRemnantArea = Math.max(usableW * horizRemH, vertRemW * usableH);

  const primarySpan = usableH >= usableW ? lastUsedH : lastUsedW;
  const secondaryLen = usableH >= usableW ? usableW : usableH;
  const wasteScore =
    lastUsedW * lastUsedH * 0.35 +
    primarySpan * secondaryLen * 0.25 -
    guillotineRemnantArea * 0.6 -
    largestRemnantArea * 0.4;

  return {
    unplacedCount,
    sheetCount,
    wasteScore,
    lastUsedW,
    lastUsedH,
    remnantW,
    remnantH,
    largestRemnantArea,
  };
}

function isBetterSolution(a: InternalSolution, b: InternalSolution | null): boolean {
  if (!b) return true;
  if (a.score.unplacedCount !== b.score.unplacedCount) {
    return a.score.unplacedCount < b.score.unplacedCount;
  }
  if (a.score.sheetCount !== b.score.sheetCount) {
    return a.score.sheetCount < b.score.sheetCount;
  }
  return a.score.wasteScore < b.score.wasteScore - 1e-4;
}

function buildSortedIndices(parts: WorkingPart[], order: SortOrder): number[] {
  const indices = parts.map((_, i) => i);
  if (order === 'dimMatchGroup') {
    const dimKeys = parts.map((p) => {
      const a = Math.round(Math.max(p.width, p.height) / 2) * 2;
      const b = Math.round(Math.min(p.width, p.height) / 2) * 2;
      return { max: a, min: b };
    });
    const freq = new Map<number, number>();
    for (const k of dimKeys) {
      freq.set(k.max, (freq.get(k.max) ?? 0) + 1);
      freq.set(k.min, (freq.get(k.min) ?? 0) + 1);
    }
    const partGroupKey = parts.map((_, i) => {
      const k = dimKeys[i];
      const fm = freq.get(k.max) ?? 0;
      const fn = freq.get(k.min) ?? 0;
      return fm >= fn ? k.max : k.min;
    });
    const groupArea = new Map<number, number>();
    for (let i = 0; i < parts.length; i++) {
      const g = partGroupKey[i];
      groupArea.set(g, (groupArea.get(g) ?? 0) + parts[i].width * parts[i].height);
    }
    indices.sort((ia, ib) => {
      const ga = groupArea.get(partGroupKey[ia]) ?? 0;
      const gb = groupArea.get(partGroupKey[ib]) ?? 0;
      if (Math.abs(gb - ga) > 1) return gb - ga;
      if (partGroupKey[ib] !== partGroupKey[ia]) return partGroupKey[ib] - partGroupKey[ia];
      return parts[ib].width * parts[ib].height - parts[ia].width * parts[ia].height;
    });
    return indices;
  }

  indices.sort((ia, ib) => {
    const a = parts[ia];
    const b = parts[ib];
    const aArea = a.width * a.height;
    const bArea = b.width * b.height;
    const aMax = Math.max(a.width, a.height);
    const bMax = Math.max(b.width, b.height);
    const aMin = Math.min(a.width, a.height);
    const bMin = Math.min(b.width, b.height);
    switch (order) {
      case 'areaDesc':
        return bArea - aArea || bMax - aMax;
      case 'maxSideDesc':
        return bMax - aMax || bArea - aArea;
      case 'minSideDesc':
        return bMin - aMin || bMax - aMax;
      case 'perimeterDesc':
        return b.width + b.height - (a.width + a.height) || bArea - aArea;
      case 'heightDesc':
        return b.height - a.height || b.width - a.width;
      case 'widthDesc':
        return b.width - a.width || b.height - a.height;
      case 'aspectDesc':
        return bMax / Math.max(1, bMin) - aMax / Math.max(1, aMin) || bArea - aArea;
      case 'diffSideDesc':
        return Math.abs(b.width - b.height) - Math.abs(a.width - a.height) || bArea - aArea;
    }
  });
  return indices;
}

function buildOrientationPref(parts: WorkingPart[], rotMode: NestingRotationMode, bias: 'tall' | 'wide'): Int8Array {
  const pref = new Int8Array(parts.length);
  if (rotMode === 'none') return pref;
  for (let i = 0; i < parts.length; i++) {
    const p = parts[i];
    if (p.grainLocked || Math.abs(p.width - p.height) <= 1e-4) continue;
    if (bias === 'tall') {
      pref[i] = p.height >= p.width ? 1 : 2;
    } else {
      pref[i] = p.width >= p.height ? 1 : 2;
    }
  }
  return pref;
}

function contactOverlap(a0: number, a1: number, b0: number, b1: number): number {
  return Math.max(0, Math.min(a1, b1) - Math.max(a0, b0));
}

function scoreMaxRectFit(
  r: FreeRect,
  reqW: number,
  reqH: number,
  heuristic: MaxRectsHeuristic,
  margin: number,
  capW: number,
  capH: number,
  placed: FreeRect[],
): [number, number] {
  const dw = r.w - reqW;
  const dh = r.h - reqH;
  switch (heuristic) {
    case 'bssf':
      return [Math.min(dw, dh), Math.max(dw, dh)];
    case 'blsf':
      return [Math.max(dw, dh), Math.min(dw, dh)];
    case 'baf':
      return [r.w * r.h - reqW * reqH, Math.min(dw, dh)];
    case 'bl':
      return [r.y, r.x];
    case 'lb':
      return [r.x, r.y];
    case 'cp': {
      let contact = 0;
      const x = r.x;
      const y = r.y;
      if (Math.abs(x - margin) < 1e-4) contact += reqH;
      if (Math.abs(y - margin) < 1e-4) contact += reqW;
      if (Math.abs(x + reqW - (margin + capW)) < 1e-4) contact += reqH;
      if (Math.abs(y + reqH - (margin + capH)) < 1e-4) contact += reqW;
      for (const p of placed) {
        if (Math.abs(p.x + p.w - x) < 1e-4 || Math.abs(x + reqW - p.x) < 1e-4) {
          contact += contactOverlap(y, y + reqH, p.y, p.y + p.h);
        }
        if (Math.abs(p.y + p.h - y) < 1e-4 || Math.abs(y + reqH - p.y) < 1e-4) {
          contact += contactOverlap(x, x + reqW, p.x, p.x + p.w);
        }
      }
      return [-contact, Math.min(dw, dh) * 1e-3 + r.y * 1e-5 + r.x * 1e-7];
    }
  }
}

interface CandidateFit {
  x: number;
  y: number;
  w: number;
  h: number;
  rotSteps: RotSteps;
  s1: number;
  s2: number;
  rectIdx?: number;
}

function findBestInSheet(
  freeList: FreeRect[],
  placed: FreeRect[],
  reqW: number,
  reqH: number,
  rotSteps: RotSteps,
  heuristic: MaxRectsHeuristic,
  margin: number,
  capW: number,
  capH: number,
): CandidateFit | null {
  let best: CandidateFit | null = null;
  for (let i = 0; i < freeList.length; i++) {
    const r = freeList[i];
    if (reqW <= r.w + 1e-6 && reqH <= r.h + 1e-6) {
      const [s1, s2] = scoreMaxRectFit(r, reqW, reqH, heuristic, margin, capW, capH, placed);
      if (
        !best ||
        s1 < best.s1 - 1e-5 ||
        (Math.abs(s1 - best.s1) <= 1e-5 &&
          (s2 < best.s2 - 1e-5 ||
            (Math.abs(s2 - best.s2) <= 1e-5 &&
              (r.y < best.y - 1e-5 || (Math.abs(r.y - best.y) <= 1e-5 && r.x < best.x)))))
      ) {
        best = { x: r.x, y: r.y, w: reqW, h: reqH, rotSteps, s1, s2, rectIdx: i };
      }
    }
  }
  return best;
}

function pickOrientation(c0: CandidateFit | null, c1: CandidateFit | null, pref: number): CandidateFit | null {
  if (pref === 1 && c0) return c0;
  if (pref === 2 && c1) return c1;
  if (c0 && c1) {
    return c0.s1 < c1.s1 - 1e-5 || (Math.abs(c0.s1 - c1.s1) <= 1e-5 && c0.s2 <= c1.s2) ? c0 : c1;
  }
  return c0 ?? c1;
}

function packMaxRectsOrdered(
  parts: WorkingPart[],
  indices: number[],
  usableW: number,
  usableH: number,
  margin: number,
  partGap: number,
  rotMode: NestingRotationMode,
  heuristic: MaxRectsHeuristic,
  sheetMode: 'firstFit' | 'bestSheet',
  rotPref?: Int8Array,
  boundW = usableW,
  boundH = usableH,
): InternalSolution {
  const capW = boundW + partGap;
  const capH = boundH + partGap;

  const sheets: FreeRect[][] = [[{ x: margin, y: margin, w: capW, h: capH }]];
  const sheetPlaced: FreeRect[][] = [[]];
  const placements: InternalPlacement[] = [];
  const unplaced: number[] = [];

  for (const idx of indices) {
    const p = parts[idx];
    const reqW0 = p.width + partGap;
    const reqH0 = p.height + partGap;
    const canRot = rotMode !== 'none' && !p.grainLocked && Math.abs(p.width - p.height) > 1e-4;
    const reqW1 = p.height + partGap;
    const reqH1 = p.width + partGap;
    const pref = rotPref ? rotPref[idx] : 0;

    let chosenSheet = -1;
    let bestPick: CandidateFit | null = null;

    for (let s = 0; s < sheets.length; s++) {
      const c0 = findBestInSheet(sheets[s], sheetPlaced[s], reqW0, reqH0, 0, heuristic, margin, capW, capH);
      const c1 = canRot ? findBestInSheet(sheets[s], sheetPlaced[s], reqW1, reqH1, 1, heuristic, margin, capW, capH) : null;
      const pick = pickOrientation(c0, c1, pref);
      if (!pick) continue;

      if (sheetMode === 'firstFit') {
        chosenSheet = s;
        bestPick = pick;
        break;
      }
      if (
        !bestPick ||
        pick.s1 < bestPick.s1 - 1e-5 ||
        (Math.abs(pick.s1 - bestPick.s1) <= 1e-5 && pick.s2 < bestPick.s2 - 1e-5)
      ) {
        chosenSheet = s;
        bestPick = pick;
      }
    }

    if (chosenSheet < 0) {
      const newFree: FreeRect[] = [{ x: margin, y: margin, w: capW, h: capH }];
      const c0 = findBestInSheet(newFree, [], reqW0, reqH0, 0, heuristic, margin, capW, capH);
      const c1 = canRot ? findBestInSheet(newFree, [], reqW1, reqH1, 1, heuristic, margin, capW, capH) : null;
      const pick = pickOrientation(c0, c1, pref);
      if (!pick) {
        unplaced.push(idx);
        continue;
      }
      sheets.push(newFree);
      sheetPlaced.push([]);
      chosenSheet = sheets.length - 1;
      bestPick = pick;
    }

    if (!bestPick) continue;

    const occ: FreeRect = { x: bestPick.x, y: bestPick.y, w: bestPick.w, h: bestPick.h };
    sheetPlaced[chosenSheet].push(occ);
    const nextFree: FreeRect[] = [];
    for (const r of sheets[chosenSheet]) {
      nextFree.push(...subtractFreeRect(r, occ));
    }
    sheets[chosenSheet] = pruneFreeRects(nextFree);

    const actualW = bestPick.rotSteps % 2 === 1 ? p.height : p.width;
    const actualH = bestPick.rotSteps % 2 === 1 ? p.width : p.height;
    placements.push({
      partIdx: idx,
      sheetIndex: chosenSheet,
      x: bestPick.x,
      y: bestPick.y,
      w: actualW,
      h: actualH,
      rotSteps: bestPick.rotSteps,
      angleRad: p.baseAngleRad + bestPick.rotSteps * Math.PI * 0.5,
    });
  }

  const sheetCount = placements.length > 0 ? sheets.length : 1;
  return {
    placements,
    unplaced,
    sheetCount,
    score: scoreSolution(placements, unplaced.length, usableW, usableH, margin, partGap),
    isGuillotine: false,
  };
}

/** 严格一刀切（推台锯 / 电子锯）：不相交矩形树分割 + 相邻整边合并 */
function packGuillotine(
  parts: WorkingPart[],
  indices: number[],
  usableW: number,
  usableH: number,
  margin: number,
  partGap: number,
  rotMode: NestingRotationMode,
  heuristic: 'bssf' | 'blsf' | 'baf',
  splitRule: GuillotineSplitRule,
  rotPref?: Int8Array,
  boundW = usableW,
  boundH = usableH,
): InternalSolution {
  const capW = boundW + partGap;
  const capH = boundH + partGap;

  const sheets: FreeRect[][] = [[{ x: margin, y: margin, w: capW, h: capH }]];
  const placements: InternalPlacement[] = [];
  const unplaced: number[] = [];

  const splitRect = (freeList: FreeRect[], rIdx: number, rw: number, rh: number) => {
    const r = freeList[rIdx];
    freeList.splice(rIdx, 1);

    const remW = r.w - rw;
    const remH = r.h - rh;

    let horiz = true;
    if (splitRule === 'sas') horiz = remW <= remH;
    else if (splitRule === 'las') horiz = remW > remH;
    else if (splitRule === 'minArea') horiz = rw * remH >= remW * rh;
    else horiz = rw * remH < remW * rh;

    if (horiz) {
      if (remW > 1e-4) freeList.push({ x: r.x + rw, y: r.y, w: remW, h: rh });
      if (remH > 1e-4) freeList.push({ x: r.x, y: r.y + rh, w: r.w, h: remH });
    } else {
      if (remW > 1e-4) freeList.push({ x: r.x + rw, y: r.y, w: remW, h: r.h });
      if (remH > 1e-4) freeList.push({ x: r.x, y: r.y + rh, w: rw, h: remH });
    }

    // 仅合并共享完整一刀切边界的相邻不相交矩形
    let merged = true;
    while (merged) {
      merged = false;
      for (let i = 0; i < freeList.length && !merged; i++) {
        const a = freeList[i];
        for (let j = i + 1; j < freeList.length; j++) {
          const b = freeList[j];
          if (Math.abs(a.x - b.x) < 1e-5 && Math.abs(a.w - b.w) < 1e-5) {
            if (Math.abs(a.y + a.h - b.y) < 1e-5) {
              freeList[i] = { x: a.x, y: a.y, w: a.w, h: a.h + b.h };
              freeList.splice(j, 1);
              merged = true;
              break;
            }
            if (Math.abs(b.y + b.h - a.y) < 1e-5) {
              freeList[i] = { x: b.x, y: b.y, w: a.w, h: a.h + b.h };
              freeList.splice(j, 1);
              merged = true;
              break;
            }
          } else if (Math.abs(a.y - b.y) < 1e-5 && Math.abs(a.h - b.h) < 1e-5) {
            if (Math.abs(a.x + a.w - b.x) < 1e-5) {
              freeList[i] = { x: a.x, y: a.y, w: a.w + b.w, h: a.h };
              freeList.splice(j, 1);
              merged = true;
              break;
            }
            if (Math.abs(b.x + b.w - a.x) < 1e-5) {
              freeList[i] = { x: b.x, y: a.y, w: a.w + b.w, h: a.h };
              freeList.splice(j, 1);
              merged = true;
              break;
            }
          }
        }
      }
    }
  };

  for (const idx of indices) {
    const p = parts[idx];
    const reqW0 = p.width + partGap;
    const reqH0 = p.height + partGap;
    const canRot = rotMode !== 'none' && !p.grainLocked && Math.abs(p.width - p.height) > 1e-4;
    const reqW1 = p.height + partGap;
    const reqH1 = p.width + partGap;
    const pref = rotPref ? rotPref[idx] : 0;

    let chosenSheet = -1;
    let bestPick: CandidateFit | null = null;

    for (let s = 0; s < sheets.length; s++) {
      const c0 = findBestInSheet(sheets[s], [], reqW0, reqH0, 0, heuristic, margin, capW, capH);
      const c1 = canRot ? findBestInSheet(sheets[s], [], reqW1, reqH1, 1, heuristic, margin, capW, capH) : null;
      const pick = pickOrientation(c0, c1, pref);
      if (pick) {
        chosenSheet = s;
        bestPick = pick;
        break;
      }
    }

    if (chosenSheet < 0) {
      const newFree: FreeRect[] = [{ x: margin, y: margin, w: capW, h: capH }];
      const c0 = findBestInSheet(newFree, [], reqW0, reqH0, 0, heuristic, margin, capW, capH);
      const c1 = canRot ? findBestInSheet(newFree, [], reqW1, reqH1, 1, heuristic, margin, capW, capH) : null;
      const pick = pickOrientation(c0, c1, pref);
      if (!pick) {
        unplaced.push(idx);
        continue;
      }
      sheets.push(newFree);
      chosenSheet = sheets.length - 1;
      bestPick = pick;
    }

    if (!bestPick || bestPick.rectIdx === undefined) continue;
    splitRect(sheets[chosenSheet], bestPick.rectIdx, bestPick.w, bestPick.h);

    const actualW = bestPick.rotSteps % 2 === 1 ? p.height : p.width;
    const actualH = bestPick.rotSteps % 2 === 1 ? p.width : p.height;
    placements.push({
      partIdx: idx,
      sheetIndex: chosenSheet,
      x: bestPick.x,
      y: bestPick.y,
      w: actualW,
      h: actualH,
      rotSteps: bestPick.rotSteps,
      angleRad: p.baseAngleRad + bestPick.rotSteps * Math.PI * 0.5,
    });
  }

  const sheetCount = placements.length > 0 ? sheets.length : 1;
  return {
    placements,
    unplaced,
    sheetCount,
    score: scoreSolution(placements, unplaced.length, usableW, usableH, margin, partGap),
    isGuillotine: true,
  };
}

function packMaxRectsGlobal(
  parts: WorkingPart[],
  partIndices: number[],
  usableW: number,
  usableH: number,
  margin: number,
  partGap: number,
  rotMode: NestingRotationMode,
  heuristic: 'cp' | 'baf' | 'bssf',
  boundW = usableW,
  boundH = usableH,
): InternalSolution {
  const capW = boundW + partGap;
  const capH = boundH + partGap;
  const unplaced: number[] = [];
  const placements: InternalPlacement[] = [];

  const placeable: number[] = [];
  for (const idx of partIndices) {
    const p = parts[idx];
    const canRot = rotMode !== 'none' && !p.grainLocked;
    const fits0 = p.width + partGap <= capW + 1e-6 && p.height + partGap <= capH + 1e-6;
    const fits1 = canRot && p.height + partGap <= capW + 1e-6 && p.width + partGap <= capH + 1e-6;
    if (fits0 || fits1) placeable.push(idx);
    else unplaced.push(idx);
  }

  let sheetIndex = 0;
  while (placeable.length > 0) {
    let freeList: FreeRect[] = [{ x: margin, y: margin, w: capW, h: capH }];
    const placed: FreeRect[] = [];

    while (placeable.length > 0) {
      let bestRemPos = -1;
      let bestFit: CandidateFit | null = null;
      let bestArea = -1;

      for (let k = 0; k < placeable.length; k++) {
        const idx = placeable[k];
        const p = parts[idx];
        const canRot = rotMode !== 'none' && !p.grainLocked && Math.abs(p.width - p.height) > 1e-4;
        const c0 = findBestInSheet(freeList, placed, p.width + partGap, p.height + partGap, 0, heuristic, margin, capW, capH);
        const c1 = canRot
          ? findBestInSheet(freeList, placed, p.height + partGap, p.width + partGap, 1, heuristic, margin, capW, capH)
          : null;
        const pick = pickOrientation(c0, c1, 0);
        if (!pick) continue;

        const pArea = p.width * p.height;
        const better =
          !bestFit ||
          pick.s1 < bestFit.s1 - 1e-5 ||
          (Math.abs(pick.s1 - bestFit.s1) <= 1e-5 &&
            (pArea > bestArea + 1e-3 ||
              (Math.abs(pArea - bestArea) <= 1e-3 && pick.s2 < bestFit.s2 - 1e-5)));
        if (better) {
          bestRemPos = k;
          bestFit = pick;
          bestArea = pArea;
        }
      }

      if (bestRemPos < 0 || !bestFit) break;

      const chosenIdx = placeable[bestRemPos];
      placeable.splice(bestRemPos, 1);
      const p = parts[chosenIdx];
      const occ: FreeRect = { x: bestFit.x, y: bestFit.y, w: bestFit.w, h: bestFit.h };
      placed.push(occ);
      const nextFree: FreeRect[] = [];
      for (const r of freeList) nextFree.push(...subtractFreeRect(r, occ));
      freeList = pruneFreeRects(nextFree);

      const actualW = bestFit.rotSteps % 2 === 1 ? p.height : p.width;
      const actualH = bestFit.rotSteps % 2 === 1 ? p.width : p.height;
      placements.push({
        partIdx: chosenIdx,
        sheetIndex,
        x: bestFit.x,
        y: bestFit.y,
        w: actualW,
        h: actualH,
        rotSteps: bestFit.rotSteps,
        angleRad: p.baseAngleRad + bestFit.rotSteps * Math.PI * 0.5,
      });
    }

    if (placeable.length > 0) sheetIndex++;
  }

  const sheetCount = placements.length > 0 ? sheetIndex + 1 : 1;
  return {
    placements,
    unplaced,
    sheetCount,
    score: scoreSolution(placements, unplaced.length, usableW, usableH, margin, partGap),
    isGuillotine: false,
  };
}

interface SkyNode {
  x: number;
  y: number;
  w: number;
}

function packSkyline(
  parts: WorkingPart[],
  indices: number[],
  usableW: number,
  usableH: number,
  margin: number,
  partGap: number,
  rotMode: NestingRotationMode,
  transpose: boolean,
  boundW = usableW,
  boundH = usableH,
): InternalSolution {
  const bW = transpose ? boundH : boundW;
  const bH = transpose ? boundW : boundH;
  const capW = bW + partGap;
  const capH = bH + partGap;

  const skylines: SkyNode[][] = [[{ x: margin, y: margin, w: capW }]];
  const placements: InternalPlacement[] = [];
  const unplaced: number[] = [];

  const evalSkyline = (sky: SkyNode[], reqW: number, reqH: number, rotSteps: RotSteps) => {
    let best: { idx: number; x: number; y: number; topY: number; waste: number; flatBonus: number; w: number; h: number; rotSteps: RotSteps } | null = null;
    for (let i = 0; i < sky.length; i++) {
      const startX = sky[i].x;
      if (startX + reqW > margin + capW + 1e-6) break;
      let maxY = sky[i].y;
      let spanW = 0;
      let j = i;
      while (j < sky.length && spanW < reqW - 1e-6) {
        if (sky[j].y > maxY) maxY = sky[j].y;
        spanW += sky[j].w;
        j++;
      }
      if (spanW < reqW - 1e-6 || maxY + reqH > margin + capH + 1e-6) continue;

      let waste = 0;
      let rem = reqW;
      for (let k = i; k < sky.length && rem > 1e-6; k++) {
        const segW = Math.min(rem, sky[k].w);
        waste += segW * (maxY - sky[k].y);
        rem -= segW;
      }

      const topY = maxY + reqH;
      let flatBonus = 0;
      if (i > 0 && Math.abs(sky[i - 1].y - topY) < 1e-3) flatBonus += 1;
      if (j < sky.length && Math.abs(sky[j].y - topY) < 1e-3) flatBonus += 1;

      if (
        !best ||
        topY < best.topY - 1e-5 ||
        (Math.abs(topY - best.topY) <= 1e-5 &&
          (waste < best.waste - 1e-4 ||
            (Math.abs(waste - best.waste) <= 1e-4 &&
              (flatBonus > best.flatBonus || (flatBonus === best.flatBonus && startX < best.x)))))
      ) {
        best = { idx: i, x: startX, y: maxY, topY, waste, flatBonus, w: reqW, h: reqH, rotSteps };
      }
    }
    return best;
  };

  const insertSkyline = (sky: SkyNode[], startIdx: number, x: number, topY: number, w: number) => {
    const newNode: SkyNode = { x, y: topY, w };
    const rightEdge = x + w;
    let endIdx = startIdx;
    while (endIdx < sky.length && sky[endIdx].x + sky[endIdx].w <= rightEdge + 1e-6) {
      endIdx++;
    }
    const replacement: SkyNode[] = [newNode];
    if (endIdx < sky.length && sky[endIdx].x < rightEdge - 1e-6) {
      replacement.push({
        x: rightEdge,
        y: sky[endIdx].y,
        w: sky[endIdx].x + sky[endIdx].w - rightEdge,
      });
      endIdx++;
    }
    sky.splice(startIdx, endIdx - startIdx, ...replacement);

    for (let k = 0; k + 1 < sky.length; ) {
      if (Math.abs(sky[k].y - sky[k + 1].y) < 1e-6) {
        sky[k].w += sky[k + 1].w;
        sky.splice(k + 1, 1);
      } else {
        k++;
      }
    }
  };

  for (const idx of indices) {
    const p = parts[idx];
    const pw0 = (transpose ? p.height : p.width) + partGap;
    const ph0 = (transpose ? p.width : p.height) + partGap;
    const canRot = rotMode !== 'none' && !p.grainLocked && Math.abs(p.width - p.height) > 1e-4;
    const pw1 = (transpose ? p.width : p.height) + partGap;
    const ph1 = (transpose ? p.height : p.width) + partGap;

    let chosenSheet = -1;
    let bestPick: ReturnType<typeof evalSkyline> = null;

    for (let s = 0; s < skylines.length; s++) {
      const c0 = evalSkyline(skylines[s], pw0, ph0, 0);
      const c1 = canRot ? evalSkyline(skylines[s], pw1, ph1, 1) : null;
      const pick =
        c0 && c1
          ? c0.topY < c1.topY - 1e-5 || (Math.abs(c0.topY - c1.topY) <= 1e-5 && c0.waste <= c1.waste)
            ? c0
            : c1
          : c0 ?? c1;
      if (pick) {
        chosenSheet = s;
        bestPick = pick;
        break;
      }
    }

    if (chosenSheet < 0) {
      const fresh: SkyNode[] = [{ x: margin, y: margin, w: capW }];
      const c0 = evalSkyline(fresh, pw0, ph0, 0);
      const c1 = canRot ? evalSkyline(fresh, pw1, ph1, 1) : null;
      const pick =
        c0 && c1
          ? c0.topY < c1.topY - 1e-5 || (Math.abs(c0.topY - c1.topY) <= 1e-5 && c0.waste <= c1.waste)
            ? c0
            : c1
          : c0 ?? c1;
      if (!pick) {
        unplaced.push(idx);
        continue;
      }
      skylines.push(fresh);
      chosenSheet = skylines.length - 1;
      bestPick = pick;
    }

    if (!bestPick) continue;
    insertSkyline(skylines[chosenSheet], bestPick.idx, bestPick.x, bestPick.topY, bestPick.w);

    const actualW = bestPick.rotSteps % 2 === 1 ? p.height : p.width;
    const actualH = bestPick.rotSteps % 2 === 1 ? p.width : p.height;
    placements.push({
      partIdx: idx,
      sheetIndex: chosenSheet,
      x: transpose ? bestPick.y : bestPick.x,
      y: transpose ? bestPick.x : bestPick.y,
      w: actualW,
      h: actualH,
      rotSteps: bestPick.rotSteps,
      angleRad: p.baseAngleRad + bestPick.rotSteps * Math.PI * 0.5,
    });
  }

  const sheetCount = placements.length > 0 ? skylines.length : 1;
  return {
    placements,
    unplaced,
    sheetCount,
    score: scoreSolution(placements, unplaced.length, usableW, usableH, margin, partGap),
    isGuillotine: false,
  };
}

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** 破坏重建大邻域搜索 (Ruin-and-Recreate LNS) + 退火序列调优 */
function ruinAndRecreateLNS(
  parts: WorkingPart[],
  initial: InternalSolution,
  usableW: number,
  usableH: number,
  margin: number,
  partGap: number,
  rotMode: NestingRotationMode,
  cutMode: NestingCutMode,
  seed: number,
  maxIters: number,
  maxMs: number,
): InternalSolution {
  if (parts.length <= 2) return initial;

  const rng = mulberry32(seed);
  const startTime = typeof performance !== 'undefined' ? performance.now() : Date.now();
  const capW = usableW + partGap;
  const capH = usableH + partGap;
  const sheetArea = Math.max(1, usableW * usableH);

  let best = initial;
  let cur = initial;

  const heuristics: MaxRectsHeuristic[] = ['cp', 'baf', 'bssf', 'blsf', 'bl'];
  const guillotineHeurs: ('bssf' | 'blsf' | 'baf')[] = ['bssf', 'baf', 'blsf'];
  const splitRules: GuillotineSplitRule[] = ['sas', 'las', 'minArea', 'maxArea'];

  for (let iter = 0; iter < maxIters; iter++) {
    const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
    if (now - startTime > maxMs) break;

    // 分支 A：一刀切模式走序列/朝向/分割规则调优
    if (cutMode === 'guillotine') {
      const order = [...cur.placements.map((pl) => pl.partIdx), ...cur.unplaced];
      const rotPref = new Int8Array(parts.length);
      for (const pl of cur.placements) {
        if (!parts[pl.partIdx].grainLocked) rotPref[pl.partIdx] = pl.rotSteps % 2 === 1 ? 2 : 1;
      }

      const roll = rng();
      if (rotMode !== 'none' && roll < 0.3) {
        const idx = order[Math.floor(rng() * order.length)];
        if (!parts[idx].grainLocked && Math.abs(parts[idx].width - parts[idx].height) > 1e-4) {
          rotPref[idx] = rotPref[idx] === 2 ? 1 : 2;
        }
      } else if (roll < 0.7) {
        const a = Math.floor(rng() * order.length);
        const b = Math.floor(rng() * order.length);
        if (a !== b) {
          const tmp = order[a];
          order[a] = order[b];
          order[b] = tmp;
        }
      } else {
        const from = Math.floor(rng() * order.length);
        const to = Math.floor(rng() * order.length);
        if (from !== to) {
          const [item] = order.splice(from, 1);
          order.splice(to, 0, item);
        }
      }

      const cand = packGuillotine(
        parts,
        order,
        usableW,
        usableH,
        margin,
        partGap,
        rotMode,
        guillotineHeurs[iter % guillotineHeurs.length],
        splitRules[(iter >> 1) % splitRules.length],
        rotPref,
      );
      if (isBetterSolution(cand, best)) best = cand;
      if (isBetterSolution(cand, cur) || rng() < 0.08) cur = cand;
      continue;
    }

    // 分支 B：MaxRects 真实空间破坏-重建 (Ruin & Recreate)
    const ruinedSet = new Set<number>(cur.unplaced);
    const ruinRoll = rng();
    const totalPlaced = cur.placements.length;
    const ruinCount = Math.max(2, Math.min(totalPlaced, Math.round(totalPlaced * (0.25 + rng() * 0.2))));

    if (ruinRoll < 0.45 && (cur.sheetCount > 1 || cur.unplaced.length > 0)) {
      // 末板全拆 + 前板随机拆部分
      const lastIdx = cur.sheetCount - 1;
      for (const pl of cur.placements) {
        if (pl.sheetIndex === lastIdx || rng() < 0.25) ruinedSet.add(pl.partIdx);
      }
    } else if (ruinRoll < 0.75 && totalPlaced > 0) {
      // 空间局部邻域破坏
      const anchor = cur.placements[Math.floor(rng() * totalPlaced)];
      const sameSheet = cur.placements
        .filter((pl) => pl.sheetIndex === anchor.sheetIndex)
        .map((pl) => ({
          idx: pl.partIdx,
          d: Math.hypot(pl.x - anchor.x, pl.y - anchor.y),
        }))
        .sort((a, b) => a.d - b.d);
      for (let k = 0; k < Math.min(ruinCount, sameSheet.length); k++) {
        ruinedSet.add(sameSheet[k].idx);
      }
    } else {
      // 随机子集破坏
      while (ruinedSet.size < ruinCount + cur.unplaced.length && ruinedSet.size < parts.length) {
        ruinedSet.add(Math.floor(rng() * parts.length));
      }
    }

    const keptBySheet = new Map<number, InternalPlacement[]>();
    for (const pl of cur.placements) {
      if (ruinedSet.has(pl.partIdx)) continue;
      const list = keptBySheet.get(pl.sheetIndex) ?? [];
      list.push(pl);
      keptBySheet.set(pl.sheetIndex, list);
    }

    // 压缩空板号并重建每张板的自由矩形与已占区域
    const sortedSheetIds = [...keptBySheet.keys()].sort((a, b) => a - b);
    const sheetsFree: FreeRect[][] = [];
    const sheetsPlaced: FreeRect[][] = [];
    const nextPlacements: InternalPlacement[] = [];

    for (let newS = 0; newS < sortedSheetIds.length; newS++) {
      const list = keptBySheet.get(sortedSheetIds[newS])!;
      let free: FreeRect[] = [{ x: margin, y: margin, w: capW, h: capH }];
      const placedRects: FreeRect[] = [];
      for (const pl of list) {
        const occ: FreeRect = { x: pl.x, y: pl.y, w: pl.w + partGap, h: pl.h + partGap };
        placedRects.push(occ);
        const nf: FreeRect[] = [];
        for (const r of free) nf.push(...subtractFreeRect(r, occ));
        free = pruneFreeRects(nf);
        nextPlacements.push({ ...pl, sheetIndex: newS });
      }
      sheetsFree.push(free);
      sheetsPlaced.push(placedRects);
    }

    if (sheetsFree.length === 0) {
      sheetsFree.push([{ x: margin, y: margin, w: capW, h: capH }]);
      sheetsPlaced.push([]);
    }

    const ruinedList = [...ruinedSet];
    // 排序被破坏的零件（按面积降序或随机扰动）
    if (rng() < 0.7) {
      ruinedList.sort((a, b) => parts[b].width * parts[b].height - parts[a].width * parts[a].height);
    } else {
      for (let i = ruinedList.length - 1; i > 0; i--) {
        const j = Math.floor(rng() * (i + 1));
        const t = ruinedList[i];
        ruinedList[i] = ruinedList[j];
        ruinedList[j] = t;
      }
    }

    const heur = heuristics[iter % heuristics.length];
    const nextUnplaced: number[] = [];

    for (const idx of ruinedList) {
      const p = parts[idx];
      const canRot = rotMode !== 'none' && !p.grainLocked && Math.abs(p.width - p.height) > 1e-4;
      const reqW0 = p.width + partGap;
      const reqH0 = p.height + partGap;
      const reqW1 = p.height + partGap;
      const reqH1 = p.width + partGap;
      const pref = canRot && rng() < 0.35 ? (rng() < 0.5 ? 1 : 2) : 0;

      let chosenSheet = -1;
      let bestPick: CandidateFit | null = null;
      for (let s = 0; s < sheetsFree.length; s++) {
        const c0 = findBestInSheet(sheetsFree[s], sheetsPlaced[s], reqW0, reqH0, 0, heur, margin, capW, capH);
        const c1 = canRot ? findBestInSheet(sheetsFree[s], sheetsPlaced[s], reqW1, reqH1, 1, heur, margin, capW, capH) : null;
        const pick = pickOrientation(c0, c1, pref);
        if (pick) {
          chosenSheet = s;
          bestPick = pick;
          break;
        }
      }

      if (chosenSheet < 0) {
        const freshFree: FreeRect[] = [{ x: margin, y: margin, w: capW, h: capH }];
        const c0 = findBestInSheet(freshFree, [], reqW0, reqH0, 0, heur, margin, capW, capH);
        const c1 = canRot ? findBestInSheet(freshFree, [], reqW1, reqH1, 1, heur, margin, capW, capH) : null;
        const pick = pickOrientation(c0, c1, pref);
        if (!pick) {
          nextUnplaced.push(idx);
          continue;
        }
        sheetsFree.push(freshFree);
        sheetsPlaced.push([]);
        chosenSheet = sheetsFree.length - 1;
        bestPick = pick;
      }

      if (!bestPick) continue;
      const occ: FreeRect = { x: bestPick.x, y: bestPick.y, w: bestPick.w, h: bestPick.h };
      sheetsPlaced[chosenSheet].push(occ);
      const nf: FreeRect[] = [];
      for (const r of sheetsFree[chosenSheet]) nf.push(...subtractFreeRect(r, occ));
      sheetsFree[chosenSheet] = pruneFreeRects(nf);

      const actualW = bestPick.rotSteps % 2 === 1 ? p.height : p.width;
      const actualH = bestPick.rotSteps % 2 === 1 ? p.width : p.height;
      nextPlacements.push({
        partIdx: idx,
        sheetIndex: chosenSheet,
        x: bestPick.x,
        y: bestPick.y,
        w: actualW,
        h: actualH,
        rotSteps: bestPick.rotSteps,
        angleRad: p.baseAngleRad + bestPick.rotSteps * Math.PI * 0.5,
      });
    }

    const cand: InternalSolution = {
      placements: nextPlacements,
      unplaced: nextUnplaced,
      sheetCount: nextPlacements.length > 0 ? sheetsFree.length : 1,
      score: scoreSolution(nextPlacements, nextUnplaced.length, usableW, usableH, margin, partGap),
      isGuillotine: false,
    };

    if (isBetterSolution(cand, best)) {
      best = cand;
    }
    const accept =
      isBetterSolution(cand, cur) ||
      (cand.score.unplacedCount === cur.score.unplacedCount &&
        cand.score.sheetCount === cur.score.sheetCount &&
        rng() < Math.exp(-(cand.score.wasteScore - cur.score.wasteScore) / (sheetArea * 0.08 * Math.max(0.05, 1 - iter / maxIters))));
    if (accept) cur = cand;
  }

  return best;
}

/** 对末板零件做长/宽双向二分条带收缩，最大化整块可复用余料 */
function compactLastSheetByStripSearch(
  parts: WorkingPart[],
  best: InternalSolution,
  usableW: number,
  usableH: number,
  margin: number,
  partGap: number,
  rotMode: NestingRotationMode,
  cutMode: NestingCutMode,
): InternalSolution {
  if (best.placements.length <= 1) return best;
  const lastIdx = best.sheetCount - 1;
  const lastPlaced = best.placements.filter((pl) => pl.sheetIndex === lastIdx);
  if (lastPlaced.length <= 1) return best;

  const lastIds = lastPlaced.map((pl) => pl.partIdx);
  const earlierPlaced = best.placements.filter((pl) => pl.sheetIndex !== lastIdx);
  let totalArea = 0;
  let minDimMax = 0;
  for (const idx of lastIds) {
    const p = parts[idx];
    totalArea += p.width * p.height;
    const canRot = rotMode !== 'none' && !p.grainLocked;
    const minSide = canRot ? Math.min(p.width, p.height) : p.height;
    if (minSide > minDimMax) minDimMax = minSide;
  }

  const orders: SortOrder[] = ['areaDesc', 'maxSideDesc', 'heightDesc', 'widthDesc'];
  const sortedByOrder = orders.map((o) => {
    const sub = [...lastIds];
    const ranked = buildSortedIndices(parts, o);
    const rankPos = new Map(ranked.map((id, i) => [id, i]));
    sub.sort((a, b) => (rankPos.get(a) ?? 0) - (rankPos.get(b) ?? 0));
    return sub;
  });
  const prefVariants: (Int8Array | undefined)[] =
    rotMode !== 'none'
      ? [undefined, buildOrientationPref(parts, rotMode, 'tall'), buildOrientationPref(parts, rotMode, 'wide')]
      : [undefined];

  const tryPackBounded = (boundW: number, boundH: number): InternalPlacement[] | null => {
    if (cutMode === 'guillotine' || best.isGuillotine) {
      for (const ord of sortedByOrder) {
        for (const pref of prefVariants) {
          for (const h of ['bssf', 'baf', 'blsf'] as const) {
            for (const sp of ['sas', 'las'] as const) {
              const res = packGuillotine(parts, ord, usableW, usableH, margin, partGap, rotMode, h, sp, pref, boundW, boundH);
              if (res.unplaced.length === 0 && res.sheetCount === 1) return res.placements;
            }
          }
        }
      }
      return null;
    }

    const heuristics: MaxRectsHeuristic[] = ['baf', 'cp', 'bssf', 'bl'];
    for (const ord of sortedByOrder) {
      for (const pref of prefVariants) {
        for (const h of heuristics) {
          const res = packMaxRectsOrdered(parts, ord, usableW, usableH, margin, partGap, rotMode, h, 'firstFit', pref, boundW, boundH);
          if (res.unplaced.length === 0 && res.sheetCount === 1) return res.placements;
        }
      }
      const sky0 = packSkyline(parts, ord, usableW, usableH, margin, partGap, rotMode, false, boundW, boundH);
      if (sky0.unplaced.length === 0 && sky0.sheetCount === 1) return sky0.placements;
      const sky1 = packSkyline(parts, ord, usableW, usableH, margin, partGap, rotMode, true, boundW, boundH);
      if (sky1.unplaced.length === 0 && sky1.sheetCount === 1) return sky1.placements;
    }
    const glb = packMaxRectsGlobal(parts, sortedByOrder[0], usableW, usableH, margin, partGap, rotMode, 'cp', boundW, boundH);
    if (glb.unplaced.length === 0 && glb.sheetCount === 1) return glb.placements;
    return null;
  };

  let curBest = best;

  const tryCombine = (singleSheetPlacements: InternalPlacement[]) => {
    const remapped = singleSheetPlacements.map((pl) => ({ ...pl, sheetIndex: lastIdx }));
    const combined = [...earlierPlaced, ...remapped];
    const score = scoreSolution(combined, best.unplaced.length, usableW, usableH, margin, partGap);
    const cand: InternalSolution = {
      placements: combined,
      unplaced: best.unplaced,
      sheetCount: best.sheetCount,
      score,
      isGuillotine: best.isGuillotine,
    };
    if (isBetterSolution(cand, curBest)) {
      curBest = cand;
    }
  };

  let loH = Math.max(minDimMax, totalArea / Math.max(1, usableW));
  let hiH = curBest.score.lastUsedH;
  if (hiH - loH > 2) {
    for (let step = 0; step < 7; step++) {
      const mid = (loH + hiH) * 0.5;
      const packed = tryPackBounded(usableW, mid);
      if (packed) {
        tryCombine(packed);
        hiH = mid;
      } else {
        loH = mid;
      }
    }
  }

  let minW = 0;
  for (const idx of lastIds) {
    const p = parts[idx];
    const canRot = rotMode !== 'none' && !p.grainLocked;
    const s = canRot ? Math.min(p.width, p.height) : p.width;
    if (s > minW) minW = s;
  }
  let loW = Math.max(minW, totalArea / Math.max(1, usableH));
  let hiW = curBest.score.lastUsedW;
  if (hiW - loW > 2) {
    for (let step = 0; step < 7; step++) {
      const mid = (loW + hiW) * 0.5;
      const packed = tryPackBounded(mid, usableH);
      if (packed) {
        tryCombine(packed);
        hiW = mid;
      } else {
        loW = mid;
      }
    }
  }

  return curBest;
}

/** 排料后置紧实化：重力左下滑动 + 凹形真实轮廓嵌合 + 大孔内套裁 */
function compactSheetPlacements(
  parts: WorkingPart[],
  solution: InternalSolution,
  usableW: number,
  usableH: number,
  margin: number,
  partGap: number,
  rotMode: NestingRotationMode,
  enableTrueShape: boolean,
): InternalSolution {
  if (solution.isGuillotine) return solution;

  const placements = solution.placements.map((pl) => ({ ...pl }));
  const maxX = margin + usableW;
  const maxY = margin + usableH;

  // 1. AABB 重力左下滑动
  for (let s = 0; s < solution.sheetCount; s++) {
    const sheetIndices: number[] = [];
    for (let i = 0; i < placements.length; i++) {
      if (placements[i].sheetIndex === s) sheetIndices.push(i);
    }
    if (sheetIndices.length <= 1) continue;

    for (let pass = 0; pass < 4; pass++) {
      let moved = false;
      sheetIndices.sort((ia, ib) => placements[ia].y - placements[ib].y || placements[ia].x - placements[ib].x);

      for (const idx of sheetIndices) {
        const cur = placements[idx];
        let targetY = margin;
        for (const otherIdx of sheetIndices) {
          if (otherIdx === idx) continue;
          const o = placements[otherIdx];
          if (cur.x < o.x + o.w + partGap - 1e-4 && cur.x + cur.w + partGap > o.x + 1e-4) {
            if (o.y + o.h <= cur.y + 1e-4) {
              targetY = Math.max(targetY, o.y + o.h + partGap);
            }
          }
        }
        if (targetY < cur.y - 1e-3 && targetY + cur.h <= maxY + 1e-4) {
          cur.y = targetY;
          moved = true;
        }

        let targetX = margin;
        for (const otherIdx of sheetIndices) {
          if (otherIdx === idx) continue;
          const o = placements[otherIdx];
          if (cur.y < o.y + o.h + partGap - 1e-4 && cur.y + cur.h + partGap > o.y + 1e-4) {
            if (o.x + o.w <= cur.x + 1e-4) {
              targetX = Math.max(targetX, o.x + o.w + partGap);
            }
          }
        }
        if (targetX < cur.x - 1e-3 && targetX + cur.w <= maxX + 1e-4) {
          cur.x = targetX;
          moved = true;
        }
      }
      if (!moved) break;
    }
  }

  if (!enableTrueShape) {
    return {
      placements,
      unplaced: solution.unplaced,
      sheetCount: solution.sheetCount,
      score: scoreSolution(placements, solution.unplaced.length, usableW, usableH, margin, partGap),
      isGuillotine: false,
    };
  }

  const hasNonRect = placements.some((pl) => parts[pl.partIdx].isNonRect);
  const hasInnerHoles = placements.some((pl) => parts[pl.partIdx].innerHoles.length > 0);
  if (!hasNonRect && !hasInnerHoles) {
    return {
      placements,
      unplaced: solution.unplaced,
      sheetCount: solution.sheetCount,
      score: scoreSolution(placements, solution.unplaced.length, usableW, usableH, margin, partGap),
      isGuillotine: false,
    };
  }

  const shapeCache = new Map<string, TransformedShape>();
  const getShape = (pl: { partIdx: number; angleRad: number; x: number; y: number }): TransformedShape => {
    const key = `${pl.partIdx}:${pl.angleRad.toFixed(4)}:${pl.x.toFixed(3)}:${pl.y.toFixed(3)}`;
    let s = shapeCache.get(key);
    if (!s) {
      const p = parts[pl.partIdx];
      s = rotateAndNormalizeShape(p.localSegs, p.localPolys, p.innerHoles, pl.angleRad, pl.x, pl.y);
      shapeCache.set(key, s);
    }
    return s;
  };

  // 记录已通过孔内套裁嵌入宿主的零件映射（childPlacementIdx -> hostPlacementIdx）
  const nestedInHost = new Map<number, number>();
  const hostChildren = new Map<number, Set<number>>();

  const placementClearsOthers = (
    cand: { partIdx: number; angleRad: number; x: number; y: number; w: number; h: number },
    sheetIdx: number,
    ignorePlacementIdx: number,
    ignoreHostIdx = -1,
  ): boolean => {
    if (cand.x < margin - 1e-4 || cand.y < margin - 1e-4 || cand.x + cand.w > maxX + 1e-4 || cand.y + cand.h > maxY + 1e-4) {
      return false;
    }
    const candPart = parts[cand.partIdx];
    let candShape: TransformedShape | null = null;
    for (let i = 0; i < placements.length; i++) {
      if (i === ignorePlacementIdx || i === ignoreHostIdx || placements[i].sheetIndex !== sheetIdx) continue;
      // 若对方嵌套在 cand 内部，忽略（一般不移动有子件的宿主）
      const o = placements[i];
      if (!candPart.isNonRect && !parts[o.partIdx].isNonRect && !nestedInHost.has(i) && ignoreHostIdx < 0) {
        if (
          cand.x < o.x + o.w + partGap - 1e-3 &&
          cand.x + cand.w + partGap > o.x + 1e-3 &&
          cand.y < o.y + o.h + partGap - 1e-3 &&
          cand.y + cand.h + partGap > o.y + 1e-3
        ) {
          return false;
        }
        continue;
      }
      candShape ??= getShape(cand);
      if (!shapesClearByGap(candShape, getShape(o), partGap)) return false;
    }
    return true;
  };

  // 2a. 同板非矩形件 180° 旋转与二分紧实滑移
  if (hasNonRect) {
    for (let s = 0; s < solution.sheetCount; s++) {
      for (let pass = 0; pass < 2; pass++) {
        for (let i = 0; i < placements.length; i++) {
          const pl = placements[i];
          if (pl.sheetIndex !== s || !parts[pl.partIdx].isNonRect || hostChildren.has(i)) continue;
          const p = parts[pl.partIdx];
          const canRot90 = rotMode !== 'none' && !p.grainLocked;
          const rots: RotSteps[] = canRot90
            ? [pl.rotSteps, ((pl.rotSteps + 2) % 4) as RotSteps, ((pl.rotSteps + 1) % 4) as RotSteps, ((pl.rotSteps + 3) % 4) as RotSteps]
            : [pl.rotSteps, ((pl.rotSteps + 2) % 4) as RotSteps];

          let bestLocal = { ...pl };
          let bestMetric = pl.y + pl.x * 1e-3;
          for (const r of rots) {
            const cw = r % 2 === 1 ? p.height : p.width;
            const ch = r % 2 === 1 ? p.width : p.height;
            const ang = p.baseAngleRad + r * Math.PI * 0.5;
            let tryY = Math.min(pl.y, maxY - ch);
            let tryX = Math.min(pl.x, maxX - cw);
            if (!placementClearsOthers({ partIdx: pl.partIdx, angleRad: ang, x: tryX, y: tryY, w: cw, h: ch }, s, i)) {
              continue;
            }
            let lo = margin;
            let hi = tryY;
            for (let b = 0; b < 9; b++) {
              const mid = (lo + hi) * 0.5;
              if (placementClearsOthers({ partIdx: pl.partIdx, angleRad: ang, x: tryX, y: mid, w: cw, h: ch }, s, i)) hi = mid;
              else lo = mid;
            }
            tryY = hi;

            lo = margin;
            hi = tryX;
            for (let b = 0; b < 9; b++) {
              const mid = (lo + hi) * 0.5;
              if (placementClearsOthers({ partIdx: pl.partIdx, angleRad: ang, x: mid, y: tryY, w: cw, h: ch }, s, i)) hi = mid;
              else lo = mid;
            }
            tryX = hi;

            const metric = tryY + tryX * 1e-3;
            if (metric < bestMetric - 1e-3) {
              bestMetric = metric;
              bestLocal = { ...pl, rotSteps: r, angleRad: ang, x: tryX, y: tryY, w: cw, h: ch };
            }
          }
          placements[i] = bestLocal;
        }
      }
    }
  }

  // 2b. 大孔内套裁 (Part-in-Hole) + 凹槽余料嵌合
  const totalSheets = placements.length > 0 ? Math.max(...placements.map((p) => p.sheetIndex)) + 1 : 1;
  const candidateItems: { partIdx: number; placementIdx: number | null }[] = [];
  for (const u of solution.unplaced) candidateItems.push({ partIdx: u, placementIdx: null });
  for (let i = 0; i < placements.length; i++) {
    if (placements[i].sheetIndex === totalSheets - 1) {
      candidateItems.push({ partIdx: placements[i].partIdx, placementIdx: i });
    }
  }
  // 小件优先进孔，大凹槽件优先互补嵌合
  const rescuedUnplaced = new Set<number>();

  for (const item of candidateItems) {
    if (item.placementIdx !== null && hostChildren.has(item.placementIdx)) continue;
    const p = parts[item.partIdx];
    const canRot90 = rotMode !== 'none' && !p.grainLocked && Math.abs(p.width - p.height) > 1e-4;
    const allowedRots: RotSteps[] = canRot90 ? [0, 1, 2, 3] : [0, 2];
    let placedIntoPocket = false;

    // 优先尝试放进大镂空孔 (Part-in-Hole)
    if (hasInnerHoles) {
      for (let hostIdx = 0; hostIdx < placements.length && !placedIntoPocket; hostIdx++) {
        if (hostIdx === item.placementIdx) continue;
        const host = placements[hostIdx];
        if (parts[host.partIdx].innerHoles.length === 0) continue;
        if (item.placementIdx !== null && host.sheetIndex > placements[item.placementIdx].sheetIndex) continue;

        const hostShape = getShape(host);
        for (const holePoly of hostShape.holes) {
          if (holePoly.length < 3) continue;
          let hMinX = Infinity, hMinY = Infinity, hMaxX = -Infinity, hMaxY = -Infinity;
          const holeSegs: [Vec2, Vec2][] = [];
          for (let k = 0; k < holePoly.length; k++) {
            const a = holePoly[k];
            const b = holePoly[(k + 1) % holePoly.length];
            holeSegs.push([a, b]);
            if (a.x < hMinX) hMinX = a.x;
            if (a.y < hMinY) hMinY = a.y;
            if (a.x > hMaxX) hMaxX = a.x;
            if (a.y > hMaxY) hMaxY = a.y;
          }

          for (const r of allowedRots) {
            const cw = r % 2 === 1 ? p.height : p.width;
            const ch = r % 2 === 1 ? p.width : p.height;
            const ang = p.baseAngleRad + r * Math.PI * 0.5;
            if (cw + partGap * 2 > hMaxX - hMinX + 1e-3 || ch + partGap * 2 > hMaxY - hMinY + 1e-3) continue;

            const spanX = Math.max(0, hMaxX - hMinX - cw - partGap * 2);
            const spanY = Math.max(0, hMaxY - hMinY - ch - partGap * 2);
            for (const fx of [0, 0.25, 0.5, 0.75, 1]) {
              for (const fy of [0, 0.25, 0.5, 0.75, 1]) {
                const px = hMinX + partGap + spanX * fx;
                const py = hMinY + partGap + spanY * fy;
                const candShape = getShape({ partIdx: item.partIdx, angleRad: ang, x: px, y: py });

                let allInHole = true;
                for (const [sa] of candShape.segs) {
                  if (!pointInPolygon(sa, holePoly)) {
                    allInHole = false;
                    break;
                  }
                }
                if (!allInHole) continue;
                if (segmentsIntersectOrTouch(candShape.segs, holeSegs, partGap - 1e-3)) continue;
                if (
                  !placementClearsOthers(
                    { partIdx: item.partIdx, angleRad: ang, x: px, y: py, w: cw, h: ch },
                    host.sheetIndex,
                    item.placementIdx ?? -1,
                    hostIdx,
                  )
                ) {
                  continue;
                }

                let targetPlacementIdx = item.placementIdx;
                if (targetPlacementIdx === null) {
                  targetPlacementIdx = placements.length;
                  placements.push({ partIdx: item.partIdx, sheetIndex: host.sheetIndex, x: px, y: py, w: cw, h: ch, rotSteps: r, angleRad: ang });
                  rescuedUnplaced.add(item.partIdx);
                } else {
                  placements[targetPlacementIdx] = { partIdx: item.partIdx, sheetIndex: host.sheetIndex, x: px, y: py, w: cw, h: ch, rotSteps: r, angleRad: ang };
                }
                nestedInHost.set(targetPlacementIdx, hostIdx);
                const chSet = hostChildren.get(hostIdx) ?? new Set<number>();
                chSet.add(targetPlacementIdx);
                hostChildren.set(hostIdx, chSet);
                placedIntoPocket = true;
                break;
              }
              if (placedIntoPocket) break;
            }
            if (placedIntoPocket) break;
          }
          if (placedIntoPocket) break;
        }
      }
    }

    if (placedIntoPocket || !hasNonRect) continue;

    // 尝试嵌进前板非矩形零件外部凹槽中
    for (let hostIdx = 0; hostIdx < placements.length && !placedIntoPocket; hostIdx++) {
      if (hostIdx === item.placementIdx) continue;
      const host = placements[hostIdx];
      if (!parts[host.partIdx].isNonRect) continue;
      if (item.placementIdx !== null && host.sheetIndex > placements[item.placementIdx].sheetIndex) continue;

      const hostShape = getShape(host);
      for (const r of allowedRots) {
        const cw = r % 2 === 1 ? p.height : p.width;
        const ch = r % 2 === 1 ? p.width : p.height;
        const ang = p.baseAngleRad + r * Math.PI * 0.5;
        if (cw > usableW + 1e-4 || ch > usableH + 1e-4) continue;
        if (!p.isNonRect && cw > host.w - partGap && ch > host.h - partGap) continue;

        const xs = new Set<number>([margin, Math.max(margin, Math.min(maxX - cw, host.x)), Math.max(margin, maxX - cw)]);
        const ys = new Set<number>([margin, Math.max(margin, Math.min(maxY - ch, host.y)), Math.max(margin, maxY - ch)]);
        for (const f of [0.25, 0.5, 0.75]) {
          xs.add(Math.max(margin, Math.min(maxX - cw, host.x + host.w * f)));
          ys.add(Math.max(margin, Math.min(maxY - ch, host.y + host.h * f)));
        }
        const segStep = Math.max(1, Math.floor(hostShape.segs.length / 16));
        for (let si = 0; si < hostShape.segs.length; si += segStep) {
          const [va] = hostShape.segs[si];
          for (const candX of [va.x + partGap, va.x - cw - partGap]) {
            if (candX >= margin - 1e-4 && candX <= maxX - cw + 1e-4) xs.add(candX);
          }
          for (const candY of [va.y + partGap, va.y - ch - partGap]) {
            if (candY >= margin - 1e-4 && candY <= maxY - ch + 1e-4) ys.add(candY);
          }
        }

        const probes: Vec2[] = [];
        for (const px of xs) {
          for (const py of ys) {
            if (px >= margin - 1e-4 && py >= margin - 1e-4 && px + cw <= maxX + 1e-4 && py + ch <= maxY + 1e-4) {
              probes.push({ x: px, y: py });
            }
          }
        }
        probes.sort((a, b) => a.y - b.y || a.x - b.x);

        for (const pr of probes) {
          if (
            placementClearsOthers(
              { partIdx: item.partIdx, angleRad: ang, x: pr.x, y: pr.y, w: cw, h: ch },
              host.sheetIndex,
              item.placementIdx ?? -1,
            )
          ) {
            let loY = margin;
            let hiY = pr.y;
            for (let b = 0; b < 7; b++) {
              const m = (loY + hiY) * 0.5;
              if (placementClearsOthers({ partIdx: item.partIdx, angleRad: ang, x: pr.x, y: m, w: cw, h: ch }, host.sheetIndex, item.placementIdx ?? -1)) hiY = m;
              else loY = m;
            }
            let loX = margin;
            let hiX = pr.x;
            for (let b = 0; b < 7; b++) {
              const m = (loX + hiX) * 0.5;
              if (placementClearsOthers({ partIdx: item.partIdx, angleRad: ang, x: m, y: hiY, w: cw, h: ch }, host.sheetIndex, item.placementIdx ?? -1)) hiX = m;
              else loX = m;
            }

            if (item.placementIdx === null) {
              placements.push({ partIdx: item.partIdx, sheetIndex: host.sheetIndex, x: hiX, y: hiY, w: cw, h: ch, rotSteps: r, angleRad: ang });
              rescuedUnplaced.add(item.partIdx);
            } else {
              const curScore = scoreSolution(placements, solution.unplaced.length - rescuedUnplaced.size, usableW, usableH, margin, partGap);
              const backup = { ...placements[item.placementIdx] };
              placements[item.placementIdx] = { partIdx: item.partIdx, sheetIndex: host.sheetIndex, x: hiX, y: hiY, w: cw, h: ch, rotSteps: r, angleRad: ang };
              const newScore = scoreSolution(placements, solution.unplaced.length - rescuedUnplaced.size, usableW, usableH, margin, partGap);
              const improved =
                newScore.sheetCount < curScore.sheetCount ||
                (newScore.sheetCount === curScore.sheetCount && newScore.wasteScore < curScore.wasteScore - 1e-4);
              if (!improved) {
                placements[item.placementIdx] = backup;
                continue;
              }
            }
            placedIntoPocket = true;
            break;
          }
        }
        if (placedIntoPocket) break;
      }
    }
  }

  const finalUnplaced = solution.unplaced.filter((u) => !rescuedUnplaced.has(u));
  const usedSheets = [...new Set(placements.map((pl) => pl.sheetIndex))].sort((a, b) => a - b);
  const remap = new Map(usedSheets.map((oldIdx, newIdx) => [oldIdx, newIdx]));
  for (const pl of placements) pl.sheetIndex = remap.get(pl.sheetIndex) ?? 0;

  return {
    placements,
    unplaced: finalUnplaced,
    sheetCount: placements.length > 0 ? usedSheets.length : 1,
    score: scoreSolution(placements, finalUnplaced.length, usableW, usableH, margin, partGap),
    isGuillotine: false,
  };
}

function resolveOptions(options: NestingOptions) {
  const cutMode: NestingCutMode = options.cutMode ?? 'cnc';
  const rotMode: NestingRotationMode = options.rotationMode ?? (options.allowRotate90 ? '90' : 'none');
  const trueShape = options.trueShape ?? true;
  const sheetW = Math.max(20, options.sheetWidth);
  const sheetH = Math.max(20, options.sheetHeight);
  const margin = Math.max(0, Math.min(options.margin, Math.min(sheetW, sheetH) * 0.45));
  const rawGap = Math.max(0, options.partGap);
  const effGap = cutMode === 'commonLine' ? 0 : rawGap;
  return { cutMode, rotMode, trueShape, sheetW, sheetH, margin, rawGap, effGap };
}

function runConstructiveBaseline(
  workParts: WorkingPart[],
  usableW: number,
  usableH: number,
  margin: number,
  effGap: number,
  rotMode: NestingRotationMode,
  cutMode: NestingCutMode,
): InternalSolution {
  const orders: SortOrder[] = [
    'areaDesc',
    'maxSideDesc',
    'minSideDesc',
    'perimeterDesc',
    'heightDesc',
    'widthDesc',
    'aspectDesc',
    'diffSideDesc',
    'dimMatchGroup',
  ];
  const sortedMaps = orders.map((o) => buildSortedIndices(workParts, o));
  const tallPref = buildOrientationPref(workParts, rotMode, 'tall');
  const widePref = buildOrientationPref(workParts, rotMode, 'wide');

  let best: InternalSolution | null = null;

  if (cutMode === 'guillotine') {
    const splitRules: GuillotineSplitRule[] = ['sas', 'las', 'minArea', 'maxArea'];
    for (const indices of sortedMaps) {
      for (const h of ['bssf', 'blsf', 'baf'] as const) {
        for (const sp of splitRules) {
          const cand = packGuillotine(workParts, indices, usableW, usableH, margin, effGap, rotMode, h, sp);
          if (isBetterSolution(cand, best)) best = cand;
        }
      }
    }
    if (rotMode !== 'none') {
      for (const indices of [sortedMaps[0], sortedMaps[1], sortedMaps[4], sortedMaps[8]]) {
        for (const pref of [tallPref, widePref]) {
          for (const sp of ['sas', 'las'] as const) {
            const cand = packGuillotine(workParts, indices, usableW, usableH, margin, effGap, rotMode, 'bssf', sp, pref);
            if (isBetterSolution(cand, best)) best = cand;
          }
        }
      }
    }
    return best!;
  }

  const maxRectsHeuristics: MaxRectsHeuristic[] = ['bssf', 'blsf', 'baf', 'cp', 'bl', 'lb'];
  for (const indices of sortedMaps) {
    for (const heur of maxRectsHeuristics) {
      const cand = packMaxRectsOrdered(workParts, indices, usableW, usableH, margin, effGap, rotMode, heur, 'firstFit');
      if (isBetterSolution(cand, best)) best = cand;
    }
    if (
      indices === sortedMaps[0] ||
      indices === sortedMaps[1] ||
      indices === sortedMaps[4] ||
      indices === sortedMaps[8]
    ) {
      if (rotMode !== 'none') {
        for (const pref of [tallPref, widePref]) {
          for (const heur of ['bssf', 'cp', 'baf', 'bl'] as MaxRectsHeuristic[]) {
            const cand = packMaxRectsOrdered(workParts, indices, usableW, usableH, margin, effGap, rotMode, heur, 'firstFit', pref);
            if (isBetterSolution(cand, best)) best = cand;
          }
        }
      }
      for (const heur of ['bssf', 'cp', 'baf'] as MaxRectsHeuristic[]) {
        const cand = packMaxRectsOrdered(workParts, indices, usableW, usableH, margin, effGap, rotMode, heur, 'bestSheet');
        if (isBetterSolution(cand, best)) best = cand;
      }
      const sky0 = packSkyline(workParts, indices, usableW, usableH, margin, effGap, rotMode, false);
      if (isBetterSolution(sky0, best)) best = sky0;
      const sky1 = packSkyline(workParts, indices, usableW, usableH, margin, effGap, rotMode, true);
      if (isBetterSolution(sky1, best)) best = sky1;
    }
  }

  for (const heur of ['cp', 'baf', 'bssf'] as const) {
    const glb = packMaxRectsGlobal(workParts, sortedMaps[0], usableW, usableH, margin, effGap, rotMode, heur);
    if (isBetterSolution(glb, best)) best = glb;
  }

  return best!;
}

function toPlanCandidate(
  id: string,
  strategyKey: NestingStrategyKey,
  cutMode: NestingCutMode,
  sheetW: number,
  sheetH: number,
  usableW: number,
  usableH: number,
  workParts: WorkingPart[],
  sol: InternalSolution,
): NestingPlanCandidate {
  let usedArea = 0;
  const placements: NestingPlacement[] = sol.placements.map((pl) => {
    usedArea += workParts[pl.partIdx].area;
    return {
      partIdx: pl.partIdx,
      sheetIndex: pl.sheetIndex,
      x: pl.x,
      y: pl.y,
      w: pl.w,
      h: pl.h,
      angleRad: pl.angleRad,
    };
  });

  const sheetCount = Math.max(1, sol.sheetCount);
  const totalSheetArea = sheetCount * sheetW * sheetH;
  const utilizationPct = totalSheetArea > 0 ? Math.min(100, (usedArea / totalSheetArea) * 100) : 0;
  const usableArea = Math.max(1, usableW * usableH);

  const result: NestingResult = {
    partCount: workParts.length,
    placedCount: placements.length,
    unplacedCount: sol.unplaced.length,
    sheetCount,
    utilizationPct,
    usedArea,
    totalSheetArea,
    lastSheetUsedWidth: Math.round(sol.score.lastUsedW),
    lastSheetUsedHeight: Math.round(sol.score.lastUsedH),
    remnantWidth: Math.round(sol.score.remnantW),
    remnantHeight: Math.round(sol.score.remnantH),
    remnantPct: Number(((sol.score.largestRemnantArea / usableArea) * 100).toFixed(1)),
  };

  return {
    id,
    strategyKey,
    cutMode,
    sheetWidth: sheetW,
    sheetHeight: sheetH,
    placements,
    unplaced: [...sol.unplaced],
    result,
    isGuillotine: sol.isGuillotine,
    wasteScore: sol.score.wasteScore,
  };
}

/** 同步单轮工业级排料（向后兼容旧版 applyAutoNesting 调用） */
export function solveSingleNesting(
  parts: SerializablePart[],
  options: NestingOptions,
  seed = 0x51ba1e57,
): NestingPlanCandidate {
  const { cutMode, rotMode, trueShape, sheetW, sheetH, margin, effGap } = resolveOptions(options);
  const usableW = sheetW - margin * 2;
  const usableH = sheetH - margin * 2;
  const workParts = buildWorkingParts(parts, rotMode);

  let best = runConstructiveBaseline(workParts, usableW, usableH, margin, effGap, rotMode, cutMode);
  const lnsIters = workParts.length <= 40 ? 200 : workParts.length <= 100 ? 110 : 40;
  best = ruinAndRecreateLNS(workParts, best, usableW, usableH, margin, effGap, rotMode, cutMode, seed, lnsIters, 50);
  best = compactLastSheetByStripSearch(workParts, best, usableW, usableH, margin, effGap, rotMode, cutMode);
  best = compactSheetPlacements(workParts, best, usableW, usableH, margin, effGap, rotMode, trueShape);

  const strategyKey: NestingStrategyKey =
    cutMode === 'guillotine' ? 'guillotine' : cutMode === 'commonLine' ? 'commonLine' : 'lns';
  return toPlanCandidate('single-best', strategyKey, cutMode, sheetW, sheetH, usableW, usableH, workParts, best);
}

/**
 * 工业级多轮自动寻优排料：
 * 依次尝试多启发式基准、严格一刀切、多种子破坏重建 LNS、双向二分收缩、异形凹槽咬合与孔内套裁、横竖板对比，
 * 实时回调进度并返回按省板/整块余料经济性排序的 Top-K 推荐方案。
 */
export function runMultiStrategyNesting(
  parts: SerializablePart[],
  options: NestingOptions,
  onProgress?: (progress: NestingProgress) => void,
): { topPlans: NestingPlanCandidate[] } {
  if (!parts.length) return { topPlans: [] };

  const { cutMode, rotMode, trueShape, sheetW, sheetH, margin, effGap } = resolveOptions(options);
  const usableW = sheetW - margin * 2;
  const usableH = sheetH - margin * 2;
  const workParts = buildWorkingParts(parts, rotMode);

  const compareOrient = !!options.compareSheetOrientations && Math.abs(sheetW - sheetH) > 1;
  const totalRounds = compareOrient ? 12 : 11;

  const pool: NestingPlanCandidate[] = [];
  let bestCandidate: NestingPlanCandidate | null = null;

  const record = (
    id: string,
    strategyKey: NestingStrategyKey,
    cMode: NestingCutMode,
    sw: number,
    sh: number,
    uW: number,
    uH: number,
    sol: InternalSolution,
  ) => {
    const cand = toPlanCandidate(id, strategyKey, cMode, sw, sh, uW, uH, workParts, sol);
    pool.push(cand);
    if (
      !bestCandidate ||
      cand.result.unplacedCount < bestCandidate.result.unplacedCount ||
      (cand.result.unplacedCount === bestCandidate.result.unplacedCount &&
        (cand.result.sheetCount < bestCandidate.result.sheetCount ||
          (cand.result.sheetCount === bestCandidate.result.sheetCount &&
            cand.wasteScore < bestCandidate.wasteScore - 1e-4)))
    ) {
      bestCandidate = cand;
    }
  };

  const emit = (completed: number, roundKey: string) => {
    onProgress?.({
      running: true,
      completed,
      total: totalRounds,
      roundKey,
      bestResult: bestCandidate?.result,
      bestPlan: bestCandidate ?? undefined,
    });
  };

  // Round 1: 多启发式构造基线
  const baseline = runConstructiveBaseline(workParts, usableW, usableH, margin, effGap, rotMode, cutMode);
  record(
    'r1-baseline',
    cutMode === 'guillotine' ? 'guillotine' : cutMode === 'commonLine' ? 'commonLine' : 'maxRects',
    cutMode,
    sheetW,
    sheetH,
    usableW,
    usableH,
    baseline,
  );
  emit(1, 'cad.nest.roundBaseline');

  // Round 2: 独立一刀切方案（若当前为 CNC 自由模式，保留给推台锯客户对比）
  const guilBase =
    cutMode === 'guillotine'
      ? baseline
      : runConstructiveBaseline(workParts, usableW, usableH, margin, effGap, rotMode, 'guillotine');
  const guilPolished = compactLastSheetByStripSearch(
    workParts,
    ruinAndRecreateLNS(workParts, guilBase, usableW, usableH, margin, effGap, rotMode, 'guillotine', 0x911101, 60, 22),
    usableW,
    usableH,
    margin,
    effGap,
    rotMode,
    'guillotine',
  );
  record('r2-guillotine', 'guillotine', 'guillotine', sheetW, sheetH, usableW, usableH, guilPolished);
  emit(2, 'cad.nest.roundGuillotine');

  // Rounds 3..8: 6 轮多种子 Ruin-and-Recreate LNS 搜索
  let currentBestSol = baseline;
  const seeds = [0x51ba1e57, 0x20261201, 0x7f4a7c15, 0x9e3779b9, 0xdeadbeef, 0xcafebabe];
  for (let r = 0; r < seeds.length; r++) {
    const startFrom = r % 2 === 0 ? currentBestSol : baseline;
    const iters = workParts.length <= 40 ? 90 : workParts.length <= 100 ? 55 : 25;
    const lnsSol = ruinAndRecreateLNS(
      workParts,
      startFrom,
      usableW,
      usableH,
      margin,
      effGap,
      rotMode,
      cutMode,
      seeds[r],
      iters,
      28,
    );
    if (isBetterSolution(lnsSol, currentBestSol)) {
      currentBestSol = lnsSol;
    }
    record(
      `r${3 + r}-lns`,
      cutMode === 'commonLine' ? 'commonLine' : cutMode === 'guillotine' ? 'guillotine' : 'lns',
      cutMode,
      sheetW,
      sheetH,
      usableW,
      usableH,
      lnsSol,
    );
    emit(3 + r, 'cad.nest.roundLns');
  }

  // Round 9: 末板双向二分条带收缩
  const stripped = compactLastSheetByStripSearch(
    workParts,
    currentBestSol,
    usableW,
    usableH,
    margin,
    effGap,
    rotMode,
    cutMode,
  );
  if (isBetterSolution(stripped, currentBestSol)) currentBestSol = stripped;
  record(
    'r9-strip',
    cutMode === 'commonLine' ? 'commonLine' : cutMode === 'guillotine' ? 'guillotine' : 'lns',
    cutMode,
    sheetW,
    sheetH,
    usableW,
    usableH,
    stripped,
  );
  emit(9, 'cad.nest.roundStrip');

  // Round 10: 真实轮廓咬合 + 孔内套裁
  const trueShaped = compactSheetPlacements(
    workParts,
    currentBestSol,
    usableW,
    usableH,
    margin,
    effGap,
    rotMode,
    trueShape,
  );
  if (isBetterSolution(trueShaped, currentBestSol)) currentBestSol = trueShaped;
  record('r10-trueshape', trueShape && cutMode !== 'guillotine' ? 'trueShape' : 'lns', cutMode, sheetW, sheetH, usableW, usableH, trueShaped);
  emit(10, 'cad.nest.roundTrueShape');

  // Round 11: 终轮深度精炼（再对 LNS 最优补一次条带收缩 + 紧实化）
  const deepLns = ruinAndRecreateLNS(
    workParts,
    currentBestSol,
    usableW,
    usableH,
    margin,
    effGap,
    rotMode,
    cutMode,
    0x31415926,
    workParts.length <= 40 ? 110 : 60,
    35,
  );
  const deepCompacted = compactSheetPlacements(
    workParts,
    compactLastSheetByStripSearch(workParts, deepLns, usableW, usableH, margin, effGap, rotMode, cutMode),
    usableW,
    usableH,
    margin,
    effGap,
    rotMode,
    trueShape,
  );
  record(
    'r11-deep',
    cutMode === 'commonLine' ? 'commonLine' : cutMode === 'guillotine' ? 'guillotine' : 'lns',
    cutMode,
    sheetW,
    sheetH,
    usableW,
    usableH,
    deepCompacted,
  );
  emit(11, 'cad.nest.roundDeep');

  // Round 12: 横/竖板方向自动对比
  if (compareOrient) {
    const rW = sheetH;
    const rH = sheetW;
    const ruW = rW - margin * 2;
    const ruH = rH - margin * 2;
    if (ruW > 10 && ruH > 10) {
      let rSol = runConstructiveBaseline(workParts, ruW, ruH, margin, effGap, rotMode, cutMode);
      rSol = ruinAndRecreateLNS(workParts, rSol, ruW, ruH, margin, effGap, rotMode, cutMode, 0x27182818, 90, 35);
      rSol = compactLastSheetByStripSearch(workParts, rSol, ruW, ruH, margin, effGap, rotMode, cutMode);
      rSol = compactSheetPlacements(workParts, rSol, ruW, ruH, margin, effGap, rotMode, trueShape);
      record('r12-rotated-sheet', 'rotatedSheet', cutMode, rW, rH, ruW, ruH, rSol);
    }
    emit(12, 'cad.nest.roundRotateSheet');
  }

  // 按“未排件少 -> 用板少 -> 余料最优”排序并去重选出 Top 4
  const cmpCand = (a: NestingPlanCandidate, b: NestingPlanCandidate): number => {
    if (a.result.unplacedCount !== b.result.unplacedCount) {
      return a.result.unplacedCount - b.result.unplacedCount;
    }
    if (a.result.sheetCount !== b.result.sheetCount) {
      return a.result.sheetCount - b.result.sheetCount;
    }
    return a.wasteScore - b.wasteScore;
  };

  pool.sort(cmpCand);
  const deduped: NestingPlanCandidate[] = [];
  const seenSig = new Set<string>();
  for (const c of pool) {
    const sig = `${Math.round(c.sheetWidth)}x${Math.round(c.sheetHeight)}:${c.isGuillotine ? 'G' : c.cutMode}:${c.result.unplacedCount}:${c.result.sheetCount}:${c.result.lastSheetUsedWidth ?? 0}x${c.result.lastSheetUsedHeight ?? 0}`;
    if (seenSig.has(sig)) continue;
    seenSig.add(sig);
    deduped.push(c);
  }

  const topPlans = deduped.slice(0, 4);

  // 若用户选择 CNC 模式且 Top 4 中暂无推台锯一刀切方案，保留最佳一刀切方案在末位方便对比
  if (cutMode === 'cnc' && !topPlans.some((p) => p.isGuillotine)) {
    const bestGuil = deduped.find((p) => p.isGuillotine);
    if (
      bestGuil &&
      topPlans.length > 0 &&
      bestGuil.result.unplacedCount <= topPlans[0].result.unplacedCount &&
      bestGuil.result.sheetCount <= topPlans[0].result.sheetCount + 1
    ) {
      if (topPlans.length < 4) topPlans.push(bestGuil);
      else topPlans[3] = bestGuil;
    }
  }

  return { topPlans };
}
