import assert from 'node:assert/strict';
import { test } from 'node:test';

import { DEFAULT_STYLE, STYLES } from '../src/style.mjs';
import { createTracker } from '../src/events.mjs';
import { normalizeTarget, sendCard } from '../src/transport.mjs';
import activate, { createWorker, deactivate } from '../src/worker.mjs';

const T0 = 1_700_000_000_000;
const PASSWORD = 's3cret-密码:x';
const BASE64 = Buffer.from(`orca:${PASSWORD}`).toString('base64');
const ENDPOINT = 'https://notify.example.test/path-hidden?key=private-test';
const INPUT = { preset: 'apprise', url: ENDPOINT, headers: JSON.stringify({ Authorization: `Basic ${BASE64}` }) };
const TARGET = normalizeTarget(INPUT);
const ALL_ON = {
  enabled: true, attention: true, success: true, failure: true,
  cancelled: true, neutral: true,
};
const DEFAULTS = { ...ALL_ON, enabled: false, cancelled: false, neutral: false };

const flush = () => new Promise((resolve) => { setImmediate(resolve); });

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

function ev(state, s, { outcome, started = s, ...rest } = {}) {
  return {
    workspaceId: 'w', paneKey: 'p', sessionId: 's1', state,
    receivedAt: T0 + s * 1000,
    mainAgent: { state, outcome, stateStartedAt: 5_000_000 + started * 1000 },
    ...rest,
  };
}

function fakeOrca({ config, target } = {}) {
  const orca = {
    stored: new Map(config ? [['config', config]] : []),
    secret: new Map(target ? [['target', JSON.stringify(target)]] : []),
    handlers: new Map(),
    posts: [],
    calls: [],
    workspaces: [{ id: 'w', name: 'Alpha' }, { id: 'list', name: 'Beta' }],
  };
  const register = (name, handler) => {
    orca.handlers.set(name, handler);
    return { dispose: () => orca.handlers.delete(name) };
  };
  const area = (map) => ({
    get: async (key) => map.get(key),
    set: async (key, value) => { map.set(key, structuredClone(value)); },
    delete: async (key) => { map.delete(key); },
  });
  return Object.assign(orca, {
    events: { on: register },
    commands: { register },
    panels: {
      handle: register,
      post: (name, value) => { orca.posts.push([name, structuredClone(value)]); },
    },
    storage: area(orca.stored),
    secrets: area(orca.secret),
    host: {
      call: async (name, params) => {
        orca.calls.push([name, params]);
        return name === 'workspace.list' ? { workspaces: orca.workspaces } : undefined;
      },
    },
    emit: (payload) => orca.handlers.get('agent.status.changed')(payload),
    request: (name, params) => orca.handlers.get(name)(params),
    toggle: () => orca.handlers.get('toggle')(),
  });
}

async function setup({ config = ALL_ON, target = TARGET, ...deps } = {}) {
  const orca = fakeOrca({ config, target });
  const requests = [];
  const worker = createWorker(orca, {
    desktopState: async () => 'inactive',
    renderCard: (input) => input,
    now: () => T0,
    ...deps,
    fetch: async (url, init) => {
      requests.push({ url, init });
      return deps.fetch ? deps.fetch(url, init) : new Response('{}', { status: 200 });
    },
  });
  await worker.start();
  return {
    orca,
    worker,
    requests,
    cards: () => requests.map(({ init }) => JSON.parse(init.body)),
    kinds: () => requests.map(({ init }) => JSON.parse(init.body).kind),
    last: async () => (await orca.request('notify.snapshot')).last,
  };
}

test('默认配置、快照与状态栏', async () => {
  const { orca } = await setup({ config: null, target: null });
  const snapshot = await orca.request('notify.snapshot');
  assert.ok(snapshot.example.includes('{{body}}'));
  assert.deepEqual(snapshot, {
    target: { preset: 'apprise', host: '', template: '' }, example: snapshot.example,
    style: DEFAULT_STYLE, styles: STYLES,
    config: DEFAULTS, configured: false, last: '暂无记录', platform: process.platform,
  });
  const [name, params] = orca.calls.at(-1);
  assert.equal(name, 'statusBar.update');
  assert.equal(params.id, 'notify');
  assert.equal(params.text, 'Bridge · 关');
});

test('手动保存的样式重启后保留，不被默认值覆盖', async () => {
  const { orca, worker } = await setup();
  const style = { ...DEFAULT_STYLE, preset: 'session', showTitle: false };
  assert.equal((await orca.request('notify.style', { style })).ok, true);
  worker.stop();
  const again = createWorker(orca);
  await again.start();
  assert.deepEqual((await orca.request('notify.snapshot')).style, style);
  again.stop();
});

test('关闭时不跟踪、不发送；开启后不补发关闭期间开始的轮次', async () => {
  const { orca, requests } = await setup({ config: { ...ALL_ON, enabled: false } });
  orca.emit(ev('working', 0));
  await orca.toggle();
  orca.emit(ev('done', 1, { outcome: 'success' }));
  await flush();
  assert.equal(requests.length, 0);

  orca.emit(ev('working', 2));
  orca.emit(ev('done', 3, { outcome: 'success' }));
  await flush();
  assert.equal(requests.length, 1);
});

test('各分类均可发送，也可单独关闭', async () => {
  const cases = [
    ['attention', ev('blocked', 5)],
    ['success', ev('done', 5, { outcome: 'success' })],
    ['failure', ev('done', 5, { outcome: 'failure' })],
    ['cancelled', ev('done', 5, { outcome: 'cancellation' })],
    ['neutral', ev('done', 5)],
  ];
  for (const [kind, event] of cases) {
    const on = await setup();
    on.orca.emit(ev('working', 0));
    on.orca.emit(event);
    await flush();
    assert.match(on.cards()[0].code, /^[A-F0-9]{4}$/);
    assert.deepEqual(on.cards(), [
      { workspace: 'Alpha', kind, seconds: 5, now: T0, session: '', code: on.cards()[0].code },
    ]);

    const off = await setup({ config: { ...ALL_ON, [kind]: false } });
    off.orca.emit(ev('working', 0));
    off.orca.emit(event);
    await flush();
    assert.equal(off.requests.length, 0);
  }
});

test('工作区优先用 workspaceListId，查询失败时回退', async () => {
  const { orca, cards } = await setup();
  const id = { workspaceListId: 'list' };
  orca.emit(ev('working', 0, id));
  orca.emit(ev('done', 1, { outcome: 'success', ...id }));
  await flush();
  assert.equal(cards()[0].workspace, 'Beta');
  assert.equal('link' in cards()[0], false);

  orca.host.call = async () => { throw new Error('不可用'); };
  orca.emit(ev('working', 2));
  orca.emit(ev('done', 3, { outcome: 'success' }));
  await flush();
  assert.equal(cards().length, 2);
  assert.equal(cards()[1].workspace, undefined);
});

test('tracker 的轮次 id：同轮相同、跨轮不同、不可枚举', () => {
  const track = createTracker();
  track(ev('working', 0));
  const attention = track(ev('blocked', 1));
  const neutral = track(ev('done', 2));
  const late = track(ev('done', 3, { outcome: 'success', started: 2 }));
  track(ev('working', 4));
  const next = track(ev('done', 5));
  assert.equal(typeof neutral.id, 'number');
  assert.equal(attention.id, neutral.id);
  assert.equal(late.id, neutral.id);
  assert.notEqual(next.id, neutral.id);
  assert.deepEqual(Object.keys(neutral), ['kind', 'seconds']);
});

test('neutral 发出后补充结果不再推送，下一轮正常', async () => {
  const { orca, kinds } = await setup();
  orca.emit(ev('working', 0));
  orca.emit(ev('done', 2));
  await flush();
  orca.emit(ev('done', 3, { outcome: 'success', started: 2 }));
  await flush();
  assert.deepEqual(kinds(), ['neutral']);

  orca.emit(ev('working', 4));
  orca.emit(ev('done', 5, { outcome: 'failure' }));
  await flush();
  assert.deepEqual(kinds(), ['neutral', 'failure']);
});

test('neutral 已关闭或尚未发出时，只推送补充的明确结果', async () => {
  const off = await setup({ config: { ...ALL_ON, neutral: false } });
  off.orca.emit(ev('working', 0));
  off.orca.emit(ev('done', 2));
  await flush();
  off.orca.emit(ev('done', 3, { outcome: 'success', started: 2 }));
  await flush();
  assert.deepEqual(off.kinds(), ['success']);

  const pending = await setup();
  pending.orca.emit(ev('working', 0));
  pending.orca.emit(ev('done', 2));
  pending.orca.emit(ev('done', 3, { outcome: 'success', started: 2 }));
  await flush();
  assert.deepEqual(pending.kinds(), ['success']);
});

test('前台、未知、检测异常都不发送', async () => {
  const checks = [
    async () => 'active', async () => 'unknown', async () => undefined,
    async () => { throw new Error('x'); }, () => { throw new Error('x'); },
  ];
  for (const desktopState of checks) {
    const { orca, requests, last } = await setup({ desktopState });
    orca.emit(ev('working', 0));
    orca.emit(ev('done', 1, { outcome: 'success' }));
    await flush();
    assert.equal(requests.length, 0);
    assert.match(await last(), /^未发送/);
  }
});

test('一次检测未完成不阻塞其他事件', async () => {
  const first = deferred();
  let count = 0;
  const { orca, cards } = await setup({
    desktopState: () => {
      count += 1;
      return count === 1 ? first.promise : Promise.resolve('inactive');
    },
  });
  for (const paneKey of ['a', 'b']) {
    orca.emit(ev('working', 0, { paneKey }));
    assert.equal(orca.emit(ev('done', paneKey === 'a' ? 1 : 2, { outcome: 'success', paneKey })), undefined);
  }
  await flush();
  assert.deepEqual(cards().map((card) => card.seconds), [2]);
  first.resolve('inactive');
  await flush();
  assert.deepEqual(cards().map((card) => card.seconds), [2, 1]);
});

test('检测期间关闭、改配置、清除或停止都会取消', async () => {
  const actions = [
    ({ orca }) => orca.toggle(),
    ({ orca }) => orca.request('notify.configure', { config: ALL_ON }),
    ({ orca }) => orca.request('notify.configure', { config: ALL_ON, clear: true }),
    ({ worker }) => worker.stop(),
  ];
  for (const action of actions) {
    const gate = deferred();
    const context = await setup({ desktopState: () => gate.promise });
    context.orca.emit(ev('working', 0));
    context.orca.emit(ev('done', 1, { outcome: 'success' }));
    await flush();
    const done = action(context);
    gate.resolve('inactive'); // 不等写入完成
    await done;
    await flush();
    assert.equal(context.requests.length, 0);
  }
});

const RESUMES = [
  ['恢复 working', (s, rest) => ev('working', s, rest)],
  ['done+superseded', (s, rest) => ev('done', s, { outcome: 'superseded', ...rest })],
];

for (const [name, resume] of RESUMES) {
  test(`检测期间${name}：旧 attention 不发送，再次 waiting 正常发送`, async () => {
    const gates = [];
    const { orca, cards } = await setup({
      desktopState: () => {
        gates.push(deferred());
        return gates.at(-1).promise;
      },
    });
    orca.emit(ev('working', 0));
    orca.emit(ev('waiting', 1));
    await flush();
    assert.equal(gates.length, 1); // 检测已开始，尚未完成

    orca.emit(resume(2));
    gates[0].resolve('inactive');
    await flush();
    assert.deepEqual(cards(), []);

    orca.emit(ev('working', 3)); // superseded 后为新一轮；已恢复时仍是同一轮
    orca.emit(ev('waiting', 10));
    await flush();
    assert.equal(gates.length, 2);
    gates[1].resolve('inactive');
    await flush();
    assert.deepEqual(cards().map((card) => card.kind), ['attention']);
    assert.equal(cards()[0].seconds, name === 'done+superseded' ? 7 : 10);
  });

  test(`某会话${name}不取消其他会话待发送的 attention`, async () => {
    const gate = deferred();
    let checks = 0;
    const { orca, cards } = await setup({
      desktopState: () => {
        checks += 1;
        return gate.promise;
      },
    });
    // 同一窗格的两个会话，用不同秒数区分。
    for (const [sessionId, seconds] of [['s1', 1], ['s2', 2]]) {
      orca.emit(ev('working', 0, { sessionId }));
      orca.emit(ev('waiting', seconds, { sessionId }));
    }
    await flush();
    assert.equal(checks, 2);

    orca.emit(resume(3, { sessionId: 's1' }));
    gate.resolve('inactive');
    await flush();
    assert.deepEqual(cards().map(({ kind, seconds }) => [kind, seconds]), [['attention', 2]]);
  });
}

test('关闭立即生效，不等存储；保存失败仍保持关闭', async () => {
  const { orca, requests } = await setup();
  const gate = deferred();
  orca.storage.set = () => gate.promise;
  orca.emit(ev('working', 0));
  const closing = orca.toggle();
  orca.emit(ev('done', 1, { outcome: 'success' }));
  await flush();
  assert.equal(requests.length, 0);
  gate.reject(new Error('磁盘错误'));
  await closing;
  const snapshot = await orca.request('notify.snapshot');
  assert.equal(snapshot.config.enabled, false);
  assert.equal(snapshot.last, '保存设置失败');
});

test('关闭会中止进行中的请求', async () => {
  const { orca, requests } = await setup({
    fetch: (url, { signal }) => new Promise((resolve, reject) => {
      signal.addEventListener('abort', () => reject(signal.reason));
    }),
  });
  orca.emit(ev('working', 0));
  orca.emit(ev('done', 1, { outcome: 'success' }));
  await flush();
  assert.equal(requests[0].init.signal.aborted, false);
  await orca.toggle();
  assert.equal(requests[0].init.signal.aborted, true);
});

test('停止后释放全部注册', async () => {
  const { orca, worker } = await setup();
  assert.equal(orca.handlers.size, 8);
  worker.stop();
  assert.equal(orca.handlers.size, 0);
});

test('activate / deactivate 入口', async () => {
  const orca = fakeOrca();
  await activate(orca);
  assert.equal(orca.handlers.size, 8);
  await deactivate();
  assert.equal(orca.handlers.size, 0);
  await deactivate();
});

test('请求字段与认证（使用真实 renderCard）', async () => {
  const { orca, requests, last } = await setup({ renderCard: undefined });
  orca.emit(ev('working', 0));
  orca.emit(ev('done', 1, { outcome: 'success' }));
  await flush();
  assert.equal(requests.length, 1);
  const [{ url, init }] = requests;
  assert.equal(url, ENDPOINT);
  assert.equal(init.method, 'POST');
  assert.equal(init.redirect, 'error');
  const headers = new Headers(init.headers);
  assert.equal(headers.get('Authorization'), `Basic ${BASE64}`);
  assert.equal(headers.get('Accept'), 'application/json');
  assert.equal(headers.get('Content-Type'), 'application/json');
  const card = JSON.parse(init.body);
  assert.match(card.title, /Alpha/);
  assert.match(card.body, /^Alpha · Orca\n观察 1 秒\n北京时间 .* · Notify$/);
  assert.equal(card.tag, 'mobile');
  assert.equal(card.format, 'markdown');
  assert.equal(card.type, 'success');
  assert.equal(await last(), '已发送（正常结束）');
});

test('失败只发一次，结果中没有底层错误', async () => {
  const cases = [
    [async () => new Response(PASSWORD, { status: 401 }), /认证失败/],
    [async () => new Response(PASSWORD, { status: 500 }), /HTTP 500/],
    [async () => { throw new Error(`${PASSWORD} ${BASE64}`); }, /网络请求失败/],
  ];
  for (const [fetch, expected] of cases) {
    const { orca, requests, last } = await setup({ fetch });
    orca.emit(ev('working', 0));
    orca.emit(ev('done', 1, { outcome: 'success' }));
    await flush();
    assert.equal(requests.length, 1);
    const text = await last();
    assert.match(text, expected);
    assert.equal(text.includes(PASSWORD) || text.includes(BASE64), false);
  }
});

test('请求超时会中止', async () => {
  const result = await sendCard({}, TARGET, {
    timeoutMs: 5,
    fetch: (url, { signal }) => new Promise((resolve, reject) => {
      signal.addEventListener('abort', () => reject(signal.reason));
    }),
  });
  assert.deepEqual(result, { ok: false, message: '请求超时' });
});

test('地址和请求头只存入 secrets，各输出均不含凭据', async (t) => {
  const logs = [];
  for (const method of ['log', 'info', 'warn', 'error', 'debug']) {
    t.mock.method(console, method, (...args) => logs.push(args));
  }
  const { orca } = await setup({ config: null, target: null });
  const snapshot = await orca.request('notify.configure', {
    config: ALL_ON, target: INPUT,
  });
  assert.equal(snapshot.configured, true);
  assert.deepEqual(snapshot.config, { ...ALL_ON, enabled: false });
  assert.deepEqual(JSON.parse(orca.secret.get('target')), TARGET);
  orca.emit(ev('working', 0));
  orca.emit(ev('done', 1, { outcome: 'success' }));
  await flush();

  orca.secrets.set = async () => { throw new Error(PASSWORD); };
  const error = await orca.request('notify.configure', { config: ALL_ON, target: INPUT })
    .then(() => assert.fail('应当失败'), (reason) => reason);
  assert.equal(error.message, '保存设置失败');
  assert.equal(error.cause, undefined);

  const visible = JSON.stringify([
    snapshot, orca.posts, orca.calls, [...orca.stored], logs, error.message,
  ]);
  assert.equal(visible.includes(PASSWORD), false);
  assert.equal(visible.includes(BASE64), false);
  assert.doesNotMatch(visible, /path-hidden|private-test/);
});

test('clear 删除目标并关闭，无目标时无法开启', async () => {
  const { orca } = await setup();
  const cleared = await orca.request('notify.configure', { config: ALL_ON, clear: true });
  assert.equal(cleared.configured, false);
  assert.equal(cleared.config.enabled, false);
  assert.equal(orca.secret.size, 0);
  assert.equal(orca.stored.get('config').enabled, false);

  await orca.toggle();
  const snapshot = await orca.request('notify.snapshot');
  assert.equal(snapshot.config.enabled, false);
  assert.match(snapshot.last, /请先配置消息服务/);
});

test('无效配置或目标被拒绝，原设置不变', async () => {
  const { orca } = await setup();
  const { neutral, ...missing } = ALL_ON;
  const invalid = [
    undefined, {}, { config: missing }, { config: { ...ALL_ON, neutral: 'yes' } },
    { config: { ...ALL_ON, enabled: false }, target: { ...INPUT, url: 'http://bad.example' } },
  ];
  for (const params of invalid) await assert.rejects(orca.request('notify.configure', params));
  const snapshot = await orca.request('notify.snapshot');
  assert.deepEqual(snapshot.config, ALL_ON);
  assert.deepEqual(JSON.parse(orca.secret.get('target')), TARGET);
});

test('notify.check 等待三秒后检测，不外发', async () => {
  const waits = [];
  const { orca, requests } = await setup({ sleep: async (ms) => { waits.push(ms); } });
  assert.deepEqual(await orca.request('notify.check'), { state: 'inactive' });
  assert.deepEqual(waits, [3000]);
  assert.equal(requests.length, 0);
});

test('预览与保存使用同一渲染器，格式错误不保存也不发送', async () => {
  const { orca, requests } = await setup({ renderCard: undefined });
  const target = { preset: 'custom', url: 'https://api.example.test/inbox',
    template: '{"name":"{{workspace}}","event":"{{event}}","sec":{{duration}}}' };
  const before = orca.secret.get('target');
  const preview = await orca.request('notify.preview', { ...target, kind: 'success' });
  assert.deepEqual(JSON.parse(preview.body), { name: 'Demo', event: 'completed', sec: 55 });
  const bad = { ...target, template: '{"x":"{{evil}}"}' };
  assert.equal((await orca.request('notify.preview', { ...bad, kind: 'success' })).ok, false);
  await assert.rejects(orca.request('notify.configure', { config: ALL_ON, target: bad }));
  assert.equal(orca.secret.get('target'), before);
  assert.equal(requests.length, 0);
  const saved = await orca.request('notify.configure', { config: ALL_ON, target });
  assert.equal(saved.config.enabled, false);
  await orca.toggle();
  orca.emit(ev('working', 0));
  orca.emit(ev('done', 42, { outcome: 'success' }));
  await flush();
  assert.equal(requests.length, 1);
  assert.equal(requests[0].url, target.url);
  assert.equal(new Headers(requests[0].init.headers).has('authorization'), false);
  assert.deepEqual(JSON.parse(requests[0].init.body), { name: 'Alpha', event: 'completed', sec: 42 });
});

test('更换服务后取消旧轮次，重启后只向新地址发送飞书卡片', async () => {
  const gate = deferred();
  const { orca, worker, requests } = await setup({ desktopState: () => gate.promise });
  orca.emit(ev('working', 0));
  orca.emit(ev('waiting', 1));
  await flush();
  const target = { preset: 'feishu', url: 'https://bridge.example.test/messages', headers: '{"X-Test":"abc"}' };
  await orca.request('notify.configure', { config: ALL_ON, target });
  gate.resolve('inactive');
  await flush();
  assert.equal(requests.length, 0);
  worker.stop();
  const again = createWorker(orca, { desktopState: async () => 'inactive',
    fetch: async (url, init) => { requests.push({ url, init }); return new Response(); } });
  await again.start();
  assert.equal((await orca.request('notify.snapshot')).config.enabled, false);
  await orca.toggle();
  orca.emit(ev('working', 4));
  orca.emit(ev('done', 10, { outcome: 'failure' }));
  await flush();
  assert.equal(requests.length, 1);
  assert.equal(requests[0].url, target.url);
  const headers = new Headers(requests[0].init.headers);
  assert.equal(headers.get('x-test'), 'abc');
  assert.equal(headers.has('authorization'), false);
  assert.equal(JSON.parse(requests[0].init.body).card.header.template, 'red');
  again.stop();
});
