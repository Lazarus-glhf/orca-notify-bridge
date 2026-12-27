// 原生服务预设与保存错误说明的真实浏览器测试，连接真正的 worker，全部请求都被拦截。
// 运行：PLAYWRIGHT_CORE=<playwright-core 绝对目录> CHROME_BIN=<浏览器路径> node --test test/services.browser.mjs
// 未设置环境变量时跳过。
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { after, test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';

import { createWorker } from '../src/worker.mjs';

const { PLAYWRIGHT_CORE, CHROME_BIN } = process.env;
const skip = PLAYWRIGHT_CORE && CHROME_BIN ? false : '需要 PLAYWRIGHT_CORE 和 CHROME_BIN';

const ORIGIN = 'http://panel.test';
const CSP = "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; "
  + "base-uri 'none'; form-action 'none'";
const FILES = {
  '/index.html': 'text/html', '/i18n.js': 'text/javascript', '/panel.js': 'text/javascript', '/panel.css': 'text/css',
};
const CONFIG = {
  enabled: false, attention: true, success: true, failure: true, cancelled: false, neutral: false,
};
const PRIVATE = /private/i;

let browser;
after(() => browser?.close());

async function eventually(check, timeout = 4000) {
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

async function openPanel({ width = 360 }) {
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
  let post = () => {};
  const orca = {
    events: { on: register },
    commands: { register },
    panels: { handle: register, post: (name, value) => post(value) },
    storage: area(new Map(Object.entries({
      config: CONFIG, policy: { mode: 'always', orcaMinutes: 3, systemMinutes: 5, waitForIdle: true },
      orcaLanguage: 'zh-CN', // 模拟 Orca 为中文界面
    }))),
    secrets: area(new Map()),
    host: { call: async () => undefined },
  };
  const requests = [];
  const create = () => createWorker(orca, {
    bridge: {
      available: false, inspect: async () => 'unsupported', verify: async () => 'unsupported',
      start: async () => {}, check: async () => {}, running: () => false, stop() {},
    },
    startMonitor: () => () => {},
    readReply: async () => '',
    readPrompt: async () => null,
    readBotWorker: async () => 'other',
    fetch: async (url, init) => {
      requests.push({ url, card: JSON.parse(init.body) });
      return new Response('private-response', { status: 200 });
    },
  });
  let worker = create();
  await worker.start();

  const problems = [];
  const hooks = {};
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
  await page.exposeFunction('testRequest', async (method, params) => (
    await hooks[method]?.(params) ?? handlers.get(method)(params)));
  await page.addInitScript(() => {
    window.orca = {
      plugin: {
        request: (method, params) => window.testRequest(method, params),
        on: (name, handler) => { if (name === 'notify.changed') window.testPush = handler; },
      },
    };
  });
  post = (value) => {
    page.evaluate((next) => window.testPush?.(next), structuredClone(value)).catch(() => {});
  };
  await page.goto(`${ORIGIN}/index.html`);

  const $ = (selector) => page.locator(selector);
  const text = async (selector) => (await $(selector).textContent()).trim();
  const ready = () => eventually(async () => assert.equal(await $('#enabled').isEnabled(), true));
  return {
    page, hooks, problems, requests, $, text, ready,
    snapshot: () => handlers.get('notify.snapshot')(),
    focused: () => page.evaluate(() => document.activeElement?.id ?? ''),
    expectText: (selector, expected) => eventually(async () => assert.match(await text(selector), expected)),
    restart: async () => {
      worker.stop();
      worker = create();
      await worker.start();
      await page.reload();
      await ready();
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
      await panel.ready();
      await panel.$('#tab-service').click();
      await run(panel);
      assert.deepEqual(panel.problems, []);
    } finally {
      await panel.close();
    }
  });
}

for (const { preset, url, help, read } of [
  {
    preset: 'discord', url: 'https://discord.com/api/webhooks/123/private-token',
    help: /discord\.com\/api\/webhooks\/.*2000 字符.*不会提及/, read: (card) => card.content,
  },
  {
    preset: 'slack', url: 'https://hooks.slack.com/services/T1/B1/privateToken',
    help: /hooks\.slack\.com\/services\/.*纯文本.*4000 字符/, read: (card) => card.text,
  },
  {
    preset: 'wecom', url: 'https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=private-key',
    help: /qyapi\.weixin\.qq\.com\/cgi-bin\/webhook\/send\?key=.*2048 字节/, read: (card) => card.text.content,
  },
]) {
  panelTest(`${preset}：说明、核对、预览、保存、测试和重启`, { width: 240 }, async (p) => {
    const { host } = new URL(url);
    assert.equal(await p.$('#preset-help').isVisible(), false);
    await p.$('#preset').selectOption(preset);
    assert.match(await p.text('#preset-help'), help);
    assert.match(await p.text('#headers-help'), /无需请求头/);
    assert.equal(await p.$('#tag-field').isVisible(), false);
    assert.equal(await p.$('#template-field').isVisible(), false);

    await p.$('#url').fill(url);
    assert.ok((await p.text('#review-target')).includes(host));
    assert.match(await p.text('#review-fields'), /状态、工作区、Agent/);
    assert.ok(await p.page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await p.$('#preview').click();
    await p.expectText('#preview-result', /预览已生成/);
    const preview = read(JSON.parse(await p.text('#preview-body')));
    assert.match(preview, /本轮已结束/);
    assert.equal(p.requests.length, 0);

    await p.$('#save').click();
    await p.expectText('#target-result', /目标已保存，总开关已关闭/);
    assert.equal(await p.$('#url').inputValue(), '');
    assert.equal((await p.snapshot()).config.enabled, false);
    assert.equal(p.requests.length, 0); // 保存不会发送

    await p.restart();
    await p.$('#tab-service').click();
    assert.equal(await p.$('#preset').inputValue(), preset);
    assert.ok((await p.text('#saved-target')).includes(host));
    await p.$('#test-send').click();
    await p.expectText('#test-result', /已接收请求/);
    assert.equal(p.requests.length, 1);
    assert.equal(p.requests[0].url, url);
    assert.match(read(p.requests[0].card), /^【模拟测试】/);
    assert.doesNotMatch(await p.page.content(), PRIVATE);
  });
}

panelTest('保存出错时说明具体原因并聚焦字段，草稿保留，修正后可保存', {}, async (p) => {
  const refused = async (field, expected) => {
    await p.$('#save').click();
    await p.expectText('#target-result', expected);
    await eventually(async () => assert.equal(await p.focused(), field));
    assert.equal(await p.$(`#${field}`).getAttribute('aria-invalid'), 'true');
    assert.equal(await p.$('#page-service [aria-invalid]').count(), 1);
    assert.equal((await p.snapshot()).configured, false);
    assert.doesNotMatch(await p.page.content(), PRIVATE);
  };
  const slack = 'https://hooks.slack.com/services/T1/B1/privateToken';
  await p.$('#preset').selectOption('discord');
  await p.$('#url').fill(slack);
  await refused('url', /不是 Discord Webhook.*discord\.com\/api\/webhooks/);
  assert.equal(await p.$('#url').inputValue(), slack);

  await p.$('#preset').selectOption('slack');
  assert.equal(await p.$('#url').inputValue(), ''); // 地址不跨格式沿用
  await p.$('#url').fill(slack);
  for (const [headers, expected] of [
    ['private', /须为 JSON 对象/],
    ['{"a b":"private"}', /名称无效/],
    ['{"X-Key":"private 中文"}', /值只能使用/],
    ['{"Host":"private"}', /不能自行设置/],
    ['{"X-Key":"private","x-key":"2"}', /名称重复/],
  ]) {
    await p.$('#headers').fill(headers);
    await refused('headers', expected);
  }

  await p.$('#preset').selectOption('custom');
  await p.$('#url').fill('https://notify.example.test/private');
  for (const [template, expected] of [
    ['{"a":private}', /不是有效的 JSON/],
    ['{"a":"{{private}}"}', /未知变量/],
    ['{"a":"{{ title }}"}', /变量格式有误/],
  ]) {
    await p.$('#template').fill(template);
    await refused('template', expected);
  }
  await p.$('#template').fill('{"a":"{{title}}"}');
  assert.equal(await p.text('#target-result'), '');
  await p.$('#save').click();
  await p.expectText('#target-result', /目标已保存/);
  assert.equal(p.requests.length, 0);
});

panelTest('未知代码、多余文字和底层异常只显示通用提示', {}, async (p) => {
  await p.$('#preset').selectOption('feishu');
  await p.$('#url').fill('https://notify.example.test/private');
  for (const respond of [
    () => ({ ok: false, code: 'private-code', error: 'private-detail' }),
    () => ({ ok: false, code: 'constructor', error: 'private-detail' }),
    () => { throw new Error('private-detail'); },
  ]) {
    p.hooks['notify.configure'] = respond;
    await p.$('#headers').fill('{}'); // 编辑会清空上次结果
    assert.equal(await p.text('#target-result'), '');
    await p.$('#save').click();
    await p.expectText('#target-result', /^目标未能确认保存，请检查地址、请求头和模板后重试。$/);
    await eventually(async () => assert.equal(await p.focused(), 'target-result'));
    assert.doesNotMatch(await p.page.content(), PRIVATE);
  }
  p.hooks['notify.configure'] = () => ({ ok: false, code: 'storage', error: 'private-detail' });
  await p.$('#headers').fill('');
  await p.$('#save').click();
  await p.expectText('#target-result', /本机存储写入失败/);
  assert.doesNotMatch(await p.page.content(), PRIVATE);
});
