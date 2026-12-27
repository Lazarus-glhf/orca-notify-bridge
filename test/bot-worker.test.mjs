import assert from 'node:assert/strict';
import { test } from 'node:test';

import { createBotWorkerLookup } from '../src/bot-worker.mjs';
import { renderCard } from '../src/card.mjs';
import { DEFAULT_CONTENT } from '../src/content.mjs';
import { normalizeTarget } from '../src/transport.mjs';
import { createWorker } from '../src/worker.mjs';

const AT = 1_800_000_000_123;
const STARTED = AT - 7;
const SECRET = '机密提示词-7788';
const HOME = 'folder:home';
const TASK = 'repo-1::C:\\work\\task';
const PLAIN = 'repo-2::C:\\work\\plain';

const flush = () => new Promise((resolve) => { setImmediate(resolve); });
const signal = () => new AbortController().signal;

/** 结束事件；paneKey 默认就是工作区里的 worker。 */
const event = (workspaceId, paneKey = 'worker', change = {}) => ({
  workspaceId, paneKey, receivedAt: AT, state: 'done', sessionId: 'provider-1',
  mainAgent: { state: 'done', outcome: 'success', stateStartedAt: STARTED }, ...change,
});

const agent = (paneKey = 'worker', parentPaneKey = null, change = {}) => ({
  paneKey, parentPaneKey, state: 'done', stateStartedAt: STARTED, updatedAt: AT,
  mainAgent: { state: 'done', outcome: 'success', stateStartedAt: STARTED },
  agentType: 'claude', prompt: SECRET, lastAssistantMessage: SECRET, toolInput: SECRET, ...change,
});

const workspace = (worktreeId, agents, change = {}) => ({
  worktreeId, hostId: 'local', displayName: SECRET, agents, ...change,
});
const home = (agents, change) => workspace(HOME, agents, { bot: '小助手', botHome: true, ...change });
const below = (agents, change) => workspace(TASK, agents, { bot: '小助手', ...change });
const plain = (agents, change) => workspace(PLAIN, agents, change);

const output = (worktrees, change = {}) => JSON.stringify({ ok: true, result: {
  worktrees, totalCount: worktrees.length, truncated: false,
  hostScope: { hostIds: ['local'], omittedHostIds: [] }, ...change,
} });

/** respond(次数) 返回标准输出，undefined 表示命令一直不结束。 */
function setup(respond, overrides = {}) {
  const calls = [];
  const lookup = createBotWorkerLookup({
    platform: 'win32', electron: true, bun: false,
    execPath: 'C:\\Apps\\Orca\\Orca.exe', resourcesPath: 'C:\\Apps\\Orca\\resources',
    env: { SystemRoot: 'C:\\Windows', NODE_OPTIONS: '--require x' },
    lstat: async () => ({ isFile: () => true }),
    execFile: (file, args, options, callback) => {
      const call = { file, args, options, finish: (stdout) => callback(null, stdout, '') };
      calls.push(call);
      const stdout = respond(calls.length);
      if (stdout !== undefined) queueMicrotask(() => call.finish(stdout));
    },
    ...overrides,
  });
  return { calls, lookup };
}

async function verdict(worktrees, payload, change) {
  const { lookup } = setup(() => output(worktrees, change));
  return lookup(payload, signal());
}

test('命令固定，只运行随附 CLI，不使用 shell', async () => {
  const { calls, lookup } = setup(() => output([below([agent()])]));
  assert.equal(await lookup(event(TASK), signal()), 'worker');
  assert.equal(calls.length, 1);
  const [{ file, args, options }] = calls;
  assert.equal(file, 'C:\\Apps\\Orca\\resources\\bin\\orca.exe');
  assert.deepEqual(args, ['worktree', 'ps', '--limit', '2000', '--json']);
  assert.equal(options.shell, false);
  assert.equal(options.timeout, 5000);
  assert.deepEqual(options.env, { SystemRoot: 'C:\\Windows' });
});

test('按归属区分 Worker、核心 Bot、独立会话和独立编排', async () => {
  const core = agent('core');
  const child = agent('worker', 'core');
  const cases = [
    ['Bot 名下工作区', [below([agent()])], TASK, 'worker'],
    ['同 Home Worker', [home([core, child])], HOME, 'worker'],
    ['同 Home，父窗格已关闭', [home([child])], HOME, 'worker'],
    ['Home 或 Side Chat', [home([agent()])], HOME, 'core'],
    ['无 Bot 工作区，父在 Home', [home([core]), plain([child])], PLAIN, 'worker'],
    ['无 Bot 工作区，父在 Bot 名下工作区', [below([core]), plain([child])], PLAIN, 'worker'],
    ['独立 Chat 或终端', [home([core]), plain([agent()])], PLAIN, 'other'],
    ['独立编排', [plain([core, child])], PLAIN, 'other'],
    ['独立编排向 Home 派发', [plain([core]), home([child])], HOME, 'other'],
    ['无 Bot 工作区，父窗格找不到', [plain([child])], PLAIN, 'unknown'],
    ['父窗格不唯一', [home([core]), below([core]), plain([child])], PLAIN, 'unknown'],
  ];
  for (const [name, worktrees, id, expected] of cases) {
    assert.equal(await verdict(worktrees, event(id)), expected, name);
  }
});

test('父子自指或循环不当作 Worker', async () => {
  assert.equal(await verdict([home([agent('worker', 'worker')])], event(HOME)), 'unknown');
  assert.equal(await verdict([plain([agent('worker', 'worker')])], event(PLAIN)), 'unknown');
  const loop = [home([agent('core', 'middle'), agent('middle', 'worker'), agent('worker', 'core')])];
  assert.equal(await verdict(loop, event(HOME)), 'unknown');
  assert.equal(await verdict([below([agent('worker', 'worker')])], event(TASK)), 'unknown');
  // 循环只在上游，不经过自己。
  const upstream = home([agent('p', 'q'), agent('q', 'p')]);
  assert.equal(await verdict([plain([agent('worker', 'p')]), upstream], event(PLAIN)), 'unknown');
  assert.equal(await verdict([below([agent('worker', 'p')]), upstream], event(TASK)), 'unknown');
});

test('父窗格链有深度上限，父窗格已关闭时仍按所在工作区判断', async () => {
  const chain = (depth) => [below([agent('worker', 'p1')]), home(
    Array.from({ length: depth }, (_, i) => agent(`p${i + 1}`, i + 1 < depth ? `p${i + 2}` : null)),
  )];
  assert.equal(await verdict(chain(32), event(TASK)), 'worker');
  assert.equal(await verdict(chain(33), event(TASK)), 'unknown');
  assert.equal(await verdict([below([agent('worker', 'closed')])], event(TASK)), 'worker');
});

test('主机：同 ID 多处出现、父在其他主机、未覆盖或字段矛盾都不采信', async () => {
  const remote = { hostId: 'ssh:box' };
  const both = { hostScope: { hostIds: ['local', 'ssh:box'], omittedHostIds: [] } };
  const core = agent('core');
  const child = agent('worker', 'core');
  const cases = [
    ['同 ID 两台主机', [below([agent()]), below([], remote)], TASK, both, 'unknown'],
    ['同窗格两处', [below([agent()]), plain([agent()])], TASK, {}, 'unknown'],
    ['父在其他主机', [home([core], remote), plain([child])], PLAIN, both, 'unknown'],
    ['Home 的父在其他主机', [plain([core], remote), home([child])], HOME, both, 'unknown'],
    ['同一远程主机', [home([core], remote), plain([child], remote)], PLAIN, both, 'worker'],
    ['主机不在范围内', [below([agent()], remote)], TASK, {}, 'unknown'],
    ['主机被省略', [below([agent()])], TASK,
      { hostScope: { hostIds: ['local'], omittedHostIds: ['local'] } }, 'unknown'],
    ['其他主机被省略', [below([agent()])], TASK,
      { hostScope: { hostIds: ['local'], omittedHostIds: ['ssh:off'] } }, 'worker'],
    ['主机字段矛盾', [below([agent()], { identity: { executionHostId: 'ssh:box' } })], TASK, both, 'unknown'],
    ...['bad', 'ssh:', 'runtime: ', 'LOCAL'].map((hostId) => [`无效主机 ${hostId}`, [below([agent()], { hostId })],
      TASK, { hostScope: { hostIds: [hostId], omittedHostIds: [] } }, 'unknown']),
    ['runtime 主机', [below([agent()], { hostId: 'runtime:box' })], TASK,
      { hostScope: { hostIds: ['runtime:box'], omittedHostIds: [] } }, 'worker'],
    ['没有主机字段即本机', [below([agent()], { hostId: undefined })], TASK, {}, 'worker'],
    ['窗格不在事件所属工作区', [below([agent('x')]), plain([agent()])], TASK, {}, 'unknown'],
  ];
  for (const [name, worktrees, id, change, expected] of cases) {
    assert.equal(await verdict(worktrees, event(id), change), expected, name);
  }
});

test('旧宿主、截断、非法数据和命令失败都无法确认', async () => {
  const rows = [below([agent()])];
  const outputs = [
    '', 'not json', 'null', '{"ok":true}', JSON.stringify({ ok: false, result: {} }),
    output(rows, { truncated: true }), output(rows, { truncated: undefined }),
    output(rows, { totalCount: 2 }), output(rows, { totalCount: undefined }),
    output([below([agent()], { bot: ' \t ' })]),
    output(rows, { hostScope: undefined }), output(rows, { hostScope: { hostIds: ['local'] } }),
    output(rows, { worktrees: {} }), output([...rows, null]), output([...rows, { worktreeId: 'x' }]),
    output([...rows, plain([{ paneKey: 1 }])]),
    output([below([agent()], { bot: 1 })]), output([below([agent()], { bot: '' })]),
    output([below([agent()], { botHome: 'yes' })]), output([below([agent()], { bot: undefined, botHome: true })]),
    output([below([agent('worker', 5)])]), output([below([agent('worker', undefined, { parentPaneKey: undefined })])]),
    output([]),
  ];
  for (const stdout of outputs) {
    const { lookup } = setup(() => stdout);
    assert.equal(await lookup(event(TASK), signal()), 'unknown', stdout.slice(0, 200));
  }
  for (const overrides of [
    { platform: 'linux' }, { lstat: async () => { throw new Error('ENOENT'); } },
    { execFile: () => { throw new Error('spawn'); } },
    { execFile: (file, args, options, callback) => callback(new Error('maxBuffer'), output(rows)) },
  ]) {
    const { lookup } = setup(() => output(rows), overrides);
    assert.equal(await lookup(event(TASK), signal()), 'unknown');
  }
  // 旧宿主没有 Bot 字段，结果是普通会话，同样照常发送。
  assert.equal(await verdict([workspace(TASK, [agent()])], event(TASK)), 'other');
});

test('状态和时间须与事件是同一次结束', async () => {
  const main = (change) => ({ mainAgent: { state: 'done', outcome: 'success', stateStartedAt: STARTED, ...change } });
  const cases = [
    ['更新时间不同但结束时刻相同', { updatedAt: AT + 50 }, 'worker'],
    ['主 Agent 已结束，子任务仍在运行', { state: 'working' }, 'worker'],
    ['列表没有主 Agent', { mainAgent: undefined }, 'worker'],
    ['没有主 Agent，只有起始时刻相同', { mainAgent: undefined, updatedAt: AT + 50 }, 'worker'],
    ['更新时间相同但起始时刻冲突', { mainAgent: undefined, stateStartedAt: STARTED + 9 }, 'unknown'],
    ['窗格已开始新一轮', { state: 'working', updatedAt: AT + 9, ...main({ state: 'working', stateStartedAt: AT + 9 }) }, 'unknown'],
    ['窗格复用后又结束', { updatedAt: AT + 9, ...main({ stateStartedAt: AT + 9 }) }, 'unknown'],
    ['等待授权', { state: 'blocked' }, 'unknown'],
    ['等待回答', { state: 'waiting' }, 'unknown'],
    ['同一时刻状态矛盾', main({ state: 'working' }), 'unknown'],
    ['结果矛盾', main({ outcome: 'failure' }), 'unknown'],
    ['缺少时间', main({ stateStartedAt: undefined }), 'unknown'],
    ['时间类型错误', main({ stateStartedAt: String(STARTED) }), 'unknown'],
    ['重启后未确认的行', { restoredUnconfirmed: true }, 'unknown'],
  ];
  for (const [name, change, expected] of cases) {
    const { calls, lookup } = setup(() => output([below([agent('worker', null, change)])]));
    assert.equal(await lookup(event(TASK), signal()), expected, name);
    assert.equal(calls.length, 1, name);
  }
  // 旧事件没有 mainAgent，只认完全相同的更新时间。
  const old = event(TASK, 'worker', { mainAgent: undefined });
  assert.equal(await verdict([below([agent()])], old), 'worker');
  assert.equal(await verdict([below([agent('worker', null, { updatedAt: AT + 1 })])], old), 'unknown');
});

test('列表稍晚更新时只重查一次', async () => {
  const stale = output([below([agent('worker', null, {
    state: 'working', updatedAt: AT - 100, mainAgent: { state: 'working', stateStartedAt: AT - 100 },
  })])]);
  const late = setup((count) => (count === 1 ? stale : output([below([agent()])])));
  assert.equal(await late.lookup(event(TASK), signal()), 'worker');
  assert.equal(late.calls.length, 2);
  const never = setup(() => stale);
  assert.equal(await never.lookup(event(TASK), signal()), 'unknown');
  assert.equal(never.calls.length, 2);
});

/** 等待用户处理的事件，以及列表中与之对应的行。 */
const asking = (id, state, change = {}) => event(id, 'worker', {
  state, mainAgent: { state, stateStartedAt: STARTED }, ...change,
});
const asker = (state, parentPaneKey = null, change = {}) => agent('worker', parentPaneKey, {
  state, mainAgent: { state, stateStartedAt: STARTED }, ...change,
});

test('需要处理：提问和授权都按同样的归属规则区分', async () => {
  const core = agent('core');
  for (const state of ['blocked', 'waiting']) {
    const cases = [
      ['核心 Bot', [home([asker(state)])], HOME, 'core'],
      ['Home Worker', [home([core, asker(state, 'core')])], HOME, 'worker'],
      ['Bot 名下工作区', [below([asker(state)])], TASK, 'worker'],
      ['其他工作区，父在 Home', [home([core]), plain([asker(state, 'core')])], PLAIN, 'worker'],
      ['独立 Chat 或终端', [home([core]), plain([asker(state)])], PLAIN, 'other'],
      ['独立编排', [plain([core, asker(state, 'core')])], PLAIN, 'other'],
      ['父窗格找不到', [plain([asker(state, 'closed')])], PLAIN, 'unknown'],
      ['父窗格循环', [home([asker(state, 'worker')])], HOME, 'unknown'],
      ['同窗格两处', [home([asker(state)]), plain([asker(state)])], HOME, 'unknown'],
    ];
    for (const [name, worktrees, id, expected] of cases) {
      assert.equal(await verdict(worktrees, asking(id, state)), expected, `${state} ${name}`);
    }
    const remote = { hostId: 'ssh:box' };
    const both = { hostScope: { hostIds: ['local', 'ssh:box'], omittedHostIds: [] } };
    assert.equal(await verdict([home([asker(state)]), home([], remote)], asking(HOME, state), both), 'unknown');
    assert.equal(await verdict([home([core], remote), plain([asker(state, 'core')])],
      asking(PLAIN, state), both), 'unknown');
    assert.equal(await verdict([home([asker(state)])], asking(HOME, state), { truncated: true }), 'unknown');
  }
});

test('需要处理：状态或时间有任何不符都无法确认', async () => {
  const main = (state, stateStartedAt = STARTED) => ({ mainAgent: { state, stateStartedAt } });
  const cases = [
    ['只有更新时间不同', { updatedAt: AT + 50 }, 'core'],
    ['列表没有主 Agent', { mainAgent: undefined }, 'core'],
    ['已恢复工作', { state: 'working', ...main('working', AT + 9) }, 'unknown'],
    ['时间相同但整行状态不同', { state: 'working' }, 'unknown'],
    ['等待类型不同', { state: 'blocked', ...main('blocked') }, 'unknown'],
    ['主 Agent 状态不同', main('working'), 'unknown'],
    ['已进入下一次等待', main('waiting', AT + 9), 'unknown'],
    ['缺少时间', { mainAgent: { state: 'waiting' } }, 'unknown'],
    ['重启后未确认的行', { restoredUnconfirmed: true }, 'unknown'],
  ];
  for (const [name, change, expected] of cases) {
    const { calls, lookup } = setup(() => output([home([asker('waiting', null, change)])]));
    assert.equal(await lookup(asking(HOME, 'waiting'), signal()), expected, name);
    assert.equal(calls.length, 1, name);
  }
  // 旧事件没有 mainAgent，只认完全相同的更新时间。
  const old = asking(HOME, 'waiting', { mainAgent: undefined });
  assert.equal(await verdict([home([asker('waiting')])], old), 'core');
  assert.equal(await verdict([home([asker('waiting', null, { updatedAt: AT + 1 })])], old), 'unknown');
  // 列表稍晚更新时只重查一次。
  const stale = output([home([asker('working', null, main('working', STARTED - 100))])]);
  const late = setup((count) => (count === 1 ? stale : output([home([asker('waiting')])])));
  assert.equal(await late.lookup(asking(HOME, 'waiting'), signal()), 'core');
  assert.equal(late.calls.length, 2);
  // 事件自身的整体状态与主 Agent 不一致时不查询。
  const odd = setup(() => output([home([asker('waiting')])]));
  assert.equal(await odd.lookup(asking(HOME, 'waiting', main('blocked')), signal()), 'unknown');
  assert.equal(await odd.lookup(asking(HOME, 'working', main('waiting')), signal()), 'unknown');
  assert.equal(odd.calls.length, 0);
});

test('事件无效或状态自相矛盾时不启动命令', async () => {
  for (const payload of [
    null, {}, event(undefined), event(TASK, ''), event(TASK, 'worker', { receivedAt: NaN }),
    event(TASK, 'worker', { state: 'blocked' }), event(TASK, 'worker', { state: 'waiting' }),
    event(TASK, 'worker', { mainAgent: { state: 'working' } }),
    ...[undefined, null, NaN, 0, String(STARTED)].map((stateStartedAt) => (
      event(TASK, 'worker', { mainAgent: { state: 'done', outcome: 'success', stateStartedAt } }))),
  ]) {
    const { calls, lookup } = setup(() => output([below([agent()])]));
    assert.equal(await lookup(payload, signal()), 'unknown');
    assert.equal(calls.length, 0);
  }
});

test('同时结束的合并为一次；查询开始后的新事件共用下一次', async () => {
  const rows = output([below(['a', 'b', 'c', 'd', 'e'].map((key) => agent(key)))]);
  const { calls, lookup } = setup(() => undefined);
  const first = ['a', 'b', 'c'].map((key) => lookup(event(TASK, key), signal()));
  await flush();
  assert.equal(calls.length, 1);
  const second = ['d', 'e'].map((key) => lookup(event(TASK, key), signal()));
  await flush();
  assert.equal(calls.length, 1); // 不并行运行，也不使用较早的列表
  calls[0].finish(rows);
  assert.deepEqual(await Promise.all(first), ['worker', 'worker', 'worker']);
  await flush();
  assert.equal(calls.length, 2);
  calls[1].finish(rows);
  assert.deepEqual(await Promise.all(second), ['worker', 'worker']);
});

test('全部取消才中止命令，排队中的取消后不再启动，之后仍可查询', async () => {
  const rows = output([below([agent()])]);
  const { calls, lookup } = setup((count) => (count === 1 ? undefined : rows));
  const [one, two, three] = [1, 2, 3].map(() => new AbortController());
  const waiting = [lookup(event(TASK), one.signal), lookup(event(TASK), two.signal)];
  await flush();
  const queued = lookup(event(TASK), three.signal);
  one.abort();
  assert.equal(await waiting[0], 'unknown');
  assert.equal(calls[0].options.signal.aborted, false);
  three.abort();
  assert.equal(await queued, 'unknown');
  two.abort();
  assert.equal(await waiting[1], 'unknown');
  await flush();
  assert.equal(calls[0].options.signal.aborted, true);
  assert.equal(calls.length, 1);

  assert.equal(await lookup(event(TASK), AbortSignal.abort()), 'unknown');
  assert.equal(calls.length, 1);
  assert.equal(await lookup(event(TASK), signal()), 'worker');
  assert.equal(calls.length, 2);
});

test('命令一直不结束时按时限中止并返回无法确认', async () => {
  const { calls, lookup } = setup(() => undefined, { timeoutMs: 10 });
  assert.equal(await lookup(event(TASK), signal()), 'unknown');
  assert.equal(calls[0].options.signal.aborted, true);
});

test('三个或五个 Worker 结束加核心 Bot 汇总，只读取并推送汇总正文，列表内容不外泄', async () => {
  const summary = '订单导出功能已完成，单元测试全部通过。';
  const target = normalizeTarget({ preset: 'apprise', url: 'https://notify.example.test/x', headers: '{}' });
  const config = {
    enabled: true, attention: true, success: true, failure: true, cancelled: true, neutral: true,
  };
  const policy = { mode: 'always', orcaMinutes: 3, systemMinutes: 3, waitForIdle: true };
  const content = { ...DEFAULT_CONTENT, enabled: true };
  for (const [layout, count] of [
    ['same-home', 3], ['below-home', 3], ['same-home', 5], ['below-home', 5],
  ]) {
    const keys = Array.from({ length: count }, (_, i) => `w${i + 1}`);
    const workers = keys.map((key) => agent(key, 'core'));
    const rows = layout === 'same-home' ? [home([agent('core'), ...workers])]
      : [home([agent('core')]), below(workers)];
    const { calls, lookup } = setup(() => output(rows));

    const stored = new Map(Object.entries({
      config, policy, content, muteBotWorkers: true, orcaLanguage: 'zh-CN', // 模拟 Orca 为中文界面
    }));
    const handlers = new Map();
    const posts = [];
    const requests = [];
    const reads = [];
    const rendered = [];
    const register = (name, handler) => {
      handlers.set(name, handler);
      return { dispose: () => handlers.delete(name) };
    };
    const worker = createWorker({
      events: { on: register },
      commands: { register },
      panels: { handle: register, post: (name, value) => posts.push(structuredClone(value)) },
      storage: { get: async (key) => stored.get(key), set: async (key, value) => { stored.set(key, value); } },
      secrets: { get: async () => JSON.stringify(target) },
      host: { call: async () => undefined },
    }, {
      readBotWorker: lookup,
      readReply: async ({ paneKey }) => {
        reads.push(paneKey);
        return paneKey === 'core' ? summary : SECRET;
      },
      readPrompt: async () => null,
      startMonitor: () => () => {},
      renderCard: (input, ...rest) => {
        rendered.push(input);
        return renderCard(input, ...rest);
      },
      bridge: {
        available: false, inspect: async () => 'unsupported', verify: async () => 'unsupported',
        start: async () => {}, check: async () => {}, running: () => false, stop() {},
      },
      fetch: async (url, init) => {
        requests.push(JSON.parse(init.body));
        return new Response('{}');
      },
    });
    await worker.start();

    const emit = handlers.get('agent.status.changed');
    const working = { state: 'working', receivedAt: AT - 5000,
      mainAgent: { state: 'working', stateStartedAt: AT - 5000 } };
    const id = layout === 'same-home' ? HOME : TASK;
    for (const key of keys) emit(event(id, key, working));
    for (const key of keys) emit(event(id, key));
    await flush();
    await flush();
    assert.equal(requests.length, 0, layout);
    assert.deepEqual(reads, [], layout);
    assert.equal(calls.length, 1, layout);

    emit(event(HOME, 'core', working));
    emit(event(HOME, 'core'));
    await flush();
    await flush();
    assert.deepEqual(reads, ['core'], layout);
    assert.deepEqual(rendered.map(({ kind, replyText }) => [kind, replyText]), [['success', summary]], layout);
    assert.equal(requests.length, 1, layout);
    assert.match(`${requests[0].title}\n${requests[0].body}`, /订单导出功能已完成/);

    // Worker 等待授权时照常通知，不查归属。
    const later = { receivedAt: AT + 1000, mainAgent: { state: 'working', stateStartedAt: AT + 1000 } };
    emit(event(id, 'w1', { ...later, state: 'working' }));
    emit(event(id, 'w1', { state: 'blocked', receivedAt: AT + 2000,
      mainAgent: { state: 'blocked', stateStartedAt: AT + 2000 } }));
    await flush();
    assert.deepEqual(rendered.map(({ kind }) => kind), ['success', 'attention'], layout);
    assert.equal(requests.length, 2, layout);
    assert.deepEqual(reads, ['core'], layout);
    assert.equal(calls.length, 2, layout);
    assert.equal(JSON.stringify([posts, [...stored]]).includes(summary), false);

    const visible = JSON.stringify([requests, posts, [...stored]]);
    assert.equal(visible.includes(SECRET) || visible.includes('小助手'), false);
    worker.stop();
  }
});
