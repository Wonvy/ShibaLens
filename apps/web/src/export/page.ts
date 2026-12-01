/**
 * 展示页面：一个 HTML 文件 = 交互式查看器（src/player/player.ts 打包后的脚本）+ 嵌入的模型（GLB，gzip + base64）。
 * 完整保留设计师当前显示风格、相机投影、爆炸状态与书签；客户双击即可离线打开、拆解、批注并二次导出 PDF/HTML/Markdown。
 */
import { gzipSync } from 'fflate';
import type { PlayerConfig } from '../player/types';

/** 查看器脚本的位置（和 player-plugin.ts 里的 PLAYER_PATH 一致） */
export const PLAYER_URL = `${import.meta.env.BASE_URL}player/shibalens-player.js`;

function bufferToBase64(data: ArrayBuffer | Uint8Array): Promise<string> {
  if (typeof FileReader !== 'undefined') {
    const cleanBuf = data instanceof Uint8Array ? data.slice().buffer : data;
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => {
        const url = String(reader.result);
        resolve(url.slice(url.indexOf(',') + 1));
      };
      reader.onerror = () => reject(reader.error);
      reader.readAsDataURL(new Blob([cleanBuf]));
    });
  }
  const bytes = data instanceof Uint8Array ? data : new Uint8Array(data);
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) {
    bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return Promise.resolve(btoa(bin));
}

const escapeHtml = (s: string) => s.replace(/[<>&"]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;' })[c]!);

export interface BuildStaticPageOptions extends Omit<PlayerConfig, 'generator'> {
  glb: ArrayBuffer;
  player: string;
  /** gzip 压缩等级（0 = 不压缩，1..9，默认 6） */
  compressLevel?: 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9;
}

export async function buildStaticPage(options: BuildStaticPageOptions): Promise<Blob> {
  const { glb, player, compressLevel = 6, ...rest } = options;
  const ver = typeof __APP_VERSION__ !== 'undefined' ? __APP_VERSION__ : 'dev';
  const config: PlayerConfig = {
    ...rest,
    generator: `ShibaLens ${ver}`,
  };
  // 写在 <script> 里的内容不能出现 </script>
  const json = JSON.stringify(config).replace(/</g, '\\u003c');
  const script = player.replace(/<\/script/gi, '<\\/script');
  const raw = new Uint8Array(glb);
  const payload = compressLevel > 0 ? gzipSync(raw, { level: compressLevel }) : raw;
  const model = await bufferToBase64(payload);
  const head = [
    '<!doctype html>',
    `<html lang="${escapeHtml(options.lang)}">`,
    '<head>',
    '<meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">',
    `<meta name="generator" content="${escapeHtml(config.generator ?? 'ShibaLens')}">`,
    `<title>${escapeHtml(options.name)}</title>`,
    '</head>',
    '<body>',
    `<script type="application/json" id="sl-config">${json}</script>`,
    '<script type="application/octet-stream" id="sl-model">',
  ].join('\n');
  return new Blob([head, model, '</script>\n<script id="sl-player">', script, '</script>\n</body>\n</html>\n'], { type: 'text/html' });
}
