/**
 * 展示页面：一个 HTML 文件 = 精简查看器（src/player/player.ts 打包后的脚本）+ 嵌入的模型（GLB，base64）。
 * 客户双击就能离线打开，只能旋转、缩放、切换视图查看细节。
 */
import type { CameraState } from '@shibalens/core';
import type { PlayerConfig, PlayerLabel } from '../player/player';

/** 查看器脚本的位置（和 player-plugin.ts 里的 PLAYER_PATH 一致） */
export const PLAYER_URL = `${import.meta.env.BASE_URL}player/shibalens-player.js`;

function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const url = String(reader.result);
      resolve(url.slice(url.indexOf(',') + 1));
    };
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
}

const escapeHtml = (s: string) => s.replace(/[<>&"]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;' })[c]!);

export async function buildStaticPage(options: {
  name: string;
  lang: string;
  glb: ArrayBuffer;
  player: string;
  camera?: CameraState;
  labels: Record<PlayerLabel, string>;
}): Promise<Blob> {
  const config: PlayerConfig = {
    name: options.name,
    lang: options.lang,
    labels: options.labels,
    camera: options.camera,
    generator: `ShibaLens ${__APP_VERSION__}`,
  };
  // 写在 <script> 里的内容不能出现 </script>
  const json = JSON.stringify(config).replace(/</g, '\\u003c');
  const script = options.player.replace(/<\/script/gi, '<\\/script');
  const model = await blobToBase64(new Blob([options.glb]));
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
  return new Blob([head, model, '</script>\n<script>', script, '</script>\n</body>\n</html>\n'], { type: 'text/html' });
}
