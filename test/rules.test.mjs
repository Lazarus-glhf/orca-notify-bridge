// 免打扰、过滤和预设的离线测试：模拟宿主、时钟和 fetch，不联网也不运行 CLI。
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { DEFAULT_CONTENT } from '../src/content.mjs';
import { REASONS } from '../src/diagnostics.mjs';
import {
  DEFAULT_RULES, RULE_REASONS, factsBlock, isQuiet, needsFacts, requireRules, restoreRules, ruleBlock,
  ruleFacts, sameRules,
} from '../src/rules.mjs';
import { normalizeTarget } from '../src/transport.mjs';
import { createWorker } from '../src/worker.mjs';

const MINUTE = 60_000;
const LIMIT = 3 * MINUTE;
const CONFIG = {
  enabled: true, attention: true, success: true, failure: true, cancelled: true, neutral: true,
};
const ALWAYS = { mode: 'always', orcaMinutes: 3, systemMinutes: 3, waitForIdle: true };
const ORCA = { ...ALWAYS, mode: 'orca' };
const RAW_ID = 'repo-1::C:\\work\\secret-report';
const LIST_ID = 'identity:secret-1';
const NAME = '机密工作区';
const AGENT = 'secret-agent';

const flush = () => new Promise((resolve) => { setImmediate(resolve); });
function deferred() {
  let resolve;
  const promise = new Promise((done) => { resolve = done; });
  return { promise, resolve };
}

/** 本地时间，2026-12-21 是星期一。结果不依赖运行环境的时区。 */
const at = (day, hour, minute = 0, second = 0) => new Date(2026, 11, day, hour, minute, second).getTime();
const quiet = (change) => ({ ...DEFAULT_RULES.quiet, enabled: true, ...change });
const rulesOf = (change) => ({ ...structuredClone(DEFAULT_RULES), ...change });
const filter = (mode, ...items) => ({ mode, items });

// ---- 判断 ----

test('默认全部关闭，任何类型和时刻都允许，也不需要查询', () => {
  assert.deepEqual(restoreRules(undefined), DEFAULT_RULES);
  assert.deepEqual(restoreRules(null), DEFAULT_RULES);
  for (const kind of ['attention', 'success', 'failure', 'cancelled', 'neutral']) {
    for (let hour = 0; hour < 24; hour += 1) assert.equal(ruleBlock(DEFAULT_RULES, kind, at(21, hour)), '');
  }
  assert.equal(needsFacts(DEFAULT_RULES), false);
  assert.equal(factsBlock(DEFAULT_RULES, ruleFacts({})), '');
});

test('免打扰含开始、不含结束，同日时段只看当天的星期', () => {
  const rule = quiet({ start: '12:30', end: '14:00', days: [1] });
  for (const [time, expected] of [
    [at(21, 12, 29, 59), false], [at(21, 12, 30), true], [at(21, 13, 59, 59), true], [at(21, 14), false],
    [at(20, 13), false], [at(22, 13), false], [at(28, 13), true],
  ]) assert.equal(isQuiet(rule, time), expected, new Date(time).toString());
  assert.equal(isQuiet({ ...rule, enabled: false }, at(21, 13)), false);
});

test('跨午夜时，午夜后的部分属于开始那天，包括周六到周日', () => {
  const friday = quiet({ start: '22:00', end: '08:00', days: [5] }); // 25 日是星期五
  for (const [time, expected] of [
    [at(25, 7, 59), false], [at(25, 21, 59, 59), false], [at(25, 22), true], [at(25, 23, 59, 59), true],
    [at(26, 0), true], [at(26, 7, 59, 59), true], [at(26, 8), false], [at(26, 22), false],
  ]) assert.equal(isQuiet(friday, time), expected, new Date(time).toString());
  const saturday = quiet({ days: [6] });
  assert.equal(isQuiet(saturday, at(27, 1)), true);
  assert.equal(isQuiet(quiet({ days: [0] }), at(27, 1)), false);
  assert.equal(isQuiet(quiet({ start: '22:00', end: '00:00' }), at(26, 0)), false);
});

test('按电脑本地时区判断同一时刻', () => {
  const before = process.env.TZ;
  const time = Date.UTC(2026, 11, 21, 15); // UTC 15:00，上海 23:00
  try {
    process.env.TZ = 'UTC';
    assert.equal(isQuiet(quiet(), time), false);
    process.env.TZ = 'Asia/Shanghai';
    assert.equal(isQuiet(quiet(), time), true);
  } finally {
    if (before === undefined) delete process.env.TZ;
    else process.env.TZ = before;
  }
});

test('预设只收窄类型', () => {
  const allowed = (preset) => ['attention', 'success', 'failure', 'cancelled', 'neutral']
    .filter((kind) => ruleBlock(rulesOf({ preset }), kind, at(21, 12)) === '');
  assert.deepEqual(allowed('attention'), ['attention']);
  assert.deepEqual(allowed('problems'), ['attention', 'failure']);
  assert.equal(ruleBlock(rulesOf({ preset: 'attention' }), 'success', at(21, 12)), 'rule-type');
  assert.equal(ruleBlock(rulesOf({ quiet: quiet() }), 'attention', at(21, 23)), 'quiet-hours');
});

test('工作区按名称或两种 ID 精确匹配，Agent 不分大小写', () => {
  const facts = ruleFacts({ workspaceId: RAW_ID, workspaceListId: LIST_ID }, { workspace: 'Alpha', agent: 'claude' });
  for (const item of ['Alpha', RAW_ID, LIST_ID]) {
    assert.equal(factsBlock(rulesOf({ workspaces: filter('include', 'x', item) }), facts), '', item);
    assert.equal(factsBlock(rulesOf({ workspaces: filter('exclude', item) }), facts), 'rule-workspace', item);
  }
  for (const item of ['alpha', 'Alph', 'Alpha 2']) {
    assert.equal(factsBlock(rulesOf({ workspaces: filter('include', item) }), facts), 'rule-workspace', item);
    assert.equal(factsBlock(rulesOf({ workspaces: filter('exclude', item) }), facts), '', item);
  }
  assert.equal(factsBlock(rulesOf({ agents: filter('include', 'Claude') }), facts), '');
  assert.equal(factsBlock(rulesOf({ agents: filter('exclude', 'CLAUDE') }), facts), 'rule-agent');
  assert.equal(factsBlock(rulesOf({ agents: filter('include', 'codex') }), facts), 'rule-agent');
  // 两项都设置时须同时满足。
  assert.equal(factsBlock(rulesOf({
    workspaces: filter('include', 'Alpha'), agents: filter('exclude', 'claude'),
  }), facts), 'rule-agent');
});

test('查不到名称时，只允许不发送，排除照常发送，ID 仍可匹配；已知名称不被缺失覆盖', () => {
  const unknown = ruleFacts({ workspaceId: 'w' });
  for (const key of ['workspaces', 'agents']) {
    assert.equal(factsBlock(rulesOf({ [key]: filter('include', 'x') }), unknown), 'rule-unconfirmed');
    assert.equal(factsBlock(rulesOf({ [key]: filter('exclude', 'x') }), unknown), '');
  }
  assert.equal(factsBlock(rulesOf({ workspaces: filter('include', 'w') }), unknown), '');
  assert.equal(factsBlock(rulesOf({ workspaces: filter('exclude', 'w') }), unknown), 'rule-workspace');
  const first = ruleFacts({}, { workspace: 'A', agent: 'claude' });
  assert.deepEqual(ruleFacts({}, {}, first), first);
  assert.equal(ruleFacts({}, { workspace: 'B' }, first).workspace, 'B');
});

const INVALID = [
  undefined, null, 'x', {}, rulesOf({ preset: 'other' }), rulesOf({ preset: 'constructor' }), rulesOf({ preset: ['all'] }),
  rulesOf({ quiet: null }), rulesOf({ quiet: quiet({ enabled: 1 }) }),
  ...['24:00', '8:00', '08:60', '', '08:00\n', 800].map((start) => rulesOf({ quiet: quiet({ start }) })),
  rulesOf({ quiet: quiet({ start: '08:00', end: '08:00' }) }),
  ...[[], [7], [-1], [1.5], ['1'], [1, 1], null].map((days) => rulesOf({ quiet: quiet({ days }) })),
  rulesOf({ workspaces: null }), rulesOf({ workspaces: filter('only', 'a') }),
  rulesOf({ workspaces: filter('include') }), rulesOf({ agents: filter('exclude') }),
  ...['', ' ', 'a\nb', 7, 'x'.repeat(513)].map((item) => rulesOf({ workspaces: filter('off', item) })),
  rulesOf({ agents: filter('include', ...Array.from({ length: 51 }, (_, index) => `a${index}`)) }),
];

test('无效值全部拒绝，不静默修正；有效值去空白、去重并排序', () => {
  for (const value of INVALID) assert.throws(() => requireRules(value), Error, JSON.stringify(value));
  const saved = requireRules({
    ...rulesOf({ quiet: quiet({ days: [6, 0, 3] }), workspaces: filter('include', ' A ', 'A', 'B') }), extra: 1,
  });
  assert.deepEqual(saved.quiet.days, [0, 3, 6]);
  assert.deepEqual(saved.workspaces.items, ['A', 'B']);
  assert.equal('extra' in saved, false);
  assert.equal(sameRules(saved, structuredClone(saved)), true);
  assert.equal(sameRules(saved, DEFAULT_RULES), false);
  assert.equal(sameRules(null, null), false);
});

test('每个规则原因都有固定文字和诊断代码', () => {
  for (const code of Object.keys(RULE_REASONS)) assert.equal(REASONS[code], 'dropped', code);
});

// ---- Worker ----

async function setup({
  rules, policy = ALWAYS, start = at(21, 12), saved = {}, storageGet, host = {}, ...deps
} = {}) {
  let time = start;
  let lastId = 0;
  const pending = new Map();
  // orcaLanguage 模拟 Orca 为中文界面。
  const stored = new Map(Object.entries({ config: CONFIG, policy, rules, orcaLanguage: 'zh-CN', ...saved })
    .filter(([, value]) => value !== undefined));
  const handlers = new Map();
  const calls = [];
  const cards = [];
  const reads = [];
  const checks = [];
  let onSample;
  const world = {
    'workspace.list': async () => ({ workspaces: [{ id: LIST_ID, name: NAME }] }),
    'agents.list': async () => ({ agents: [{ sessionId: 's', agent: AGENT }] }),
    ...host,
  };
  const register = (name, handler) => {
    handlers.set(name, handler);
    return { dispose: () => handlers.delete(name) };
  };
  const storage = {
    get: async (key) => (storageGet ? storageGet(key, stored) : stored.get(key)),
    set: async (key, value) => { stored.set(key, structuredClone(value)); },
    delete: async (key) => { stored.delete(key); },
  };
  const target = normalizeTarget({ preset: 'apprise', url: 'https://notify.example.test/x', headers: '{}' });
  const secrets = new Map([['target', JSON.stringify(target)]]);
  const orca = {
    events: { on: register }, commands: { register }, panels: { handle: register, post() {} }, storage,
    secrets: { get: async (key) => secrets.get(key), set: async () => {}, delete: async () => {} },
    host: { call: async (name) => { calls.push(name); return world[name]?.(); } },
  };
  const create = () => createWorker(orca, {
    bridge: {
      available: false, inspect: async () => 'unsupported', verify: async () => 'unsupported',
      start: async () => {}, check: async () => {}, running: () => false, stop() {},
    },
    now: () => time,
    timers: {
      setTimeout(fn, ms) { lastId += 1; pending.set(lastId, { fn, due: time + ms }); return lastId; },
      clearTimeout: (id) => { pending.delete(id); },
    },
    startMonitor: (_, callback) => { onSample = callback; return () => {}; },
    renderCard: (input) => input,
    readReply: async () => { reads.push('reply'); return '回复'; },
    readPrompt: async () => { reads.push('prompt'); return null; },
    readBotWorker: async () => { checks.push('bot'); return 'other'; },
    fetch: async (_, init) => { cards.push(JSON.parse(init.body)); return new Response('{}'); },
    ...deps,
  });
  let worker = create();
  await worker.start();
  const request = (name, params) => handlers.get(name)(params);
  let receivedAt = start;
  const emit = (state, outcome, rest = {}) => {
    receivedAt += 1000;
    handlers.get('agent.status.changed')({
      workspaceId: RAW_ID, workspaceListId: LIST_ID, paneKey: 'p', sessionId: 's', state, receivedAt,
      mainAgent: { state, outcome, stateStartedAt: receivedAt }, ...rest,
    });
  };
  return {
    stored, storage, calls, cards, reads, checks, world, request, emit,
    jump: (value) => { time = value; },
    finish(outcome = 'success', rest) { emit('working', undefined, rest); emit('done', outcome, rest); },
    async sample(idleMs, value) { time = value; onSample({ idleMs, at: time }); await flush(); },
    save: (value, extra) => request('notify.rules', { rules: value, ...extra }),
    snapshot: () => request('notify.snapshot'),
    reasons: async () => (await request('notify.diagnostics')).records.map(({ reason }) => reason),
    async restart() { worker.stop(); worker = create(); await worker.start(); },
    stop: () => worker.stop(),
  };
}

test('默认行为不变：照常发送，不增加宿主查询', async () => {
  const plain = await setup();
  plain.finish();
  await flush();
  assert.deepEqual(plain.cards.map(({ kind }) => kind), ['success']);
  assert.equal(plain.calls.filter((name) => name === 'workspace.list').length, 1); // 只有原来的标题查询
  assert.equal(plain.calls.filter((name) => name === 'agents.list').length, 1);
  assert.deepEqual((await plain.snapshot()).rules, DEFAULT_RULES);
  assert.equal(plain.stored.has('rules'), false);
});

test('显式保存后才生效，独立存储，不改动其他设置，重启后保留', async () => {
  const p = await setup();
  const before = await p.snapshot();
  const others = structuredClone([...p.stored]);
  const rules = rulesOf({ preset: 'problems', quiet: quiet({ days: [1, 5] }), agents: filter('exclude', 'codex') });
  const saved = await p.save(rules, { baseRules: before.rules });
  assert.deepEqual(saved, { ok: true, snapshot: { ...before, rules } });
  assert.deepEqual(p.stored.get('rules'), rules);
  assert.deepEqual([...p.stored].filter(([key]) => key !== 'rules'), others);

  await p.restart();
  assert.deepEqual((await p.snapshot()).rules, rules);
  p.finish('success');
  p.finish('failure');
  await flush();
  assert.deepEqual(p.cards.map(({ kind }) => kind), ['failure']);
  assert.deepEqual((await p.reasons()).sort(), ['accepted', 'rule-type']);

  // 旧草稿不能覆盖新值，放弃后可以关闭。
  const conflict = await p.save(DEFAULT_RULES, { baseRules: DEFAULT_RULES });
  assert.equal(conflict.ok, false);
  assert.match(conflict.error, /别处更改/);
  assert.deepEqual(conflict.snapshot.rules, rules);
  assert.equal((await p.save(DEFAULT_RULES, { baseRules: rules })).ok, true);
  p.finish('success');
  await flush();
  assert.equal(p.cards.length, 2);
});

test('无效或保存失败时返回固定错误，原规则和待发通知不受影响', async () => {
  const p = await setup({ policy: ORCA });
  p.finish();
  for (const value of INVALID) assert.equal((await p.save(value)).ok, false);
  assert.equal((await p.request('notify.rules')).ok, false);
  assert.equal((await p.request('notify.diagnostics')).pending, 1);

  p.storage.set = async () => { throw new Error(NAME); };
  assert.deepEqual(await p.save(rulesOf({ preset: 'attention' })), { ok: false, error: '保存通知规则失败' });
  assert.deepEqual((await p.snapshot()).rules, DEFAULT_RULES);
  p.stop();
});

test('修改规则立即取消旧任务，写入期间拒绝并发保存', async () => {
  const p = await setup({ policy: ORCA });
  p.finish();
  const gate = deferred();
  p.storage.set = () => gate.promise;
  const saving = p.save(rulesOf({ preset: 'problems' }));
  assert.equal((await p.request('notify.diagnostics')).pending, 0);
  assert.deepEqual(await p.save(DEFAULT_RULES), { ok: false, error: '请稍后重试' });
  gate.resolve();
  assert.equal((await saving).ok, true);
  await p.sample(LIMIT * 2, at(21, 12, 10));
  assert.deepEqual([p.cards, p.reads, await p.reasons()], [[], [], ['settings']]);
  p.stop();
});

test('规则损坏或读取失败时暂停发送，重新保存后恢复', async () => {
  for (const options of [
    { rules: { preset: 'x' } },
    { storageGet: (key, stored) => { if (key === 'rules') throw new Error(NAME); return stored.get(key); } },
  ]) {
    const p = await setup(options);
    const snapshot = await p.snapshot();
    assert.deepEqual(snapshot.rules, { ...DEFAULT_RULES, damaged: true });
    assert.match(snapshot.last, /通知规则读取失败，已暂停发送/);
    assert.equal(snapshot.config.enabled, true);
    p.finish();
    await flush();
    assert.deepEqual([p.cards, await p.reasons()], [[], ['rules-unreadable']]);
    const saved = await p.save(DEFAULT_RULES, { baseRules: DEFAULT_RULES });
    assert.deepEqual(saved.snapshot.rules, DEFAULT_RULES);
    p.finish();
    await flush();
    assert.equal(p.cards.length, 1);
  }
});

test('免打扰期间产生的通知跳过，到结束时刻恢复，不补发', async () => {
  const p = await setup({ rules: rulesOf({ quiet: quiet() }), start: at(21, 22) });
  p.finish();
  p.emit('working');
  p.emit('waiting');
  await flush();
  assert.deepEqual([p.cards, p.calls.includes('workspace.list')], [[], false]);
  p.jump(at(22, 8));
  await flush();
  assert.equal(p.cards.length, 0);
  p.finish();
  await flush();
  assert.equal(p.cards.length, 1);
  assert.deepEqual(new Set(await p.reasons()), new Set(['accepted', 'quiet-hours']));
});

test('等待不活跃时长期间进入免打扰：不读取内容，也不发送', async () => {
  const p = await setup({
    policy: ORCA, rules: rulesOf({ quiet: quiet() }), start: at(21, 21, 58),
    saved: { content: { ...DEFAULT_CONTENT, enabled: true } },
  });
  p.finish();
  await flush();
  assert.equal((await p.request('notify.diagnostics')).pending, 1);
  await p.sample(LIMIT, at(21, 22, 1));
  assert.deepEqual([p.cards, p.reads, await p.reasons()], [[], [], ['quiet-hours']]);
  assert.equal((await p.snapshot()).last, '未发送（正常结束）：免打扰时段');
  p.stop();
});

test('读取内容期间进入免打扰：读完后重查，不发送', async () => {
  const gate = deferred();
  const p = await setup({
    rules: rulesOf({ quiet: quiet() }), start: at(21, 21, 59),
    saved: { content: { ...DEFAULT_CONTENT, enabled: true } }, readReply: () => gate.promise,
  });
  p.finish();
  await flush();
  p.jump(at(21, 22));
  gate.resolve('回复');
  await flush();
  assert.deepEqual([p.cards, await p.reasons()], [[], ['quiet-hours']]);
});

test('过滤在归属查询和读取内容之前完成，命中名称、ID 或 Agent', async () => {
  const saved = { content: { ...DEFAULT_CONTENT, enabled: true }, muteBotWorkers: true };
  for (const [rules, sent, reason] of [
    [{ workspaces: filter('include', NAME) }, true],
    [{ workspaces: filter('include', LIST_ID) }, true],
    [{ workspaces: filter('include', RAW_ID) }, true],
    [{ workspaces: filter('include', '其他') }, false, 'rule-workspace'],
    [{ workspaces: filter('exclude', NAME) }, false, 'rule-workspace'],
    [{ workspaces: filter('exclude', '其他') }, true],
    [{ agents: filter('include', AGENT.toUpperCase()) }, true],
    [{ agents: filter('exclude', AGENT) }, false, 'rule-agent'],
    [{ agents: filter('include', 'codex') }, false, 'rule-agent'],
  ]) {
    const p = await setup({ rules: rulesOf(rules), saved });
    p.finish();
    await flush();
    const note = JSON.stringify(rules);
    assert.equal(p.cards.length, sent ? 1 : 0, note);
    assert.equal(p.reads.length, sent ? 1 : 0, note);
    assert.equal(p.checks.length, sent ? 1 : 0, note);
    assert.deepEqual(await p.reasons(), [reason ?? 'accepted'], note);
  }
});

test('宿主查询失败或会话不唯一时，只允许不发送，排除照常发送', async () => {
  const fail = async () => { throw new Error(NAME); };
  const twice = async () => ({ agents: [{ sessionId: 's', agent: AGENT }, { sessionId: 's', agent: 'codex' }] });
  for (const [key, host] of [
    ['workspaces', { 'workspace.list': fail }], ['agents', { 'agents.list': fail }], ['agents', { 'agents.list': twice }],
  ]) {
    for (const mode of ['include', 'exclude']) {
      const p = await setup({ rules: rulesOf({ [key]: filter(mode, NAME, AGENT) }), host });
      p.finish();
      await flush();
      assert.equal(p.cards.length, mode === 'exclude' ? 1 : 0, `${key} ${mode}`);
      assert.deepEqual(await p.reasons(), [mode === 'exclude' ? 'accepted' : 'rule-unconfirmed']);
    }
  }
});

test('等待期间工作区改名：读取内容前重新查询并判断；会话关闭则沿用已知 Agent', async () => {
  const saved = { content: { ...DEFAULT_CONTENT, enabled: true } };
  const renamed = await setup({ policy: ORCA, saved, rules: rulesOf({ workspaces: filter('exclude', '新名称') }) });
  renamed.finish();
  await flush();
  renamed.world['workspace.list'] = async () => ({ workspaces: [{ id: LIST_ID, name: '新名称' }] });
  await renamed.sample(LIMIT, at(21, 12, 3));
  assert.deepEqual([renamed.cards, renamed.reads, await renamed.reasons()], [[], [], ['rule-workspace']]);
  renamed.stop();

  const closed = await setup({ policy: ORCA, saved, rules: rulesOf({ agents: filter('include', AGENT) }) });
  closed.finish();
  await flush();
  closed.world['agents.list'] = async () => ({ agents: [] });
  await closed.sample(LIMIT, at(21, 12, 3));
  assert.equal(closed.cards.length, 1);
  closed.stop();
});

test('查询名称期间开始新一轮，不丢失上一轮的结束通知', async () => {
  const gate = deferred();
  const p = await setup({
    rules: rulesOf({ workspaces: filter('include', NAME) }), host: { 'workspace.list': () => gate.promise },
  });
  p.finish();
  p.emit('working');
  gate.resolve({ workspaces: [{ id: LIST_ID, name: NAME }] });
  await flush();
  assert.deepEqual(p.cards.map(({ kind }) => kind), ['success']);
});

test('诊断和最近记录不含规则中的名称或 ID，测试发送不受规则影响', async () => {
  const p = await setup({
    rules: rulesOf({ preset: 'attention', quiet: quiet({ start: '00:00', end: '23:59' }), workspaces: filter('include', '其他机密') }),
  });
  p.finish();
  const { target } = await p.snapshot();
  assert.deepEqual(await p.request('notify.test', { id: target.id }), { ok: true });

  const dropped = await setup({ rules: rulesOf({ workspaces: filter('exclude', NAME, RAW_ID), agents: filter('exclude', AGENT) }) });
  dropped.finish();
  await flush();
  const output = JSON.stringify([await dropped.request('notify.diagnostics'), (await dropped.snapshot()).last]);
  assert.match(output, /rule-workspace/);
  assert.doesNotMatch(output, /机密|secret/);
});

test('工作区选项只返回 ID 和名称，读取失败给出固定提示，不影响设置', async () => {
  const p = await setup({ host: { 'workspace.list': async () => ({ workspaces: [
    { id: 'a', name: ' Alpha ', path: 'secret' }, { id: 'b', name: '' }, { id: '', name: 'x' }, null,
  ] }) } });
  assert.deepEqual(await p.request('notify.rules', { action: 'options' }),
    { ok: true, workspaces: [{ id: 'a', name: 'Alpha' }] });
  for (const broken of [async () => undefined, async () => { throw new Error('secret'); }]) {
    p.world['workspace.list'] = broken;
    const result = await p.request('notify.rules', { action: 'options' });
    assert.equal(result.ok, false);
    assert.match(result.error, /手动填写/);
    assert.doesNotMatch(result.error, /secret/);
  }
  assert.equal(p.stored.has('rules'), false);
});
