import { StrictMode } from 'react';
import { registerDwg } from '@shibalens/loader-dwg';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import { getState } from './store';
import { applyTheme } from './theme';
import './styles.css';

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
