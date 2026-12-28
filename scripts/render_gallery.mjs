// 生成发布封面、展示截图和插件图标，输出到 images/。画面文字全部为英文，图标取自根目录的 icon.svg。
// 用本机 Chrome 打开真实的 panel/index.html，连接真正的 worker。设置、目标和时间全部是模拟数据，
// 请求都由脚本拦截，不联网，不发送通知，也不读取任何真实配置。
//
//   PLAYWRIGHT_CORE=<playwright-core 绝对目录> CHROME_BIN=<浏览器路径> node scripts/render_gallery.mjs
//
// 任何页面错误、缺字、空白内容、中文、裁切、重叠或超出体积都会报错，全部图片通过检查后才写入。
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { setTimeout as sleep } from 'node:timers/promises';

import { DEFAULT_CONTENT } from '../src/content.mjs';
import { DEFAULT_RULES } from '../src/rules.mjs';
import { normalizeTarget } from '../src/transport.mjs';
import { createWorker } from '../src/worker.mjs';

const { PLAYWRIGHT_CORE, CHROME_BIN } = process.env;
if (!PLAYWRIGHT_CORE || !CHROME_BIN) throw new Error('需要设置 PLAYWRIGHT_CORE 和 CHROME_BIN');

const TIME_ZONE = 'Asia/Shanghai';
process.env.TZ = TIME_ZONE;
const NOW = Date.UTC(2026, 11, 22, 11, 48); // 北京时间 12-22 19:48，与面板内置示例一致

const WIDTH = 1600;
const HEIGHT = 1000;
const ICON_SIDE = 512;
const KIB = 1024;
// 体积上限与 scripts/package_release.py 一致。
const ICON_BYTES = 256 * KIB;
const COVER_BYTES = 1024 * KIB;
const SCREENSHOT_BYTES = 1536 * KIB;
const TOTAL_BYTES = 8192 * KIB;

const PANEL_WIDTH = 380;
const PANEL_HEIGHT = 1600; // 足够高，所有场景无需滚动，页头和保存栏不会遮住内容
const MAX_SCALE = 2.6;
const MIN_SCALE = 1.6; // 面板文字为 12–13px，放大后不小于 19px
const ALERT_SCALE = 1.6;

const FONTS = '"Helvetica Neue", Helvetica, Arial, "Liberation Sans", "Noto Sans", sans-serif, "Noto Color Emoji"';
const MONO = 'Menlo, "Liberation Mono", "DejaVu Sans Mono", monospace, "Noto Color Emoji"';
const PANEL_LANGUAGE = 'en'; // Orca 的界面语言，面板和 worker 据此使用英文
const BROWSER_LOCALE = 'en-GB'; // 英文界面，时间输入框为 24 小时制，与面板文字一致

const ORIGIN = 'http://panel.test';
const CSP = "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; "
  + "base-uri 'none'; form-action 'none'";
const FILES = {
  '/index.html': 'text/html', '/i18n.js': 'text/javascript', '/panel.js': 'text/javascript', '/panel.css': 'text/css',
};

// 汉字、中文标点和全角字符，画面中一律不允许出现。
const CHINESE = '[\\p{Script=Han}\\u3000-\\u303f\\uff00-\\uffef]';

const ICON = await readFile(new URL('../icon.svg', import.meta.url), 'utf8');
if (/<(?:text|image|script|foreignObject)\b/i.test(ICON)) throw new Error('icon.svg 只能包含图形');
// 封面和截图中的背鳍与水面直接取自图标，修改图标后重新生成即可保持一致。
const shape = (id) => {
  const path = new RegExp(`<path id="${id}"[^>]* d="([^"]+)"`).exec(ICON)?.[1];
  if (!path) throw new Error(`icon.svg 中没有 ${id}`);
  return path;
};
const FIN = shape('fin');
const [FIN_BASE, FIN_LEAD, FIN_TIP, FIN_TRAIL] = FIN.split('C'); // 右下角起笔：迎光面、鳍尖、背光面、底边
const LEAD = `${FIN_BASE}C${FIN_LEAD}`;
const TRAIL = `M${FIN_TIP.trim().split(/\s+/).slice(-2).join(' ')}C${FIN_TRAIL}`;
const [, WAVE_RISE, WAVE_FALL] = shape('wave').split('C'); // 图标波浪的上缘，向两侧延长成水面
const CREST = `M-160 368C-80 372 -20 404 56 404C${WAVE_RISE}C${WAVE_FALL}C540 369 600 396 700 400`;

const THEMES = {
  dark: {
    page: '#000000', ink: '#f5fafc', soft: '#a3b4bf', ring: 'rgb(214 240 250 / .16)', shadow: 'rgb(0 0 0 / .7)',
    sea: '#4c86a3', sheen: '#dff6ff', fold: '#5f9cb8', rim: '#ffffff',
  },
  light: {
    page: '#e9eff3', ink: '#0c141b', soft: '#4c5d69', ring: 'rgb(12 20 27 / .1)', shadow: 'rgb(20 44 60 / .2)',
    sea: '#b4c9d4', sheen: '#ffffff', fold: '#f8fcfe', rim: '#9ab3c0',
  },
};

// ---- 模拟数据。example.test 是保留域名，不对应任何真实服务 ----

const DEMO_URL = 'https://notify.example.test/demo';
const TARGET = normalizeTarget({ preset: 'apprise', url: DEMO_URL, headers: '{}' });
const CONFIG = { enabled: true, attention: true, success: true, failure: true, cancelled: false, neutral: false };
const POLICY = { mode: 'orca', orcaMinutes: 3, systemMinutes: 5, waitForIdle: true };
const CONTENT = { ...DEFAULT_CONTENT, enabled: true };
const RULES = {
  ...DEFAULT_RULES,
  preset: 'problems',
  quiet: { enabled: true, start: '22:00', end: '08:00', days: [1, 2, 3, 4, 5] },
};

/**
 * 每个场景只取面板的一处细节。prepare 像用户一样操作，shows 中的元素必须完整落在画面内且有内容。
 * card 截取单个元素，radius 为其圆角，inset 去掉四周的边框。until 则从页头截到某张卡片之后。
 */
const SCENES = {
  alert: {
    saved: { content: CONTENT },
    async prepare(p) {
      await p.$('#tab-message').click();
      await p.$('#sample-conditions > summary').click();
      await p.$('#style-kind').selectOption('attention');
      await p.expectText('#style-sample-title', /Needs attention/);
    },
    card: '#style-sample', inset: 0, radius: 9,
    shows: ['#style-sample-title', '#style-sample-body'],
  },
  overview: {
    saved: { content: CONTENT },
    async prepare(p) {
      await p.expectText('#overview-condition', /Orca idle for 3 min/);
      await p.expectText('#overview-sample-title', /Needs attention/);
    },
    until: 'section[aria-labelledby="overview-sample-heading"]', radius: 12,
    shows: ['h1', '#summary', '#enabled', '#tab-service', '#overview-condition', '#types-count',
      '#overview-sample-title', '#overview-sample-body'],
  },
  quiet: {
    saved: { rules: RULES },
    async prepare(p) {
      await p.$('#tab-rules').click();
      await p.$('#open-filters').click();
      await p.expectText('#quiet-hint', /22:00 to 08:00 the next day: nothing is sent/);
    },
    card: '#view-filters .card:has(#quiet-enabled)', inset: 1, radius: 11,
    shows: ['#quiet-enabled', '#quiet-start', '#quiet-end', '#quiet-day-1', '#quiet-day-0', '#quiet-hint'],
  },
  request: {
    async prepare(p) {
      await p.$('#tab-service').click();
      await p.$('#preview-kind').selectOption('attention');
      await p.$('#preview').click(); // 离线生成请求体
      await p.expectText('#preview-result', /Preview ready/);
      await p.expectText('#preview-body', /Needs attention/);
    },
    card: 'section[aria-labelledby="preview-title"]', inset: 1, radius: 11,
    shows: ['#preview-title', '#preview-kind', '#preview', '#preview-result', '#preview-body'],
  },
};

// 每张图只讲一个好处。layout 为文字的位置，space 为面板细节可用的宽高，sea 为水面的位置和缩放。
const SHEETS = [
  {
    file: 'overview.png', scene: 'overview', theme: 'light', layout: 'left', space: [720, 872],
    title: 'Alerts when<br>you’re away.', text: 'Set how long Orca sits idle before an alert goes out.',
    sea: { x: -100, y: 80, scale: 2 },
  },
  {
    file: 'rules.png', scene: 'quiet', theme: 'dark', layout: 'top', space: [960, 620],
    title: 'Quiet when you choose.', text: 'Nothing is sent during the hours and days you set.',
    sea: { x: 205, y: -280, scale: 2.4 },
  },
  {
    file: 'services.png', scene: 'request', theme: 'light', layout: 'right', space: [820, 800],
    title: 'Check it<br>before<br>it’s sent.', text: 'Preview the request on your computer first.',
    sea: { x: 700, y: 100, scale: 2 },
  },
];

// ---- 面板 ----

async function until(check, message, timeout = 6000) {
  const end = Date.now() + timeout;
  while (!await check()) {
    if (Date.now() > end) throw new Error(message);
    await sleep(25);
  }
}

function assertClean(problems, name) {
  if (problems.length) throw new Error(`${name} 出现页面错误或意外请求：\n${problems.join('\n')}`);
}

function watch(page, problems) {
  page.setDefaultTimeout(6000);
  page.on('pageerror', (error) => problems.push(error.message));
  page.on('console', (entry) => { if (entry.type() === 'error') problems.push(entry.text()); });
}

/** 全部存在内存中的假宿主，不读写真实的 Orca 设置。 */
function fakeOrca(saved, target) {
  const area = (map) => ({
    get: async (key) => map.get(key),
    set: async (key, value) => { map.set(key, structuredClone(value)); },
    delete: async (key) => { map.delete(key); },
  });
  const handlers = new Map();
  const register = (name, handler) => {
    handlers.set(name, handler);
    return { dispose: () => handlers.delete(name) };
  };
  return {
    handlers,
    events: { on: register },
    commands: { register },
    panels: { handle: register, post() {} },
    storage: area(new Map(Object.entries({
      config: CONFIG, policy: POLICY, orcaLanguage: PANEL_LANGUAGE, ...saved,
    }))),
    secrets: area(new Map(target ? [['target', JSON.stringify(target)]] : [])),
    host: { call: async () => undefined },
  };
}

/** 打开面板并交给 run，结束后检查页面错误。 */
async function withPanel(browser, name, { saved = {}, theme, scale }, run) {
  const problems = [];
  const orca = fakeOrca(saved, TARGET);
  const worker = createWorker(orca, {
    now: () => NOW,
    bridge: {
      available: true, inspect: async () => 'missing', verify: async () => 'missing',
      start: async () => {}, check: async () => {}, running: () => false, stop() {},
    },
    startMonitor: () => () => {},
    idleSupport: () => ({ orca: 'ok', system: 'ok' }),
    readReply: async () => '',
    readPrompt: async () => null,
    readBotWorker: async () => 'other',
    fetch: async () => {
      problems.push('worker 试图发送通知');
      throw new Error('生成图片时不允许联网');
    },
  });
  await worker.start();
  const context = await browser.newContext({
    viewport: { width: PANEL_WIDTH, height: PANEL_HEIGHT }, deviceScaleFactor: scale,
    colorScheme: theme, reducedMotion: 'reduce', locale: BROWSER_LOCALE, timezoneId: TIME_ZONE,
  });
  try {
    const page = await context.newPage();
    watch(page, problems);
    await page.route('**/*', async (route) => {
      const url = new URL(route.request().url());
      if (url.origin === ORIGIN && url.pathname === '/favicon.ico') return route.fulfill({ status: 204 });
      if (url.origin !== ORIGIN || !FILES[url.pathname]) {
        problems.push(`意外请求 ${url.href}`);
        return route.abort();
      }
      return route.fulfill({
        contentType: `${FILES[url.pathname]}; charset=utf-8`,
        headers: { 'Content-Security-Policy': CSP },
        body: await readFile(new URL(`../panel${url.pathname}`, import.meta.url)),
      });
    });
    await page.exposeFunction('galleryRequest', (method, params) => orca.handlers.get(method)(params));
    await page.addInitScript(([now, locale]) => {
      // 固定面板的时钟，免打扰等状态不随运行时间变化。
      const NativeDate = Date;
      window.Date = class extends NativeDate {
        constructor(...args) {
          if (args.length) super(...args);
          else super(now);
        }

        static now() { return now; }
      };
      window.orca = {
        locale, // 模拟 Orca 的界面语言，面板据此跟随并报告给 worker
        plugin: { request: (method, params) => window.galleryRequest(method, params), on() {} },
      };
    }, [NOW, PANEL_LANGUAGE]);
    await page.goto(`${ORIGIN}/index.html`);
    // 与 Orca 一样通过主题变量提供字体，不改面板文件。
    await page.evaluate(([sans, mono]) => {
      document.documentElement.style.setProperty('--orca-font-sans', sans);
      document.documentElement.style.setProperty('--orca-font-mono', mono);
    }, [FONTS, MONO]);

    const $ = (selector) => page.locator(selector);
    const p = {
      page, $,
      expectText: (selector, pattern) => until(
        async () => pattern.test(((await $(selector).textContent()) ?? '').trim()),
        `${name} 的 ${selector} 没有出现预期内容 ${pattern}`),
    };
    await until(async () => await $('#enabled').isEnabled() && await $('#overview-sample').isVisible(),
      `${name} 的面板没有就绪：${problems.join('；')}`);
    const result = await run(p);
    assertClean(problems, name);
    return result;
  } finally {
    worker.stop();
    await context.close();
  }
}

/** 去掉焦点和悬停效果，并等待布局稳定。 */
async function settle(page) {
  await page.mouse.move(0, 0);
  await page.evaluate(async () => {
    document.activeElement?.blur();
    await document.fonts.ready;
    for (let i = 0; i < 3; i += 1) await new Promise((resolve) => { requestAnimationFrame(resolve); });
  });
}

/** 返回场景的截取范围，取整到像素内侧，避免带入相邻内容。 */
const areaOf = (page, { card = '', until: end = '', inset = 0 }) => page.evaluate(([single, last, trim]) => {
  window.scrollTo(0, 0);
  const box = document.querySelector(single || last).getBoundingClientRect();
  if (!single) return { x: 0, y: 0, width: innerWidth, height: Math.floor(box.bottom + 9) };
  const x = Math.ceil(box.left) + trim;
  const y = Math.ceil(box.top) + trim;
  return { x, y, width: Math.floor(box.right) - trim - x, height: Math.floor(box.bottom) - trim - y };
}, [card, end, inset]);

/** 列出空白、被裁切或不在截取范围内的元素。 */
const findHidden = (page, selectors, area) => page.evaluate(([list, view]) => {
  const found = [];
  if (view.x < 0 || view.y < 0 || view.width <= 0 || view.height <= 0
    || view.x + view.width > innerWidth || view.y + view.height > innerHeight) found.push('截取范围超出面板');
  for (const selector of list) {
    const node = [...document.querySelectorAll(selector)].find((item) => item.getClientRects().length);
    if (!node) {
      found.push(`${selector} 不可见`);
      continue;
    }
    if (!String(node.value || node.placeholder || node.textContent).trim()) found.push(`${selector} 没有内容`);
    const box = node.getBoundingClientRect();
    if (box.left < view.x - 1 || box.right > view.x + view.width + 1
      || box.top < view.y - 1 || box.bottom > view.y + view.height + 1) found.push(`${selector} 不完整`);
  }
  if (document.documentElement.scrollWidth > innerWidth) found.push('页面横向溢出');
  return found;
}, [selectors, area]);

/** 截取范围内能看到的中文，含输入框的值、占位文字和下拉框的当前选项。范围之外的内容不算。 */
const findChinese = (page, area) => page.evaluate(([source, view]) => {
  const chinese = new RegExp(source, 'u');
  const inView = (box) => box.width > 0 && box.height > 0 && box.bottom > view.y && box.right > view.x
    && box.top < view.y + view.height && box.left < view.x + view.width;
  const found = [];
  const check = (value) => { if (chinese.test(value)) found.push(value.trim()); };

  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    // 下拉框只显示当前选项，在下面单独检查。
    if (node.parentElement.closest('select, script, style')) continue;
    const range = document.createRange();
    range.selectNodeContents(node);
    if ([...range.getClientRects()].some(inView)) check(node.data);
  }
  for (const field of document.querySelectorAll('input, textarea, select')) {
    if (!inView(field.getBoundingClientRect())) continue;
    if (field.matches('select')) check(field.selectedOptions[0]?.textContent ?? '');
    else check(field.value || field.placeholder || '');
  }
  if (document.documentElement.lang !== 'en') found.push(`lang=${document.documentElement.lang}`);
  return found;
}, [CHINESE, area]);

/** 截图前的最后检查：内容完整，且全部为英文。 */
async function assertReady(page, name, selectors, area) {
  const hidden = await findHidden(page, selectors, area);
  if (hidden.length) throw new Error(`${name} 的内容不完整：${hidden.join('，')}`);
  const chinese = await findChinese(page, area);
  if (chinese.length) throw new Error(`${name} 的画面不是全英文：${chinese.join('，')}`);
}

const measure = (browser, name, theme) => withPanel(browser, name, {
  ...SCENES[name], theme, scale: 1,
}, async (p) => {
  await SCENES[name].prepare(p);
  await settle(p.page);
  return areaOf(p.page, SCENES[name]);
});

/** 按最终倍率直接渲染，不放大位图，文字保持清晰。 */
const shoot = (browser, name, theme, scale) => withPanel(browser, name, {
  ...SCENES[name], theme, scale,
}, async (p) => {
  await SCENES[name].prepare(p);
  await settle(p.page);
  const area = await areaOf(p.page, SCENES[name]);
  await assertReady(p.page, name, SCENES[name].shows, area);
  return p.page.screenshot({ type: 'png', clip: area });
});

/** 缺字时不同的字会画成同一个方框，据此确认英文和图标字体可用。 */
async function checkFonts(browser) {
  await withPanel(browser, '字体检查', { theme: 'light', scale: 1 }, async ({ page }) => {
    const missing = await page.evaluate((fonts) => {
      const draw = (value) => {
        const canvas = document.createElement('canvas');
        canvas.width = 64;
        canvas.height = 64;
        const context = canvas.getContext('2d');
        context.font = `40px ${fonts}`;
        context.fillText(value, 4, 48);
        return canvas.toDataURL();
      };
      return Object.entries({ 英文: ['A', 'g', '7', '·', '“', ' '], 图标: ['⚠️', '✅', '❌', '❓', 'ℹ️', ' '] })
        .filter(([, values]) => new Set(values.map(draw)).size !== values.length).map(([label]) => label);
    }, FONTS);
    if (missing.length) throw new Error(`本机缺少${missing.join('、')}字体，请安装 Liberation Sans 和 Noto Color Emoji`);
  });
}

// ---- 排版 ----
// data-fit：字体较宽时自动缩小字号。data-block：这些区块之间不允许重叠。

const image = (png, className) => (
  `<img class="${className}" data-block alt="" src="data:image/png;base64,${png.toString('base64')}">`);

const ICON_IMAGE = `<img class="icon" alt="" src="data:image/svg+xml;base64,${Buffer.from(ICON).toString('base64')}">`;

// 光从右上方的圆点照下：迎光面最亮，向背光面和水下逐渐隐入黑色。
const finArt = () => `<defs>
<linearGradient id="body" gradientUnits="userSpaceOnUse" x1="335" y1="216" x2="184" y2="331">
<stop offset="0" stop-color="#3f7590"/><stop offset=".45" stop-color="#17303f"/><stop offset="1" stop-color="#060b10"/></linearGradient>
<linearGradient id="sink" gradientUnits="userSpaceOnUse" x1="0" y1="220" x2="0" y2="364">
<stop offset="0" stop-color="#000" stop-opacity="0"/><stop offset="1" stop-color="#000" stop-opacity=".72"/></linearGradient>
<linearGradient id="edge" gradientUnits="userSpaceOnUse" x1="0" y1="80" x2="0" y2="364">
<stop offset="0" stop-color="#fff"/><stop offset=".6" stop-color="#e6f8ff" stop-opacity=".9"/>
<stop offset="1" stop-color="#8fd3ea" stop-opacity=".25"/></linearGradient>
<radialGradient id="halo"><stop offset=".12" stop-color="#9fe3f8" stop-opacity=".5"/>
<stop offset=".4" stop-color="#9fe3f8" stop-opacity=".12"/><stop offset="1" stop-color="#9fe3f8" stop-opacity="0"/></radialGradient>
<clipPath id="inside"><path d="${FIN}"/></clipPath>
</defs>
<g clip-path="url(#inside)" stroke-linecap="round">
<path d="${FIN}" fill="url(#body)"/>
<path d="${LEAD}" stroke="#8fd3ea" stroke-width="104" opacity=".75" filter="url(#wide)"/>
<path d="${LEAD}" stroke="#f0fbff" stroke-width="40" opacity=".95" filter="url(#soft)"/>
<rect x="100" y="60" width="330" height="310" fill="url(#sink)"/>
<path d="${TRAIL}" stroke="#8fc3d8" stroke-width="4" opacity=".5" filter="url(#fine)"/>
</g>
<path d="${LEAD}" stroke="url(#edge)" stroke-width="1.4" stroke-linecap="round"/>
<circle cx="376" cy="164" r="78" fill="url(#halo)"/>
<g class="fin" data-block><path d="${FIN}"/><circle cx="376" cy="164" r="13" fill="#fafeff"/></g>`;

/** 水面，两端隐入背景。坐标与 icon.svg 相同，再按 x、y、scale 放到画面中。 */
const surface = (theme, { x, y, scale }, art = '') => {
  const { sea, sheen, fold, rim } = THEMES[theme];
  const blur = (id, size) => `<filter id="${id}" filterUnits="userSpaceOnUse" x="-260" y="0" width="1060" height="620">`
    + `<feGaussianBlur stdDeviation="${size}"/></filter>`;
  return `<svg class="art" width="${WIDTH}" height="${HEIGHT}" fill="none" aria-hidden="true"><defs>
${blur('wide', 20)}${blur('soft', 8)}${blur('fine', 1.2)}
<linearGradient id="depth" gradientUnits="userSpaceOnUse" x1="0" y1="346" x2="0" y2="450">
<stop offset="0" stop-color="${sea}" stop-opacity=".95"/><stop offset=".45" stop-color="${sea}" stop-opacity=".4"/>
<stop offset="1" stop-color="${sea}" stop-opacity="0"/></linearGradient>
<radialGradient id="reach" gradientUnits="userSpaceOnUse" cx="350" cy="360" r="480">
<stop offset="0" stop-color="#fff"/><stop offset=".4" stop-color="#fff" stop-opacity=".6"/>
<stop offset="1" stop-color="#fff" stop-opacity="0"/></radialGradient>
<mask id="fade" maskUnits="userSpaceOnUse" x="-200" y="300" width="1060" height="260">
<rect x="-200" y="300" width="1060" height="260" fill="url(#reach)"/></mask>
<clipPath id="water"><path d="${CREST}V560H-160Z"/></clipPath>
</defs><g transform="translate(${x} ${y}) scale(${scale})">
<g mask="url(#fade)"><g clip-path="url(#water)">
<path d="${CREST}V560H-160Z" fill="url(#depth)"/>
<path d="${CREST}" stroke="${sheen}" stroke-width="22" opacity=".8" filter="url(#soft)"/>
<path d="${CREST}" transform="translate(12 36)" stroke="${fold}" stroke-width="9" opacity=".4" filter="url(#soft)"/>
</g><path d="${CREST}" stroke="${rim}" stroke-width="1.3"/></g>
${art}</g></svg>`;
};

const documentOf = (theme, css, body) => `<!doctype html><html lang="en"><head><meta charset="utf-8"><style>
* { box-sizing: border-box; margin: 0; }
body { position: relative; width: ${WIDTH}px; height: ${HEIGHT}px; overflow: hidden;
  background: ${THEMES[theme].page}; color: ${THEMES[theme].ink}; font-family: ${FONTS}; }
img, svg { display: block; flex: none; }
.art { position: absolute; inset: 0; }
h1 { font-weight: 700; letter-spacing: -.04em; line-height: 1.04; white-space: nowrap; }
.text { color: ${THEMES[theme].soft}; font-size: 28px; line-height: 1.4; text-wrap: balance; }
.note { color: ${THEMES[theme].soft}; font-size: 18px; line-height: 1.3; }
.shot { box-shadow: 0 0 0 1px ${THEMES[theme].ring}, 0 36px 80px ${THEMES[theme].shadow}; }
${css}</style></head><body>${body}</body></html>`;

// 上方只有背鳍、水面和圆点，文字与一条真实通知落在水下的黑色中，底边对齐。
const coverPage = (alert) => documentOf('dark', `
.copy { position: absolute; left: 96px; bottom: 74px; width: 780px; }
h1 { font-size: 76px; }
.copy .text { margin-top: 12px; font-size: 32px; }
.shot { position: absolute; right: 96px; bottom: 74px; border-radius: ${SCENES.alert.radius * ALERT_SCALE}px; }
.note { position: absolute; right: 96px; bottom: 34px; }
`, `${surface('dark', { x: 270, y: -104, scale: 1.95 }, finArt())}
<div class="copy" data-block><h1 data-fit>Notify Bridge for Orca</h1><p class="text">Know when your agents need you.</p></div>
${image(alert, 'shot')}
<p class="note" data-block>Sample data</p>`);

const sheetPage = ({ scene, theme, layout, title, text, sea }, panel, scale) => documentOf(theme, `
main { position: relative; display: flex; align-items: center; gap: 88px; height: 100%; padding: 0 96px; }
main.right { flex-direction: row-reverse; }
.words { position: relative; display: flex; flex: 1; flex-direction: column; justify-content: center;
  min-width: 0; height: 100%; padding-bottom: 72px; }
h1 { font-size: 88px; }
.copy .text { margin-top: 26px; }
.note { position: absolute; left: 0; bottom: 64px; }
.shot { border-radius: ${SCENES[scene].radius * scale}px; }
main.top { flex-direction: column; gap: 40px; padding-top: 72px; }
.top .words { position: static; display: block; flex: none; width: 100%; height: auto; padding: 0; text-align: center; }
.top h1 { font-size: 84px; }
.top .copy .text { margin-top: 14px; }
.top .note { right: 0; bottom: 48px; }
`, `${surface(theme, sea)}<main class="${layout}"><div class="words">
<div class="copy" data-block><h1 data-fit>${title}</h1><p class="text">${text}</p></div>
<p class="note" data-block>Sample data</p></div>
${image(panel, 'shot')}</main>`);

async function renderPage(browser, file, html) {
  const problems = [];
  const context = await browser.newContext({
    viewport: { width: WIDTH, height: HEIGHT }, deviceScaleFactor: 1, locale: BROWSER_LOCALE,
  });
  try {
    const page = await context.newPage();
    watch(page, problems);
    await page.route('**/*', (route) => {
      problems.push(`意外请求 ${route.request().url().slice(0, 200)}`);
      return route.abort();
    });
    await page.setContent(html);
    const wrong = await page.evaluate(async ([width, height]) => {
      await Promise.all([...document.images].map((node) => node.decode()));
      await document.fonts.ready;
      const label = (node) => node.getAttribute('class') || node.tagName;
      for (const node of document.querySelectorAll('[data-fit]')) {
        const full = parseFloat(getComputedStyle(node).fontSize);
        for (let size = full; node.scrollWidth > node.clientWidth && size > full * 0.7; size -= 1) {
          node.style.fontSize = `${size}px`;
        }
      }
      // 水面可以延伸到画面之外，背鳍和圆点必须完整。
      const found = [...document.querySelectorAll('body *')].filter((node) => {
        if (node.closest('svg') && !node.matches('[data-block]')) return false;
        const box = node.getBoundingClientRect();
        return !node.closest('svg') && node.scrollWidth > node.clientWidth + 1 && getComputedStyle(node).display !== 'inline'
          || box.left < 0 || box.top < 0 || box.right > width || box.bottom > height;
      }).map((node) => `${label(node)} 超出画面`);
      const blocks = [...document.querySelectorAll('[data-block]')].map((node) => [node, node.getBoundingClientRect()]);
      blocks.forEach(([node, a], index) => {
        for (const [other, b] of blocks.slice(index + 1)) {
          if (a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom) {
            found.push(`${label(node)} 与 ${label(other)} 重叠`);
          }
        }
      });
      return found;
    }, [WIDTH, HEIGHT]);
    if (wrong.length) throw new Error(`${file} 的排版有误：${wrong.join('、')}`);
    const chinese = await findChinese(page, { x: 0, y: 0, width: WIDTH, height: HEIGHT });
    if (chinese.length) throw new Error(`${file} 的画面不是全英文：${chinese.join('，')}`);
    const png = await page.screenshot({ type: 'png' });
    assertClean(problems, file);
    return png;
  } finally {
    await context.close();
  }
}

/** 把 icon.svg 画成插件图标，图形以外保持透明。 */
async function renderIcon(browser, html) {
  const problems = [];
  const context = await browser.newContext({
    viewport: { width: ICON_SIDE, height: ICON_SIDE }, deviceScaleFactor: 1,
  });
  try {
    const page = await context.newPage();
    watch(page, problems);
    await page.route('**/*', (route) => {
      problems.push(`意外请求 ${route.request().url().slice(0, 200)}`);
      return route.abort();
    });
    await page.setContent(`<!doctype html><style>body { margin: 0; }
.icon { display: block; width: ${ICON_SIDE}px; height: ${ICON_SIDE}px; }</style>${html}`);
    await page.evaluate(() => document.querySelector('.icon').decode());
    const png = await page.screenshot({ type: 'png', omitBackground: true });
    const corner = await page.evaluate(async (source) => {
      const picture = new Image();
      picture.src = source;
      await picture.decode();
      const pen = document.createElement('canvas').getContext('2d');
      pen.drawImage(picture, 0, 0);
      return pen.getImageData(0, 0, 1, 1).data[3];
    }, `data:image/png;base64,${png.toString('base64')}`);
    if (corner !== 0) throw new Error('icon.png 的圆角外不透明');
    assertClean(problems, 'icon.png');
    return png;
  } finally {
    await context.close();
  }
}

const sizeOf = (png) => [png.readUInt32BE(16), png.readUInt32BE(20)];

function checkPng(file, png, limit, width = WIDTH, height = HEIGHT) {
  const size = sizeOf(png);
  if (size[0] !== width || size[1] !== height) throw new Error(`${file} 的尺寸为 ${size.join('x')}`);
  if (png.length > limit) throw new Error(`${file} 有 ${png.length} 字节，超过上限 ${limit}`);
}

async function renderSheet(browser, sheet) {
  const { file, scene, theme, space: [maxWidth, maxHeight] } = sheet;
  const { width, height } = await measure(browser, scene, theme);
  const scale = Math.min(MAX_SCALE, Math.floor(Math.min(maxWidth / width, maxHeight / height) * 100) / 100);
  if (scale < MIN_SCALE) throw new Error(`${file} 的面板细节为 ${width}x${height}，放大不足，请精简场景`);
  return renderPage(browser, file, sheetPage(sheet, await shoot(browser, scene, theme, scale), scale));
}

const browser = await createRequire(import.meta.url)(PLAYWRIGHT_CORE).chromium.launch({
  executablePath: CHROME_BIN,
  args: [`--lang=${BROWSER_LOCALE}`, '--font-render-hinting=none', '--host-resolver-rules=MAP * ~NOTFOUND'],
  env: { ...process.env, LANGUAGE: BROWSER_LOCALE.replace('-', '_') }, // 时间输入框按浏览器界面语言显示
});
const outputs = new Map();
try {
  await checkFonts(browser);
  outputs.set('icon.png', await renderIcon(browser, ICON_IMAGE));
  checkPng('icon.png', outputs.get('icon.png'), ICON_BYTES, ICON_SIDE, ICON_SIDE);
  const alert = await shoot(browser, 'alert', 'dark', ALERT_SCALE);
  outputs.set('cover.png', await renderPage(browser, 'cover.png', coverPage(alert)));
  checkPng('cover.png', outputs.get('cover.png'), COVER_BYTES);
  for (const sheet of SHEETS) {
    const png = await renderSheet(browser, sheet);
    checkPng(sheet.file, png, SCREENSHOT_BYTES);
    outputs.set(sheet.file, png);
  }
} finally {
  await browser.close();
}
const total = [...outputs.values()].reduce((sum, png) => sum + png.length, 0);
if (total > TOTAL_BYTES) throw new Error(`图片共 ${total} 字节，超过上限 ${TOTAL_BYTES}`);

const folder = new URL('../images/', import.meta.url);
await mkdir(folder, { recursive: true });
for (const [file, png] of outputs) {
  await writeFile(new URL(file, folder), png);
  console.log(`images/${file}  ${sizeOf(png).join('x')}  ${Math.ceil(png.length / KIB)} KiB`);
}
