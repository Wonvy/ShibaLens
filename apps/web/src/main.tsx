import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { registerDwg } from '@shibalens/loader-dwg';
import {
  createLogger,
  getPlatform,
  installGlobalErrorHandlers,
  isTauri,
  setLogSink,
  setPlatform,
} from '@shibalens/platform';
import { applyTheme } from './theme';
import './styles.css';

installGlobalErrorHandlers();
const appLog = createLogger('app');

// 全局禁止浏览器默认右键菜单（自定义右键菜单会在各自容器内单独处理）
window.addEventListener('contextmenu', (e) => {
  e.preventDefault();
});

// 桌面版：换成 Tauri 的平台实现（原生对话框、文件关联、在线更新）。
// store 在加载时就会读取本地存储和最近文件，所以必须先设置好平台，再动态加载界面代码。
if (isTauri()) {
  const desktop = (await import('./platform-tauri')).createTauriPlatform();
  setPlatform(desktop);
  if (desktop.writeLogs) {
    setLogSink((lines) => desktop.writeLogs!(lines));
  }
}

const { App } = await import('./App');
const { getState } = await import('./store');

// DWG 支持基于 LibreDWG（GPL-3.0），单独成包；去掉这一行和 @shibalens/loader-dwg 依赖即可移除
registerDwg();

// 渲染前就设置好主题和语言，避免首屏闪烁
const initial = getState();
applyTheme(initial.resolvedTheme);
document.documentElement.lang = initial.lang;

appLog.info('ShibaLens initialized', {
  version: __APP_VERSION__,
  platform: getPlatform().kind,
  lang: initial.lang,
  theme: initial.resolvedTheme,
});

// 开发模式下暴露调试入口：控制台里可以用 __shibalens.openUrl(...) 等
if (import.meta.env.DEV) {
  void import('./actions').then((actions) => {
    (window as unknown as { __shibalens: typeof actions }).__shibalens = actions;
  });
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
