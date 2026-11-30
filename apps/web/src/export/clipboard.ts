/**
 * 写剪贴板：只有安全上下文（https、localhost、桌面版）才能用。
 * 通过局域网 IP 用 http 打开时浏览器不给权限，调用方改成下载文件。
 */
export function clipboardAvailable(): boolean {
  return typeof window !== 'undefined' && window.isSecureContext && !!navigator.clipboard?.write && typeof ClipboardItem !== 'undefined';
}

/** 浏览器是否支持把 SVG 作为图片放进剪贴板（Chrome 124+）；不支持就只放 SVG 源码文本 */
export function clipboardSupportsSvg(): boolean {
  const supports = (ClipboardItem as unknown as { supports?: (type: string) => boolean }).supports;
  return typeof supports === 'function' && supports('image/svg+xml');
}

/**
 * 传 Promise 进去：Safari 要求在点击的同一时刻创建 ClipboardItem，内容可以稍后再准备好。
 */
export async function writeClipboard(items: Record<string, Promise<Blob> | Blob>): Promise<void> {
  await navigator.clipboard.write([new ClipboardItem(items)]);
}
