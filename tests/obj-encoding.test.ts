import { describe, expect, it } from 'vitest';
import { decodeTextBytes } from '../packages/loaders/src/threeLoaders';

describe('decodeTextBytes (OBJ / MTL text encoding)', () => {
  it('decodes valid UTF-8 with Chinese part names', () => {
    const src = 'o 图形051\ng 侧板_左\n';
    const bytes = new TextEncoder().encode(src);
    expect(decodeTextBytes(bytes)).toBe(src);
  });

  it('strips UTF-8 BOM', () => {
    const payload = new TextEncoder().encode('o 面板01\n');
    const bytes = new Uint8Array([0xef, 0xbb, 0xbf, ...payload]);
    expect(decodeTextBytes(bytes)).toBe('o 面板01\n');
  });

  it('decodes GBK / GB18030 encoded 3ds Max OBJ part names without mojibake', () => {
    // "mtllib 贝塞尔改尺寸.mtl\no 图形051\ng 图形067\n" in GBK/GB18030
    const hex =
      '6d746c6c696220b1b4c8fbb6fbb8c4b3dfb4e72e6d746c0a' +
      '6f20cdbcd0ce3035310a' +
      '6720cdbcd0ce3036370a';
    const bytes = new Uint8Array(hex.match(/../g)!.map((b) => parseInt(b, 16)));
    const decoded = decodeTextBytes(bytes);
    expect(decoded).toBe('mtllib 贝塞尔改尺寸.mtl\no 图形051\ng 图形067\n');
    expect(decoded).not.toContain('\uFFFD');
  });
});
