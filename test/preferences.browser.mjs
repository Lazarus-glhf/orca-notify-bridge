// 概览「导出与导入偏好」的真实浏览器测试，连接真正的 worker，全部请求都被拦截。
// 运行方式与 panel.browser.mjs 相同，未设置 PLAYWRIGHT_CORE 和 CHROME_BIN 时跳过。
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { after, test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';

import { DEFAULT_CONTENT } from '../src/content.mjs';
import { exportPreferences } from '../src/preferences.mjs';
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
const TARGET = normalizeTarget({
  preset: 'apprise', url: 'https://notify.example.test/hidden-path?key=hidden-key',
  headers: JSON.stringify({ Authorization: 'Basic aGlkZGVu' }),
});
const CONFIG = {
  enabled: true, attention: true, success: true, failure: true, cancelled: false, neutral: false,
};
const POLICY = { mode: 'always', orcaMinutes: 3, systemMinutes: 5, waitForIdle: true };
const STYLE = { ...DEFAULT_STYLE, title: '机密模板 {{status}}', device: '机密别名' };
const SAVED = { config: CONFIG, policy: POLICY, style: STYLE, content: DEFAULT_CONTENT };
const NEXT = {
  ...SAVED,
  config: { ...CONFIG, cancelled: true },
  policy: { ...POLICY, orcaMinutes: 12 },
  style: { ...STYLE, preset: 'compact' },
  content: { ...DEFAULT_CONTENT, maxChars: 500 },
};
const TEXT = exportPreferences(NEXT);
const PRIVATE = /hidden|notify\.example|机密|Authorization|磁盘/;

let browser;
after(() => browser?.close());

async function eventually(check, timeout = 5000) {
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

async function openPanel({ width = 360, clipboard = '', hooks = {} }) {
  browser ??= await createRequire(import.meta.url)(PLAYWRIGHT_CORE)
    .chromium.launch({ executablePath: CHROME_BIN });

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
  // orcaLanguage 模拟 Orca 为中文界面。
  const storage = area(new Map(Object.entries({ ...SAVED, orcaLanguage: 'zh-CN' })));
  let post = () => {};
  const create = () => createWorker({
    events: { on: register },
    commands: { register },
    panels: { handle: register, post: (name, value) => post(value) },
    storage,
    secrets: area(new Map([['target', JSON.stringify(TARGET)]])),
    host: { call: async () => undefined },
  }, {
    bridge: {
      available: false, inspect: async () => 'unsupported', verify: async () => 'unsupported',
      start: async () => {}, check: async () => {}, running: () => false, stop() {},
    },
    startMonitor: () => () => {},
    readReply: async () => '',
    readPrompt: async () => null,
    readBotWorker: async () => 'other',
    fetch: async () => { throw new Error('测试不应联网'); },
  });
  let worker = create();
  await worker.start();

  const problems = [];
  const calls = [];
  const context = await browser.newContext({ viewport: { width, height: 720 }, reducedMotion: 'reduce' });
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
  await page.exposeFunction('testRequest', async (method, params) => {
    if (method === 'notify.preferences') calls.push(params);
    await hooks[method]?.(params);
    return handlers.get(method)(params);
  });
  await page.addInitScript((mode) => {
    window.orca = {
      plugin: {
        request: (method, params) => window.testRequest(method, params),
        on: (name, handler) => { if (name === 'notify.changed') window.testPush = handler; },
      },
    };
    if (!mode) return;
    // 测试页面不是安全上下文，这里模拟宿主允许或拒绝剪贴板，不触碰系统剪贴板。
    Object.defineProperty(window, 'isSecureContext', { value: true });
    Object.defineProperty(navigator, 'clipboard', { value: {
      writeText: async (value) => {
        if (mode === 'deny') throw new DOMException('denied', 'NotAllowedError');
        window.testCopied = value;
      },
    } });
  }, clipboard);
  post = (value) => {
    page.evaluate((next) => window.testPush?.(next), structuredClone(value)).catch(() => {});
  };
  await page.goto(`${ORIGIN}/index.html`);

  const $ = (selector) => page.locator(selector);
  const text = async (selector) => (await $(selector).textContent()).trim();
  const ready = () => eventually(async () => assert.equal(await $('#enabled').isEnabled(), true));
  return {
    page, calls, hooks, problems, storage, $, text, ready,
    handle: (method, params) => handlers.get(method)(params),
    current: async () => {
      const value = await handlers.get('notify.snapshot')();
      return Object.fromEntries(Object.keys(SAVED).map((key) => [key, value[key]]));
    },
    expectText: (selector, expected) => eventually(async () => {
      const actual = await text(selector);
      if (expected instanceof RegExp) assert.match(actual, expected);
      else assert.equal(actual, expected);
    }),
    expectVisible: (selector, expected) => eventually(async () => (
      assert.equal(await $(selector).isVisible(), expected, selector))),
    focused: (id) => eventually(async () => (
      assert.equal(await page.evaluate(() => document.activeElement?.id), id))),
    expand: async () => {
      await ready();
      await $('#prefs > summary').click();
    },
    /** 粘贴文本并预览。 */
    check: async (value) => {
      await $('#prefs-text').fill(value);
      await $('#prefs-check').click();
    },
    restart: async () => {
      worker.stop();
      worker = create();
      await worker.start();
    },
    close: async () => {
      post = () => {};
      worker.stop();
      await context.close();
    },
  };
}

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

panelTest('默认收起；剪贴板可用时导出直接复制，文本不含私人内容', { clipboard: 'allow' }, async (p) => {
  await p.ready();
  assert.equal(await p.$('#prefs-export').isVisible(), false);
  await p.expand();
  await p.$('#prefs-export').click();
  await p.expectText('#prefs-export-result', '已复制偏好 JSON。');
  const copied = await p.page.evaluate(() => window.testCopied);
  assert.equal(copied, exportPreferences(SAVED));
  assert.equal(await p.$('#prefs-output').textContent(), copied);
  assert.doesNotMatch(copied, PRIVATE);
  assert.deepEqual(await p.current(), SAVED);
});

for (const clipboard of ['', 'deny']) {
  panelTest(`剪贴板${clipboard ? '被拒绝' : '不可用'}时选中完整 JSON，可手动复制再粘贴导入`, { clipboard }, async (p) => {
    await p.expand();
    await p.$('#prefs-export').click();
    await p.expectText('#prefs-export-result', /已选中偏好 JSON.*Ctrl\+C/);
    await p.focused('prefs-output');
    const selected = await p.page.evaluate(() => getSelection().toString());
    assert.deepEqual(JSON.parse(selected), JSON.parse(exportPreferences(SAVED)));
    await p.check(selected);
    await p.expectText('#prefs-result', '没有需要导入的更改。');
    assert.equal(await p.$('#prefs-preview').isVisible(), false);
  });
}

panelTest('预览列出差异，默认聚焦取消；取消不写入，确认后生效并清空文本，重启后保留', {}, async (p) => {
  await p.expand();
  await p.check(TEXT);
  await p.expectVisible('#prefs-preview', true);
  assert.deepEqual(await p.$('#prefs-changes li').allTextContents(), [
    '取消：关 → 开', 'Orca 不活跃时长：3 分钟 → 12 分钟',
    '样式预设：状态/待办优先 → 极简两行', '最多字数：300 字 → 500 字',
  ]);
  assert.match(await p.text('#prefs-notes'), /总开关已开启/);
  await p.focused('prefs-cancel');
  await p.page.keyboard.press('Enter');
  await p.expectVisible('#prefs-preview', false);
  await p.focused('prefs-check');
  assert.equal(await p.$('#prefs-text').inputValue(), TEXT);
  assert.deepEqual(await p.current(), SAVED);

  await p.$('#prefs-check').click();
  await p.expectVisible('#prefs-preview', true);
  await p.page.keyboard.press('Escape');
  await p.expectVisible('#prefs-preview', false);

  await p.$('#prefs-check').click();
  await p.expectVisible('#prefs-preview', true);
  await p.$('#prefs-apply').click();
  await p.expectText('#prefs-result', '偏好已导入，总开关和消息服务未改变。');
  await p.focused('prefs-result');
  assert.equal(await p.$('#prefs-text').inputValue(), '');
  assert.equal(await p.$('#prefs-preview').isVisible(), false);
  assert.equal(await p.text('#types-count'), '已开 4 / 5');
  assert.deepEqual(await p.current(), NEXT);
  // 确认只提交预览标识，不重复提交文本。
  assert.deepEqual(Object.keys(p.calls.at(-1)), ['action', 'token']);

  await p.restart();
  await p.page.reload();
  await p.ready();
  assert.deepEqual(await p.current(), NEXT);
});

panelTest('无效、未知和超长内容显示原因，保留文本，不显示预览也不写入', {}, async (p) => {
  await p.expand();
  const long = `${TEXT}${' '.repeat(5000)}`;
  for (const [value, expected] of [
    ['', '请先粘贴偏好 JSON。'],
    ['{"hidden":', /不是有效的 JSON/],
    ['{"hidden":1}', /不是 Notify Bridge 导出/],
    [TEXT.replace('"version": 1', '"version": 9'), /不支持.*版本/],
    [TEXT.replace('"types": {', '"types": {"enabled": true,'), /未知字段/],
    [TEXT.replace('"maxChars": 500', '"maxChars": 5000'), /无效的值/],
    [TEXT.replace('"maxChars": 500', '"maxChars": 60, "maxChars": 500'), /重复字段/],
    [long, /过长，最多 4096 个字符/],
  ]) {
    await p.check(value);
    await p.expectText('#prefs-result', expected);
    assert.equal(await p.$('#prefs-preview').isVisible(), false);
    assert.equal(await p.$('#prefs-text').inputValue(), value);
    assert.doesNotMatch(await p.text('#prefs-result'), PRIVATE);
  }
  assert.equal(p.calls.some(({ text }) => text === long), false); // 超长文本不提交
  assert.deepEqual(await p.current(), SAVED);
});

panelTest('修改文本、收起或离开概览都会撤下预览', {}, async (p) => {
  await p.expand();
  for (const leave of [
    async () => { await p.$('#prefs-text').press('End'); await p.$('#prefs-text').pressSequentially(' '); },
    async () => { await p.$('#prefs > summary').click(); await p.$('#prefs > summary').click(); },
    async () => { await p.$('#tab-rules').click(); await p.$('#tab-overview').click(); },
  ]) {
    await p.$('#prefs-text').fill(TEXT);
    await p.$('#prefs-check').click();
    await p.expectVisible('#prefs-preview', true);
    await leave();
    await p.expectVisible('#prefs-preview', false);
    assert.match(await p.$('#prefs-text').inputValue(), /preferences/);
  }

  // 检查期间离开，返回后也不会出现待确认的操作。
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  p.hooks['notify.preferences'] = () => gate;
  await p.$('#prefs-check').click();
  await p.expectText('#prefs-result', '正在检查…');
  await p.$('#tab-rules').click();
  release();
  await eventually(async () => assert.equal(await p.$('[data-key="success"]').isEnabled(), true));
  await p.$('#tab-overview').click();
  assert.equal(await p.$('#prefs-preview').isVisible(), false);
  assert.deepEqual(await p.current(), SAVED);
});

panelTest('预览后设置在别处更改时拒绝导入，重新预览后可以继续', {}, async (p) => {
  await p.expand();
  await p.check(TEXT);
  await p.expectVisible('#prefs-preview', true);
  const changed = { ...POLICY, systemMinutes: 40 };
  await p.handle('notify.policy', { policy: changed });
  await p.$('#prefs-apply').click();
  await p.expectText('#prefs-result', /预览后有更改，请重新预览。$/);
  assert.equal(await p.$('#prefs-preview').isVisible(), false);
  assert.equal(await p.$('#prefs-text').inputValue(), TEXT);
  assert.deepEqual(await p.current(), { ...SAVED, policy: changed });

  await p.$('#prefs-check').click();
  await p.expectText('#prefs-changes', /系统不活跃时长：40 分钟 → 5 分钟/);
  await p.$('#prefs-apply').click();
  await p.expectText('#prefs-result', /偏好已导入/);
  assert.deepEqual(await p.current(), NEXT);
});

panelTest('导入保留各页草稿并提示冲突', {}, async (p) => {
  await p.ready();
  await p.$('#tab-rules').click();
  await p.$('#open-policy').click();
  await p.$('#policy-mode input[value="orca"]').check();
  await p.$('#policy-orca').fill('42');
  await p.$('#tab-message').click();
  await p.$('#open-style').click();
  await p.$('#style-device').fill('草稿别名');
  await p.$('#tab-service').click();
  await p.$('#url').fill('https://draft.example.test/');
  await p.$('#tab-overview').click();
  await p.expand();
  await p.check(TEXT);
  await p.expectText('#prefs-notes', /未保存的草稿会保留/);
  await p.$('#prefs-apply').click();
  await p.expectText('#prefs-result', /偏好已导入/);
  assert.deepEqual(await p.current(), NEXT);

  assert.equal(await p.$('#policy-orca').inputValue(), '42');
  assert.equal(await p.$('#style-device').inputValue(), '草稿别名');
  assert.equal(await p.$('#url').inputValue(), 'https://draft.example.test/');
  assert.match(await p.text('#overview-drafts'), /规则、消息、服务/);
  await p.$('#tab-rules').click();
  assert.equal(await p.$('#policy-stale-note').isVisible(), true);
  await p.$('#tab-message').click();
  assert.equal(await p.$('#style-stale-note').isVisible(), true);
});

panelTest('写入失败时显示已恢复，设置和文本不变，存储恢复后可重试', {}, async (p) => {
  await p.expand();
  await p.check(TEXT);
  await p.expectVisible('#prefs-preview', true);
  const { set } = p.storage;
  let count = 0;
  p.storage.set = async (key, value) => {
    count += 1;
    if (count === 3) throw new Error('磁盘错误 hidden');
    return set(key, value);
  };
  await p.$('#prefs-apply').click();
  await p.expectText('#prefs-result', '导入失败，已恢复原设置。');
  assert.deepEqual(await p.current(), SAVED);
  assert.equal(await p.$('#prefs-text').inputValue(), TEXT);

  p.storage.set = set;
  await p.$('#prefs-check').click();
  await p.expectVisible('#prefs-preview', true);
  await p.$('#prefs-apply').click();
  await p.expectText('#prefs-result', /偏好已导入/);
  assert.deepEqual(await p.current(), NEXT);
});

panelTest('接口不可用时给出固定提示，不显示底层错误，其他功能不受影响', {
  hooks: { 'notify.preferences': () => { throw new Error('hidden-detail'); } },
}, async (p) => {
  await p.expand();
  await p.$('#prefs-export').click();
  await p.expectText('#prefs-export-result', /导出失败/);
  await p.check(TEXT);
  await p.expectText('#prefs-result', /无法预览/);
  assert.doesNotMatch(await p.text('#panel'), /hidden-detail/);
  assert.equal(await p.$('#enabled').isEnabled(), true);
});

for (const width of [240, 360]) {
  panelTest(`${width}px 下导出文本和差异预览无横向溢出`, { width }, async (p) => {
    await p.expand();
    await p.$('#prefs-export').click();
    await p.expectVisible('#prefs-output', true);
    await p.check(TEXT);
    await p.expectVisible('#prefs-preview', true);
    const wide = await p.page.evaluate(() => [...document.querySelectorAll('#prefs, #prefs *')].filter((node) => {
      if (node.closest('svg')) return false;
      const box = node.getBoundingClientRect();
      return box.width > 0 && (box.right > innerWidth + 1 || box.left < -1);
    }).map((node) => node.id || node.className || node.tagName));
    assert.deepEqual(wide, []);
    assert.ok(await p.page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  });
}
