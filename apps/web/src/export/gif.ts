/**
 * 零依赖 GIF89a 编码器（Median-Cut 256 色自适应调色板 + 4×4 Bayer 有序抖动 + 变长 LZW 压缩）。
 * 支持流式逐帧写入，避免同时缓存全部未压缩 RGBA 帧导致高内存占用。
 */

const BAYER_4X4 = new Int8Array([
  -8, 0, -6, 2,
  4, -4, 6, -2,
  -5, 3, -7, 1,
  7, -1, 5, -3,
]);

const HIST_SIZE = 32768; // 5-5-5 RGB
const LZW_HASH_SIZE = 5003; // 质数 > 4096

class ByteStream {
  private buf: Uint8Array;
  private len = 0;

  constructor(initialCapacity = 65536) {
    this.buf = new Uint8Array(initialCapacity);
  }

  private ensure(extra: number): void {
    const need = this.len + extra;
    if (need <= this.buf.length) return;
    let next = this.buf.length * 2;
    while (next < need) next *= 2;
    const grown = new Uint8Array(next);
    grown.set(this.buf.subarray(0, this.len));
    this.buf = grown;
  }

  writeByte(b: number): void {
    this.ensure(1);
    this.buf[this.len++] = b & 0xff;
  }

  writeU16(v: number): void {
    this.ensure(2);
    this.buf[this.len++] = v & 0xff;
    this.buf[this.len++] = (v >>> 8) & 0xff;
  }

  writeBytes(bytes: Uint8Array, length = bytes.length): void {
    this.ensure(length);
    this.buf.set(bytes.subarray(0, length), this.len);
    this.len += length;
  }

  writeAscii(text: string): void {
    this.ensure(text.length);
    for (let i = 0; i < text.length; i++) {
      this.buf[this.len++] = text.charCodeAt(i) & 0xff;
    }
  }

  toUint8Array(): Uint8Array {
    return this.buf.slice(0, this.len);
  }
}

interface ColorBox {
  start: number;
  end: number;
  rMin: number;
  rMax: number;
  gMin: number;
  gMax: number;
  bMin: number;
  bMax: number;
  count: number;
}

function measureBox(bins: Int32Array, hist: Uint32Array, start: number, end: number): ColorBox {
  let rMin = 31;
  let rMax = 0;
  let gMin = 31;
  let gMax = 0;
  let bMin = 31;
  let bMax = 0;
  let count = 0;
  for (let i = start; i < end; i++) {
    const idx = bins[i];
    const r = (idx >>> 10) & 31;
    const g = (idx >>> 5) & 31;
    const b = idx & 31;
    if (r < rMin) rMin = r;
    if (r > rMax) rMax = r;
    if (g < gMin) gMin = g;
    if (g > gMax) gMax = g;
    if (b < bMin) bMin = b;
    if (b > bMax) bMax = b;
    count += hist[idx];
  }
  return { start, end, rMin, rMax, gMin, gMax, bMin, bMax, count };
}

function clampByte(v: number): number {
  return v < 0 ? 0 : v > 255 ? 255 : v;
}

export interface QuantizedFrame {
  palette: Uint8Array; // 256 * 3 bytes
  indices: Uint8Array; // width * height bytes
}

/**
 * 将一帧 RGBA 图像量化为 256 色自适应调色板与索引图。
 */
export function quantizeRgba(
  rgba: Uint8ClampedArray | Uint8Array,
  width: number,
  height: number,
  dither = true,
): QuantizedFrame {
  const pixelCount = width * height;
  const hist = new Uint32Array(HIST_SIZE);
  for (let p = 0; p < pixelCount; p++) {
    const o = p << 2;
    const key = ((rgba[o] >>> 3) << 10) | ((rgba[o + 1] >>> 3) << 5) | (rgba[o + 2] >>> 3);
    hist[key]++;
  }

  let unique = 0;
  for (let i = 0; i < HIST_SIZE; i++) {
    if (hist[i] > 0) unique++;
  }

  const bins = new Int32Array(Math.max(1, unique));
  let bi = 0;
  for (let i = 0; i < HIST_SIZE; i++) {
    if (hist[i] > 0) bins[bi++] = i;
  }

  const palette = new Uint8Array(256 * 3);
  let paletteCount = 0;

  if (unique === 0) {
    paletteCount = 1;
  } else if (unique <= 256) {
    // 颜色数不超过 256，直接精确映射（保留原像素平均值，画质无损）
    const sumR = new Float64Array(unique);
    const sumG = new Float64Array(unique);
    const sumB = new Float64Array(unique);
    const keyToSlot = new Int16Array(HIST_SIZE).fill(-1);
    for (let i = 0; i < unique; i++) keyToSlot[bins[i]] = i;
    for (let p = 0; p < pixelCount; p++) {
      const o = p << 2;
      const key = ((rgba[o] >>> 3) << 10) | ((rgba[o + 1] >>> 3) << 5) | (rgba[o + 2] >>> 3);
      const slot = keyToSlot[key];
      sumR[slot] += rgba[o];
      sumG[slot] += rgba[o + 1];
      sumB[slot] += rgba[o + 2];
    }
    for (let i = 0; i < unique; i++) {
      const c = hist[bins[i]];
      palette[i * 3] = Math.round(sumR[i] / c);
      palette[i * 3 + 1] = Math.round(sumG[i] / c);
      palette[i * 3 + 2] = Math.round(sumB[i] / c);
    }
    paletteCount = unique;
  } else {
    // Median-Cut 分割为 256 个颜色盒
    const boxes: ColorBox[] = [measureBox(bins, hist, 0, unique)];
    const bucketCounts = new Int32Array(32);
    const bucketStarts = new Int32Array(32);
    const scratch = new Int32Array(unique);

    while (boxes.length < 256) {
      let bestIdx = -1;
      let bestScore = 0;
      for (let i = 0; i < boxes.length; i++) {
        const b = boxes[i];
        if (b.end - b.start < 2) continue;
        const range = Math.max(b.rMax - b.rMin, b.gMax - b.gMin, b.bMax - b.bMin);
        if (range <= 0) continue;
        const score = range * Math.sqrt(b.count);
        if (score > bestScore) {
          bestScore = score;
          bestIdx = i;
        }
      }
      if (bestIdx < 0) break;

      const box = boxes[bestIdx];
      const rSpan = box.rMax - box.rMin;
      const gSpan = box.gMax - box.gMin;
      const bSpan = box.bMax - box.bMin;
      const shift = gSpan >= rSpan && gSpan >= bSpan ? 5 : rSpan >= bSpan ? 10 : 0;

      // 32 桶 O(N) 计数排序
      bucketCounts.fill(0);
      for (let i = box.start; i < box.end; i++) {
        bucketCounts[(bins[i] >>> shift) & 31]++;
      }
      let pos = 0;
      for (let c = 0; c < 32; c++) {
        bucketStarts[c] = pos;
        pos += bucketCounts[c];
      }
      for (let i = box.start; i < box.end; i++) {
        const idx = bins[i];
        const ch = (idx >>> shift) & 31;
        scratch[bucketStarts[ch]++] = idx;
      }
      for (let i = 0; i < box.end - box.start; i++) {
        bins[box.start + i] = scratch[i];
      }

      const half = box.count / 2;
      let acc = 0;
      let split = box.start + 1;
      for (let i = box.start; i < box.end - 1; i++) {
        acc += hist[bins[i]];
        split = i + 1;
        if (acc >= half) break;
      }

      boxes[bestIdx] = measureBox(bins, hist, box.start, split);
      boxes.push(measureBox(bins, hist, split, box.end));
    }

    paletteCount = boxes.length;
    for (let i = 0; i < paletteCount; i++) {
      const box = boxes[i];
      let sr = 0;
      let sg = 0;
      let sb = 0;
      let total = 0;
      for (let j = box.start; j < box.end; j++) {
        const idx = bins[j];
        const w = hist[idx];
        const r5 = (idx >>> 10) & 31;
        const g5 = (idx >>> 5) & 31;
        const b5 = idx & 31;
        sr += ((r5 << 3) | (r5 >>> 2)) * w;
        sg += ((g5 << 3) | (g5 >>> 2)) * w;
        sb += ((b5 << 3) | (b5 >>> 2)) * w;
        total += w;
      }
      if (total > 0) {
        palette[i * 3] = Math.round(sr / total);
        palette[i * 3 + 1] = Math.round(sg / total);
        palette[i * 3 + 2] = Math.round(sb / total);
      }
    }
  }

  // 用 5-5-5 LUT 缓存最近调色板索引（加权感知 RGB 距离）
  const lut = new Int16Array(HIST_SIZE).fill(-1);
  const nearest = (key: number): number => {
    const hit = lut[key];
    if (hit >= 0) return hit;
    const r5 = (key >>> 10) & 31;
    const g5 = (key >>> 5) & 31;
    const b5 = key & 31;
    const r = (r5 << 3) | (r5 >>> 2);
    const g = (g5 << 3) | (g5 >>> 2);
    const b = (b5 << 3) | (b5 >>> 2);
    let best = 0;
    let bestDist = Infinity;
    for (let i = 0; i < paletteCount; i++) {
      const dr = r - palette[i * 3];
      const dg = g - palette[i * 3 + 1];
      const db = b - palette[i * 3 + 2];
      const dist = 2 * dr * dr + 4 * dg * dg + 3 * db * db;
      if (dist < bestDist) {
        bestDist = dist;
        best = i;
        if (dist === 0) break;
      }
    }
    lut[key] = best;
    return best;
  };

  const indices = new Uint8Array(pixelCount);
  const useDither = dither && unique > 256;
  if (!useDither) {
    for (let p = 0; p < pixelCount; p++) {
      const o = p << 2;
      const key = ((rgba[o] >>> 3) << 10) | ((rgba[o + 1] >>> 3) << 5) | (rgba[o + 2] >>> 3);
      indices[p] = nearest(key);
    }
  } else {
    let p = 0;
    for (let y = 0; y < height; y++) {
      const rowOffset = (y & 3) << 2;
      for (let x = 0; x < width; x++, p++) {
        const o = p << 2;
        const delta = BAYER_4X4[rowOffset | (x & 3)];
        const r = clampByte(rgba[o] + delta);
        const g = clampByte(rgba[o + 1] + delta);
        const b = clampByte(rgba[o + 2] + delta);
        const key = ((r >>> 3) << 10) | ((g >>> 3) << 5) | (b >>> 3);
        indices[p] = nearest(key);
      }
    }
  }

  return { palette, indices };
}

/**
 * 将索引像素流编码为 GIF 变长 LZW 字节子块（含 minCodeSize 与 0x00 块终止符）。
 */
export function writeLzwImageData(out: ByteStream, indices: Uint8Array, minCodeSize = 8): void {
  out.writeByte(minCodeSize);
  const clearCode = 1 << minCodeSize;
  const eoiCode = clearCode + 1;

  const keys = new Int32Array(LZW_HASH_SIZE).fill(-1);
  const vals = new Int16Array(LZW_HASH_SIZE);
  const block = new Uint8Array(255);
  let blockLen = 0;

  let bitBuf = 0;
  let bitCount = 0;

  const flushBlock = () => {
    if (blockLen === 0) return;
    out.writeByte(blockLen);
    out.writeBytes(block, blockLen);
    blockLen = 0;
  };

  const emitCode = (code: number, size: number) => {
    bitBuf |= code << bitCount;
    bitCount += size;
    while (bitCount >= 8) {
      block[blockLen++] = bitBuf & 0xff;
      if (blockLen === 255) flushBlock();
      bitBuf >>>= 8;
      bitCount -= 8;
    }
  };

  let codeSize = minCodeSize + 1;
  let maxCode = (1 << codeSize) - 1;
  let nextCode = eoiCode + 1;

  emitCode(clearCode, codeSize);

  if (indices.length > 0) {
    let prefix = indices[0];
    for (let i = 1; i < indices.length; i++) {
      const k = indices[i];
      const key = (prefix << 8) | k;
      let slot = ((k << 4) ^ prefix) % LZW_HASH_SIZE;
      const step = slot === 0 ? 1 : LZW_HASH_SIZE - slot;

      let found = -1;
      for (;;) {
        const existing = keys[slot];
        if (existing === -1) break;
        if (existing === key) {
          found = vals[slot];
          break;
        }
        slot -= step;
        if (slot < 0) slot += LZW_HASH_SIZE;
      }

      if (found >= 0) {
        prefix = found;
        continue;
      }

      emitCode(prefix, codeSize);

      if (nextCode < 4096) {
        if (nextCode > maxCode && codeSize < 12) {
          codeSize++;
          maxCode = (1 << codeSize) - 1;
        }
        keys[slot] = key;
        vals[slot] = nextCode++;
      } else {
        emitCode(clearCode, codeSize);
        keys.fill(-1);
        codeSize = minCodeSize + 1;
        maxCode = (1 << codeSize) - 1;
        nextCode = eoiCode + 1;
      }
      prefix = k;
    }

    emitCode(prefix, codeSize);
    // 解码器读取完最后一个 prefix 后若恰好填满当前位宽，会立刻升级位宽再读 EOI
    if (nextCode > maxCode && codeSize < 12) {
      codeSize++;
    }
  }

  emitCode(eoiCode, codeSize);
  if (bitCount > 0) {
    block[blockLen++] = bitBuf & 0xff;
  }
  flushBlock();
  out.writeByte(0); // 块终止符
}

export interface GifWriterOptions {
  /** 循环播放（默认 true，0 表示无限循环） */
  loop?: boolean;
  /** 4×4 Bayer 抖动平滑渐变（默认 true） */
  dither?: boolean;
}

/**
 * 流式 GIF89a 写入器：每帧调用 addFrame() 立即量化并压缩，finish() 返回完整 GIF 字节。
 */
export class GifWriter {
  private readonly out = new ByteStream(131072);
  private readonly loop: boolean;
  private readonly dither: boolean;
  private headerWritten = false;
  private finished = false;
  private _frames = 0;

  constructor(
    readonly width: number,
    readonly height: number,
    options: GifWriterOptions = {},
  ) {
    this.loop = options.loop !== false;
    this.dither = options.dither !== false;
  }

  get frameCount(): number {
    return this._frames;
  }

  /**
   * 追加一帧。
   * @param rgba 长度必须为 width * height * 4
   * @param delayMs 帧停留时长（毫秒），自动四舍五入为 GIF 百分之一秒（最小 20ms）
   */
  addFrame(rgba: Uint8ClampedArray | Uint8Array, delayMs: number): void {
    if (this.finished) throw new Error('GifWriter already finished');
    const { palette, indices } = quantizeRgba(rgba, this.width, this.height, this.dither);

    if (!this.headerWritten) {
      this.headerWritten = true;
      // GIF89a 文件头
      this.out.writeAscii('GIF89a');
      // Logical Screen Descriptor（256 色全局调色板，使用首帧调色板兼顾老解码器）
      this.out.writeU16(this.width);
      this.out.writeU16(this.height);
      this.out.writeByte(0xf7); // GCT=1, colorRes=7 (8bit), sort=0, size=7 (256 colors)
      this.out.writeByte(0); // 背景色索引
      this.out.writeByte(0); // 像素宽高比
      this.out.writeBytes(palette, 768);

      if (this.loop) {
        // NETSCAPE2.0 无限循环扩展块
        this.out.writeByte(0x21);
        this.out.writeByte(0xff);
        this.out.writeByte(0x0b);
        this.out.writeAscii('NETSCAPE2.0');
        this.out.writeByte(0x03);
        this.out.writeByte(0x01);
        this.out.writeU16(0); // 0 = 无限循环
        this.out.writeByte(0x00);
      }
    }

    const delayCs = Math.max(2, Math.round(delayMs / 10));
    // Graphic Control Extension
    this.out.writeByte(0x21);
    this.out.writeByte(0xf9);
    this.out.writeByte(0x04);
    this.out.writeByte(0x04); // disposal=1 (do not dispose), no user input, no transparency
    this.out.writeU16(delayCs);
    this.out.writeByte(0x00);
    this.out.writeByte(0x00);

    // Image Descriptor（每帧携带自己的 256 色局部调色板，保证色彩准确）
    this.out.writeByte(0x2c);
    this.out.writeU16(0);
    this.out.writeU16(0);
    this.out.writeU16(this.width);
    this.out.writeU16(this.height);
    this.out.writeByte(0x87); // LCT=1, interlace=0, sort=0, size=7 (256 colors)
    this.out.writeBytes(palette, 768);

    writeLzwImageData(this.out, indices, 8);
    this._frames++;
  }

  finishBytes(): Uint8Array {
    if (!this.finished) {
      if (!this.headerWritten) {
        // 兜底：避免无帧调用产出损坏文件
        this.addFrame(new Uint8ClampedArray(this.width * this.height * 4), 100);
      }
      this.finished = true;
      this.out.writeByte(0x3b); // GIF Trailer
    }
    return this.out.toUint8Array();
  }

  finishBlob(): Blob {
    const bytes = this.finishBytes();
    return new Blob([bytes as BlobPart], { type: 'image/gif' });
  }
}
