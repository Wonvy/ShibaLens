import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import {
  advanceAssemblyTime,
  AssemblyController,
  clampAssemblySpeed,
  collectAssemblyPartsMeta,
  computeAssemblyDuration,
  computeAssemblyFrame,
  DEFAULT_ASSEMBLY_CONFIG,
  normalizeModel,
} from '../packages/core/src';
import { computeExportTiming } from '../apps/web/src/export/animationExport';
import { GifWriter, quantizeRgba } from '../apps/web/src/export/gif';
import { wrapCanvasText } from '../apps/web/src/export/assemblyOverlay';
import { autoGroupStepsByKey, orderStepsByPick, similarNameGroupKey } from '../apps/web/src/actions';
import type { AssemblyStepItem } from '../apps/web/src/store';

/**
 * 独立标准 GIF89a 解析器 + 变长 LZW 解码器（用于测试编码器输出的字节级合规性与像素往返一致性）。
 */
function decodeGif89a(bytes: Uint8Array): {
  header: string;
  width: number;
  height: number;
  hasNetscapeLoop: boolean;
  frames: { delayCs: number; width: number; height: number; palette: Uint8Array; indices: Uint8Array }[];
} {
  let pos = 0;
  const readByte = () => bytes[pos++];
  const readU16 = () => {
    const v = bytes[pos] | (bytes[pos + 1] << 8);
    pos += 2;
    return v;
  };
  const header = String.fromCharCode(...bytes.slice(0, 6));
  pos = 6;
  const width = readU16();
  const height = readU16();
  const lsdPacked = readByte();
  readByte(); // bg
  readByte(); // aspect
  let gct: Uint8Array | null = null;
  if (lsdPacked & 0x80) {
    const size = 3 * (1 << ((lsdPacked & 0x07) + 1));
    gct = bytes.slice(pos, pos + size);
    pos += size;
  }

  let hasNetscapeLoop = false;
  let nextDelayCs = 0;
  const frames: { delayCs: number; width: number; height: number; palette: Uint8Array; indices: Uint8Array }[] = [];

  while (pos < bytes.length) {
    const intro = readByte();
    if (intro === 0x3b) break; // Trailer
    if (intro === 0x21) {
      const label = readByte();
      if (label === 0xf9) {
        const blockSize = readByte();
        expect(blockSize).toBe(4);
        readByte(); // packed
        nextDelayCs = readU16();
        readByte(); // transparent index
        expect(readByte()).toBe(0);
      } else if (label === 0xff) {
        const blockSize = readByte();
        const appId = String.fromCharCode(...bytes.slice(pos, pos + blockSize));
        pos += blockSize;
        if (appId === 'NETSCAPE2.0') hasNetscapeLoop = true;
        while (true) {
          const subLen = readByte();
          if (subLen === 0) break;
          pos += subLen;
        }
      } else {
        while (true) {
          const subLen = readByte();
          if (subLen === 0) break;
          pos += subLen;
        }
      }
      continue;
    }
    if (intro === 0x2c) {
      readU16(); // left
      readU16(); // top
      const fw = readU16();
      const fh = readU16();
      const packed = readByte();
      let palette = gct!;
      if (packed & 0x80) {
        const size = 3 * (1 << ((packed & 0x07) + 1));
        palette = bytes.slice(pos, pos + size);
        pos += size;
      }
      const minCodeSize = readByte();
      // 读取 LZW 子块流
      const lzwChunks: number[] = [];
      while (true) {
        const subLen = readByte();
        if (subLen === 0) break;
        for (let i = 0; i < subLen; i++) lzwChunks.push(readByte());
      }
      const indices = decodeLzw(new Uint8Array(lzwChunks), minCodeSize, fw * fh);
      frames.push({ delayCs: nextDelayCs, width: fw, height: fh, palette, indices });
      nextDelayCs = 0;
      continue;
    }
    throw new Error(`Unexpected GIF introducer: 0x${intro.toString(16)} at ${pos - 1}`);
  }

  return { header, width, height, hasNetscapeLoop, frames };
}

function decodeLzw(data: Uint8Array, minCodeSize: number, expectedLen: number): Uint8Array {
  const clearCode = 1 << minCodeSize;
  const eoiCode = clearCode + 1;
  let codeSize = minCodeSize + 1;
  let bitPos = 0;

  const readCode = (): number => {
    let val = 0;
    for (let i = 0; i < codeSize; i++) {
      const byteIdx = bitPos >>> 3;
      const bitIdx = bitPos & 7;
      if (byteIdx >= data.length) throw new Error('Unexpected EOF in LZW stream');
      val |= ((data[byteIdx] >>> bitIdx) & 1) << i;
      bitPos++;
    }
    return val;
  };

  let dict: number[][] = [];
  const resetDict = () => {
    dict = [];
    for (let i = 0; i < clearCode; i++) dict[i] = [i];
    dict[clearCode] = [];
    dict[eoiCode] = [];
    codeSize = minCodeSize + 1;
  };
  resetDict();

  const out: number[] = [];
  let prev: number[] | null = null;

  while (true) {
    const code = readCode();
    if (code === clearCode) {
      resetDict();
      prev = null;
      continue;
    }
    if (code === eoiCode) break;

    let entry: number[];
    if (code < dict.length) {
      entry = dict[code];
    } else if (code === dict.length && prev !== null) {
      entry = [...prev, prev[0]];
    } else {
      throw new Error(`Invalid LZW code ${code} (dict size ${dict.length})`);
    }
    for (let i = 0; i < entry.length; i++) out.push(entry[i]);

    if (prev !== null && dict.length < 4096) {
      dict.push([...prev, entry[0]]);
      if (dict.length === 1 << codeSize && codeSize < 12) {
        codeSize++;
      }
    }
    prev = entry;
  }

  expect(out.length).toBe(expectedLen);
  return new Uint8Array(out);
}

describe('computeAssemblyFrame', () => {
  it('advances sequentially across parts, rotates continuously, and enters completed hold state', () => {
    const cfg = { ...DEFAULT_ASSEMBLY_CONFIG, stepDuration: 1.0, endHold: 1.0, rotate: true, rotationDegrees: 360, rotationDirection: 1 as const };
    expect(computeAssemblyDuration(3, 1.0, 1.0)).toBe(4.0);

    const f0 = computeAssemblyFrame(0, cfg, 3);
    expect(f0.stepIndex).toBe(0);
    expect(f0.insertOffsetFactor).toBeCloseTo(1, 5);
    expect(f0.rotationRad).toBeCloseTo(0, 5);
    expect(f0.completed).toBe(false);

    const fMid = computeAssemblyFrame(1.5, cfg, 3);
    expect(fMid.stepIndex).toBe(1);
    expect(fMid.insertOffsetFactor).toBeGreaterThan(0);
    expect(fMid.insertOffsetFactor).toBeLessThan(1);
    expect(fMid.rotationRad).toBeCloseTo((1.5 / 4.0) * Math.PI * 2, 5);

    const fHold = computeAssemblyFrame(3.5, cfg, 3);
    expect(fHold.completed).toBe(true);
    expect(fHold.stepIndex).toBe(-1);
    expect(fHold.insertedCount).toBe(3);
    expect(fHold.rotationRad).toBeCloseTo((3.5 / 4.0) * Math.PI * 2, 5);

    const fReverse = computeAssemblyFrame(2.0, { ...cfg, rotationDirection: -1 }, 3);
    expect(fReverse.rotationRad).toBeCloseTo(-Math.PI, 5);

    const fNoRot = computeAssemblyFrame(2.0, { ...cfg, rotate: false }, 3);
    expect(fNoRot.rotationRad).toBe(0);
  });

  it('scales playback advancement and export timing accurately across speeds', () => {
    expect(clampAssemblySpeed(0.1)).toBe(0.25);
    expect(clampAssemblySpeed(10)).toBe(4);
    expect(clampAssemblySpeed(Number.NaN)).toBe(1);
    expect(clampAssemblySpeed(-2)).toBe(1);
    expect(clampAssemblySpeed(1.5)).toBe(1.5);

    // 0.5x 慢速、2x 快速与循环/单次结尾边界
    expect(advanceAssemblyTime(1.0, 0.5, 4.0, 0.5, true)).toEqual({ time: 1.25, playing: true });
    expect(advanceAssemblyTime(1.0, 0.5, 4.0, 2, true)).toEqual({ time: 2.0, playing: true });
    expect(advanceAssemblyTime(3.5, 0.5, 4.0, 2, true)).toEqual({ time: 0.5, playing: true });
    expect(advanceAssemblyTime(3.5, 0.5, 4.0, 2, false)).toEqual({ time: 4.0, playing: false });
    expect(advanceAssemblyTime(0, 0.1, 0, 2, true)).toEqual({ time: 0, playing: false });

    // GIF/WebM 导出时长与帧间隔随播放倍速同步缩放
    const t1 = computeExportTiming(8.0, 15, 1, 'gif');
    const t2 = computeExportTiming(8.0, 15, 2, 'gif');
    const tHalf = computeExportTiming(8.0, 15, 0.5, 'gif');
    expect(t1.effectiveDuration).toBeCloseTo(8.0, 5);
    expect(t2.effectiveDuration).toBeCloseTo(4.0, 5);
    expect(t2.frameCount).toBe(60);
    expect(t2.frameCount * t2.frameDelayMs).toBeCloseTo(4000, 3);
    expect(tHalf.effectiveDuration).toBeCloseTo(16.0, 5);
    expect(tHalf.frameCount).toBe(240);
    expect(tHalf.frameCount * tHalf.frameDelayMs).toBeCloseTo(16000, 3);

    // 超长低速动画触发 GIF 360 帧上限时仍保持总导出时长精准
    const tLong = computeExportTiming(30.0, 24, 0.5, 'gif');
    expect(tLong.frameCount).toBe(360);
    expect(tLong.frameCount * tLong.frameDelayMs).toBeCloseTo(60000, 3);
  });
});

describe('AssemblyController', () => {
  function buildSampleAssembly() {
    const pivot = new THREE.Group();
    const wrapper = new THREE.Group();
    pivot.add(wrapper);

    const root = new THREE.Group();
    root.name = 'Assembly';
    const mat = new THREE.MeshStandardMaterial();

    const p1 = new THREE.Mesh(new THREE.BoxGeometry(2, 2, 2), mat);
    p1.name = 'Base';
    p1.position.set(10, 0, 0);
    p1.userData.slProps = { Description: '底座部件' };

    const p2 = new THREE.Mesh(new THREE.BoxGeometry(2, 2, 2), mat);
    p2.name = 'Top';
    p2.position.set(10, 4, 0);
    p2.scale.set(-1, 1, 1); // 镜像零件

    const p3 = new THREE.Mesh(new THREE.BoxGeometry(2, 2, 2), mat);
    p3.name = 'Side';
    p3.position.set(14, 2, 0);
    p3.visible = false; // 原本隐藏

    root.add(p1, p2, p3);
    const normalized = normalizeModel(root, 'Assembly');
    wrapper.add(normalized);
    pivot.updateMatrixWorld(true);
    return { pivot, wrapper, root: normalized, p1, p2, p3 };
  }

  it('inserts parts in custom order while rotating around off-origin model center and resets losslessly', () => {
    const { pivot, wrapper, root, p1, p2, p3 } = buildSampleAssembly();
    const meta = collectAssemblyPartsMeta(root);
    expect(meta).toHaveLength(3);
    expect(meta[0].description).toBe('底座部件');
    expect(meta[1].centerY).toBeGreaterThan(meta[0].centerY);

    const ctrl = new AssemblyController();
    // 自定义插入顺序：先 Top(p2)，再 Base(p1)；跳过 Side(p3)
    ctrl.prepare(root, wrapper, pivot, 5, {
      ...DEFAULT_ASSEMBLY_CONFIG,
      steps: [[p2.id], [p1.id]],
      stepDuration: 1,
      endHold: 1,
      insertMode: 'top',
      insertDistance: 1,
      rotate: true,
      rotationAxis: 'y',
      rotationDegrees: 180,
      rotationDirection: 1,
    });

    // t = 0: p2 刚开始从上方飞入，p1 和 p3 隐藏
    const s0 = ctrl.apply(0, true, true);
    expect(s0.active).toBe(true);
    expect(s0.stepIndex).toBe(0);
    expect(s0.activePartId).toBe(p2.id);
    expect(s0.activePartIds).toEqual([p2.id]);
    expect(p2.visible).toBe(true);
    expect(p1.visible).toBe(false);
    expect(p3.visible).toBe(false);
    expect(p2.position.y).toBeCloseTo(4 + 5, 4);
    // 镜像零件 X 轴负缩放符号必须保持不变
    expect(p2.scale.x).toBeLessThan(0);

    // t = 1.5 (总时长 3s 的一半 -> 旋转 90°): p2 已归位，p1 正在飞入
    const s1 = ctrl.apply(1.5, true, true);
    expect(s1.stepIndex).toBe(1);
    expect(s1.activePartId).toBe(p1.id);
    expect(s1.activePartIds).toEqual([p1.id]);
    expect(p2.visible).toBe(true);
    expect(p2.position.y).toBeCloseTo(4, 4);
    expect(p2.scale.x).toBeCloseTo(-1, 5);
    expect(p1.visible).toBe(true);
    expect(p1.position.y).toBeGreaterThan(0);
    expect(p3.visible).toBe(false);

    // 旋转必须围绕模型中心（约 x=12, y=2, z=0），而不是围绕世界原点 (0,0,0)
    const pivotCenterWorld = pivot.position.clone();
    expect(pivotCenterWorld.x).toBeCloseTo(12, 3);
    expect(pivotCenterWorld.y).toBeCloseTo(2, 3);
    const euler = new THREE.Euler().setFromQuaternion(pivot.quaternion, 'YXZ');
    expect(euler.y).toBeCloseTo(Math.PI / 2, 4);

    // reset 后所有位置、缩放、原始显隐（包括 p3 originally false）与枢轴变换无损恢复
    ctrl.reset();
    expect(ctrl.active).toBe(false);
    expect(p1.position.toArray()).toEqual([10, 0, 0]);
    expect(p2.position.toArray()).toEqual([10, 4, 0]);
    expect(p2.scale.toArray()).toEqual([-1, 1, 1]);
    expect(p1.visible).toBe(true);
    expect(p2.visible).toBe(true);
    expect(p3.visible).toBe(false);
    expect(pivot.position.length()).toBe(0);
    expect(wrapper.position.length()).toBe(0);
  });

  it('inserts all parts in the same group simultaneously in a single step and computes combined group anchor', () => {
    const { pivot, wrapper, root, p1, p2, p3 } = buildSampleAssembly();
    const ctrl = new AssemblyController();
    // 步骤 0: [p1] 单件，步骤 1: [p2, p3] 分组同时出现
    ctrl.prepare(root, wrapper, pivot, 5, {
      ...DEFAULT_ASSEMBLY_CONFIG,
      steps: [[p1.id], [p2.id, p3.id]],
      stepDuration: 1,
      endHold: 1,
      insertMode: 'top',
      insertDistance: 1,
      rotate: false,
    });

    expect(ctrl.totalSteps).toBe(2);
    expect(ctrl.totalParts).toBe(3);

    // 步骤 0：仅 p1 可见，同组的 p2、p3 均隐藏
    const s0 = ctrl.apply(0.4, true, true);
    expect(s0.stepIndex).toBe(0);
    expect(s0.activePartIds).toEqual([p1.id]);
    expect(p1.visible).toBe(true);
    expect(p2.visible).toBe(false);
    expect(p3.visible).toBe(false);

    // 步骤 1 开始瞬间：p1 已归位，p2 与 p3 同步出现且同步处于上方起点位置
    const s1Start = ctrl.apply(1.0, true, true);
    expect(s1Start.stepIndex).toBe(1);
    expect(s1Start.activePartIds).toEqual([p2.id, p3.id]);
    expect(p1.visible).toBe(true);
    expect(p1.position.y).toBeCloseTo(0, 4);
    expect(p2.visible).toBe(true);
    expect(p3.visible).toBe(true);
    expect(p2.position.y).toBeCloseTo(4 + 5, 4);
    expect(p3.position.y).toBeCloseTo(2 + 5, 4);

    // 组锚点为 p2(10,4,0) 与 p3(14,2,0) 的中点 (12,3,0)
    const groupAnchor = ctrl.getPartsWorldAnchor([p2.id, p3.id]);
    expect(groupAnchor).not.toBeNull();
    expect(groupAnchor!.x).toBeCloseTo(12, 3);
    expect(groupAnchor!.y).toBeCloseTo(3, 3);
    expect(groupAnchor!.z).toBeCloseTo(0, 3);

    // 步骤 1 落位后：p2、p3 同步到达原位
    ctrl.apply(1.85, true, true);
    expect(p2.position.y).toBeCloseTo(4, 4);
    expect(p3.position.y).toBeCloseTo(2, 4);

    ctrl.reset();
    expect(p3.visible).toBe(false);
  });

  it('auto-groups parts by similar name or model assembly name without losing single items', () => {
    expect(similarNameGroupKey('Bolt 1')).toBe('Bolt');
    expect(similarNameGroupKey('Bolt 4')).toBe('Bolt');
    expect(similarNameGroupKey('Bearing block A2')).toBe('Bearing block A');
    expect(similarNameGroupKey('Base plate')).toBe('Base plate');

    const mk = (id: number, name: string, assemblyName = ''): AssemblyStepItem => ({
      stepId: `s-${id}`,
      parts: [
        {
          id,
          defaultName: name,
          customName: '',
          description: '',
          persistKey: `${name}#0`,
          assemblyName,
          centerY: 0,
          radialDist: 0,
        },
      ],
      customName: '',
      description: '',
      enabled: true,
    });

    const list = [
      mk(1, 'Base plate'),
      mk(2, 'Bolt 1', 'Fasteners'),
      mk(3, 'Bolt 2', 'Fasteners'),
      mk(4, 'Cover'),
      mk(5, 'Bolt 3', 'Fasteners'),
    ];

    const byName = autoGroupStepsByKey(list, (p) => similarNameGroupKey(p.defaultName));
    expect(byName.groupCount).toBe(1);
    expect(byName.steps).toHaveLength(3);
    expect(byName.steps[0].parts.map((p) => p.id)).toEqual([1]);
    expect(byName.steps[1].parts.map((p) => p.id)).toEqual([2, 3, 5]);
    expect(byName.steps[1].customName).toBe('Bolt');
    expect(byName.steps[2].parts.map((p) => p.id)).toEqual([4]);

    const byAsm = autoGroupStepsByKey(list, (p) => p.assemblyName);
    expect(byAsm.groupCount).toBe(1);
    expect(byAsm.steps[1].customName).toBe('Fasteners');
    expect(byAsm.steps[1].parts.map((p) => p.id)).toEqual([2, 3, 5]);

    // 按点选顺序重排：先选 s-4、再 s-1、再 s-5，其余保持原相对顺序接在后面
    const picked = orderStepsByPick(list, ['s-4', 's-1', 's-5', 's-4']);
    expect(picked.map((s) => s.stepId)).toEqual(['s-4', 's-1', 's-5', 's-2', 's-3']);
  });
});

describe('GIF89a encoder', () => {
  it('encodes multi-frame GIF89a with valid headers, Netscape loop, and exact LZW round-trip across code-size & 4096 clear boundaries', () => {
    const width = 120;
    const height = 96; // 11520 pixels -> guaranteed to cross 9/10/11/12-bit & 4096 clear
    const frame1 = new Uint8ClampedArray(width * height * 4);
    const frame2 = new Uint8ClampedArray(width * height * 4);

    // Frame 1: 丰富平滑 RGB 渐变（> 256 种颜色，测试 Median-Cut + Bayer 抖动 + LZW 清表）
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const i = (y * width + x) * 4;
        frame1[i] = Math.round((x / (width - 1)) * 255);
        frame1[i + 1] = Math.round((y / (height - 1)) * 255);
        frame1[i + 2] = ((x * 7 + y * 13) ^ (x * y)) & 255;
        frame1[i + 3] = 255;
      }
    }

    // Frame 2: 少量精准色块（<= 256 种颜色，验证精确色彩无损映射）
    const colors = [
      [255, 40, 40],
      [40, 180, 90],
      [47, 107, 255],
      [245, 247, 250],
    ];
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const i = (y * width + x) * 4;
        const c = colors[((x >>> 4) + (y >>> 4)) % colors.length];
        frame2[i] = c[0];
        frame2[i + 1] = c[1];
        frame2[i + 2] = c[2];
        frame2[i + 3] = 255;
      }
    }

    const q1 = quantizeRgba(frame1, width, height, true);
    const q2 = quantizeRgba(frame2, width, height, true);

    const writer = new GifWriter(width, height, { loop: true, dither: true });
    writer.addFrame(frame1, 70);
    writer.addFrame(frame2, 120);
    const bytes = writer.finishBytes();

    const parsed = decodeGif89a(bytes);
    expect(parsed.header).toBe('GIF89a');
    expect(parsed.width).toBe(width);
    expect(parsed.height).toBe(height);
    expect(parsed.hasNetscapeLoop).toBe(true);
    expect(parsed.frames).toHaveLength(2);
    expect(parsed.frames[0].delayCs).toBe(7);
    expect(parsed.frames[1].delayCs).toBe(12);
    // 解码出的 LZW 索引流与量化后的原始索引流逐像素完全一致
    expect(parsed.frames[0].indices).toEqual(q1.indices);
    expect(parsed.frames[1].indices).toEqual(q2.indices);

    // 验证第 2 帧精确色块还原误差为 0
    for (let p = 0; p < width * height; p += 17) {
      const idx = parsed.frames[1].indices[p];
      expect(parsed.frames[1].palette[idx * 3]).toBe(frame2[p * 4]);
      expect(parsed.frames[1].palette[idx * 3 + 1]).toBe(frame2[p * 4 + 1]);
      expect(parsed.frames[1].palette[idx * 3 + 2]).toBe(frame2[p * 4 + 2]);
    }
  });

  it('handles exact 512-code LZW bit-width boundary right before EOI without corruption', () => {
    // 依次测试长度 252..262 的全异相邻像素流，必然精确命中 nextCode === 511 / 512 / 513 紧接 EOI 的全部临界点
    for (const totalPixels of [253, 254, 255, 256, 257, 258, 259, 260]) {
      const width = totalPixels;
      const height = 1;
      const rgba = new Uint8ClampedArray(width * height * 4);
      for (let p = 0; p < totalPixels; p++) {
        // 用 16 个不同色块按 De Bruijn 式非重复相邻对排列（16*16=256 个互不相同的二元组）
        const a = Math.floor(p / 16) & 15;
        const b = p & 15;
        const cIdx = (a * 17 + b * 31) % 32;
        rgba[p * 4] = ((cIdx & 3) * 80) & 0xff;
        rgba[p * 4 + 1] = (((cIdx >>> 2) & 3) * 80) & 0xff;
        rgba[p * 4 + 2] = (((cIdx >>> 4) & 1) * 200) & 0xff;
        rgba[p * 4 + 3] = 255;
      }
      const q = quantizeRgba(rgba, width, height, false);
      const writer = new GifWriter(width, height, { loop: false, dither: false });
      writer.addFrame(rgba, 50);
      const parsed = decodeGif89a(writer.finishBytes());
      expect(parsed.hasNetscapeLoop).toBe(false);
      expect(parsed.frames).toHaveLength(1);
      expect(parsed.frames[0].indices).toEqual(q.indices);
    }
  });
});

describe('wrapCanvasText', () => {
  it('wraps CJK and Latin text cleanly and truncates overflow with ellipsis', () => {
    const measure = (s: string) => s.length * 10;
    const lines = wrapCanvasText(measure, '18mm 实木侧板，安装时注意将榫槽朝向柜体内侧并对齐定位销孔位', 100, 3);
    expect(lines.length).toBe(3);
    expect(lines[2].endsWith('…')).toBe(true);
    for (const line of lines) expect(measure(line)).toBeLessThanOrEqual(100);
  });
});
