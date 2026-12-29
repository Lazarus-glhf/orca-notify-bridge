// Bot 事项提醒的 Worker 部分：配置、启停、投递和卡片。模拟宿主、时钟和 fetch，不联网也不运行 CLI。
// 大部分用例注入假的 feed，只检查 Worker 与契约的衔接；末尾用真实 feed 和注入的 itemReader。
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { renderCard } from '../src/card.mjs';
import { DEFAULT_CONTENT } from '../src/content.mjs';
import { DEFAULT_RULES } from '../src/rules.mjs';
import { DEFAULT_STYLE, STYLES } from '../src/style.mjs';
import { normalizeTarget } from '../src/transport.mjs';
import { createWorker } from '../src/worker.mjs';

const T0 = 1_700_000_000_000;
const LIMIT = 180_000;
const CONFIG = { enabled: true, attention: true, success: true, failure: true, cancelled: true, neutral: true };
const ALWAYS = { mode: 'always', orcaMinutes: 3, systemMinutes: 3, waitForIdle: true };
const ORCA = { ...ALWAYS, mode: 'orca' };
const SESSIONS_OFF = { enabled: true, attention: false, success: false, failure: false, cancelled: false, neutral: false };
/** 各类别对应的通知类型和状态文字。 */
const ITEMS = {
  created: ['success', '创建事项'], choice: ['attention', '等待选择'], reply: ['attention', '等待回复'],
  assigned: ['attention', '转交给我'], done: ['success', '事项已完成'], canceled: ['cancelled', '事项已取消'],
  snooze: ['attention', '暂缓已到期'], usage: ['attention', '用量限制暂停'],
};
const isAsk = (item) => item === 'choice' || item === 'reply';
const every = (value) => Object.fromEntries(Object.keys(ITEMS).map((item) => [item, value]));
const OFF = { ...every(false), poll: false, interval: 120 };
const ON = { ...OFF, ...every(true) };
const FIRST = { ...OFF, created: true, choice: true, reply: true };
const SUMMARY = { ...DEFAULT_CONTENT, enabled: true };
const TARGET = normalizeTarget({ preset: 'apprise', url: 'https://notify.example.test/hook', headers: '{}' });
const DETAIL = { title: '选择数据库', question: '用哪个数据库？', options: ['保留现状', '改用新库'] };
const SECRET = 'api_key=EXAMPLE_ONLY_NOT_A_REAL_KEY_000000';
const BOT = { id: 'bot-1', name: '数据助手', agent: 'claude', paused: false };
const READER = { roster: async () => [], list: async () => [], show: async () => null };

const flush = async () => {
  for (let i = 0; i < 5; i += 1) await new Promise((resolve) => { setImmediate(resolve); });
};
/** 等到 check 成立；响应流可能需要多轮事件循环。 */
const until = async (check) => { for (let i = 0; i < 50 && !await check(); i += 1) await flush(); };
function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}
const rulesOf = (change) => ({ ...structuredClone(DEFAULT_RULES), ...change });

async function setup({ saved = {}, target = TARGET, status = 200, realFeed = false, ...deps } = {}) {
  let time = T0;
  let lastId = 0;
  let seconds = 0;
  let report;
  const pending = new Map();
  const stored = new Map(Object.entries({ config: CONFIG, policy: ALWAYS, itemSettings: ON, orcaLanguage: 'zh-CN', ...saved })
    .filter(([, value]) => value !== undefined));
  const secrets = new Map(target ? [['target', JSON.stringify(target)]] : []);
  const handlers = new Map();
  const ctx = { stored, posts: [], calls: [], requests: [], configs: [], events: [], checks: 0, status, feeds: 0, feed: null };
  const register = (name, handler) => {
    handlers.set(name, handler);
    return { dispose: () => handlers.delete(name) };
  };
  const area = (map) => ({
    get: async (key) => map.get(key),
    set: async (key, value) => { map.set(key, structuredClone(value)); },
    delete: async (key) => { map.delete(key); },
  });
  const orca = {
    events: { on: register }, commands: { register },
    panels: { handle: register, post: (_, value) => { ctx.posts.push(structuredClone(value)); } },
    storage: area(stored), secrets: area(secrets),
    host: { call: async (name) => { if (name !== 'statusBar.update') ctx.calls.push(name); } },
  };
  const itemFeed = (options) => {
    ctx.feeds += 1;
    ctx.feed = options;
    return {
      configure: (value) => { ctx.configs.push(value && { ...value }); },
      event: (payload) => { ctx.events.push(payload); },
      stop: () => { ctx.stopped = true; },
    };
  };
  const options = {
    now: () => time,
    timers: {
      setTimeout(fn, ms) { lastId += 1; pending.set(lastId, { fn, due: time + ms }); return lastId; },
      clearTimeout: (id) => { pending.delete(id); },
    },
    startMonitor: (_, callback) => { report = callback; return () => {}; },
    readReply: async () => '', readPrompt: async () => null,
    readBotWorker: async () => { ctx.checks += 1; return 'core'; },
    bridge: {
      available: true, inspect: async () => 'ready', verify: async () => 'ready',
      start: async (handle) => { ctx.command = handle; }, check: async () => {}, running: () => true, stop() {},
    },
    fetch: async (_, init) => {
      ctx.requests.push(JSON.parse(init.body));
      return ctx.respond ? ctx.respond() : new Response('{}', { status: ctx.status });
    },
    itemReader: READER,
    ...(!realFeed && { itemFeed }),
    ...deps,
  };
  let worker = createWorker(orca, options);
  await worker.start();
  const request = (name, params) => handlers.get(`notify.${name}`)(params);
  return Object.assign(ctx, {
    orca, request,
    snapshot: () => request('snapshot'),
    state: async () => (await request('snapshot')).itemState,
    last: async () => (await request('snapshot')).last,
    reasons: async () => (await request('diagnostics')).records.map(({ reason }) => reason),
    save: (field, value) => request('bot', { key: 'itemSettings', field, value }),
    item(kind, { id = 'item:u1', verify = async () => DETAIL, ...rest } = {}) {
      ctx.feed.onItem({ id, kind, number: 12, workspace: '数据助手', agent: 'claude', verify, ...rest });
    },
    emit(state, outcome) {
      seconds += 1;
      handlers.get('agent.status.changed')({
        workspaceId: 'w', paneKey: 'p', sessionId: 's', state, receivedAt: time + seconds,
        mainAgent: { state, outcome, stateStartedAt: time + seconds },
      });
    },
    finish() { ctx.emit('working'); ctx.emit('done', 'success'); },
    async advance(ms) {
      time += ms;
      for (const [id, { fn, due }] of [...pending]) if (due <= time && pending.delete(id)) fn();
      await flush();
    },
    async sample(idleMs, after = 1000) {
      time += after;
      report({ idleMs, at: time });
      await flush();
    },
    async restart() {
      worker.stop();
      worker = createWorker(orca, options);
      await worker.start();
    },
    stop: () => worker.stop(),
  });
}

// ---- 设置 ----

test('默认全部关闭：不创建 feed，状态为 off', async () => {
  const ctx = await setup({ saved: { itemSettings: undefined } });
  const { itemSettings, itemAvailable, itemState } = await ctx.snapshot();
  assert.deepEqual([itemSettings, itemAvailable, itemState], [OFF, true, 'off']);
  ctx.finish();
  await flush();
  assert.deepEqual([ctx.feeds, ctx.stored.has('itemSettings')], [0, false]);
  ctx.stop();
});

test('按单字段保存，不改动其他设置，重启后保留', async () => {
  const ctx = await setup({ saved: { itemSettings: undefined } });
  const before = await ctx.snapshot();
  const others = structuredClone([...ctx.stored]);
  const expected = { ...OFF };
  for (const [field, value, state] of [
    ['choice', true, 'events'], ['poll', true, 'polling'], ['interval', 30, 'polling'], ['created', true, 'polling'],
    ['poll', false, 'events'], ['interval', 3600, 'events'],
  ]) {
    expected[field] = value;
    const result = await ctx.save(field, value);
    assert.deepEqual(result, { ok: true, snapshot: { ...before, itemSettings: expected, itemState: state } });
    assert.deepEqual(ctx.stored.get('itemSettings'), expected);
    assert.deepEqual(ctx.configs.at(-1), expected);
    assert.deepEqual(ctx.posts.at(-1), result.snapshot);
  }
  assert.deepEqual([...ctx.stored].filter(([key]) => key !== 'itemSettings'), others);
  await ctx.restart();
  assert.deepEqual((await ctx.snapshot()).itemSettings, expected);
  ctx.stop();
});

test('拒绝无效字段和值，写入失败或并发保存时保持原值', async () => {
  const ctx = await setup();
  for (const [field, value] of [
    ['closed', true], ['constructor', true], [undefined, true], [['choice'], true], ['choice', 1], ['snooze', 'on'], ['poll', 'true'],
    ['interval', 29], ['interval', 3601], ['interval', 60.5], ['interval', '60'], ['interval', true],
  ]) assert.deepEqual(await ctx.save(field, value), { ok: false, error: '事项提醒设置无效' });

  const gate = deferred();
  const { set } = ctx.orca.storage;
  ctx.orca.storage.set = () => gate.promise;
  const saving = ctx.save('choice', false);
  assert.deepEqual(await ctx.save('reply', false), { ok: false, error: '请稍后重试' });
  ctx.finish(); // 保存期间不影响普通通知
  gate.reject(new Error(SECRET));
  assert.deepEqual(await saving, { ok: false, error: '保存事项提醒设置失败' });
  await flush();
  assert.deepEqual([(await ctx.snapshot()).itemSettings, ctx.requests.length], [ON, 1]);

  ctx.orca.storage.set = set;
  await ctx.request('language', { language: 'en' });
  assert.equal((await ctx.save('interval', 1)).error, 'Invalid item notification setting');
  ctx.stop();
});

test('只有三类的旧设置原样保留，新类别关闭，可逐项开启', async () => {
  const saved = { created: true, choice: false, reply: true, poll: true, interval: 45 };
  const ctx = await setup({ saved: { itemSettings: saved } });
  const expected = { ...OFF, ...saved };
  const { itemSettings, itemState, last } = await ctx.snapshot();
  assert.deepEqual([itemSettings, itemState, last], [expected, 'polling', '暂无记录']);
  assert.deepEqual(ctx.configs, [expected]);
  assert.deepEqual(ctx.stored.get('itemSettings'), saved); // 读取时不改写
  for (const field of ['assigned', 'done', 'canceled', 'snooze', 'usage']) {
    expected[field] = true;
    assert.deepEqual((await ctx.save(field, true)).snapshot.itemSettings, expected);
    assert.deepEqual([ctx.stored.get('itemSettings'), ctx.configs.at(-1)], [expected, expected]);
  }
  ctx.stop();
});

test('已保存的设置损坏或读取失败时全部关闭，其他设置不受影响', async () => {
  for (const value of [1, { created: true }, { ...ON, choice: 1 }, { ...ON, done: 'yes' }, { ...ON, usage: null },
    { ...ON, interval: 5 }]) {
    const ctx = await setup({ saved: { itemSettings: value } });
    const snapshot = await ctx.snapshot();
    assert.deepEqual([snapshot.itemSettings, snapshot.itemState, snapshot.config, ctx.feeds], [OFF, 'off', CONFIG, 0]);
    assert.equal(snapshot.last, '事项提醒设置读取失败，已关闭');
    ctx.stop();
  }
  const ctx = await setup();
  const { get } = ctx.orca.storage;
  ctx.orca.storage.get = async (key) => {
    if (key === 'itemSettings') throw new Error(SECRET);
    return get(key);
  };
  await ctx.restart();
  assert.deepEqual((await ctx.snapshot()).itemSettings, OFF);
  assert.doesNotMatch(JSON.stringify(await ctx.snapshot()), /EXAMPLE_ONLY/);
  ctx.stop();
});

test('不支持的环境不启动，也不能开启，但可以关闭', { skip: process.platform === 'win32' }, async () => {
  const ctx = await setup({ itemReader: undefined });
  const { itemAvailable, itemState } = await ctx.snapshot();
  assert.deepEqual([itemAvailable, itemState, ctx.feeds], [false, 'off', 0]);
  assert.deepEqual(await ctx.save('poll', true), { ok: false, error: '事项提醒仅支持 Windows 本机' });
  assert.equal((await ctx.save('choice', false)).ok, true);
  ctx.stop();
});

// ---- 启停 ----

test('无目标、总开关关闭、never、规则损坏或预设不含已开启的类别时启动即暂停', async () => {
  for (const options of [
    { target: null }, { saved: { config: { ...CONFIG, enabled: false } } },
    { saved: { policy: { ...ALWAYS, mode: 'never' } } }, { saved: { rules: { preset: 'x' } } },
    { saved: { rules: rulesOf({ preset: 'attention' }), itemSettings: { ...OFF, created: true, done: true, canceled: true } } },
  ]) {
    const ctx = await setup(options);
    assert.deepEqual([await ctx.state(), ctx.feeds], ['paused', 0], JSON.stringify(options));
    ctx.stop();
  }
});

test('会话类型和会话静音不影响监控，规则预设按类型停用对应类别', async () => {
  const ctx = await setup({ saved: { config: SESSIONS_OFF } });
  await ctx.request('configure', { config: CONFIG });
  await ctx.request('configure', { config: SESSIONS_OFF });
  await ctx.request('bot', { key: 'muteBotAttention', mute: true });
  assert.deepEqual([ctx.configs, await ctx.state()], [[ON], 'events']);
  for (const preset of ['attention', 'problems']) {
    await ctx.request('rules', { rules: rulesOf({ preset }) });
    assert.deepEqual(ctx.configs.at(-1), { ...ON, created: false, done: false, canceled: false }, preset);
  }
  await ctx.request('rules', { rules: rulesOf({ preset: 'all' }) });
  assert.deepEqual(ctx.configs.at(-1), ON);
  ctx.stop();
  assert.equal(ctx.stopped, true);
});

test('面板、状态栏和快捷命令的启停与 feed 同步，静音到期自动恢复', async () => {
  const ctx = await setup({ saved: { quickControl: { enabled: true, muteUntil: 0 } } });
  assert.deepEqual([ctx.configs.at(-1), await ctx.state()], [ON, 'events']);
  for (const [pause, resume] of [['off', 'on'], ['mode never', 'mode always'], ['mute 1h', 'unmute']]) {
    assert.equal((await ctx.command(pause)).ok, true, pause);
    assert.deepEqual([ctx.configs.at(-1), await ctx.state()], [null, 'paused'], pause);
    assert.equal((await ctx.command(resume)).ok, true, resume);
    assert.deepEqual([ctx.configs.at(-1), await ctx.state()], [ON, 'events'], resume);
  }
  await ctx.command('mute 1m');
  await ctx.advance(60_000);
  assert.deepEqual([ctx.configs.at(-1), await ctx.state()], [ON, 'events']);
  await ctx.request('configure', { config: CONFIG, clear: true });
  assert.deepEqual([ctx.configs.at(-1), await ctx.state()], [null, 'paused']);
  ctx.stop();
});

test('查询失败时状态为 error，恢复或暂停后清除，不含任何内容', async () => {
  const ctx = await setup({ saved: { itemSettings: { ...ON, poll: true } } });
  assert.equal(await ctx.state(), 'polling');
  ctx.feed.onHealth(false);
  assert.equal(await ctx.state(), 'error');
  assert.equal(ctx.posts.at(-1).itemState, 'error');
  ctx.feed.onHealth(true);
  assert.equal(await ctx.state(), 'polling');
  ctx.feed.onHealth(false);
  await ctx.request('policy', { policy: { ...ALWAYS, mode: 'never' } });
  assert.equal(await ctx.state(), 'paused');
  await ctx.request('policy', { policy: ALWAYS });
  assert.equal(await ctx.state(), 'polling');
  ctx.stop();
});

test('原始事件在 tracker 过滤之前交给 feed，feed 出错不影响普通通知', async () => {
  const ctx = await setup();
  ctx.emit('unknown-state');
  ctx.emit('working');
  ctx.emit('working');
  assert.deepEqual(ctx.events.map(({ state }) => state), ['unknown-state', 'working', 'working']);
  ctx.stop();

  const broken = await setup({ itemFeed: () => ({
    configure() { throw new Error(SECRET); }, event() { throw new Error(SECRET); }, stop() { throw new Error(SECRET); },
  }) });
  assert.equal(await broken.state(), 'error');
  broken.finish();
  await flush();
  assert.equal(broken.requests.length, 1);
  broken.stop();
});

// ---- 投递 ----

test('三类事项各发一条，不查会话历史和归属，独立于 Bot 会话静音', async () => {
  const ctx = await setup({ saved: { muteBotWorkers: true, muteBotReplies: true, muteBotAttention: true } });
  ['created', 'choice', 'reply'].forEach((kind, index) => ctx.item(kind, { id: `item:${index}`, number: index + 1 }));
  await flush();
  assert.deepEqual(ctx.requests.map(({ title }) => title), [
    '🆕 创建事项｜事项 1 · 选择数据库', '❓ 等待选择｜事项 2 · 选择数据库', '💬 等待回复｜事项 3 · 选择数据库',
  ]);
  for (const { body } of ctx.requests) {
    assert.match(body, /数据助手 · Claude/);
    assert.doesNotMatch(body, /用哪个|保留现状/); // 未开启读取
  }
  assert.deepEqual([ctx.calls, ctx.checks, await ctx.last()], [[], 0, '已发送（等待回复）']);
  assert.deepEqual(await ctx.reasons(), ['accepted', 'accepted', 'accepted']);
  ctx.stop();
});

test('会话类型全部关闭时八类事项仍各自发送，各开关只管自己', async () => {
  for (const [item, [, label]] of Object.entries(ITEMS)) {
    const ctx = await setup({ saved: { config: SESSIONS_OFF, itemSettings: { ...OFF, [item]: true } } });
    ctx.finish();
    for (const [index, other] of Object.keys(ITEMS).entries()) ctx.item(other, { id: `item:${index}` });
    await flush();
    assert.equal(ctx.requests.length, 1, item);
    assert.ok(ctx.requests[0].title.includes(label), item);
    assert.equal(await ctx.last(), `已发送（${label}）`);
    ctx.stop();
  }
});

test('卡片输入带类别和对应类型，只有选择和回复带提问，不带备注和附件', async () => {
  const inputs = [];
  const ctx = await setup({
    saved: { content: SUMMARY }, renderCard: (input) => { inputs.push(input); return { body: 'x' }; },
  });
  const verify = async () => ({ ...DETAIL, note: SECRET, attachments: [SECRET] });
  for (const item of Object.keys(ITEMS)) {
    ctx.item(item, { verify });
    await flush();
  }
  assert.deepEqual(inputs.map(({ item, kind, prompt }) => [item, kind, Boolean(prompt)]),
    Object.entries(ITEMS).map(([item, [kind]]) => [item, kind, isAsk(item)]));
  for (const { prompt, ...input } of inputs) {
    assert.deepEqual(Object.keys(input).sort(), ['agent', 'item', 'kind', 'now', 'number', 'session', 'workspace']);
  }
  assert.doesNotMatch(JSON.stringify(inputs), /EXAMPLE_ONLY/);
  ctx.stop();
});

/** 只影响会话的两类设置。 */
const SESSION_EDITS = {
  类型: (ctx) => ctx.request('configure', { config: SESSIONS_OFF }),
  静音: (ctx) => ctx.request('bot', { key: 'muteBotAttention', mute: true }),
};

test('更改会话类型或会话静音只取消会话通知，待发事项和保存期间的新事项照常发送', async () => {
  for (const [name, edit] of Object.entries(SESSION_EDITS)) {
    const ctx = await setup({ saved: { policy: ORCA } });
    ctx.finish();
    ctx.item('choice');
    const gate = deferred();
    const { set } = ctx.orca.storage;
    ctx.orca.storage.set = async (...args) => { await gate.promise; return set(...args); };
    const saving = edit(ctx);
    ctx.item('done', { id: 'item:u2' });
    gate.resolve();
    await saving;
    assert.equal((await ctx.request('diagnostics')).pending, 2, name);
    assert.deepEqual(await ctx.reasons(), ['settings'], name);
    await ctx.sample(LIMIT, LIMIT);
    assert.equal(ctx.requests.length, 2, name);
    for (const label of ['等待选择', '事项已完成']) {
      assert.ok(ctx.requests.some(({ title }) => title.includes(label)), `${name}：${label}`);
    }
    ctx.stop();
  }
});

test('更改会话类型或会话静音后，事项的自动重试和手动重发仍可进行', async () => {
  for (const [name, edit] of Object.entries(SESSION_EDITS)) {
    for (const retry of [true, false]) {
      const ctx = await setup({ status: 503, saved: { delivery: { retry } } });
      ctx.item('done');
      await until(async () => (retry ? /稍后自动重试/.test(await ctx.last()) : (await ctx.snapshot()).delivery.failure));
      await edit(ctx);
      ctx.status = 200;
      if (retry) await ctx.advance(5000);
      else {
        const { id } = (await ctx.snapshot()).delivery.failure;
        assert.equal((await ctx.request('delivery', { action: 'resend', id, confirmed: true })).ok, true, name);
      }
      await until(async () => /^已发送/.test(await ctx.last()));
      assert.equal(ctx.requests.length, 2, name);
      assert.match(await ctx.last(), /^已发送（事项已完成）/, name);
      ctx.stop();
    }
  }
});

test('等待重试期间关闭类别、总开关、策略或改规则、内容设置，都不再发送', async () => {
  for (const [name, edit] of Object.entries({
    类别: (ctx) => ctx.save('done', false),
    总开关: (ctx) => ctx.request('configure', { config: { ...CONFIG, enabled: false } }),
    策略: (ctx) => ctx.request('policy', { policy: { ...ALWAYS, mode: 'never' } }),
    规则: (ctx) => ctx.request('rules', { rules: rulesOf({ preset: 'problems' }) }),
    内容: (ctx) => ctx.request('content', { content: SUMMARY }),
  })) {
    const ctx = await setup({ status: 503, saved: { delivery: { retry: true } } });
    ctx.item('done');
    await until(async () => /稍后自动重试/.test(await ctx.last()));
    await edit(ctx);
    ctx.status = 200;
    await ctx.advance(5000);
    assert.equal(ctx.requests.length, 1, name);
    assert.equal((await ctx.snapshot()).delivery.failure, null, name);
    ctx.stop();
  }
});

test('满足不活跃时长后才复查，期间有操作则不发送', async () => {
  const ctx = await setup({ saved: { policy: ORCA } });
  let verified = 0;
  const verify = async () => { verified += 1; return DETAIL; };
  ctx.item('choice', { verify });
  await ctx.sample(1000);
  assert.deepEqual([verified, ctx.requests.length], [0, 0]);
  await ctx.sample(LIMIT + 1000, LIMIT);
  assert.deepEqual([verified, ctx.requests.length], [1, 1]);

  ctx.item('reply', { verify });
  await ctx.sample(0, 5000);
  assert.deepEqual([verified, ctx.requests.length, await ctx.last()], [1, 1, '未发送（等待回复）：期间有新操作']);
  ctx.stop();
});

test('复查期间恢复操作则不发送，关闭补发时未满时长直接跳过', async () => {
  const ctx = await setup({ saved: { policy: ORCA } });
  const gate = deferred();
  ctx.item('choice', { verify: () => gate.promise });
  await ctx.sample(LIMIT, LIMIT);
  await ctx.sample(0);
  gate.resolve(DETAIL);
  await flush();
  assert.deepEqual([ctx.requests, await ctx.reasons()], [[], ['activity']]);

  await ctx.request('policy', { policy: { ...ORCA, waitForIdle: false } });
  ctx.item('choice');
  await ctx.sample(2000);
  assert.deepEqual([ctx.requests, (await ctx.reasons())[0]], [[], 'not-idle']);
  ctx.stop();
});

test('复查返回空、格式不符、出错或超时都不发送，也不泄露错误', async () => {
  const ctx = await setup();
  for (const verify of [
    async () => null, async () => undefined, async () => 'x',
    async () => { throw new Error(SECRET); }, () => { throw new Error(SECRET); },
  ]) {
    ctx.item('choice', { verify });
    await flush();
    assert.equal(await ctx.last(), '未发送（等待选择）：事项已处理或无法确认');
  }
  let signal;
  ctx.item('choice', { verify: (value) => { signal = value; return new Promise(() => {}); } });
  await ctx.advance(10_000);
  assert.equal(signal.aborted, true);
  assert.deepEqual([ctx.requests, new Set(await ctx.reasons())], [[], new Set(['superseded'])]);
  assert.doesNotMatch(JSON.stringify([ctx.posts, await ctx.request('diagnostics')]), /EXAMPLE_ONLY/);
  ctx.stop();
});

test('onCancel 只取消指定事项，普通通知和其他事项照常发送', async () => {
  const ctx = await setup({ saved: { policy: ORCA } });
  ctx.finish();
  ctx.item('choice');
  ctx.item('reply', { id: 'item:u2' });
  await flush();
  assert.equal((await ctx.request('diagnostics')).pending, 3);
  ctx.feed.onCancel('item:u1');
  ctx.feed.onCancel('item:none');
  ctx.feed.onCancel(1); // 与会话轮次的数字 ID 不会相混
  assert.equal((await ctx.request('diagnostics')).pending, 2);
  await ctx.sample(LIMIT, LIMIT);
  assert.deepEqual(ctx.requests.map(({ title }) => title.split('｜')[0]).sort(), ['ℹ️ 本轮已结束', '💬 等待回复'].sort());
  ctx.stop();
});

test('同一事项只保留最新一条；会话的新状态不影响事项', async () => {
  const ctx = await setup({ saved: { policy: ORCA } });
  ctx.item('created');
  ctx.item('choice');
  ctx.emit('working');
  assert.equal((await ctx.request('diagnostics')).pending, 1);
  await ctx.sample(LIMIT, LIMIT);
  assert.equal(ctx.requests.length, 1);
  assert.match(ctx.requests[0].title, /等待选择/);
  ctx.stop();
});

test('关闭类别只取消该类待发，改间隔和心跳不取消任何通知', async () => {
  const ctx = await setup({ saved: { policy: ORCA } });
  ctx.finish();
  ctx.item('choice');
  ctx.item('reply', { id: 'item:u2' });
  await ctx.save('interval', 60);
  await ctx.save('poll', true);
  assert.equal((await ctx.request('diagnostics')).pending, 3);
  await ctx.save('choice', false);
  assert.equal((await ctx.request('diagnostics')).pending, 2);
  assert.deepEqual(await ctx.reasons(), ['type-off']);
  ctx.item('choice', { id: 'item:u3' }); // 已关闭，迟到的回调也不处理
  assert.equal((await ctx.request('diagnostics')).pending, 2);
  ctx.stop();
});

test('过滤、免打扰和静音照常生效，拦截时不复查内容', async () => {
  let verified = 0;
  const verify = async () => { verified += 1; return DETAIL; };
  const quiet = { enabled: true, start: '00:00', end: '23:59', days: [0, 1, 2, 3, 4, 5, 6] };
  const filter = (mode, ...items) => ({ mode, items });
  for (const [rules, reason] of [
    [{ quiet }, 'quiet-hours'], [{ workspaces: filter('exclude', '数据助手') }, 'rule-workspace'],
    [{ workspaces: filter('include', '其他') }, 'rule-workspace'], [{ agents: filter('exclude', 'Claude') }, 'rule-agent'],
  ]) {
    const ctx = await setup({ saved: { rules: rulesOf(rules) } });
    ctx.item('choice', { verify });
    await flush();
    assert.deepEqual([ctx.requests, await ctx.reasons()], [[], [reason]]);
    ctx.stop();
  }
  assert.equal(verified, 0);

  const allowed = await setup({ saved: { rules: rulesOf({ workspaces: filter('include', '数据助手') }) } });
  allowed.item('choice', { verify });
  await flush();
  assert.equal(allowed.requests.length, 1);
  allowed.stop();

  const muted = await setup({ saved: { policy: ORCA, quickControl: { enabled: true, muteUntil: 0 } } });
  muted.item('choice', { verify });
  await muted.command('mute 1h');
  muted.item('choice', { verify });
  assert.equal((await muted.request('diagnostics')).pending, 0);
  assert.deepEqual(new Set(await muted.reasons()), new Set(['muted']));
  muted.stop();
});

test('自动重试前重新确认，事项已处理则不再发送', async () => {
  for (const [second, sent] of [[DETAIL, 2], [null, 1]]) {
    const ctx = await setup({ status: 503, saved: { delivery: { retry: true } } });
    const results = [DETAIL, second];
    ctx.item('choice', { verify: async () => results.shift() });
    for (let i = 0; i < 50 && !/稍后自动重试/.test(await ctx.last()); i += 1) await flush();
    assert.equal(ctx.requests.length, 1);
    ctx.status = 200;
    await ctx.advance(5000);
    assert.deepEqual([ctx.requests.length, results.length], [sent, 0]);
    ctx.stop();
  }
});

test('手动重发前重新确认；取消事项或关闭类别后不能再重发', async () => {
  const ctx = await setup({ status: 503 });
  const failure = async (verify) => {
    ctx.item('reply', { verify });
    for (let i = 0; i < 50 && !(await ctx.snapshot()).delivery.failure; i += 1) await flush();
    return (await ctx.snapshot()).delivery.failure;
  };
  const resend = (id) => ctx.request('delivery', { action: 'resend', id, confirmed: true });

  let live = DETAIL;
  let { id } = await failure(async () => live);
  live = null;
  assert.equal((await resend(id)).error, '事项已处理或无法确认，没有重新发送');
  assert.equal(ctx.requests.length, 1);
  live = DETAIL;
  ctx.status = 200;
  ({ id } = (await ctx.snapshot()).delivery.failure);
  assert.equal((await resend(id)).ok, true);
  assert.deepEqual([ctx.requests.length, await ctx.last()], [2, '已发送（等待回复）：手动重发']);

  ctx.status = 503;
  assert.ok(await failure(async () => DETAIL));
  ctx.feed.onCancel('item:u1');
  assert.equal((await ctx.snapshot()).delivery.failure, null);
  assert.ok(await failure(async () => DETAIL));
  await ctx.save('reply', false);
  assert.equal((await ctx.snapshot()).delivery.failure, null);
  ctx.stop();
});

test('停止后不再处理回调', async () => {
  const ctx = await setup({ saved: { policy: ORCA } });
  ctx.item('choice');
  ctx.stop();
  const posts = ctx.posts.length;
  ctx.item('choice');
  ctx.feed.onCancel('item:u1');
  ctx.feed.onHealth(false);
  await flush();
  assert.deepEqual([ctx.stopped, ctx.requests.length, ctx.posts.length], [true, 0, posts]);
});

// ---- 内容与隐私 ----

test('开启读取和显示摘要后才包含问题和选项，标题跟随显示标题设置', async () => {
  const send = async (saved, kind = 'choice', detail = DETAIL) => {
    const ctx = await setup({ saved });
    ctx.item(kind, { verify: async () => detail });
    await flush();
    const [card] = ctx.requests;
    // 正文只出现在请求中，不进入面板、诊断或存储。
    const kept = JSON.stringify([ctx.posts, await ctx.request('diagnostics'), [...ctx.stored]]);
    assert.doesNotMatch(kept, /选择数据库|用哪个|保留现状|数据助手|EXAMPLE_ONLY/);
    ctx.stop();
    return card;
  };
  const full = await send({ content: SUMMARY });
  assert.match(full.body, /用哪个数据库？\n1\. 保留现状 2\. 改用新库\n请回到 Orca 继续/);
  assert.doesNotMatch((await send({ content: { ...SUMMARY, showSummary: false } })).body, /用哪个|保留现状/);
  for (const kind of Object.keys(ITEMS).filter((item) => !isAsk(item))) {
    assert.doesNotMatch((await send({ content: SUMMARY }, kind)).body, /用哪个|保留现状/, kind);
  }

  const hidden = await send({ content: SUMMARY, style: { ...DEFAULT_STYLE, showTitle: false } });
  assert.match(hidden.title, /^❓ 等待选择｜事项 12$/);
  const long = await send({ content: { ...SUMMARY, maxChars: 50 } }, 'reply', { ...DETAIL, question: '说明'.repeat(200) });
  assert.ok([...long.body.split('\n')[0]].length <= 50);

  for (const detail of [
    { ...DETAIL, question: `用这个吗？${SECRET}` }, { ...DETAIL, options: ['保留现状', SECRET] },
    { ...DETAIL, options: ['保留现状', 'rm -rf /srv/data'] }, { ...DETAIL, options: ['保留现状', 7] },
    { title: SECRET, question: 7, options: null },
  ]) {
    const card = await send({ content: SUMMARY }, 'choice', detail);
    assert.match(card.title, /^❓ 等待选择｜事项 12/);
    assert.doesNotMatch(card.title + card.body, /EXAMPLE_ONLY|srv|用这个|保留现状/);
    assert.match(card.body, /请回到 Orca 继续/);
  }
});

test('各样式和中英文都能区分类别，并显示编号和 Bot 名称', () => {
  const names = {
    created: ['创建事项', 'Item created'], choice: ['等待选择', 'Waiting for your choice'],
    reply: ['等待回复', 'Waiting for your reply'],
  };
  const input = { workspace: 'Data Bot', agent: 'claude', number: 12, session: 'Pick one', now: T0 };
  for (const [item, labels] of Object.entries(names)) {
    for (const preset of Object.keys(STYLES)) {
      ['zh-CN', 'en'].forEach((language, index) => {
        const { title, body } = renderCard({ ...input, item, kind: item === 'created' ? 'success' : 'attention' },
          { preset: 'apprise', tag: 'mobile' }, { ...DEFAULT_STYLE, preset }, DEFAULT_CONTENT, false, language);
        const text = `${title}\n${body}`;
        for (const part of [labels[index], index ? 'Item 12' : '事项 12', 'Pick one', 'Data Bot']) {
          assert.ok(text.includes(part), `${preset} ${language}：${part}`);
        }
        assert.doesNotMatch(text, /----|本轮|Turn ended/);
        if (index) assert.doesNotMatch(text, /\p{Script=Han}/u);
      });
    }
  }
  const odd = renderCard({ ...input, item: 'choice', kind: 'attention', number: '1](x', workspace: '<b>', session: SECRET });
  assert.match(odd.title, /^❓ 等待选择｜事项$/);
  assert.doesNotMatch(odd.title + odd.body, /EXAMPLE_ONLY|<b>|\]\(/);
  assert.throws(() => renderCard({ ...input, item: 'constructor', kind: 'attention' }), /不支持的通知类型/);
});

// ---- 真实 feed ----

test('未开启心跳时，初始化、打开面板、改设置和重启都不查询，只有回调才触发', async () => {
  let queries = 0;
  const count = (value) => async () => { queries += 1; return value; };
  const ctx = await setup({
    realFeed: true, itemReader: { roster: count([BOT]), list: count([]), show: count(null) },
  });
  const settle = async () => { for (let i = 0; i < 40; i += 1) await ctx.advance(10_000); };
  await settle();
  await ctx.snapshot();
  await ctx.save('choice', false);
  await ctx.save('choice', true);
  await ctx.save('interval', 30);
  await ctx.request('policy', { policy: { ...ALWAYS, mode: 'never' } });
  await ctx.request('policy', { policy: ALWAYS });
  await settle();
  await ctx.restart();
  await settle();
  assert.deepEqual([queries, await ctx.state()], [0, 'events']);

  ctx.emit('working');
  await settle();
  assert.equal(queries, 0, 'working 不触发查询');
  for (const state of ['done', 'waiting']) {
    const before = queries;
    ctx.emit(state, state === 'done' ? 'success' : undefined);
    await settle();
    assert.ok(queries > before, state);
    const after = queries;
    await settle();
    assert.deepEqual([queries, await ctx.state()], [after, 'events'], `${state} 之后没有周期查询`);
  }
  ctx.stop();
});

// ---- 端到端：真实 Worker 和 feed，只模拟 reader 与 fetch ----

const ITEM_TITLE = /^(?:🆕 创建事项|❓ 等待选择|💬 等待回复)｜/u;
const CHOICES = [{ question: DETAIL.question, replies: DETAIL.options.map((label) => ({ label })) }];

/** 模拟的事项数据。run 按秒推进，scans 为每次扫描的时刻（秒）。 */
async function live({ bots = [BOT], saved, ...options } = {}) {
  const rows = new Map();
  const events = new Map();
  const world = { at: 0, scans: [], listed: new Set(), reads: [], queries: 0, gate: null };
  const number = (id) => Number(id.slice(1));
  const itemReader = {
    roster: async () => { world.queries += 1; return bots; },
    async list(bot) {
      world.queries += 1;
      world.listed.add(bot.id);
      if (bot.id === BOT.id) world.scans.push(world.at);
      await world.gate;
      return [...rows.values()].filter(({ owner }) => owner.botId === bot.id);
    },
    /** 与 CLI 一样，只返回 after 之后的事件。 */
    async show(_, uid, signal, after) {
      world.queries += 1;
      world.reads.push([uid, after]);
      if (!rows.has(uid)) return null;
      return { item: rows.get(uid), events: events.get(uid).filter(({ id }) => !after || number(id) > number(after)) };
    },
  };
  const ctx = await setup({ realFeed: true, itemReader, saved: { itemSettings: FIRST, ...saved }, ...options });
  return Object.assign(world, {
    ctx,
    now: () => T0 + world.at * 1000,
    async run(seconds) {
      for (let i = 0; i < seconds; i += 1) {
        world.at += 1;
        await ctx.advance(1000);
      }
    },
    /** actsFor 只写进 made 事件，与 CLI 的列表和详情一样不出现在事项上。 */
    put(uid, { bot = BOT.id, by = 'bot', actsFor, ...change } = {}) {
      const at = world.now();
      const row = {
        uid, number: 1, owner: { botId: bot }, status: 'planned', title: '整理周报', createdAt: at, lastEventId: 'e1',
        snoozedUntil: null, question: null, ...rows.get(uid), updatedAt: at, ...change,
      };
      rows.set(uid, row);
      if (!events.has(uid)) {
        events.set(uid, [{
          id: 'e1', kind: 'made', actor: { kind: by }, at: row.createdAt, data: { ...(actsFor && { actsFor }) },
        }]);
      }
    },
    ask(uid, eventId, question, change) {
      const at = world.now();
      world.put(uid, {
        status: 'needs_you', lastEventId: eventId, question: { eventId, asked: { at }, ...question }, ...change,
      });
      events.get(uid).push({ id: eventId, kind: 'status', actor: { kind: 'bot' }, at, data: { to: 'needs_you' } });
    },
    /** 没有先出现 working 的 done 只触发扫描，不产生普通通知。 */
    trigger: () => ctx.emit('done', 'success'),
    items: () => ctx.requests.filter(({ title }) => ITEM_TITLE.test(title)),
    others: () => ctx.requests.filter(({ title }) => !ITEM_TITLE.test(title)),
  });
}

test('端到端：三类事项的实际通知文案', async () => {
  const world = await live({ saved: { content: SUMMARY } });
  world.put('a', { number: 1 });
  world.ask('b', 'e2', { decisions: CHOICES }, { number: 2, title: DETAIL.title });
  world.ask('c', 'e2', { text: '报表发给谁？' }, { number: 3, title: '确认收件人' });
  world.trigger();
  await world.run(20);
  assert.deepEqual(world.others(), []);
  const cards = new Map(world.ctx.requests.map(({ title, body }) => [title, body]));
  assert.equal(world.ctx.requests.length, 3);
  assert.match(cards.get('🆕 创建事项｜事项 1 · 整理周报'), /^请回到 Orca 查看事项\n数据助手 · Claude/);
  assert.match(cards.get('❓ 等待选择｜事项 2 · 选择数据库'),
    /^用哪个数据库？\n1\. 保留现状 2\. 改用新库\n请回到 Orca 继续\n数据助手 · Claude/);
  assert.match(cards.get('💬 等待回复｜事项 3 · 确认收件人'), /^报表发给谁？\n请回到 Orca 继续\n数据助手 · Claude/);
  world.ctx.stop();
});

test('端到端：过滤无关事项，重复扫描不重发，新的提问再提醒', async () => {
  const other = { ...BOT, id: 'bot-2', name: '管家' };
  const world = await live({
    bots: [BOT, other, { ...BOT, id: 'bot-3', paused: true }, { ...BOT, id: 'bot-4', server: { name: 's' } }],
    saved: { rules: rulesOf({ workspaces: { mode: 'exclude', items: ['管家'] } }) },
  });
  world.put('a');
  world.put('old', { createdAt: T0 - 1000 });
  world.put('user', { by: 'user' });
  world.put('snoozed', { snoozedUntil: T0 + 86_400_000 });
  world.put('closed', { status: 'done' });
  for (const bot of ['bot-2', 'bot-3', 'bot-4']) world.put(`x-${bot}`, { bot });

  const titles = [];
  const check = async (...added) => {
    titles.push(...added);
    for (let i = 0; i < 3; i += 1) {
      const { length } = world.scans;
      world.trigger();
      await world.run(20);
      assert.equal(world.scans.length, length + 1);
      assert.deepEqual(world.ctx.requests.map(({ title }) => title), titles);
    }
  };
  await check('🆕 创建事项｜事项 1 · 整理周报');
  assert.deepEqual((await world.ctx.reasons()).sort(), ['accepted', 'rule-workspace']);
  assert.deepEqual([...world.listed].sort(), ['bot-1', 'bot-2']);
  world.ask('a', 'e5', { decisions: CHOICES });
  await check('❓ 等待选择｜事项 1 · 整理周报');
  world.ask('a', 'e9', { text: '报表发给谁？' });
  await check('💬 等待回复｜事项 1 · 整理周报');
  world.ctx.stop();
});

test('端到端：队友的旧事项从不发送；本人的在重试前复查，发现队友则停止', async () => {
  const mate = { kind: 'person', source: 'orca', role: 'member', userId: 'member-123' };
  for (const [people, sent] of [[undefined, 2], [[{ accountId: 'member-123' }], 1]]) {
    const world = await live({ status: 503, saved: { content: SUMMARY, delivery: { retry: true } } });
    const { ctx } = world;
    world.put('mate', { number: 1, title: '队友的事项', createdAt: T0 - 5000, actsFor: [mate] });
    world.put('mine', { number: 2, createdAt: T0 - 5000 });
    world.trigger();
    await world.run(20);
    assert.deepEqual([world.reads, ctx.requests], [[], []], '没有变化时不查历史');

    world.ask('mate', 'e5', { decisions: CHOICES });
    world.ask('mine', 'e6', { decisions: CHOICES });
    world.trigger();
    await world.run(2);
    await until(async () => /稍后自动重试/.test(await ctx.last()));
    assert.deepEqual(ctx.requests.map(({ title }) => title), ['❓ 等待选择｜事项 2 · 整理周报']);

    world.put('mine', { people });
    ctx.status = 200;
    await world.run(10);
    assert.equal(ctx.requests.length, sent);
    assert.doesNotMatch(JSON.stringify(ctx.requests), /队友的事项/);
    assert.deepEqual(world.reads.filter(([, after]) => after === null).map(([uid]) => uid), ['mate', 'mine'],
      '每个事项只从头核对一次');
    assert.equal(world.reads.filter(([uid, after]) => uid === 'mine' && after === 'e5').length, 2, '重试前再次复查');
    ctx.stop();
  }
});

test('端到端：心跳开启、改间隔和关闭后的实际扫描次数', async () => {
  const world = await live();
  const { ctx } = world;
  const after = async (seconds, count) => {
    await world.run(seconds);
    assert.equal(world.scans.length, count, `第 ${world.at} 秒`);
  };
  await after(300, 0);
  await ctx.save('interval', 30);
  await ctx.save('poll', true);
  assert.equal(await ctx.state(), 'polling');
  await after(29, 0);
  await after(1, 1);
  await after(29, 1);
  await after(1, 2);
  await ctx.save('interval', 60);
  await after(59, 2);
  await after(1, 3);
  await ctx.save('interval', 45);
  await after(44, 3);
  await after(1, 4);

  await ctx.save('poll', false);
  assert.equal(await ctx.state(), 'events');
  await after(4000, 4);
  world.trigger(); // 关闭心跳后，回调仍各触发一次
  await after(20, 5);
  await after(4000, 5);

  // 心跳扫描进行中关闭，结束后也不再安排下一次。
  await ctx.save('poll', true);
  const gate = deferred();
  world.gate = gate.promise;
  for (let i = 0; i < 60 && world.scans.length === 5; i += 1) await world.run(1);
  assert.equal(world.scans.length, 6);
  await ctx.save('poll', false);
  world.gate = null;
  gate.resolve();
  await after(4000, 6);
  assert.deepEqual(ctx.requests, []);
  ctx.stop();
});

test('端到端：心跳间隔从上一次扫描结束算起，回调扫描也计入', async () => {
  const world = await live({ saved: { itemSettings: { ...ON, poll: true, interval: 60 } } });
  await world.run(60);
  assert.deepEqual(world.scans, [60]);
  await world.run(30);
  world.trigger();
  await world.run(2);
  assert.deepEqual(world.scans, [60, 92]);
  await world.run(60);
  assert.deepEqual(world.scans, [60, 92, 152]);
  world.ctx.stop();
});

test('端到端：连续回调时扫描至少间隔 15 秒，最后一次回调不丢', async () => {
  const world = await live();
  for (let i = 0; i < 60; i += 1) {
    world.trigger();
    await world.run(1);
  }
  await world.run(20);
  const { scans } = world;
  assert.equal(scans[0], 2);
  assert.ok(scans.length >= 3 && scans.at(-1) >= 60, String(scans));
  assert.ok(scans.every((at, index) => index === 0 || at - scans[index - 1] >= 15), String(scans));
  const { length } = scans;
  await world.run(4000);
  assert.equal(scans.length, length);
  world.ctx.stop();
});

test('端到端：不开心跳，只靠会话回调也能发现启用后的第一条新事项', async () => {
  const world = await live({ saved: { itemSettings: undefined } });
  const { ctx } = world;
  world.put('old', { number: 1, title: '历史事项' });
  await world.run(10);
  for (const kind of ['created', 'choice', 'reply']) assert.equal((await ctx.save(kind, true)).ok, true);
  await world.run(5);
  world.put('new', { number: 2 });
  ctx.emit('working');
  await world.run(60);
  assert.deepEqual([world.queries, ctx.requests], [0, []]);

  ctx.emit('done', 'success');
  await world.run(20);
  assert.deepEqual(world.items().map(({ title }) => title), ['🆕 创建事项｜事项 2 · 整理周报']);
  // 会话结束本身的普通通知，与事项通知各发各的。
  assert.equal(world.others().length, 1);
  assert.match(world.others()[0].title, /本轮已结束/);
  const { queries } = world;
  await world.run(4000);
  assert.deepEqual([world.scans.length, world.queries, ctx.requests.length], [1, queries, 2]);
  ctx.stop();
});
