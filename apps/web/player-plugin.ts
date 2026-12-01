/**
 * 展示页面的查看器（src/player/player.ts）单独打包成一个自执行脚本 player/shibalens-player.js。
 * 导出展示页面时，主程序取这个文件的内容，和模型一起写进一个 HTML（离线双击就能打开）。
 *
 * - 构建时：作为资源输出到 dist/player/（桌面版也一起打包进去）
 * - 开发时：开发服务器第一次请求时构建，查看器源码改了就重新构建
 */
import { fileURLToPath } from 'node:url';
import { build, type Plugin } from 'vite';

export const PLAYER_PATH = 'player/shibalens-player.js';
const ENTRY = fileURLToPath(new URL('./src/player/player.ts', import.meta.url));

async function buildPlayer(): Promise<string> {
  const result = await build({
    configFile: false,
    logLevel: 'warn',
    define: { 'process.env.NODE_ENV': '"production"' },
    build: {
      write: false,
      target: 'es2020',
      minify: true,
      lib: { entry: ENTRY, name: 'ShibaLensPlayer', formats: ['iife'], fileName: () => 'player.js' },
      rollupOptions: { output: { inlineDynamicImports: true } },
    },
  });
  for (const out of Array.isArray(result) ? result : [result]) {
    if (!('output' in out)) continue;
    const chunk = out.output.find((c) => c.type === 'chunk');
    if (chunk?.type === 'chunk') return chunk.code;
  }
  throw new Error('player build produced no output');
}

export function playerPlugin(): Plugin {
  let cached: Promise<string> | null = null;
  return {
    name: 'shibalens-player',
    configureServer(server) {
      server.watcher.on('change', (file) => {
        const p = file.replace(/\\/g, '/');
        if (p.includes('/src/player/') || p.includes('/packages/core/src/') || p.includes('/src/export/')) cached = null;
      });
      server.middlewares.use(async (req, res, next) => {
        if (!(req.url ?? '').split('?')[0].endsWith(`/${PLAYER_PATH}`)) return next();
        try {
          cached ??= buildPlayer();
          const code = await cached;
          res.setHeader('Content-Type', 'text/javascript; charset=utf-8');
          res.setHeader('Cache-Control', 'no-store');
          res.end(code);
        } catch (err) {
          cached = null;
          res.statusCode = 500;
          res.end(String(err));
        }
      });
    },
    async generateBundle() {
      this.emitFile({ type: 'asset', fileName: PLAYER_PATH, source: await buildPlayer() });
    },
  };
}
