// 面板中英文切换的真实浏览器测试，连接真正的 worker，全部请求都被拦截。
// 运行方式与 panel.browser.mjs 相同，未设置 PLAYWRIGHT_CORE 和 CHROME_BIN 时跳过。
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { after, test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';

import { DEFAULT_CONTENT } from '../src/content.mjs';
import { DEFAULT_STYLE } from '../src/style.mjs';
import { normalizeTarget } from '../src/transport.mjs';
import { createWorker } from '../src/worker.mjs';

const { PLAYWRIGHT_CORE, CHROME_BIN } = process.env;
const skip = PLAYWRIGHT_CORE && CHROME_BIN ? false : '需要 PLAYWRIGHT_CORE 和 CHROME_BIN';

const ORIGIN = 'http://panel.test';
const CSP = "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; "
  + "base-uri 'none'; form-action 'none'";
const FILES = {
  '/index.html': 'text/html', '/i18n.js': 'text/javascript', '/panel.js': 'text/javascript', '/panel.css': 'text/css',
};
const TARGET = normalizeTarget({ preset: 'apprise', url: 'https://notify.example.test/hook', headers: '{}' });
const CONFIG = { enabled: true, attention: true, success: true, failure: true, cancelled: false, neutral: false };
const ALWAYS = { mode: 'always', orcaMinutes: 3, systemMinutes: 5, waitForIdle: true };
const SUMMARY = { ...DEFAULT_CONTENT, enabled: true };
const HAN = /\p{Script=Han}/u;
const PAGES = ['overview', 'rules', 'message', 'service'];
// 名称与词典中的词相同或互相重名，用来确认用户数据不被翻译。
const WORKSPACES = [{ id: 'id-1', name: '取消' }, { id: 'id-2', name: '同名' }, { id: 'id-3', name: '同名' }];
const VIEWS = {
  policy: 'rules', filters: 'rules', bot: 'rules', items: 'rules', commands: 'rules', content: 'message', style: 'message',
};

let browser;
after(() => browser?.close());

async function eventually(check, timeout = 6000) {
  const end = Date.now() + timeout;
  for (;;) {
    try {
      return await check();
    } catch (error) {
      if (Date.now() > end) throw error;
      await sleep(25);
    }
  }
}

async function openPanel({
  saved = {}, target = TARGET, platform = 'win32', width = 360, height = 720, status = 200,
  legacy = false, // 模拟快照中没有 language 的旧 worker
  idle = { orca: 'ok', system: 'ok' }, // 固定检测结果，不受运行测试的电脑影响
  hooks = {},
  orcaLocale = 'zh-CN', // Orca 的界面语言，null 模拟不提供 locale 的 Orca
  systemLocale = 'en-US', // 操作系统语言，即 navigator.language，面板不应使用
  lateHello = false, // 请求结束时不带来 hello，由用例调用 testHello
  items, // 覆盖快照中的事项通知字段，不读取真实事项
}) {
  browser ??= await createRequire(import.meta.url)(PLAYWRIGHT_CORE)
    .chromium.launch({ executablePath: CHROME_BIN });

  const area = (map) => ({
    get: async (key) => map.get(key),
    set: async (key, value) => { map.set(key, structuredClone(value)); },
    delete: async (key) => { map.delete(key); },
  });
  const stored = new Map(Object.entries({ config: CONFIG, policy: ALWAYS, ...saved }));
  const handlers = new Map();
  const register = (name, handler) => {
    handlers.set(name, handler);
    return { dispose: () => handlers.delete(name) };
  };
  const sent = [];
  let post = () => {};
  const orca = {
    events: { on: register },
    commands: { register },
    panels: { handle: register, post: (_, value) => post(value) },
    storage: area(stored),
    secrets: area(new Map(target ? [['target', JSON.stringify(target)]] : [])),
    host: { call: async (name) => (name === 'workspace.list' ? { workspaces: WORKSPACES } : undefined) },
  };
  const support = { ...idle };
  const create = () => createWorker(orca, {
    bridge: {
      available: true, inspect: async () => 'missing', verify: async () => 'missing',
      start: async () => {}, check: async () => {}, running: () => false, stop() {},
    },
    startMonitor: () => () => {},
    idleSupport: () => ({ ...support }),
    readReply: async () => '',
    readPrompt: async () => null,
    readBotWorker: async () => 'other',
    fetch: async (_, init) => {
      sent.push(JSON.parse(init.body));
      return new Response('{}', { status });
    },
  });
  let worker = create();
  await worker.start();

  const problems = [];
  const calls = [];
  const context = await browser.newContext({
    viewport: { width, height }, reducedMotion: 'reduce', locale: systemLocale,
  });
  const page = await context.newPage();
  page.setDefaultTimeout(5000);
  page.on('pageerror', (error) => problems.push(error.message));
  page.on('console', (entry) => { if (entry.type() === 'error') problems.push(entry.text()); });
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

  const adapt = (value) => {
    const snapshot = ({ language, languageMode, ...next }) => (
      { ...next, ...items, platform, ...(!legacy && { language, languageMode }) });
    if (value?.snapshot) return { ...value, snapshot: snapshot(value.snapshot) };
    return value?.config ? snapshot(value) : value;
  };
  await page.exposeFunction('testRequest', async (method, params) => {
    calls.push(method);
    const hooked = await hooks[method]?.(params);
    return adapt(hooked ?? await handlers.get(method)(params));
  });
  await page.addInitScript((late) => {
    // Orca 的插件 iframe 是 opaque origin，访问浏览器存储会抛错。
    for (const name of ['localStorage', 'sessionStorage']) {
      Object.defineProperty(window, name, {
        get() { throw new DOMException('denied', 'SecurityError'); },
      });
    }
    // 与 Orca 的 frame shell 一致：hello 带来 locale 并触发 theme，早于任何请求的答复；
    // 在此之前 orca.locale 返回操作系统语言。
    const themes = [];
    let hello = false;
    window.testTheme = () => { for (const handler of themes) handler({ colorScheme: 'light' }); };
    window.testHello = () => {
      if (hello) return;
      hello = true;
      window.testTheme();
    };
    window.orca = {
      get locale() {
        const locale = new URLSearchParams(window.location.search).get('locale');
        if (locale === null) return undefined;
        return hello ? locale : navigator.language;
      },
      on(name, handler) {
        if (name === 'theme') themes.push(handler);
        return { dispose() {} };
      },
      plugin: {
        async request(method, params) {
          try {
            return await window.testRequest(method, params);
          } finally {
            if (!late) window.testHello();
          }
        },
        on: (name, handler) => { if (name === 'notify.changed') window.testPush = handler; },
      },
    };
    // 记下面板首次显示时的语言。
    new MutationObserver(() => {
      const panel = document.getElementById('panel');
      if (panel && !panel.hasAttribute('data-waiting')) window.testFirstLang ??= document.documentElement.lang;
    }).observe(document, { subtree: true, childList: true, attributes: true, attributeFilter: ['data-waiting'] });
  }, lateHello);
  post = (value) => {
    page.evaluate((next) => window.testPush?.(next), adapt(structuredClone(value))).catch(() => {});
  };
  /** 以指定的 Orca 界面语言打开面板，再次调用相当于切换 Orca 语言后重新打开。 */
  const visit = (locale) => (
    page.goto(`${ORIGIN}/index.html${locale === null ? '' : `?locale=${encodeURIComponent(locale)}`}`));
  await visit(orcaLocale);

  const $ = (selector) => page.locator(selector);
  const text = async (selector) => (await $(selector).textContent()).trim();
  let clock = Date.now();
  const p = {
    page, hooks, problems, stored, sent, calls, support, $, text, visit,
    firstLang: () => page.evaluate(() => window.testFirstLang),
    handle: (method, params) => handlers.get(method)(params),
    finish() {
      for (const [state, outcome] of [['working'], ['done', 'success']]) {
        clock += 1000;
        handlers.get('agent.status.changed')({
          workspaceId: 'w', paneKey: 'p', sessionId: 's1', state, receivedAt: clock,
          mainAgent: { state, outcome, stateStartedAt: clock },
        });
      }
    },
    /** 回到指定标签的一级页面，或进入二级页面。 */
    async open(name) {
      const owner = VIEWS[name] ?? name;
      if (!await $(`#page-${owner}`).isVisible()) await $(`#tab-${owner}`).click();
      const back = $(`#page-${owner} .view:not([hidden]) [data-back]`);
      while (await back.count()) await back.click();
      if (name === 'items') await $('#open-bot').click(); // 事项通知的入口在 Orca Bot 页
      if (VIEWS[name]) await $(`#open-${name}`).click();
    },
    async use(language) {
      await p.open('overview');
      await $('#language').selectOption(language);
      await p.expectText('#language-result', language === 'en' ? 'Language saved.' : '语言已保存。');
    },
    async restart() {
      worker.stop();
      worker = create();
      await worker.start();
      await page.reload();
    },
    focused: () => page.evaluate(() => document.activeElement?.id ?? ''),
    lang: () => page.evaluate(() => document.documentElement.lang),
    /** 页面上全部中文，含隐藏内容和属性，语言选择本身除外。 */
    chinese: () => page.evaluate(() => {
      const han = /\p{Script=Han}/u;
      const found = [];
      const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        const element = node.nodeType === Node.TEXT_NODE ? node.parentElement : node;
        if (element.closest('label')?.querySelector('#language')) continue;
        const values = node.nodeType === Node.TEXT_NODE ? [node.data]
          : ['aria-label', 'placeholder', 'title'].map((name) => node.getAttribute(name) ?? '');
        found.push(...values.filter((value) => han.test(value)));
      }
      return found;
    }),
    /** 全部文字和可读属性，用于比较切换前后是否一致。 */
    content: () => page.evaluate(() => {
      const copy = document.getElementById('panel').cloneNode(true);
      copy.querySelector('#language-result').remove();
      const names = ['aria-label', 'placeholder', 'title'];
      return [copy.textContent, ...[...copy.querySelectorAll('*')].flatMap((node) => (
        names.map((name) => node.getAttribute(name)).filter(Boolean)))];
    }),
    expectText: (selector, expected) => eventually(async () => {
      const actual = await text(selector);
      if (expected instanceof RegExp) assert.match(actual, expected);
      else assert.equal(actual, expected);
    }),
    ready: () => eventually(async () => {
      assert.equal(await $('#enabled').isEnabled(), true);
      assert.equal(await $('#overview-sample').isVisible(), true);
    }),
    async close() {
      post = () => {};
      worker.stop();
      await context.close();
    },
  };
  return p;
}

/** 每个用例都检查脚本错误、CSP 违规和外部请求。 */
function panelTest(name, options, run) {
  test(name, { skip, timeout: 60_000 }, async () => {
    const panel = await openPanel(options);
    try {
      await run(panel);
      assert.deepEqual(panel.problems, []);
    } finally {
      await panel.close();
    }
  });
}

/** 面板、快照、示例和真正发出的通知都用同一种语言。 */
async function expectLanguage(p, language, mode) {
  await p.ready();
  assert.equal(await p.firstLang(), language); // 首次显示即正确，没有先闪过另一种语言
  assert.equal(await p.lang(), language);
  assert.equal(await p.$('#language').inputValue(), mode);
  assert.match(await p.text('#tab-rules'), language === 'en' ? /^Rules/ : /^规则/);
  await p.expectText('#overview-sample-title', language === 'en' ? /Needs attention/ : /需要处理/);
  const snapshot = await p.handle('notify.snapshot');
  assert.deepEqual([snapshot.language, snapshot.languageMode], [language, mode]);
  const count = p.sent.length;
  p.finish();
  await eventually(async () => assert.equal(p.sent.length, count + 1));
  assert.match(p.sent.at(-1).title, language === 'en' ? /Turn ended/ : /本轮已结束/);
}

for (const [orcaLocale, systemLocale, language] of [
  ['zh', 'en-US', 'zh-CN'], ['zh-CN', 'en-US', 'zh-CN'], ['zh-Hant', 'en-US', 'zh-CN'], ['zh-HK', 'ja-JP', 'zh-CN'],
  ['en', 'zh-CN', 'en'], ['ja', 'zh-CN', 'en'], ['zh-Latn', 'zh-CN', 'en'], [null, 'zh-CN', 'en'],
]) {
  panelTest(`Orca 界面语言为 ${orcaLocale ?? '未知'}、系统语言为 ${systemLocale} 时使用 ${language}`, {
    orcaLocale, systemLocale,
  }, async (p) => {
    await expectLanguage(p, language, 'auto');
    assert.equal(p.stored.has('language'), false);
    assert.equal(p.stored.get('orcaLanguage'), orcaLocale === null ? undefined : language);
  });
}

panelTest('切换 Orca 语言后重新打开即跟随，手动选择优先，可切回跟随，重启后保持', {}, async (p) => {
  await expectLanguage(p, 'zh-CN', 'auto');
  await p.visit('de');
  await expectLanguage(p, 'en', 'auto');
  await p.restart();
  await expectLanguage(p, 'en', 'auto');
  assert.equal(p.stored.has('language'), false);

  await p.use('zh-CN');
  assert.equal(p.stored.get('language'), 'zh-CN');
  await p.restart();
  await expectLanguage(p, 'zh-CN', 'zh-CN');
  await p.visit('en');
  await expectLanguage(p, 'zh-CN', 'zh-CN');

  await p.$('#language').selectOption('auto');
  await p.expectText('#language-result', 'Language saved.');
  assert.equal(await p.lang(), 'en');
  assert.equal(await p.$('#language').inputValue(), 'auto');
  await p.restart();
  await expectLanguage(p, 'en', 'auto');
  await p.visit('zh-TW');
  await expectLanguage(p, 'zh-CN', 'auto');
});

panelTest('页面未重载时，收到新的 Orca 语言也会更新并保留草稿', {}, async (p) => {
  await p.ready();
  await p.open('service');
  await p.$('#tag').fill('手机');
  await p.page.evaluate(() => {
    window.history.replaceState(null, '', '?locale=fr');
    window.testTheme();
  });
  await p.expectText('#target-title', 'Message service');
  assert.equal(await p.$('#tag').inputValue(), '手机');
  assert.equal(p.stored.get('orcaLanguage'), 'en');
  assert.equal(p.stored.has('language'), false);
});

panelTest('旧版本保存的中文选择优先于 Orca 语言', {
  saved: { language: 'zh-CN' }, orcaLocale: 'zh-Latn',
}, async (p) => {
  await expectLanguage(p, 'zh-CN', 'zh-CN');
  assert.equal(p.stored.get('language'), 'zh-CN');
  assert.equal(p.stored.get('orcaLanguage'), 'en');
});

/** 快捷命令的复制按钮由脚本生成文字，没有快照时也须与界面语言一致。 */
async function expectCopyLabels(p, language) {
  const labels = await p.$('[data-copy-command]').evaluateAll((nodes) => (
    nodes.map((node) => [node.getAttribute('aria-label'), node.previousElementSibling.dataset.command])));
  assert.equal(labels.length, 8);
  for (const [label, command] of labels) assert.equal(label, `${language === 'en' ? 'Copy' : '复制'} ${command}`);
}

let releaseSnapshot;
panelTest('读取设置较慢时，hello 到达前先用英文，到达后立即用 Orca 的语言', {
  systemLocale: 'zh-CN',
  hooks: { 'notify.snapshot': () => new Promise((resolve) => { releaseSnapshot = () => resolve(); }) },
}, async (p) => {
  assert.equal(await p.lang(), 'en'); // 尚未显示时，页面原文已换成英文
  assert.deepEqual(await p.chinese(), []);
  await expectCopyLabels(p, 'en');
  await p.expectText('#summary', 'Reading settings…');
  await eventually(async () => assert.equal(await p.$('#summary').isVisible(), true));
  assert.equal(await p.firstLang(), 'en');
  await p.page.evaluate(() => window.testHello());
  await p.expectText('#summary', '正在读取设置…');
  assert.equal(await p.lang(), 'zh-CN');
  await expectCopyLabels(p, 'zh-CN');
  delete p.hooks['notify.snapshot'];
  releaseSnapshot();
  await p.ready();
  assert.equal(await p.lang(), 'zh-CN');
  await expectCopyLabels(p, 'zh-CN');
  await p.use('en');
  await expectCopyLabels(p, 'en');
});

for (const [orcaLocale, language, summary, message] of [
  ['zh-Hant', 'zh-CN', '设置不可用', /^无法读取设置/], ['ko', 'en', 'Settings unavailable', /^Could not read the settings/],
]) {
  panelTest(`读取设置失败时按 Orca 语言 ${orcaLocale} 说明，重试后恢复`, {
    orcaLocale, hooks: { 'notify.snapshot': () => { throw new Error('secret-detail'); } },
  }, async (p) => {
    await p.expectText('#message', message);
    assert.equal(await p.text('#summary'), summary);
    assert.equal(await p.firstLang(), language);
    await expectCopyLabels(p, language);
    if (language === 'en') assert.deepEqual(await p.chinese(), []);
    delete p.hooks['notify.snapshot'];
    await p.$('#retry').click();
    await expectLanguage(p, language, 'auto');
  });
}

panelTest('请求失败且 hello 未到达时用英文，不用系统语言，hello 到达后更新说明', {
  orcaLocale: 'zh-TW', systemLocale: 'zh-CN', lateHello: true,
  hooks: { 'notify.snapshot': () => { throw new Error('secret-detail'); } },
}, async (p) => {
  await p.expectText('#message', /^Could not read the settings/);
  assert.equal(await p.text('#summary'), 'Settings unavailable');
  assert.equal(await p.firstLang(), 'en');
  assert.deepEqual(await p.chinese(), []);
  await expectCopyLabels(p, 'en');
  await p.page.evaluate(() => window.testHello());
  await p.expectText('#message', /^无法读取设置/);
  assert.equal(await p.text('#summary'), '设置不可用');
  await expectCopyLabels(p, 'zh-CN');
  delete p.hooks['notify.snapshot'];
  await p.$('#retry').click();
  await p.ready();
  assert.equal(await p.lang(), 'zh-CN');
  assert.equal(p.stored.get('orcaLanguage'), 'zh-CN');
});

panelTest('新用户的引导跟随 Orca 语言，手动选择优先', { orcaLocale: 'zh-Hant', target: null }, async (p) => {
  await p.ready();
  assert.equal(await p.text('#guide-title'), '开始接收通知');
  await p.visit('fr');
  await p.ready();
  assert.equal(await p.text('#guide-title'), 'Start receiving notifications');
  assert.equal(await p.text('#guide-progress'), 'Step 1 of 4');
  await eventually(async () => assert.deepEqual(await p.chinese(), []));
  await p.use('zh-CN');
  await p.visit('en');
  await p.ready();
  assert.equal(await p.text('#guide-title'), '开始接收通知');
  assert.equal(p.stored.has('guide'), false);
});

panelTest('报告 Orca 语言失败时仍可使用，按 Worker 已知的语言显示', {
  saved: { orcaLanguage: 'zh-CN' }, orcaLocale: 'en',
  hooks: { 'notify.locale': () => { throw new Error('secret-detail'); } },
}, async (p) => {
  await expectLanguage(p, 'zh-CN', 'auto');
});

panelTest('默认中文，选择 English 后即时生效并保留焦点，重启后仍为英文，切回后与原来一致', {}, async (p) => {
  await p.ready();
  for (const id of ['#overview-sample-title', '#style-sample-title']) await p.expectText(id, HAN);
  assert.equal(await p.lang(), 'zh-CN');
  assert.equal(await p.$('#language').inputValue(), 'auto');
  const before = await p.content();

  await p.$('#language').focus();
  await p.use('en');
  await eventually(async () => assert.equal(await p.focused(), 'language'));
  assert.equal(await p.lang(), 'en');
  assert.equal(p.stored.get('language'), 'en');
  assert.match(await p.text('#tab-rules'), /^Rules/);
  assert.equal(await p.$('#enabled').getAttribute('aria-label'), 'Enable notifications');
  assert.equal(await p.text('#summary'), 'On · Apprise');
  assert.equal(await p.text('#last'), 'No records yet');
  await p.expectText('#overview-sample-title', /Needs attention/);

  await p.restart();
  await p.ready();
  assert.equal(await p.lang(), 'en');
  assert.equal(await p.$('#language').inputValue(), 'en');
  assert.equal(await p.text('#overview-condition'), 'Always send');

  await p.use('zh-CN');
  await eventually(async () => assert.deepEqual(await p.content(), before));
  assert.equal(await p.lang(), 'zh-CN');
});

const allItems = (value) => Object.fromEntries(
  ['created', 'choice', 'reply', 'assigned', 'done', 'canceled', 'snooze', 'usage'].map((field) => [field, value]));
const SCENES = {
  默认设置: {},
  '静音、自定义样式和自定义 JSON': {
    target: normalizeTarget({
      preset: 'custom', url: 'https://notify.example.test/hook', headers: '{}', template: '{"text":"{{title}}"}',
    }),
    saved: {
      content: { ...SUMMARY, mode: 'excerpt', timeZone: 'local' },
      style: { ...DEFAULT_STYLE, preset: 'custom', title: 'Mine {{status}}', body: '{{workspace}} fixed', device: 'Desk' },
      muteBotReplies: true, muteBotWorkers: true, muteBotAttention: true,
      quickControl: { enabled: true, muteUntil: Date.now() + 3_600_000 },
    },
  },
  '未配置服务的 Linux，策略需要计时': {
    target: null, platform: 'linux', idle: { orca: 'wayland', system: 'ok' },
    saved: { policy: { ...ALWAYS, mode: 'orca', waitForIdle: false } },
  },
  '规则全部开启': {
    saved: { rules: {
      preset: 'problems',
      quiet: { enabled: true, start: '22:00', end: '08:00', days: [1, 2, 3] },
      workspaces: { mode: 'include', items: ['Alpha'] }, agents: { mode: 'exclude', items: ['claude'] },
    } },
  },
  '规则无法读取': { saved: { rules: { preset: 'broken' } } },
  '事项通知全部开启并定时查询': { items: {
    itemSettings: { ...allItems(true), poll: true, interval: 90 },
    itemAvailable: true, itemState: 'polling',
  } },
  '事项通知受规则预设限制': {
    saved: { rules: {
      preset: 'attention', quiet: { enabled: false, start: '22:00', end: '08:00', days: [1] },
      workspaces: { mode: 'off', items: [] }, agents: { mode: 'off', items: [] },
    } },
    items: {
      itemSettings: { ...allItems(false), created: true, canceled: true, snooze: true, poll: false, interval: 120 },
      itemAvailable: true, itemState: 'events',
    },
  },
  '事项通知查询失败，只有旧字段': { items: {
    itemSettings: { created: false, choice: true, reply: false, poll: false, interval: 120 },
    itemAvailable: true, itemState: 'error',
  } },
  '不支持事项通知的平台': { items: {
    itemSettings: { ...allItems(false), poll: false, interval: 120 },
    itemAvailable: false, itemState: 'off',
  } },
};
for (const [name, options] of Object.entries(SCENES)) {
  panelTest(`英文界面没有遗漏的中文：${name}`, options, async (p) => {
    await p.ready();
    await p.use('en');
    await p.$('#diag > summary').click();
    await p.expectText('#diag-pending', '0');
    for (const page of [...PAGES, ...Object.keys(VIEWS)]) {
      await p.open(page);
      await eventually(async () => assert.deepEqual(await p.chinese(), [], page));
    }
    // 草稿状态下才出现的说明，含外发核对。
    await p.open('service');
    for (const preset of ['feishu', 'discord', 'slack', 'wecom', 'custom', 'apprise']) {
      await p.$('#preset').selectOption(preset);
      await p.$('#url').fill('https://draft.example.test/');
      assert.equal(await p.$('#review').isVisible(), true);
      assert.deepEqual(await p.chinese(), [], preset);
    }
    await p.open('style');
    // 自定义样式显示用户保存的模板原文，不在此检查。
    for (const preset of ['status', 'session', 'compact', 'detail']) {
      await p.$('#style-preset').selectOption(preset);
      await eventually(async () => assert.deepEqual(await p.chinese(), [], preset));
    }
  });
}

panelTest('别处切换语言时保留草稿、焦点、选区、展开状态和校验结果', {}, async (p) => {
  await p.ready();
  await p.open('service');
  await p.$('#url').fill('https://draft.example.test/');
  await p.$('#tag').fill('手机');
  await p.open('policy');
  await p.$('#policy-mode input[value="orca"]').check();
  await p.$('#policy-orca').fill('17');
  await p.open('style');
  await p.$('[aria-controls="style-help"]').click();
  await p.$('#style-preset').selectOption('custom');
  await p.$('#style-title').fill('我的标题 {{status}}');
  await p.$('#style-body').fill('会话：{{session}}\n固定文字');
  await p.$('#style-device').fill('家里/公司');
  await p.$('#style-save').click();
  await p.expectText('#style-result', '本机别名限 24 字，仅支持文字、数字、空格、短横线和下划线。');
  await p.$('#style-device').evaluate((node) => node.setSelectionRange(1, 3));
  const state = () => p.page.evaluate(() => ({
    focus: document.activeElement.id,
    range: [document.activeElement.selectionStart, document.activeElement.selectionEnd],
    invalid: document.getElementById('style-device').getAttribute('aria-invalid'),
    help: document.getElementById('style-help').hidden,
    tone: document.getElementById('style-result').dataset.tone,
    values: ['url', 'tag', 'policy-orca', 'style-preset', 'style-title', 'style-body', 'style-device']
      .map((id) => document.getElementById(id).value),
  }));
  const before = await state();
  assert.equal(before.focus, 'style-device');
  assert.deepEqual(before.range, [1, 3]);

  for (const [language, result, title] of [
    ['en', /^Device alias is limited to 24 characters/, 'Notification style'],
    ['zh-CN', /^本机别名限 24 字/, '通知样式'],
  ]) {
    await p.handle('notify.language', { language });
    await p.expectText('#style-heading', title);
    await p.expectText('#style-result', result);
    assert.deepEqual(await state(), before);
  }
  assert.equal(p.stored.has('style'), false);
  await p.open('overview');
  await p.expectText('#overview-drafts', '规则、消息、服务页有未保存的修改。');
  await p.use('en');
  assert.equal(await p.text('#overview-drafts'), 'Unsaved changes in: Rules, Message, Service.');
});

panelTest('英文的保存、校验、预览和测试通知，切换后清除旧语言的错误', { status: 401 }, async (p) => {
  await p.ready();
  await p.use('en');
  await p.open('policy');
  await p.$('#policy-mode input[value="orca"]').check();
  await p.$('#policy-orca').fill('0');
  await p.$('#policy-save').click();
  await p.expectText('#policy-result', 'Enter a whole number of minutes from 1 to 120.');
  await p.$('#policy-orca').fill('4');
  await p.$('#policy-save').click();
  await p.expectText('#policy-result', 'Policy saved.');
  await p.open('rules');
  assert.equal(await p.text('#policy-entry'), 'Orca idle for 4 min, then send');

  await p.open('service');
  await p.$('#preview').click();
  await p.expectText('#preview-result', 'Preview ready.');
  assert.match(await p.text('#preview-body'), /Turn ended \| Order export/);
  assert.doesNotMatch(await p.text('#preview-body'), HAN);
  await p.$('#test-send').click();
  await p.expectText('#test-result', 'Authentication failed (HTTP 401). Check the request headers.');
  assert.match(p.sent[0].title, /^【Simulated test】/);
  assert.equal(p.sent[0].tag, 'mobile');

  await p.handle('notify.language', { language: 'zh-CN' });
  await p.expectText('#target-title', '消息服务');
  assert.equal(await p.text('#test-result'), '');
  assert.equal(await p.$('#preview-body').isVisible(), false);
  await p.handle('notify.language', { language: 'en' });
  await p.expectText('#target-title', 'Message service');
  await p.$('#url').fill('http://plain.example.test/');
  await p.$('#save').click();
  await p.expectText('#target-result', 'Only HTTPS addresses are supported.');
  await p.handle('notify.language', { language: 'zh-CN' });
  await p.expectText('#target-result', '只支持 HTTPS 地址。');
  assert.equal(await p.$('#url').inputValue(), 'http://plain.example.test/');
});

panelTest('英文的事项通知说明、间隔校验和保存结果，切换语言保留间隔草稿', { items: {
  itemSettings: { ...allItems(false), choice: true, poll: true, interval: 90 },
  itemAvailable: true, itemState: 'polling',
} }, async (p) => {
  await p.ready();
  await p.use('en');
  await p.open('bot');
  assert.equal(await p.text('#items-entry'), 'choices · every 90 s');
  await p.open('items');
  assert.deepEqual(await p.$('#view-items .group h3').allTextContents(), ['Needs my action', 'Item progress', 'Problems']);
  assert.deepEqual(await p.$('#view-items .group .row > span').allTextContents(), [
    'Choice needed', 'Text reply needed', 'Handed to me', 'Remind again when a snooze ends',
    'Item created', 'Item done', 'Item canceled', 'Paused by a usage limit',
  ]);
  assert.equal(await p.text('#item-snooze-effect'), 'Reminds you once if it still needs you after the snooze ends.');
  assert.equal(await p.text('#item-state'), 'Checks after session updates and every 90 seconds.');
  await p.$('#item-timing > summary').click();
  await p.$('#item-interval').fill('10');
  await p.$('#item-interval-save').click();
  await p.expectText('#item-interval-result', 'Enter a whole number of seconds from 30 to 3600.');
  await p.handle('notify.language', { language: 'zh-CN' });
  await p.expectText('#item-interval-result', '请填写 30 到 3600 的整数秒。');
  assert.equal(await p.$('#item-interval').inputValue(), '10');
  assert.equal(await p.text('#item-state'), '会话更新时查询，并每 90 秒查询一次。');
});

panelTest('测试通知成功的说明随语言更新，不翻译主机名', {}, async (p) => {
  await p.ready();
  await p.open('service');
  await p.$('#test-send').click();
  await p.expectText('#test-result', /^notify\.example\.test 已接收请求，但不代表手机已收到/);
  await p.handle('notify.language', { language: 'en' });
  await p.expectText('#test-result', /^notify\.example\.test accepted the request\./);
  assert.equal(p.sent.length, 1);
});

panelTest('诊断记录、错误和复制的文本使用英文', {}, async (p) => {
  await p.ready();
  await p.use('en');
  p.finish();
  await p.expectText('#last', 'Sent (Completed)');
  await p.$('#diag > summary').click();
  await p.expectText('#diag-list', /Completed · Sent.*Accepted by the service/);
  assert.equal(await p.text('#diag-monitor'), 'Not needed');
  await p.$('#diag-copy').click();
  await p.expectText('#diag-text', /^Notify Bridge diagnostics\nVersion: [\d.]+\nPlatform: \w+\nNotifications: on\nPolicy: Always send\n/);
  assert.doesNotMatch(await p.text('#diag-text'), HAN);

  p.hooks['notify.diagnostics'] = () => { throw new Error('secret-detail'); };
  await p.expectText('#diag-status', /^Diagnostics are unavailable for now/);
  await p.handle('notify.language', { language: 'zh-CN' });
  await p.expectText('#diag-status', /^暂时无法读取诊断信息/);
  assert.equal(await p.$('#diag-text').isVisible(), false);
  delete p.hooks['notify.diagnostics'];
  await p.expectText('#diag-list', /正常结束 · 已发送.*服务已接收/);
});

panelTest('英文界面复制内置样式得到英文模板，之后切换语言不改动草稿', {}, async (p) => {
  await p.ready();
  await p.use('en');
  await p.open('style');
  await p.$('#style-copy').click();
  const values = () => Promise.all(['#style-title', '#style-body'].map((id) => p.$(id).inputValue()));
  const copied = await values();
  assert.equal(copied[0], '{{icon}} {{status}} | {{session}} · {{code}}');
  assert.match(copied[1], /\nBeijing time \{\{time\}\}$/);
  assert.doesNotMatch(copied.join(''), HAN);
  await p.handle('notify.language', { language: 'zh-CN' });
  await p.expectText('#style-heading', '通知样式');
  assert.deepEqual(await values(), copied);
});

panelTest('保存失败时说明原因并回到原语言，可以重试', {}, async (p) => {
  await p.ready();
  p.hooks['notify.language'] = () => ({ ok: false, error: '请稍后重试' });
  await p.$('#language').selectOption('en');
  await p.expectText('#language-result', '请稍后重试');
  assert.equal(await p.$('#language').inputValue(), 'auto');
  p.hooks['notify.language'] = () => { throw new Error('secret-detail'); };
  await p.$('#language').selectOption('en');
  await p.expectText('#language-result', '语言未能确认保存，请重试。');
  assert.equal(await p.$('#language').inputValue(), 'auto');
  assert.equal(await p.lang(), 'zh-CN');
  assert.doesNotMatch(await p.text('#panel'), /secret-detail/);
  delete p.hooks['notify.language'];
  await p.use('en');
});

panelTest('旧 worker 没有语言设置时保持中文，选择不可用，其余功能正常', { legacy: true }, async (p) => {
  await p.ready();
  assert.equal(await p.$('#language').isDisabled(), true);
  assert.equal(await p.$('#language').inputValue(), 'zh-CN');
  assert.equal(await p.text('#summary'), '已开启 · Apprise');
  assert.equal(await p.$('#language option[value="auto"]').isDisabled(), true);
  assert.equal(p.calls.includes('notify.language') || p.calls.includes('notify.locale'), false);
});

panelTest('英文的不活跃检测说明覆盖全部原因，只推荐可用的替代策略', {
  platform: 'linux', saved: { language: 'en', policy: { ...ALWAYS, mode: 'orca' } },
}, async (p) => {
  await p.ready();
  for (const [code, reason] of Object.entries({
    platform: 'This system does not support idle detection',
    session: 'Could not confirm a local X11 or GNOME session',
    wayland: 'Idle time cannot be detected reliably in this Wayland session',
    host: 'Could not confirm where Orca is installed',
    tool: 'A system tool needed for detection is missing',
  })) {
    for (const system of [code, 'ok']) {
      Object.assign(p.support, { orca: code, system });
      await p.handle('notify.language', { language: 'en' }); // 推送一次快照
      await p.expectText('#overview-reason', `${reason}, so this policy sends nothing`);
      await p.expectText('#policy-hint', new RegExp(`you return\\. ${reason}, so this policy sends nothing\\.$`));
      await p.expectText('#platform-text', system === 'ok'
        ? /switch to “Send when the computer is idle” or “Always send”/ : /switch to “Always send”/);
      await eventually(async () => assert.deepEqual(await p.chinese(), [], code));
    }
  }
  await p.handle('notify.language', { language: 'zh-CN' });
  await p.expectText('#overview-reason', '缺少检测所需的系统工具，此策略不会发送');
});

panelTest('英文的规则校验、选择和保存，切换语言保留草稿，不翻译工作区名称', {}, async (p) => {
  await p.ready();
  await p.use('en');
  await p.open('filters');
  await p.$('#quiet-enabled').click();
  await p.expectText('#quiet-hint', /^Every day, 22:00 to 08:00 the next day: nothing is sent\. .+ The day is /);
  await p.$('#quiet-day-0').uncheck();
  await p.expectText('#quiet-hint', /^Mon, Tue, Wed, Thu, Fri, Sat, 22:00/);
  await p.$('#workspaces-mode').selectOption('include');
  await p.$('#filters-save').click();
  await p.expectText('#filters-result', 'Enter at least one workspace.');

  await p.$('#workspaces-load').click();
  await p.expectText('#workspaces-result', 'Choose a workspace, then click “Add”.');
  assert.deepEqual(await p.$('#workspaces-options option').allTextContents(), ['取消', '同名 (id-2)', '同名 (id-3)']);
  await p.$('#workspaces-add').click();
  await p.$('#agents-mode').selectOption('exclude');
  await p.$('#agents-items').fill('claude');
  await p.handle('notify.language', { language: 'zh-CN' });
  await p.expectText('#filters-title', '免打扰与过滤');
  await p.expectText('#quiet-hint', /^周一、周二、周三、周四、周五、周六 22:00 至次日 08:00 不发送/);
  assert.equal(await p.$('#workspaces-items').inputValue(), '取消');
  assert.equal(await p.$('#agents-items').inputValue(), 'claude');
  assert.equal(p.stored.has('rules'), false);

  await p.handle('notify.language', { language: 'en' });
  await p.expectText('#filters-title', 'Quiet hours and filters');
  p.hooks['notify.rules'] = () => ({ ok: false, error: 'Could not save the notification rules' });
  await p.$('#filters-save').click();
  await p.expectText('#filters-result', 'Could not save the notification rules');
  delete p.hooks['notify.rules'];
  await p.$('#filters-save').click();
  await p.expectText('#filters-result', 'Rules saved.');
  assert.deepEqual(p.stored.get('rules').workspaces, { mode: 'include', items: ['取消'] });
  assert.equal(await p.text('#filters-entry'), 'Quiet hours 22:00 to 08:00 the next day · Only 1 workspace(s) · Except 1 Agent(s)');
});

panelTest('英文的重发与自动重试，按钮“取消”与同名通知类型译法不同', { status: 500 }, async (p) => {
  await p.ready();
  await p.use('en');
  p.finish();
  await p.expectText('#resend-info', /^Completed · Server error \(HTTP 5xx\) · Can be resent until /);
  await p.expectText('#last', 'Send failed (Completed): The service returned HTTP 500');
  await p.$('#resend-open').click();
  assert.equal(await p.text('#resend-cancel'), 'Cancel');
  assert.equal(await p.text('[data-toggle="cancelled"]'), 'Canceled');
  await eventually(async () => assert.deepEqual(await p.chinese(), []));
  await p.$('#resend-accept').click();
  await p.expectText('#message', 'Not resent: The service returned HTTP 500.');
  assert.equal(p.sent.length, 2);
  assert.deepEqual(p.sent[1], p.sent[0]);

  await p.handle('notify.language', { language: 'zh-CN' });
  await p.expectText('#resend-info', /^正常结束 · 服务端错误（HTTP 5xx） · .+前可重新发送$/); // 切换语言不清除可重发的失败
  assert.equal(await p.text('#message'), '');
  assert.equal(await p.text('#resend-cancel'), '取消');
  await p.use('en');

  await p.open('service');
  await p.$('#auto-retry').click();
  assert.match(await p.text('#auto-retry-confirm-text'), /uses the Idempotency-Key header to drop duplicates/);
  assert.equal(await p.text('#auto-retry-cancel'), 'Cancel');
  await eventually(async () => assert.deepEqual(await p.chinese(), []));
  await p.$('#auto-retry-accept').click();
  await p.expectText('#auto-retry-result', 'Automatic retry is on.');
  await p.handle('notify.language', { language: 'zh-CN' });
  await p.expectText('#auto-retry-result', '已开启自动重试。');
  assert.equal(await p.$('#auto-retry').isChecked(), true);
});

panelTest('英文的偏好预览，切换语言后须重新预览并保留粘贴的文本', {}, async (p) => {
  await p.ready();
  await p.use('en');
  await p.$('#prefs > summary').click();
  await p.$('#prefs-export').click();
  await eventually(async () => assert.equal(await p.$('#prefs-output').isVisible(), true));
  const data = JSON.parse(await p.text('#prefs-output'));
  data.types.cancelled = true;
  data.policy.orcaMinutes = 12;
  const value = JSON.stringify(data);
  const changes = () => p.$('#prefs-changes li').allTextContents();
  await p.$('#prefs-text').fill('{');
  await p.$('#prefs-check').click();
  await p.expectText('#prefs-result', 'This is not valid JSON. Paste the complete export.');
  await p.$('#prefs-text').fill(value);
  await p.$('#prefs-check').click();
  await eventually(async () => assert.deepEqual(await changes(), ['Canceled: Off → On', 'Orca idle time: 3 min → 12 min']));
  assert.equal(await p.text('#prefs-notes'), 'Notifications are on, so the new settings apply as soon as you confirm.');
  assert.equal(await p.text('#prefs-cancel'), 'Cancel');
  await eventually(async () => assert.deepEqual(await p.chinese(), []));
  await eventually(async () => assert.equal(await p.focused(), 'prefs-cancel'));

  await p.handle('notify.language', { language: 'zh-CN' });
  await p.expectText('#prefs-result', '语言已更改，请重新预览。');
  assert.equal(await p.$('#prefs-preview').isVisible(), false);
  assert.equal(await p.focused(), 'prefs-text');
  assert.equal(await p.$('#prefs-text').inputValue(), value);
  assert.deepEqual(p.stored.get('config'), CONFIG);
  await p.$('#prefs-check').click();
  await eventually(async () => assert.deepEqual(await changes(), ['取消：关 → 开', 'Orca 不活跃时长：3 分钟 → 12 分钟']));
  await p.$('#prefs-apply').click();
  await p.expectText('#prefs-result', '偏好已导入，总开关和消息服务未改变。');
  assert.equal(p.stored.get('config').cancelled, true);
});

panelTest('保存服务失败的说明随语言更新，地址草稿保留', {}, async (p) => {
  await p.ready();
  await p.use('en');
  await p.open('service');
  const url = 'https://hooks.slack.com/services/T1/B1/key';
  await p.$('#preset').selectOption('discord');
  assert.match(await p.text('#preset-help'), /webhooks\/ID\/TOKEN\. Sends only the title and body, up to 2000 characters/);
  await p.$('#url').fill(url);
  await p.$('#save').click();
  await p.expectText('#target-result', /^This is not a Discord Webhook address\. The format is https:\/\/discord\.com\/api\/webhooks\/ID\/TOKEN,/);
  await p.handle('notify.language', { language: 'zh-CN' });
  await p.expectText('#target-result', /^地址不是 Discord Webhook。格式为 https:\/\/discord\.com\/api\/webhooks\/编号\/令牌，/);
  assert.equal(await p.$('#url').inputValue(), url);
  assert.equal(await p.$('#preset').inputValue(), 'discord');
});

for (const width of [240, 320, 360]) {
  panelTest(`${width}px 下英文各页全部展开时无横向溢出`, {
    width, saved: { language: 'en', content: SUMMARY },
  }, async (p) => {
    await p.ready();
    await p.open('policy');
    await p.$('#policy-mode input[value="orca"]').check();
    await p.open('filters');
    await p.$('#quiet-enabled').click();
    await p.$('#workspaces-mode').selectOption('include');
    await p.$('#agents-mode').selectOption('exclude');
    await p.$('#workspaces-load').click();
    await p.expectText('#workspaces-result', /^Choose a workspace/);
    await p.open('style');
    await p.$('#style-preset').selectOption('custom');
    await p.$('#style-device').fill('Desk');
    await p.open('service');
    await p.$('#preset').selectOption('custom');
    await p.$('#url').fill(`https://${'long-name'.repeat(6)}.example.test/path`);
    await p.$('#clear').click();
    await p.page.evaluate(() => {
      for (const node of document.querySelectorAll('details')) node.open = true;
      for (const node of document.querySelectorAll('[data-help]')) node.click();
    });
    for (const name of [...PAGES, ...Object.keys(VIEWS)]) {
      await p.open(name);
      const wide = await p.page.evaluate(() => {
        const found = [...document.querySelectorAll('body *')].filter((node) => {
          if (node.closest('svg')) return false;
          const box = node.getBoundingClientRect();
          return box.width > 0 && (box.right > innerWidth + 1 || box.left < -1);
        }).map((node) => node.id || node.className || node.tagName);
        // 标签文字不能超出自己的按钮。
        for (const tab of document.querySelectorAll('[role="tab"]')) {
          const range = document.createRange();
          range.selectNode(tab.firstChild);
          const label = range.getBoundingClientRect();
          const box = tab.getBoundingClientRect();
          if (label.left < box.left - 1 || label.right > box.right + 1) found.push(tab.id);
        }
        if (document.documentElement.scrollWidth > innerWidth) found.push('document');
        return found;
      });
      assert.deepEqual(wide, [], name);
    }
  });
}
