import assert from 'node:assert/strict';
import { test } from 'node:test';

import { DEFAULT_CONTENT } from '../src/content.mjs';
import { DEFAULT_STYLE, STYLES } from '../src/style.mjs';
import { createTracker } from '../src/events.mjs';
import { DEFAULT_RULES } from '../src/rules.mjs';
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

const DEFAULT_POLICY = { mode: 'orca', orcaMinutes: 3, systemMinutes: 3, waitForIdle: true };
const ORCA = DEFAULT_POLICY;
const SYSTEM = { ...DEFAULT_POLICY, mode: 'system' };
const ALWAYS = { ...DEFAULT_POLICY, mode: 'always' };
const NEVER = { ...DEFAULT_POLICY, mode: 'never' };
const LIMIT = 180_000;
const SUMMARY = { ...DEFAULT_CONTENT, enabled: true };
const REPLY = '仅供测试的回复内容-7788';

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

/** 观察到一轮任务从开始到正常结束。 */
function finish(orca) {
  orca.emit(ev('working', 0));
  orca.emit(ev('done', 1, { outcome: 'success' }));
}

/** 假时钟：advance 推进并触发到期定时器，jump 只改时间（模拟休眠）。 */
function fakeClock() {
  let time = T0;
  let lastId = 0;
  const pending = new Map();
  return {
    pending,
    now: () => time,
    timers: {
      setTimeout: (fn, ms) => {
        lastId += 1;
        pending.set(lastId, { fn, due: time + ms });
        return lastId;
      },
      clearTimeout: (id) => { pending.delete(id); },
    },
    jump: (ms) => { time += ms; },
    advance: (ms) => {
      time += ms;
      for (const [id, { fn, due }] of [...pending]) {
        if (due <= time && pending.delete(id)) fn();
      }
    },
  };
}

function fakeMonitor() {
  const runs = [];
  return {
    runs,
    active: () => runs.filter((run) => !run.stopped).map((run) => run.mode),
    startMonitor: (mode, onSample) => {
      const run = { mode, onSample, stopped: false };
      runs.push(run);
      return () => { run.stopped = true; };
    },
  };
}

/** 默认模拟 Orca 为中文界面，且面板已报告过。 */
function fakeOrca({ target, ...saved } = {}) {
  const orca = {
    stored: new Map(Object.entries({ orcaLanguage: 'zh-CN', ...saved }).filter(([, value]) => value)),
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

/** 默认用 always 策略，便于直接检查发送内容。 */
async function setup({
  config = ALL_ON, target = TARGET, policy = ALWAYS, content, style,
  muteBotWorkers, muteBotReplies, muteBotAttention,
  readReply = async () => '', readBotWorker = async () => 'other', ...deps
} = {}) {
  const orca = fakeOrca({
    config, target, policy, content, style, muteBotWorkers, muteBotReplies, muteBotAttention,
  });
  const requests = [];
  const reads = [];
  const checks = [];
  const clock = fakeClock();
  const monitor = fakeMonitor();
  const shared = {
    bridge: fakeBridge(),
    startMonitor: monitor.startMonitor, now: clock.now, timers: clock.timers,
    // 始终注入，测试绝不会调用真实 CLI。
    readReply: (payload, signal) => {
      reads.push({ payload, signal });
      return readReply(payload, signal);
    },
    readBotWorker: (payload, signal) => {
      checks.push({ payload, signal });
      return readBotWorker(payload, signal);
    },
  };
  const worker = createWorker(orca, {
    renderCard: (input) => input,
    ...shared,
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
    reads,
    checks,
    clock,
    monitor,
    shared,
    /** 推进 after 毫秒后，由最近启动的监视器给出一次采样。 */
    sample: async (idleMs, after = 1000) => {
      clock.advance(after);
      monitor.runs.at(-1).onSample({ idleMs, at: clock.now() });
      await flush();
    },
    policy: (value) => orca.request('notify.policy', { policy: value }),
    cards: () => requests.map(({ init }) => JSON.parse(init.body)),
    kinds: () => requests.map(({ init }) => JSON.parse(init.body).kind),
    last: async () => (await orca.request('notify.snapshot')).last,
  };
}

function fakeBridge() {
  let handle;
  return {
    available: true,
    tool: 'missing', // 用户在插件之外安装或卸载
    async inspect() { return this.tool; },
    async verify() { return this.tool; },
    async start(fn, lost) { handle = fn; this.lost = lost; },
    async check() { assert.ok((await handle('status')).ok); },
    running: () => Boolean(handle),
    send: (command) => handle(command),
    stop() { handle = null; },
  };
}

async function quick(options) {
  const bridge = fakeBridge();
  const ctx = await setup({ ...options, bridge });
  const manage = (action) => ctx.orca.request('notify.control', { action });
  assert.equal((await manage('enable')).ok, false);
  assert.equal((await manage('install')).ok, false);
  bridge.tool = 'ready';
  assert.equal((await manage('check')).snapshot.control.installed, true);
  assert.equal(bridge.running(), false);
  assert.equal((await manage('enable')).snapshot.control.running, true);
  assert.equal((await manage('check')).ok, true);
  return { ...ctx, bridge, manage, send: bridge.send };
}

test('快捷命令只返回通知状态，沿用旧策略和分类，保护过期草稿', async () => {
  const { send, orca, monitor, worker } = await quick({ policy: { ...ORCA, waitForIdle: false } });
  const before = await orca.request('notify.snapshot');
  const status = await send('status');
  assert.match(status.message, /已配置.*\n类型.*正常结束/);
  for (const part of [PASSWORD, BASE64, 'notify.example', 'path-hidden', 'private-test', 'Authorization']) {
    assert.equal(JSON.stringify(status).includes(part), false);
  }
  assert.equal((await send('off')).ok, true);
  assert.deepEqual(orca.stored.get('config'), { ...ALL_ON, enabled: false });
  assert.deepEqual(monitor.active(), []);
  await assert.rejects(orca.request('notify.configure', { baseConfig: before.config, config: ALL_ON }), /别处/);
  assert.equal((await send('on')).ok, true);
  assert.equal((await send('mode system')).ok, true);
  assert.deepEqual(monitor.active(), ['system']);
  assert.equal((await orca.request('notify.policy', { basePolicy: before.policy, policy: ALWAYS })).ok, false);
  assert.equal((await send('mode system 120')).ok, true);
  assert.equal((await send('mode orca')).ok, true);
  assert.deepEqual(orca.stored.get('policy'), { ...ORCA, systemMinutes: 120, waitForIdle: false });
  assert.equal((await send('mode always')).ok, true);
  assert.deepEqual(monitor.active(), []);
  assert.equal(orca.posts.at(-1)[1].policy.mode, 'always');
  assert.match(orca.calls.at(-1)[1].text, /始终发送/);
  worker.stop();
});

test('静音撤销等待中的通知，到期自动恢复，只发送新任务', async () => {
  const { send, orca, requests, clock, monitor, worker } = await quick({ policy: ORCA });
  finish(orca);
  await flush();
  assert.equal((await send('mute 1h')).ok, true);
  assert.deepEqual(monitor.active(), []);
  assert.match(orca.calls.at(-1)[1].text, /静音至/);
  assert.equal(orca.posts.at(-1)[1].control.muteUntil, T0 + 3_600_000);
  await send('mode always');
  orca.emit(ev('working', 2));
  orca.emit(ev('done', 3, { outcome: 'success' }));
  clock.advance(3_600_000);
  await flush();
  assert.match(orca.calls.at(-1)[1].text, /始终发送/);
  assert.equal(requests.length, 0);
  orca.emit(ev('working', 3601));
  orca.emit(ev('done', 3602, { outcome: 'success' }));
  await flush();
  assert.equal(requests.length, 1);
  assert.match((await send('status')).message, /最近.*已发送/);
  worker.stop();
});

test('重启、停用和卸载保留静音，取消静音不会重开总开关', async () => {
  const { send, orca, bridge, manage, worker, shared, clock } = await quick();
  await send('mute 30m');
  await send('off');
  worker.stop();
  assert.equal(bridge.running(), false);
  assert.equal(clock.pending.size, 0);
  const next = createWorker(orca, { ...shared, bridge });
  await next.start();
  assert.match((await send('status')).message, /总开关已关闭/);
  assert.match((await send('unmute')).message, /总开关已关闭/);
  await send('mute 1h');
  assert.equal((await manage('disable')).snapshot.control.running, false);
  await manage('enable');
  await manage('disable');
  bridge.tool = 'missing';
  const removed = await manage('check');
  assert.equal(removed.ok, false);
  assert.deepEqual(removed.snapshot.control, { installed: false, running: false, enabled: false,
    available: true, error: '', muteUntil: T0 + 3_600_000 });
  assert.equal((await manage('unmute')).snapshot.config.enabled, false);
  assert.deepEqual(orca.stored.get('quickControl'), { enabled: false, muteUntil: 0 });
  next.stop();
});

test('无服务、无效命令、并发操作和保存失败均不返回成功', async () => {
  const { send, orca, manage, worker } = await quick({ target: null });
  for (const cmd of ['on', 'mode system 121', 'mode always 2', 'mute 169h', 'mute 0m', 'status extra']) {
    assert.equal((await send(cmd)).ok, false, cmd);
  }
  const block = deferred();
  orca.storage.set = () => block.promise;
  const pending = send('mute 1h');
  assert.equal((await send('off')).ok, false);
  assert.equal((await manage('disable')).ok, false);
  block.reject(new Error(ENDPOINT));
  const failed = await pending;
  assert.equal(failed.ok, false);
  assert.equal(failed.message.includes(ENDPOINT), false);
  assert.equal((await orca.request('notify.snapshot')).control.muteUntil, 0);
  worker.stop();
});

test('休眠越过静音结束时间后恢复检测，管道断开可从面板重连', async () => {
  const { send, orca, manage, bridge, monitor, clock, worker } = await quick({ policy: SYSTEM });
  await send('mute 1m');
  bridge.stop();
  bridge.lost('断开');
  assert.equal(orca.posts.at(-1)[1].control.error, '断开');
  assert.equal((await manage('check')).snapshot.control.running, true);
  clock.jump(61000);
  orca.emit(ev('working', 62));
  assert.deepEqual(monitor.active(), ['system']);
  assert.equal(orca.posts.at(-1)[1].control.muteUntil, 0);
  worker.stop();
});

test('默认配置、快照与状态栏', async () => {
  const idle = { orca: 'wayland', system: 'ok' };
  const { orca, monitor } = await setup({
    config: null, target: null, policy: null, idleSupport: () => ({ ...idle }),
  });
  assert.equal(monitor.runs.length, 0);
  const snapshot = await orca.request('notify.snapshot');
  assert.ok(snapshot.example.includes('{{body}}'));
  assert.deepEqual(snapshot, {
    target: { preset: 'apprise', host: '', template: '', tag: 'mobile', id: '' }, example: snapshot.example,
    style: DEFAULT_STYLE, styles: STYLES, policy: DEFAULT_POLICY, content: DEFAULT_CONTENT,
    config: DEFAULTS, configured: false, last: '暂无记录', platform: process.platform, idle,
    language: 'zh-CN', languageMode: 'auto',
    muteBotWorkers: false, muteBotReplies: false, muteBotAttention: false, rules: DEFAULT_RULES,
    itemSettings: { created: false, choice: false, reply: false, assigned: false, done: false, canceled: false,
      snooze: false, usage: false, poll: false, interval: 120 },
    itemAvailable: process.platform === 'win32', itemState: 'off',
    control: { enabled: false, available: true, running: false,
      installed: false, error: '', muteUntil: 0 },
    delivery: { autoRetry: false, supported: false, resending: false, failure: null },
    guide: { status: 'active', tested: false, real: '' },
  });
  const [name, params] = orca.calls.at(-1);
  assert.equal(name, 'statusBar.update');
  assert.equal(params.id, 'notify');
  assert.equal(params.text, 'Bridge · 关');
});

test('手动保存的样式重启后保留，不被默认值覆盖', async () => {
  const { orca, worker, shared } = await setup();
  const style = { ...DEFAULT_STYLE, preset: 'session', showTitle: false,
    device: '笔记本', devicePosition: 'footer', keyword: '' };
  assert.equal((await orca.request('notify.style', { style })).ok, true);
  worker.stop();
  const again = createWorker(orca, shared);
  await again.start();
  assert.deepEqual((await orca.request('notify.snapshot')).style, style);
  again.stop();
});

test('两台设备独立保存别名，预览与实际请求一致，校验失败不覆盖原值', async () => {
  const devices = [[await setup({ renderCard: undefined }), '家里台式机'],
    [await setup({ renderCard: undefined }), '公司笔记本']];
  for (const [{ orca }, device] of devices) {
    const style = { ...DEFAULT_STYLE, device };
    assert.equal((await orca.request('notify.style', { style })).ok, true);
    assert.equal((await orca.request('notify.style', { style: { ...style, device: '@all' } })).ok, false);
  }
  for (const [{ orca, cards, worker }, device] of devices) {
    const sample = await orca.request('notify.sample', { kind: 'success' });
    const preview = await orca.request('notify.preview', { kind: 'success', preset: 'custom',
      template: '{"from":"{{device}}","title":"{{title}}","body":"{{body}}"}' });
    assert.deepEqual(JSON.parse(preview.body), { from: device, title: sample.title, body: sample.body });
    assert.ok(sample.title.startsWith(`【${device}】`));
    orca.emit(ev('working', 0));
    orca.emit(ev('done', 1, { outcome: 'success' }));
    await flush();
    assert.equal(cards().length, 1);
    assert.ok(cards()[0].title.startsWith(`【${device}】`));
    assert.ok(cards()[0].body.endsWith(' · Notify'));
    assert.equal(cards()[0].tag, 'mobile');
    worker.stop();
  }
});

test('旧版四字段自定义样式读取后补齐默认值，按原模板实际发送', async () => {
  const legacy = { preset: 'custom', title: '旧版 {{status}}', body: '{{workspace}}\n{{detail}}', showTitle: false };
  const { orca, cards, last } = await setup({ style: legacy, renderCard: undefined });
  assert.deepEqual((await orca.request('notify.snapshot')).style, { ...DEFAULT_STYLE, ...legacy });
  assert.deepEqual(orca.stored.get('style'), legacy); // 只读取，不改写
  finish(orca);
  await flush();
  assert.deepEqual(cards().map(({ title, body }) => ({ title, body })),
    [{ title: '旧版 正常结束', body: 'Alpha\n观察 1 秒 · Notify' }]);
  assert.equal(await last(), '已发送（正常结束）');
});

test('样式保存失败时返回明确原因，已保存的样式和实际发送不变', async () => {
  const saved = { ...DEFAULT_STYLE, device: '公司' };
  const { orca, cards } = await setup({ style: saved, content: SUMMARY, renderCard: undefined });
  const save = (style) => orca.request('notify.style', { style });
  const unchanged = async () => {
    assert.deepEqual((await orca.request('notify.snapshot')).style, saved);
    assert.deepEqual(orca.stored.get('style'), saved);
  };

  // 正常结束的示例有回复，其他事件没有，因此不能保存。
  const empty = { ...saved, preset: 'custom', title: '标题', body: '{{reply}}', keyword: '' };
  const show = (kind) => orca.request('notify.sample', { kind, style: empty, content: SUMMARY });
  assert.equal((await show('success')).ok, true);
  const refused = await save(empty);
  assert.equal(refused.ok, false);
  assert.match(refused.error, /部分通知.*为空.*固定文字.*\{\{status\}\}.*服务关键词/);
  assert.deepEqual(await show('attention'), refused);
  assert.deepEqual(await save({ ...empty, body: ' ' }), { ok: false, error: '正文不能为空' });
  await unchanged();

  // 绕过面板直接请求时，worker 仍会校验。
  for (const preset of ['status', 'custom']) {
    for (const [key, name] of [['device', '本机别名'], ['keyword', '服务关键词']]) {
      const result = await save({ ...saved, preset, [key]: 'a/b' });
      assert.equal(result.ok, false);
      assert.ok(result.error.startsWith(`${name}限 24 字`));
    }
  }
  await unchanged();

  const { set } = orca.storage;
  orca.storage.set = async () => { throw new Error(PASSWORD); };
  assert.deepEqual(await save({ ...saved, device: '家里' }), { ok: false, error: '保存样式失败' });
  await unchanged();
  orca.storage.set = set;

  finish(orca);
  await flush();
  assert.equal(cards().length, 1);
  assert.ok(cards()[0].title.startsWith('【公司】'));

  // 按提示补上 {{status}} 后可以保存。
  assert.equal((await save({ ...empty, body: '{{status}}\n{{reply}}' })).ok, true);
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

test('监视器不可用、采样无效或启动失败都不发送，到期后放弃', async () => {
  const samples = [
    null, undefined, {}, { idleMs: NaN, at: T0 }, { idleMs: -1, at: T0 }, { idleMs: LIMIT, at: 0 },
  ];
  const cases = [
    ...samples.map((value) => [undefined, value]),
    [() => { throw new Error('x'); }, null],
    [() => undefined, null],
  ];
  for (const [startMonitor, value] of cases) {
    const { orca, requests, last, clock, monitor, worker } = await setup({
      policy: ORCA, ...(startMonitor && { startMonitor }),
    });
    finish(orca);
    clock.advance(1000);
    monitor.runs.at(-1)?.onSample(value);
    await flush();
    assert.equal(clock.pending.size, 1);
    clock.advance(LIMIT + 30_000);
    await flush();
    assert.equal(requests.length, 0);
    assert.match(await last(), /^未发送（正常结束）：无法确认/);
    assert.equal(clock.pending.size, 0);
    worker.stop();
  }
});

test('一次标题查询未完成不阻塞其他事件', async () => {
  const first = deferred();
  let count = 0;
  const { orca, cards } = await setup();
  orca.host.call = async (name) => {
    if (name !== 'workspace.list') return undefined;
    count += 1;
    return count === 1 ? first.promise : { workspaces: [] };
  };
  for (const paneKey of ['a', 'b']) {
    orca.emit(ev('working', 0, { paneKey }));
    assert.equal(orca.emit(ev('done', paneKey === 'a' ? 1 : 2, { outcome: 'success', paneKey })), undefined);
  }
  await flush();
  assert.deepEqual(cards().map((card) => card.seconds), [2]);
  first.resolve({ workspaces: [] });
  await flush();
  assert.deepEqual(cards().map((card) => card.seconds), [2, 1]);
});

test('等待期间关闭、改配置、清除、改样式、改策略或停止都会取消', async () => {
  const actions = [
    ({ orca }) => orca.request('notify.style', { style: DEFAULT_STYLE }),
    ({ orca }) => orca.request('notify.content', { content: SUMMARY }),
    ({ policy }) => policy({ ...ORCA, orcaMinutes: 1 }),
    ({ policy }) => policy(SYSTEM),
    ({ policy }) => policy(ALWAYS),
    ({ policy }) => policy(NEVER),
    ({ orca }) => orca.request('notify.configure', { config: ALL_ON, target: INPUT }),
    ({ orca }) => orca.toggle(),
    ({ orca }) => orca.request('notify.configure', { config: ALL_ON }),
    ({ orca }) => orca.request('notify.configure', { config: ALL_ON, clear: true }),
    ({ worker }) => worker.stop(),
  ];
  for (const action of actions) {
    const context = await setup({ policy: ORCA });
    finish(context.orca);
    await flush();
    assert.equal(context.clock.pending.size, 1);
    const done = action(context);
    assert.equal(context.clock.pending.size, 0);
    await context.sample(LIMIT); // 不等写入完成
    await done;
    await context.sample(LIMIT + 1000);
    assert.equal(context.requests.length, 0);
    context.worker.stop();
  }
});

const RESUMES = [
  ['恢复 working', (s, rest) => ev('working', s, rest)],
  ['done+superseded', (s, rest) => ev('done', s, { outcome: 'superseded', ...rest })],
];

for (const [name, resume] of RESUMES) {
  test(`等待期间${name}：旧 attention 不发送，再次 waiting 正常发送`, async () => {
    const { orca, cards, clock, sample } = await setup({ policy: ORCA });
    orca.emit(ev('working', 0));
    orca.emit(ev('waiting', 1));
    await flush();
    assert.equal(clock.pending.size, 1); // 正在等待

    orca.emit(resume(2));
    assert.equal(clock.pending.size, 0);
    await sample(LIMIT);
    assert.deepEqual(cards(), []);

    orca.emit(ev('working', 3)); // superseded 后为新一轮；已恢复时仍是同一轮
    orca.emit(ev('waiting', 10));
    await sample(LIMIT + 1000);
    assert.deepEqual(cards().map((card) => card.kind), ['attention']);
    assert.equal(cards()[0].seconds, name === 'done+superseded' ? 7 : 10);
  });

  test(`某会话${name}不取消其他会话待发送的 attention`, async () => {
    const { orca, cards, clock, sample } = await setup({ policy: ORCA });
    // 同一窗格的两个会话，用不同秒数区分。
    for (const [sessionId, seconds] of [['s1', 1], ['s2', 2]]) {
      orca.emit(ev('working', 0, { sessionId }));
      orca.emit(ev('waiting', seconds, { sessionId }));
    }
    await flush();
    assert.equal(clock.pending.size, 2);

    orca.emit(resume(3, { sessionId: 's1' }));
    await sample(LIMIT);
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

/** worker 的全部注册，增减接口时须同步修改。 */
const REGISTERED = [
  'agent.status.changed', 'toggle',
  'notify.snapshot', 'notify.diagnostics', 'notify.control', 'notify.configure', 'notify.policy',
  'notify.content', 'notify.workers', 'notify.bot', 'notify.preview', 'notify.test', 'notify.sample',
  'notify.style', 'notify.preferences', 'notify.rules', 'notify.delivery', 'notify.language',
  'notify.locale', 'notify.guide',
].sort();
const registered = (orca) => [...orca.handlers.keys()].sort();

test('停止后释放全部注册和监视器', async () => {
  const { orca, worker, monitor } = await setup({ policy: ORCA });
  assert.equal(orca.handlers.size, 20);
  assert.deepEqual(registered(orca), REGISTERED);
  for (const name of ['notify.test', 'notify.diagnostics']) assert.equal(orca.handlers.has(name), true, name);
  assert.equal(orca.handlers.has('notify.check'), false);
  assert.deepEqual(monitor.active(), ['orca']);
  worker.stop();
  for (const name of ['notify.test', 'notify.diagnostics']) assert.equal(orca.handlers.has(name), false, name);
  assert.deepEqual(registered(orca), []);
  assert.deepEqual(monitor.active(), []);
});

test('导入偏好不改动通知规则，导入前开始编辑的规则草稿仍可保存', async () => {
  const { orca, worker } = await setup();
  const rules = { ...DEFAULT_RULES, preset: 'problems' };
  assert.equal((await orca.request('notify.rules', { rules })).ok, true);

  const preferences = (action, params) => orca.request('notify.preferences', { action, ...params });
  const data = JSON.parse((await preferences('export')).text);
  assert.equal('rules' in data, false);
  data.types.neutral = false;
  const { token } = await preferences('preview', { text: JSON.stringify(data) });
  const applied = await preferences('apply', { token });
  assert.equal(applied.ok, true);
  assert.equal(applied.snapshot.config.neutral, false);
  assert.deepEqual(applied.snapshot.rules, rules);
  assert.deepEqual(orca.stored.get('rules'), rules);

  const draft = { ...DEFAULT_RULES, preset: 'attention' };
  assert.equal((await orca.request('notify.rules', { rules: draft, baseRules: rules })).ok, true);
  assert.deepEqual(orca.stored.get('rules'), draft);
  assert.equal(orca.stored.get('config').neutral, false);
  worker.stop();
});

test('activate / deactivate 入口', async () => {
  const orca = fakeOrca();
  await activate(orca);
  assert.equal(orca.handlers.size, 20);
  assert.deepEqual(registered(orca), REGISTERED);
  await deactivate();
  assert.deepEqual(registered(orca), []);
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
  assert.match(`${card.title}\n${card.body}`, /本轮已结束/);
  assert.doesNotMatch(card.body, /观察 1 秒/);
  assert.match(card.body, /北京时间 .* · Notify$/);
  assert.equal(card.tag, 'mobile');
  assert.equal(card.format, 'markdown');
  assert.equal(card.type, 'info');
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
  const { orca, worker, requests, monitor, shared, sample } = await setup({ policy: ORCA });
  orca.emit(ev('working', 0));
  orca.emit(ev('waiting', 1));
  await flush();
  const target = { preset: 'feishu', url: 'https://bridge.example.test/messages', headers: '{"X-Test":"abc"}' };
  await orca.request('notify.configure', { config: ALL_ON, target });
  assert.deepEqual(monitor.active(), []);
  await sample(LIMIT);
  assert.equal(requests.length, 0);
  worker.stop();
  const again = createWorker(orca, { ...shared,
    fetch: async (url, init) => { requests.push({ url, init }); return new Response(); } });
  await again.start();
  assert.equal((await orca.request('notify.snapshot')).config.enabled, false);
  await orca.toggle();
  orca.emit(ev('working', 4));
  orca.emit(ev('done', 10, { outcome: 'failure' }));
  await sample(LIMIT);
  assert.equal(requests.length, 1);
  assert.equal(requests[0].url, target.url);
  const headers = new Headers(requests[0].init.headers);
  assert.equal(headers.get('x-test'), 'abc');
  assert.equal(headers.has('authorization'), false);
  assert.equal(JSON.parse(requests[0].init.body).card.header.template, 'red');
  again.stop();
});

// ---- 推送策略 ----

const statusBar = (orca) => orca.calls.filter(([name]) => name === 'statusBar.update').at(-1)[1];
const lookups = (orca) => orca.calls.filter(([name]) => name !== 'statusBar.update');

/** 挂起工作区查询，模拟取标题耗时。 */
function holdLookup(orca) {
  const gate = deferred();
  orca.host.call = async (name) => (name === 'workspace.list' ? gate.promise : undefined);
  return async () => {
    gate.resolve({ workspaces: [] });
    await flush();
  };
}

test('从旧版升级：默认 orca 策略，原有开关、目标和样式不变', async () => {
  const { orca, monitor } = await setup({ policy: null });
  const secret = orca.secret.get('target');
  const snapshot = await orca.request('notify.snapshot');
  assert.deepEqual(snapshot.policy, DEFAULT_POLICY);
  assert.deepEqual(snapshot.config, ALL_ON);
  assert.deepEqual(snapshot.style, DEFAULT_STYLE);
  assert.equal(snapshot.configured, true);
  assert.deepEqual(orca.stored.get('config'), ALL_ON);
  assert.deepEqual(monitor.active(), ['orca']);

  const policy = { mode: 'system', orcaMinutes: 1, systemMinutes: 120, waitForIdle: false };
  const saved = await orca.request('notify.policy', { policy });
  assert.equal(saved.ok, true);
  assert.deepEqual(saved.snapshot, await orca.request('notify.snapshot'));
  assert.deepEqual(saved.snapshot.policy, policy);
  assert.deepEqual(orca.stored.get('policy'), policy);
  assert.deepEqual(orca.stored.get('config'), ALL_ON);
  assert.equal(orca.secret.get('target'), secret);
});

test('保存的策略重启后保留；损坏或读取失败时不发送', async () => {
  const kept = await setup({ policy: SYSTEM });
  assert.deepEqual((await kept.orca.request('notify.snapshot')).policy, SYSTEM);
  assert.deepEqual(kept.monitor.active(), ['system']);

  const broken = await setup({ policy: { mode: 'bad' } });
  const snapshot = await broken.orca.request('notify.snapshot');
  assert.equal(snapshot.policy.mode, 'never');
  assert.equal(snapshot.config.enabled, true);
  assert.match(snapshot.last, /策略读取失败/);
  finish(broken.orca);
  await flush();
  assert.equal(broken.requests.length, 0);

  const orca = fakeOrca({ config: ALL_ON, target: TARGET, policy: ALWAYS });
  const { get } = orca.storage;
  orca.storage.get = async (key) => {
    if (key === 'policy') throw new Error('磁盘错误');
    return get(key);
  };
  const worker = createWorker(orca, broken.shared);
  await worker.start();
  assert.equal((await orca.request('notify.snapshot')).policy.mode, 'never');
  worker.stop();
});

test('无效策略或保存失败：返回错误，原策略、开关和监视器不变', async () => {
  const { orca, policy, monitor, clock } = await setup({ policy: ORCA });
  finish(orca);
  for (const value of [undefined, { mode: 'orca' }, { ...ORCA, orcaMinutes: 0 },
    { ...ORCA, systemMinutes: 121 }, { ...ORCA, orcaMinutes: 1.5 }]) {
    const result = await policy(value);
    assert.equal(result.ok, false);
    assert.equal(typeof result.error, 'string');
  }
  assert.equal((await orca.request('notify.policy')).ok, false);
  assert.equal(clock.pending.size, 1); // 校验失败不影响待发通知

  orca.storage.set = async () => { throw new Error(PASSWORD); };
  assert.deepEqual(await policy(ALWAYS), { ok: false, error: '保存推送策略失败' });
  const snapshot = await orca.request('notify.snapshot');
  assert.deepEqual(snapshot.policy, ORCA);
  assert.deepEqual(snapshot.config, ALL_ON);
  assert.equal(monitor.runs.length, 1);
  assert.deepEqual(monitor.active(), ['orca']);
});

test('保存策略期间拒绝并发写入；期间停止则不再启动监视器', async () => {
  const { orca, policy, monitor, worker } = await setup({ policy: ALWAYS });
  const gate = deferred();
  orca.storage.set = () => gate.promise;
  const saving = policy(ORCA);
  assert.deepEqual(await policy(SYSTEM), { ok: false, error: '请稍后重试' });
  await assert.rejects(orca.request('notify.configure', { config: ALL_ON }));
  worker.stop();
  gate.resolve();
  assert.equal((await saving).ok, false);
  assert.equal(monitor.runs.length, 0);
});

test('监视器只在启用、有目标且策略需要时运行，切换时清理', async () => {
  const { orca, policy, monitor } = await setup({
    policy: ORCA, config: { ...ALL_ON, enabled: false },
  });
  assert.deepEqual(monitor.active(), []);
  await orca.toggle();
  assert.deepEqual(monitor.active(), ['orca']);
  await policy({ ...ORCA, orcaMinutes: 5 });
  await orca.request('notify.configure', { config: { ...ALL_ON, neutral: false } });
  assert.equal(monitor.runs.length, 1); // 模式未变，不重启
  await policy(SYSTEM);
  assert.deepEqual(monitor.active(), ['system']);
  await policy(ALWAYS);
  assert.deepEqual(monitor.active(), []);
  await policy(NEVER);
  assert.deepEqual(monitor.active(), []);
  await policy(ORCA);
  assert.deepEqual(monitor.active(), ['orca']);

  const closing = orca.toggle();
  assert.deepEqual(monitor.active(), []); // 不等写入完成
  await closing;
  await orca.toggle();
  assert.deepEqual(monitor.active(), ['orca']);
  await orca.request('notify.configure', { config: ALL_ON, clear: true });
  await orca.toggle();
  assert.deepEqual(monitor.active(), []);
});

test('已停止的监视器迟到的采样被忽略，stop 抛错不影响切换', async () => {
  const runs = [];
  const { orca, policy, requests, clock } = await setup({
    policy: ORCA,
    startMonitor: (mode, onSample) => {
      runs.push({ mode, onSample });
      return () => { throw new Error('x'); };
    },
  });
  assert.equal((await policy(SYSTEM)).ok, true);
  finish(orca);
  clock.advance(1000);
  runs[0].onSample({ idleMs: LIMIT, at: clock.now() });
  await flush();
  assert.equal(requests.length, 0);
  runs[1].onSample({ idleMs: LIMIT, at: clock.now() });
  await flush();
  assert.equal(requests.length, 1);
});

test('状态栏显示当前策略，关闭时只显示关', async () => {
  const { orca, policy } = await setup({ policy: ORCA });
  const cases = [
    [{ ...ORCA, orcaMinutes: 4 }, 'Bridge · Orca 4 分钟'],
    [{ ...SYSTEM, systemMinutes: 9 }, 'Bridge · 系统 9 分钟'],
    [ALWAYS, 'Bridge · 始终发送'],
    [NEVER, 'Bridge · 从不发送'],
  ];
  for (const [value, text] of cases) {
    await policy(value);
    assert.equal(statusBar(orca).text, text);
    assert.match(statusBar(orca).tooltip, /点击关闭通知$/);
  }
  await orca.toggle();
  assert.equal(statusBar(orca).text, 'Bridge · 关');
  assert.equal(statusBar(orca).tooltip, '点击开启通知');
});

test('always 不启动监视器也不设等待，直接发送', async () => {
  const { orca, monitor, clock, kinds } = await setup({ policy: ALWAYS });
  finish(orca);
  assert.equal(clock.pending.size, 0);
  await flush();
  assert.deepEqual(kinds(), ['success']);
  assert.equal(monitor.runs.length, 0);
});

test('never 不检测、不查询、不发送；切换后进行中的任务可正常提醒', async () => {
  const { orca, policy, monitor, clock, requests, kinds } = await setup({ policy: NEVER });
  finish(orca);
  orca.emit(ev('working', 2));
  await flush();
  assert.equal(requests.length, 0);
  assert.equal(monitor.runs.length, 0);
  assert.equal(clock.pending.size, 0);
  assert.deepEqual(lookups(orca), []);

  await policy(ALWAYS);
  await flush();
  assert.equal(requests.length, 0); // 不补发
  orca.emit(ev('done', 3, { outcome: 'failure' }));
  await flush();
  assert.deepEqual(kinds(), ['failure']);
});

for (const policy of [{ ...ORCA, systemMinutes: 1 }, { ...SYSTEM, orcaMinutes: 1 }]) {
  test(`${policy.mode}：关闭补发，事件时未满时长就跳过，不查询内容也不留待发通知`, async () => {
    const { orca, sample, clock, reads, requests, last } = await setup({
      policy: { ...policy, waitForIdle: false }, content: SUMMARY,
    });
    finish(orca);
    await sample(61_000);
    assert.equal(clock.pending.size, 0);
    assert.match(await last(), /未满.*不补发/);
    await sample(LIMIT, 119_000);
    assert.equal(requests.length, 0);
    assert.deepEqual(lookups(orca), []);
    assert.equal(reads.length, 0);
  });

  test(`${policy.mode}：关闭补发，以事件时刻为准，下一次采样刚跨过阈值也不补发`, async () => {
    for (const delta of [-1, 0, 1]) {
      const { orca, sample, requests, clock } = await setup({ policy: { ...policy, waitForIdle: false } });
      finish(orca);
      await sample(LIMIT + 1000 + delta);
      await sample(LIMIT + 2000 + delta);
      assert.equal(requests.length, delta < 0 ? 0 : 1, `事件时距阈值 ${delta} 毫秒`);
      assert.equal(clock.pending.size, 0);
    }
  });

  test(`${policy.mode}：未满阈值等待剩余时间，恰好满时发送一次`, async () => {
    const { orca, requests, sample, clock } = await setup({ policy });
    finish(orca); // 此时已有 60 秒无操作
    await sample(61_000, 1000);
    await sample(LIMIT - 1, 118_999);
    assert.equal(requests.length, 0);
    assert.deepEqual(lookups(orca), []); // 未满足前不查询标题
    await sample(LIMIT, 1);
    assert.equal(requests.length, 1);
    assert.equal(clock.pending.size, 0);
    await sample(LIMIT + 1000);
    assert.equal(requests.length, 1);
  });
}

test('关闭补发时仍需事件后的有效采样，监测中断超过 30 秒则放弃', async () => {
  const { orca, sample, monitor, requests, clock } = await setup({ policy: { ...ORCA, waitForIdle: false } });
  await sample(LIMIT);
  finish(orca);
  monitor.runs[0].onSample(null);
  await flush();
  assert.equal(requests.length, 0);
  clock.advance(30_000);
  assert.equal(clock.pending.size, 0);
  await sample(LIMIT + 31_000);
  assert.equal(requests.length, 0);
});

test('保存关闭补发后，清除原先等待中的通知，后续达标的新通知仍发送', async () => {
  const { orca, sample, policy, clock, kinds } = await setup({ policy: ORCA });
  finish(orca);
  await sample(61_000);
  assert.equal(clock.pending.size, 1);
  assert.equal((await policy({ ...ORCA, waitForIdle: false })).ok, true);
  assert.equal(clock.pending.size, 0);
  await sample(LIMIT, 119_000);
  orca.emit(ev('working', 2));
  orca.emit(ev('done', 3, { outcome: 'failure' }));
  await sample(LIMIT + 1000);
  assert.deepEqual(kinds(), ['failure']);
});

test('已满阈值时，在事件后的第一次采样即发送，不使用事件前的采样', async () => {
  const { orca, requests, sample } = await setup({ policy: ORCA });
  await sample(LIMIT * 2);
  finish(orca);
  await flush();
  assert.equal(requests.length, 0);
  await sample(LIMIT * 2 + 1000);
  assert.equal(requests.length, 1);
});

test('事件后有新操作则取消，且之后不补发', async () => {
  for (const delay of [101, 300, 700, 1001]) { // 操作距事件的毫秒数
    const { orca, requests, sample, last, clock } = await setup({ policy: ORCA });
    finish(orca);
    await sample(2000 - delay, 2000);
    assert.match(await last(), /期间有新操作/);
    assert.equal(clock.pending.size, 0);
    await sample(LIMIT, LIMIT);
    assert.equal(requests.length, 0);
  }
});

test('操作时刻的 100 毫秒误差不算新操作', async () => {
  const { orca, requests, sample } = await setup({ policy: ORCA });
  finish(orca);
  await sample(900, 1000); // 推算为事件后恰好 100 毫秒
  await sample(LIMIT, 179_100);
  assert.equal(requests.length, 1);
});

test('延迟发送的卡片显示事件时间，不是发送时间', async () => {
  const { orca, cards, sample, clock } = await setup({ policy: ORCA });
  clock.advance(5000);
  finish(orca);
  await sample(60_000);
  await sample(LIMIT, 120_000);
  assert.deepEqual(cards().map((card) => card.now), [T0 + 5000]);
});

test('同一会话开始新一轮后取消旧的结束提醒，乱序事件和其他会话不影响', async () => {
  const { orca, cards, sample, clock } = await setup({ policy: ORCA });
  finish(orca);
  orca.emit(ev('working', 0, { sessionId: 's2' }));
  orca.emit(ev('done', 4, { outcome: 'success', sessionId: 's2' }));
  await flush();
  orca.emit(ev('working', 0)); // 迟到的旧事件
  assert.equal(clock.pending.size, 2);

  orca.emit(ev('working', 5));
  assert.equal(clock.pending.size, 1);
  await sample(LIMIT);
  assert.deepEqual(cards().map(({ kind, seconds }) => [kind, seconds]), [['success', 4]]);

  orca.emit(ev('done', 12, { outcome: 'failure' })); // 新一轮照常提醒
  await sample(LIMIT + 1000);
  assert.deepEqual(cards().map(({ kind, seconds }) => [kind, seconds]),
    [['success', 4], ['failure', 7]]);
});

test('待发通知数量不超过 tracker 的记录上限', async () => {
  const { orca, clock, worker } = await setup({ policy: ORCA });
  for (let i = 0; i < 1005; i += 1) {
    const id = { paneKey: `pane${i}` };
    orca.emit(ev('working', 0, id));
    orca.emit(ev('done', 1, { outcome: 'success', ...id }));
  }
  assert.equal(clock.pending.size, 1000);
  worker.stop();
  assert.equal(clock.pending.size, 0);
});

test('监视短暂中断期间不发送，恢复后继续判断', async () => {
  const { orca, requests, sample, monitor, clock } = await setup({ policy: ORCA });
  finish(orca);
  await sample(LIMIT - 1);
  monitor.runs[0].onSample(null);
  clock.advance(10_000);
  await flush();
  assert.equal(requests.length, 0);
  await sample(LIMIT + 10_999);
  assert.equal(requests.length, 1);
});

test('超过期限的提醒作废，休眠后定时器未触发也一样', async () => {
  const { orca, requests, sample, clock, monitor, last } = await setup({ policy: ORCA });
  finish(orca);
  clock.advance(LIMIT + 29_999);
  assert.equal(clock.pending.size, 1);
  clock.advance(1);
  assert.equal(clock.pending.size, 0);
  await sample(LIMIT * 2);
  assert.equal(requests.length, 0);

  orca.emit(ev('working', 2));
  orca.emit(ev('done', 3, { outcome: 'success' }));
  clock.jump(LIMIT + 30_001);
  monitor.runs[0].onSample({ idleMs: LIMIT * 4, at: clock.now() });
  await flush();
  assert.equal(requests.length, 0);
  assert.match(await last(), /提醒已过时/);
  assert.equal(clock.pending.size, 0);
});

test('取标题期间有新操作则取消', async () => {
  const { orca, requests, sample, last } = await setup({ policy: ORCA });
  const release = holdLookup(orca);
  finish(orca);
  await sample(LIMIT);
  await sample(0, 2000);
  await release();
  await sample(1000);
  assert.equal(requests.length, 0);
  assert.match(await last(), /期间有新操作/);
});

test('取标题后采样陈旧或不可用时，等到新采样才发送一次', async () => {
  const interruptions = [
    ({ clock }) => clock.advance(3001),
    ({ monitor }) => monitor.runs[0].onSample(null),
  ];
  for (const interrupt of interruptions) {
    const context = await setup({ policy: ORCA });
    const release = holdLookup(context.orca);
    finish(context.orca);
    await context.sample(LIMIT);
    interrupt(context);
    await release();
    assert.equal(context.requests.length, 0);
    await context.sample(LIMIT + 5000);
    assert.equal(context.requests.length, 1);
    await context.sample(LIMIT + 6000);
    assert.equal(context.requests.length, 1);
  }
});

test('取标题期间关闭或改为 never 会撤销', async () => {
  for (const action of [({ orca }) => orca.toggle(), ({ policy }) => policy(NEVER)]) {
    const context = await setup({ policy: ORCA });
    const release = holdLookup(context.orca);
    finish(context.orca);
    await context.sample(LIMIT);
    await action(context);
    await release();
    assert.equal(context.requests.length, 0);
  }
});

test('同一会话只保留最新待发，不同会话和窗格互不影响', async () => {
  const { orca, cards, sample, clock } = await setup({ policy: ORCA });
  const others = [{ sessionId: 's2' }, { paneKey: 'p2' }, { workspaceId: 'list' }];
  others.forEach((id, index) => {
    orca.emit(ev('working', 0, id));
    orca.emit(ev('done', 10 + index, { outcome: 'success', ...id }));
  });
  finish(orca);
  orca.emit(ev('working', 2));
  orca.emit(ev('done', 5, { outcome: 'failure' }));
  assert.equal(clock.pending.size, 4);
  await sample(LIMIT);
  const sent = cards().map(({ kind, seconds }) => `${kind} ${seconds}`).sort();
  assert.deepEqual(sent, ['failure 3', 'success 10', 'success 11', 'success 12']);
});

// ---- 回复摘要 ----

test('摘要设置：旧版、损坏或读取失败都回退关闭，不读回复但照常通知', async () => {
  const cases = [
    [undefined, false],
    [{ enabled: true }, false],
    [{ ...SUMMARY, maxChars: '300' }, false],
    [SUMMARY, true],
  ];
  for (const [content, broken] of cases) {
    const { orca, worker, shared, reads } = await setup({ content });
    if (broken) {
      worker.stop();
      const { get } = orca.storage;
      orca.storage.get = async (key) => {
        if (key === 'content') throw new Error(PASSWORD);
        return get(key);
      };
      await createWorker(orca, { ...shared, fetch: async () => new Response() }).start();
    }
    const snapshot = await orca.request('notify.snapshot');
    assert.deepEqual(snapshot.content, DEFAULT_CONTENT);
    assert.deepEqual(snapshot.config, ALL_ON);
    assert.deepEqual(snapshot.policy, ALWAYS);
    assert.deepEqual(snapshot.style, DEFAULT_STYLE);
    assert.equal(snapshot.configured, true);
    assert.deepEqual(orca.stored.get('content'), content); // 不改写已存内容
    finish(orca);
    await flush();
    assert.equal(reads.length, 0);
    assert.equal((await orca.request('notify.snapshot')).last, '已发送（正常结束）');
  }
});

test('摘要设置独立保存，不影响其他设置，重启后保留', async () => {
  const { orca, worker, shared } = await setup();
  const before = await orca.request('notify.snapshot');
  const stored = structuredClone([...orca.stored]);
  const secret = orca.secret.get('target');

  const saved = await orca.request('notify.content', { content: SUMMARY });
  assert.equal(saved.ok, true);
  assert.deepEqual(saved.snapshot, { ...before, content: SUMMARY });
  assert.deepEqual(orca.posts.at(-1), ['notify.changed', saved.snapshot]);
  assert.deepEqual([...orca.stored].filter(([key]) => key !== 'content'), stored);
  assert.deepEqual(orca.stored.get('content'), SUMMARY);
  assert.equal(orca.secret.get('target'), secret);

  // 保存其他设置同样不影响摘要设置。
  await orca.request('notify.policy', { policy: SYSTEM });
  await orca.request('notify.style', { style: DEFAULT_STYLE });
  await orca.request('notify.configure', { config: ALL_ON });
  worker.stop();
  const again = createWorker(orca, shared);
  await again.start();
  assert.deepEqual((await orca.request('notify.snapshot')).content, SUMMARY);
  again.stop();
});

test('无效摘要设置或保存失败：返回错误，原设置和待发通知按约定处理', async () => {
  const { orca, clock } = await setup({ policy: ORCA, content: SUMMARY });
  finish(orca);
  const { showCode, ...partial } = SUMMARY;
  for (const params of [undefined, {}, { content: null }, { content: partial },
    { content: { ...SUMMARY, enabled: 'yes' } }, { content: { ...SUMMARY, mode: 'bad' } },
    { content: { ...SUMMARY, extra: 1 } }]) {
    const result = await orca.request('notify.content', params);
    assert.equal(result.ok, false);
    assert.equal(typeof result.error, 'string');
  }
  assert.equal(clock.pending.size, 1); // 校验失败不影响待发通知

  orca.storage.set = async () => { throw new Error(PASSWORD); };
  assert.deepEqual(await orca.request('notify.content', { content: DEFAULT_CONTENT }),
    { ok: false, error: '保存回复摘要设置失败' });
  assert.equal(clock.pending.size, 0);
  const snapshot = await orca.request('notify.snapshot');
  assert.deepEqual(snapshot.content, SUMMARY);
  assert.deepEqual(snapshot.config, ALL_ON);
});

test('保存摘要设置期间拒绝并发写入，期间停止则返回失败', async () => {
  const { orca, policy, worker } = await setup();
  const gate = deferred();
  orca.storage.set = () => gate.promise;
  const save = orca.handlers.get('notify.content');
  const saving = save({ content: SUMMARY });
  assert.deepEqual(await save({ content: SUMMARY }), { ok: false, error: '请稍后重试' });
  assert.equal((await policy(SYSTEM)).ok, false);
  worker.stop();
  gate.resolve();
  assert.equal((await saving).ok, false);
});

test('正常结束时读取一次回复，连同样式和摘要设置交给渲染', async () => {
  const rendered = [];
  const { orca, reads, cards } = await setup({
    content: SUMMARY,
    readReply: async () => REPLY,
    renderCard: (...args) => { rendered.push(args); return args[0]; },
  });
  finish(orca);
  await flush();
  assert.equal(reads.length, 1);
  assert.equal(reads[0].payload.receivedAt, T0 + 1000);
  assert.equal(reads[0].payload.sessionId, 's1');
  assert.equal(reads[0].payload.paneKey, 'p');
  assert.equal(cards()[0].replyText, REPLY);
  assert.deepEqual(rendered[0].slice(1), [TARGET, DEFAULT_STYLE, SUMMARY]);
});

test('任一条件不满足都不读取回复', async () => {
  const success = ev('done', 1, { outcome: 'success' });
  const cases = [
    [{ content: DEFAULT_CONTENT }, success, 1],
    [{ content: { ...SUMMARY, showSummary: false } }, success, 1],
    [{ policy: NEVER }, success, 0],
    [{ config: { ...ALL_ON, success: false } }, success, 0],
    [{ config: { ...ALL_ON, enabled: false } }, success, 0],
    [{}, ev('waiting', 1), 1],
    [{}, ev('done', 1, { outcome: 'failure' }), 1],
    [{}, ev('done', 1, { outcome: 'cancellation' }), 1],
    [{}, ev('done', 1), 1],
  ];
  for (const [options, event, sent] of cases) {
    const { orca, reads, cards } = await setup({
      content: SUMMARY, readReply: async () => REPLY, ...options,
    });
    orca.emit(ev('working', 0));
    orca.emit(event);
    await flush();
    assert.equal(reads.length, 0);
    assert.equal(cards().length, sent);
    assert.equal(cards().some((card) => 'replyText' in card), false);
  }
});

test('读取回复失败、为空或类型不对时，按无回复照常发送', async () => {
  const readers = [
    () => { throw new Error(REPLY); },
    async () => { throw new Error(REPLY); },
    async () => '',
    async () => ' \n ',
    async () => undefined,
    async () => ({ text: REPLY }),
  ];
  for (const readReply of readers) {
    const { orca, cards, last } = await setup({ content: SUMMARY, readReply });
    finish(orca);
    await flush();
    assert.equal(cards().length, 1);
    assert.equal('replyText' in cards()[0], false);
    assert.equal(await last(), '已发送（正常结束）');
  }
});

test('读取回复一直不返回时，超时中止并按无回复发送', async () => {
  const { orca, cards, reads, clock } = await setup({
    content: SUMMARY, readReply: () => new Promise(() => {}),
  });
  finish(orca);
  await flush();
  assert.equal(cards().length, 0);
  clock.advance(10_000);
  await flush();
  assert.equal(reads[0].signal.aborted, true);
  assert.equal(cards().length, 1);
  assert.equal('replyText' in cards()[0], false);
  assert.equal(clock.pending.size, 0);
});

test('延迟等待期间不读取回复，满足条件后只读一次，发送前重新确认', async () => {
  const gate = deferred();
  const { orca, cards, reads, sample, clock } = await setup({
    policy: ORCA, content: SUMMARY, readReply: () => gate.promise,
  });
  finish(orca);
  await sample(LIMIT - 1);
  assert.equal(reads.length, 0);
  await sample(LIMIT);
  assert.equal(reads.length, 1);

  clock.advance(3001); // 采样已陈旧
  gate.resolve(REPLY);
  await flush();
  assert.equal(cards().length, 0);
  await sample(LIMIT + 4000);
  assert.deepEqual(cards().map((card) => card.replyText), [REPLY]);
  assert.equal(reads.length, 1);
});

test('等待期间取消则完全不读取；读取期间取消或过时则中止且不发送', async () => {
  const actions = [
    ({ sample }) => sample(0, 2000),
    ({ orca }) => orca.emit(ev('working', 2)),
    ({ orca }) => orca.toggle(),
    ({ policy }) => policy(NEVER),
    ({ orca }) => orca.request('notify.content', { content: DEFAULT_CONTENT }),
    ({ worker }) => worker.stop(),
  ];
  for (const action of actions) {
    for (const reading of [false, true]) {
      const gate = deferred();
      const context = await setup({
        policy: ORCA, content: SUMMARY, readReply: () => gate.promise,
      });
      finish(context.orca);
      if (reading) await context.sample(LIMIT);
      await action(context);
      gate.resolve(REPLY);
      await context.sample(LIMIT + 5000);
      assert.equal(context.reads.length, reading ? 1 : 0);
      if (reading) assert.equal(context.reads[0].signal.aborted, true);
      assert.equal(context.requests.length, 0);
      context.worker.stop();
    }
  }
});

test('保存摘要设置会中止进行中的请求', async () => {
  const { orca, requests } = await setup({
    fetch: (url, { signal }) => new Promise((resolve, reject) => {
      signal.addEventListener('abort', () => reject(signal.reason));
    }),
  });
  finish(orca);
  await flush();
  assert.equal(requests[0].init.signal.aborted, false);
  assert.equal((await orca.request('notify.content', { content: SUMMARY })).ok, true);
  assert.equal(requests[0].init.signal.aborted, true);
});

test('多个会话的回复乱序返回也不会串', async () => {
  const gates = { s1: deferred(), s2: deferred() };
  const { orca, cards } = await setup({
    content: SUMMARY, readReply: ({ sessionId }) => gates[sessionId].promise,
  });
  for (const [sessionId, seconds] of [['s1', 1], ['s2', 2]]) {
    orca.emit(ev('working', 0, { sessionId }));
    orca.emit(ev('done', seconds, { outcome: 'success', sessionId }));
  }
  gates.s2.resolve('回复二');
  await flush();
  gates.s1.resolve('回复一');
  await flush();
  assert.deepEqual(cards().map(({ seconds, replyText }) => [seconds, replyText]),
    [[2, '回复二'], [1, '回复一']]);
});

test('回复只出现在发送内容中，不进入快照、消息、存储、日志和宿主调用', async (t) => {
  const logs = [];
  for (const method of ['log', 'info', 'warn', 'error', 'debug']) {
    t.mock.method(console, method, (...args) => logs.push(args));
  }
  const cases = [
    [{}, 1],
    [{ fetch: async () => { throw new Error(REPLY); } }, 1],
    [{ renderCard: ({ replyText }) => { throw new Error(replyText); } }, 0],
  ];
  for (const [deps, sent] of cases) {
    const { orca, reads, requests } = await setup({
      content: SUMMARY, readReply: async () => REPLY, ...deps,
    });
    finish(orca);
    await flush();
    assert.equal(reads.length, 1);
    assert.equal(requests.length, sent);
    for (const { init } of requests) assert.ok(init.body.includes(REPLY));
    const visible = JSON.stringify([
      await orca.request('notify.snapshot'), orca.posts, orca.calls,
      [...orca.stored], [...orca.secret], logs,
    ]);
    assert.equal(visible.includes(REPLY), false);
  }
});

test('五种回复示例离线渲染，不读真实回复、不联网、不保存', async () => {
  const { orca, reads, requests } = await setup();
  const stored = structuredClone([...orca.stored]);
  const show = async (replyExample, content = SUMMARY) => {
    const params = { kind: 'success', content, replyExample };
    const sampled = await orca.request('notify.sample', params);
    const preview = await orca.request('notify.preview', { ...params, preset: 'apprise' });
    assert.equal(sampled.ok, true, replyExample);
    assert.equal(preview.ok, true, replyExample);
    const card = JSON.parse(preview.body);
    assert.deepEqual([card.title, card.body], [sampled.title, sampled.body]);
    return `${sampled.title}\n${sampled.body}`;
  };
  const question = await show('question');
  const missing = await show('missing');
  assert.match(question, /定时批量作业/);
  assert.match(await show('completed'), /订单导出功能已完成/);
  assert.match(await show('replied'), /只影响新建的会话/);
  assert.match(missing, /本轮已结束/);
  assert.doesNotMatch(await show('sensitive'), /EXAMPLE_ONLY/);
  assert.equal(await show(undefined), question); // 默认 question
  // 关闭摘要时示例回复不起作用。
  assert.equal(await show('question', DEFAULT_CONTENT), await show('missing', DEFAULT_CONTENT));

  for (const params of [{ replyExample: 'bad' }, { replyExample: 'constructor' },
    { content: { enabled: true } }]) {
    for (const name of ['notify.sample', 'notify.preview']) {
      const result = await orca.request(name, { kind: 'success', preset: 'apprise', ...params });
      assert.equal(result.ok, false);
    }
  }
  assert.deepEqual([...orca.stored], stored);
  assert.equal(reads.length, 0);
  assert.equal(requests.length, 0);

  // 省略 content 时使用已保存的设置。
  await orca.request('notify.content', { content: SUMMARY });
  const { title, body } = await orca.request('notify.sample', { kind: 'success' });
  assert.equal(`${title}\n${body}`, question);
});

// ---- 静音 Bot Worker ----

test('Bot Worker 默认和升级后关闭，从不查询归属', async () => {
  for (const muteBotWorkers of [undefined, 'true', 1]) {
    const { orca, checks, kinds, last } = await setup({ muteBotWorkers });
    assert.equal((await orca.request('notify.snapshot')).muteBotWorkers, false);
    finish(orca);
    await flush();
    assert.equal(checks.length, 0);
    assert.deepEqual(kinds(), ['success']);
    assert.equal(await last(), '已发送（正常结束）');
  }
});

test('开启后静音 Worker 的全部结束类通知，不读标题和回复，记录中没有名称', async () => {
  for (const outcome of ['success', 'failure', 'cancellation', undefined]) {
    const { orca, checks, reads, requests, last, clock } = await setup({
      muteBotWorkers: true, content: SUMMARY, readBotWorker: async () => 'worker',
    });
    orca.emit(ev('working', 0));
    orca.emit(ev('done', 1, { outcome, title: '机密任务名' }));
    await flush();
    assert.equal(checks.length, 1);
    assert.equal(requests.length, 0);
    assert.equal(reads.length, 0);
    assert.deepEqual(lookups(orca), []);
    assert.match(await last(), /^未发送（.+）：已静音 Bot Worker$/);
    assert.equal(JSON.stringify(orca.posts).includes('机密任务名'), false);
    assert.equal(clock.pending.size, 0);
  }
});

test('需要处理、已关闭的分类、从不发送和静音期间都不查归属', async () => {
  const success = ev('done', 1, { outcome: 'success' });
  const cases = [
    [{}, ev('blocked', 1), 1],
    [{}, ev('waiting', 1), 1],
    [{ config: { ...ALL_ON, success: false } }, success, 0],
    [{ config: { ...ALL_ON, enabled: false } }, success, 0],
    [{ policy: NEVER }, success, 0],
  ];
  for (const [options, event, sent] of cases) {
    const { orca, checks, requests } = await setup({
      muteBotWorkers: true, readBotWorker: async () => 'worker', ...options,
    });
    orca.emit(ev('working', 0));
    orca.emit(event);
    await flush();
    assert.equal(checks.length, 0);
    assert.equal(requests.length, sent);
  }
  const { send, orca, checks, worker } = await quick({ muteBotWorkers: true });
  await send('mute 1h');
  finish(orca);
  await flush();
  assert.equal(checks.length, 0);
  worker.stop();
});

test('归属无法确认、查询出错或超时都照常发送，并说明原因', async () => {
  const readers = [
    async () => 'unknown', async () => undefined, async () => { throw new Error('机密'); },
    () => { throw new Error('机密'); }, () => new Promise(() => {}),
  ];
  for (const readBotWorker of readers) {
    const { orca, checks, kinds, last, clock } = await setup({ muteBotWorkers: true, readBotWorker });
    finish(orca);
    await flush();
    clock.advance(10_000);
    await flush();
    assert.deepEqual(kinds(), ['success']);
    assert.equal(await last(), '已发送（正常结束）：未能确认是否为 Bot Worker');
    assert.equal(checks.length, 1);
    assert.equal(clock.pending.size, 0);
  }
});

test('计时策略在事件发生时就查归属，其他会话照常等待后发送', async () => {
  const { orca, checks, kinds, cards, sample, clock } = await setup({
    policy: ORCA, muteBotWorkers: true,
    readBotWorker: async ({ paneKey }) => (paneKey === 'worker' ? 'worker' : 'other'),
  });
  for (const paneKey of ['worker', 'core']) {
    orca.emit(ev('working', 0, { paneKey }));
    orca.emit(ev('done', paneKey === 'core' ? 2 : 1, { outcome: 'success', paneKey }));
  }
  await flush();
  assert.equal(checks.length, 2);
  assert.equal(clock.pending.size, 1);
  await sample(LIMIT);
  assert.deepEqual(kinds(), ['success']);
  assert.equal(cards()[0].seconds, 2);
});

test('查询归属期间核心 Bot 开始下一轮，直接发送时每轮回复都保留', async () => {
  const gates = [deferred(), deferred()];
  let count = 0;
  const { orca, cards } = await setup({
    muteBotWorkers: true, readBotWorker: () => gates[count++].promise,
  });
  finish(orca);
  await flush();
  orca.emit(ev('working', 2));
  orca.emit(ev('done', 5, { outcome: 'success' }));
  for (const gate of gates) gate.resolve('other');
  await flush();
  assert.deepEqual(cards().map((card) => card.seconds), [1, 3]);
});

test('查询归属期间 superseded、补充结果、改设置、静音或停止，不误发也不重复', async () => {
  const cases = [
    [({ orca }) => orca.emit(ev('done', 2, { outcome: 'superseded', started: 1 })), []],
    [({ orca }) => orca.emit(ev('done', 2, { outcome: 'success', started: 1 })), ['success']],
    [({ orca }) => orca.toggle(), []],
    [({ policy }) => policy(NEVER), []],
    [({ orca }) => orca.request('notify.workers', { mute: false }), []],
    [({ send }) => send('mute 1h'), []],
    [({ worker }) => worker.stop(), []],
  ];
  for (const [action, expected] of cases) {
    const gate = deferred();
    const context = await quick({ muteBotWorkers: true, readBotWorker: () => gate.promise });
    context.orca.emit(ev('working', 0));
    context.orca.emit(ev('done', 1));
    await flush();
    await action(context);
    assert.equal(context.checks[0].signal.aborted, true);
    gate.resolve('other');
    await flush();
    assert.deepEqual(context.kinds(), expected);
    context.worker.stop();
  }
});

test('Bot Worker 设置独立保存，重启后保留；无效或保存失败时不变', async () => {
  const { orca, worker, shared } = await setup();
  const before = await orca.request('notify.snapshot');
  const save = (mute) => orca.request('notify.workers', { mute });
  for (const value of [undefined, 'yes', 1]) assert.equal((await save(value)).ok, false);
  const saved = await save(true);
  assert.deepEqual(saved, { ok: true, snapshot: { ...before, muteBotWorkers: true } });
  assert.deepEqual(orca.posts.at(-1), ['notify.changed', saved.snapshot]);
  assert.deepEqual(orca.stored.get('config'), ALL_ON);

  const { set } = orca.storage;
  orca.storage.set = async () => { throw new Error(PASSWORD); };
  assert.deepEqual(await save(false), { ok: false, error: '保存 Bot Worker 设置失败' });
  orca.storage.set = set;
  worker.stop();

  const again = createWorker(orca, shared);
  await again.start();
  assert.equal((await orca.request('notify.snapshot')).muteBotWorkers, true);
  again.stop();

  const { get } = orca.storage;
  orca.storage.get = async (key) => {
    if (key === 'muteBotWorkers') throw new Error(PASSWORD);
    return get(key);
  };
  const broken = createWorker(orca, shared);
  await broken.start();
  const snapshot = await orca.request('notify.snapshot');
  assert.equal(snapshot.muteBotWorkers, false);
  assert.match(snapshot.last, /Bot Worker 设置读取失败/);
  broken.stop();
});

// ---- Bot 专属：核心回复与需要处理 ----

const ENDINGS = {
  attention: () => ev('waiting', 1),
  success: () => ev('done', 1, { outcome: 'success' }),
  failure: () => ev('done', 1, { outcome: 'failure' }),
  cancelled: () => ev('done', 1, { outcome: 'cancellation' }),
  neutral: () => ev('done', 1),
};

test('三项 Bot 静音各自只作用于对应的类型和归属，只查询相关事件', async () => {
  const cases = [
    ['muteBotReplies', ['success'], { core: ['success'], worker: [] }],
    ['muteBotWorkers', ['success', 'failure', 'cancelled', 'neutral'],
      { core: [], worker: ['success', 'failure', 'cancelled', 'neutral'] }],
    ['muteBotAttention', ['attention'], { core: ['attention'], worker: ['attention'] }],
  ];
  for (const [key, queried, muted] of cases) {
    for (const verdict of ['core', 'worker', 'other', 'unknown']) {
      for (const [kind, ending] of Object.entries(ENDINGS)) {
        const name = `${key} ${verdict} ${kind}`;
        const { orca, checks, kinds, last, worker } = await setup({
          [key]: true, readBotWorker: async () => verdict,
        });
        orca.emit(ev('working', 0));
        orca.emit(ending());
        await flush();
        assert.equal(checks.length, queried.includes(kind) ? 1 : 0, name);
        const silent = muted[verdict]?.includes(kind) ?? false;
        assert.deepEqual(kinds(), silent ? [] : [kind], name);
        assert.match(await last(), silent ? /^未发送（.+）：已静音/ : /^已发送/, name);
        worker.stop();
      }
    }
  }
});

test('Bot 静音全部关闭时，任何事件都不查询归属', async () => {
  for (const [kind, ending] of Object.entries(ENDINGS)) {
    const { orca, checks, kinds } = await setup({ readBotWorker: async () => 'core' });
    orca.emit(ev('working', 0));
    orca.emit(ending());
    await flush();
    assert.equal(checks.length, 0);
    assert.deepEqual(kinds(), [kind]);
  }
});

test('全局类型、总开关、策略和临时静音优先，此时不查询也不发送', async () => {
  const muted = { muteBotReplies: true, muteBotAttention: true, readBotWorker: async () => 'other' };
  for (const kind of ['success', 'attention']) {
    for (const options of [
      { config: { ...ALL_ON, [kind]: false } }, { config: { ...ALL_ON, enabled: false } }, { policy: NEVER },
    ]) {
      const { orca, checks, requests } = await setup({ ...muted, ...options });
      orca.emit(ev('working', 0));
      orca.emit(ENDINGS[kind]());
      await flush();
      assert.equal(checks.length, 0);
      assert.equal(requests.length, 0);
    }
    const { send, orca, checks, requests, worker } = await quick(muted);
    await send('mute 1h');
    orca.emit(ev('working', 0));
    orca.emit(ENDINGS[kind]());
    await flush();
    assert.equal(checks.length, 0);
    assert.equal(requests.length, 0);
    worker.stop();
  }
});

test('需要处理的归属查询出错、超时或结果异常时照常提醒，不泄露底层错误', async () => {
  const readers = [
    async () => 'unknown', async () => undefined, async () => 'behind',
    async () => { throw new Error('机密'); }, () => new Promise(() => {}),
  ];
  for (const readBotWorker of readers) {
    const { orca, kinds, last, clock } = await setup({ muteBotAttention: true, readBotWorker });
    orca.emit(ev('working', 0));
    orca.emit(ev('blocked', 1));
    await flush();
    clock.advance(10_000);
    await flush();
    assert.deepEqual(kinds(), ['attention']);
    assert.equal(await last(), '已发送（需要处理）：未能确认是否为 Bot 会话');
    assert.equal(JSON.stringify(orca.posts).includes('机密'), false);
    assert.equal(clock.pending.size, 0);
  }
});

test('静音 Bot 需要处理时不读标题和问题，之后的结束通知照常', async () => {
  const prompts = [];
  const { orca, kinds, checks } = await setup({
    muteBotAttention: true, content: SUMMARY, readBotWorker: async () => 'core',
    readPrompt: async (payload) => { prompts.push(payload); return null; },
  });
  orca.emit(ev('working', 0));
  orca.emit(ev('waiting', 1));
  await flush();
  assert.deepEqual([kinds(), prompts, lookups(orca)], [[], [], []]);
  orca.emit(ev('working', 2));
  orca.emit(ev('done', 3, { outcome: 'success' }));
  await flush();
  assert.deepEqual(kinds(), ['success']);
  assert.equal(checks.length, 1);
});

test('查询需要处理的归属期间，任务恢复、改设置或停止都会取消，再次等待会重新判断', async () => {
  const actions = [
    ({ orca }) => orca.emit(ev('working', 2)),
    ({ orca }) => orca.request('notify.bot', { key: 'muteBotAttention', mute: false }),
    ({ policy }) => policy(NEVER),
    ({ worker }) => worker.stop(),
  ];
  for (const action of actions) {
    const gate = deferred();
    const context = await setup({ muteBotAttention: true, readBotWorker: () => gate.promise });
    context.orca.emit(ev('working', 0));
    context.orca.emit(ev('waiting', 1));
    await flush();
    await action(context);
    assert.equal(context.checks[0].signal.aborted, true);
    gate.resolve('other');
    await flush();
    assert.deepEqual(context.kinds(), []);
    if (action === actions[0]) {
      context.orca.emit(ev('waiting', 3));
      await flush();
      assert.deepEqual(context.kinds(), ['attention']);
      assert.equal(context.checks.length, 2);
    }
    context.worker.stop();
  }
});

test('计时策略下，需要处理在事件发生时查归属，独立会话等待后只发一次', async () => {
  const { orca, checks, kinds, sample, clock } = await setup({
    policy: ORCA, muteBotAttention: true,
    readBotWorker: async ({ paneKey }) => (paneKey === 'core' ? 'core' : 'other'),
  });
  for (const paneKey of ['core', 'plain']) {
    orca.emit(ev('working', 0, { paneKey }));
    orca.emit(ev('waiting', 1, { paneKey }));
  }
  await flush();
  assert.equal(checks.length, 2);
  assert.equal(clock.pending.size, 1);
  await sample(LIMIT);
  await sample(LIMIT + 1000);
  assert.deepEqual(kinds(), ['attention']);
  assert.equal(checks.length, 2);
});

test('Bot 专属设置分别保存并在重启后保留，失败时回到原值，不影响 Worker 静音', async () => {
  const { orca, worker, shared } = await setup({ muteBotWorkers: true });
  const before = await orca.request('notify.snapshot');
  assert.deepEqual([before.muteBotWorkers, before.muteBotReplies, before.muteBotAttention], [true, false, false]);
  const save = (key, mute) => orca.request('notify.bot', { key, mute });
  for (const params of [undefined, {}, { key: 'config', mute: true }, { key: 'muteBotWorkers', mute: false },
    { key: 'muteBotReplies' }, { key: 'muteBotAttention', mute: 'yes' }]) {
    assert.deepEqual(await orca.request('notify.bot', params), { ok: false, error: 'Bot 通知设置无效' });
  }
  assert.deepEqual(await orca.request('notify.snapshot'), before);

  const saved = await save('muteBotReplies', true);
  assert.deepEqual(saved, { ok: true, snapshot: { ...before, muteBotReplies: true } });
  assert.deepEqual(orca.posts.at(-1), ['notify.changed', saved.snapshot]);
  assert.deepEqual(orca.stored.get('config'), ALL_ON);

  const { set, get } = orca.storage;
  orca.storage.set = async () => { throw new Error(PASSWORD); };
  assert.deepEqual(await save('muteBotAttention', true), { ok: false, error: '保存 Bot 通知设置失败' });
  assert.deepEqual(await orca.request('notify.snapshot'), saved.snapshot);

  const gate = deferred();
  orca.storage.set = () => gate.promise;
  const saving = orca.handlers.get('notify.bot')({ key: 'muteBotAttention', mute: true });
  assert.deepEqual(await save('muteBotReplies', false), { ok: false, error: '请稍后重试' });
  assert.equal((await orca.request('notify.snapshot')).muteBotAttention, false); // 写入完成前不生效
  gate.resolve();
  assert.equal((await saving).ok, true);
  orca.storage.set = set;
  await save('muteBotAttention', true);
  worker.stop();

  const again = createWorker(orca, shared);
  await again.start();
  const restored = await orca.request('notify.snapshot');
  assert.deepEqual([restored.muteBotWorkers, restored.muteBotReplies, restored.muteBotAttention],
    [true, true, true]);
  again.stop();

  // 单项读取失败时只有该项回到跟随全局。
  orca.storage.get = async (key) => {
    if (key === 'muteBotAttention') throw new Error(PASSWORD);
    return get(key);
  };
  const broken = createWorker(orca, shared);
  await broken.start();
  const partial = await orca.request('notify.snapshot');
  assert.deepEqual([partial.muteBotWorkers, partial.muteBotReplies, partial.muteBotAttention],
    [true, true, false]);
  assert.match(partial.last, /^Bot 通知设置读取失败/);
  broken.stop();
});

test('首次开启 Bot 静音时按请求返回一次提示标志，失败可重试，全部关闭并重启后不重复', async () => {
  const { orca, worker, shared } = await setup();
  const before = await orca.request('notify.snapshot');
  const enable = { key: 'muteBotReplies', mute: true, firstTip: true };

  const { set } = orca.storage;
  orca.storage.set = async () => { throw new Error(PASSWORD); };
  assert.deepEqual(await orca.request('notify.bot', enable), { ok: false, error: '保存 Bot 通知设置失败' });
  orca.storage.set = set;

  const first = await orca.request('notify.bot', enable);
  assert.deepEqual(first, { ok: true, firstTip: true, snapshot: { ...before, muteBotReplies: true } });
  assert.deepEqual(orca.posts.at(-1), ['notify.changed', first.snapshot]);
  const other = await orca.request('notify.workers', { mute: true, firstTip: true });
  assert.deepEqual(Object.keys(other), ['ok', 'snapshot']);

  await orca.request('notify.bot', { key: 'muteBotReplies', mute: false });
  await orca.request('notify.workers', { mute: false });
  assert.deepEqual([...orca.stored.keys()].filter((key) => /bot|tip/i.test(key)).sort(),
    ['muteBotReplies', 'muteBotWorkers']); // 不新增存储字段
  worker.stop();

  const again = createWorker(orca, shared);
  await again.start();
  assert.deepEqual(await orca.request('notify.snapshot').then(({ muteBotReplies, muteBotWorkers }) => (
    [muteBotReplies, muteBotWorkers])), [false, false]);
  assert.deepEqual(Object.keys(await orca.request('notify.bot', enable)), ['ok', 'snapshot']);
  again.stop();
});

test('首次提示标志：已保存过的布尔值、旧接口调用和读取失败都不再提示，无效值不算已配置', async () => {
  const keys = ['muteBotWorkers', 'muteBotReplies', 'muteBotAttention'];
  const cases = [
    [undefined, true], ['true', true], [1, true], [null, true], [true, undefined], [false, undefined],
  ];
  for (const key of keys) {
    for (const [value, expected] of cases) {
      const { orca, worker, shared } = await setup();
      worker.stop();
      if (value !== undefined) orca.stored.set(key, value);
      const again = createWorker(orca, shared);
      await again.start();
      const result = await orca.request('notify.workers', { mute: true, firstTip: true });
      assert.equal(result.ok, true);
      assert.equal(result.firstTip, expected, `${key} ${value}`);
      again.stop();
    }
  }

  // 旧面板不请求标志，返回结构不变，但保存成功后同样算已配置。
  const old = await setup();
  assert.deepEqual(Object.keys(await old.orca.request('notify.workers', { mute: true })), ['ok', 'snapshot']);
  assert.equal((await old.orca.request('notify.bot',
    { key: 'muteBotReplies', mute: true, firstTip: true })).firstTip, undefined);
  old.worker.stop();

  // 读取失败时无法确认是否保存过，不冒重复提示的风险。
  const { orca, worker, shared } = await setup();
  worker.stop();
  const { get } = orca.storage;
  orca.storage.get = async (key) => {
    if (key === 'muteBotAttention') throw new Error(PASSWORD);
    return get(key);
  };
  const broken = createWorker(orca, shared);
  await broken.start();
  const result = await orca.request('notify.workers', { mute: true, firstTip: true });
  assert.deepEqual([result.ok, result.firstTip], [true, undefined]);
  broken.stop();
});

// ---- 测试通知与路由标签 ----

const targetId = async (orca) => (await orca.request('notify.snapshot')).target.id;
const sendTest = async (orca) => orca.request('notify.test', { id: await targetId(orca) });
/** 直到被中止才 reject 的 fetch。 */
const hang = (url, { signal }) => new Promise((resolve, reject) => {
  signal.addEventListener('abort', () => reject(signal.reason), { once: true });
});

test('测试通知用已保存的设置发一次模拟内容，不读会话，不改设置和最近记录', async () => {
  const style = { ...DEFAULT_STYLE, device: '公司', keyword: '提醒' };
  const { orca, worker, requests, reads, checks, cards } = await setup({
    content: SUMMARY, style, readReply: async () => REPLY, muteBotWorkers: true,
  });
  const before = await orca.request('notify.snapshot');
  const stored = structuredClone([...orca.stored]);
  const secret = orca.secret.get('target');
  const counts = [orca.calls.length, orca.posts.length];

  assert.deepEqual(await sendTest(orca), { ok: true });
  assert.equal(requests.length, 1);
  const [{ url, init }] = requests;
  assert.equal(url, ENDPOINT);
  assert.equal(init.method, 'POST');
  assert.equal(init.redirect, 'error');
  assert.equal(new Headers(init.headers).get('authorization'), `Basic ${BASE64}`);
  const [card] = cards();
  assert.deepEqual(Object.keys(card), ['title', 'body', 'type', 'tag', 'format']);
  assert.ok(card.title.startsWith('【模拟测试】【公司】'));
  assert.ok(card.body.startsWith('【模拟测试】'));
  assert.match(card.body, /订单导出功能已完成[\s\S]* · 提醒$/);
  assert.equal(card.tag, 'mobile');

  assert.deepEqual([reads.length, checks.length], [0, 0]);
  assert.deepEqual([orca.calls.length, orca.posts.length], counts);
  assert.deepEqual(await orca.request('notify.snapshot'), before);
  assert.deepEqual([...orca.stored], stored);
  assert.equal(orca.secret.get('target'), secret);
  worker.stop();
});

test('总开关、类型、策略和静音都不阻止手动测试，也不会因此改变', async () => {
  const off = Object.fromEntries(Object.keys(ALL_ON).map((key) => [key, false]));
  const { orca, send, requests, worker } = await quick({ config: off, policy: NEVER });
  await send('mute 1h');
  assert.deepEqual(await sendTest(orca), { ok: true });
  assert.equal(requests.length, 1);
  const { config, policy, control } = await orca.request('notify.snapshot');
  assert.deepEqual([config, policy, control.muteUntil], [off, NEVER, T0 + 3_600_000]);
  worker.stop();
});

test('飞书和自定义模板的测试保留原结构，机器字段不变，文字变量带模拟标记', async () => {
  const url = 'https://api.example.test/inbox';
  const feishu = await setup({ target: normalizeTarget({ preset: 'feishu', url }) });
  assert.equal((await sendTest(feishu.orca)).ok, true);
  const { msg_type: type, card } = feishu.cards()[0];
  assert.equal(type, 'interactive');
  assert.ok(card.header.title.content.startsWith('【模拟测试】'));
  assert.ok(card.elements[0].text.content.startsWith('【模拟测试】'));

  const template = '{"who":"{{workspace}}","state":"{{status}}","event":"{{event}}","type":"{{type}}",'
    + '"color":"{{color}}","code":"{{code}}","sec":{{duration}},"from":"{{device}}","fixed":[1,null]}';
  const custom = await setup({
    target: normalizeTarget({ preset: 'custom', url, template }), style: { ...DEFAULT_STYLE, device: '公司' },
  });
  assert.equal((await sendTest(custom.orca)).ok, true);
  assert.deepEqual(custom.cards(), [{
    who: '【模拟测试】Demo', state: '【模拟测试】正常结束', event: 'completed', type: 'info',
    color: 'blue', code: '7A3F', sec: 55, from: '公司', fixed: [1, null],
  }]);
});

test('测试失败区分认证、HTTP 和网络，不重试，不泄露底层错误', async () => {
  for (const [fetch, expected] of [
    [async () => new Response(PASSWORD, { status: 401 }), /^认证失败（HTTP 401），请检查请求头$/],
    [async () => new Response(PASSWORD, { status: 503 }), /^服务返回 HTTP 503，/],
    [async () => { throw new Error(`${PASSWORD} ${BASE64} ${ENDPOINT}`); }, /^网络请求失败，.*重定向/],
  ]) {
    const { orca, requests, last } = await setup({ fetch });
    const result = await sendTest(orca);
    assert.equal(result.ok, false);
    assert.match(result.error, expected);
    assert.equal(requests.length, 1);
    assert.equal(await last(), '暂无记录');
    const visible = JSON.stringify([result, orca.posts, [...orca.stored]]);
    for (const part of [PASSWORD, BASE64, 'path-hidden', 'private-test']) assert.equal(visible.includes(part), false);
  }
});

test('测试超时会中止请求，提示服务可能已收到', async (t) => {
  const { orca, requests } = await setup({ fetch: hang });
  const id = await targetId(orca);
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const pending = orca.request('notify.test', { id });
  t.mock.timers.tick(35_000);
  assert.match((await pending).error, /^请求超时，服务可能已收到/);
  assert.equal(requests.length, 1);
  assert.equal(requests[0].init.signal.aborted, true);
});

test('同时只允许一条测试，完成后可以再次发送', async () => {
  const gate = deferred();
  const { orca, requests } = await setup({ fetch: () => gate.promise });
  const first = sendTest(orca);
  await flush();
  assert.match((await sendTest(orca)).error, /仍在发送/);
  assert.equal(requests.length, 1);
  gate.resolve(new Response(null, { status: 204 }));
  assert.equal((await first).ok, true);
  await flush();
  assert.equal((await sendTest(orca)).ok, true);
  assert.equal(requests.length, 2);
});

test('更换或清除目标、停止插件会立即取消测试；其他设置不会', async () => {
  const other = { ...INPUT, url: 'https://new.example.test/inbox' };
  for (const [action, cancelled] of [
    [({ orca }) => orca.request('notify.configure', { config: ALL_ON, target: other }), true],
    [({ orca }) => orca.request('notify.configure', { config: ALL_ON, clear: true }), true],
    [({ worker }) => worker.stop(), true],
    [({ orca }) => orca.toggle(), false],
    [({ orca }) => orca.request('notify.style', { style: DEFAULT_STYLE }), false],
  ]) {
    const context = await setup({ fetch: hang });
    const pending = sendTest(context.orca);
    await flush();
    const { signal } = context.requests[0].init;
    const done = action(context);
    assert.equal(signal.aborted, cancelled); // 不等写入完成
    await done;
    if (!cancelled) context.worker.stop();
    assert.match((await pending).error, /^测试已取消/);
    assert.deepEqual(context.requests.map(({ url }) => url), [ENDPOINT]);
  }
});

test('未配置、目标已更换、缺少标识或正在保存时不发送测试', async () => {
  const empty = await setup({ target: null });
  assert.match((await sendTest(empty.orca)).error, /请先保存消息服务/);
  assert.equal(empty.requests.length, 0);

  const { orca, requests } = await setup();
  const old = await targetId(orca);
  // 主机相同、路径不同也算更换。
  await orca.request('notify.configure', { config: ALL_ON, target: { ...INPUT, url: 'https://notify.example.test/other' } });
  assert.notEqual(await targetId(orca), old);
  for (const params of [{ id: old }, {}, undefined, { id: '' }]) {
    assert.match((await orca.request('notify.test', params)).error, /消息服务已更改/);
  }

  const id = await targetId(orca);
  const gate = deferred();
  orca.storage.set = () => gate.promise;
  const saving = orca.request('notify.configure', { config: ALL_ON, target: INPUT });
  assert.match((await orca.request('notify.test', { id })).error, /正在更新/);
  gate.resolve();
  await saving;
  assert.equal(requests.length, 0);
});

test('路由标签：旧配置沿用 mobile，可改可清空，预览、测试与实际发送一致，重启后保留', async () => {
  const { orca, worker, shared, cards } = await setup({ renderCard: undefined });
  assert.equal(Object.hasOwn(JSON.parse(orca.secret.get('target')), 'tag'), false);
  let second = 0;
  const tags = async (params) => {
    const preview = await orca.request('notify.preview', { kind: 'success', preset: 'apprise', ...params });
    await sendTest(orca);
    // 每次都是新一轮，避免被当作重复通知。
    orca.emit(ev('working', second));
    orca.emit(ev('done', second + 1, { outcome: 'success' }));
    second += 2;
    await flush();
    return [JSON.parse(preview.body), ...cards().splice(-2)].map((card) => card.tag);
  };
  assert.deepEqual(await tags(), ['mobile', 'mobile', 'mobile']);

  for (const tag of ['ops, 家里', '']) {
    const saved = await orca.request('notify.configure', { config: ALL_ON, target: { preset: 'apprise', tag } });
    assert.equal(saved.target.tag, tag);
    assert.equal(JSON.stringify([...orca.stored]).includes('ops'), false);
    await orca.toggle();
    const expected = tag || undefined;
    assert.deepEqual(await tags({ tag }), [expected, expected, expected]);
    assert.deepEqual(await tags(), [expected, expected, expected]); // 旧面板预览不带 tag
  }
  // 旧面板只改请求头时不带 tag，保留已保存的空值。
  const kept = await orca.request('notify.configure', { config: ALL_ON, target: { preset: 'apprise', headers: '{}' } });
  assert.equal(kept.target.tag, '');

  const before = orca.secret.get('target');
  for (const tag of ['a/b', ',', 'x\ny', 1, null, 'x'.repeat(101)]) {
    await assert.rejects(orca.request('notify.configure', { config: ALL_ON, target: { preset: 'apprise', tag } }), /路由标签限/);
    assert.equal((await orca.request('notify.preview', { kind: 'success', preset: 'apprise', tag })).ok, false);
  }
  assert.equal(orca.secret.get('target'), before);

  worker.stop();
  const again = createWorker(orca, shared);
  await again.start();
  const { target, configured } = await orca.request('notify.snapshot');
  assert.deepEqual([configured, target.tag], [true, '']);
  again.stop();
});

test('等待后发送失败也只发一次，不自动重发', async () => {
  const { orca, requests, sample, last } = await setup({
    policy: ORCA, fetch: async () => new Response('', { status: 500 }),
  });
  finish(orca);
  await sample(LIMIT);
  await sample(LIMIT + 1000);
  assert.equal(requests.length, 1);
  assert.match(await last(), /^发送失败.*HTTP 500/);
});
