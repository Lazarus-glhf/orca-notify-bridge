// 手动重发与自动重试的真实浏览器测试，连接真正的 worker，全部请求都被拦截。
// 运行方式与 panel.browser.mjs 相同，未设置 PLAYWRIGHT_CORE 和 CHROME_BIN 时跳过。
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { after, test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';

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
const TARGET = { preset: 'apprise', url: 'https://notify.example.test/hidden-path?key=hidden-key' };
const OFFICIAL = { preset: 'feishu', url: 'https://open.feishu.cn/open-apis/bot/v2/hook/hidden-key' };
const CONFIG = {
  enabled: true, attention: true, success: true, failure: true, cancelled: false, neutral: false,
};
const PRIVATE = /hidden|机密|secret-/;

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

async function openPanel({ target = TARGET, width = 360, old = false } = {}) {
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
  const stored = new Map(Object.entries({
    config: CONFIG, policy: { mode: 'always', orcaMinutes: 3, systemMinutes: 3, waitForIdle: true },
    orcaLanguage: 'zh-CN', // 模拟 Orca 为中文界面
  }));
  const service = { requests: [], respond: async () => new Response('机密响应', { status: 500 }) };
  let post = () => {};
  const worker = createWorker({
    events: { on: register },
    commands: { register },
    panels: { handle: register, post: (name, value) => post(value) },
    storage: area(stored),
    secrets: area(new Map([['target', JSON.stringify(normalizeTarget(target))]])),
    host: { call: async () => undefined },
  }, {
    bridge: {
      available: false, inspect: async () => 'unsupported', verify: async () => 'unsupported',
      start: async () => {}, check: async () => {}, running: () => false, stop() {},
    },
    startMonitor: () => () => {},
    readReply: async () => '机密回复',
    readPrompt: async () => null,
    readBotWorker: async () => 'other',
    fetch: async (url, init) => {
      service.requests.push(init.body);
      return service.respond(url, init);
    },
  });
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
  // old 模拟没有 delivery 字段的旧 worker。
  const adapt = (value) => (old && value?.config ? { ...value, delivery: undefined } : value);
  await page.exposeFunction('testRequest', async (method, params) => {
    calls.push({ method, params });
    return adapt(await handlers.get(method)(params));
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
  let clock = Date.now();
  let session = 0;
  return {
    page, calls, problems, service, stored, $, text,
    toggle: () => handlers.get('toggle')(),
    deliveries: () => calls.filter(({ method }) => method === 'notify.delivery').map(({ params }) => params),
    /** 模拟一个新会话开始并正常结束。 */
    finish() {
      session += 1;
      for (const state of ['working', 'done']) {
        clock += 1000;
        handlers.get('agent.status.changed')({
          workspaceId: 'secret-workspace', paneKey: `secret-pane-${session}`, sessionId: `secret-${session}`,
          title: '机密标题', state, receivedAt: clock,
          mainAgent: { state, outcome: state === 'done' ? 'success' : undefined, stateStartedAt: clock },
        });
      }
    },
    focused: () => page.evaluate(() => document.activeElement?.id ?? ''),
    visible: (selector, expected) => eventually(async () => {
      assert.equal(await $(selector).isVisible(), expected, selector);
    }),
    expectText: (selector, expected) => eventually(async () => {
      const actual = await text(selector);
      if (expected instanceof RegExp) assert.match(actual, expected);
      else assert.equal(actual, expected);
    }),
    ready: () => eventually(async () => assert.equal(await $('#enabled').isEnabled(), true)),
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

panelTest('失败后提示重复风险，取消或 Esc 不发送，确认后只重发一次', {}, async (p) => {
  await p.ready();
  assert.equal(await p.$('#resend').isVisible(), false);
  p.finish();
  await p.visible('#resend', true);
  assert.match(await p.text('#resend-info'), /^正常结束 · 服务端错误（HTTP 5xx） · .+前可重新发送$/);
  assert.doesNotMatch(await p.text('#resend'), PRIVATE);

  await p.$('#resend-open').click();
  assert.match(await p.text('#resend-confirm-text'), /可能已收到.*重复通知/);
  assert.equal(await p.focused(), 'resend-cancel');
  await p.page.keyboard.press('Enter');
  await p.visible('#resend-confirm', false);
  assert.equal(await p.focused(), 'resend-open');
  await p.page.keyboard.press('Enter');
  await p.visible('#resend-confirm', true);
  await p.page.keyboard.press('Escape');
  await p.visible('#resend-confirm', false);
  assert.equal(p.service.requests.length, 1);
  assert.deepEqual(p.deliveries(), []);

  p.service.respond = async () => new Response(null, { status: 204 });
  await p.$('#resend-open').click();
  await p.$('#resend-accept').click();
  await p.expectText('#message', '服务已接收重新发送的通知。');
  await p.visible('#resend', false);
  await p.expectText('#last', '已发送（正常结束）：手动重发');
  assert.equal(p.service.requests.length, 2);
  assert.equal(p.service.requests[1], p.service.requests[0]);
  const [params, ...rest] = p.deliveries();
  assert.deepEqual(rest, []);
  assert.deepEqual(Object.keys(params), ['action', 'id', 'confirmed']);
});

panelTest('重发再次失败时说明固定原因，可再次确认', {}, async (p) => {
  await p.ready();
  p.finish();
  await p.visible('#resend', true);
  await p.$('#resend-open').click();
  await p.$('#resend-accept').click();
  await p.expectText('#message', '重新发送未成功：服务返回 HTTP 500。');
  await p.visible('#resend', true);
  assert.equal(await p.$('#resend-confirm').isVisible(), false);
  await eventually(async () => assert.equal(await p.$('#resend-open').isEnabled(), true));
  assert.equal(p.service.requests.length, 2);
  assert.doesNotMatch(await p.text('#panel'), /机密|secret-/);
});

panelTest('确认期间被新的失败取代须重新确认，关闭通知后入口消失', {}, async (p) => {
  await p.ready();
  p.finish();
  await p.visible('#resend', true);
  await p.$('#resend-open').click();
  p.finish();
  await p.visible('#resend-confirm', false);
  await p.visible('#resend', true);
  await p.$('#resend-open').click();
  await p.toggle();
  await p.visible('#resend', false);
  assert.equal(p.service.requests.length, 2);
  assert.deepEqual(p.deliveries(), []);
});

panelTest('自动重试默认关闭，确认接收端支持后才开启，可直接关闭', {}, async (p) => {
  await p.ready();
  await p.$('#tab-service').click();
  const toggle = p.$('#auto-retry');
  assert.equal(await toggle.isChecked(), false);
  assert.match(await p.text('#auto-retry-hint'), /默认关闭.*重试一次.*同一个幂等键/);

  await toggle.click();
  assert.match(await p.text('#auto-retry-confirm-text'), /Idempotency-Key.*重复通知/);
  assert.equal(await toggle.isChecked(), false);
  assert.equal(await p.focused(), 'auto-retry-cancel');
  await p.$('#auto-retry-cancel').click();
  assert.equal(await p.$('#auto-retry-confirm').isVisible(), false);
  assert.deepEqual(p.deliveries(), []);

  await toggle.click();
  await p.$('#auto-retry-accept').click();
  await p.expectText('#auto-retry-result', '已开启自动重试。');
  assert.equal(await toggle.isChecked(), true);
  assert.deepEqual(p.stored.get('delivery'), { retry: true });
  await p.page.reload();
  await p.ready();
  await p.$('#tab-service').click();
  assert.equal(await toggle.isChecked(), true);

  await toggle.click();
  await p.expectText('#auto-retry-result', '已关闭自动重试。');
  assert.equal(await toggle.isChecked(), false);
  assert.deepEqual(p.stored.get('delivery'), { retry: false });
  assert.deepEqual(p.deliveries().map(({ enabled, confirmed }) => [enabled, confirmed]),
    [[true, true], [false, undefined]]);
});

panelTest('官方机器人不能开启自动重试，业务失败显示固定原因', { target: OFFICIAL }, async (p) => {
  p.service.respond = async () => new Response('{"code":19024,"msg":"机密响应"}');
  await p.ready();
  p.finish();
  await p.expectText('#resend-info', /业务失败，未通过机器人安全设置/);
  await p.expectText('#last', '发送失败（正常结束）：业务失败：未通过机器人安全设置');
  await p.$('#tab-service').click();
  assert.equal(await p.$('#auto-retry').isDisabled(), true);
  assert.match(await p.text('#auto-retry-hint'), /不支持幂等键/);
  await p.$('#test-send').click();
  await p.expectText('#test-result', /^业务失败：未通过机器人安全设置，请检查/);
  assert.doesNotMatch(await p.text('#panel'), /机密|hidden/);
});

for (const [preset, url] of [
  ['discord', 'https://discord.com/api/webhooks/123/hidden-key'],
  ['slack', 'https://hooks.slack.com/services/T1/B1/hiddenkey'],
]) {
  panelTest(`${preset} 不能开启自动重试，测试只发送一次`, { target: { preset, url } }, async (p) => {
    await p.ready();
    await p.$('#tab-service').click();
    assert.equal(await p.$('#auto-retry').isDisabled(), true);
    assert.match(await p.text('#auto-retry-hint'), /不支持幂等键/);
    await p.$('#test-send').click();
    await p.expectText('#test-result', /^服务返回 HTTP 500/);
    assert.equal(p.service.requests.length, 1);
  });
}

panelTest('重发与偏好导入同时待确认时，Esc 只收起焦点所在的一处，导入后重发入口消失', {}, async (p) => {
  await p.ready();
  p.finish();
  await p.visible('#resend', true);
  await p.$('#prefs > summary').click();
  await p.$('#prefs-export').click();
  await p.visible('#prefs-output', true);
  const data = JSON.parse(await p.text('#prefs-output'));
  data.types.neutral = true;
  await p.$('#prefs-text').fill(JSON.stringify(data));
  await p.$('#prefs-check').click();
  await p.visible('#prefs-preview', true);

  await p.$('#resend-open').click();
  assert.equal(await p.focused(), 'resend-cancel');
  await p.page.keyboard.press('Escape');
  await p.visible('#resend-confirm', false);
  assert.equal(await p.$('#prefs-preview').isVisible(), true);

  await p.$('#prefs-apply').click();
  await p.expectText('#prefs-result', /偏好已导入/);
  await p.visible('#resend', false);
  assert.equal(p.service.requests.length, 1);
  assert.deepEqual(p.deliveries(), []);
});

panelTest('旧 worker 没有 delivery 字段时不显示相关控件，其他功能可用', { old: true }, async (p) => {
  await p.ready();
  p.finish();
  await p.expectText('#last', /发送失败/);
  assert.equal(await p.$('#resend').isVisible(), false);
  await p.$('#tab-service').click();
  assert.equal(await p.$('#auto-retry-section').isVisible(), false);
  assert.equal(await p.$('#test-send').isEnabled(), true);
});

for (const width of [240, 360]) {
  panelTest(`${width}px 下两处确认无横向溢出`, { width }, async (p) => {
    const fits = async () => {
      const wide = await p.page.evaluate(() => [...document.querySelectorAll('#resend, #resend *, '
        + '#auto-retry-section, #auto-retry-section *')].filter((node) => {
        const box = node.getBoundingClientRect();
        return box.width > 0 && (box.right > innerWidth + 1 || box.left < -1);
      }).map((node) => node.id || node.tagName));
      assert.deepEqual(wide, []);
      assert.ok(await p.page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    };
    await p.ready();
    p.finish();
    await p.visible('#resend', true);
    await p.$('#resend-open').click();
    await fits();
    await p.$('#tab-service').click();
    await p.$('#auto-retry').click();
    await p.visible('#auto-retry-confirm', true);
    await fits();
  });
}
