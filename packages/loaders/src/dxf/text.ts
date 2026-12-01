/**
 * CAD 文字控制码清理：\U+XXXX、\M+cXXXX 多字节编码、%% 控制码、MTEXT 格式码等。
 */

const MIF_ENCODINGS: Record<string, string> = {
  '1': 'shift_jis',
  '2': 'big5',
  '3': 'euc-kr',
  '5': 'gbk',
};

const REBAR_MAP: Record<string, string> = {
  '130': 'Φ',
  '131': 'Φ',
  '132': 'Φ',
  '133': 'Φ',
};

function decodeMifCode(charset: string, hex: string): string {
  const enc = MIF_ENCODINGS[charset];
  if (!enc) return '';
  try {
    const val = parseInt(hex, 16);
    const bytes = val > 0xff ? new Uint8Array([(val >> 8) & 0xff, val & 0xff]) : new Uint8Array([val & 0xff]);
    return new TextDecoder(enc).decode(bytes);
  } catch {
    return '';
  }
}

export function cleanText(raw: string, mtext: boolean): string {
  if (!raw) return '';
  let s = raw
    // Unicode 转义：\U+XXXX
    .replace(/\\U\+([0-9a-fA-F]{4})/g, (_, h: string) => String.fromCharCode(parseInt(h, 16)))
    // AutoCAD MIF 多字节转义：\M+5XXXX（GBK 等）
    .replace(/\\M\+([1-5])([0-9a-fA-F]{4})/g, (_, c: string, h: string) => decodeMifCode(c, h) || '')
    // 标准与常见国标控制符
    .replace(/%%[cC]/g, 'Ø')
    .replace(/%%[dD]/g, '°')
    .replace(/%%[pP]/g, '±')
    .replace(/%%%/g, '%')
    .replace(/%%(13[0-3])/g, (_, code: string) => REBAR_MAP[code] ?? 'Φ')
    .replace(/%%[uUoOkK]/g, '');

  if (mtext) {
    s = s
      .replace(/\\P/g, '\n')
      .replace(/\\~/g, ' ')
      // 段落对齐与缩进控制码：\pxql; / \pi...;
      .replace(/\\p[^;]*;/g, '')
      // 堆叠公差/分数：\S+0.02^-0.01; → +0.02/-0.01，\S1^; → 1，\S^1; → 1
      .replace(/\\S([^;]*?)[#^/]([^;]*?);/g, (_, a: string, b: string) => {
        const top = a.trim();
        const bot = b.trim();
        if (top && bot) return `${top}/${bot}`;
        return top || bot;
      })
      // 带分号结束的格式码：\A1; \C3; \fSimSun|b0; \H1.5x; \W0.8; \Q15; \T1.1;
      .replace(/\\[ACcFfHhQqTtWwp][^;]*;/g, '')
      .replace(/\\[LlOoKkNX]/g, '')
      .replace(/\\([{}\\])/g, '$1')
      .replace(/[{}]/g, '');
  }
  return s.trim();
}
