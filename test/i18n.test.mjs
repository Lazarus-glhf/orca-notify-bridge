// 中英文切换：Worker 的保存与输出，以及两份词典是否覆盖源码中的全部中文。面板交互见 i18n.browser.mjs。
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { test } from 'node:test';
import vm from 'node:vm';

import { DEFAULT_CONTENT } from '../src/content.mjs';
import { LABELS, MESSAGES, format, languageOf, localize, restoreLanguage } from '../src/i18n.mjs';
import { RULE_REASONS } from '../src/rules.mjs';
import { DEFAULT_STYLE, STYLES } from '../src/style.mjs';
import { normalizeTarget } from '../src/transport.mjs';
import { createWorker } from '../src/worker.mjs';

const T0 = 1_700_000_000_000; // 北京时间 11-15 06:13
const LIMIT = 180_000;
const HAN = /\p{Script=Han}/u;
const CHINESE = /[\p{Script=Han}\u3000-\u303f\uff00-\uffef]/u; // 另含中文标点和全角字符
const TARGET = normalizeTarget({ preset: 'apprise', url: 'https://notify.example.test/hook', headers: '{}' });
const CONFIG = { enabled: true, attention: true, success: true, failure: true, cancelled: true, neutral: true };
const ALWAYS = { mode: 'always', orcaMinutes: 3, systemMinutes: 3, waitForIdle: true };
const SUMMARY = { ...DEFAULT_CONTENT, enabled: true };
const REPLY = '订单导出功能已完成，单元测试全部通过。';

const flush = async () => {
  for (let i = 0; i < 5; i += 1) await new Promise((resolve) => { setImmediate(resolve); });
};

/** orcaLanguage 是面板上次报告的结果，默认模拟 Orca 为中文界面，传 undefined 表示从未报告。 */
async function setup({ saved = {}, target = TARGET, status = 200, tool = 'ready' } = {}) {
  const stored = new Map(Object.entries({ config: CONFIG, policy: ALWAYS, orcaLanguage: 'zh-CN', ...saved })
    .filter(([, value]) => value !== undefined));
  const secret = new Map(target ? [['target', JSON.stringify(target)]] : []);
  const handlers = new Map();
  const posts = [];
  const bars = [];
  const requests = [];
  const register = (name, handler) => {
    handlers.set(name, handler);
    return { dispose: () => handlers.delete(name) };
  };
  const area = (map) => ({
    get: async (key) => map.get(key),
    set: async (key, value) => { map.set(key, structuredClone(value)); },
    delete: async (key) => { map.delete(key); },
  });
  let time = T0;
  let report;
  let command;
  const ctx = { stored, posts, bars, requests, tool, status, body: '{}' };
  const orca = {
    events: { on: register },
    commands: { register },
    panels: { handle: register, post: (_, value) => { posts.push(structuredClone(value)); } },
    storage: area(stored),
    secrets: area(secret),
    host: { call: async (name, params) => {
      if (name === 'statusBar.update') bars.push(params);
      return name === 'workspace.list' ? { workspaces: [{ id: 'w', name: '阿尔法 Alpha' }] } : undefined;
    } },
  };
  const deps = {
    now: () => time,
    timers: { setTimeout: () => 0, clearTimeout() {} },
    startMonitor: (mode, onSample) => { report = onSample; return () => {}; },
    readReply: async () => REPLY,
    readPrompt: async () => null,
    readBotWorker: async () => 'other',
    bridge: {
      available: true, inspect: async () => ctx.tool, verify: async () => ctx.tool,
      start: async (handle) => { command = handle; }, check: async () => {},
      running: () => Boolean(command), stop() { command = undefined; },
    },
    fetch: async (url, init) => {
      requests.push(JSON.parse(init.body));
      return new Response(ctx.body, { status: ctx.status });
    },
  };
  let worker = createWorker(orca, deps);
  await worker.start();
  const request = (name, params) => handlers.get(`notify.${name}`)(params);
  return Object.assign(ctx, {
    orca, request,
    snapshot: () => request('snapshot'),
    /** 读取响应需要若干轮事件循环，等到“最近”变为预期文字。 */
    async expectLast(expected) {
      for (let i = 0; i < 50 && (await request('snapshot')).last !== expected; i += 1) await flush();
      assert.equal((await request('snapshot')).last, expected);
    },
    use: async (language) => assert.equal((await request('language', { language })).ok, true),
    command: (value) => command(value),
    toggle: () => handlers.get('toggle')(),
    async finish(outcome = 'success') {
      for (const [state, result] of [['working'], ['done', outcome]]) {
        time += 1000;
        handlers.get('agent.status.changed')({
          workspaceId: 'w', paneKey: 'p', sessionId: 's1', title: '修复登录', state, receivedAt: time,
          mainAgent: { state, outcome: result, stateStartedAt: time },
        });
      }
      await flush();
    },
    async idle() {
      time += LIMIT;
      report({ idleMs: LIMIT, at: time });
      await flush();
    },
    async restart() {
      worker.stop();
      worker = createWorker(orca, deps);
      await worker.start();
    },
    stop: () => worker.stop(),
  });
}

test('Orca 为中文时默认中文，切换后只写入 language，重启保持，无效的保存值回到跟随 Orca', async () => {
  const ctx = await setup();
  const before = await ctx.snapshot();
  assert.equal(before.language, 'zh-CN');
  assert.equal(before.languageMode, 'auto');
  assert.equal(before.last, '暂无记录');
  assert.equal(ctx.stored.has('language'), false);
  const keys = structuredClone(Object.fromEntries(ctx.stored));

  const result = await ctx.request('language', { language: 'en' });
  assert.equal(result.ok, true);
  assert.deepEqual(result.snapshot, { ...before, language: 'en', languageMode: 'en', last: 'No records yet' });
  assert.deepEqual(Object.fromEntries(ctx.stored), { ...keys, language: 'en' });
  assert.equal(ctx.posts.at(-1).language, 'en');

  await ctx.restart();
  assert.equal((await ctx.snapshot()).language, 'en');
  assert.equal((await ctx.snapshot()).last, 'No records yet');
  await ctx.use('zh-CN');
  await ctx.restart();
  assert.equal((await ctx.snapshot()).last, '暂无记录');

  for (const value of ['fr', '', 1, null, {}, 'EN']) {
    ctx.stored.set('language', value);
    await ctx.restart();
    const { language, languageMode } = await ctx.snapshot();
    assert.deepEqual([language, languageMode], ['zh-CN', 'auto']);
    assert.equal(restoreLanguage(value), 'auto');
  }
  ctx.stop();
});

// ---- 跟随 Orca ----

const CHINESE_LOCALES = ['zh', 'zh-CN', 'zh-SG', 'zh-Hans', 'zh-Hans-CN', 'zh-TW', 'zh-HK', 'zh-MO', 'zh-Hant',
  'zh-Hant-HK', 'ZH-tw', 'zh_CN', 'zh_Hans_SG', 'zh-hant_MO', 'ZH_HANT_TW', ' zh-CN '];
const OTHER_LOCALES = ['en', 'en-US', 'ja', 'ko', 'de', 'fr', 'pt-BR', 'zha', 'x-zh', '',
  'zh-Latn', 'zh-Latn-CN', 'zh_Latn_pinyin', 'zh-Cyrl', 'zh-US', 'zh-Hans-US', 'zh-foo', 'zh-CN-foo', 'zh-CN-Hans',
  'zh-', 'zh_', 'zh--CN', 'zh-Hans-', 'zhCN', 'zh CN', 'zh-Han', 'zh-CN\nen'];
const languages = async (ctx) => {
  const { language, languageMode } = await ctx.snapshot();
  return [language, languageMode];
};

test('简体和繁体中文都用中文，其他语言和缺失用英文，面板与 Worker 的规则一致', async () => {
  const { api } = await loadPanelI18n();
  for (const [locales, expected] of [
    [CHINESE_LOCALES, 'zh-CN'], [[...OTHER_LOCALES, undefined, null, 1, {}], 'en'],
  ]) {
    for (const locale of locales) {
      assert.equal(languageOf(locale), expected, String(locale));
      assert.equal(api.fromLocale(locale), expected, String(locale));
    }
  }
});

test('从未报告时用英文，报告后快照、状态栏、推送和通知立即一致，不写入手动选择', async () => {
  const ctx = await setup({ saved: { orcaLanguage: undefined } });
  assert.deepEqual(await languages(ctx), ['en', 'auto']);
  assert.equal(ctx.bars.at(-1).text, 'Bridge · Always send');
  await ctx.finish();
  assert.match(ctx.requests.at(-1).title, /Turn ended/);

  const { ok, snapshot } = await ctx.request('locale', { locale: 'zh-Hant' });
  assert.equal(ok, true);
  assert.deepEqual([snapshot.language, snapshot.languageMode], ['zh-CN', 'auto']);
  assert.equal(ctx.posts.at(-1).language, 'zh-CN');
  assert.equal(ctx.bars.at(-1).text, 'Bridge · 始终发送');
  await ctx.finish();
  assert.match(ctx.requests.at(-1).title, /本轮已结束/);
  assert.equal(ctx.stored.has('language'), false);

  // 重启后没有面板报告，沿用上次的语言。
  await ctx.restart();
  assert.deepEqual(await languages(ctx), ['zh-CN', 'auto']);
  await ctx.finish();
  assert.match(ctx.requests.at(-1).title, /本轮已结束/);

  await ctx.request('locale', { locale: 'ja' });
  assert.deepEqual(await languages(ctx), ['en', 'auto']);
  await ctx.restart();
  assert.deepEqual(await languages(ctx), ['en', 'auto']);
  assert.equal(ctx.stored.has('language'), false);
  ctx.stop();
});

test('从未报告且未配置服务时，状态栏与插件清单的默认文字一致', async () => {
  const { contributes } = JSON.parse(await readFile(new URL('../orca-plugin.json', import.meta.url), 'utf8'));
  const ctx = await setup({ saved: { orcaLanguage: undefined }, target: null });
  assert.equal(ctx.bars[0].text, contributes.statusBarItems[0].text);
  assert.doesNotMatch(ctx.bars[0].tooltip, HAN);
  ctx.stop();
});

test('手动选择优先于 Orca，切回跟随后用最近一次报告的语言，重启后保持', async () => {
  for (const [manual, locale, followed] of [
    ['zh-CN', 'en', 'en'], ['zh-CN', 'zh-Latn', 'en'], ['en', 'zh-TW', 'zh-CN'],
  ]) {
    const ctx = await setup({ saved: { language: manual, orcaLanguage: undefined } }); // 旧版本保存的选择
    assert.deepEqual(await languages(ctx), [manual, manual]);
    const posts = ctx.posts.length;
    assert.equal((await ctx.request('locale', { locale })).ok, true);
    assert.deepEqual(await languages(ctx), [manual, manual]);
    assert.equal(ctx.posts.length, posts); // 实际语言没有变化，不推送
    assert.equal(ctx.stored.get('language'), manual);
    await ctx.restart();
    assert.deepEqual(await languages(ctx), [manual, manual]);

    await ctx.use('auto');
    assert.equal(ctx.posts.at(-1).language, followed);
    for (let i = 0; i < 2; i += 1) {
      assert.deepEqual(await languages(ctx), [followed, 'auto']);
      await ctx.restart();
    }
    ctx.stop();
  }
});

test('拒绝无效的 Orca 语言，保存失败时本次仍生效，再次报告会重试', async () => {
  const ctx = await setup();
  for (const params of [undefined, {}, { locale: '' }, { locale: ' ' }, { locale: ['en'] }, { locale: 'e'.repeat(65) }]) {
    assert.deepEqual(await ctx.request('locale', params), { ok: false, error: '语言设置无效' });
  }
  assert.deepEqual(await languages(ctx), ['zh-CN', 'auto']);

  const { set } = ctx.orca.storage;
  ctx.orca.storage.set = async () => { throw new Error('secret-detail'); };
  assert.equal((await ctx.request('locale', { locale: 'en' })).ok, true);
  assert.deepEqual(await languages(ctx), ['en', 'auto']);
  assert.equal(ctx.stored.get('orcaLanguage'), 'zh-CN');
  ctx.orca.storage.set = set;
  await ctx.request('locale', { locale: 'en' });
  assert.equal(ctx.stored.get('orcaLanguage'), 'en');

  ctx.stored.set('orcaLanguage', 'fr');
  await ctx.restart();
  assert.deepEqual(await languages(ctx), ['en', 'auto']);
  ctx.stop();
});

test('Orca 语言变化不取消待发通知，发送时使用新语言', async () => {
  const ctx = await setup({ saved: { policy: { ...ALWAYS, mode: 'orca' } } });
  await ctx.finish();
  await ctx.request('locale', { locale: 'de' });
  await ctx.idle();
  assert.equal(ctx.requests.length, 1);
  assert.match(ctx.requests[0].title, /Turn ended/);
  ctx.stop();
});

test('拒绝无效语言和并发保存，读写失败时保持原语言，不泄露底层错误', async () => {
  const ctx = await setup();
  for (const params of [undefined, {}, { language: 'fr' }, { language: ['en'] }]) {
    assert.deepEqual(await ctx.request('language', params), { ok: false, error: '语言设置无效' });
  }
  const { set, get } = ctx.orca.storage;
  let release;
  ctx.orca.storage.set = () => new Promise((_, reject) => { release = reject; });
  const pending = ctx.request('language', { language: 'en' });
  assert.deepEqual(await ctx.request('language', { language: 'en' }), { ok: false, error: '请稍后重试' });
  release(new Error('secret-detail'));
  assert.deepEqual(await pending, { ok: false, error: '保存语言设置失败' });
  assert.equal((await ctx.snapshot()).language, 'zh-CN');

  ctx.orca.storage.set = set;
  await ctx.use('en');
  assert.deepEqual(await ctx.request('language', {}), { ok: false, error: 'Invalid language setting' });
  ctx.orca.storage.get = async (key) => {
    if (key === 'language') throw new Error('secret-detail');
    return get(key);
  };
  await ctx.restart();
  const snapshot = await ctx.snapshot();
  assert.equal(snapshot.language, 'zh-CN');
  assert.equal(snapshot.last, '暂无记录');
  assert.equal(snapshot.config.enabled, true); // 语言读取失败不影响通知
  ctx.stop();
});

test('切换语言不取消待发通知，发送时使用新语言', async () => {
  const ctx = await setup({ saved: { policy: { ...ALWAYS, mode: 'orca' } } });
  await ctx.finish();
  assert.equal(ctx.requests.length, 0);
  await ctx.use('en');
  await ctx.idle();
  assert.equal(ctx.requests.length, 1);
  assert.match(ctx.requests[0].title, /^ℹ️ Turn ended \| /);
  assert.equal((await ctx.snapshot()).last, 'Sent (Completed)');
  await ctx.use('zh-CN');
  assert.equal((await ctx.snapshot()).last, '已发送（正常结束）'); // 已有记录随语言显示
  ctx.stop();
});

test('内置通知随语言变化，名称、类型、标签和格式不变', async () => {
  const cards = {};
  for (const language of ['zh-CN', 'en']) {
    const ctx = await setup({ saved: { language } });
    await ctx.finish();
    [cards[language]] = ctx.requests;
    ctx.stop();
  }
  const { en, 'zh-CN': zh } = cards;
  assert.match(zh.title, /^ℹ️ 本轮已结束｜修复登录 · [A-F0-9]{4}$/);
  assert.match(en.title, /^ℹ️ Turn ended \| 修复登录 · [A-F0-9]{4}$/);
  assert.equal(zh.body, '阿尔法 Alpha · Orca\n北京时间 11-15 06:13 · Notify');
  assert.equal(en.body, '阿尔法 Alpha · Orca\nBeijing time 11-15 06:13 · Notify');
  for (const card of [zh, en]) {
    const { title, body, ...rest } = card;
    assert.deepEqual(rest, { type: 'info', tag: 'mobile', format: 'markdown' });
  }
});

test('英文界面不改动自定义模板、回复和机器字段，只有可读变量随语言变化', async () => {
  const style = { ...DEFAULT_STYLE, preset: 'custom', device: '家里', keyword: '通知',
    title: '标题：{{status}}', body: '{{workspace}} {{event}} {{type}} {{color}}\n{{reply}}\n会话：固定文字' };
  const body = `阿尔法 Alpha completed success green\n${REPLY}\n会话：固定文字 · 通知`;
  for (const [language, status] of [['zh-CN', '正常结束'], ['en', 'Completed']]) {
    const ctx = await setup({ saved: { language, style, content: SUMMARY } });
    await ctx.finish();
    assert.equal(ctx.requests[0].title, `【家里】标题：${status}`);
    assert.equal(ctx.requests[0].body, body);
    const snapshot = await ctx.snapshot();
    assert.deepEqual(snapshot.style, style);
    assert.deepEqual(snapshot.styles, STYLES);
    assert.deepEqual(ctx.stored.get('style'), style);
    ctx.stop();
  }
});

test('英文示例与中文示例的识别结果相同，各样式不含中文', async () => {
  const ctx = await setup({ saved: { content: { ...SUMMARY, showDuration: true } } });
  const statuses = {
    question: 'Needs your confirmation', completed: 'Done', replied: 'Replied', missing: 'Turn ended', sensitive: 'Turn ended',
  };
  const cases = [
    ...Object.keys(statuses).map((replyExample) => ({ kind: 'success', replyExample })),
    ...['attention', 'failure', 'cancelled', 'neutral'].map((kind) => ({ kind })),
  ];
  for (const preset of Object.keys(STYLES)) {
    for (const item of cases) {
      const params = { ...item, style: { ...DEFAULT_STYLE, preset } };
      await ctx.use('zh-CN');
      const zh = await ctx.request('sample', params);
      const zhFeishu = JSON.parse((await ctx.request('preview', { ...params, preset: 'feishu' })).body);
      await ctx.use('en');
      const en = await ctx.request('sample', params);
      const feishu = JSON.parse((await ctx.request('preview', { ...params, preset: 'feishu' })).body);
      const name = JSON.stringify([preset, item]);
      assert.equal(zh.ok && en.ok, true, name);
      assert.match(zh.title + zh.body, HAN, name);
      assert.doesNotMatch(en.title + en.body, HAN, name);
      assert.equal(en.color, zh.color, name);
      assert.equal(feishu.card.header.template, zhFeishu.card.header.template, name);
      assert.equal(feishu.card.header.title.content, en.title, name);
      assert.equal(feishu.card.elements[0].text.content, en.body, name);
      if (item.replyExample) assert.ok(en.title.includes(statuses[item.replyExample]), name);
      assert.doesNotMatch(en.body, /EXAMPLE_ONLY/);
    }
  }
  ctx.stop();
});

test('测试通知使用英文内容和模拟标记，失败时给出英文建议', async () => {
  const ctx = await setup({ saved: { language: 'en', content: SUMMARY } });
  const { target: { id }, last } = await ctx.snapshot();
  assert.deepEqual(await ctx.request('test', { id }), { ok: true });
  assert.match(ctx.requests[0].title, /^【Simulated test】✅ Done \| Order export · 7A3F$/);
  assert.match(ctx.requests[0].body, /^【Simulated test】/);
  assert.doesNotMatch(ctx.requests[0].body, HAN);
  assert.equal((await ctx.snapshot()).last, last);
  ctx.status = 401;
  assert.deepEqual(await ctx.request('test', { id }),
    { ok: false, error: 'Authentication failed (HTTP 401). Check the request headers' });
  assert.deepEqual(await ctx.request('test', { id: 'old' }),
    { ok: false, error: 'The message service has changed. Check the host and try again' });
  ctx.stop();
});

test('状态栏、最近记录、校验错误、快捷命令回执和控制提示都随语言变化', async () => {
  const ctx = await setup({ saved: { quickControl: { enabled: true, muteUntil: 0 } } });
  assert.equal(ctx.bars.at(-1).text, 'Bridge · 始终发送');
  await assert.rejects(ctx.request('configure', {}), { message: '配置格式无效' });
  await ctx.use('en');
  assert.deepEqual(ctx.bars.at(-1), { id: 'notify', text: 'Bridge · Always send',
    tooltip: 'Sends right away without checking activity. Click to turn notifications off' });

  ctx.status = 401;
  await ctx.finish('failure');
  assert.equal((await ctx.snapshot()).last, 'Send failed (Failed): Authentication failed (HTTP 401)');

  await assert.rejects(ctx.request('configure', {}), { message: 'Invalid settings format' });
  const errors = [
    ['style', { style: { ...DEFAULT_STYLE, device: 'a/b' } }, /^Device alias is limited to 24 characters/],
    ['policy', { policy: { ...ALWAYS, orcaMinutes: 0 } }, /^The wait must be .* from 1 to 120$/],
    ['content', { content: { ...SUMMARY, maxChars: 1 } }, /^The length must be .* from 50 to 1000$/],
    ['bot', { key: 'x' }, /^Invalid Bot notification setting$/],
    ['workers', { mute: 1 }, /^Invalid Bot Worker setting$/],
    ['preview', { kind: 'success', preset: 'custom', template: '{' }, /^The template is not valid JSON$/],
  ];
  for (const [name, params, expected] of errors) {
    const result = await ctx.request(name, params);
    assert.equal(result.ok, false, name);
    assert.match(result.error, expected);
  }

  for (const value of ['status', 'mute 1h', 'mode orca', 'mode system 5', 'mode never', 'mode always', 'unmute', 'off', 'on']) {
    const reply = await ctx.command(value);
    assert.equal(reply.ok, true, value);
    assert.doesNotMatch(reply.message, CHINESE, value);
    await flush();
    assert.doesNotMatch(ctx.bars.at(-1).text + ctx.bars.at(-1).tooltip, CHINESE, value);
  }
  assert.deepEqual(await ctx.command('mode other'), { ok: false, message: 'Unsupported command.' });

  ctx.tool = 'invalid';
  const checked = await ctx.request('control', { action: 'check' });
  assert.match(checked.error, /^The installed control tool failed verification/);
  assert.equal(checked.snapshot.control.error, checked.error);
  await ctx.toggle();
  assert.equal(ctx.bars.at(-1).text, 'Bridge · Off');
  ctx.stop();
});

test('通知规则的错误和拦截原因使用英文，名称和 ID 原样保留', async () => {
  const ctx = await setup({ saved: { language: 'en' } });
  const { rules } = await ctx.snapshot();
  const save = (change, extra) => ctx.request('rules', { rules: { ...rules, ...change }, ...extra });
  for (const [change, expected, extra] of [
    [{ preset: 'x' }, 'Invalid rule preset'],
    [{ quiet: { ...rules.quiet, end: rules.quiet.start } }, 'Quiet hours must start and end at different times'],
    [{ workspaces: { mode: 'include', items: [] } }, 'Workspace: enter at least one'],
    [{ agents: { mode: 'include', items: [''] } }, 'Agent: the list contains an invalid entry'],
    [{}, 'The rules were changed elsewhere. Discard this draft and edit again.',
      { baseRules: { ...rules, preset: 'attention' } }],
  ]) {
    const result = await save(change, extra);
    assert.equal(result.ok, false);
    assert.equal(result.error, expected);
  }
  assert.deepEqual(await ctx.request('rules', { action: 'options' }),
    { ok: true, workspaces: [{ id: 'w', name: '阿尔法 Alpha' }] });

  // “取消”也是词典中的词，作为工作区名时不能翻译。
  const workspaces = { mode: 'include', items: ['取消'] };
  assert.deepEqual((await save({ workspaces })).snapshot.rules.workspaces, workspaces);
  assert.deepEqual(ctx.stored.get('rules').workspaces, workspaces);
  await ctx.finish();
  await ctx.expectLast('Not sent (Completed): workspace filter');
  assert.equal(ctx.requests.length, 0);
  await ctx.use('zh-CN');
  assert.equal((await ctx.snapshot()).last, '未发送（正常结束）：工作区过滤');
  assert.deepEqual((await ctx.snapshot()).rules.workspaces, workspaces);

  await ctx.use('en');
  ctx.stored.set('rules', { preset: 'broken' });
  await ctx.restart();
  await ctx.expectLast('Could not read the notification rules. Sending is paused, save them again on the Rules page');
  assert.equal((await save({})).snapshot.last, 'Notification rules saved again. Sending has resumed');
  ctx.orca.host.call = async () => { throw new Error('secret-detail'); };
  assert.deepEqual(await ctx.request('rules', { action: 'options' }),
    { ok: false, error: 'Could not read the workspaces for now. You can enter names or IDs yourself' });
  ctx.stop();
});

test('重发和自动重试使用英文，切换语言不清除可重发的失败', async () => {
  const ctx = await setup({ saved: { language: 'en' }, status: 503 });
  const { target: { id: target } } = await ctx.snapshot();
  const deliver = async (params) => (await ctx.request('delivery', params)).error;
  assert.equal(await deliver({ action: 'x' }), 'Unsupported action');
  assert.equal(await deliver({ action: 'retry', enabled: 1 }), 'Invalid automatic retry setting');
  assert.equal(await deliver({ action: 'retry', enabled: true, target: 'old' }),
    'The message service has changed. Check it and try again');
  assert.equal(await deliver({ action: 'retry', enabled: true, target }),
    'Confirm that the receiver supports idempotency keys first');

  await ctx.finish();
  await ctx.expectLast('Send failed (Completed): The service returned HTTP 503');
  const { failure } = (await ctx.snapshot()).delivery;
  await ctx.use('zh-CN');
  assert.equal((await ctx.snapshot()).last, '发送失败（正常结束）：服务返回 HTTP 503');
  await ctx.use('en');
  assert.deepEqual((await ctx.snapshot()).delivery.failure, failure);
  assert.equal(await deliver({ action: 'resend', id: failure.id }),
    'Confirm that a duplicate notification is acceptable first');
  assert.equal(await deliver({ action: 'resend', id: 'old', confirmed: true }),
    'This failed notification is no longer valid and cannot be resent');
  assert.equal(await deliver({ action: 'resend', id: failure.id, confirmed: true }), 'The service returned HTTP 503');
  ctx.status = 200;
  const { id } = (await ctx.snapshot()).delivery.failure;
  assert.equal(await deliver({ action: 'resend', id, confirmed: true }), '');
  await ctx.expectLast('Sent (Completed): resent manually');
  assert.equal(ctx.requests.length, 3);
  assert.deepEqual(ctx.requests[2], ctx.requests[0]);

  assert.equal(await deliver({ action: 'retry', enabled: true, target, confirmed: true }), '');
  ctx.status = 503;
  await ctx.finish();
  await ctx.expectLast('Send failed (Completed): The service returned HTTP 503. Retrying once shortly');
  assert.equal((await ctx.request('rules', { rules: (await ctx.snapshot()).rules })).ok, true);
  await ctx.expectLast('Send failed (Completed): The service returned HTTP 503. Automatic retry canceled');
  ctx.stop();
});

test('官方机器人的业务失败和未确认结果使用英文', async () => {
  const ctx = await setup({ saved: { language: 'en' }, target: normalizeTarget({
    preset: 'feishu', url: 'https://open.feishu.cn/open-apis/bot/v2/hook/key', headers: '{}',
  }) });
  await ctx.finish();
  await ctx.expectLast('Sent (Completed): could not confirm that the service processed it');
  ctx.body = '{"code":19024,"msg":"机密响应"}';
  await ctx.finish('failure');
  await ctx.expectLast('Send failed (Failed): Service error: blocked by the bot’s security settings');
  const { target: { id } } = await ctx.snapshot();
  assert.deepEqual(await ctx.request('test', { id }), { ok: false,
    error: 'Service error: blocked by the bot’s security settings. Check the bot address, security settings and body format' });
  const result = await ctx.request('delivery', { action: 'retry', enabled: true, target: id, confirmed: true });
  assert.equal(result.error, 'This service does not support idempotency keys, so automatic retry is unavailable');
  ctx.stop();
});

test('偏好的差异、提示和错误使用英文，导出的 JSON 与语言无关', async () => {
  const ctx = await setup();
  const exported = await ctx.request('preferences', { action: 'export' });
  await ctx.use('en');
  assert.deepEqual(await ctx.request('preferences', { action: 'export' }), exported);
  const data = JSON.parse(exported.text);
  data.types.cancelled = false;
  data.policy.mode = 'orca';
  data.policy.orcaMinutes = 12;
  data.style.preset = 'compact';
  data.content.maxChars = 500;
  const preview = (text) => ctx.request('preferences', { action: 'preview', text });
  const { ok, changes, notes } = await preview(JSON.stringify(data));
  assert.equal(ok, true);
  assert.deepEqual(changes.map(({ label, from, to }) => `${label}: ${from} → ${to}`), [
    'Canceled: On → Off', 'Send policy: Always send → Send when Orca is idle', 'Orca idle time: 3 min → 12 min',
    'Style preset: Status and to-dos first → Compact, two lines',
    `Max characters: ${DEFAULT_CONTENT.maxChars} characters → 500 characters`,
  ]);
  assert.deepEqual(notes, ['Notifications are on, so the new settings apply as soon as you confirm.']);
  assert.equal((await preview('x')).error, 'This is not valid JSON. Paste the complete export');
  assert.equal((await preview(' '.repeat(5000))).error,
    'The preferences data is too long. The maximum is 4096 characters');
  assert.equal((await ctx.request('preferences', { action: 'apply', token: 'x' })).error,
    'The preview is no longer valid. Preview again');
  assert.deepEqual(ctx.stored.get('config'), CONFIG);
  ctx.stop();
});

test('localize 只翻译收录的文字，format 不翻译参数，中文原样返回', () => {
  assert.equal(localize('发送失败（执行失败）：服务返回 HTTP 503', 'en'), 'Send failed (Failed): The service returned HTTP 503');
  assert.equal(localize('用户自己写的内容', 'en'), '用户自己写的内容');
  assert.equal(format('会话：{0}', 'en', '已完成 {0}'), 'Session: 已完成 {0}');
  for (const key of [...Object.keys(MESSAGES), ...Object.keys(LABELS)]) {
    assert.equal(localize(key, 'zh-CN'), key);
    assert.equal(format(key, 'zh-CN', '{0}', '{1}'), key);
  }
});

// ---- 词典覆盖 ----

const holes = (value) => (value.match(/\{\{\w+\}\}|\{\d\}/g) ?? []).sort();

function checkEntries(entries, allowed = []) {
  for (const [key, value] of entries) {
    assert.deepEqual(holes(value), holes(key), `占位符不一致：${key}`);
    assert.ok(value.trim(), `译文为空：${key}`);
    if (!allowed.includes(key)) assert.doesNotMatch(value, HAN, `译文含中文：${key}`);
  }
}

test('Worker 源码中的固定文字都有英文', async () => {
  checkEntries([...Object.entries(MESSAGES), ...Object.entries(LABELS)]);
  const folder = new URL('../src/', import.meta.url);
  // focus 的错误只面向开发者，local-bridge 的文字在下面单独列出。
  const names = (await readdir(folder)).filter((name) => (
    name.endsWith('.mjs') && !['i18n.mjs', 'focus.mjs', 'local-bridge.mjs'].includes(name)));
  const texts = [
    // 由变量拼接或条件选择，无法从源码直接取出。
    '请稍后重试。', '不支持该操作。', '目标已保存，通知已关闭', '已清除目标',
    '本机控制连接失败，请检查是否有其他 Orca 实例已开启控制，再重新检测。',
    ...['已静音 Bot 的需要处理', '已静音 Bot Worker', '已静音核心 Bot 回复'].map((reason) => `未发送（需要处理）：${reason}`),
    ...['Worker', '会话'].map((name) => `已发送（正常结束）：未能确认是否为 Bot ${name}`),
    ...['Bot Worker ', 'Bot 通知'].map((name) => `${name}设置读取失败，已关闭静音`),
    ...['：手动重发', '：手动重发，未能确认业务结果', '：未能确认业务结果',
      ...['Worker', '会话'].map((name) => `：未能确认是否为 Bot ${name}，未能确认业务结果`),
    ].map((note) => `已发送（正常结束）${note}`),
    ...['稍后自动重试一次', '已取消自动重试'].map((note) => `发送失败（执行失败）：服务返回 HTTP 503，${note}`),
    ...Object.values(RULE_REASONS).flatMap((reason) => [`未发送（需要处理）：${reason}`, `当前规则不允许发送：${reason}`]),
    '当前设置不允许发送这类通知', '业务失败：发送过于频繁，请检查机器人地址、安全设置和请求体格式',
  ];
  const keys = [];
  for (const name of names) {
    const source = await readFile(new URL(name, folder), 'utf8');
    const found = [
      ...source.matchAll(/(?:\bfail|\brefuse|Error)\(\s*(['`])(.*?)\1/g),
      ...source.matchAll(/\b(?:error|message): (['`])(.*?)\1/g),
      ...source.matchAll(/\b(?:last|error) = (')(.*?)\1/g),
      ...source.matchAll(/\bdrop\(job, (')(.*?)\1/g),
    ].map((match) => match[2]);
    for (const value of found) {
      const parts = value.includes('${name}') && name === 'worker.mjs' ? ['Bot Worker ', 'Bot 通知'] : ['3'];
      for (const part of parts) texts.push(value.replace(/\$\{[^}]*\}/g, part));
    }
    keys.push(...[...source.matchAll(/\b(?:say|format)\(\s*'([^']+)'/g)].map((match) => match[1]));
  }
  assert.ok(texts.length > 60 && keys.length > 20);
  assert.deepEqual(texts.filter((value) => HAN.test(localize(value, 'en'))), []);
  assert.deepEqual(keys.filter((key) => CHINESE.test(key) && !(key in LABELS) && !(key in MESSAGES)), []);
});

/** 取出脚本中的全部字符串，模板中的表达式依次记为 {0}、{1}，跳过注释和正则。 */
function literals(source) {
  const found = [];
  let i = 0;
  function quoted(end) {
    let value = '';
    let count = 0;
    i += 1;
    while (source[i] !== end) {
      assert.ok(i < source.length, '字符串没有结束');
      if (source[i] === '\\') {
        value += source[i + 1];
        i += 2;
      } else if (end === '`' && source.startsWith('${', i)) {
        i += 2;
        code('}');
        value += `{${count}}`;
        count += 1;
      } else {
        value += source[i];
        i += 1;
      }
    }
    i += 1;
    found.push(value);
  }
  function regex() {
    let group = false;
    for (i += 1; group || source[i] !== '/'; i += 1) {
      assert.ok(i < source.length, '正则没有结束');
      if (source[i] === '\\') i += 1;
      else if (source[i] === '[') group = true;
      else if (source[i] === ']') group = false;
    }
    i += 1;
  }
  function code(end) {
    let depth = 0;
    let before = '(';
    while (i < source.length) {
      const char = source[i];
      if (char === end && depth === 0) {
        i += 1;
        return;
      }
      if ('"\'`'.includes(char)) {
        quoted(char);
        before = char;
      } else if (source.startsWith('//', i)) {
        while (i < source.length && source[i] !== '\n') i += 1;
      } else if (char === '/' && '(,=:[!&|?{};>'.includes(before)) {
        regex();
        before = '/';
      } else {
        if (char === '{') depth += 1;
        if (char === '}') depth -= 1;
        if (char.trim()) before = char;
        i += 1;
      }
    }
  }
  code('');
  return found;
}

test('规则、投递、回执、服务预设、偏好和引导中的全部中文都有英文', async () => {
  const units = ['分钟', '字']; // 只与数字一起显示，词典收录的是整个数值
  for (const name of ['rules', 'delivery', 'receipt', 'services', 'preferences', 'guide']) {
    const source = await readFile(new URL(`../src/${name}.mjs`, import.meta.url), 'utf8');
    const texts = literals(source.replace(/\/\*[\s\S]*?\*\//g, '')).filter((value) => HAN.test(value));
    assert.ok(texts.length > 0, name);
    assert.deepEqual(texts.filter((value) => !units.includes(value) && HAN.test(localize(value, 'en'))), [], name);
  }
});

const readPanel = (name) => readFile(new URL(`../panel/${name}`, import.meta.url), 'utf8');

async function loadPanelI18n() {
  const window = {};
  const document = { documentElement: {}, createTreeWalker: () => ({ nextNode: () => null }) };
  vm.runInNewContext(await readPanel('i18n.js'), { window, document });
  return { api: window.NotifyI18n, document };
}

test('面板的全部中文都有英文，占位符一致', async () => {
  assert.deepEqual(literals('f("a", `b${x ? "c" : `d${1}`}e${2}`, /["\'/]/) // "z"'), ['a', 'c', 'd{0}', 'b{0}e{1}']);
  const { api } = await loadPanelI18n();
  const words = api.dictionaries.en;
  checkEntries(Object.entries(words), ['语言 / Language', '简体中文']);

  const [html, js] = await Promise.all(['index.html', 'panel.js'].map(readPanel));
  const texts = [
    ...html.replace(/<!--[\s\S]*?-->/g, '').split(/<[^>]*>/),
    ...[...html.matchAll(/\s(?:aria-label|placeholder|title)="([^"]*)"/g)].map((match) => match[1]),
  ].map((value) => value.trim());
  const missing = [...texts, ...literals(js)].filter((value) => CHINESE.test(value) && !Object.hasOwn(words, value));
  assert.deepEqual([...new Set(missing)], []);

  // data-i18n 指定的键也须收录；重复的键会静默覆盖前一条译文。
  const custom = [...html.matchAll(/\sdata-i18n="([^"]*)"/g)].map((match) => match[1]);
  assert.ok(custom.length > 0);
  assert.deepEqual(custom.filter((key) => !Object.hasOwn(words, key)), []);
  const keys = [...(await readPanel('i18n.js')).matchAll(/^ {4}"([^"]+)":/gm)].map((match) => match[1]);
  assert.deepEqual(keys.filter((key, index) => keys.indexOf(key) !== index), []);
});

test('面板的 t 与 msg 按当前语言取文字，参数原样保留，未收录的文字显示中文', async () => {
  const { api, document } = await loadPanelI18n();
  const { t, msg } = api;
  const later = msg`${msg('标题')}最多 ${120} 字。`;
  assert.deepEqual([...api.languages], ['zh-CN', 'en']);
  assert.equal(api.language(), 'zh-CN');
  assert.equal(api.locale(), undefined);
  assert.equal(t(later), '标题最多 120 字。');
  assert.equal(api.gap(), '');
  api.set('en');
  assert.equal(api.gap(), ' ');
  assert.equal(document.documentElement.lang, 'en');
  assert.equal(api.locale(), 'en');
  assert.equal(t(later), 'Title: at most 120 characters.');
  assert.equal(t`已复制：${'保存 {0}'}`, 'Copied: 保存 {0}');
  assert.equal(t({ raw: '保存' }), '保存');
  assert.equal(t('没有收录的文字'), '没有收录的文字');
  api.set('fr');
  assert.equal(api.language(), 'zh-CN');
});
