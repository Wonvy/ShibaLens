/**
 * 生成安装包用的图片（只需要在 macOS 上运行一次，结果提交到仓库）：
 *   node apps/desktop/branding/build.mjs
 *
 * - SVG 用 macOS 的 QuickLook（qlmanage）按 2 倍尺寸栅格化，再 2×2 平均缩小，边缘更平滑
 * - Windows 安装器（NSIS / WiX）要 24 位 BMP；DMG 背景用 PNG
 * - 应用图标用 `tauri icon` 从 SVG 生成；macOS 的 .icns 用留了阴影边距的版本
 */
import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PNG } from 'pngjs';

const here = dirname(fileURLToPath(import.meta.url));
const tauriDir = join(here, '..', 'src-tauri');
const outDir = join(tauriDir, 'installer');
mkdirSync(outDir, { recursive: true });

function rasterize(svgName, width, height) {
  const tmp = mkdtempSync(join(tmpdir(), 'shibalens-'));
  const svg = join(tmp, svgName);
  copyFileSync(join(here, svgName), svg);
  execFileSync('qlmanage', ['-t', '-s', String(Math.max(width, height) * 2), '-o', tmp, svg], { stdio: 'ignore' });
  const png = PNG.sync.read(readFileSync(`${svg}.png`));
  rmSync(tmp, { recursive: true, force: true });
  // QuickLook 输出正方形，内容在左上角；按 2 倍裁剪后 2×2 平均缩小
  const out = new PNG({ width, height });
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const acc = [0, 0, 0, 0];
      for (let dy = 0; dy < 2; dy++) {
        for (let dx = 0; dx < 2; dx++) {
          const i = ((y * 2 + dy) * png.width + (x * 2 + dx)) * 4;
          const a = png.data[i + 3] / 255;
          acc[0] += png.data[i] * a;
          acc[1] += png.data[i + 1] * a;
          acc[2] += png.data[i + 2] * a;
          acc[3] += a;
        }
      }
      const o = (y * width + x) * 4;
      const alpha = acc[3] / 4;
      for (let c = 0; c < 3; c++) out.data[o + c] = acc[3] > 0 ? Math.round(acc[c] / acc[3]) : 0;
      out.data[o + 3] = Math.round(alpha * 255);
    }
  }
  return out;
}

/** 24 位 BMP（铺白底），NSIS 和 WiX 只认这种 */
function writeBmp(png, file) {
  const { width, height, data } = png;
  const rowSize = Math.ceil((width * 3) / 4) * 4;
  const size = 54 + rowSize * height;
  const buf = Buffer.alloc(size);
  buf.write('BM', 0);
  buf.writeUInt32LE(size, 2);
  buf.writeUInt32LE(54, 10);
  buf.writeUInt32LE(40, 14);
  buf.writeInt32LE(width, 18);
  buf.writeInt32LE(height, 22);
  buf.writeUInt16LE(1, 26);
  buf.writeUInt16LE(24, 28);
  buf.writeUInt32LE(rowSize * height, 34);
  buf.writeInt32LE(2835, 38);
  buf.writeInt32LE(2835, 42);
  for (let y = 0; y < height; y++) {
    const row = 54 + (height - 1 - y) * rowSize;
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4;
      const a = data[i + 3] / 255;
      const mix = (c) => Math.round(c * a + 255 * (1 - a));
      buf[row + x * 3] = mix(data[i + 2]);
      buf[row + x * 3 + 1] = mix(data[i + 1]);
      buf[row + x * 3 + 2] = mix(data[i]);
    }
  }
  writeFileSync(file, buf);
}

const bmps = [
  ['nsis-sidebar.svg', 164, 314, 'nsis-sidebar.bmp'],
  ['nsis-header.svg', 150, 57, 'nsis-header.bmp'],
  ['wix-banner.svg', 493, 58, 'wix-banner.bmp'],
  ['wix-dialog.svg', 493, 312, 'wix-dialog.bmp'],
];
for (const [svg, w, h, name] of bmps) {
  const png = rasterize(svg, w, h);
  writeBmp(png, join(outDir, name));
  writeFileSync(join(here, 'preview', name.replace('.bmp', '.png')), PNG.sync.write(png));
}
const dmg = rasterize('dmg-background.svg', 660, 400);
writeFileSync(join(outDir, 'dmg-background.png'), PNG.sync.write(dmg));
writeFileSync(join(here, 'preview', 'dmg-background.png'), PNG.sync.write(dmg));

// 应用图标
const tmp = mkdtempSync(join(tmpdir(), 'shibalens-icons-'));
const run = (svg, out) => execFileSync('npx', ['tauri', 'icon', join(here, svg), '-o', out], { cwd: join(here, '..'), stdio: 'ignore' });
run('app-icon.svg', join(tmp, 'all'));
run('app-icon-macos.svg', join(tmp, 'mac'));
const icons = join(tauriDir, 'icons');
for (const f of [
  '32x32.png', '64x64.png', '128x128.png', '128x128@2x.png', 'icon.png', 'icon.ico',
  'Square30x30Logo.png', 'Square44x44Logo.png', 'Square71x71Logo.png', 'Square89x89Logo.png', 'Square107x107Logo.png',
  'Square142x142Logo.png', 'Square150x150Logo.png', 'Square284x284Logo.png', 'Square310x310Logo.png', 'StoreLogo.png',
]) {
  copyFileSync(join(tmp, 'all', f), join(icons, f));
}
copyFileSync(join(tmp, 'mac', 'icon.icns'), join(icons, 'icon.icns'));
copyFileSync(join(tmp, 'mac', 'icon.png'), join(here, 'preview', 'icon-macos.png'));
rmSync(tmp, { recursive: true, force: true });
console.log('done');
