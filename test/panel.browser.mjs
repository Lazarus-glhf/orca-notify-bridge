// 面板的真实浏览器回归测试，连接真正的 worker，不联网。
// 运行：PLAYWRIGHT_CORE=<playwright-core 绝对目录> CHROME_BIN=<浏览器路径> node --test test/panel.browser.mjs
// 未设置环境变量时整体跳过，npm test 因此不需要外部依赖。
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
// 比 Orca 更严格：不允许任何内联脚本或样式。
const CSP = "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; "
  + "base-uri 'none'; form-action 'none'";
const FILES = { '/index.html': 'text/html', '/panel.js': 'text/javascript', '/panel.css': 'text/css' };

const SAVED_SECRET = 'c2F2ZWQtc2VjcmV0LTc3ODg=';
const TARGET = normalizeTarget({
  preset: 'apprise',
  url: 'https://notify.example.test/saved-path?key=saved-key',
  headers: JSON.stringify({ Authorization: `Basic ${SAVED_SECRET}` }),
});
const CONFIG = {
  enabled: true, attention: true, success: true, failure: true, cancelled: false, neutral: false,
};
const POLICY = { mode: 'orca', orcaMinutes: 3, systemMinutes: 5 };
const CONTROL = {
  enabled: false, available: true, running: false, installed: false, error: '', muteUntil: 0,
};
const WRITES = ['notify.configure', 'notify.policy', 'notify.content', 'notify.style'];
const PAGES = ['overview', 'rules', 'message', 'service'];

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

function fakeOrca({ config, policy, content, target }) {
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
  const stored = Object.entries({ config, policy, content }).filter(([, value]) => value);
  return {
    handlers,
    post: () => {},
    events: { on: register },
    commands: { register },
    panels: { handle: register, post(name, value) { this.owner.post(name, value); } },
    storage: area(new Map(stored)),
    secrets: area(new Map(target ? [['target', JSON.stringify(target)]] : [])),
    host: { call: async () => undefined },
  };
}

async function openPanel({
  config = CONFIG, policy = POLICY, content, target = TARGET, platform = 'win32',
  control = CONTROL, width = 360, height = 720, colorScheme = 'light', hooks = {},
}) {
  browser ??= await createRequire(import.meta.url)(PLAYWRIGHT_CORE)
    .chromium.launch({ executablePath: CHROME_BIN });

  const orca = fakeOrca({ config, policy, content, target });
  orca.panels.owner = orca;
  let installed = control?.installed ?? false;
  let command;
  if (control) await orca.storage.set('quickControl', { enabled: control.enabled, muteUntil: control.muteUntil });
  const worker = createWorker(orca, {
    bridge: {
      available: control?.available ?? false,
      installed: async () => installed,
      async install() { installed = true; },
      async uninstall() { installed = false; },
      async start(handle) { command = handle; },
      stop() { command = undefined; },
      running: () => Boolean(command),
      async check() { assert.equal((await command('status')).ok, true); },
    },
    startMonitor: () => () => {},
    readReply: async () => '',
    fetch: async () => { throw new Error('测试不应联网'); },
  });
  await worker.start();

  const problems = [];
  const calls = [];
  const context = await browser.newContext({
    viewport: { width, height }, colorScheme, reducedMotion: 'reduce',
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
    const snapshot = ({ control: state, ...next }) => ({ ...next, platform,
      ...(control && { control: state }) });
    if (value?.snapshot) return { ...value, snapshot: snapshot(value.snapshot) };
    return value?.config ? snapshot(value) : value;
  };
  await page.exposeFunction('testRequest', async (method, params) => {
    calls.push({ method, params });
    const hooked = await hooks[method]?.(params);
    if (hooked !== undefined) return adapt(hooked);
    return adapt(await orca.handlers.get(method)(params));
  });
  await page.addInitScript(() => {
    window.orca = {
      plugin: {
        request: (method, params) => window.testRequest(method, params),
        on: (name, handler) => { if (name === 'notify.changed') window.testPush = handler; },
      },
    };
  });
  orca.post = (_, value) => {
    page.evaluate((next) => window.testPush?.(next), adapt(structuredClone(value))).catch(() => {});
  };
  await page.goto(`${ORIGIN}/index.html`);

  const $ = (selector) => page.locator(selector);
  const text = async (selector) => (await $(selector).textContent()).trim();
  return {
    page, calls, hooks, problems, $, text, command: (cmd) => command(cmd),
    writes: () => calls.filter(({ method }) => WRITES.includes(method)),
    handle: (method, params) => orca.handlers.get(method)(params),
    snapshot: async () => adapt(await orca.handlers.get('notify.snapshot')()),
    tab: (name) => $(`#tab-${name}`).click(),
    ready: () => eventually(async () => {
      assert.equal(await $('#enabled').isEnabled(), true);
      assert.equal(await $('#overview-sample').isVisible(), true);
    }),
    focused: () => page.evaluate(() => document.activeElement?.id ?? ''),
    expectText: (selector, expected) => eventually(async () => {
      const actual = await text(selector);
      if (expected instanceof RegExp) assert.match(actual, expected);
      else assert.equal(actual, expected);
    }),
    visiblePages: async () => {
      const shown = await Promise.all(PAGES.map((name) => $(`#page-${name}`).isVisible()));
      return PAGES.filter((_, index) => shown[index]);
    },
    close: async () => {
      orca.post = () => {};
      worker.stop();
      await context.close();
    },
  };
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

panelTest('本机别名和关键词支持草稿、放弃、保存、自定义位置和服务预览', {}, async (p) => {
  await p.ready();
  await p.tab('message');
  assert.equal(await p.$('#style-keyword').inputValue(), 'Notify');
  await p.$('#style-device').fill('家里');
  await p.expectText('#style-sample-title', /^【家里】/);
  assert.equal((await p.snapshot()).style.device, '');
  await p.$('#style-discard').click();
  assert.equal(await p.$('#style-device').inputValue(), '');
  await p.$('#style-device').fill('公司');
  await p.$('#style-position').selectOption('footer');
  await p.$('#style-keyword').fill('提醒');
  await p.expectText('#style-sample-body', /【公司】 · 提醒$/);
  await p.tab('service');
  await p.$('#preview').click();
  await p.expectText('#preview-body', /【公司】 · 提醒/);
  assert.deepEqual(p.writes(), []);
  await p.tab('message');
  await p.$('#style-save').click();
  await p.expectText('#style-result', '样式已保存。');
  await p.tab('overview');
  await p.expectText('#overview-sample-body', /【公司】 · 提醒$/);
  assert.equal((await p.snapshot()).config.enabled, true);
  await p.tab('message');
  await p.$('#style-preset').selectOption('custom');
  await p.$('#style-title').fill('{{device}} / {{agent}}');
  await p.$('#style-keyword').fill('');
  await p.expectText('#style-sample-title', '公司 / Claude');
  assert.doesNotMatch(await p.text('#style-sample-body'), /公司|提醒|Notify/);
  await p.$('#style-save').click();
  await p.expectText('#style-result', '样式已保存。');
  assert.equal((await p.snapshot()).style.keyword, '');
});

panelTest('自定义正文只在部分通知为空时，阻止保存并说明如何修改', {
  content: { ...DEFAULT_CONTENT, enabled: true },
}, async (p) => {
  await p.ready();
  await p.tab('message');
  await p.$('#style-kind').selectOption('success');
  await p.$('#style-preset').selectOption('custom');
  await p.$('#style-body').fill('{{reply}}');
  await p.$('#style-keyword').fill('');
  await eventually(async () => {
    const body = await p.text('#style-sample-body');
    assert.match(body, /联机关卡/);
    assert.doesNotMatch(body, /Notify|北京时间/);
  });
  assert.equal(await p.text('#style-sample-result'), '');

  await p.$('#style-save').click();
  await p.expectText('#style-result', /部分通知.*为空.*固定文字.*\{\{status\}\}.*服务关键词/);
  assert.deepEqual((await p.snapshot()).style, DEFAULT_STYLE);
  assert.equal(await p.$('#style-body').inputValue(), '{{reply}}');

  await p.$('#style-body').fill('{{status}}\n{{reply}}');
  await p.$('#style-save').click();
  await p.expectText('#style-result', '样式已保存。');
  assert.equal((await p.snapshot()).style.body, '{{status}}\n{{reply}}');
});

panelTest('别名或关键词无效时，内置和自定义样式都标记并聚焦该字段', {}, async (p) => {
  await p.ready();
  await p.tab('message');
  let saves = 0;
  for (const preset of ['status', 'custom']) {
    await p.$('#style-preset').selectOption(preset);
    for (const [id, name] of [['style-device', '本机别名'], ['style-keyword', '服务关键词']]) {
      const field = p.$(`#${id}`);
      const message = `${name}限 24 字，仅支持文字、数字、空格、短横线和下划线。`;
      await field.fill('a/b');
      await p.$('#style-save').click();
      await p.expectText('#style-result', message);
      assert.equal(await field.getAttribute('aria-invalid'), 'true');
      assert.equal(await p.$('#style [aria-invalid]').count(), 1);
      assert.equal(await p.focused(), id);
      await p.expectText('#style-sample-result', message); // 预览与保存结论一致
      assert.equal(p.writes().length, saves);

      await field.fill('公司');
      assert.equal(await field.getAttribute('aria-invalid'), null);
      assert.equal(await p.text('#style-result'), '');
      await p.expectText('#style-sample-result', '');
    }
    await p.$('#style-save').click();
    await p.expectText('#style-result', '样式已保存。');
    saves += 1;
    const { style } = await p.snapshot();
    assert.deepEqual([style.preset, style.device, style.keyword], [preset, '公司', '公司']);
  }
});

panelTest('别名为空或自定义模板含 {{device}} 时，别名位置不可选', {}, async (p) => {
  await p.ready();
  await p.tab('message');
  const enabled = (expected) => eventually(async () => (
    assert.equal(await p.$('#style-position').isEnabled(), expected)));
  await enabled(false);
  await p.$('#style-device').fill('公司');
  await enabled(true);
  await p.$('#style-device').fill('  ');
  await enabled(false);
  await p.$('#style-device').fill('公司');
  await p.$('#style-preset').selectOption('custom');
  await enabled(true);
  for (const id of ['style-title', 'style-body']) {
    await p.$(`#${id}`).fill('{{device}} {{status}}');
    await enabled(false);
    // 内置样式不使用自定义模板，位置仍然有效。
    await p.$('#style-preset').selectOption('status');
    await enabled(true);
    await p.$('#style-preset').selectOption('custom');
    await enabled(false);
    await p.$(`#${id}`).fill('{{status}}');
    await enabled(true);
  }
  assert.deepEqual(p.writes(), []);
});

panelTest('还原默认样式时保留本机别名、别名位置和服务关键词', {}, async (p) => {
  await p.ready();
  await p.tab('message');
  await p.$('#style-device').fill('公司');
  await p.$('#style-position').selectOption('footer');
  await p.$('#style-keyword').fill('提醒');
  await p.$('#style-preset').selectOption('session');
  await p.$('#style-show-title').click();
  await p.$('#style-save').click();
  await p.expectText('#style-result', '样式已保存。');

  await p.$('#style-default').click();
  await p.expectText('#style-result', /已还原.*本机别名、服务关键词和自定义内容仍保留/);
  assert.equal(await p.$('#style-preset').inputValue(), 'status');
  assert.equal(await p.$('#style-device').inputValue(), '公司');
  assert.equal(await p.$('#style-position').inputValue(), 'footer');
  assert.equal(await p.$('#style-keyword').inputValue(), '提醒');
  await p.$('#style-save').click();
  await p.expectText('#style-result', '样式已保存。');
  assert.deepEqual((await p.snapshot()).style,
    { ...DEFAULT_STYLE, device: '公司', devicePosition: 'footer', keyword: '提醒' });
});

panelTest('默认概览，标签支持点击和键盘，切页不写入', {}, async (p) => {
  await p.ready();
  assert.deepEqual(await p.visiblePages(), ['overview']);
  await p.$('#tab-overview').focus();
  for (const [key, name] of [
    ['ArrowRight', 'rules'], ['ArrowRight', 'message'], ['ArrowRight', 'service'],
    ['ArrowRight', 'overview'], ['ArrowLeft', 'service'], ['Home', 'overview'], ['End', 'service'],
  ]) {
    await p.page.keyboard.press(key);
    assert.equal(await p.focused(), `tab-${name}`);
    assert.deepEqual(await p.visiblePages(), [name]);
    for (const other of PAGES) {
      const tab = p.$(`#tab-${other}`);
      assert.equal(await tab.getAttribute('aria-selected'), String(other === name));
      assert.equal(await tab.getAttribute('tabindex'), other === name ? '0' : '-1');
    }
  }
  const outline = await p.$('#tab-service').evaluate((node) => getComputedStyle(node).outlineStyle);
  assert.notEqual(outline, 'none');
  await p.tab('rules');
  assert.deepEqual(await p.visiblePages(), ['rules']);
  assert.deepEqual(p.writes(), []);
});

panelTest('概览点选类型即时保存，与规则页同步', {}, async (p) => {
  await p.ready();
  assert.equal(await p.text('#types-count'), '已开 3 / 5');
  const chip = p.$('[data-toggle="cancelled"]');
  await chip.click();
  await eventually(async () => assert.equal(await chip.getAttribute('aria-pressed'), 'true'));
  assert.equal(await p.text('#types-count'), '已开 4 / 5');
  assert.equal((await p.snapshot()).config.cancelled, true);
  await p.expectText('#message', '设置已保存。');
  assert.deepEqual(p.writes()[0].params.baseConfig, CONFIG);

  await p.tab('rules');
  assert.equal(await p.$('[data-key="cancelled"]').isChecked(), true);
  await p.$('[data-key="cancelled"]').click();
  await eventually(async () => assert.equal(await chip.getAttribute('aria-pressed'), 'false'));
  assert.equal(p.writes().length, 2);
  assert.equal(p.writes()[1].params.baseConfig.cancelled, true);
});

panelTest('类型保存失败时回到已保存状态，可以重试', {}, async (p) => {
  await p.ready();
  p.hooks['notify.configure'] = () => { throw new Error('底层错误 private-detail'); };
  const chip = p.$('[data-toggle="success"]');
  await chip.click();
  await p.expectText('#message', /设置未能确认保存/);
  assert.equal(await chip.getAttribute('aria-pressed'), 'true');
  assert.equal((await p.page.content()).includes('private-detail'), false);
  delete p.hooks['notify.configure'];
  await chip.click();
  await eventually(async () => assert.equal(await chip.getAttribute('aria-pressed'), 'false'));
});

panelTest('概览入口跳到对应页面并移动焦点', {}, async (p) => {
  await p.ready();
  for (const [id, name, focus] of [
    ['go-rules', 'rules', 'policy-title'],
    ['go-message', 'message', 'content-title'],
    ['go-service', 'service', 'target-title'],
  ]) {
    await p.tab('overview');
    await p.$(`#${id}`).click();
    assert.deepEqual(await p.visiblePages(), [name]);
    assert.equal(await p.focused(), focus);
  }
  await p.tab('message');
  await p.$('[data-jump="style-heading"]').click();
  assert.equal(await p.focused(), 'style-heading');
  const covered = await p.page.evaluate(() => (
    document.getElementById('style-heading').getBoundingClientRect().top
      < document.getElementById('top').getBoundingClientRect().bottom));
  assert.equal(covered, false);
  assert.deepEqual(p.writes(), []);
});

panelTest('草稿跨页保留并标记，推送不覆盖，概览只反映已保存设置', {}, async (p) => {
  await p.ready();
  const sample = await p.text('#overview-sample-title');
  await p.tab('rules');
  await p.$('#policy-mode input[value="system"]').check();
  await p.$('#policy-system').fill('42');
  await p.tab('message');
  await p.$('#content-code').click();
  await p.$('#style-preset').selectOption('custom');
  await p.$('#style-title').fill('草稿标题 {{status}}');
  await p.expectText('#style-sample-title', /^草稿标题/);
  await p.tab('service');
  await p.$('#url').fill('https://draft.example.test/draft-path');

  await p.tab('overview');
  for (const name of ['rules', 'message', 'service']) {
    assert.equal(await p.$(`#dirty-${name}`).isVisible(), true);
  }
  assert.match(await p.text('#overview-drafts'), /规则、消息、服务.*未保存/);
  assert.equal(await p.text('#overview-condition'), 'Orca 不活跃 3 分钟');
  assert.equal(await p.text('#overview-sample-title'), sample);
  assert.deepEqual(p.writes(), []);

  // 其他窗口保存了策略和开关。
  await p.handle('notify.policy', { policy: { ...POLICY, orcaMinutes: 9 } });
  await p.handle('notify.configure', { config: { ...CONFIG, neutral: true } });
  await p.expectText('#overview-condition', 'Orca 不活跃 9 分钟');
  await p.expectText('#types-count', '已开 4 / 5');
  await p.tab('rules');
  assert.equal(await p.$('#policy-system').inputValue(), '42');
  assert.equal(await p.$('#policy-stale-note').isVisible(), true);
  await p.$('#policy-discard').click();
  assert.equal(await p.$('#policy-orca').inputValue(), '9');
  assert.equal(await p.$('#dirty-rules').isVisible(), false);
  await p.tab('message');
  assert.equal(await p.$('#style-title').inputValue(), '草稿标题 {{status}}');
  assert.equal(await p.$('#content-code').isChecked(), false);
  await p.tab('service');
  assert.equal(await p.$('#url').inputValue(), 'https://draft.example.test/draft-path');
  assert.deepEqual(p.writes(), []);
});

panelTest('到时补发仅在计时策略下显示，支持放弃、保存和重新打开', {}, async (p) => {
  await p.ready();
  await p.tab('rules');
  const toggle = p.$('#policy-wait');
  assert.equal(await toggle.isChecked(), true);
  await toggle.uncheck();
  await p.expectText('#policy-wait-hint', /不补发/);
  await p.$('#policy-discard').click();
  assert.equal(await toggle.isChecked(), true);
  await toggle.uncheck();
  for (const mode of ['always', 'never', 'system']) {
    await p.$(`#policy-mode input[value="${mode}"]`).check();
    assert.equal(await toggle.isVisible(), mode === 'system');
  }
  assert.equal(await toggle.isChecked(), false);
  await p.$('#policy-save').click();
  await p.expectText('#policy-result', '策略已保存。');
  assert.equal((await p.snapshot()).policy.waitForIdle, false);
  await p.page.reload();
  await p.ready();
  await p.expectText('#overview-reason', /不补发/);
  await p.tab('rules');
  assert.equal(await toggle.isChecked(), false);
  assert.equal(await p.$('#policy-save').isDisabled(), true);
});

panelTest('策略校验、加减分钟、失败后重试', {}, async (p) => {
  await p.ready();
  await p.tab('rules');
  await p.$('#policy-orca').fill('121');
  await p.$('#policy-save').click();
  assert.match(await p.text('#policy-result'), /1 到 120/);
  assert.equal(await p.focused(), 'policy-orca');
  assert.deepEqual(p.writes(), []);

  await p.$('#policy-orca').fill('120');
  await p.$('#policy-orca-field [data-step="1"]').click();
  assert.equal(await p.$('#policy-orca').inputValue(), '120');
  await p.$('#policy-orca-field [data-step="-1"]').click();
  assert.equal(await p.$('#policy-orca').inputValue(), '119');

  p.hooks['notify.policy'] = () => { throw new Error('断开'); };
  await p.$('#policy-save').click();
  await p.expectText('#policy-result', /未能确认保存/);
  assert.equal(await p.$('#policy-orca').inputValue(), '119');
  assert.equal(await p.$('#dirty-rules').isVisible(), true);
  delete p.hooks['notify.policy'];
  await p.$('#policy-save').click();
  await p.expectText('#policy-result', '策略已保存。');
  await eventually(async () => assert.equal(await p.focused(), 'policy-result'));
  assert.equal((await p.snapshot()).policy.orcaMinutes, 119);
});

panelTest('保存期间切页，隐藏页面不抢焦点，结果仍可见', {}, async (p) => {
  await p.ready();
  await p.tab('rules');
  await p.$('#policy-mode input[value="always"]').check();
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  p.hooks['notify.policy'] = () => gate;
  await p.$('#policy-save').click();
  await p.expectText('#policy-result', '正在保存…');
  await p.tab('service');
  release();
  await p.expectText('#message', '策略已保存。');
  assert.equal(await p.focused(), 'tab-service');
  assert.deepEqual(await p.visiblePages(), ['service']);
});

panelTest('预览不含凭据，保存服务关闭总开关，清除需二次确认', {}, async (p) => {
  await p.ready();
  await p.tab('service');
  await p.$('#url').fill('https://new.example.test/draft-secret-path');
  await p.$('#headers').fill('{"Authorization":"Basic draft-secret-header"}');
  await p.$('#preview').click();
  await eventually(async () => assert.equal(await p.$('#preview-body').isVisible(), true));
  const offline = p.calls.filter(({ method }) => ['notify.preview', 'notify.sample'].includes(method));
  assert.equal(offline.some(({ method }) => method === 'notify.preview'), true);
  assert.equal(JSON.stringify(offline).includes('draft-secret'), false);
  assert.equal((await p.text('#preview-body')).includes('draft-secret'), false);
  assert.deepEqual(p.writes(), []);

  await p.$('#save').click();
  await p.expectText('#target-result', /总开关已关闭/);
  assert.equal(await p.$('#enabled').isChecked(), false);
  assert.equal(await p.$('#url').inputValue(), '');
  assert.equal(await p.$('#headers').inputValue(), '');
  assert.match(await p.text('#saved-target'), /new\.example\.test/);
  const html = await p.page.content();
  for (const secret of ['draft-secret', SAVED_SECRET, 'saved-path', 'saved-key']) {
    assert.equal(html.includes(secret), false);
  }

  await p.$('#clear').click();
  assert.equal(await p.focused(), 'cancel-clear');
  // 离开页面会收起确认，避免回来后误点。
  await p.tab('overview');
  await p.tab('service');
  assert.equal(await p.$('#confirm').isVisible(), false);
  assert.equal((await p.snapshot()).configured, true);
  await p.$('#clear').click();
  await p.$('#confirm-clear').click();
  await p.expectText('#target-result', /目标已清除/);
  assert.equal((await p.snapshot()).configured, false);
});

panelTest('未配置时引导到服务，拒绝开启', { target: null, config: { ...CONFIG, enabled: false } }, async (p) => {
  await p.ready();
  assert.match(await p.text('#overview-reason'), /尚未配置/);
  await p.$('#enabled').click();
  await p.expectText('#message', /请先保存推送目标/);
  assert.equal(await p.$('#enabled').isChecked(), false);
  assert.deepEqual(p.writes(), []);
  await p.$('#setup button').click();
  assert.deepEqual(await p.visiblePages(), ['service']);
});

for (const [name, options, reason] of [
  ['总开关关闭', { config: { ...CONFIG, enabled: false } }, /总开关已关闭/],
  ['永远不发送', { policy: { ...POLICY, mode: 'never' } }, /永远不发送/],
  ['没有开启类型', { config: { ...CONFIG, attention: false, success: false, failure: false } }, /未开启任何通知类型/],
  ['平台不支持计时', { platform: 'linux' }, /不是 Windows/],
  ['正常发送', {}, /达到条件后/],
]) {
  panelTest(`概览说明实际状态：${name}`, options, async (p) => {
    await p.ready();
    assert.match(await p.text('#overview-reason'), reason);
  });
}

let sampleFails = true;
panelTest('示例失败可重试，不影响其他设置', {
  hooks: { 'notify.sample': () => { if (sampleFails) throw new Error('断开'); } },
}, async (p) => {
  await p.expectText('#overview-sample-result', /示例生成失败/);
  assert.equal(await p.$('#enabled').isEnabled(), true);
  sampleFails = false;
  await p.$('#overview-sample-retry').click();
  await p.ready();
  assert.equal(await p.$('#overview-sample-retry').isVisible(), false);
  assert.equal(await p.text('#overview-sample-result'), '');
});

const COMMANDS = [
  'orca-notify status',
  'orca-notify on',
  'orca-notify off',
  'orca-notify mode always',
  'orca-notify mode orca',
  'orca-notify mode system',
  'orca-notify mute 1h',
  'orca-notify unmute',
];

panelTest('快捷命令可安装、启用、检查、更新和确认卸载，八条模板可手工复制', {
  control: { ...CONTROL, muteUntil: 4_102_444_800_000 },
}, async (p) => {
  await p.ready();
  await p.tab('rules');
  await p.$('#control-details').click();
  assert.deepEqual(await p.$('[data-command]').evaluateAll((nodes) => nodes.map((node) => node.dataset.command)),
    COMMANDS);
  assert.match(await p.text('#control-install-help'), /%LOCALAPPDATA%\\OrcaNotifyBridge.*重启 Orca/);
  assert.match(await p.text('.command-content > .field-label + .muted'), /更多 → 快捷命令 → 新建快捷命令.*终端命令.*全局.*追加 Enter/);

  const firstCopy = p.$('[data-copy-command]').first();
  assert.equal(await firstCopy.textContent(), '选中');
  await firstCopy.click();
  await p.expectText('#control-copy-result', /已选中命令.*Ctrl\+C/);
  assert.equal(await p.page.evaluate(() => getSelection().toString()), COMMANDS[0]);

  await p.$('#control-install').click();
  await p.expectText('#control-result', /已安装.*重启 Orca/);
  assert.equal((await p.snapshot()).control.installed, true);
  assert.equal(await p.text('#control-install'), '更新');

  await p.$('#control-enabled').click();
  await p.expectText('#control-result', /已允许本机当前用户进程控制/);
  await p.$('#control-check').click();
  await p.expectText('#control-result', /连接正常/);
  assert.equal((await p.snapshot()).control.running, true);

  await p.$('#control-install').click();
  await p.expectText('#control-result', /已更新.*重启 Orca/);
  await p.$('#control-uninstall').click();
  assert.equal(await p.$('#control-uninstall-confirm').isVisible(), true);
  assert.equal(await p.focused(), 'control-cancel-uninstall');
  await p.$('#control-confirm-uninstall').click();
  await p.expectText('#control-result', /已卸载.*本机控制已关闭.*静音保持/);
  assert.deepEqual((await p.snapshot()).control,
    { ...CONTROL, installed: false, enabled: false, running: false, muteUntil: 4_102_444_800_000 });
  assert.deepEqual(p.calls.filter(({ method }) => method === 'notify.control').map(({ params }) => params.action),
    ['install', 'enable', 'check', 'install', 'uninstall']);
});

panelTest('静音在顶栏、概览和规则页显示电脑本地时间，并可取消', {
  control: { ...CONTROL, installed: true, enabled: true, running: true, muteUntil: Date.now() + 3_600_000 },
}, async (p) => {
  await p.ready();
  const { muteUntil } = (await p.snapshot()).control;
  const expected = await p.page.evaluate((value) => `静音至 ${new Intl.DateTimeFormat(undefined, {
    year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit',
  }).format(new Date(value))}（电脑本地时间）`, muteUntil);
  assert.equal(await p.text('#summary'), `已开启 · ${expected}`);
  assert.equal(await p.$('#header-unmute').isVisible(), true);
  assert.equal(await p.$('#overview-mute').isVisible(), true);
  assert.equal(await p.text('#overview-mute-until'), expected);
  assert.match(await p.text('#overview-reason'), /静音.*暂不发送/);

  await p.tab('rules');
  assert.equal(await p.text('#mute-state'), '已静音');
  assert.match(await p.text('#mute-description'), /电脑本地时间/);
  await p.$('#rules-unmute').click();
  await p.expectText('#mute-result', '已取消静音。');
  assert.equal((await p.snapshot()).control.muteUntil, 0);
  assert.equal(await p.$('#rules-unmute').isVisible(), false);
  await p.tab('overview');
  assert.equal(await p.$('#overview-mute').isVisible(), false);
});

panelTest('快捷命令失败与成功刷新都保留策略和服务草稿', {
  control: { ...CONTROL, installed: true, enabled: true },
}, async (p) => {
  await p.ready();
  await p.tab('rules');
  await p.$('#policy-mode input[value="system"]').check();
  await p.$('#policy-system').fill('42');
  await p.tab('service');
  await p.$('#url').fill('https://draft.example.test/control');
  await p.tab('rules');
  await p.$('#control-details').click();

  p.hooks['notify.control'] = () => { throw new Error('private-control-detail'); };
  await p.$('#control-check').click();
  await p.expectText('#control-result', /操作失败/);
  assert.equal((await p.page.content()).includes('private-control-detail'), false);
  assert.equal(await p.$('#policy-system').inputValue(), '42');
  await p.tab('service');
  assert.equal(await p.$('#url').inputValue(), 'https://draft.example.test/control');

  delete p.hooks['notify.control'];
  await p.tab('rules');
  await p.$('#control-check').click();
  await p.expectText('#control-result', /连接正常/);
  assert.equal(await p.$('#policy-system').inputValue(), '42');
  await p.tab('service');
  assert.equal(await p.$('#url').inputValue(), 'https://draft.example.test/control');
  assert.equal(await p.$('#dirty-rules').isVisible(), true);
  assert.equal(await p.$('#dirty-service').isVisible(), true);
});

panelTest('手机命令更新策略时保留电脑草稿，过期保存被拒绝', {
  control: { ...CONTROL, installed: true, enabled: true },
}, async (p) => {
  await p.ready();
  await p.tab('rules');
  await p.$('#policy-mode input[value="system"]').check();
  await p.$('#policy-system').fill('42');
  assert.equal((await p.command('mode orca 9')).ok, true);
  await eventually(async () => assert.equal(await p.$('#policy-stale-note').isVisible(), true));

  await p.$('#policy-save').click();
  await p.expectText('#policy-result', /已在别处更改/);
  const sent = p.calls.find(({ method }) => method === 'notify.policy').params;
  assert.equal(sent.basePolicy.orcaMinutes, 3);
  assert.equal(sent.policy.mode, 'system');
  assert.equal(sent.policy.systemMinutes, 42);
  assert.equal((await p.snapshot()).policy.orcaMinutes, 9);
  assert.equal(await p.$('#policy-system').inputValue(), '42');
  assert.equal(await p.$('#dirty-rules').isVisible(), true);
});

panelTest('兼容没有 control 字段的旧快照', { control: null }, async (p) => {
  await p.ready();
  await p.tab('rules');
  await p.$('#control-details').click();
  assert.equal(await p.text('#control-state'), '版本不支持');
  assert.match(await p.text('#control-description'), /当前插件版本未提供/);
  assert.equal(await p.$('#control-install').isDisabled(), true);
  assert.equal(await p.text('#mute-state'), '未静音');
});

for (const width of [240, 320, 360, 560]) {
  panelTest(`${width}px 无横向溢出，固定页头不遮挡焦点`, { width, height: 480 }, async (p) => {
    await p.ready();
    await p.tab('message');
    await p.$('#content-enabled').click();
    await p.$('#style-preset').selectOption('custom');
    await p.tab('service');
    await p.$('#preset').selectOption('custom');
    await p.page.evaluate(() => {
      for (const node of document.querySelectorAll('details')) node.open = true;
    });
    for (const name of PAGES) {
      await p.tab(name);
      const result = await p.page.evaluate(() => {
        const label = (node) => node.id || node.className || node.tagName;
        const wide = [...document.querySelectorAll('body *')].filter((node) => {
          if (node.closest('svg')) return false;
          const box = node.getBoundingClientRect();
          return box.width > 0 && (box.right > innerWidth + 1 || box.left < -1);
        }).map(label);
        if (document.documentElement.scrollWidth > innerWidth) wide.push('document');
        const top = document.getElementById('top').getBoundingClientRect();
        const covered = [...document.querySelectorAll('[role="tabpanel"]:not([hidden]) :is(button,input,select,textarea,summary)')]
          .filter((node) => !node.matches(':disabled') && node.getClientRects().length)
          .reverse()
          .filter((node) => {
            node.focus();
            return node.getBoundingClientRect().top < top.bottom - 1;
          })
          .map(label);
        return { wide, covered };
      });
      assert.deepEqual(result, { wide: [], covered: [] }, name);
    }
  });
}

for (const colorScheme of ['light', 'dark']) {
  panelTest(`跟随 Orca 主题变量：${colorScheme}`, { colorScheme }, async (p) => {
    await p.ready();
    const background = () => p.page.evaluate(() => getComputedStyle(document.body).backgroundColor);
    const accent = () => p.$('#enabled').evaluate((node) => getComputedStyle(node).backgroundColor);
    const fallback = await background();
    const before = await accent();
    // 宿主主题类优先于系统设置。
    await p.page.evaluate((name) => {
      document.documentElement.classList.add(name);
      document.documentElement.style.setProperty('--orca-background', 'rgb(12, 34, 56)');
    }, colorScheme === 'light' ? 'dark' : 'light');
    assert.notEqual(fallback, 'rgb(12, 34, 56)');
    assert.equal(await background(), 'rgb(12, 34, 56)');
    assert.notEqual(await accent(), before);
  });
}
