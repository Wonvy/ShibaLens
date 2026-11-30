import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { registerDwg } from '@shibalens/loader-dwg';
import { isTauri, setPlatform } from '@shibalens/platform';
import { applyTheme } from './theme';
import './styles.css';

// 桌面版：换成 Tauri 的平台实现（原生对话框、文件关联、在线更新）。
// store 在加载时就会读取本地存储和最近文件，所以必须先设置好平台，再动态加载界面代码。
if (isTauri()) setPlatform((await import('./platform-tauri')).createTauriPlatform());

const { App } = await import('./App');
const { getState } = await import('./store');

// DWG 支持基于 LibreDWG（GPL-3.0），单独成包；去掉这一行和 @shibalens/loader-dwg 依赖即可移除
registerDwg();

// 渲染前就设置好主题和语言，避免首屏闪烁
applyTheme(getState().resolvedTheme);
document.documentElement.lang = getState().lang;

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
