/**
 * 生成 README 用的截图（中英文各一套），用无头 Chromium（Chrome / Edge）驱动开发服务器：
 *
 *   npm run dev            # 另开一个终端
 *   node scripts/readme-screenshots.mjs
 *
 * 用临时浏览器配置，不会动到你自己的浏览器数据。截图只用内置示例模型。
 */
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const outDir = join(root, 'docs', 'screenshots');
mkdirSync(outDir, { recursive: true });

const BROWSERS = [
  process.env.CHROME_PATH,
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
  '/Applications/Chromium.app/Contents/MacOS/Chromium',
].filter(Boolean);
const browser = BROWSERS.find((p) => existsSync(p));
if (!browser) throw new Error('No Chromium-based browser found (set CHROME_PATH)');

const BASE = process.env.SHIBALENS_URL ?? 'http://localhost:8080/';
const PORT = 9333;
const WIDTH = 1440;
const HEIGHT = 900;

const profile = mkdtempSync(join(tmpdir(), 'shibalens-shots-'));
const proc = spawn(browser, [
  '--headless=new',
  `--remote-debugging-port=${PORT}`,
  `--user-data-dir=${profile}`,
  '--enable-unsafe-swiftshader',
  '--use-angle=swiftshader',
  '--hide-scrollbars',
  '--no-first-run',
  '--no-default-browser-check',
  `--window-size=${WIDTH},${HEIGHT}`,
  'about:blank',
]);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function waitForBrowser() {
  for (let i = 0; i < 50; i++) {
    try {
      await fetch(`http://127.0.0.1:${PORT}/json/version`);
      return;
    } catch {
      /* 浏览器还没起来 */
    }
    await sleep(200);
  }
  throw new Error('Browser did not start');
}

/**
 * 每个场景开一个新标签页，拍完就关掉：
 * 页面里的在线列表是长连接，旧页面的连接不及时断开的话，会占满浏览器对同一主机的连接数，后面的模型就加载不动了。
 */
async function newPage() {
  const target = await (await fetch(`http://127.0.0.1:${PORT}/json/new?about:blank`, { method: 'PUT' })).json();
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((r) => ws.addEventListener('open', r, { once: true }));
  let seq = 0;
  const pending = new Map();
  ws.addEventListener('message', (e) => {
    const msg = JSON.parse(e.data);
    if (process.env.DEBUG && msg.method === 'Runtime.exceptionThrown') console.log('page error:', msg.params.exceptionDetails.exception?.description);
    if (process.env.DEBUG && msg.method === 'Runtime.consoleAPICalled' && ['error', 'warning'].includes(msg.params.type)) {
      console.log(`console.${msg.params.type}:`, msg.params.args.map((a) => a.value ?? a.description).join(' '));
    }
    if (msg.id && pending.has(msg.id)) {
      pending.get(msg.id)(msg);
      pending.delete(msg.id);
    }
  });
  const send = (method, params = {}) =>
    new Promise((resolve, reject) => {
      const id = ++seq;
      pending.set(id, (msg) => (msg.error ? reject(new Error(`${method}: ${msg.error.message}`)) : resolve(msg.result)));
      ws.send(JSON.stringify({ id, method, params }));
    });
  const evaluate = async (expression) => {
    const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
    return r.result.value;
  };
  await send('Page.enable');
  await send('Runtime.enable');
  await send('Emulation.setDeviceMetricsOverride', { width: WIDTH, height: HEIGHT, deviceScaleFactor: 2, mobile: false });
  const close = async () => {
    ws.close();
    await fetch(`http://127.0.0.1:${PORT}/json/close/${target.id}`).catch(() => {});
  };
  return { send, evaluate, close };
}

await waitForBrowser();
let send;
let evaluate;

async function open(model, settings) {
  // 先设置语言 / 主题 / 面板，再打开模型
  await send('Page.navigate', { url: BASE });
  await sleep(1500);
  await evaluate(`(() => {
    localStorage.clear();
    const s = ${JSON.stringify(settings)};
    for (const [k, v] of Object.entries(s)) localStorage.setItem(k, v);
  })()`);
  await send('Page.navigate', { url: `${BASE}?model=${encodeURIComponent(model)}` });
  await evaluate(`new Promise((resolve) => {
    const t0 = Date.now();
    const tick = () => (window.__shibalens?.getViewer()?.getModelInfo() || Date.now() - t0 > 30000 ? resolve() : setTimeout(tick, 200));
    tick();
  })`);
  if (process.env.DEBUG) console.log('loaded:', await evaluate(`JSON.stringify({ model: window.__shibalens?.getViewer()?.getModelInfo()?.name ?? null, loading: document.querySelector('.loading-card, .loading')?.textContent ?? null })`));
  await sleep(800);
}

async function shot(name) {
  // 等动画、提示条消失，再多画几帧
  await evaluate(`(async () => {
    // 提示条用样式藏起来（直接删 DOM 会让 React 出错）
    if (!document.getElementById('shot-style')) document.head.insertAdjacentHTML('beforeend', '<style id="shot-style">.toasts, .toast { display: none !important; }</style>');
    document.getAnimations().forEach((a) => { try { a.finish(); } catch {} });
    for (let i = 0; i < 20; i++) await new Promise((r) => requestAnimationFrame(r));
  })()`);
  await sleep(600);
  // 照片类的截图用 JPEG（小很多），线稿用 PNG（线条清楚）
  const jpeg = name.endsWith('.jpg');
  const { data } = await send('Page.captureScreenshot', jpeg ? { format: 'jpeg', quality: 86 } : { format: 'png' });
  writeFileSync(join(outDir, name), Buffer.from(data, 'base64'));
  console.log('saved', name);
}

const scenes = [
  {
    name: 'overview',
    model: '/samples/gearbox.obj',
    settings: { 'shibalens.panels': JSON.stringify({ tree: true, info: true }) },
    script: `(async () => {
      const sl = window.__shibalens;
      sl.setDisplayMode('shadedEdges');
      sl.setExplode(0.45);
      const v = sl.getViewer();
      const gear = v.getTree().children.find((n) => /Driven gear/.test(n.name));
      if (gear) sl.select(gear.id);
      v.setView('iso', false);
    })()`,
  },
  {
    name: 'illustration',
    model: '/samples/gearbox.obj',
    settings: { 'shibalens.panels': JSON.stringify({ tree: false, info: false }), 'shibalens.layout': 'quad' },
    script: `(async () => {
      const sl = window.__shibalens;
      sl.setDisplayMode('illustration');
      sl.getViewer().setView('iso', false);
    })()`,
  },
  {
    name: 'materials',
    model: '/samples/gearbox.obj',
    settings: { 'shibalens.panels': JSON.stringify({ tree: false, info: true }) },
    script: `(async () => {
      const sl = window.__shibalens;
      const v = sl.getViewer();
      const M = (id, category, color, metalness, roughness, extra = {}) => ({ id, nameKey: 'mat.' + id, category, color, metalness, roughness, ...extra });
      const plan = [
        [/Base plate/, M('gunmetal', 'metal', '#5b6068', 1, 0.32)],
        [/Bearing block/, M('anodizedBlue', 'metal', '#2e6ad6', 0.9, 0.3, { clearcoat: 0.3 })],
        [/shaft/, M('chrome', 'metal', '#f4f6f8', 1, 0.04)],
        [/Pinion gear/, M('brass', 'metal', '#e3bb66', 1, 0.2)],
        [/Driven gear/, M('copper', 'metal', '#e39470', 1, 0.22)],
        [/Cover/, M('frostedGlass', 'glass', '#f3f7fa', 0, 0.42, { transmission: 1, ior: 1.5, thickness: 0.03 })],
        [/Bolt/, M('anodizedBlack', 'metal', '#2a2d33', 0.85, 0.35)],
      ];
      for (const n of v.getTree().children) {
        const hit = plan.find(([re]) => re.test(n.name));
        if (!hit) continue;
        sl.select(n.id);
        sl.applyMaterialToSelection(hit[1]);
      }
      sl.select(v.getTree().children.find((n) => /Driven gear/.test(n.name)).id);
      sl.toggleRightTab('material');
      sl.setDisplayMode('shaded');
      v.setView('iso', false);
    })()`,
    theme: 'dark',
  },
];

try {
  for (const lang of ['en-US', 'zh-CN']) {
    for (const scene of scenes.filter((sc) => !process.env.ONLY || process.env.ONLY.split(',').includes(sc.name))) {
      const page = await newPage();
      ({ send, evaluate } = page);
      try {
        await open(scene.model, { 'shibalens.lang': lang, 'shibalens.theme': scene.theme ?? 'light', ...scene.settings });
        await evaluate(scene.script);
        await sleep(1500);
        await shot(`${scene.name}-${lang === 'en-US' ? 'en' : 'zh'}.${scene.name === 'illustration' ? 'png' : 'jpg'}`);
      } finally {
        await page.close();
      }
    }
  }
} finally {
  proc.kill();
  await sleep(300);
  rmSync(profile, { recursive: true, force: true });
}
