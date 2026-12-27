// 脱敏诊断的离线测试：模拟宿主、时钟、监视器和 fetch，不联网也不运行 CLI。
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';

import { DEFAULT_CONTENT } from '../src/content.mjs';
import { MAX_RECORDS, REASONS, createRecords, sendReason } from '../src/diagnostics.mjs';
import { DEFAULT_STYLE } from '../src/style.mjs';
import { normalizeTarget } from '../src/transport.mjs';
import { createWorker } from '../src/worker.mjs';

const T0 = 1_700_000_000_000;
const LIMIT = 180_000;
const SECRETS = ['机密回复', '机密标题', '机密工作区', 'secret-session', 'secret-pane', 'secret-workspace',
  'notify.example.test', 'path-hidden', 'private-key', 'c2VjcmV0', 'X-Hidden', '机密错误', '机密别名'];
const TARGET = normalizeTarget({
  preset: 'apprise', url: 'https://notify.example.test/path-hidden?key=private-key',
  headers: JSON.stringify({ 'X-Hidden': 'c2VjcmV0' }),
});
const CONFIG = {
  enabled: true, attention: true, success: true, failure: true, cancelled: true, neutral: true,
};
const ORCA = { mode: 'orca', orcaMinutes: 3, systemMinutes: 5, waitForIdle: true };
const ALWAYS = { ...ORCA, mode: 'always' };

const flush = () => new Promise((resolve) => { setImmediate(resolve); });

function ev(state, s, { outcome, started = s, ...rest } = {}) {
  return {
    workspaceId: 'secret-workspace', paneKey: 'secret-pane', sessionId: 'secret-session', state,
    receivedAt: T0 + s * 1000, title: '机密标题',
    mainAgent: { state, outcome, stateStartedAt: 5_000_000 + started * 1000 },
    ...rest,
  };
}

function fakeClock() {
  let time = T0;
  let lastId = 0;
  const pending = new Map();
  return {
    now: () => time,
    timers: {
      setTimeout(fn, ms) {
        lastId += 1;
        pending.set(lastId, { fn, due: time + ms });
        return lastId;
      },
      clearTimeout: (id) => { pending.delete(id); },
    },
    jump: (ms) => { time += ms; },
    advance(ms) {
      time += ms;
      for (const [id, { fn, due }] of [...pending]) if (due <= time && pending.delete(id)) fn();
    },
  };
}

async function setup({ config = CONFIG, policy = ALWAYS, control, saved = {}, fetch, ...deps } = {}) {
  const area = (map) => ({
    get: async (key) => map.get(key),
    set: async (key, value) => { map.set(key, structuredClone(value)); },
    delete: async (key) => { map.delete(key); },
  });
  // orcaLanguage 模拟 Orca 为中文界面。
  const stored = new Map(Object.entries({ config, policy, quickControl: control, orcaLanguage: 'zh-CN', ...saved })
    .filter(([, value]) => value !== undefined));
  const handlers = new Map();
  const posts = [];
  const runs = [];
  let requests = 0;
  let command;
  const register = (name, handler) => {
    handlers.set(name, handler);
    return { dispose: () => handlers.delete(name) };
  };
  const orca = {
    events: { on: register },
    commands: { register },
    panels: { handle: register, post: (name, value) => { posts.push([name, structuredClone(value)]); } },
    storage: area(stored),
    secrets: area(new Map([['target', JSON.stringify(TARGET)]])),
    host: { call: async (name) => (name === 'workspace.list'
      ? { workspaces: [{ id: 'secret-workspace', name: '机密工作区' }] } : undefined) },
  };
  const clock = fakeClock();
  const worker = createWorker(orca, {
    // 与 localBridge 的接口一致，控制工具视为已安装。
    bridge: {
      available: true, inspect: async () => 'ready', verify: async () => 'ready',
      start: async (fn) => { command = fn; }, check: async () => {},
      stop() { command = undefined; }, running: () => Boolean(command),
    },
    now: clock.now,
    timers: clock.timers,
    startMonitor: (mode, onSample) => {
      runs.push(onSample);
      return () => {};
    },
    renderCard: (input) => input,
    readReply: async () => '机密回复',
    readPrompt: async () => null,
    readBotWorker: async () => 'other',
    ...deps,
    fetch: async (url, init) => {
      requests += 1;
      return fetch ? fetch(url, init) : new Response('{}');
    },
  });
  await worker.start();
  const request = (name, params) => handlers.get(name)(params);
  return {
    clock, worker, request, stored, posts,
    requests: () => requests,
    emit: (payload) => handlers.get('agent.status.changed')(payload),
    toggle: () => handlers.get('toggle')(),
    policy: (value) => request('notify.policy', { policy: value }),
    command: (value) => command(value),
    diagnostics: () => request('notify.diagnostics'),
    report: async (value) => { runs.at(-1)(value); await flush(); },
    sample: async (idleMs, after = 1000) => {
      clock.advance(after);
      runs.at(-1)({ idleMs, at: clock.now() });
      await flush();
    },
  };
}

/** 一轮任务从开始到正常结束。 */
function finish({ emit }, start = 0, rest = {}) {
  emit(ev('working', start, rest));
  emit(ev('done', start + 1, { outcome: 'success', ...rest }));
}

const status = (code) => async () => new Response('机密错误', { status: code });
/** 直到被中止才结束的请求。 */
const hang = (url, { signal }) => new Promise((resolve, reject) => {
  signal.addEventListener('abort', () => reject(new Error('机密错误')));
});

test('相同的未发送记录合并计数，发送记录逐条保留，最多 20 条且新的在前', () => {
  const records = createRecords();
  records.add(1, 'success', 'accepted');
  for (let i = 0; i < 50; i += 1) {
    records.add(10 + i * 2, 'neutral', 'type-off');
    records.add(11 + i * 2, 'attention', 'superseded');
  }
  assert.deepEqual(records.list(), [
    { at: 109, kind: 'attention', result: 'dropped', reason: 'superseded', count: 50 },
    { at: 108, kind: 'neutral', result: 'dropped', reason: 'type-off', count: 50 },
    { at: 1, kind: 'success', result: 'sent', reason: 'accepted', count: 1 },
  ]);
  // 中间有过发送时重新计数，保留先后关系。
  records.add(200, 'success', 'network');
  records.add(201, 'neutral', 'type-off');
  assert.deepEqual(records.list().slice(0, 2).map(({ reason, count }) => [reason, count]),
    [['type-off', 1], ['network', 1]]);

  for (let i = 0; i < 30; i += 1) records.add(300 + i, 'success', 'accepted');
  assert.equal(records.list().length, MAX_RECORDS);
  assert.deepEqual([records.list()[0].at, records.list().at(-1).at], [329, 310]);
});

test('只接受固定的类型和原因，返回副本', () => {
  const records = createRecords();
  records.add(1, '机密标题', 'accepted');
  records.add(1, 'success', '机密错误');
  records.add(1, 'success', 'constructor');
  records.add(NaN, 'success', 'accepted');
  assert.deepEqual(records.list(), []);
  records.add(1, 'success', 'accepted');
  records.list()[0].kind = '机密标题';
  assert.equal(records.list()[0].kind, 'success');
});

test('发送结果归类为固定原因', () => {
  for (const [message, reason] of [
    ['请求超时', 'timeout'], ['网络请求失败', 'network'],
    ['认证失败（HTTP 401）', 'auth'], ['认证失败（HTTP 403）', 'auth'],
    ['服务返回 HTTP 429', 'rate-limit'], ['服务返回 HTTP 404', 'http-client'],
    ['服务返回 HTTP 502', 'http-server'], ['服务返回 HTTP 304', 'http-other'],
  ]) assert.equal(sendReason({ ok: false, message }), reason, message);
  assert.equal(sendReason({ ok: true, message: '服务已接收' }), 'accepted');
  assert.equal(sendReason({ ok: true, message: '服务已接收' }, true), 'accepted-unconfirmed');
});

const CASES = [
  ['accepted', {}, finish],
  ['accepted-unconfirmed', { saved: { muteBotWorkers: true }, readBotWorker: async () => 'unknown' }, finish],
  ['auth', { fetch: status(403) }, finish],
  ['rate-limit', { fetch: status(429) }, finish],
  ['http-client', { fetch: status(404) }, finish],
  ['http-server', { fetch: status(503) }, finish],
  ['network', { fetch: async () => { throw new Error('机密错误'); } }, finish],
  ['interrupted', { fetch: hang }, async (c) => { finish(c); await flush(); await c.toggle(); }],
  ['activity', { policy: ORCA }, async (c) => { finish(c); await c.sample(0, 2000); }],
  ['unconfirmed', { policy: ORCA }, (c) => { finish(c); c.clock.advance(LIMIT + 30_000); }],
  ['expired', { policy: ORCA }, async (c) => {
    finish(c);
    c.clock.jump(LIMIT + 30_001); // 休眠期间定时器没有触发
    await c.report({ idleMs: LIMIT * 2, at: c.clock.now() });
  }],
  ['not-idle', { policy: { ...ORCA, waitForIdle: false } }, async (c) => { finish(c); await c.sample(61_000); }],
  ['superseded', { policy: ORCA }, ({ emit }) => {
    emit(ev('working', 0));
    emit(ev('waiting', 1));
    emit(ev('working', 2));
  }, 'attention'],
  ['superseded', { policy: ORCA }, (c) => { finish(c); c.emit(ev('working', 5)); }],
  ['duplicate', {}, async ({ emit }) => {
    emit(ev('working', 0));
    emit(ev('done', 1));
    await flush();
    emit(ev('done', 2, { outcome: 'success', started: 1 }));
  }],
  ['muted', { control: { enabled: false, muteUntil: T0 + 60_000 } }, finish],
  ['muted', { policy: ORCA, control: { enabled: true, muteUntil: 0 } }, async (c) => {
    finish(c);
    assert.equal((await c.command('mute 1h')).ok, true);
  }],
  ['bot-muted', { saved: { muteBotWorkers: true }, readBotWorker: async () => 'worker' }, finish],
  ['type-off', { config: { ...CONFIG, success: false } }, finish],
  ['policy-never', { policy: { ...ORCA, mode: 'never' } }, finish],
  ['settings', { policy: ORCA }, async (c) => { finish(c); await c.policy(ALWAYS); }],
  ['render', { renderCard: () => { throw new Error('机密错误'); } }, finish],
];

test('各种实际结果都记录为对应原因，每条通知只记一次', async () => {
  for (const [reason, options, run, kind = 'success'] of CASES) {
    const context = await setup(options);
    await run(context);
    await flush();
    const { records, pending, sending } = await context.diagnostics();
    const [first, ...rest] = records;
    assert.deepEqual(first, { at: first?.at, kind, result: REASONS[reason], reason, count: 1 }, reason);
    assert.equal(rest.length, reason === 'duplicate' ? 1 : 0, reason);
    assert.deepEqual([pending, sending], [0, 0], reason);
    context.worker.stop();
  }
});

test('待发和发送中分开计数，读取诊断不改变待发通知', async () => {
  const waiting = await setup({ policy: ORCA, fetch: hang });
  finish(waiting);
  finish(waiting, 0, { sessionId: 'secret-session-2' });
  for (let i = 0; i < 3; i += 1) {
    const { pending, sending, records } = await waiting.diagnostics();
    assert.deepEqual([pending, sending, records], [2, 0, []]);
  }
  await waiting.sample(LIMIT);
  const { pending, sending } = await waiting.diagnostics();
  assert.deepEqual([pending, sending, waiting.requests()], [0, 2, 2]);
  await waiting.toggle();
  const after = await waiting.diagnostics();
  assert.deepEqual([after.pending, after.sending], [0, 0]);
  assert.deepEqual(after.records.map(({ result }) => result), ['unknown', 'unknown']);
  waiting.worker.stop();
});

test('监测状态区分无需、启动中、正常、不可用和采样过期', async () => {
  const context = await setup({ policy: ORCA });
  const { clock, report, sample, policy, toggle, worker } = context;
  const expect = async (state, note) => assert.equal((await context.diagnostics()).monitor, state, note);
  await expect('starting');
  clock.advance(30_000);
  await expect('starting', '首次编译期间不误报');
  await sample(0);
  await expect('ok');
  clock.advance(3000);
  await expect('ok', '仍在新鲜度范围内');
  clock.advance(1);
  await expect('stale');
  await sample(0);
  await expect('ok', '恢复后立即更新');
  await report(null);
  await expect('unavailable');
  await report({ idleMs: 0, at: clock.now() - 5000 });
  await expect('stale');
  await report({ idleMs: NaN, at: clock.now() });
  await expect('unavailable');

  await policy({ ...ORCA, mode: 'system' });
  await expect('starting', '切换策略后重新开始');
  clock.advance(45_001);
  await expect('unavailable', '一直没有回报');
  await policy(ALWAYS);
  await expect('none');
  await policy({ ...ORCA, mode: 'never' });
  await expect('none');
  await policy(ORCA);
  await toggle();
  await expect('none', '总开关关闭');
  worker.stop();

  const broken = await setup({ policy: ORCA, startMonitor: () => { throw new Error('机密错误'); } });
  assert.equal((await broken.diagnostics()).monitor, 'unavailable');
  await broken.policy(ALWAYS);
  assert.equal((await broken.diagnostics()).monitor, 'none');
  broken.worker.stop();

  const muted = await setup({ policy: ORCA, control: { enabled: false, muteUntil: T0 + 60_000 } });
  assert.deepEqual([(await muted.diagnostics()).monitor, (await muted.diagnostics()).muted], ['none', true]);
  muted.clock.jump(60_001); // 静音已到期，监视器尚未重启
  assert.deepEqual([(await muted.diagnostics()).monitor, (await muted.diagnostics()).muted], ['starting', false]);
  muted.worker.stop();
});

test('诊断只含固定字段，不泄露内容、标识、服务信息或底层错误，也不写入存储和快照', async (t) => {
  const logs = [];
  for (const method of ['log', 'info', 'warn', 'error', 'debug']) {
    t.mock.method(console, method, (...args) => logs.push(args));
  }
  const { version } = JSON.parse(await readFile(new URL('../orca-plugin.json', import.meta.url), 'utf8'));
  for (const [, options, run] of CASES) {
    const context = await setup({
      ...options,
      saved: {
        ...options.saved,
        content: { ...DEFAULT_CONTENT, enabled: true },
        style: { ...DEFAULT_STYLE, device: '机密别名' },
      },
    });
    const keys = [...context.stored.keys()];
    await run(context);
    await flush();
    const value = await context.diagnostics();
    assert.deepEqual(Object.keys(value), ['version', 'platform', 'enabled', 'muted', 'policy',
      'monitor', 'pending', 'sending', 'records']);
    assert.equal(value.version, version);
    assert.equal(value.platform, process.platform);
    assert.ok(value.records.length > 0);
    const output = JSON.stringify(value);
    for (const secret of SECRETS) assert.equal(output.includes(secret), false, secret);
    assert.doesNotMatch(output, /已发送|未发送|发送失败/); // 不复制 last 原文

    assert.deepEqual([...context.stored.keys()], keys); // 不新增存储字段
    assert.equal(JSON.stringify([...context.stored.values()]).includes('"reason"'), false);
    assert.equal(context.posts.some(([name, post]) => name !== 'notify.changed'
      || 'records' in post || 'diagnostics' in post), false);
    context.worker.stop();
  }
  assert.deepEqual(logs, []);
});

test('记录不跨重启保留', async () => {
  const context = await setup();
  finish(context);
  await flush();
  assert.equal((await context.diagnostics()).records.length, 1);
  context.worker.stop();
  const again = await setup({ saved: Object.fromEntries(context.stored) });
  assert.deepEqual((await again.diagnostics()).records, []);
  again.worker.stop();
});

test('面板为全部原因提供固定文字', async () => {
  const js = await readFile(new URL('../panel/panel.js', import.meta.url), 'utf8');
  const table = /const DIAG_REASONS = \{([\s\S]*?)\n {2}\};/.exec(js)[1];
  const codes = [...table.matchAll(/^ {4}"?([a-z-]+)"?: "/gm)].map((match) => match[1]);
  assert.deepEqual(codes.sort(), Object.keys(REASONS).sort());
});
