// 生成发布封面和展示截图，输出到 images/。
// 用本机 Chrome 打开真实的 panel/index.html，连接真正的 worker。设置、目标和时间全部是模拟数据，
// 请求都由脚本拦截，不联网，不发送通知，也不读取任何真实配置。
//
//   PLAYWRIGHT_CORE=<playwright-core 绝对目录> CHROME_BIN=<浏览器路径> node scripts/render_gallery.mjs
//
// 任何页面错误、缺字、空白内容、裁切或超出体积都会报错，全部图片通过检查后才写入。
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
const KIB = 1024;
// 体积上限与 scripts/package_release.py 一致。
const COVER_BYTES = 1024 * KIB;
const SCREENSHOT_BYTES = 1536 * KIB;
const TOTAL_BYTES = 8192 * KIB;

const PANEL_WIDTH = 380;
const PANEL_SPACE = 900; // 组图中留给面板的最大高度
const MAX_SCALE = 1.3;
const MIN_SCALE = 1;
const MEASURE_HEIGHT = 460; // 高于面板的矮屏断点，页头和保存栏保持固定
const CARD_SCALE = 2.2;

const FONTS = '"Noto Sans CJK SC", "Noto Sans SC", "Source Han Sans SC", "Microsoft YaHei", "PingFang SC", '
  + '"WenQuanYi Micro Hei", system-ui, sans-serif';

const ORIGIN = 'http://panel.test';
const CSP = "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; "
  + "base-uri 'none'; form-action 'none'";
const FILES = {
  '/index.html': 'text/html', '/i18n.js': 'text/javascript', '/panel.js': 'text/javascript', '/panel.css': 'text/css',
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
 * 每个场景是一幅面板。prepare 像用户一样操作，shows 中的元素必须完整可见且有内容。
 * 长页面用 until 在某张卡片之后结束，或用 from 从某张卡片开始，不会切开卡片。
 */
const SCENES = {
  overview: {
    saved: { content: CONTENT },
    prepare: (p) => p.expectText('#overview-sample-title', /需要处理/),
    shows: ['h1', '#summary', '#overview-condition', '#types-count', '#overview-sample-title',
      '#overview-sample-body', '#current-host', '#last', '#diag > summary', '#prefs > summary', '#language'],
  },
  message: {
    saved: { content: CONTENT },
    async prepare(p) {
      await p.$('#tab-message').click();
      await p.$('#sample-conditions > summary').click();
      await p.expectText('#style-sample-title', /待你确认/);
      await p.expectText('#sample-summary', /正常结束 · 待确认/);
    },
    shows: ['h1', '#message-title', '#style-sample-title', '#style-sample-body', '#style-kind', '#style-reply',
      '#open-content', '#open-style'],
  },
  rules: {
    saved: { rules: RULES },
    async prepare(p) {
      await p.$('#tab-rules').click();
      await p.expectText('#filters-entry', /免打扰 22:00 至次日 08:00/);
    },
    shows: ['h1', '#open-policy', '#open-filters', '#open-bot', '#types-title', '[data-key="neutral"]', '#open-commands'],
  },
  filters: {
    saved: { rules: RULES },
    async prepare(p) {
      await p.$('#tab-rules').click();
      await p.$('#open-filters').click();
      await p.expectText('#quiet-hint', /22:00 至次日 08:00 不发送/);
    },
    shows: ['h1', '#filters-title', '#filters-preset', '#quiet-start', '#quiet-end', '#quiet-hint',
      '#workspaces-mode', '#agents-mode', '#filters-state', '#filters-save'],
  },
  serviceSetup: {
    saved: { config: { ...CONFIG, enabled: false } },
    target: null,
    async prepare(p) {
      await p.$('#tab-service').click();
      await p.$('#preset').selectOption('feishu');
      await p.$('#url').fill(DEMO_URL); // 只是草稿，不保存
      await p.expectText('#review-target', /notify\.example\.test/);
    },
    until: '#target',
    shows: ['h1', '#target-title', '#preset', '#url', '#headers', '#review-title', '#review-fields',
      '#review-bot', '#draft-note', '#save', '#discard'],
  },
  serviceTest: {
    async prepare(p) {
      await p.$('#tab-service').click();
      await p.$('#preview').click(); // 离线生成请求体
      await p.expectText('#preview-result', /预览已生成/);
      await until(() => p.$('#test-send').isEnabled(), '测试按钮未就绪');
    },
    from: 'section[aria-labelledby="preview-title"]',
    shows: ['h1', '#preview-title', '#preview', '#preview-body', '#test-title', '#test-hint', '#test-send',
      '#auto-retry-title', '#auto-retry-hint'],
  },
};

const SHEETS = [
  {
    file: 'overview.png', theme: 'light', title: '概览与消息',
    text: '发送条件、通知类型和最近结果集中显示，调整内容时可直接预览消息。',
    scenes: ['overview', 'message'],
  },
  {
    file: 'rules.png', theme: 'dark', title: '规则与免打扰',
    text: '按类型开关通知，设置夜间免打扰，也可按工作区或 Agent 过滤。',
    scenes: ['rules', 'filters'],
  },
  {
    file: 'services.png', theme: 'light', title: '消息服务',
    text: '首次保存前核对外发内容，保存后可预览请求体，再发送一条测试通知。',
    scenes: ['serviceSetup', 'serviceTest'],
  },
];

// 封面上的三条通知，由插件按所选事件生成。
const COVER_CARDS = [
  { kind: 'attention', title: /需要处理/ },
  { kind: 'success', reply: 'completed', title: /已完成/ },
  { kind: 'failure', title: /执行失败/ },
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
    // 图片为中文，orcaLanguage 模拟 Orca 为中文界面，否则 worker 默认用英文。
    storage: area(new Map(Object.entries({ config: CONFIG, policy: POLICY, orcaLanguage: 'zh-CN', ...saved }))),
    secrets: area(new Map(target ? [['target', JSON.stringify(target)]] : [])),
    host: { call: async () => undefined },
  };
}

/** 打开面板并交给 run，结束后检查页面错误。 */
async function withPanel(browser, name, { saved = {}, target = TARGET, theme, height, scale }, run) {
  const problems = [];
  const orca = fakeOrca(saved, target);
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
    viewport: { width: PANEL_WIDTH, height }, deviceScaleFactor: scale,
    colorScheme: theme, reducedMotion: 'reduce', locale: 'zh-CN', timezoneId: TIME_ZONE,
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
    await page.addInitScript((now) => {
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
        locale: 'zh-CN', // 模拟 Orca 使用简体中文界面，面板据此跟随
        plugin: { request: (method, params) => window.galleryRequest(method, params), on() {} },
      };
    }, NOW);
    await page.goto(`${ORIGIN}/index.html`);
    // 与 Orca 一样通过主题变量提供字体，不改面板文件。
    await page.evaluate((fonts) => document.documentElement.style.setProperty('--orca-font-sans', fonts), FONTS);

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

/** 返回场景所需的面板高度和滚动位置。 */
const measureScene = (page, { from = '', until: end = '' }) => page.evaluate(([first, last]) => {
  window.scrollTo(0, 0);
  const total = document.documentElement.scrollHeight;
  if (last) return { top: 0, height: Math.ceil(document.querySelector(last).getBoundingClientRect().bottom + 5) };
  if (!first) return { top: 0, height: total };
  const header = document.getElementById('top').offsetHeight;
  const top = Math.floor(document.querySelector(first).getBoundingClientRect().top - header);
  return { top, height: total - top };
}, [from, end]);

/** 列出空白、被裁切或被页头和保存栏遮住的元素。 */
const findHidden = (page, selectors) => page.evaluate((list) => {
  const header = document.getElementById('top');
  const edge = header.getBoundingClientRect().bottom;
  const bar = [...document.querySelectorAll('.savebar')].find((node) => node.offsetHeight > 0);
  const found = [];
  for (const selector of list) {
    const node = [...document.querySelectorAll(selector)].find((item) => item.getClientRects().length);
    if (!node) {
      found.push(`${selector} 不可见`);
      continue;
    }
    if (!String(node.value || node.placeholder || node.textContent).trim()) found.push(`${selector} 没有内容`);
    const box = node.getBoundingClientRect();
    const top = header.contains(node) ? 0 : edge;
    const bottom = bar && !bar.contains(node) ? bar.getBoundingClientRect().top : innerHeight;
    if (box.left < 0 || box.right > innerWidth || box.top < top - 1 || box.bottom > bottom + 1) {
      found.push(`${selector} 不完整`);
    }
  }
  if (document.documentElement.scrollWidth > innerWidth) found.push('页面横向溢出');
  return found;
}, selectors);

const measure = (browser, name, theme) => withPanel(browser, name, {
  ...SCENES[name], theme, height: MEASURE_HEIGHT, scale: 1,
}, async (p) => {
  await SCENES[name].prepare(p);
  await settle(p.page);
  return measureScene(p.page, SCENES[name]);
});

const shoot = (browser, name, theme, { height, top, scale }) => withPanel(browser, name, {
  ...SCENES[name], theme, height, scale,
}, async (p) => {
  await SCENES[name].prepare(p);
  await settle(p.page);
  await p.page.evaluate((y) => window.scrollTo(0, y), top);
  await settle(p.page);
  const hidden = await findHidden(p.page, SCENES[name].shows);
  if (hidden.length) throw new Error(`${name} 的内容不完整：${hidden.join('，')}`);
  return p.page.screenshot({ type: 'png' });
});

/** 缺字时不同的字会画成同一个方框，据此确认中文和图标字体可用。 */
async function checkFonts(browser) {
  await withPanel(browser, '字体检查', { theme: 'light', height: MEASURE_HEIGHT, scale: 1 }, async ({ page }) => {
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
      return Object.entries({ 中文: ['通', '知', '静', '规', ' '], 图标: ['⚠️', '✅', '❌', '❓', ' '] })
        .filter(([, values]) => new Set(values.map(draw)).size !== values.length).map(([label]) => label);
    }, FONTS);
    if (missing.length) throw new Error(`本机缺少${missing.join('、')}字体，请安装 Noto Sans CJK SC 和 Noto Color Emoji`);
  });
}

/** 截取消息预览中的真实通知示例。 */
const shootCards = (browser) => withPanel(browser, 'cover', {
  saved: { content: CONTENT }, theme: 'light', height: 900, scale: CARD_SCALE,
}, async (p) => {
  await p.$('#tab-message').click();
  await p.$('#sample-conditions > summary').click();
  const cards = [];
  for (const { kind, reply, title } of COVER_CARDS) {
    await p.$('#style-kind').selectOption(kind);
    if (reply) await p.$('#style-reply').selectOption(reply);
    await p.expectText('#style-sample-title', title);
    await settle(p.page);
    const hidden = await findHidden(p.page, ['#style-sample-title', '#style-sample-body']);
    if (hidden.length) throw new Error(`封面通知不完整：${hidden.join('，')}`);
    cards.push(await p.$('#style-sample').screenshot({ type: 'png' }));
  }
  return cards;
});

// ---- 排版 ----

const image = (png, className) => (
  `<img class="${className}" alt="" src="data:image/png;base64,${png.toString('base64')}">`);

// 与面板页头相同的铃铛。
const MARK = '<svg class="mark" viewBox="0 0 34 34"><rect width="34" height="34" rx="10" fill="#2f9c89"/>'
  + '<g transform="translate(7.5 7.5) scale(1.1875)" fill="none" stroke="#fff" stroke-width="1.4" '
  + 'stroke-linecap="round" stroke-linejoin="round"><path d="M4 11V7a4 4 0 0 1 8 0v4l1 1.2H3zM6.7 14.2h2.6"/></g></svg>';

const documentOf = (css, body) => `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><style>
* { box-sizing: border-box; margin: 0; }
body { position: relative; width: ${WIDTH}px; height: ${HEIGHT}px; overflow: hidden; font-family: ${FONTS}; }
img, svg { display: block; flex: none; }
${css}</style></head><body>${body}</body></html>`;

const coverPage = (cards) => documentOf(`
body { background: #0d322e; color: #f3faf8; }
.waves { position: absolute; inset: 0; }
main { position: relative; display: grid; grid-template-columns: minmax(0, 1fr) auto; align-items: center;
  gap: 72px; height: 100%; padding: 0 88px 0 96px; }
.mark { width: 88px; height: 88px; }
h1 { margin-top: 40px; font-size: 136px; font-weight: 700; line-height: 1.04; letter-spacing: -3px; }
.value { margin-top: 40px; font-size: 38px; font-weight: 500; line-height: 1.4; }
.note { margin-top: 28px; color: #9fc9c0; font-size: 23px; line-height: 1.6; }
.cards { display: grid; gap: 30px; }
.card { border-radius: ${9 * CARD_SCALE}px; box-shadow: 0 18px 44px rgb(0 0 0 / .28); }
`, `<svg class="waves" data-decor width="${WIDTH}" height="${HEIGHT}" fill="none" stroke="#73deca" stroke-width="2">
${[360, 500, 640, 780].map((r, i) => `<circle cx="1150" cy="500" r="${r}" opacity="${0.2 - i * 0.04}"/>`).join('')}</svg>
<main><div>${MARK}<h1>Notify<br>Bridge</h1>
<p class="value">离开 Orca，也能知道任务进展</p>
<p class="note">Orca 任务通知插件 · 预览版<br>图中通知为模拟数据</p></div>
<div class="cards">${cards.map((png) => image(png, 'card')).join('')}</div></main>`);

const sheetPage = ({ theme, title, text }, panels, scale) => {
  const dark = theme === 'dark';
  return documentOf(`
body { background: ${dark ? '#0e1517' : '#dfeae8'}; color: ${dark ? '#f0f4f7' : '#19262f'}; }
main { display: flex; align-items: center; gap: 52px; height: 100%; padding: 0 60px; }
.words { flex: 1; min-width: 0; }
.mark { width: 60px; height: 60px; }
.name { margin-top: 20px; color: ${dark ? '#73deca' : '#08776b'}; font-size: 24px; font-weight: 600; }
h1 { margin-top: 10px; font-size: 50px; font-weight: 700; line-height: 1.25; }
.text { margin-top: 24px; font-size: 25px; line-height: 1.7; }
.note { margin-top: 32px; color: ${dark ? '#aebbc4' : '#4c5f69'}; font-size: 20px; }
.panels { display: flex; flex: none; align-items: flex-start; gap: 28px; }
.panel { border-radius: ${Math.round(12 * scale)}px;
  box-shadow: 0 0 0 1px ${dark ? '#3a464e' : '#c3d2cf'}, 0 16px 40px rgb(0 0 0 / ${dark ? 0.4 : 0.14}); }
`, `<main><div class="words">${MARK}<p class="name">Notify Bridge</p><h1>${title}</h1>
<p class="text">${text}</p><p class="note">图中内容为模拟数据</p></div>
<div class="panels">${panels.map((png) => image(png, 'panel')).join('')}</div></main>`);
};

async function renderPage(browser, file, html) {
  const problems = [];
  const context = await browser.newContext({
    viewport: { width: WIDTH, height: HEIGHT }, deviceScaleFactor: 1, locale: 'zh-CN',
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
      return [...document.querySelectorAll('body *')].filter((node) => {
        if (node.closest('svg')) return false;
        const box = node.getBoundingClientRect();
        return node.scrollWidth > node.clientWidth + 1 && getComputedStyle(node).display !== 'inline'
          || box.left < 0 || box.top < 0 || box.right > width || box.bottom > height;
      }).map((node) => node.className || node.tagName);
    }, [WIDTH, HEIGHT]);
    if (wrong.length) throw new Error(`${file} 的内容超出画面：${wrong.join('、')}`);
    const png = await page.screenshot({ type: 'png' });
    assertClean(problems, file);
    return png;
  } finally {
    await context.close();
  }
}

function checkPng(file, png, limit) {
  const size = [png.readUInt32BE(16), png.readUInt32BE(20)];
  if (size[0] !== WIDTH || size[1] !== HEIGHT) throw new Error(`${file} 的尺寸为 ${size.join('x')}`);
  if (png.length > limit) throw new Error(`${file} 有 ${png.length} 字节，超过上限 ${limit}`);
}

async function renderSheet(browser, sheet) {
  const { file, theme, scenes } = sheet;
  const sizes = [];
  for (const name of scenes) sizes.push(await measure(browser, name, theme));
  const tall = Math.max(...sizes.map(({ height }) => height));
  const scale = Math.min(MAX_SCALE, Math.floor(PANEL_SPACE / tall * 100) / 100);
  if (scale < MIN_SCALE) throw new Error(`${file} 的面板高 ${tall}px，缩放后难以阅读，请精简场景`);
  const panels = [];
  for (const [index, name] of scenes.entries()) {
    const { top, height } = sizes[index];
    const partial = SCENES[name].from || SCENES[name].until;
    panels.push(await shoot(browser, name, theme, { top, scale, height: partial ? height : tall }));
  }
  return renderPage(browser, file, sheetPage(sheet, panels, scale));
}

const browser = await createRequire(import.meta.url)(PLAYWRIGHT_CORE).chromium.launch({
  executablePath: CHROME_BIN,
  args: ['--lang=zh-CN', '--font-render-hinting=none', '--host-resolver-rules=MAP * ~NOTFOUND'],
  env: { ...process.env, LANGUAGE: 'zh_CN' }, // 时间输入框按浏览器界面语言显示
});
const outputs = new Map();
try {
  await checkFonts(browser);
  outputs.set('cover.png', await renderPage(browser, 'cover.png', coverPage(await shootCards(browser))));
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
  console.log(`images/${file}  ${WIDTH}x${HEIGHT}  ${Math.ceil(png.length / KIB)} KiB`);
}
