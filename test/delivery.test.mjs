// 失败后的手动重发与自动重试：真实 worker，模拟宿主、时钟、监视器和 fetch，不联网。
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { DEFAULT_CONTENT } from '../src/content.mjs';
import { RESEND_TTL_MS, RETRY_DELAY_MS, RETRY_WINDOW_MS, isTransient } from '../src/delivery.mjs';
import { DEFAULT_RULES } from '../src/rules.mjs';
import { isServiceHost } from '../src/services.mjs';
import { DEFAULT_STYLE } from '../src/style.mjs';
import { normalizeTarget } from '../src/transport.mjs';
import { createWorker } from '../src/worker.mjs';

const T0 = 1_700_000_000_000;
const LIMIT = 180_000;
const INPUT = {
  preset: 'apprise', url: 'https://notify.example.test/path-hidden?key=private-key',
  headers: JSON.stringify({ 'X-Hidden': 'c2VjcmV0' }),
};
const OTHER = { ...INPUT, url: 'https://other.example.test/inbox' };
const OFFICIAL = { preset: 'feishu', url: 'https://open.feishu.cn/open-apis/bot/v2/hook/private-key' };
const SECRETS = ['机密', 'notify.example.test', 'path-hidden', 'private-key', 'c2VjcmV0', 'secret-'];
const CONFIG = {
  enabled: true, attention: true, success: true, failure: true, cancelled: true, neutral: true,
};
const ALWAYS = { mode: 'always', orcaMinutes: 3, systemMinutes: 3, waitForIdle: true };
const ORCA = { ...ALWAYS, mode: 'orca' };
const UUID = /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/;
const EMPTY = { autoRetry: false, supported: true, resending: false, failure: null };

/** 响应流可能需要多轮事件循环。 */
async function flush() {
  for (let i = 0; i < 5; i += 1) await new Promise((resolve) => { setImmediate(resolve); });
}

function ev(state, s, { outcome, started = s, ...rest } = {}) {
  return {
    workspaceId: 'secret-workspace', paneKey: 'secret-pane', sessionId: 'secret-session', state,
    title: '机密标题', receivedAt: T0 + s * 1000,
    mainAgent: { state, outcome, stateStartedAt: 5_000_000 + started * 1000 }, ...rest,
  };
}

const status = (code) => async () => new Response('机密响应', { status: code });
const reset = async () => {
  throw new TypeError('机密错误', { cause: Object.assign(new Error('机密错误'), { code: 'ECONNRESET' }) });
};
const hang = (url, { signal }) => new Promise((resolve, reject) => {
  signal.addEventListener('abort', () => reject(signal.reason), { once: true });
});

function fakeClock() {
  let time = T0;
  let lastId = 0;
  const pending = new Map();
  return {
    pending,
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
    async advance(ms) {
      time += ms;
      for (const [id, { fn, due }] of [...pending]) if (due <= time && pending.delete(id)) fn();
      await flush();
    },
  };
}

/** respond 依次用于各次请求，最后一个用于其余请求。 */
async function setup({
  respond = [status(500)], retry, policy = ALWAYS, target = INPUT, saved, host = async () => undefined, ...deps
} = {}) {
  const area = (map) => ({
    get: async (key) => map.get(key),
    set: async (key, value) => { map.set(key, structuredClone(value)); },
    delete: async (key) => { map.delete(key); },
  });
  const stored = new Map(Object.entries({
    config: CONFIG, policy, quickControl: { enabled: true, muteUntil: 0 }, ...(retry && { delivery: { retry } }),
    orcaLanguage: 'zh-CN', // 模拟 Orca 为中文界面
    ...saved,
  }));
  const handlers = new Map();
  const posts = [];
  const requests = [];
  const replies = [...respond];
  const samples = [];
  let command;
  const register = (name, handler) => {
    handlers.set(name, handler);
    return { dispose: () => handlers.delete(name) };
  };
  const orca = {
    events: { on: register },
    commands: { register },
    panels: { handle: register, post: (name, value) => { posts.push(structuredClone(value)); } },
    storage: area(stored),
    secrets: area(new Map([['target', JSON.stringify(normalizeTarget(target))]])),
    host: { call: host },
  };
  const clock = fakeClock();
  const options = {
    bridge: {
      available: true, inspect: async () => 'ready', verify: async () => 'ready',
      start: async (fn) => { command = fn; }, check: async () => {},
      stop() { command = undefined; }, running: () => Boolean(command),
    },
    now: clock.now,
    timers: clock.timers,
    startMonitor: (mode, onSample) => { samples.push(onSample); return () => {}; },
    renderCard: (input) => ({ ...input, body: '机密正文' }),
    readReply: async () => '机密回复',
    readPrompt: async () => null,
    readBotWorker: async () => 'other',
    ...deps,
    fetch: async (url, init) => {
      requests.push({ url, body: init.body, key: init.headers['idempotency-key'], signal: init.signal });
      return (replies.length > 1 ? replies.shift() : replies[0])(url, init);
    },
  };
  const worker = createWorker(orca, options);
  await worker.start();
  const request = (name, params) => handlers.get(name)(params);
  const state = async () => (await request('notify.snapshot')).delivery;
  const context = {
    orca, clock, worker, stored, handlers, posts, requests, request, state, options,
    emit: (payload) => handlers.get('agent.status.changed')(payload),
    toggle: () => handlers.get('toggle')(),
    command: (value) => command(value),
    last: async () => (await request('notify.snapshot')).last,
    records: async () => (await request('notify.diagnostics')).records.map(({ reason }) => reason),
    /** 一轮任务从开始到正常结束。 */
    async finish(s = 0, rest = {}) {
      context.emit(ev('working', s, rest));
      context.emit(ev('done', s + 1, { outcome: 'success', ...rest }));
      await flush();
    },
    resend: async (id, confirmed = true) => request('notify.delivery', {
      action: 'resend', id: id ?? (await state()).failure?.id, confirmed,
    }),
    setRetry: (params) => request('notify.delivery', { action: 'retry', ...params }),
    report: (idleMs) => samples.at(-1)({ idleMs, at: clock.now() }),
  };
  return context;
}

test('默认不自动重试也不带幂等键，失败后只提供脱敏的重发信息', async () => {
  const c = await setup({ respond: [status(503)] });
  assert.deepEqual(await c.state(), EMPTY);
  await c.finish();
  await c.clock.advance(RETRY_DELAY_MS);
  assert.equal(c.requests.length, 1);
  assert.equal(c.requests[0].key, undefined);
  const { failure } = await c.state();
  assert.deepEqual(failure, {
    id: failure.id, kind: 'success', reason: 'http-server', at: T0, expiresAt: T0 + RESEND_TTL_MS,
  });
  assert.match(failure.id, UUID);

  const visible = JSON.stringify([c.posts.map(({ delivery, last }) => [delivery, last]),
    await c.request('notify.diagnostics'), [...c.stored]]);
  for (const secret of SECRETS) assert.equal(visible.includes(secret), false, secret);
  assert.equal(c.stored.has('delivery'), false);
  c.worker.stop();
  assert.equal(c.clock.pending.size, 0);
});

test('确认后原样重发一次，未确认、标识不符和重复点击都不发送', async () => {
  const c = await setup({ respond: [status(500), status(200)] });
  await c.finish();
  const { failure: { id } } = await c.state();
  for (const confirmed of [false, undefined, 'true']) {
    const result = await c.request('notify.delivery', { action: 'resend', id, confirmed });
    assert.match(result.error, /请先确认/);
  }
  assert.match((await c.resend('other')).error, /已失效/);
  assert.match((await c.request('notify.delivery', { action: 'unknown' })).error, /不支持/);
  assert.equal((await c.request('notify.delivery')).ok, false);
  assert.equal(c.requests.length, 1);

  const [first, second] = await Promise.all([c.resend(id), c.resend(id)]);
  assert.equal(first.ok, true);
  assert.match(second.error, /仍在进行/);
  assert.equal(c.requests.length, 2);
  assert.deepEqual([c.requests[1].url, c.requests[1].body], [c.requests[0].url, c.requests[0].body]);
  assert.deepEqual(first.snapshot.delivery, EMPTY);
  assert.equal(await c.last(), '已发送（正常结束）：手动重发');
  assert.deepEqual(await c.records(), ['accepted', 'http-server']);
  assert.match((await c.resend(id)).error, /已失效/);
  assert.equal(c.requests.length, 2);
  c.worker.stop();
});

/** 预览并导入一份只改动“结果未确认”的偏好。 */
async function importPreferences(c) {
  const send = (action, params) => c.request('notify.preferences', { action, ...params });
  const data = JSON.parse((await send('export')).text);
  data.types.neutral = !data.types.neutral;
  const { token } = await send('preview', { text: JSON.stringify(data) });
  assert.equal((await send('apply', { token })).ok, true);
}

test('设置、静音、目标、停用和任务恢复都会使失败通知失效', async () => {
  const actions = {
    总开关: (c) => c.toggle(),
    类型: (c) => c.request('notify.configure', { config: { ...CONFIG, success: false } }),
    策略: (c) => c.request('notify.policy', { policy: { ...ALWAYS, mode: 'never' } }),
    样式: (c) => c.request('notify.style', { style: DEFAULT_STYLE }),
    内容: (c) => c.request('notify.content', { content: DEFAULT_CONTENT }),
    规则: (c) => c.request('notify.rules', { rules: DEFAULT_RULES }),
    偏好导入: importPreferences,
    本机控制: (c) => c.request('notify.control', { action: 'disable' }),
    Worker: (c) => c.request('notify.workers', { mute: true }),
    自动重试: (c) => c.setRetry({ enabled: false }),
    Bot: (c) => c.request('notify.bot', { key: 'muteBotReplies', mute: true }),
    静音: (c) => c.command('mute 1h'),
    静音后取消: async (c) => { await c.command('mute 1h'); await c.command('unmute'); },
    更换目标: (c) => c.request('notify.configure', { config: CONFIG, target: OTHER }),
    关后重开: async (c) => { await c.toggle(); await c.toggle(); },
    清除目标: (c) => c.request('notify.configure', { config: CONFIG, clear: true }),
    任务恢复: (c) => c.emit(ev('working', 5)),
    过期: (c) => c.clock.advance(RESEND_TTL_MS),
    休眠后过期: (c) => c.clock.jump(RESEND_TTL_MS),
    时钟回调: (c) => c.clock.jump(-1),
  };
  for (const [name, action] of Object.entries(actions)) {
    const c = await setup();
    await c.finish();
    const { failure: { id } } = await c.state();
    await action(c);
    assert.equal((await c.state()).failure, null, name);
    const result = await c.resend(id);
    assert.equal(result.ok, false, name);
    assert.equal(c.requests.length, 1, name);
    c.worker.stop();
  }
});

test('保存设置期间和停止后不能重发', async () => {
  const c = await setup();
  await c.finish();
  const { failure: { id } } = await c.state();
  let release;
  c.orca.storage.set = () => new Promise((resolve) => { release = resolve; });
  const saving = c.request('notify.style', { style: DEFAULT_STYLE });
  assert.equal((await c.resend(id)).ok, false);
  release();
  await saving;
  c.worker.stop();
  assert.equal(c.requests.length, 1);

  const stopped = await setup();
  await stopped.finish();
  const { failure } = await stopped.state();
  const handle = stopped.handlers.get('notify.delivery'); // 停止后注册会被释放
  stopped.worker.stop();
  assert.equal((await handle({ action: 'resend', id: failure.id, confirmed: true })).ok, false);
  assert.equal((await handle({ action: 'retry', enabled: false })).error, '插件已停止');
  assert.equal(stopped.requests.length, 1);
});

test('只保留最近一次失败，重发再失败时换新标识但不延长期限', async () => {
  const c = await setup();
  await c.finish();
  const first = (await c.state()).failure;
  c.clock.jump(1000);
  await c.finish(0, { sessionId: 'secret-session-2', paneKey: 'secret-pane-2' });
  const second = (await c.state()).failure;
  assert.notEqual(second.id, first.id);
  assert.match((await c.resend(first.id)).error, /已失效/);
  assert.equal(c.requests.length, 2);

  c.clock.jump(1000);
  assert.deepEqual((await c.resend(second.id)).error, '服务返回 HTTP 500');
  const third = (await c.state()).failure;
  assert.notEqual(third.id, second.id);
  assert.equal(third.expiresAt, second.expiresAt);
  assert.equal(c.requests.length, 3);
  assert.equal(c.requests[2].body, c.requests[1].body);
  c.worker.stop();
});

test('发送或重发途中任务恢复，失败后不再提供重发', async () => {
  let release;
  const held = () => new Promise((resolve) => { release = () => resolve(new Response('', { status: 503 })); });
  const c = await setup({ respond: [held], retry: true });
  await c.finish();
  c.emit(ev('working', 5));
  release();
  await flush();
  await c.clock.advance(RETRY_DELAY_MS);
  assert.equal(c.requests.length, 1);
  assert.equal((await c.state()).failure, null);
  c.worker.stop();

  const again = await setup({ respond: [status(500), held] });
  await again.finish();
  const pending = again.resend();
  await flush();
  assert.equal((await again.state()).resending, true);
  assert.equal((await again.request('notify.diagnostics')).sending, 1);
  again.emit(ev('working', 5));
  release();
  assert.equal((await pending).ok, false);
  assert.deepEqual(await again.state(), EMPTY);
  again.worker.stop();
});

test('重发途中静音、改设置或停止会立即中止，结果记为未知', async () => {
  for (const [action, stops] of [
    [(c) => c.command('mute 1h')], [(c) => c.toggle()], [(c) => c.worker.stop(), true],
  ]) {
    const c = await setup({ respond: [status(500), hang] });
    await c.finish();
    const { failure: { id } } = await c.state();
    const pending = c.resend(id);
    await flush();
    const running = action(c);
    await flush();
    assert.equal(c.requests[1].signal.aborted, true);
    await running;
    assert.match((await pending).error, /已取消，服务可能已收到/);
    assert.equal(c.requests.length, 2);
    if (stops) continue;
    assert.equal((await c.records())[0], 'interrupted');
    assert.equal((await c.state()).failure, null);
    c.worker.stop();
  }
});

test('开启自动重试须针对当前目标确认，官方机器人不支持', async () => {
  const c = await setup();
  const { target } = await c.request('notify.snapshot');
  for (const [params, expected] of [
    [{ enabled: 'yes' }, /设置无效/], [{ enabled: true, confirmed: true }, /已更改/],
    [{ enabled: true, confirmed: true, target: 'old' }, /已更改/],
    [{ enabled: true, target: target.id }, /请先确认/],
    [{ enabled: true, target: target.id, confirmed: 1 }, /请先确认/],
  ]) assert.match((await c.setRetry(params)).error, expected);
  assert.equal(c.stored.has('delivery'), false);

  const enable = { enabled: true, target: target.id, confirmed: true };
  const { set } = c.orca.storage;
  c.orca.storage.set = async () => { throw new Error('机密错误'); };
  const failed = await c.setRetry(enable);
  assert.deepEqual([failed.error, failed.snapshot.delivery.autoRetry], ['保存自动重试设置失败', false]);
  c.orca.storage.set = set;

  assert.equal((await c.setRetry(enable)).snapshot.delivery.autoRetry, true);
  assert.deepEqual(c.stored.get('delivery'), { retry: true });
  assert.equal((await c.setRetry({ enabled: false })).snapshot.delivery.autoRetry, false);
  await c.setRetry(enable);
  // 确认只对当时的接收端有效。
  const changed = await c.request('notify.configure', { config: CONFIG, target: OTHER });
  assert.equal(changed.delivery.autoRetry, false);
  assert.deepEqual(c.stored.get('delivery'), { retry: false });
  c.worker.stop();

  const official = await setup({ target: OFFICIAL, retry: true });
  assert.deepEqual(await official.state(), { ...EMPTY, supported: false });
  const { target: { id } } = await official.request('notify.snapshot');
  assert.match((await official.setRetry({ ...enable, target: id })).error, /不支持幂等键/);
  official.worker.stop();
});

test('自动重试设置重启后保留，读取失败时关闭且更换目标会清除', async () => {
  const c = await setup({ retry: true });
  assert.equal((await c.state()).autoRetry, true);
  c.worker.stop();
  const { get } = c.orca.storage;
  c.orca.storage.get = async (key) => {
    if (key === 'delivery') throw new Error('机密错误');
    return get(key);
  };
  const again = createWorker(c.orca, c.options);
  await again.start();
  assert.equal((await c.state()).autoRetry, false);
  await c.request('notify.configure', { config: CONFIG, target: OTHER });
  assert.deepEqual(c.stored.get('delivery'), { retry: false });
  again.stop();
});

test('暂时失败只重试一次，两次使用同一幂等键和内容，只留一条记录', async () => {
  for (const [first, second, last, reason] of [
    [status(503), status(200), '已发送（正常结束）', 'accepted'],
    [reset, status(200), '已发送（正常结束）', 'accepted'],
    [status(504), status(502), '发送失败（正常结束）：服务返回 HTTP 502', 'http-server'],
    [status(503), status(401), '发送失败（正常结束）：认证失败（HTTP 401）', 'auth'],
  ]) {
    const c = await setup({ respond: [first, second], retry: true });
    await c.finish();
    assert.equal(c.requests.length, 1);
    assert.match(await c.last(), /稍后自动重试一次$/);
    assert.equal((await c.state()).failure, null); // 等待期间不能同时手动重发
    await c.clock.advance(RETRY_DELAY_MS - 1);
    assert.equal(c.requests.length, 1);
    await c.clock.advance(1);
    assert.equal(c.requests.length, 2);
    await c.clock.advance(RETRY_WINDOW_MS);
    assert.equal(c.requests.length, 2);
    const [a, b] = c.requests;
    assert.match(a.key, UUID);
    assert.deepEqual([b.key, b.body, b.url], [a.key, a.body, a.url]);
    assert.equal(await c.last(), last);
    assert.deepEqual(await c.records(), [reason]);
    if (reason !== 'accepted') {
      // 手动重发是同一条通知，沿用原来的键。
      await c.resend();
      assert.equal(c.requests[2].key, a.key);
      await c.clock.advance(RETRY_WINDOW_MS);
      assert.equal(c.requests.length, 3);
    }
    c.worker.stop();
  }
});

test('不同通知使用不同的幂等键', async () => {
  const c = await setup({ respond: [status(200)], retry: true });
  await c.finish();
  await c.finish(5);
  assert.equal(c.requests.length, 2);
  assert.notEqual(c.requests[0].key, c.requests[1].key);
  c.worker.stop();
});

test('认证、限流、重定向、其他状态和业务失败不自动重试，手动测试也不重试', async () => {
  const redirect = async () => { throw new TypeError('fetch failed', { cause: new Error('unexpected redirect') }); };
  for (const respond of [status(401), status(403), status(400), status(429), status(500), redirect]) {
    const c = await setup({ respond: [respond], retry: true });
    await c.finish();
    await c.clock.advance(RETRY_DELAY_MS);
    assert.equal(c.requests.length, 1);
    assert.notEqual((await c.state()).failure, null);
    c.worker.stop();
  }

  const c = await setup({ respond: [status(503)], retry: true });
  const { target: { id } } = await c.request('notify.snapshot');
  assert.equal((await c.request('notify.test', { id })).ok, false);
  await c.clock.advance(RETRY_DELAY_MS);
  assert.deepEqual(c.requests.map(({ key }) => key), [undefined]);
  assert.equal((await c.state()).failure, null); // 测试失败不提供重发
  c.worker.stop();

  const business = async () => new Response(JSON.stringify({ code: 19024, msg: '机密响应' }));
  const official = await setup({ target: OFFICIAL, respond: [business], retry: true });
  await official.finish();
  await official.clock.advance(RETRY_DELAY_MS);
  assert.equal(official.requests.length, 1);
  assert.equal(await official.last(), '发送失败（正常结束）：业务失败：未通过机器人安全设置');
  assert.deepEqual(await official.records(), ['business-security']);
  assert.equal((await official.state()).failure.reason, 'business-security');
  official.worker.stop();
});

test('isTransient 只接受明确的暂时失败', () => {
  const failed = (message, extra) => ({ ok: false, message, ...extra });
  for (const result of [failed('请求超时'), failed('服务返回 HTTP 408'), failed('网络请求失败', { transient: true })]) {
    assert.equal(isTransient(result), true);
  }
  for (const result of [{ ok: true, message: '服务已接收' }, failed('网络请求失败'), failed('已取消'),
    failed('服务返回 HTTP 302'), failed('请求超时', { code: 'business' })]) assert.equal(isTransient(result), false);
});

test('等待重试期间条件变化则不再发送，记录首次失败', async () => {
  for (const [name, action] of Object.entries({
    静音: (c) => c.command('mute 1h'),
    停用: (c) => c.toggle(),
    更换目标: (c) => c.request('notify.configure', { config: CONFIG, target: OTHER }),
    关闭重试: (c) => c.setRetry({ enabled: false }),
    规则: (c) => c.request('notify.rules', { rules: DEFAULT_RULES }),
    偏好导入: importPreferences,
    任务恢复: (c) => c.emit(ev('working', 5)),
  })) {
    const c = await setup({ respond: [status(503)], retry: true });
    await c.finish();
    await action(c);
    await c.clock.advance(RETRY_DELAY_MS);
    assert.equal(c.requests.length, 1, name);
    assert.deepEqual(await c.records(), ['http-server'], name);
    assert.equal((await c.state()).failure, null, name);
    c.worker.stop();
  }

  const stopped = await setup({ respond: [status(503)], retry: true });
  await stopped.finish();
  stopped.worker.stop();
  assert.equal(stopped.clock.pending.size, 0);

  const slept = await setup({ respond: [status(503)], retry: true });
  await slept.finish();
  await slept.clock.advance(RETRY_WINDOW_MS + 1);
  assert.equal(slept.requests.length, 1);
  assert.notEqual((await slept.state()).failure, null); // 仍可由用户决定
  slept.worker.stop();
});

// ---- 重试与重发前重新检查 ----

/** 免打扰从 T0 后 40 秒开始，持续 3 分钟，按本地时间表示。 */
const QUIET_AT = 40_000;
const QUIET_MS = 3 * 60_000;
const localClock = (time) => {
  const date = new Date(time);
  return [date.getHours(), date.getMinutes()].map((value) => String(value).padStart(2, '0')).join(':');
};
const QUIET = { ...DEFAULT_RULES, quiet: {
  ...DEFAULT_RULES.quiet, enabled: true, start: localClock(T0 + QUIET_AT), end: localClock(T0 + QUIET_AT + QUIET_MS),
} };
const EXCLUDE = { ...DEFAULT_RULES, workspaces: { mode: 'exclude', items: ['新名称'] } };

/** 名称和归属可在途中改变的环境；hold() 使之后的名称查询等待，返回放行函数。 */
async function changing(options) {
  const world = { name: '旧名称', verdict: 'other', gate: null };
  const c = await setup({
    host: async (method) => {
      if (method !== 'workspace.list') return undefined;
      await world.gate;
      return { workspaces: [{ id: 'secret-workspace', name: world.name }] };
    },
    readBotWorker: async () => world.verdict,
    ...options,
  });
  const hold = () => {
    let release;
    world.gate = new Promise((resolve) => { release = resolve; });
    return release;
  };
  c.clock.jump(QUIET_AT - 10_000); // 进入免打扰时仍在自动重试的时限内
  return Object.assign(c, { world, hold });
}

const RECHECKS = {
  免打扰: {
    saved: { rules: QUIET }, reason: /免打扰时段/,
    block: (c) => c.clock.jump(QUIET_AT - (c.clock.now() - T0)),
    restore: (c) => c.clock.jump(QUIET_MS),
  },
  过滤: {
    saved: { rules: EXCLUDE }, reason: /工作区过滤/,
    block: (c) => { c.world.name = '新名称'; }, restore: (c) => { c.world.name = '旧名称'; },
  },
  Bot静音: {
    saved: { muteBotReplies: true }, reason: /已静音核心 Bot 回复/,
    block: (c) => { c.world.verdict = 'core'; }, restore: (c) => { c.world.verdict = 'other'; },
  },
};

test('自动重试前重查免打扰、过滤和 Bot 归属，不允许时不发送并保留首次结果', async () => {
  for (const [name, { saved, block }] of Object.entries(RECHECKS)) {
    for (const blocked of [true, false]) {
      const c = await changing({ saved, retry: true, respond: [status(503), status(200)] });
      await c.finish();
      assert.equal(c.requests.length, 1, name);
      if (blocked) block(c);
      await c.clock.advance(RETRY_DELAY_MS);
      assert.equal(c.requests.length, blocked ? 1 : 2, name);
      assert.deepEqual(await c.records(), [blocked ? 'http-server' : 'accepted'], name);
      c.worker.stop();
    }
  }
});

test('手动重发前重查同样的条件，拒绝时不发送也不延长期限，恢复后可再次确认', async () => {
  for (const [name, { saved, block, restore, reason }] of Object.entries(RECHECKS)) {
    const c = await changing({ saved, respond: [status(500), status(200)] });
    await c.finish();
    const { failure: { expiresAt } } = await c.state();
    block(c);
    const refused = await c.resend();
    assert.equal(refused.ok, false, name);
    assert.match(refused.error, reason, name);
    assert.equal(c.requests.length, 1, name);
    assert.equal(refused.snapshot.delivery.resending, false, name);
    assert.equal(refused.snapshot.delivery.failure.expiresAt, expiresAt, name);
    assert.deepEqual(await c.records(), ['http-server'], name);

    restore(c);
    assert.equal((await c.resend()).ok, true, name);
    assert.equal(c.requests.length, 2, name);
    c.worker.stop();
  }
});

test('重查期间任务恢复、静音、导入偏好或停止，自动重试和手动重发都不发出', async () => {
  const actions = {
    任务恢复: (c) => c.emit(ev('working', 5)),
    静音: (c) => c.command('mute 1h'),
    偏好导入: importPreferences,
    停止: (c) => c.worker.stop(),
  };
  for (const [name, action] of Object.entries(actions)) {
    for (const manual of [false, true]) {
      const c = await changing({ saved: { rules: EXCLUDE }, retry: !manual, respond: [status(503), status(200)] });
      await c.finish();
      const release = c.hold();
      let pending;
      if (manual) {
        pending = c.resend();
        await flush();
        assert.equal((await c.state()).resending, true, name);
        assert.equal((await c.request('notify.diagnostics')).sending, 0, name); // 请求尚未发出
        assert.match((await c.resend('other')).error, /仍在进行/, name);
      } else await c.clock.advance(RETRY_DELAY_MS);
      assert.equal(c.requests.length, 1, name);

      await action(c);
      release();
      await flush();
      if (manual) assert.match((await pending).error, /已失效/, name);
      assert.equal(c.requests.length, 1, name);
      if (name === '停止') continue;
      assert.equal((await c.state()).failure, null, name);
      assert.deepEqual(await c.records(), ['http-server'], name);
      c.worker.stop();
    }
  }
});

test('官方 Discord 和 Slack 不自动重试，包括自定义 JSON；测试只发一次，仍可手动重发', async () => {
  const discord = 'https://discord.com/api/webhooks/123/private-key';
  const slack = 'https://hooks.slack.com/services/T1/B1/privatekey';
  const template = '{"text":"{{body}}"}';
  for (const target of [
    { preset: 'discord', url: discord }, { preset: 'slack', url: slack },
    { preset: 'custom', url: `${discord}/slack`, template },
    { preset: 'custom', url: 'https://hooks.slack.com/triggers/T1/1/x', template },
  ]) {
    const c = await setup({ target, retry: true, respond: [status(503)] });
    assert.deepEqual(await c.state(), { ...EMPTY, supported: false }, target.url);
    const { target: { id } } = await c.request('notify.snapshot');
    assert.match((await c.setRetry({ enabled: true, confirmed: true, target: id })).error, /不支持幂等键/);

    assert.equal((await c.request('notify.test', { id })).ok, false);
    await c.clock.advance(RETRY_WINDOW_MS);
    assert.equal(c.requests.length, 1);
    await c.finish();
    await c.clock.advance(RETRY_DELAY_MS);
    assert.deepEqual(c.requests.map(({ key }) => key), [undefined, undefined]);
    assert.equal((await c.resend()).ok, false);
    assert.equal(c.requests.length, 3);
    c.worker.stop();
  }
  for (const url of ['https://discord.com.example.test/x', 'https://example.test/discord.com', '', undefined]) {
    assert.equal(isServiceHost(url), false, String(url));
  }
});

test('核心 Bot 回复等待重试时，新一轮开始同样取消', async () => {
  const c = await setup({ respond: [status(503)], retry: true, readBotWorker: async () => 'unknown' });
  await c.request('notify.workers', { mute: true });
  await c.finish();
  assert.equal(c.requests.length, 1);
  c.emit(ev('working', 5));
  await c.clock.advance(RETRY_DELAY_MS);
  assert.equal(c.requests.length, 1);
  c.worker.stop();
});

test('不活跃策略在重试前重新确认，用户已回来则不重试', async () => {
  for (const [idleMs, expected] of [[LIMIT + 4000, 2], [0, 1]]) {
    const c = await setup({ respond: [status(503), status(200)], retry: true, policy: ORCA });
    await c.finish();
    c.clock.jump(1000);
    c.report(LIMIT);
    await flush();
    assert.equal(c.requests.length, 1);
    c.clock.jump(RETRY_DELAY_MS - 1000);
    c.report(idleMs);
    await c.clock.advance(1000);
    assert.equal(c.requests.length, expected);
    c.worker.stop();
  }
});
