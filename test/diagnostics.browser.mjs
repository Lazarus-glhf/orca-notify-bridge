// 概览「最近记录与诊断」的真实浏览器测试，连接真正的 worker，全部请求都被拦截。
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
const TARGET = normalizeTarget({
  preset: 'apprise', url: 'https://notify.example.test/hidden-path?key=hidden-key',
  headers: JSON.stringify({ Authorization: 'Basic aGlkZGVu' }),
});
const CONFIG = {
  enabled: true, attention: true, success: true, failure: true, cancelled: false, neutral: false,
};
const ALWAYS = { mode: 'always', orcaMinutes: 3, systemMinutes: 5, waitForIdle: true };
const ORCA = { ...ALWAYS, mode: 'orca' };
const PRIVATE = /hidden|notify\.example|机密|secret-|Authorization/;
const WRITES = ['notify.configure', 'notify.policy', 'notify.content', 'notify.style', 'notify.control',
  'notify.bot', 'notify.workers', 'notify.rules'];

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

async function openPanel({ policy = ALWAYS, width = 360, clipboard = '', hooks = {}, status = 200 }) {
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
  let report = () => {};
  const worker = createWorker({
    events: { on: register },
    commands: { register },
    panels: { handle: register, post: (name, value) => post(value) },
    // orcaLanguage 模拟 Orca 为中文界面。
    storage: area(new Map(Object.entries({ config: CONFIG, policy, orcaLanguage: 'zh-CN' }))),
    secrets: area(new Map([['target', JSON.stringify(TARGET)]])),
    host: { call: async () => undefined },
  }, {
    bridge: {
      available: false, inspect: async () => 'unsupported', verify: async () => 'unsupported',
      start: async () => {}, check: async () => {}, running: () => false, stop() {},
    },
    startMonitor: (mode, onSample) => { report = onSample; return () => {}; },
    readReply: async () => '机密回复',
    readPrompt: async () => null,
    readBotWorker: async () => 'other',
    fetch: async () => new Response('机密响应', { status }),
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
  await page.exposeFunction('testRequest', async (method, params) => {
    calls.push(method);
    const hooked = await hooks[method]?.(params);
    return hooked ?? handlers.get(method)(params);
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
  let clock = Date.now();
  let session = 0;
  return {
    page, calls, hooks, problems, $, text,
    report: (value) => report(value),
    reads: () => calls.filter((method) => method === 'notify.diagnostics').length,
    /** 模拟一个新会话开始并结束。 */
    finish(outcome = 'success') {
      session += 1;
      for (const [state, result] of [['working'], ['done', outcome]]) {
        clock += 1000;
        handlers.get('agent.status.changed')({
          workspaceId: 'secret-workspace', paneKey: 'secret-pane', sessionId: `secret-${session}`,
          title: '机密标题', state, receivedAt: clock,
          mainAgent: { state, outcome: result, stateStartedAt: clock },
        });
      }
    },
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

panelTest('默认收起且不读取，键盘展开后显示记录并自动更新，离开或收起后停止', {}, async (p) => {
  await p.ready();
  p.finish();
  await p.expectText('#last', '已发送（正常结束）');
  assert.equal(await p.$('#diag-copy').isVisible(), false);
  assert.equal(p.reads(), 0);

  await p.$('#diag > summary').focus();
  await p.page.keyboard.press('Enter');
  await p.expectText('#diag-list', /正常结束 · 已发送.*\d{2}:\d{2}:\d{2}.*服务已接收/);
  assert.equal(await p.text('#diag-pending'), '0 条');
  assert.equal(await p.text('#diag-monitor'), '无需监测');
  await p.page.keyboard.press('Tab');
  assert.equal(await p.page.evaluate(() => document.activeElement.id), 'diag-copy');

  for (let i = 0; i < 3; i += 1) p.finish('cancellation'); // 该类型已关闭
  await eventually(async () => {
    assert.equal(await p.$('#diag-list li').count(), 2);
    assert.match(await p.$('#diag-list li').first().textContent(), /取消 · 未发送.*通知类型已关闭（共 3 次）/);
  });
  assert.equal(await p.page.evaluate(() => document.activeElement.id), 'diag-copy'); // 更新不移动焦点
  assert.equal(await p.text('#last'), '已发送（正常结束）'); // 原有语义不变
  assert.doesNotMatch(await p.text('#diag'), PRIVATE);

  for (const leave of ['#tab-service', '#diag > summary']) {
    await p.$('#tab-overview').click();
    const start = p.reads();
    await eventually(() => assert.ok(p.reads() > start));
    await p.$(leave).click();
    await sleep(100);
    const stopped = p.reads();
    await sleep(2300);
    assert.equal(p.reads(), stopped, leave);
  }
});

panelTest('最多显示 20 条，新的在前', { status: 401 }, async (p) => {
  await p.ready();
  for (let i = 0; i < 22; i += 1) p.finish();
  p.finish('failure');
  await p.expectText('#last', /认证失败/);
  await p.$('#diag > summary').click();
  await eventually(async () => {
    assert.equal(await p.$('#diag-list li').count(), 20);
    assert.match(await p.$('#diag-list li').first().textContent(), /执行失败 · 发送失败.*认证失败/);
  });
});

panelTest('显示待发数量和监测状态，采样中断后不再显示正常', { policy: ORCA }, async (p) => {
  await p.ready();
  p.finish();
  await p.$('#diag > summary').click();
  await p.expectText('#diag-pending', '1 条');
  await p.expectText('#diag-monitor', '启动中');
  assert.equal(await p.$('#diag-empty').isVisible(), true);
  p.report({ idleMs: 60_000, at: Date.now() });
  await p.expectText('#diag-monitor', '正常');
  await p.expectText('#diag-monitor', '采样已过期');
  assert.equal(await p.$('#diag-monitor-help').isVisible(), false);
  p.report(null);
  await p.expectText('#diag-monitor', '不可用');
  assert.equal(await p.$('#diag-monitor-help').isVisible(), true);
  assert.match(await p.text('#diag-monitor-help'), /不会发送.*永远发送/);
  assert.equal(await p.text('#diag-pending'), '1 条');
});

panelTest('剪贴板可用时直接复制，只含固定的脱敏信息', { clipboard: 'allow' }, async (p) => {
  await p.ready();
  p.finish();
  await p.expectText('#last', /已发送/);
  await p.$('#diag > summary').click();
  await p.expectText('#diag-list', /服务已接收/);
  await p.$('#diag-copy').focus();
  await p.page.keyboard.press('Enter');
  await p.expectText('#diag-copy-result', '已复制诊断信息。');
  assert.equal(await p.$('#diag-text').isVisible(), false);
  const { version } = JSON.parse(await readFile(new URL('../orca-plugin.json', import.meta.url), 'utf8'));
  const lines = (await p.page.evaluate(() => window.testCopied)).split('\n');
  assert.deepEqual(lines.slice(0, 9), [
    'Notify Bridge 诊断信息', `版本：${version}`, `平台：${process.platform}`, '总开关：开',
    '策略：永远发送', '临时静音：否', '活动监测：无需监测', '待发通知：0 条', '最近记录：',
  ]);
  assert.match(lines[9], /^- .+ · 正常结束 · 已发送 · 服务已接收$/);
  assert.equal(lines.length, 10);
  assert.doesNotMatch(lines.join('\n'), PRIVATE);
});

for (const clipboard of ['', 'deny']) {
  panelTest(`剪贴板${clipboard ? '被拒绝' : '不可用'}时选中文本供手动复制，更新不打断选择`, { clipboard }, async (p) => {
    await p.ready();
    await p.$('#diag > summary').click();
    await p.expectText('#diag-pending', '0 条');
    await p.$('#diag-copy').click();
    await p.expectText('#diag-copy-result', /已选中诊断信息.*Ctrl\+C/);
    const selected = () => p.page.evaluate(() => getSelection().toString().trim());
    const before = await selected();
    assert.match(before, /^Notify Bridge 诊断信息\n[\s\S]*最近记录：无$/);
    assert.equal(await p.page.evaluate(() => document.activeElement.id), 'diag-text');
    p.finish();
    await p.expectText('#diag-list', /服务已接收/);
    assert.equal(await selected(), before);
    await p.$('#diag > summary').click();
    await p.$('#diag > summary').click();
    assert.equal(await p.$('#diag-text').isVisible(), false);
    assert.equal(await p.text('#diag-copy-result'), '');
  });
}

panelTest('读取失败时说明原因并自动恢复，不显示底层错误或旧状态', {
  hooks: { 'notify.diagnostics': () => { throw new Error('secret-detail'); } },
}, async (p) => {
  await p.ready();
  await p.$('#diag > summary').click();
  await p.expectText('#diag-status', /暂时无法读取诊断信息/);
  assert.equal(await p.text('#diag-monitor'), '—');
  assert.equal(await p.$('#diag-copy').isDisabled(), true);
  assert.equal(await p.$('#enabled').isEnabled(), true);
  assert.doesNotMatch(await p.text('#panel'), /secret-detail/);
  delete p.hooks['notify.diagnostics'];
  await p.expectText('#diag-monitor', '无需监测');
  assert.equal(await p.text('#diag-status'), '');
  assert.equal(await p.$('#diag-copy').isEnabled(), true);
});

panelTest('未知代码和多余字段不会原样显示或复制', {
  clipboard: 'allow',
  hooks: { 'notify.diagnostics': () => ({
    version: 'secret-version', platform: 'secret-platform', enabled: true, muted: false, policy: ALWAYS,
    monitor: 'none', pending: 0, sending: 0, host: 'notify.example.test',
    records: [
      { at: Date.now(), kind: 'success', result: 'failed', reason: '机密原因', count: 1, title: '机密标题' },
      { at: Date.now(), kind: '机密类型', result: 'sent', reason: 'accepted', count: 1 },
    ],
  }) },
}, async (p) => {
  await p.ready();
  await p.$('#diag > summary').click();
  await p.expectText('#diag-list', /正常结束 · 发送失败.*其他原因/);
  assert.equal(await p.$('#diag-list li').count(), 1);
  await p.$('#diag-copy').click();
  await p.expectText('#diag-copy-result', '已复制诊断信息。');
  const copied = await p.page.evaluate(() => window.testCopied);
  assert.match(copied, /版本：未知\n平台：未知/);
  assert.doesNotMatch(copied + await p.text('#diag'), PRIVATE);
});

panelTest('展开诊断和定时更新不影响草稿，也不写入设置', {}, async (p) => {
  await p.ready();
  await p.$('#tab-message').click();
  await p.$('#open-style').click();
  await p.$('#style-device').fill('草稿别名');
  await p.$('#tab-service').click();
  await p.$('#url').fill('https://draft.example.test/');
  await p.$('#tab-overview').click();
  await p.$('#diag > summary').click();
  await eventually(() => assert.ok(p.reads() >= 2));
  await p.$('#diag-copy').click();
  p.finish();
  await p.expectText('#diag-list', /服务已接收/);
  assert.equal(await p.$('#style-device').inputValue(), '草稿别名');
  assert.equal(await p.$('#url').inputValue(), 'https://draft.example.test/');
  assert.match(await p.text('#overview-drafts'), /消息、服务页有未保存的修改/);
  assert.deepEqual(p.calls.filter((method) => WRITES.includes(method)), []);
});

for (const width of [240, 360]) {
  panelTest(`${width}px 下展开记录和诊断文本无横向溢出`, { width }, async (p) => {
    await p.ready();
    p.finish();
    for (let i = 0; i < 12; i += 1) p.finish('cancellation');
    await p.$('#diag > summary').click();
    await p.expectText('#diag-list', /共 12 次/);
    await p.$('#diag-copy').click();
    await eventually(async () => assert.equal(await p.$('#diag-text').isVisible(), true));
    const wide = await p.page.evaluate(() => [...document.querySelectorAll('#diag, #diag *')].filter((node) => {
      if (node.closest('svg')) return false;
      const box = node.getBoundingClientRect();
      return box.width > 0 && (box.right > innerWidth + 1 || box.left < -1);
    }).map((node) => node.id || node.className || node.tagName));
    assert.deepEqual(wide, []);
    assert.ok(await p.page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  });
}
