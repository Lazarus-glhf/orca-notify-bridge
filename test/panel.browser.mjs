// 面板的真实浏览器回归测试，连接真正的 worker，不联网。
// 运行：PLAYWRIGHT_CORE=<playwright-core 绝对目录> CHROME_BIN=<浏览器路径> node --test test/panel.browser.mjs
// 未设置环境变量时整体跳过，npm test 因此不需要外部依赖。
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { after, test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';

import { DEFAULT_CONTENT } from '../src/content.mjs';
import { TOOL_SHA256 } from '../src/control-tool.mjs';
import { DEFAULT_STYLE } from '../src/style.mjs';
import { normalizeTarget } from '../src/transport.mjs';
import { createWorker } from '../src/worker.mjs';

const { PLAYWRIGHT_CORE, CHROME_BIN } = process.env;
const skip = PLAYWRIGHT_CORE && CHROME_BIN ? false : '需要 PLAYWRIGHT_CORE 和 CHROME_BIN';

const ORIGIN = 'http://panel.test';
// 比 Orca 更严格：不允许任何内联脚本或样式。
const CSP = "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; "
  + "base-uri 'none'; form-action 'none'";
const FILES = {
  '/index.html': 'text/html', '/i18n.js': 'text/javascript', '/panel.js': 'text/javascript', '/panel.css': 'text/css',
};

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
const VIEWS = {
  policy: 'rules', filters: 'rules', bot: 'rules', items: 'rules', commands: 'rules', content: 'message', style: 'message',
};
const PARENTS = { items: 'bot' }; // 入口在另一个子页中的页面
const ITEM_KINDS = ['choice', 'reply', 'assigned', 'snooze', 'created', 'done', 'canceled', 'usage']; // 按页面顺序
const allItems = (value) => Object.fromEntries(ITEM_KINDS.map((field) => [field, value]));
const ITEMS = { ...allItems(false), poll: false, interval: 120 };
// Orca Bot 页每个开关下的一句话说明，按 CONFIG 中已开启的类型。
const EFFECTS = {
  reply: '核心 Bot 正常结束时通知，仅提醒状态。',
  replySummary: '核心 Bot 正常结束时通知，可附回复摘要。',
  replyMuted: '核心 Bot 正常结束时不通知，其他结果仍按全局设置。',
  replyClosed: '全局“正常结束”已关闭，不通知。',
  worker: 'Worker 正常结束、执行失败时通知。',
  workerMuted: 'Worker 结束时不再单独通知，“需要处理”不受影响。',
  attention: '核心 Bot 和 Worker 提问或请求授权时通知。',
  attentionMuted: '核心 Bot 和 Worker 提问或请求授权时不通知。',
  attentionClosed: '全局“需要处理”已关闭，核心 Bot 和 Worker 均不通知。',
  blocked: '受全局限制，当前不通知。',
  attentionBlocked: '受全局限制，核心 Bot 和 Worker 均不通知。',
};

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

function fakeOrca({ config, policy, content, target, style }) {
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
  const stored = Object.entries({ config, policy, content, style, orcaLanguage: 'zh-CN' }).filter(([, value]) => value);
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
  omit = [], // 从快照中去掉的字段，模拟旧 worker
  omitTarget = [], // 同上，去掉 target 中的字段
  fetch = async () => { throw new Error('测试不应联网'); }, // 只能传入假实现
  style, noTimeZone = false, // 模拟不支持选择时间标准的旧 worker
  idle, // 检测支持代码，不随运行测试的电脑变化；省略时模拟没有此字段的旧 worker
  // 模拟 worker 的事项通知 { settings, available, state }，不读取真实事项。省略时原样使用 worker 的快照。
  items,
}) {
  browser ??= await createRequire(import.meta.url)(PLAYWRIGHT_CORE)
    .chromium.launch({ executablePath: CHROME_BIN });

  const orca = fakeOrca({ config, policy, content, target, style });
  orca.panels.owner = orca;
  // 控制工具由用户在插件之外安装，测试用 setTool 模拟。
  let tool = control?.installed ? 'ready' : 'missing';
  let command;
  if (control) await orca.storage.set('quickControl', { enabled: control.enabled, muteUntil: control.muteUntil });
  const create = () => createWorker(orca, {
    bridge: {
      available: control?.available ?? false,
      inspect: async () => tool,
      verify: async () => tool,
      async start(handle) { command = handle; },
      stop() { command = undefined; },
      running: () => Boolean(command),
      async check() { assert.equal((await command('status')).ok, true); },
    },
    startMonitor: () => () => {},
    readReply: async () => '',
    readBotWorker: async () => 'unknown',
    fetch,
  });
  let worker = create();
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
    const snapshot = ({ control: state, ...next }) => ({
      ...Object.fromEntries(Object.entries(next).filter(([key]) => !omit.includes(key))),
      target: Object.fromEntries(Object.entries(next.target).filter(([key]) => !omitTarget.includes(key))),
      ...(noTimeZone && { content: { ...next.content, timeZone: undefined } }),
      ...(items && { itemSettings: { ...items.settings }, itemAvailable: items.available, itemState: items.state }),
      platform, idle, ...(control && { control: state }) });
    if (value?.snapshot) return { ...value, snapshot: snapshot(value.snapshot) };
    return value?.config ? snapshot(value) : value;
  };
  await page.exposeFunction('testRequest', async (method, params) => {
    calls.push({ method, params });
    const hooked = await hooks[method]?.(params);
    if (hooked !== undefined) return adapt(hooked);
    if (items && method === 'notify.bot' && params.key === 'itemSettings') {
      items.settings = { ...items.settings, [params.field]: params.value };
      return adapt({ ok: true, snapshot: await orca.handlers.get('notify.snapshot')() });
    }
    return adapt(await orca.handlers.get(method)(params));
  });
  await page.addInitScript(() => {
    // Orca 的插件 iframe 是 opaque origin，访问浏览器存储会抛错。
    for (const name of ['localStorage', 'sessionStorage']) {
      Object.defineProperty(window, name, {
        get() { throw new DOMException('denied', 'SecurityError'); },
      });
    }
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
  const open = async (name) => {
    const owner = VIEWS[name];
    if (!await $(`#page-${owner}`).isVisible()) await $(`#tab-${owner}`).click();
    if (await $(`#view-${name}`).isVisible()) return;
    if (PARENTS[name]) await open(PARENTS[name]);
    else {
      while (!await $(`#home-${owner}`).isVisible()) {
        await $(`#page-${owner} .view:not([hidden]) [data-back]`).click();
      }
    }
    await $(`#open-${name}`).click();
    assert.equal(await $(`#view-${name}`).isVisible(), true);
  };
  return {
    page, calls, hooks, problems, $, text, command: (cmd) => command(cmd), items,
    /** 模拟其他窗口更改设置后，worker 推送新的快照。 */
    push: async () => orca.post('notify.changed', await orca.handlers.get('notify.snapshot')()),
    setTool: (state) => { tool = state; },
    writes: () => calls.filter(({ method }) => WRITES.includes(method)),
    handle: (method, params) => orca.handlers.get(method)(params),
    snapshot: async () => adapt(await orca.handlers.get('notify.snapshot')()),
    tab: (name) => $(`#tab-${name}`).click(),
    /** 像用户一样进入二级页面：切到所属标签，必要时先返回，再点入口。 */
    open,
    scrollY: () => page.evaluate(() => window.scrollY),
    /** 用同一份存储重启 worker，再重新打开面板。 */
    restart: async () => {
      worker.stop();
      worker = create();
      await worker.start();
      await page.reload();
    },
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
  await p.open('style');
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
  await p.$('#sample-conditions > summary').click();
  await p.$('#style-kind').selectOption('success');
  await p.open('style');
  await p.$('#style-preset').selectOption('custom');
  await p.$('#style-body').fill('{{reply}}');
  await p.$('#style-keyword').fill('');
  await eventually(async () => {
    const body = await p.text('#style-sample-body');
    assert.match(body, /定时批量作业/);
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
  await p.open('style');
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
      assert.equal(await p.$('#view-style [aria-invalid]').count(), 1);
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

panelTest('别名为空或自定义模板含 {{device}} 时，别名位置不可选也不显示', {}, async (p) => {
  await p.ready();
  await p.open('style');
  const enabled = (expected) => eventually(async () => {
    assert.equal(await p.$('#style-position').isEnabled(), expected);
    assert.equal(await p.$('#style-position').isVisible(), expected);
  });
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
    assert.equal(await p.$('#style-placed-note').isVisible(), true);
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
  await p.open('style');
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

panelTest('静音 Worker 结束通知默认关闭，即时保存，不影响策略草稿，失败时回到原值', {}, async (p) => {
  await p.ready();
  await p.open('policy');
  await p.$('#policy-orca').fill('42');
  await p.open('bot');
  const toggle = p.$('#workers-mute');
  assert.equal(await toggle.isChecked(), false);

  await toggle.click();
  await p.expectText('#workers-result', '已保存。');
  assert.equal((await p.snapshot()).muteBotWorkers, true);
  assert.deepEqual((await p.snapshot()).config, CONFIG);
  assert.equal(await p.$('#policy-orca').inputValue(), '42');

  p.hooks['notify.workers'] = () => { throw new Error('private-detail'); };
  await toggle.click();
  await p.expectText('#workers-result', /未能确认保存/);
  assert.equal(await toggle.isChecked(), true);
  assert.equal((await p.page.content()).includes('private-detail'), false);
  delete p.hooks['notify.workers'];

  await toggle.click();
  await p.expectText('#workers-result', '已保存。');
  assert.equal((await p.snapshot()).muteBotWorkers, false);
  await p.handle('notify.workers', { mute: true }); // 其他窗口修改
  await eventually(async () => assert.equal(await toggle.isChecked(), true));
  assert.deepEqual(p.writes(), []);
});

panelTest('核心回复和需要处理可单独静音，支持键盘，即时保存，不改全局类型和草稿', {}, async (p) => {
  await p.ready();
  await p.open('policy');
  await p.$('#policy-orca').fill('42');
  await p.open('content');
  await p.$('#content-enabled').click();
  await p.open('bot');
  for (const name of ['replies', 'workers', 'attention']) {
    assert.equal(await p.$(`#${name}-mute`).isChecked(), false);
  }
  assert.equal(await p.text('#effect-reply'), EFFECTS.reply);
  assert.equal(await p.text('#effect-worker'), EFFECTS.worker);
  assert.equal(await p.text('#effect-attention'), EFFECTS.attention);

  await p.$('#replies-mute').click();
  await p.expectText('#replies-result', '已保存。');
  await p.expectText('#effect-reply', EFFECTS.replyMuted);
  await p.$('#attention-mute').focus();
  await p.page.keyboard.press('Space');
  await p.expectText('#attention-result', '已保存。');
  await p.expectText('#effect-attention', EFFECTS.attentionMuted);
  await eventually(async () => assert.equal(await p.focused(), 'attention-mute'));
  assert.equal(await p.text('#replies-result'), ''); // 只保留最近一次结果

  const saved = await p.snapshot();
  assert.deepEqual([saved.muteBotReplies, saved.muteBotWorkers, saved.muteBotAttention], [true, false, true]);
  assert.deepEqual(saved.config, CONFIG);
  assert.equal(await p.text('#bot-entry'), '已静音：核心回复、提问与授权');
  assert.equal(await p.$('#policy-orca').inputValue(), '42');
  assert.equal(await p.$('#content-enabled').isChecked(), true);
  assert.deepEqual(p.calls.filter(({ method }) => method === 'notify.bot').map(({ params }) => params),
    [{ key: 'muteBotReplies', mute: true, firstTip: true },
      { key: 'muteBotAttention', mute: true, firstTip: true }]);

  // 重新打开面板后仍保留。
  await p.page.reload();
  await p.ready();
  await p.open('bot');
  assert.equal(await p.$('#replies-mute').isChecked(), true);
  assert.equal(await p.$('#attention-mute').isChecked(), true);
  assert.deepEqual(p.writes(), []);
});

for (const width of [240, 360]) {
  panelTest(`${width}px 各页帮助默认收起，点击和键盘可切换，Esc 先收起帮助，不写设置`, { width }, async (p) => {
    await p.ready();
    const before = await p.snapshot();
    for (const name of [...Object.keys(VIEWS), 'service']) {
      if (VIEWS[name]) await p.open(name);
      else await p.tab(name);
      const button = p.$(`[aria-controls="${name}-help"]`);
      const expectOpen = async (expected) => {
        assert.equal(await button.getAttribute('aria-expanded'), String(expected), name);
        assert.equal(await p.$(`#${name}-help`).isVisible(), expected, name);
        const transform = await button.locator('.chevron').evaluate((node) => getComputedStyle(node).transform);
        assert.equal(transform !== 'none', expected, name);
      };
      const focused = () => button.evaluate((node) => node === document.activeElement);
      await expectOpen(false);
      // 按钮在页头右侧，且只占一行。
      const layout = await button.evaluate((node) => {
        const box = node.getBoundingClientRect();
        return { height: box.height, left: box.left, right: innerWidth - box.right };
      });
      assert.ok(layout.height < 36, `${name} 帮助按钮高 ${layout.height}px`);
      assert.ok(layout.right < layout.left, `${name} 帮助按钮应靠右`);

      await button.click();
      await expectOpen(true);
      const overflow = await p.page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
      assert.ok(overflow <= 0, `${name} 横向溢出 ${overflow}px`);
      await button.click();
      await expectOpen(false);

      await button.focus();
      await p.page.keyboard.press('Enter');
      await expectOpen(true);
      await p.page.keyboard.press('Space');
      await expectOpen(false);
      assert.equal(await focused(), true);

      await p.page.keyboard.press('Space');
      await p.page.keyboard.press('Tab'); // 焦点移到别处后，Esc 仍能收起并回到按钮
      await p.page.keyboard.press('Escape');
      await expectOpen(false);
      assert.equal(await focused(), true);
      assert.equal(await button.isVisible(), true, `${name} 不应离开当前页面`);
    }
    assert.deepEqual(p.calls.filter(({ method }) => !['notify.snapshot', 'notify.sample'].includes(method)), []);
    assert.deepEqual(await p.snapshot(), before);
  });
}

panelTest('切换三项静音不改变帮助的展开状态，切换标签后仍保留', {}, async (p) => {
  await p.ready();
  await p.open('bot');
  for (const open of [false, true]) {
    if (open) await p.$('[aria-controls="bot-help"]').click();
    for (const name of ['replies', 'workers', 'attention']) {
      const toggle = p.$(`#${name}-mute`);
      await toggle.click();
      await p.expectText(`#${name}-result`, '已保存。');
      await eventually(async () => assert.equal(await toggle.isEnabled(), true));
      assert.equal(await toggle.isChecked(), !open);
      assert.equal(await p.$('#workers-privacy').isVisible(), open, name);
    }
  }
  await p.tab('service');
  await p.tab('rules');
  assert.equal(await p.$('#bot-help').isVisible(), true);
});

panelTest('首次手动开启 Bot 静音成功时提示一次，不打断操作，重新打开后不再出现', {}, async (p) => {
  await p.ready();
  await p.open('bot');
  const tip = () => p.text('#bot-tip');
  // 保存失败不提示，也不算已配置。
  p.hooks['notify.bot'] = () => ({ ok: false, error: '保存失败' });
  await p.$('#replies-mute').click();
  await p.expectText('#replies-result', '保存失败');
  assert.equal(await tip(), '');
  delete p.hooks['notify.bot'];

  await p.$('#replies-mute').focus();
  await p.page.keyboard.press('Space');
  await p.expectText('#bot-tip', /本机查询可能返回其他工作区的正文.*帮助/);
  await eventually(async () => assert.equal(await p.focused(), 'replies-mute'));
  assert.deepEqual(p.calls.filter(({ method }) => method === 'notify.bot').at(-1).params,
    { key: 'muteBotReplies', mute: true, firstTip: true });
  assert.deepEqual(p.writes(), []);

  // 离开后收起，再次开启其他项也不再提示。
  await p.page.keyboard.press('Escape');
  await p.open('bot');
  assert.equal(await tip(), '');
  await p.$('#attention-mute').click();
  await p.expectText('#attention-result', '已保存。');
  assert.equal(await tip(), '');

  await p.page.reload();
  await p.ready();
  await p.open('bot');
  assert.equal(await tip(), '');
  await p.$('#workers-mute').click();
  await p.expectText('#workers-result', '已保存。');
  assert.equal(await tip(), '');
});

panelTest('浏览器存储不可用时只提示一次，全部关闭并重启 worker 后也不重复', {}, async (p) => {
  await p.ready();
  assert.deepEqual(await p.page.evaluate(() => ['localStorage', 'sessionStorage'].map((name) => {
    try {
      return Boolean(window[name]);
    } catch (error) {
      return error.name;
    }
  })), ['SecurityError', 'SecurityError']);
  await p.open('bot');
  await p.$('#replies-mute').click();
  await p.expectText('#bot-tip', /本机查询/);
  await p.page.keyboard.press('Escape');
  await p.open('bot');
  await p.$('#workers-mute').click();
  await p.expectText('#workers-result', '已保存。');
  assert.equal(await p.text('#bot-tip'), '');

  for (const name of ['replies', 'workers']) {
    await eventually(async () => assert.equal(await p.$(`#${name}-mute`).isEnabled(), true));
    await p.$(`#${name}-mute`).click();
    await p.expectText(`#${name}-result`, '已保存。');
  }
  const off = await p.snapshot();
  assert.deepEqual([off.muteBotReplies, off.muteBotWorkers, off.muteBotAttention], [false, false, false]);

  await p.restart();
  await p.ready();
  await p.open('bot');
  for (const name of ['attention', 'replies']) {
    assert.equal(await p.$(`#${name}-mute`).isChecked(), false);
    await p.$(`#${name}-mute`).click();
    await p.expectText(`#${name}-result`, '已保存。');
    assert.equal(await p.text('#bot-tip'), '');
    await eventually(async () => assert.equal(await p.$(`#${name}-mute`).isEnabled(), true));
  }
});

panelTest('其他窗口或旧面板已设置过静音时，关闭和再次开启都不提示', {}, async (p) => {
  await p.ready();
  await p.open('bot');
  const toggle = p.$('#workers-mute');
  await p.handle('notify.workers', { mute: true });
  await eventually(async () => assert.equal(await toggle.isChecked(), true));
  assert.equal(await p.text('#bot-tip'), '');
  for (const expected of [false, true]) {
    await toggle.click();
    await p.expectText('#workers-result', '已保存。');
    await eventually(async () => assert.equal(await toggle.isEnabled(), true));
    assert.equal(await toggle.isChecked(), expected);
    assert.equal(await p.text('#bot-tip'), '');
  }
});

panelTest('等待风险只在静音提问与授权时出现，关闭后读屏也不会读到', {}, async (p) => {
  await p.ready();
  await p.open('bot');
  const risk = p.$('#attention-risk');
  assert.equal(await risk.isVisible(), false);
  assert.equal(await p.text('#attention-risk'), '');
  await p.$('#workers-mute').click();
  await p.expectText('#workers-result', '已保存。');
  assert.equal(await risk.isVisible(), false);
  await p.$('#attention-mute').click();
  await p.expectText('#attention-risk', /任务可能一直等你处理/);
  assert.equal(await risk.isVisible(), true);
  await p.$('#attention-mute').click();
  await p.expectText('#attention-risk', '');
  assert.equal(await risk.isVisible(), false);
});

for (const colorScheme of ['light', 'dark']) {
  panelTest(`360x720 的 Orca Bot 页一屏显示，三项全开和首次提示时也不滚动：${colorScheme}`, { colorScheme }, async (p) => {
    await p.ready();
    await p.open('bot');
    const fits = async (state) => {
      const extra = await p.page.evaluate(() => document.documentElement.scrollHeight - innerHeight);
      assert.ok(extra <= 0, `${state}超出 ${extra}px`);
      assert.equal(await p.$('#bot-content').isVisible(), true);
    };
    await fits('默认');
    for (const name of ['replies', 'workers', 'attention']) {
      await p.$(`#${name}-mute`).click();
      await p.expectText(`#${name}-result`, '已保存。');
    }
    assert.notEqual(await p.text('#bot-tip'), '');
    await fits('三项全开');
  });
}

// ---- 事项通知 ----

/** 每个用例使用独立的模拟状态。 */
const itemState = (settings = {}, state = 'off', available = true) => (
  { settings: { ...ITEMS, ...settings }, available, state });
const itemCalls = (p) => p.calls.filter(({ method, params }) => method === 'notify.bot' && params.key === 'itemSettings')
  .map(({ params }) => params);

panelTest('事项通知默认全关，各项独立即时保存，不改会话静音，入口显示摘要，重新打开后保留', {
  items: itemState(),
}, async (p) => {
  await p.ready();
  await p.open('bot');
  assert.equal(await p.text('#items-entry'), '未开启');
  assert.equal(await p.text('#bot-entry'), '跟随全局通知设置');
  await p.open('items');
  assert.equal(await p.focused(), 'items-title');
  for (const field of [...ITEM_KINDS, 'poll']) {
    assert.equal(await p.$(`#item-${field}`).isChecked(), false, field);
  }
  assert.equal(await p.$('#items-note').isVisible(), false);
  assert.match(await p.text('#item-state'), /未开启任何类别，不查询/);
  // 只有暂缓到期需要说明，其余各行不重复套话。
  for (const field of ITEM_KINDS) {
    assert.equal(await p.$(`#item-${field}-effect`).isVisible(), field === 'snooze', field);
  }
  assert.match(await p.text('#item-snooze-effect'), /仍需你处理时提醒一次.*心跳关闭时.*下次会话更新/);

  p.items.state = 'events';
  await p.$('#item-choice').focus();
  await p.page.keyboard.press('Space');
  await p.expectText('#item-choice-result', '已保存。');
  await eventually(async () => assert.equal(await p.focused(), 'item-choice'));
  assert.match(await p.text('#item-state'), /等待会话更新，不定时查询/);
  await p.$('#item-created').click();
  await p.expectText('#item-created-result', '已保存。');
  assert.equal(await p.text('#item-choice-result'), ''); // 只保留最近一次结果
  assert.deepEqual(itemCalls(p), [
    { key: 'itemSettings', field: 'choice', value: true }, { key: 'itemSettings', field: 'created', value: true },
  ]);
  assert.equal(await p.$('#item-reply').isChecked(), false);
  const saved = await p.snapshot();
  assert.deepEqual([saved.muteBotReplies, saved.muteBotWorkers, saved.muteBotAttention], [false, false, false]);
  assert.deepEqual(saved.config, CONFIG);

  await p.page.keyboard.press('Escape');
  assert.equal(await p.focused(), 'open-items');
  assert.equal(await p.text('#items-entry'), '选择、创建');
  await p.page.reload();
  await p.ready();
  await p.tab('rules');
  assert.equal(await p.text('#bot-entry'), '跟随全局通知设置 · 事项通知已开启');
  await p.open('items');
  assert.equal(await p.$('#item-created').isChecked(), true);
  assert.equal(await p.$('#item-choice').isChecked(), true);
  assert.deepEqual(p.writes(), []);
});

panelTest('八项事项通知逐项开关，每次只提交一个字段，不影响其他项', { items: itemState({}, 'events') }, async (p) => {
  await p.ready();
  await p.open('items');
  const checked = () => Promise.all(ITEM_KINDS.map((field) => p.$(`#item-${field}`).isChecked()));
  const toggle = async (field) => {
    await eventually(async () => assert.equal(await p.$(`#item-${field}`).isEnabled(), true));
    await p.$(`#item-${field}`).focus();
    await p.page.keyboard.press('Space');
    await p.expectText(`#item-${field}-result`, '已保存。');
  };
  for (const [index, field] of ITEM_KINDS.entries()) {
    await toggle(field);
    assert.deepEqual(await checked(), ITEM_KINDS.map((_, other) => other <= index), field);
  }
  assert.deepEqual(itemCalls(p), ITEM_KINDS.map((field) => ({ key: 'itemSettings', field, value: true })));
  assert.equal(await p.text('#items-entry'), '已开启 8 项');
  for (const field of ['choice', 'reply', 'created', 'done', 'canceled']) await toggle(field);
  assert.equal(await p.text('#items-entry'), '转交、暂缓到期、用量限制');
  assert.deepEqual((await p.snapshot()).config, CONFIG);
  assert.deepEqual(p.writes(), []);
});

panelTest('只有旧的五个字段时，原有选择保留且可修改，新增各项停用并说明', {
  items: { settings: { created: true, choice: false, reply: true, poll: true, interval: 300 }, available: true, state: 'polling' },
}, async (p) => {
  await p.ready();
  await p.open('items');
  assert.equal(await p.text('#items-entry'), '回复、创建 · 每 300 秒');
  assert.equal(await p.$('#items-note').isVisible(), false);
  for (const field of ITEM_KINDS) {
    const old = ['created', 'choice', 'reply'].includes(field);
    assert.equal(await p.$(`#item-${field}`).isEnabled(), old, field);
    assert.equal(await p.$(`#item-${field}`).isChecked(), ['created', 'reply'].includes(field), field);
    assert.equal(await p.text(`#item-${field}-effect`), old ? '' : '当前版本不支持', field);
  }
  assert.equal(await p.$('#item-interval').inputValue(), '300');
  await p.$('#item-choice').click();
  await p.expectText('#item-choice-result', '已保存。');
  assert.equal(await p.text('#items-entry'), '选择、回复、创建 · 每 300 秒');
});

panelTest('事项通知子页返回 Orca Bot，再返回规则，切换标签后仍停留在原处', { items: itemState() }, async (p) => {
  await p.ready();
  for (const leave of ['button', 'escape']) {
    await p.open('items');
    assert.equal((await p.$('#view-items [data-back]').textContent()).trim(), 'Orca Bot');
    if (leave === 'button') await p.$('#view-items [data-back]').click();
    else await p.page.keyboard.press('Escape');
    assert.equal(await p.$('#view-bot').isVisible(), true);
    assert.equal(await p.focused(), 'open-items');
  }
  await p.page.keyboard.press('Escape');
  assert.equal(await p.$('#home-rules').isVisible(), true);
  assert.equal(await p.focused(), 'open-bot');
  await p.open('items');
  await p.tab('service');
  await p.tab('rules');
  assert.equal(await p.$('#view-items').isVisible(), true);
  await p.tab('rules');
  assert.equal(await p.$('#home-rules').isVisible(), true);
  assert.deepEqual(itemCalls(p), []); // 打开和切换页面不写入
});

panelTest('心跳默认收起且关闭，说明仅由会话更新触发；开启后可改间隔，无效值不提交', {
  items: itemState({ choice: true }, 'events'),
}, async (p) => {
  await p.ready();
  await p.open('items');
  assert.equal(await p.$('#item-poll').isVisible(), false);
  assert.equal(await p.text('#item-timing-value'), '已关闭');
  await p.$('#item-timing > summary').focus();
  await p.page.keyboard.press('Enter');
  assert.match(await p.text('#item-poll-effect'), /只在.*会话更新后查询.*打开面板、更改设置或重启都不会查询/);
  const interval = p.$('#item-interval');
  assert.equal(await interval.inputValue(), '120');
  assert.equal(await interval.isDisabled(), true);
  assert.equal(await p.$('#item-interval-save').isDisabled(), true);

  p.items.state = 'polling';
  await p.$('#item-poll').click();
  await p.expectText('#item-poll-result', '已保存。');
  assert.match(await p.text('#item-poll-effect'), /每 120 秒/);
  assert.equal(await p.text('#item-snooze-effect'), '到期后仍需你处理时提醒一次。');
  assert.equal(await p.text('#item-timing-value'), '每 120 秒');
  assert.match(await p.text('#item-state'), /每 120 秒查询一次/);
  await eventually(async () => assert.equal(await interval.isEnabled(), true));

  const before = itemCalls(p).length;
  for (const value of ['29', '3601', '30.5', '']) {
    await interval.fill(value);
    await p.$('#item-interval-save').click();
    await p.expectText('#item-interval-result', /30 到 3600 的整数秒/);
    assert.equal(await interval.getAttribute('aria-invalid'), 'true');
    assert.equal(await p.focused(), 'item-interval');
  }
  assert.equal(itemCalls(p).length, before);

  await interval.fill('300');
  assert.equal(await interval.getAttribute('aria-invalid'), null);
  await p.page.keyboard.press('Enter');
  await p.expectText('#item-interval-result', '已保存。');
  assert.deepEqual(itemCalls(p).at(-1), { key: 'itemSettings', field: 'interval', value: 300 });
  assert.equal(await p.text('#item-timing-value'), '每 300 秒');
  assert.equal(await p.$('#item-interval-save').isDisabled(), true);
  assert.equal(await p.$('#item-interval-discard').isVisible(), false);

  await p.page.reload();
  await p.ready();
  await p.open('items');
  assert.equal(await interval.inputValue(), '300');
  assert.equal(await p.$('#item-poll').isChecked(), true);
});

panelTest('间隔草稿在推送、切页、切换语言和开关心跳后保留并标记，放弃后恢复最新值', {
  items: itemState({ reply: true, poll: true }, 'polling'),
}, async (p) => {
  await p.ready();
  await p.open('items');
  await p.$('#item-timing > summary').click();
  const interval = p.$('#item-interval');
  await interval.fill('45');
  p.items.settings.interval = 600; // 其他窗口修改
  await p.push();
  await p.expectText('#item-timing-value', '每 600 秒');
  assert.equal(await interval.inputValue(), '45');
  await p.$('#item-choice').click();
  await p.expectText('#item-choice-result', '已保存。');
  assert.equal(await interval.inputValue(), '45');

  await p.tab('overview');
  assert.equal(await p.$('#dirty-rules').isVisible(), true);
  assert.match(await p.text('#overview-drafts'), /规则页有未保存/);
  await p.handle('notify.language', { language: 'en' });
  await p.expectText('#items-title', 'Item alerts');
  await p.handle('notify.language', { language: 'zh-CN' });
  await p.expectText('#items-title', '事项通知');
  await p.tab('rules');
  assert.equal(await interval.inputValue(), '45');
  assert.equal(await p.$('#draft-interval').isVisible(), true);
  await p.page.keyboard.press('Escape');
  assert.equal(await p.$('#draft-items').isVisible(), true);
  await p.page.keyboard.press('Escape');
  assert.equal(await p.$('#draft-bot').isVisible(), true);

  await p.open('items');
  await p.$('#item-poll').click();
  await p.expectText('#item-poll-result', '已保存。');
  assert.equal(await interval.isDisabled(), true);
  assert.equal(await interval.inputValue(), '45');
  assert.equal(await p.$('#item-interval-save').isDisabled(), true);
  await p.$('#item-interval-discard').click();
  assert.equal(await interval.inputValue(), '600');
  assert.equal(await p.$('#dirty-rules').isVisible(), false);
  assert.equal(itemCalls(p).some(({ field }) => field === 'interval'), false);
});

panelTest('事项通知保存失败时开关回到原值，间隔草稿保留，不显示底层错误，可以重试', {
  items: itemState({ poll: true }),
}, async (p) => {
  await p.ready();
  await p.open('items');
  const toggle = p.$('#item-reply');
  p.hooks['notify.bot'] = () => ({ ok: false, error: '保存 Bot 通知设置失败' });
  await toggle.click();
  await p.expectText('#item-reply-result', '保存 Bot 通知设置失败');
  await eventually(async () => assert.equal(await toggle.isChecked(), false));
  p.hooks['notify.bot'] = () => { throw new Error('private-detail'); };
  await eventually(async () => assert.equal(await toggle.isEnabled(), true));
  await toggle.click();
  await p.expectText('#item-reply-result', /未能确认保存/);
  await eventually(async () => assert.equal(await toggle.isChecked(), false));

  await p.$('#item-timing > summary').click();
  await eventually(async () => assert.equal(await p.$('#item-interval').isEnabled(), true));
  await p.$('#item-interval').fill('60');
  await p.$('#item-interval-save').click();
  await p.expectText('#item-interval-result', /未能确认保存/);
  assert.equal(await p.$('#item-interval').inputValue(), '60');
  assert.equal(await p.text('#item-timing-value'), '每 120 秒');
  assert.equal((await p.page.content()).includes('private-detail'), false);

  delete p.hooks['notify.bot'];
  await eventually(async () => assert.equal(await p.$('#item-interval-save').isEnabled(), true));
  await p.$('#item-interval-save').click();
  await p.expectText('#item-interval-result', '已保存。');
  await eventually(async () => assert.equal(await p.focused(), 'item-interval-result'));
  await toggle.click();
  await p.expectText('#item-reply-result', '已保存。');
  assert.equal(await toggle.isChecked(), true);
});

panelTest('事项保存期间离开子页，结果在页头提示', { items: itemState() }, async (p) => {
  await p.ready();
  await p.open('items');
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  p.hooks['notify.bot'] = () => gate;
  await p.$('#item-created').click();
  await p.expectText('#item-created-result', '正在保存…');
  await p.page.keyboard.press('Escape');
  release();
  await p.expectText('#message', '事项通知设置已保存。');
  assert.equal(await p.focused(), 'open-items');
});

panelTest('事项通知说明实际效果：不受会话静音和全局类型影响，受规则预设和总拦截限制，并显示各种查询状态', {
  items: itemState({ created: true, choice: true, reply: true }, 'events'),
}, async (p) => {
  await p.ready();
  await p.open('items');
  const effects = async (expected) => {
    for (const field of ['created', 'choice', 'reply', 'done', 'canceled', 'usage']) {
      await p.expectText(`#item-${field}-effect`, expected[field] ?? '');
    }
  };
  await p.handle('notify.bot', { key: 'muteBotAttention', mute: true });
  await p.expectText('#bot-entry', '已静音：提问与授权 · 事项通知已开启');
  await effects({});

  // 会话类型全部关闭后，会话不再通知，事项照常，概览不能说不会发送。
  const none = { ...CONFIG, attention: false, success: false, failure: false };
  await p.handle('notify.configure', { config: none });
  await p.expectText('#effect-note', /未开启任何通知类型，不会发送/);
  assert.equal(await p.$('#items-note').isVisible(), false);
  await effects({});
  assert.doesNotMatch(await p.text('#overview-reason'), /不会发送/);
  assert.equal(await p.text('#summary'), '已开启 · Apprise');

  const { rules } = await p.snapshot();
  assert.equal((await p.handle('notify.rules', { rules: { ...rules, preset: 'attention' } })).ok, true);
  await effects({ created: '规则预设不含“正常结束”，不通知。' });
  assert.equal(await p.$('#item-created-effect').isVisible(), true);
  assert.equal(await p.$('#items-note').isVisible(), false);
  Object.assign(p.items.settings, { done: true, canceled: true });
  await p.push();
  await effects({
    created: '规则预设不含“正常结束”，不通知。', done: '规则预设不含“正常结束”，不通知。', canceled: '规则预设不含“取消”，不通知。',
  });
  // 已开启的事项都被预设排除时，概览仍说明不会发送。
  Object.assign(p.items.settings, { choice: false, reply: false });
  await p.push();
  await p.expectText('#overview-reason', '未开启任何通知类型，不会发送');
  Object.assign(p.items.settings, { choice: true, reply: true, done: false, canceled: false });
  await p.handle('notify.configure', { config: CONFIG });

  for (const [state, poll, expected] of [
    ['error', false, /最近一次查询失败.*会话更新时重试/], ['error', true, /最近一次查询失败.*下次查询时重试/],
    ['paused', false, /已暂停/], ['secret-state', false, /^$/],
  ]) {
    p.items.state = state;
    p.items.settings.poll = poll;
    await p.push();
    await p.expectText('#item-state', expected);
    assert.equal(await p.text('#items-entry'), `选择、回复、创建${
      state === 'error' ? ' · 查询失败' : poll ? ' · 每 120 秒' : ''}`);
  }
  assert.doesNotMatch(await p.text('#panel'), /secret-state/);

  await p.handle('notify.configure', { config: { ...CONFIG, enabled: false } });
  await p.expectText('#items-note', /总开关已关闭，不会发送/);
  assert.equal(await p.$('#items-note').isVisible(), true);
  assert.equal(await p.text('#item-reply-effect'), ''); // 原因只在页首说明一次
  await p.handle('notify.configure', { config: CONFIG });
  await p.expectText('#items-note', '');
  assert.equal((await p.handle('notify.policy', { policy: { ...(await p.snapshot()).policy, mode: 'never' } })).ok, true);
  await p.expectText('#items-note', '策略为永远不发送。');
});

panelTest('不支持的平台说明原因，不能开启，已开启的仍可关闭', {
  platform: 'linux', idle: { orca: 'ok', system: 'ok' }, items: itemState({ choice: true, poll: true }, 'off', false),
}, async (p) => {
  await p.ready();
  await p.open('bot');
  assert.equal(await p.text('#items-entry'), '当前系统不支持');
  await p.open('items');
  assert.match(await p.text('#items-note'), /当前系统不支持.*Windows/);
  await p.$('#item-timing > summary').click();
  for (const field of [...ITEM_KINDS, 'poll', 'interval']) {
    assert.equal(await p.$(`#item-${field}`).isDisabled(), !['choice', 'poll'].includes(field), field);
  }
  await p.$('#item-choice').click();
  await p.expectText('#item-choice-result', '已保存。');
  assert.equal(await p.$('#item-choice').isDisabled(), true);
});

panelTest('旧 worker 没有事项字段时说明版本不支持，会话静音仍可用', {
  omit: ['itemSettings', 'itemAvailable', 'itemState'],
}, async (p) => {
  await p.ready();
  await p.open('items');
  assert.match(await p.text('#items-note'), /当前插件版本不支持事项通知/);
  await p.$('#item-timing > summary').click();
  for (const field of [...ITEM_KINDS, 'poll', 'interval']) {
    assert.equal(await p.$(`#item-${field}`).isDisabled(), true, field);
  }
  assert.equal(await p.$('#dirty-rules').isVisible(), false);
  await p.open('bot');
  assert.equal(await p.text('#items-entry'), '当前版本不支持');
  await p.$('#attention-mute').click();
  await p.expectText('#attention-result', '已保存。');
});

panelTest('360x720 的事项通知页八项一屏显示，展开心跳后只需少量滚动，键盘可到达且不被页头遮挡', {
  items: itemState({ ...allItems(true), poll: true }, 'polling'),
}, async (p) => {
  await p.ready();
  await p.open('items');
  const extra = () => p.page.evaluate(() => document.documentElement.scrollHeight - innerHeight);
  assert.ok(await extra() <= 0, `超出 ${await extra()}px`);
  p.items.settings.poll = false; // 暂缓说明更长
  await p.push();
  await p.expectText('#item-timing-value', '已关闭');
  assert.ok(await extra() <= 0, `关闭心跳时超出 ${await extra()}px`);
  p.items.settings.poll = true;
  await p.push();
  await p.expectText('#item-timing-value', '每 120 秒');

  await p.$('#item-timing > summary').click();
  assert.ok(await extra() <= 160, `展开后超出 ${await extra()}px`);
  await p.$('#item-interval').fill('90');
  for (const id of ['item-interval-save', 'item-choice']) {
    await p.$(`#${id}`).focus();
    const [top, bottom] = await p.page.evaluate((name) => {
      const box = document.getElementById(name).getBoundingClientRect();
      return [box.top - document.getElementById('top').getBoundingClientRect().bottom, innerHeight - box.bottom];
    }, id);
    assert.ok(top >= 0 && bottom >= 0, `${id} 被遮挡：${top}, ${bottom}`);
  }
});

panelTest('Bot 专属设置保存失败时开关回到原值，不显示底层错误，可以重试', {}, async (p) => {
  await p.ready();
  await p.open('bot');
  const toggle = p.$('#attention-mute');
  p.hooks['notify.bot'] = () => ({ ok: false, error: '保存 Bot 通知设置失败' });
  await toggle.click();
  await p.expectText('#attention-result', '保存 Bot 通知设置失败');
  await eventually(async () => assert.equal(await toggle.isChecked(), false));
  p.hooks['notify.bot'] = () => { throw new Error('private-detail'); };
  await toggle.click();
  await p.expectText('#attention-result', /未能确认保存/);
  await eventually(async () => assert.equal(await toggle.isChecked(), false));
  assert.equal((await p.page.content()).includes('private-detail'), false);
  assert.equal(await p.text('#effect-attention'), EFFECTS.attention);
  delete p.hooks['notify.bot'];
  await eventually(async () => assert.equal(await toggle.isEnabled(), true));
  await toggle.click();
  await p.expectText('#effect-attention', EFFECTS.attentionMuted);
});

panelTest('Orca Bot 页显示全局的回复与字段摘要，点击直达并保留所在页面', {
  content: { ...DEFAULT_CONTENT, enabled: true },
}, async (p) => {
  await p.ready();
  await p.open('bot');
  assert.equal(await p.text('#bot-content-entry'),
    '本地规则提取 · 最多 300 字 · 字段：工作区、Agent、会话短码、北京时间');
  await p.$('#bot-content').click();
  assert.deepEqual(await p.visiblePages(), ['message']);
  assert.equal(await p.$('#view-content').isVisible(), true);
  assert.equal(await p.focused(), 'content-title');
  await p.$('#content-max').fill('500');
  await p.tab('rules');
  assert.equal(await p.$('#view-bot').isVisible(), true);
  assert.equal(await p.$('#bot-content-draft').isVisible(), true);
  assert.match(await p.text('#bot-content-entry'), /最多 300 字/); // 摘要只反映已保存的设置
  await p.handle('notify.style', { style: { ...DEFAULT_STYLE, preset: 'custom', title: '{{status}}', body: '{{agent}}' } });
  await p.expectText('#bot-content-entry', /字段由自定义模板决定$/);
  assert.deepEqual(p.writes(), []);
});

panelTest('旧 worker 没有新增字段时，只停用两项新设置，Worker 静音仍可用', {
  omit: ['muteBotReplies', 'muteBotAttention'],
}, async (p) => {
  await p.ready();
  await p.open('bot');
  for (const [name, effect] of [['replies', 'reply'], ['attention', 'attention']]) {
    assert.equal(await p.$(`#${name}-mute`).isDisabled(), true);
    assert.equal(await p.text(`#effect-${effect}`), `${EFFECTS[effect]}当前版本不支持单独设置。`);
  }
  await p.$('#workers-mute').click();
  await p.expectText('#workers-result', '已保存。');
});

panelTest('旧 worker 没有任何 Bot 字段时，入口说明版本不支持', {
  omit: ['muteBotWorkers', 'muteBotReplies', 'muteBotAttention'],
}, async (p) => {
  await p.ready();
  await p.open('bot');
  assert.equal(await p.text('#bot-entry'), '当前版本不支持');
  assert.equal(await p.$('#workers-mute').isDisabled(), true);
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
    ['go-message', 'message', 'message-title'],
    ['go-service', 'service', 'target-title'],
  ]) {
    await p.tab('overview');
    await p.$(`#${id}`).click();
    assert.deepEqual(await p.visiblePages(), [name]);
    assert.equal(await p.focused(), focus);
    assert.equal(await p.$(`#${focus}`).isVisible(), true);
  }
  assert.equal(await p.$('#view-policy').getAttribute('hidden'), null);
  // 曾停留在二级页面时，概览入口仍直达指定页面。
  await p.open('content');
  await p.open('bot');
  await p.tab('overview');
  await p.$('#go-rules').click();
  assert.equal(await p.focused(), 'policy-title');
  assert.equal(await p.$('#view-bot').isVisible(), false);
  await p.tab('overview');
  await p.$('#go-message').click();
  assert.equal(await p.$('#home-message').isVisible(), true);
  await p.$('#open-style').click();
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
  await p.open('policy');
  await p.$('#policy-mode input[value="system"]').check();
  await p.$('#policy-system').fill('42');
  await p.open('content');
  await p.$('#content-fields > summary').click();
  await p.$('#content-code').click();
  await p.open('style');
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
  await p.open('policy');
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
  await p.open('policy');
  assert.equal(await toggle.isChecked(), false);
  assert.equal(await p.$('#policy-save').isDisabled(), true);
});

panelTest('策略校验、加减分钟、失败后重试', {}, async (p) => {
  await p.ready();
  await p.open('policy');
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
  await p.open('policy');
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

panelTest('服务页只在有修改时说明保存会关闭总开关，请求头说明随草稿变化', {}, async (p) => {
  await p.ready();
  await p.tab('service');
  const note = p.$('#draft-note');
  assert.equal(await note.isVisible(), false);
  assert.match(await p.text('#headers-help'), /沿用已保存的请求头/);
  await p.$('#url').fill('https://new.example.test/path');
  assert.equal(await note.isVisible(), true);
  assert.match(await p.text('#draft-note'), /保存后总开关会关闭.*手动开启/);
  assert.match(await p.text('#headers-help'), /更换地址后需重新填写/);
  await p.$('#discard').click();
  assert.equal(await note.isVisible(), false);
  assert.deepEqual(p.writes(), []);
});

// ---- 测试通知与路由标签，全部使用假 fetch ----

/** 记录请求的假服务，respond 可随时替换。 */
function fakeService(respond = async () => new Response(null, { status: 200 })) {
  const service = { requests: [], respond };
  service.fetch = (url, init) => {
    service.requests.push({ url, init, card: JSON.parse(init.body) });
    return service.respond(url, init);
  };
  return service;
}
const hang = (url, { signal }) => new Promise((resolve, reject) => {
  signal.addEventListener('abort', () => reject(signal.reason), { once: true });
});

const basic = fakeService();
panelTest('测试通知说明主机与联网，总开关关闭且静音时也可用键盘发送，不改变设置和草稿', {
  fetch: basic.fetch, config: { ...CONFIG, enabled: false },
  control: { ...CONTROL, muteUntil: Date.now() + 3_600_000 },
}, async (p) => {
  await p.ready();
  await p.open('style');
  await p.$('#style-device').fill('草稿别名');
  await p.tab('service');
  const before = await p.snapshot();
  assert.match(await p.text('#test-hint'), /立即联网，向 notify\.example\.test 发送一条模拟通知.*静音时也会发送/);
  assert.match(await p.text('#test-note'), /测试仍使用已保存的设置/);

  await p.$('#preview').click();
  await p.expectText('#preview-result', '预览已生成。');
  assert.equal(basic.requests.length, 0); // 预览始终离线
  await eventually(async () => assert.equal(await p.$('#test-send').isEnabled(), true));

  await p.$('#test-send').focus();
  await p.page.keyboard.press('Enter');
  await p.expectText('#test-result', /notify\.example\.test 已接收请求，但不代表手机已收到/);
  assert.equal(await p.focused(), 'test-send');
  assert.equal(basic.requests.length, 1);
  assert.match(basic.requests[0].card.title, /^【模拟测试】/);
  assert.doesNotMatch(JSON.stringify(basic.requests[0].card), /草稿别名/);
  assert.deepEqual(p.calls.filter(({ method }) => method === 'notify.test').map(({ params }) => params),
    [{ id: before.target.id }]);
  assert.deepEqual(await p.snapshot(), before);
  assert.equal(await p.$('#style-device').inputValue(), '草稿别名');
  assert.deepEqual(p.writes(), []);
});

const drafts = fakeService();
panelTest('服务有未保存的输入时禁止测试，放弃或保存后恢复，只发往已保存的目标', { fetch: drafts.fetch }, async (p) => {
  await p.ready();
  await p.tab('service');
  const send = p.$('#test-send');
  assert.equal(await send.isEnabled(), true);
  const edits = [
    () => p.$('#url').fill('https://new.example.test/inbox'),
    () => p.$('#headers').fill('{}'),
    () => p.$('#tag').fill('ops'),
    () => p.$('#preset').selectOption('feishu'),
  ];
  for (const edit of edits) {
    await edit();
    assert.equal(await send.isDisabled(), true);
    assert.match(await p.text('#test-hint'), /未保存的修改/);
    await p.$('#discard').click();
    assert.equal(await send.isEnabled(), true);
  }
  await p.$('#url').fill('https://new.example.test/inbox');
  await p.$('#save').click();
  await p.expectText('#target-result', /目标已保存/);
  await p.expectText('#test-hint', /向 new\.example\.test 发送/);
  assert.equal(drafts.requests.length, 0);
  await send.click();
  await p.expectText('#test-result', /^new\.example\.test 已接收/);
  assert.deepEqual(drafts.requests.map(({ url }) => url), ['https://new.example.test/inbox']);
});

const failing = fakeService();
panelTest('测试失败分别说明原因，不重试、不泄露底层错误，可再次发送', { fetch: failing.fetch }, async (p) => {
  await p.ready();
  await p.tab('service');
  let sent = 0;
  for (const [respond, expected] of [
    [async () => new Response('private-detail', { status: 403 }), /认证失败（HTTP 403）/],
    [async () => new Response('private-detail', { status: 500 }), /服务返回 HTTP 500/],
    [async () => { throw new Error('private-detail'); }, /网络请求失败/],
    [async () => new Response(null, { status: 204 }), /不代表手机已收到/],
  ]) {
    failing.respond = respond;
    await p.$('#test-send').click();
    await p.expectText('#test-result', expected);
    sent += 1;
    assert.equal(failing.requests.length, sent);
  }
  p.hooks['notify.test'] = () => { throw new Error('private-detail'); };
  await p.$('#test-send').click();
  await p.expectText('#test-result', /未能确认测试结果/);
  assert.equal(failing.requests.length, sent);
  assert.equal((await p.page.content()).includes('private-detail'), false);
});

const slow = fakeService(hang);
panelTest('测试发送期间不能重复点击，清除目标会取消', { fetch: slow.fetch }, async (p) => {
  await p.ready();
  await p.tab('service');
  await p.$('#test-send').focus();
  await p.page.keyboard.press('Enter');
  await p.expectText('#test-result', '正在向 notify.example.test 发送…');
  assert.equal(await p.$('#test-send').getAttribute('aria-disabled'), 'true');
  await p.page.keyboard.press('Enter');
  await eventually(() => assert.equal(slow.requests.length, 1));
  assert.equal(p.calls.filter(({ method }) => method === 'notify.test').length, 1);

  await p.$('#clear').click();
  await p.$('#confirm-clear').click();
  await p.expectText('#target-result', /目标已清除/);
  await p.expectText('#test-result', /测试已取消/);
  assert.equal(slow.requests[0].init.signal.aborted, true);
  assert.equal(slow.requests.length, 1);
  assert.equal(await p.$('#test-send').isDisabled(), true);
  assert.match(await p.text('#test-hint'), /请先保存消息服务/);
});

const bare = fakeService();
panelTest('自定义模板没有文字变量时，发送前提示可能看不到模拟标记，结构不变', {
  fetch: bare.fetch,
  target: normalizeTarget({ preset: 'custom', url: 'https://notify.example.test/x', template: '{"event":"{{event}}","n":[1]}' }),
}, async (p) => {
  await p.ready();
  await p.tab('service');
  assert.equal(await p.$('#tag-field').isVisible(), false);
  assert.match(await p.text('#test-note'), /可能看不到“模拟测试”标记/);
  await p.$('#test-send').click();
  await p.expectText('#test-result', /已接收请求/);
  assert.deepEqual(bare.requests.map(({ card }) => card), [{ event: 'completed', n: [1] }]);
});

const tagged = fakeService();
panelTest('旧配置显示 mobile 标签，可修改或清空，预览、保存与测试一致', { fetch: tagged.fetch }, async (p) => {
  await p.ready();
  await p.tab('service');
  const tag = p.$('#tag');
  assert.equal(await tag.inputValue(), 'mobile');
  assert.equal(await p.$('#dirty-service').isVisible(), false);
  assert.match(await p.text('#tag-help'), /渠道.*留空时不发送 tag/);

  await tag.fill('a/b');
  await p.$('#save').click();
  await p.expectText('#target-result', /路由标签限 100 字/);
  assert.equal(await p.focused(), 'tag');
  assert.equal(await tag.getAttribute('aria-invalid'), 'true');
  assert.deepEqual(p.writes(), []);

  for (const value of ['ops, home', '']) {
    await tag.fill(value);
    assert.equal(await p.$('#dirty-service').isVisible(), true);
    await p.$('#preview').click();
    await p.expectText('#preview-result', '预览已生成。');
    assert.equal(JSON.parse(await p.text('#preview-body')).tag, value || undefined);
    await p.$('#save').click();
    await p.expectText('#target-result', /目标已保存/);
    await eventually(async () => assert.equal(await p.$('#test-send').isEnabled(), true));
    await p.$('#test-send').click();
    await p.expectText('#test-result', /已接收请求/);
    assert.equal(tagged.requests.at(-1).card.tag, value || undefined);
    assert.equal(tagged.requests.at(-1).init.headers.authorization, `Basic ${SAVED_SECRET}`); // 只改标签不丢认证
  }
  assert.equal(tagged.requests.length, 2);

  await p.restart();
  await p.ready();
  await p.tab('service');
  assert.equal(await tag.inputValue(), '');
  assert.equal(await p.$('#dirty-service').isVisible(), false);
});

panelTest('旧 worker 没有标签和测试接口时隐藏标签并停用测试，其余服务设置可用', {
  omitTarget: ['tag', 'id'],
}, async (p) => {
  await p.ready();
  await p.tab('service');
  assert.equal(await p.$('#tag-field').isVisible(), false);
  assert.equal(await p.$('#test-send').isDisabled(), true);
  assert.match(await p.text('#test-hint'), /当前插件版本不支持发送测试/);
  await p.$('#headers').fill('{}');
  await p.$('#save').click();
  await p.expectText('#target-result', /目标已保存/);
  assert.equal(Object.hasOwn(p.writes()[0].params.target, 'tag'), false);
});

// 旧 worker 没有 guide 字段，沿用原来的配置卡片。
for (const [name, omit, entry, other] of [
  ['使用引导', [], '#guide-service', '#setup'],
  ['旧 worker 的配置卡片', ['guide'], '#setup button', '#guide'],
]) {
  panelTest(`未配置时引导到服务，拒绝开启：${name}`, {
    target: null, config: { ...CONFIG, enabled: false }, omit,
  }, async (p) => {
    await p.ready();
    assert.match(await p.text('#overview-reason'), /尚未配置/);
    assert.equal(await p.$(other).isVisible(), false);
    assert.equal(await p.$('#guide-open').isVisible(), false);
    await p.$('#enabled').click();
    await p.expectText('#message', /请先保存推送目标/);
    assert.equal(await p.$('#enabled').isChecked(), false);
    assert.deepEqual(p.writes(), []);
    await p.$(entry).click();
    assert.deepEqual(await p.visiblePages(), ['service']);
    assert.equal(await p.focused(), 'target-title');
  });
}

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

panelTest('快捷命令可重新检测手动安装的工具、启用和关闭，八条模板可手工复制', {
  control: { ...CONTROL, muteUntil: 4_102_444_800_000 },
}, async (p) => {
  await p.ready();
  await p.open('commands');
  assert.deepEqual(await p.$('[data-command]').evaluateAll((nodes) => nodes.map((node) => node.dataset.command)),
    COMMANDS);
  assert.match(await p.text('#control-install-help'), /独立下载.*不会自动下载或安装.*不影响通知/);
  assert.equal(await p.text('#control-state'), '未安装');
  assert.equal(await p.$('#control-error').isVisible(), false);
  assert.equal(await p.$('#control-enabled').isDisabled(), true);
  assert.equal(await p.$('#control-sha256').isVisible(), false);
  await p.$('#control-setup > summary').click();
  assert.equal(await p.text('#control-sha256'), TOOL_SHA256);
  const steps = await p.text('#control-setup');
  for (const part of ['.\\orca-notify.exe --install', '.\\orca-notify.exe --uninstall', '重新检测', '重启 Orca']) {
    assert.ok(steps.includes(part), part);
  }
  assert.match(await p.text('#control-guide'), /更多 → 快捷命令 → 新建快捷命令.*终端命令.*全局.*追加 Enter/);

  // 教程和模板默认收起，键盘可展开。
  const firstCopy = p.$('[data-copy-command]').first();
  assert.equal(await p.$('#control-guide').isVisible(), false);
  assert.equal(await firstCopy.isVisible(), false);
  await p.$('#control-manual > summary').focus();
  await p.page.keyboard.press('Enter');
  assert.equal(await p.$('#control-guide').isVisible(), true);
  assert.equal(await firstCopy.textContent(), '选中');
  await firstCopy.click();
  await p.expectText('#control-copy-result', /已选中命令.*Ctrl\+C/);
  assert.equal(await p.page.evaluate(() => getSelection().toString()), COMMANDS[0]);

  await p.$('#control-check').click();
  await p.expectText('#control-result', /未检测到控制工具，不影响通知/);
  assert.equal(await p.$('#control-enabled').isDisabled(), true);
  p.setTool('ready');
  await p.$('#control-check').click();
  await p.expectText('#control-result', /已检测到控制工具/);
  assert.equal((await p.snapshot()).control.installed, true);
  assert.equal(await p.text('#control-state'), '控制已关闭');

  await p.$('#control-enabled').click();
  await p.expectText('#control-result', /已允许本机当前用户进程控制/);
  await p.$('#control-check').click();
  await p.expectText('#control-result', /连接正常/);
  assert.equal((await p.snapshot()).control.running, true);

  await p.$('#control-enabled').click();
  await p.expectText('#control-result', '本机控制已关闭。');
  p.setTool('missing');
  await p.$('#control-check').click();
  await p.expectText('#control-result', /未检测到控制工具/);
  assert.deepEqual((await p.snapshot()).control,
    { ...CONTROL, installed: false, enabled: false, running: false, muteUntil: 4_102_444_800_000 });
  assert.deepEqual(p.calls.filter(({ method }) => method === 'notify.control').map(({ params }) => params.action),
    ['check', 'check', 'enable', 'check', 'disable', 'check']);
});

panelTest('已开启控制但工具失效时说明原因，仍可关闭，通知不受影响', {
  control: { ...CONTROL, installed: true, enabled: true },
}, async (p) => {
  await p.ready();
  p.setTool('invalid');
  await p.restart();
  await p.ready();
  await p.tab('rules');
  assert.equal(await p.text('#commands-entry'), '工具不可用');
  await p.open('commands');
  assert.match(await p.text('#control-error'), /未通过校验.*不影响通知/);
  assert.equal((await p.snapshot()).config.enabled, true);
  const toggle = p.$('#control-enabled');
  assert.equal(await toggle.isChecked(), true);
  await toggle.click();
  await p.expectText('#control-result', '本机控制已关闭。');
  assert.equal((await p.snapshot()).control.enabled, false);
  assert.equal(await toggle.isDisabled(), true);
});

panelTest('非 Windows 环境说明原因，可关闭以前开启的控制', {
  platform: 'linux', control: { ...CONTROL, available: false, enabled: true },
}, async (p) => {
  await p.ready();
  await p.open('commands');
  assert.equal(await p.text('#control-state'), '本机不可用');
  assert.match(await p.text('#control-description'), /仅支持 Windows.*不影响通知/);
  assert.equal(await p.$('#control-check').isDisabled(), true);
  await p.$('#control-enabled').click();
  await p.expectText('#control-result', '本机控制已关闭。');
  assert.equal(await p.$('#control-enabled').isDisabled(), true);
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
  assert.equal(await p.$('#mute').isVisible(), true);
  await p.$('#rules-unmute').click();
  await p.expectText('#message', '已取消静音。');
  assert.equal((await p.snapshot()).control.muteUntil, 0);
  assert.equal(await p.$('#rules-unmute').isVisible(), false);
  assert.equal(await p.$('#mute').isVisible(), false); // 未静音时整块不显示
  await eventually(async () => assert.equal(await p.focused(), 'tab-rules'));
  await p.tab('overview');
  assert.equal(await p.$('#overview-mute').isVisible(), false);
});

panelTest('快捷命令失败与成功刷新都保留策略和服务草稿', {
  control: { ...CONTROL, installed: true, enabled: true },
}, async (p) => {
  await p.ready();
  await p.open('policy');
  await p.$('#policy-mode input[value="system"]').check();
  await p.$('#policy-system').fill('42');
  await p.tab('service');
  await p.$('#url').fill('https://draft.example.test/control');
  await p.open('commands');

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
  await p.open('policy');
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
  assert.equal(await p.text('#commands-entry'), '版本不支持');
  await p.open('commands');
  assert.equal(await p.text('#control-state'), '版本不支持');
  assert.match(await p.text('#control-description'), /当前插件版本未提供/);
  assert.equal(await p.$('#control-check').isDisabled(), true);
  assert.equal(await p.$('#control-enabled').isDisabled(), true);
  assert.equal(await p.text('#mute-state'), '未静音');
  assert.equal(await p.$('#mute').isVisible(), false);
});

// ---- 二级页面 ----

panelTest('二级页面进入后聚焦标题，返回按钮和 Esc 回到入口', {}, async (p) => {
  await p.ready();
  for (const [name, title, back] of [
    ['policy', 'policy-title', '规则'], ['filters', 'filters-title', '规则'], ['bot', 'bot-title', '规则'], ['commands', 'control-title', '规则'],
    ['content', 'content-title', '消息'], ['style', 'style-heading', '消息'],
  ]) {
    const owner = VIEWS[name];
    for (const leave of ['button', 'escape']) {
      await p.open(name);
      assert.equal(await p.focused(), title);
      assert.equal(await p.$(`#home-${owner}`).isVisible(), false);
      assert.equal(await p.$(`#tab-${owner}`).getAttribute('aria-selected'), 'true');
      const button = p.$(`#view-${name} [data-back]`);
      assert.equal((await button.textContent()).trim(), back);
      if (leave === 'button') await button.click();
      else await p.page.keyboard.press('Escape');
      assert.equal(await p.$(`#view-${name}`).isVisible(), false);
      assert.equal(await p.$(`#home-${owner}`).isVisible(), true);
      assert.equal(await p.focused(), `open-${name}`);
    }
  }
  // 一级页面没有上一级，Esc 不改变页面。
  await p.page.keyboard.press('Escape');
  assert.deepEqual(await p.visiblePages(), ['message']);
  assert.equal(await p.$('#home-message').isVisible(), true);
  // 再次点击当前标签也能回到一级页面。
  await p.open('style');
  await p.tab('message');
  assert.equal(await p.$('#home-message').isVisible(), true);
  assert.deepEqual(p.writes(), []);
});

panelTest('返回和切换标签时恢复滚动位置，切换标签保留二级页面', { height: 480 }, async (p) => {
  await p.ready();
  await p.tab('rules');
  await p.page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
  const home = await p.scrollY();
  assert.ok(home > 0);
  await p.$('#open-commands').click();
  assert.equal(await p.scrollY(), 0);
  await p.$('#control-manual > summary').click();
  await p.page.evaluate(() => window.scrollTo(0, 120));
  const inner = await p.scrollY();
  assert.ok(inner > 0);
  await p.tab('service');
  assert.equal(await p.scrollY(), 0);
  await p.tab('rules');
  assert.equal(await p.$('#view-commands').isVisible(), true);
  assert.ok(Math.abs(await p.scrollY() - inner) <= 1);
  await p.page.keyboard.press('Escape');
  assert.ok(Math.abs(await p.scrollY() - home) <= 1);
  assert.equal(await p.focused(), 'open-commands');
});

panelTest('聚焦固定页头中的控件不会滚动页面', { height: 480 }, async (p) => {
  await p.ready();
  await p.open('commands');
  await p.$('#control-manual > summary').click();
  for (const id of ['tab-rules', 'enabled']) {
    const [before, after] = await p.page.evaluate((name) => {
      document.activeElement?.blur();
      window.scrollTo(0, 120);
      const start = window.scrollY;
      document.getElementById(name).focus(); // 与键盘聚焦一样，允许浏览器滚动
      return [start, window.scrollY];
    }, id);
    assert.ok(before > 0);
    assert.equal(await p.focused(), id);
    assert.equal(after, before, id);
  }
});

panelTest('Esc 先收起危险确认，离开页面也会收起', {
  control: { ...CONTROL, installed: true, enabled: true },
}, async (p) => {
  await p.ready();
  await p.tab('service');
  await p.$('#clear').click();
  await p.page.keyboard.press('Escape');
  assert.equal(await p.$('#confirm').isVisible(), false);
  assert.equal(await p.focused(), 'clear');

  await p.$('#clear').click();
  assert.equal(await p.$('#confirm').isVisible(), true);
  await p.tab('rules');
  await p.tab('service');
  assert.equal(await p.$('#confirm').isVisible(), false);
  assert.equal((await p.snapshot()).configured, true);
  assert.equal((await p.snapshot()).control.installed, true);

  await p.open('style');
  await p.$('#style-preset').selectOption('custom');
  await p.$('#style-title').fill('自定义 {{status}}');
  await p.$('#style-preset').selectOption('status');
  await p.$('#style-copy').click();
  assert.equal(await p.$('#style-confirm').isVisible(), true);
  await p.page.keyboard.press('Escape');
  assert.equal(await p.$('#style-confirm').isVisible(), false);
  assert.equal(await p.$('#style-title').inputValue(), '自定义 {{status}}');
});

panelTest('入口摘要只反映已保存设置，并标出对应草稿', {
  content: { ...DEFAULT_CONTENT, enabled: true },
}, async (p) => {
  await p.ready();
  await p.tab('rules');
  assert.equal(await p.text('#policy-entry'), 'Orca 不活跃 3 分钟后发送');
  assert.equal(await p.text('#bot-entry'), '跟随全局通知设置');
  assert.equal(await p.text('#commands-entry'), '未安装');
  await p.open('policy');
  await p.$('#policy-orca').fill('8');
  await p.page.keyboard.press('Escape');
  assert.equal(await p.text('#policy-entry'), 'Orca 不活跃 3 分钟后发送');
  assert.equal(await p.$('#draft-policy').isVisible(), true);

  await p.tab('message');
  assert.equal(await p.text('#content-entry'), '本地规则提取 · 最多 300 字');
  assert.equal(await p.text('#style-entry'), '状态/待办优先 · 未设别名');
  await p.open('content');
  await p.$('#content-max').fill('500');
  await p.page.keyboard.press('Escape');
  assert.equal(await p.text('#content-entry'), '本地规则提取 · 最多 300 字');
  assert.equal(await p.$('#draft-content').isVisible(), true);
  assert.equal(await p.$('#draft-style').isVisible(), false);

  await p.open('style');
  await p.$('#style-device').fill('公司');
  await p.$('#style-save').click();
  await p.expectText('#style-result', '样式已保存。');
  await p.page.keyboard.press('Escape');
  assert.equal(await p.text('#style-entry'), '状态/待办优先 · 本机别名「公司」');
  // 保存样式不带走另外两份草稿。
  assert.equal((await p.snapshot()).content.maxChars, 300);
  assert.equal((await p.snapshot()).policy.orcaMinutes, 3);
  assert.equal(await p.$('#content-max').inputValue(), '500');
  assert.equal(await p.$('#policy-orca').inputValue(), '8');
});

panelTest('消息首页用草稿预览，模拟条件默认收起并显示摘要', {}, async (p) => {
  await p.ready();
  await p.tab('message');
  await eventually(async () => assert.equal(await p.$('#style-sample').isVisible(), true));
  assert.equal(await p.$('#style-kind').isVisible(), false);
  assert.equal(await p.text('#sample-summary'), '正常结束 · 不含回复');
  await p.open('content');
  await p.$('#content-enabled').click();
  await p.page.keyboard.press('Escape');
  await p.expectText('#sample-summary', '正常结束 · 待确认');
  await p.expectText('#style-sample-body', /定时批量作业/);
  await p.$('#sample-conditions > summary').click();
  await p.$('#style-reply').selectOption('completed');
  await p.$('#style-missing').check();
  await p.expectText('#sample-summary', '正常结束 · 已完成 · 无标题');
  await p.expectText('#style-sample-body', /订单导出功能已完成/);
  await p.$('#style-kind').selectOption('failure');
  await p.expectText('#sample-summary', '执行失败 · 无标题');
  assert.equal(await p.$('#preview-kind').inputValue(), 'failure');
  assert.deepEqual(p.writes(), []);
});

panelTest('回复开关控制从属选项，内置字段可展开', {}, async (p) => {
  await p.ready();
  await p.open('content');
  assert.equal(await p.$('#content-privacy').isVisible(), true);
  assert.equal(await p.$('#content-reply-fields').isVisible(), false);
  await p.$('#content-enabled').click();
  assert.equal(await p.$('#content-reply-fields').isVisible(), true);
  await p.$('#content-enabled').click();
  assert.equal(await p.$('#content-reply-fields').isVisible(), false);

  assert.equal(await p.text('#content-fields-count'), '已选 4 / 5');
  assert.equal(await p.text('#content-fields-list'), '工作区、Agent、会话短码、北京时间');
  assert.equal(await p.$('#content-time').isVisible(), false);
  await p.$('#content-fields > summary').click();
  await p.$('#content-time').click();
  assert.equal(await p.text('#content-fields-count'), '已选 3 / 5');
  await p.$('#content-save').click();
  await p.expectText('#content-result', /内容设置已保存/);
  assert.equal((await p.snapshot()).content.showTime, false);
});

panelTest('关闭“显示回复与待处理内容”时隐藏提取选项，无效字数不阻止保存', {
  content: { ...DEFAULT_CONTENT, enabled: true },
}, async (p) => {
  await p.ready();
  await p.open('content');
  const extract = ['content-mode', 'content-max', 'content-question', 'content-detect'];
  const visible = async (expected) => {
    for (const id of extract) assert.equal(await p.$(`#${id}`).isVisible(), expected, id);
  };
  await visible(true);
  // 有效的草稿在隐藏后保留，重新开启仍可继续编辑。
  await p.$('#content-max').fill('500');
  await p.$('#content-summary').click();
  await visible(false);
  assert.equal(await p.$('#content-summary').isVisible(), true);
  await p.$('#content-summary').click();
  await visible(true);
  assert.equal(await p.$('#content-max').inputValue(), '500');

  // 可见时仍校验；隐藏后恢复已保存的字数，可以正常保存。
  await p.$('#content-max').fill('9999');
  await p.$('#content-save').click();
  await p.expectText('#content-result', /50 到 1000/);
  assert.deepEqual(p.writes(), []);
  await p.$('#content-summary').click();
  await visible(false);
  assert.equal(await p.$('#content-max').inputValue(), '300');
  await p.$('#content-save').click();
  await p.expectText('#content-result', '内容设置已保存，不会读取回复。');
  assert.deepEqual((await p.snapshot()).content, { ...DEFAULT_CONTENT, enabled: true, showSummary: false });
});

panelTest('消息内容和样式在别处更改时提示冲突，草稿保留', {}, async (p) => {
  await p.ready();
  await p.open('content');
  await p.$('#content-enabled').click();
  await p.open('style');
  await p.$('#style-device').fill('草稿');
  await p.handle('notify.content', { content: { ...DEFAULT_CONTENT, maxChars: 200 } });
  await p.handle('notify.style', { style: { ...DEFAULT_STYLE, device: '别处' } });
  await eventually(async () => assert.equal(await p.$('#style-stale-note').isVisible(), true));
  assert.equal(await p.$('#style-device').inputValue(), '草稿');
  await p.open('content');
  assert.equal(await p.$('#content-stale-note').isVisible(), true);
  assert.equal(await p.$('#content-enabled').isChecked(), true);
  await p.$('#content-discard').click();
  assert.equal(await p.$('#content-max').inputValue(), '200');
  assert.equal(await p.$('#content-stale-note').isVisible(), false);
  assert.equal(await p.$('#draft-style').getAttribute('hidden'), null);
});

panelTest('Orca Bot 的通知效果随已保存设置变化', {}, async (p) => {
  await p.ready();
  await p.open('bot');
  const effects = async () => [
    await p.text('#effect-reply'), await p.text('#effect-worker'), await p.text('#effect-attention'),
  ];
  const expect = (expected) => eventually(async () => assert.deepEqual(await effects(), expected));
  const { reply, replySummary, workerMuted, attention } = EFFECTS;
  await expect([reply, EFFECTS.worker, attention]);
  assert.equal(await p.$('#effect-note').isVisible(), false);

  await p.$('#workers-mute').click();
  await expect([reply, workerMuted, attention]);
  await p.expectText('#bot-entry', '已静音：Worker 结束');

  // 草稿不影响效果，保存后才生效；关闭摘要后不再附带。
  await p.open('content');
  await p.$('#content-enabled').click();
  await expect([reply, workerMuted, attention]);
  await p.$('#content-save').click();
  await expect([replySummary, workerMuted, attention]);
  await p.handle('notify.content', { content: { ...DEFAULT_CONTENT, enabled: true, showSummary: false } });
  await expect([reply, workerMuted, attention]);
  await p.handle('notify.content', { content: { ...DEFAULT_CONTENT, enabled: true } });
  await expect([replySummary, workerMuted, attention]);
  // 自定义模板没有使用回复变量时，不会附带摘要。
  const custom = { ...DEFAULT_STYLE, preset: 'custom', title: '{{status}}', body: '{{agent}}' };
  await p.handle('notify.style', { style: custom });
  await expect([reply, workerMuted, attention]);
  await p.handle('notify.style', { style: { ...custom, body: '{{status}} {{summary}}' } });
  await expect([replySummary, workerMuted, attention]);

  await p.handle('notify.configure', { config: { ...CONFIG, success: false } });
  await expect([EFFECTS.replyClosed, workerMuted, attention]);
  await p.open('bot');
  // 单个类型关闭只影响对应开关，不属于全局拦截。
  assert.equal(await p.$('#effect-note').isVisible(), false);
  assert.match(await p.text('#bot-entry'), /正常结束已关闭/);
  await p.handle('notify.configure', { config: { ...CONFIG, attention: false } });
  await expect([replySummary, workerMuted, EFFECTS.attentionClosed]);

  await p.handle('notify.policy', { policy: { ...POLICY, mode: 'never', waitForIdle: true } });
  await expect([EFFECTS.blocked, EFFECTS.blocked, EFFECTS.attentionBlocked]);
  assert.equal(await p.$('#effect-note').isVisible(), true);
  assert.match(await p.text('#effect-note'), /永远不发送/);
});

for (const [name, options, reason] of [
  ['总开关关闭', { config: { ...CONFIG, enabled: false } }, /总开关已关闭/],
  ['未配置服务', { target: null, config: { ...CONFIG, enabled: false } }, /尚未配置/],
  ['平台不支持计时', { platform: 'linux' }, /不是 Windows/],
  ['临时静音', { control: { ...CONTROL, muteUntil: Date.now() + 3_600_000 } }, /静音至.*暂不发送/],
]) {
  panelTest(`Orca Bot 的通知效果说明拦截原因：${name}`, options, async (p) => {
    await p.ready();
    await p.open('bot');
    assert.equal(await p.text('#effect-reply'), EFFECTS.blocked);
    assert.equal(await p.text('#effect-worker'), EFFECTS.blocked);
    assert.equal(await p.text('#effect-attention'), EFFECTS.attentionBlocked);
    assert.equal(await p.$('#effect-note').isVisible(), true);
    // 全局拦截时仍可预先设置，但不会改变实际效果。
    await p.$('#replies-mute').click();
    await p.expectText('#replies-result', '已保存。');
    assert.equal(await p.text('#effect-reply'), EFFECTS.blocked);
    assert.match(await p.text('#effect-note'), reason);
  });
}

panelTest('即时保存期间返回上一级，结果在页头提示', {}, async (p) => {
  await p.ready();
  await p.open('bot');
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  p.hooks['notify.workers'] = () => gate;
  await p.$('#workers-mute').click();
  await p.expectText('#workers-result', '正在保存…');
  await p.$('#view-bot [data-back]').click();
  release();
  await p.expectText('#message', '已静音 Worker 结束通知。');
  assert.equal(await p.focused(), 'open-bot');
  // 首次提示留到回到该页时显示，只显示一次。
  await p.open('bot');
  await p.expectText('#bot-tip', /本机查询/);
  await p.page.keyboard.press('Escape');
  await p.open('bot');
  assert.equal(await p.text('#bot-tip'), '');
});

panelTest('保存栏停在底部，矮屏随内容滚动', {}, async (p) => {
  await p.ready();
  const bar = (view) => p.$(`#view-${view} .savebar`).evaluate((node) => ({
    position: getComputedStyle(node).position,
    gap: Math.abs(window.innerHeight - node.getBoundingClientRect().bottom),
  }));
  for (const view of ['policy', 'filters', 'content', 'style']) {
    await p.open(view);
    const { position, gap } = await bar(view);
    assert.equal(position, 'sticky');
    assert.ok(gap <= 1, `${view} 保存栏距底部 ${gap}px`);
  }
  await p.page.setViewportSize({ width: 360, height: 400 });
  assert.equal((await bar('style')).position, 'static');
  assert.equal(await p.$('#top').evaluate((node) => getComputedStyle(node).position), 'static');
});

for (const width of [240, 320, 360, 560]) {
  panelTest(`${width}px 无横向溢出，固定页头和保存栏不遮挡焦点`, { width, height: 480 }, async (p) => {
    await p.ready();
    await p.open('content');
    await p.$('#content-enabled').click();
    await p.open('style');
    await p.$('#style-preset').selectOption('custom');
    await p.$('#style-device').fill('公司');
    await p.tab('service');
    await p.$('#preset').selectOption('custom');
    await p.page.evaluate(() => {
      for (const node of document.querySelectorAll('details')) node.open = true;
      for (const node of document.querySelectorAll('[data-help]')) node.click();
    });
    for (const name of [...PAGES, ...Object.keys(VIEWS)]) {
      if (VIEWS[name]) await p.open(name);
      else {
        await p.tab(name);
        // 标签会回到上次停留的二级页面，再点一次回到一级。
        if (await p.$(`#page-${name} .view:not([hidden]) [data-back]`).count()) await p.tab(name);
      }
      const result = await p.page.evaluate(() => {
        const label = (node) => node.id || node.className || node.tagName;
        const wide = [...document.querySelectorAll('body *')].filter((node) => {
          if (node.closest('svg')) return false;
          const box = node.getBoundingClientRect();
          return box.width > 0 && (box.right > innerWidth + 1 || box.left < -1);
        }).map(label);
        if (document.documentElement.scrollWidth > innerWidth) wide.push('document');
        const top = document.getElementById('top').getBoundingClientRect();
        const bar = [...document.querySelectorAll('.savebar')].find((node) => node.offsetHeight);
        const hidden = (node) => {
          node.focus();
          const box = node.getBoundingClientRect();
          if (box.top < top.bottom - 1) return true;
          return Boolean(bar) && !bar.contains(node) && box.bottom > bar.getBoundingClientRect().top + 1;
        };
        const nodes = [...document.querySelectorAll('[role="tabpanel"]:not([hidden]) :is(button,input,select,textarea,summary)')]
          .filter((node) => !node.matches(':disabled') && node.getClientRects().length);
        // 正向和反向各走一遍，分别检查底部和顶部。
        const covered = [...nodes.filter(hidden), ...nodes.reverse().filter(hidden)].map(label);
        return { wide, covered };
      });
      assert.deepEqual(result, { wide: [], covered: [] }, name);
    }
  });
}

// ---- 首次配置核对、平台与时间 ----

const OFF = { ...CONFIG, enabled: false };
const SAVE_DESCRIPTION = 'review-target review-fields review-session review-reply review-tag review-literal review-bot';

panelTest('首次配置：填好地址后在保存前列出目标主机和外发内容，保存后收起，再手动开启', {
  target: null, config: OFF,
}, async (p) => {
  await p.ready();
  await p.tab('service');
  const review = p.$('#review');
  assert.equal(await review.isVisible(), false);
  assert.equal(await p.$('#save').getAttribute('aria-describedby'), null);
  await p.$('#url').fill('https://');
  assert.equal(await review.isVisible(), false);

  await p.$('#url').fill('https://new.example.test/secret-path?key=secret-key');
  assert.equal(await review.isVisible(), true);
  assert.match(await p.text('#review-target'), /发送到 new\.example\.test。$/);
  assert.equal(await p.text('#review-fields'), '字段：状态、工作区、Agent、会话短码、北京时间。');
  assert.match(await p.text('#review-session'), /历史标题可能含首条消息/);
  assert.equal(await p.text('#review-reply'), '回复：不读取。');
  assert.match(await p.text('#review-bot'), /未开启静音，不查询/);
  assert.equal(await p.$('#review-platform').isVisible(), false);
  assert.equal(await p.$('#review-policy').isVisible(), false);
  assert.doesNotMatch(await p.text('#review'), /secret/);
  assert.equal(await p.$('#save').getAttribute('aria-describedby'), SAVE_DESCRIPTION);
  assert.deepEqual(p.writes(), []);

  await p.$('#save').click();
  await p.expectText('#target-result', /总开关已关闭/);
  assert.equal(await review.isVisible(), false);
  assert.equal((await p.snapshot()).config.enabled, false);
  await eventually(async () => assert.equal(await p.$('#enabled').isEnabled(), true));
  await p.$('#enabled').click();
  await eventually(async () => assert.equal((await p.snapshot()).config.enabled, true));
});

panelTest('核对时可直达标题和回复设置，目标草稿保留，保存后说明随之更新', {
  target: null, config: OFF, height: 480,
}, async (p) => {
  await p.ready();
  await p.tab('service');
  const url = 'https://new.example.test/path';
  await p.$('#url').fill(url);
  await p.$('#headers').fill('{"X-Test":"a"}');
  await p.$('#review [data-view="style"]').click();
  assert.equal(await p.$('#view-style').isVisible(), true);
  assert.equal(await p.focused(), 'style-show-title');
  const clear = await p.page.evaluate(() => {
    const box = document.getElementById('style-show-title').getBoundingClientRect();
    const bar = document.querySelector('#view-style .savebar').getBoundingClientRect();
    return box.top >= document.getElementById('top').getBoundingClientRect().bottom && box.bottom <= bar.top;
  });
  assert.equal(clear, true);
  await p.page.keyboard.press('Space');

  // 未保存的消息草稿不会外发，核对中只提示。
  await p.tab('service');
  assert.equal(await p.$('#url').inputValue(), url);
  assert.equal(await p.$('#headers').inputValue(), '{"X-Test":"a"}');
  assert.equal(await p.$('#review-draft').isVisible(), true);
  assert.match(await p.text('#review-session'), /：发送/);
  await p.tab('message');
  await p.$('#style-save').click();
  await p.expectText('#style-result', '样式已保存。');

  await p.tab('service');
  assert.equal(await p.text('#review-session'), '会话标题：不发送。');
  assert.equal(await p.$('#review-draft').isVisible(), false);
  await p.$('#review [data-view="content"]').click();
  assert.equal(await p.focused(), 'content-enabled');
  await p.page.keyboard.press('Space');
  await p.$('#content-save').click();
  await p.expectText('#content-result', /会读取本轮回复/);
  await p.tab('service');
  assert.match(await p.text('#review-reply'), /本地规则提取，最多 300 字.*问题和授权标题.*遗漏敏感信息/);
  assert.equal(await p.$('#url').inputValue(), url);
  assert.equal((await p.snapshot()).configured, false);
});

panelTest('核对按自定义 JSON 和自定义样式的实际变量说明，区分 Bot 本机查询', {
  config: OFF, content: { ...DEFAULT_CONTENT, enabled: true },
}, async (p) => {
  await p.ready();
  await p.tab('service');
  await p.$('#preset').selectOption('custom');
  await p.$('#url').fill('https://new.example.test/path');
  const fields = (expected) => p.expectText('#review-fields', `字段：${expected}。`);
  const template = (value) => p.$('#template').fill(JSON.stringify(value));

  await template({ a: 'hi' });
  await fields('仅模板中的固定文字');
  assert.equal(await p.text('#review-session'), '会话标题：不发送。');
  assert.equal(await p.text('#review-reply'), '回复：会在本机读取，当前模板不发送正文。');

  await template({ a: '{{workspace}} {{time}} {{localTime}} {{device}}' });
  await fields('工作区、北京时间、电脑本地时间'); // 未设别名时没有内容可发
  await template({ a: '{{title}}' });
  await fields('状态、工作区、Agent、会话短码、回复中的主题');
  assert.match(await p.text('#review-reply'), /不发送正文/);
  await template({ a: '{{body}}' });
  await fields('工作区、Agent、北京时间');
  assert.match(await p.text('#review-reply'), /最多 300 字/);

  await p.handle('notify.style', { style: {
    ...DEFAULT_STYLE, preset: 'custom', title: '{{session}}', body: '{{duration}}', showTitle: false, device: '公司',
  } });
  await template({ a: '{{title}} {{body}}' });
  await fields('时长、本机别名');
  await p.expectText('#review-session', '会话标题：不发送，以 Agent 或工作区名代替。');
  assert.match(await p.text('#review-reply'), /不发送正文/);

  await p.handle('notify.workers', { mute: true });
  await p.expectText('#review-bot', 'Orca Bot 归属：仅在本机查询，结果不外发。');
  assert.equal(await p.$('#url').inputValue(), 'https://new.example.test/path');
  assert.deepEqual(p.writes(), []);
});

panelTest('已保存目标的用户直接开启，不出现核对；只改请求头也不出现', { config: OFF }, async (p) => {
  await p.ready();
  await p.$('#enabled').click();
  await eventually(async () => assert.equal((await p.snapshot()).config.enabled, true));
  await p.expectText('#message', '设置已保存。');
  await p.tab('service');
  await p.$('#headers').fill('{}');
  assert.equal(await p.$('#review').isVisible(), false);
});

panelTest('核对说明路由标签是否发送和固定文字的来源，不回显具体值', {
  target: null, config: OFF, style: { ...DEFAULT_STYLE, keyword: 'KEYWORD-7' },
}, async (p) => {
  await p.ready();
  await p.tab('service');
  await p.$('#url').fill('https://new.example.test/path');
  assert.equal(await p.text('#review-tag'), '路由标签：发送，由服务端据此选择渠道。');
  assert.equal(await p.text('#review-literal'), '固定文字：服务关键词会原样发送。');
  await p.$('#tag').fill('route-secret');
  assert.match(await p.text('#review-tag'), /^路由标签：发送/);
  assert.doesNotMatch(await p.text('#review'), /route-secret|mobile|KEYWORD-7/);
  await p.$('#tag').fill('');
  assert.equal(await p.text('#review-tag'), '路由标签：不发送，由服务端决定渠道，可能改变路由。');

  await p.$('#preset').selectOption('feishu');
  await p.$('#url').fill('https://new.example.test/path');
  assert.equal(await p.$('#review').isVisible(), true);
  assert.equal(await p.$('#review-tag').isVisible(), false);
  assert.equal(await p.text('#review-tag'), '');

  await p.$('#preset').selectOption('custom');
  await p.$('#url').fill('https://new.example.test/path');
  await p.$('#template').fill('{"a":"literal-secret"}');
  assert.equal(await p.$('#review-tag').isVisible(), false);
  assert.equal(await p.text('#review-literal'), '固定文字：JSON 模板中的固定内容会原样发送。');
  await p.handle('notify.style', { style: {
    ...DEFAULT_STYLE, preset: 'custom', title: '{{status}}', body: 'style-secret {{status}}', keyword: '',
  } });
  await p.$('#template').fill('{"a":"{{title}}"}');
  await p.expectText('#review-literal', '固定文字：JSON 模板中的固定内容会原样发送。');
  await p.$('#template').fill('{"a":"{{body}}"}');
  await p.expectText('#review-literal', '固定文字：JSON 模板中的固定内容、自定义样式中的文字会原样发送。');
  assert.doesNotMatch(await p.text('#review'), /literal-secret|style-secret/);
  assert.deepEqual(p.writes(), []);
});

for (const width of [240, 320, 360]) {
  panelTest(`${width}px 的外发核对、保存按钮和清除确认依次分行，无横向溢出`, {
    config: OFF, platform: 'linux', width,
  }, async (p) => {
    await p.ready();
    await p.tab('service');
    await p.$('#url').fill(`https://${'long-name'.repeat(6)}.example.test/path`);
    await p.$('#clear').click();
    const ids = ['review-target', 'review-fields', 'review-session', 'review-reply', 'review-tag',
      'review-literal', 'review-bot', 'review-platform', 'review-policy', 'draft-note', 'save', 'confirm'];
    for (const id of ids) assert.equal(await p.$(`#${id}`).isVisible(), true, id);
    const result = await p.page.evaluate((order) => {
      const boxes = order.map((id) => document.getElementById(id).getBoundingClientRect());
      const card = document.getElementById('target').getBoundingClientRect();
      return {
        overlapping: order.filter((_, index) => index > 0 && boxes[index].top < boxes[index - 1].bottom - 1),
        outside: [...document.querySelectorAll('#target *')].filter((node) => {
          const box = node.getBoundingClientRect();
          return !node.closest('svg') && box.width > 0 && (box.left < card.left - 1 || box.right > card.right + 1);
        }).map((node) => node.id || node.className || node.tagName),
        overflow: document.documentElement.scrollWidth > innerWidth,
      };
    }, ids);
    assert.deepEqual(result, { overlapping: [], outside: [], overflow: false });
    const clear = await p.$('#clear').boundingBox();
    const confirm = await p.$('#confirm').boundingBox();
    assert.ok(confirm.y >= clear.y + clear.height); // 按钮换行时确认区仍在全部按钮之下
    assert.deepEqual(p.writes(), []);
  });
}

panelTest('240px 的核对和平台提示无横向溢出', {
  target: null, config: OFF, platform: 'linux', width: 240,
}, async (p) => {
  await p.ready();
  await p.tab('service');
  await p.$('#url').fill(`https://${'long-name'.repeat(6)}.example.test/path`);
  assert.equal(await p.$('#review').isVisible(), true);
  const overflow = () => p.page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
  assert.ok(await overflow() <= 0);
  assert.equal(await p.$('#review-platform').isVisible(), true);
  await p.$('#review-policy').click();
  assert.equal(await p.focused(), 'policy-title');
  assert.equal(await p.$('#policy-always').isVisible(), true);
  assert.ok(await overflow() <= 0);
});

panelTest('非 Windows 可选择改为永远发送，保存前不改变策略，放弃后恢复，分钟数保留', {
  platform: 'linux',
}, async (p) => {
  await p.ready();
  await p.open('policy');
  assert.equal(await p.$('#platform-note').isVisible(), true);
  await p.$('#policy-always').focus();
  await p.page.keyboard.press('Enter');
  assert.equal(await p.$('#policy-mode input[value="always"]').isChecked(), true);
  assert.equal(await p.focused(), 'policy-save');
  assert.match(await p.text('#policy-result'), /保存策略.*后生效/);
  assert.equal(await p.$('#policy-always').isVisible(), false);
  assert.equal(await p.$('#platform-note').isVisible(), true);
  assert.deepEqual(p.writes(), []);
  assert.equal((await p.snapshot()).policy.mode, 'orca');

  await p.$('#policy-discard').click();
  assert.equal(await p.$('#policy-mode input[value="orca"]').isChecked(), true);
  await p.$('#policy-always').click();
  await p.$('#policy-save').click();
  await p.expectText('#policy-result', '策略已保存。');
  assert.equal(await p.$('#platform-note').isVisible(), false);
  assert.deepEqual((await p.snapshot()).policy, { ...POLICY, mode: 'always', waitForIdle: true });
});

for (const [name, options, pattern] of [
  ['macOS 可用', { platform: 'darwin', idle: { orca: 'ok', system: 'ok' } }, null],
  ['GNOME Wayland 的 Orca 策略', { platform: 'linux', idle: { orca: 'wayland', system: 'ok' } },
    /Wayland 会话无法可靠检测.*操作系统不活跃时发送.*永远发送/],
  ['缺少工具', { platform: 'linux', idle: { orca: 'tool', system: 'tool' } }, /缺少检测所需.*可改用“永远发送”/],
  ['未知代码', { platform: 'linux', idle: { orca: 'secret-code' } }, /不支持不活跃检测.*可改用“永远发送”/],
]) {
  panelTest(`平台提示反映实际支持范围：${name}`, options, async (p) => {
    await p.ready();
    await p.open('policy');
    assert.equal(await p.$('#platform-note').isVisible(), pattern !== null);
    if (pattern) assert.match(await p.text('#platform-text'), pattern);
    assert.equal(/不会发送/.test(await p.text('#overview-reason')), pattern !== null);
    assert.equal(/不会发送/.test(await p.text('#policy-hint')), pattern !== null);
    assert.doesNotMatch(await p.text('#panel'), /secret-code/);
  });
}

panelTest('Windows 上不显示平台提示', {}, async (p) => {
  await p.ready();
  await p.open('policy');
  assert.equal(await p.$('#platform-note').isVisible(), false);
  assert.equal(await p.$('#policy-always').isVisible(), false);
});

const { timeZone: _, ...LEGACY_CONTENT } = DEFAULT_CONTENT;
panelTest('UTC 电脑：旧设置仍为北京时间，可改用电脑本地时间，预览、保存、重启一致', {
  content: LEGACY_CONTENT,
}, async (p) => {
  const before = process.env.TZ;
  process.env.TZ = 'UTC';
  try {
    const beijing = /北京时间 12-22 19:48 · Notify$/;
    const local = /电脑本地时间 12-22 11:48 UTC\+0 · Notify$/;
    await p.ready();
    assert.match(await p.text('#overview-sample-body'), beijing);
    await p.open('content');
    await p.$('#content-fields > summary').click();
    const zone = p.$('#content-zone');
    assert.equal(await zone.inputValue(), 'beijing');
    assert.equal(await p.$('#content-save').isDisabled(), true); // 旧设置不算修改
    await p.$('#content-time').click();
    assert.equal(await zone.isVisible(), false);
    await p.$('#content-time').click();

    await zone.selectOption('local');
    assert.equal(await p.text('#content-fields-list'), '工作区、Agent、会话短码、电脑本地时间');
    await p.expectText('#style-sample-body', local);
    await p.tab('overview');
    assert.match(await p.text('#overview-sample-body'), beijing); // 草稿不影响概览
    await p.tab('service');
    await p.$('#preview').click();
    await p.expectText('#preview-body', /电脑本地时间 12-22 11:48 UTC\+0/);

    await p.tab('message');
    await p.$('#content-save').click();
    await p.expectText('#content-result', /内容设置已保存/);
    await p.expectText('#overview-sample-body', local);
    await p.restart();
    await p.ready();
    await p.expectText('#overview-sample-body', local);
    await p.open('content');
    await p.$('#content-fields > summary').click();
    assert.equal(await zone.inputValue(), 'local');

    await zone.selectOption('beijing');
    await p.$('#content-discard').click();
    assert.equal(await zone.inputValue(), 'local');
  } finally {
    if (before === undefined) delete process.env.TZ;
    else process.env.TZ = before;
  }
});

panelTest('改用电脑本地时间不改变旧自定义模板，新复制的模板标注与变量一致', {
  content: { ...DEFAULT_CONTENT, timeZone: 'local' },
  style: { preset: 'custom', title: '旧版 {{status}}', body: '北京时间 {{time}}', showTitle: true },
}, async (p) => {
  await p.ready();
  await p.expectText('#overview-sample-body', '北京时间 12-22 19:48 · Notify');
  await p.open('content');
  assert.match(await p.text('#content-fields-help'), /\{\{time\}\} 始终为北京时间/);
  await p.open('style');
  assert.equal(await p.$('#style-body').inputValue(), '北京时间 {{time}}');
  await p.$('#style-preset').selectOption('session');
  await p.expectText('#style-sample-body', /电脑本地时间 12-2\d \d\d:\d\d UTC[+-]\d/);
  await p.$('#style-copy').click();
  await p.$('#style-confirm-copy').click();
  const body = await p.$('#style-body').inputValue();
  assert.match(body, /电脑本地时间 \{\{localTime\}\}/);
  assert.doesNotMatch(body, /北京时间|\{\{time\}\}/);
  await p.expectText('#style-sample-body', /电脑本地时间 12-2\d \d\d:\d\d UTC[+-]\d/);
  await p.$('#style-save').click();
  await p.expectText('#style-result', '样式已保存。');
});

panelTest('旧 worker 不支持时间标准时隐藏该项，保存内容不提交新字段', { noTimeZone: true }, async (p) => {
  await p.ready();
  await p.open('content');
  await p.$('#content-fields > summary').click();
  assert.equal(await p.$('#content-time').isVisible(), true);
  assert.equal(await p.$('#content-zone').isVisible(), false);
  assert.match(await p.text('#content-fields-list'), /北京时间$/);
  await p.$('#content-code').click();
  await p.$('#content-save').click();
  await p.expectText('#content-result', /内容设置已保存/);
  assert.equal('timeZone' in p.writes()[0].params.content, false);
});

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
