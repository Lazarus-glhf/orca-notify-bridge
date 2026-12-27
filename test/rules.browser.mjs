// 「规则 → 免打扰与过滤」的真实浏览器测试，连接真正的 worker，全部请求都被拦截。
// 运行方式与 panel.browser.mjs 相同，未设置 PLAYWRIGHT_CORE 和 CHROME_BIN 时跳过。
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { after, test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';

import { DEFAULT_RULES } from '../src/rules.mjs';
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
const TARGET = normalizeTarget({ preset: 'apprise', url: 'https://notify.example.test/x', headers: '{}' });
const CONFIG = {
  enabled: true, attention: true, success: true, failure: true, cancelled: false, neutral: false,
};
const ALWAYS = { mode: 'always', orcaMinutes: 3, systemMinutes: 3, waitForIdle: true };
const WORKSPACES = [
  { id: 'id-alpha', name: 'Alpha' }, { id: 'id-same-1', name: '同名' }, { id: 'id-same-2', name: '同名' },
];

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

async function openPanel({ rules, width = 360, height = 720, hooks = {}, omitRules = false } = {}) {
  browser ??= await createRequire(import.meta.url)(PLAYWRIGHT_CORE)
    .chromium.launch({ executablePath: CHROME_BIN });

  const stored = new Map(Object.entries({
    config: CONFIG, policy: ALWAYS, ...(rules && { rules }), orcaLanguage: 'zh-CN', // 模拟 Orca 为中文界面
  }));
  const secrets = new Map([['target', JSON.stringify(TARGET)]]);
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
  let post = () => {};
  const create = () => createWorker({
    events: { on: register },
    commands: { register },
    panels: { handle: register, post: (_, value) => post(value) },
    storage: area(stored),
    secrets: area(secrets),
    host: { call: async (name) => (name === 'workspace.list' ? { workspaces: WORKSPACES } : undefined) },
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
  const context = await browser.newContext({ viewport: { width, height }, reducedMotion: 'reduce' });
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
  const strip = ({ rules: _, ...rest }) => rest;
  const adapt = (value) => (omitRules && value?.config ? strip(value) : value);
  await page.exposeFunction('testRequest', async (method, params) => {
    calls.push({ method, params });
    const hooked = await hooks[method]?.(params);
    return adapt(hooked ?? await handlers.get(method)(params));
  });
  await page.addInitScript(() => {
    window.orca = {
      plugin: {
        request: (method, params) => window.testRequest(method, params),
        on: (name, handler) => { if (name === 'notify.changed') window.testPush = handler; },
      },
    };
  });
  post = (value) => {
    page.evaluate((next) => window.testPush?.(next), adapt(structuredClone(value))).catch(() => {});
  };
  await page.goto(`${ORIGIN}/index.html`);

  const $ = (selector) => page.locator(selector);
  const text = async (selector) => (await $(selector).textContent()).trim();
  const ready = () => eventually(async () => assert.equal(await $('#enabled').isEnabled(), true));
  return {
    page, hooks, problems, stored, $, text, ready,
    handle: (method, params) => handlers.get(method)(params),
    saves: () => calls.filter(({ method, params }) => method === 'notify.rules' && params.rules),
    open: async () => {
      await ready();
      await $('#tab-rules').click();
      await $('#open-filters').click();
    },
    save: async () => {
      await $('#filters-save').click();
    },
    restart: async () => {
      worker.stop();
      worker = create();
      await worker.start();
      await page.reload();
    },
    focused: () => page.evaluate(() => document.activeElement?.id ?? ''),
    expectText: (selector, expected) => eventually(async () => {
      const actual = await text(selector);
      if (expected instanceof RegExp) assert.match(actual, expected);
      else assert.equal(actual, expected);
    }),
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

panelTest('默认全部关闭，预设只改草稿，保存后生效并在重启后保留', {}, async (p) => {
  await p.open();
  assert.equal(await p.focused(), 'filters-title');
  assert.equal(await p.text('#filters-entry'), '未开启');
  assert.equal(await p.$('#quiet-fields').isVisible(), false);
  assert.equal(await p.$('#filters-save').isDisabled(), true);

  await p.$('#filters-preset').selectOption('problems');
  assert.equal(await p.$('#dirty-rules').isVisible(), true);
  await p.$('#filters-discard').click();
  assert.equal(await p.$('#filters-preset').inputValue(), 'all');
  assert.equal(await p.$('#dirty-rules').isVisible(), false);

  await p.$('#filters-preset').selectOption('problems');
  await p.$('#quiet-enabled').click();
  await p.$('#quiet-start').fill('23:15');
  await p.$('#quiet-end').fill('07:30');
  await p.$('#quiet-day-0').uncheck();
  await p.$('#quiet-day-6').uncheck();
  await p.expectText('#quiet-hint', /^周一、周二、周三、周四、周五 23:15 至次日 07:30 不发送.*本地时间.*不补发.*开始那天/);
  assert.equal(p.stored.has('rules'), false);
  assert.deepEqual(p.saves(), []);

  await p.save();
  await p.expectText('#filters-result', '规则已保存。');
  const expected = {
    ...DEFAULT_RULES, preset: 'problems',
    quiet: { enabled: true, start: '23:15', end: '07:30', days: [1, 2, 3, 4, 5] },
  };
  assert.deepEqual(p.stored.get('rules'), expected);
  assert.deepEqual(p.stored.get('config'), CONFIG); // 预设不改通知类型开关
  assert.deepEqual(p.saves()[0].params.baseRules, DEFAULT_RULES);
  assert.equal(await p.text('#filters-entry'), '仅失败和需要处理 · 免打扰 23:15 至次日 07:30');

  await p.restart();
  await p.open();
  assert.equal(await p.$('#quiet-start').inputValue(), '23:15');
  assert.equal(await p.$('#quiet-day-6').isChecked(), false);
  assert.equal(await p.$('#filters-save').isDisabled(), true);
  await p.$('#quiet-enabled').click();
  await p.$('#filters-preset').selectOption('all');
  await p.save();
  await p.expectText('#filters-entry', '未开启');
});

panelTest('无效输入标记并聚焦对应字段，不提交；关闭该项后不再阻止保存', {}, async (p) => {
  await p.open();
  const refused = async (field, message) => {
    await p.save();
    await p.expectText('#filters-result', message);
    assert.equal(await p.focused(), field);
    assert.equal(await p.$(`#${field}`).getAttribute('aria-invalid'), 'true');
    assert.equal(await p.$('#view-filters [aria-invalid]').count(), 1);
  };
  await p.$('#quiet-enabled').click();
  await p.$('#quiet-end').fill('22:00');
  await refused('quiet-end', /不能相同/);
  await p.$('#quiet-end').fill('');
  await refused('quiet-end', /请填写结束时间/);
  await p.$('#quiet-end').fill('08:00');
  for (let day = 0; day < 7; day += 1) await p.$(`#quiet-day-${day}`).uncheck();
  await refused('quiet-day-1', /至少选择一天/);
  await p.$('#quiet-enabled').click();

  await p.$('#workspaces-mode').selectOption('include');
  await refused('workspaces-items', '请至少填写一个工作区。');
  await p.$('#workspaces-items').fill('x'.repeat(513));
  await refused('workspaces-items', /过长或无效/);
  await p.$('#workspaces-mode').selectOption('off');
  await p.$('#agents-mode').selectOption('exclude');
  await refused('agents-items', '请至少填写一个Agent。');
  assert.deepEqual(p.saves(), []);
  await p.$('#agents-items').fill('claude');
  await p.save();
  await p.expectText('#filters-result', '规则已保存。');
  assert.deepEqual(p.stored.get('rules'), { ...DEFAULT_RULES, agents: { mode: 'exclude', items: ['claude'] } });
});

panelTest('可从 Orca 选择工作区，同名时改用 ID，也可手动填写和添加常用 Agent', {}, async (p) => {
  await p.open();
  await p.$('#workspaces-mode').selectOption('include');
  assert.match(await p.text('#workspaces-hint'), /查不到名称时不发送/);
  await p.$('#workspaces-load').click();
  await p.expectText('#workspaces-result', /点击“添加”/);
  assert.deepEqual(await p.$('#workspaces-options option').allTextContents(),
    ['Alpha', '同名（id-same-1）', '同名（id-same-2）']);
  await p.$('#workspaces-add').click();
  await p.$('#workspaces-options').selectOption('id-same-2');
  await p.$('#workspaces-add').click();
  await p.$('#workspaces-add').click();
  await p.expectText('#workspaces-result', '该工作区已在列表中。');
  assert.equal(await p.$('#workspaces-items').inputValue(), 'Alpha\nid-same-2');
  await p.$('#workspaces-items').fill('Alpha\n\n 手动填写 \nAlpha');

  await p.$('#agents-mode').selectOption('exclude');
  assert.match(await p.text('#agents-hint'), /查不到名称时照常发送/);
  await p.$('#agents-options').selectOption('codex');
  await p.$('#agents-add').click();
  await p.save();
  await p.expectText('#filters-result', '规则已保存。');
  assert.deepEqual(p.stored.get('rules'), {
    ...DEFAULT_RULES,
    workspaces: { mode: 'include', items: ['Alpha', '手动填写'] }, agents: { mode: 'exclude', items: ['codex'] },
  });
  assert.equal(await p.text('#filters-entry'), '只通知 2 个工作区 · 不通知 1 个 Agent');
  await p.$('#tab-overview').click();
  assert.equal(await p.text('#overview-reason'), '已启用免打扰与过滤规则');
});

panelTest('保存失败保留草稿，不显示底层错误，可以重试；读取工作区失败可手动填写', {}, async (p) => {
  await p.open();
  await p.$('#workspaces-mode').selectOption('exclude');
  p.hooks['notify.rules'] = () => { throw new Error('private-detail'); };
  await p.$('#workspaces-load').click();
  await p.expectText('#workspaces-result', /暂时无法读取工作区.*手动填写/);
  await p.$('#workspaces-items').fill('Beta');
  await p.save();
  await p.expectText('#filters-result', /未能确认保存/);
  assert.equal(await p.$('#workspaces-items').inputValue(), 'Beta');
  assert.equal(await p.$('#draft-filters').getAttribute('hidden'), null);
  p.hooks['notify.rules'] = () => ({ ok: false, error: '保存通知规则失败' });
  await p.save();
  await p.expectText('#filters-result', '保存通知规则失败');
  assert.equal((await p.page.content()).includes('private-detail'), false);
  delete p.hooks['notify.rules'];
  await p.save();
  await p.expectText('#filters-result', '规则已保存。');
});

panelTest('别处修改时保留草稿并拒绝覆盖，放弃后采用新值', {}, async (p) => {
  await p.open();
  await p.$('#filters-preset').selectOption('attention');
  await p.handle('notify.rules', { rules: { ...DEFAULT_RULES, preset: 'problems' } });
  await eventually(async () => assert.equal(await p.$('#filters-stale-note').isVisible(), true));
  assert.equal(await p.$('#filters-preset').inputValue(), 'attention');
  await p.save();
  await p.expectText('#filters-result', /已在别处更改/);
  assert.equal(p.stored.get('rules').preset, 'problems');
  await p.$('#filters-discard').click();
  assert.equal(await p.$('#filters-preset').inputValue(), 'problems');
});

panelTest('已保存的规则损坏时说明已暂停，不修改也能重新保存恢复', { rules: { preset: 'broken' } }, async (p) => {
  await p.ready();
  await p.expectText('#overview-reason', /规则读取失败，已暂停发送/);
  await p.open();
  assert.equal(await p.$('#filters-damaged').isVisible(), true);
  assert.equal(await p.text('#filters-entry'), '读取失败，已暂停发送');
  await p.save();
  await p.expectText('#filters-result', '规则已保存。');
  assert.equal(await p.$('#filters-damaged').isVisible(), false);
  assert.deepEqual(p.stored.get('rules'), DEFAULT_RULES);
});

panelTest('概览和 Bot 页说明免打扰与预设的实际影响', {}, async (p) => {
  await p.ready();
  const clock = (time) => {
    const date = new Date(time);
    return [date.getHours(), date.getMinutes()].map((value) => String(value).padStart(2, '0')).join(':');
  };
  const now = Date.now();
  const quiet = { ...DEFAULT_RULES.quiet, enabled: true, start: clock(now - 3_600_000), end: clock(now + 3_600_000) };
  await p.handle('notify.rules', { rules: { ...DEFAULT_RULES, quiet } });
  await p.expectText('#overview-reason', /免打扰时段.*暂不发送/);
  await p.handle('notify.rules', { rules: { ...DEFAULT_RULES, preset: 'attention' } });
  await p.expectText('#effect-reply', '规则预设不含“正常结束”，不通知。');
  await p.expectText('#effect-worker', '规则预设不含已开启的结束类通知，不通知。');
  await p.handle('notify.configure', { config: { ...CONFIG, attention: false } });
  await p.expectText('#overview-reason', /仅需要处理.*类型未开启，不会发送/);
});

panelTest('旧 worker 没有规则时只停用该页，其他设置可用', { omitRules: true }, async (p) => {
  await p.open();
  assert.equal(await p.text('#filters-entry'), '当前版本不支持');
  assert.equal(await p.$('#filters-unsupported').isVisible(), true);
  assert.equal(await p.$('#filters-preset').isDisabled(), true);
  assert.equal(await p.$('#filters-save').isDisabled(), true);
  assert.equal(await p.$('#dirty-rules').isVisible(), false);
  assert.equal(await p.$('#enabled').isEnabled(), true);
});

for (const width of [240, 320, 360]) {
  panelTest(`${width}px 展开全部规则时无横向溢出，可用键盘操作，焦点不被遮挡`, { width, height: 480 }, async (p) => {
    await p.open();
    await p.$('#quiet-enabled').focus();
    await p.page.keyboard.press('Space');
    assert.equal(await p.$('#quiet-fields').isVisible(), true);
    await p.$('#workspaces-mode').selectOption('include');
    await p.$('#workspaces-items').fill('很长的工作区名称'.repeat(12));
    await p.$('#workspaces-load').click();
    await eventually(async () => assert.equal(await p.$('#workspaces-picker').isVisible(), true));
    await p.$('#agents-mode').selectOption('include');
    await p.$('[aria-controls="filters-help"]').click();
    const result = await p.page.evaluate(() => {
      const label = (node) => node.id || node.className || node.tagName;
      const wide = [...document.querySelectorAll('#view-filters *')].filter((node) => {
        const box = node.getBoundingClientRect();
        return !node.closest('svg') && box.width > 0 && (box.right > innerWidth + 1 || box.left < -1);
      }).map(label);
      if (document.documentElement.scrollWidth > innerWidth) wide.push('document');
      const top = document.getElementById('top').getBoundingClientRect();
      const bar = document.querySelector('#view-filters .savebar');
      const nodes = [...document.querySelectorAll('#view-filters :is(button,input,select,textarea)')]
        .filter((node) => !node.matches(':disabled') && node.getClientRects().length);
      const hidden = (node) => {
        node.focus();
        const box = node.getBoundingClientRect();
        return box.top < top.bottom - 1
          || (!bar.contains(node) && box.bottom > bar.getBoundingClientRect().top + 1);
      };
      return { wide, covered: [...nodes.filter(hidden), ...nodes.reverse().filter(hidden)].map(label) };
    });
    assert.deepEqual(result, { wide: [], covered: [] });
  });
}
