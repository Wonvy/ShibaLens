import { readFileSync } from 'node:fs';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { playerPlugin } from './player-plugin.ts';
import { sharePlugin } from './share-plugin.ts';

/**
 * 端口和访问控制都可以用环境变量覆盖：
 *   PORT=9000 npm run dev
 *   PREVIEW_PORT=9001 npm run preview
 *   SHIBALENS_ALLOWED_HOSTS=.example.com,view.example.org npm run dev   （用域名 / 内网穿透访问时需要）
 */
const devPort = Number(process.env.PORT) || 8080;
const previewPort = Number(process.env.PREVIEW_PORT) || 8081;
// 一键外网访问用的是 Cloudflare 临时隧道，域名固定是 *.trycloudflare.com
const allowedHosts = [
  '.trycloudflare.com',
  ...(process.env.SHIBALENS_ALLOWED_HOSTS?.split(',')
    .map((h) => h.trim())
    .filter(Boolean) ?? []),
];

const version = (JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8')) as { version: string }).version;

export default defineConfig({
  plugins: [react(), sharePlugin(), playerPlugin()],
  define: { __APP_VERSION__: JSON.stringify(version) },
  // 部署到子路径（例如 GitHub Pages 的 /ShibaLens/）时设置 SHIBALENS_BASE
  base: process.env.SHIBALENS_BASE ?? '/',
  // Worker 里用到了动态 import 和代码分割，需要 ES 模块格式
  worker: { format: 'es' },
  optimizeDeps: {
    // Worker 里的依赖不会被启动扫描发现，显式预构建，避免开发时第一次打开文件触发整页刷新。
    // occt-import-js 是 CommonJS/UMD，dxf-renew 依赖 lodash 等 CommonJS 包，都需要转成 ES 模块。
    include: ['occt-import-js', 'openskp', '@linkiez/dxf-renew'],
    // LibreDWG 的胶水代码用 new URL('libredwg-web.wasm', import.meta.url) 定位 WASM，预构建会打乱路径
    exclude: ['@mlightcad/libredwg-web'],
  },
  build: { target: 'es2022', chunkSizeWarningLimit: 3000 },
  server: {
    // 监听所有网卡：局域网和外网（端口映射 / 公网 IP）都能访问
    host: true,
    port: devPort,
    strictPort: true,
    allowedHosts,
    fs: {
      // 开发服务器能读到整个项目目录，开放外部访问后要挡住不该给别人看的文件
      deny: ['.env', '.env.*', '*.{crt,pem,key}', '**/.git/**', '**/.test-models/**', '**/.claude/**'],
    },
  },
  preview: {
    host: true,
    port: previewPort,
    strictPort: true,
    allowedHosts,
  },
});
