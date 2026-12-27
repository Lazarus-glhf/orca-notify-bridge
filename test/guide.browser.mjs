// 使用引导的端到端浏览器测试，连接真正的 worker，全部请求都被拦截。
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
const URL_TEXT = 'https://notify.example.test/private-path';
const TARGET = normalizeTarget({ preset: 'apprise', url: URL_TEXT });
const CONFIG = {
  enabled: false, attention: true, success: true, failure: true, cancelled: false, neutral: false,
};
const ALWAYS = { mode: 'always', orcaMinutes: 3, systemMinutes: 5, waitForIdle: true };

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

async function openPanel({ target = null, policy = ALWAYS, saved = {}, width = 360 } = {}) {
  browser ??= await createRequire(import.meta.url)(PLAYWRIGHT_CORE)
    .chromium.launch({ executablePath: CHROME_BIN });

  const area = (map) => ({
    get: async (key) => map.get(key),
    set: async (key, value) => { map.set(key, structuredClone(value)); },
    delete: async (key) => { map.delete(key); },
  });
  // orcaLanguage 模拟 Orca 为中文界面。
  const stored = new Map(Object.entries({ config: CONFIG, policy, orcaLanguage: 'zh-CN', ...saved }));
  const handlers = new Map();
  const register = (name, handler) => {
    handlers.set(name, handler);
    return { dispose: () => handlers.delete(name) };
  };
  const service = { requests: [], status: 200 };
  let post = () => {};
  const worker = createWorker({
    events: { on: register },
    commands: { register },
    panels: { handle: register, post: (name, value) => post(value) },
    storage: area(stored),
    secrets: area(new Map(target ? [['target', JSON.stringify(target)]] : [])),
    host: { call: async () => undefined },
  }, {
    bridge: {
      available: false, inspect: async () => 'unsupported', verify: async () => 'unsupported',
      start: async () => {}, check: async () => {}, running: () => false, stop() {},
    },
    startMonitor: () => () => {},
    idleSupport: () => ({ orca: 'ok', system: 'ok' }),
    readReply: async () => '',
    readPrompt: async () => null,
    readBotWorker: async () => 'other',
    fetch: async (url, init) => {
      service.requests.push(JSON.parse(init.body));
      return new Response('{}', { status: service.status });
    },
  });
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
  let clock = Date.now();
  let session = 0;
  const p = {
    page, hooks, problems, service, stored, $, text,
    handle: (method, params) => handlers.get(method)(params),
    snapshot: () => handlers.get('notify.snapshot')(),
    finish() {
      session += 1;
      for (const [state, outcome] of [['working'], ['done', 'success']]) {
        clock += 1000;
        handlers.get('agent.status.changed')({
          workspaceId: 'w', paneKey: `p${session}`, sessionId: `s${session}`, state, receivedAt: clock,
          mainAgent: { state, outcome, stateStartedAt: clock },
        });
      }
    },
    /** 只用键盘操作按钮。 */
    press: (selector) => $(selector).press('Enter'),
    focused: (id) => eventually(async () => (
      assert.equal(await page.evaluate(() => document.activeElement?.id ?? ''), id))),
    visible: (selector, expected) => eventually(async () => (
      assert.equal(await $(selector).isVisible(), expected, selector))),
    expectText: (selector, expected) => eventually(async () => assert.match(await text(selector), expected)),
    /** 当前步骤，以 aria-current 为准，并核对进度文字。 */
    step: (index) => eventually(async () => {
      assert.deepEqual(await $('#guide [aria-current="step"]').evaluateAll((nodes) => nodes.map((node) => node.id)),
        [`guide-step-${index}`]);
      assert.ok((await text('#guide-progress')).includes(String(index)));
    }),
    ready: () => eventually(async () => assert.equal(await $('#enabled').isEnabled(), true)),
    close: async () => {
      post = () => {};
      worker.stop();
      await context.close();
    },
  };
  return p;
}

function panelTest(name, options, run) {
  test(name, { skip, timeout: 60_000 }, async () => {
    const panel = await openPanel(options);
    try {
      await panel.ready();
      await run(panel);
      assert.deepEqual(panel.problems, []);
    } finally {
      await panel.close();
    }
  });
}

for (const [language, width] of [['zh-CN', 240], ['en', 240], ['en', 360]]) {
  const english = language === 'en';
  panelTest(`新用户只用键盘走完四步，每一步都由用户触发：${language} ${width}px`, {
    width, saved: { language },
  }, async (p) => {
    const check = async () => {
      const result = await p.page.evaluate(() => ({
        wide: [...document.querySelectorAll('#guide, #guide *, #test-confirm, #test-confirm *')].filter((node) => {
          const box = node.getBoundingClientRect();
          return box.width > 0 && (box.right > innerWidth + 1 || box.left < -1);
        }).map((node) => node.id || node.tagName),
        overflow: document.documentElement.scrollWidth > innerWidth,
        han: ['guide', 'guide-open', 'test-confirm']
          .filter((id) => /\p{Script=Han}/u.test(document.getElementById(id).textContent)),
      }));
      assert.deepEqual([result.wide, result.overflow], [[], false]);
      if (english) assert.deepEqual(result.han, []);
    };
    const enabled = async () => (await p.snapshot()).config.enabled;

    // 1. 保存服务，外发核对沿用服务页。
    await p.step(1);
    assert.equal(await p.$('#setup').isVisible(), false);
    await check();
    await p.press('#guide-service');
    await p.focused('target-title');
    await p.$('#url').fill(URL_TEXT);
    assert.equal(await p.$('#review').isVisible(), true);
    await p.press('#save');
    await p.expectText('#target-result', english ? /You can now send a test/ : /接下来可以发送测试通知/);
    assert.equal(p.service.requests.length, 0);
    assert.equal(await p.$('#test-confirm').isVisible(), false);

    // 2. 跳转不发送，点击后才联网，服务接收不等于收到。
    await p.press('#tab-overview');
    await p.step(2);
    await check();
    await p.press('#guide-test');
    await p.focused('test-title');
    assert.equal(await p.page.evaluate(() => {
      const box = document.getElementById('test-title').getBoundingClientRect();
      return box.top >= document.getElementById('top').getBoundingClientRect().bottom && box.bottom <= innerHeight;
    }), true);
    assert.equal(p.service.requests.length, 0);
    await p.press('#test-send');
    await p.visible('#test-confirm', true);
    assert.equal(p.service.requests.length, 1);
    assert.equal((await p.snapshot()).guide.tested, false);
    await p.press('#test-missing');
    await p.visible('#test-checks', true);
    assert.equal(await p.$('#test-missing').getAttribute('aria-expanded'), 'true');
    await p.expectText('#test-checks', /Apprise/);
    await check();
    await p.press('#test-received');
    await p.focused('guide-title');
    assert.deepEqual(p.stored.get('guide'), { status: 'active', tested: true });

    // 3. 开启前列出主机、策略和标题，确认测试不会开启。
    await p.step(3);
    assert.equal(await enabled(), false);
    await p.expectText('#guide-facts', english
      ? /notify\.example\.test.*Always send.*History titles may contain/ : /notify\.example\.test.*永远发送.*历史标题可能含首条消息/);
    assert.doesNotMatch(await p.text('#guide'), /private-path/);
    await check();
    await p.press('#guide-enable');
    await eventually(async () => assert.equal(await enabled(), true));

    // 4. 真实通知被接收后仍需用户确认。
    await p.step(4);
    await p.focused('guide-title');
    assert.equal(await p.$('#guide-received').isVisible(), false);
    await check();
    await p.$('#guide-dismiss').focus();
    p.finish();
    await p.visible('#guide-received', true);
    await p.focused('guide-dismiss'); // 后台推送不抢焦点
    assert.equal((await p.snapshot()).guide.status, 'active');
    await p.press('#guide-missing');
    await p.visible('#guide-checks', true);
    await check();
    await p.press('#guide-received');
    await p.visible('#guide', false);
    await p.focused('tab-overview');
    await p.expectText('#message', english ? /guide is complete/ : /引导完成/);
    assert.deepEqual(p.stored.get('guide'), { status: 'done', tested: true });
    assert.equal(p.service.requests.length, 2);
    assert.deepEqual((await p.snapshot()).policy, ALWAYS);

    // 完成后不再出现，可手动重开。
    await p.page.reload();
    await p.ready();
    assert.equal(await p.$('#guide').isVisible(), false);
    await p.press('#guide-open');
    await p.step(4);
    await p.focused('guide-title');
    assert.deepEqual(p.stored.get('guide'), { status: 'active', tested: false });
    assert.equal(p.service.requests.length, 2);
    await check();
  });
}

panelTest('旧用户不显示引导，手动打开后可跳过并恢复', { target: TARGET }, async (p) => {
  assert.equal(await p.$('#guide').isVisible(), false);
  assert.equal(await p.$('#setup').isVisible(), false);
  assert.equal(p.stored.has('guide'), false);
  await p.press('#guide-open');
  await p.step(2);
  await p.press('#guide-dismiss');
  await p.visible('#guide', false);
  await p.expectText('#message', /已跳过引导/);
  assert.equal(p.stored.get('guide').status, 'dismissed');
  await p.press('#guide-open');
  await p.step(2);
  assert.equal(p.service.requests.length, 0);
});

panelTest('未配置时跳过引导，恢复原来的配置卡片', {}, async (p) => {
  await p.press('#guide-dismiss');
  await p.visible('#guide', false);
  await p.visible('#setup', true);
});

panelTest('语言入口只移动焦点，不修改语言', {}, async (p) => {
  await p.press('#guide-language');
  await p.focused('language');
  assert.equal(p.stored.has('language'), false);
});

panelTest('服务草稿和更换目标使测试确认失效，往返引导时草稿保留', {
  target: TARGET, saved: { guide: { status: 'active', tested: false } },
}, async (p) => {
  await p.press('#guide-test');
  await p.$('#test-send').click();
  await p.visible('#test-confirm', true);
  await p.$('#url').fill('https://draft.example.test/');
  await p.visible('#test-confirm', false);
  await p.$('#tab-overview').click();
  await p.expectText('#guide-text', /未保存的修改/);
  assert.equal(await p.$('#guide-test').isVisible(), false);
  assert.equal(await p.$('#guide-skip').isVisible(), false);
  assert.equal(await p.text('#guide-service'), '返回服务页');
  await p.press('#guide-service');
  assert.equal(await p.$('#url').inputValue(), 'https://draft.example.test/');
  await p.$('#discard').click();
  await p.visible('#test-confirm', true);

  await p.handle('notify.configure', {
    config: CONFIG, target: { preset: 'apprise', url: 'https://other.example.test/' },
  });
  await p.visible('#test-confirm', false);
  assert.equal(p.service.requests.length, 1);
  assert.equal((await p.snapshot()).guide.tested, false);
});

panelTest('测试失败时保留处理建议；跳过测试只进入核对，说明开启后仍不会发送的原因', {
  target: TARGET, policy: { ...ALWAYS, mode: 'never' }, saved: { guide: { status: 'active', tested: false } },
}, async (p) => {
  p.service.status = 401;
  await p.press('#guide-test');
  await p.$('#test-send').click();
  await p.expectText('#test-result', /认证失败.*请求头/);
  await p.expectText('#test-confirm-text', /如果接收端其实已收到/);

  await p.$('#tab-overview').click();
  await p.step(2);
  await p.press('#guide-skip');
  await p.step(3);
  await p.focused('guide-title');
  assert.equal(await p.text('#guide-state-2'), '未测试');
  assert.match(await p.text('#guide-note'), /开启后仍不会发送：策略为永远不发送。/);
  assert.equal((await p.snapshot()).config.enabled, false);
  assert.deepEqual(p.stored.get('guide'), { status: 'active', tested: false });

  await p.press('#guide-enable');
  await p.expectText('#guide-text', /当前设置下不会发送/);
  await p.step(3);
  await p.press('#guide-policy');
  await p.focused('policy-title');
  assert.equal((await p.snapshot()).policy.mode, 'never');
  assert.equal(p.service.requests.length, 1);
});

panelTest('按策略说明等待方式；真实发送失败时可打开诊断，也可确认收到', {
  target: TARGET, policy: { ...ALWAYS, mode: 'system' },
  saved: { config: { ...CONFIG, enabled: true }, guide: { status: 'active', tested: true } },
}, async (p) => {
  await p.step(4);
  await p.expectText('#guide-text', /约 5 分钟内不要操作电脑/);
  await p.expectText('#guide-note', /不要修改设置/);
  await p.handle('notify.policy', { policy: ALWAYS });
  await p.expectText('#guide-text', /完成后会立即发送/);

  p.service.status = 500;
  p.finish();
  await p.expectText('#guide-text', /真实通知发送失败/);
  await p.press('#guide-diag');
  assert.equal(await p.$('#diag').evaluate((node) => node.open && node.contains(document.activeElement)), true);
  await p.visible('#guide-received', true);
});

panelTest('进度保存失败时停在原步骤并提示，不显示底层错误，可重试', { target: TARGET,
  saved: { guide: { status: 'active', tested: false } } }, async (p) => {
  p.hooks['notify.guide'] = () => { throw new Error('private-detail'); };
  await p.press('#guide-dismiss');
  await p.expectText('#guide-result', /未能确认保存/);
  assert.equal(await p.$('#guide').isVisible(), true);
  assert.doesNotMatch(await p.text('#panel'), /private-detail/);
  delete p.hooks['notify.guide'];
  await p.press('#guide-dismiss');
  await p.visible('#guide', false);
});
