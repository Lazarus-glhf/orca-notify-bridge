import assert from 'node:assert/strict';
import { test } from 'node:test';

import { variables } from '../src/card.mjs';
import { DEFAULT_CONTENT, analyzeReply } from '../src/content.mjs';
import * as source from '../src/reply-source.mjs';
import { sessionContext } from '../src/session.mjs';
import { DEFAULT_STYLE } from '../src/style.mjs';
import { normalizeTarget } from '../src/transport.mjs';
import { createWorker } from '../src/worker.mjs';

// v0.7.0 合同。全部为虚构数据；worker、匹配、提取和渲染走真实代码，只替换 CLI、宿主和网络。
// 名称含「回退」「拒绝」「不读」的用例是安全边界，旧版本身可能已通过。
//
// 新接口：
//   createWorker(orca, { readPrompt })，默认取 reply-source.mjs 的 readPrompt。
//   readPrompt(payload, signal, options) => { kind: 'question' | 'approval', text } | null，从不抛错。
//   worker 调用 readReply / readPrompt 时，第三个参数带上限定在事件工作区内的宿主查询。

const WORKING = 1_800_000_000_000;
const STARTED = WORKING + 60_000; // 主 Agent 进入当前状态的时刻
const RECEIVED = STARTED + 40;
const JOURNAL = STARTED + 15; // 会话日志活动时间，与上面两个都不等

const RAW_ID = 'repo-1::C:\\work\\report'; // CLI 与事件的 workspaceId
const LIST_ID = 'identity:report-1'; // workspace.list 与 agents.list 使用
const PANE = 'structured-agent-session-s1:00000000-0000-4000-a000-000000000000';
const PROVIDER_ID = 'provider-1';

const REPLY = '报表导出已改为分页查询，旧参数保持不变。';
const QUESTION = '这次报表改动要保留旧接口吗？';
const APPROVAL = '允许修改报表配置吗？';

const UUID = '3f2b8c1d-9a4e-4b7f-8c21-5d6e7f8a9b0c';
const SHA1 = 'a1b2c3d4e5'.repeat(4);
const SHA256 = 'a1b2c3d4'.repeat(8);

const ON = { ...DEFAULT_CONTENT, enabled: true };
const OFF = { ...DEFAULT_CONTENT, enabled: false };
const CONFIG = {
  enabled: true, attention: true, success: true, failure: true, cancelled: true, neutral: true,
};
const TARGET_INPUT = { preset: 'apprise', url: 'https://notify.example.test/inbox', headers: '{}' };

const tick = () => new Promise((resolve) => { setImmediate(resolve); });
async function ticks(count = 60) {
  for (let i = 0; i < count; i += 1) await tick();
}

const message = (text, role = 'assistant') => ({ kind: 'message', role, text });
const question = (text = QUESTION, extra = {}) => ({ kind: 'question', text, pending: true, ...extra });
const approval = (text = APPROVAL, extra = {}) => ({ kind: 'approval', text, pending: true, ...extra });
const tool = (name = 'Bash') => ({ kind: 'tool', name, state: 'completed' });

const DEFAULT_ENTRIES = {
  done: [message('请调整报表', 'user'), message(REPLY)],
  // 并行的工具可能排在待处理项之后。
  waiting: [message('请调整报表', 'user'), message('先看一下接口。'), question(), tool()],
  blocked: [message('请调整报表', 'user'), message('先看一下配置。'), approval(), tool()],
};

/**
 * 跑完一轮。state 为 done / waiting / blocked。
 * host(row, afterRead) 决定 agents.list 的结果；secondRow 是读取之后 CLI 列表行的变化。
 */
async function start({
  state = 'done', event, row, read, entries = DEFAULT_ENTRIES[state], secondRow, cliRows,
  host = (item) => ({ agents: [item] }), history = [], holdHost, holdRead,
  content = ON, style = DEFAULT_STYLE, config = CONFIG, target = TARGET_INPUT, workspace = 'Report',
} = {}) {
  const requests = [];
  const cli = [];
  const calls = [];
  const posts = [];
  const handlers = new Map();
  let afterRead = false;

  const listed = {
    worktreeId: RAW_ID, paneKey: PANE, kind: 'chat', agent: 'claude', state, hostId: 'local',
    orcaSessionId: 'orca-1', title: '报表', updatedAt: JOURNAL,
    lastAssistantMessage: entries.findLast((item) => item.role === 'assistant')?.text ?? null, ...row,
  };
  const other = { ...listed, paneKey: 'other:pane', orcaSessionId: 'orca-9', lastAssistantMessage: '其他会话' };
  const hostRow = {
    terminalId: null, title: null, agent: 'claude', state, stateStartedAt: STARTED,
    sessionId: PROVIDER_ID, task: null,
  };

  const fakes = {
    platform: 'win32', electron: true, bun: false, env: {},
    execPath: 'C:\\Orca\\Orca.exe', resourcesPath: 'C:\\Orca\\resources',
    lstat: async () => ({ isFile: () => true }),
    execFile(file, args, options, callback) {
      cli.push({ args, signal: options.signal });
      let result;
      if (args[1] === 'list') {
        const current = afterRead ? { ...listed, ...secondRow } : listed;
        result = { agents: cliRows ? cliRows(current) : [other, current], truncated: false };
      } else {
        afterRead = true;
        if (holdRead) return;
        const limit = Number(args[args.indexOf('--limit') + 1]);
        result = {
          orcaSessionId: listed.orcaSessionId, agent: listed.agent, kind: listed.kind,
          source: listed.kind === 'chat' ? 'chat' : 'transcript',
          entries: entries.slice(-limit), limited: entries.length > limit,
          // 与 Orca 一致：末条是助手消息才有 done，有待处理项或末条是工具时缺失。
          ...(state === 'done' && entries.at(-1)?.role === 'assistant' && { state: 'done' }),
          ...read,
        };
      }
      queueMicrotask(() => callback(null, JSON.stringify({ ok: true, result }), ''));
    },
  };

  const register = (name, handler) => {
    handlers.set(name, handler);
    return { dispose: () => handlers.delete(name) };
  };
  const area = (map) => ({
    get: async (key) => map.get(key),
    set: async (key, value) => { map.set(key, structuredClone(value)); },
    delete: async (key) => { map.delete(key); },
  });
  const stored = new Map(Object.entries({
    config, content, style, labelSalt: '0'.repeat(32), // 固定短码，便于整卡比较
    policy: { mode: 'always', orcaMinutes: 3, systemMinutes: 3 },
    orcaLanguage: 'zh-CN', // 模拟 Orca 为中文界面
  }));
  const orca = {
    events: { on: register },
    commands: { register },
    panels: { handle: register, post: (...args) => { posts.push(structuredClone(args)); } },
    storage: area(stored),
    secrets: area(new Map([['target', JSON.stringify(normalizeTarget(target))]])),
    host: {
      call: async (name, params) => {
        calls.push([name, params]);
        if (name === 'workspace.list') return { workspaces: [{ id: LIST_ID, name: workspace }] };
        if (name === 'agent.listSessions') return { sessions: history, truncated: false };
        if (name !== 'agents.list') return undefined;
        if (holdHost) return new Promise(() => {});
        return host(hostRow, afterRead);
      },
    },
  };
  const worker = createWorker(orca, {
    startMonitor: () => () => {},
    now: () => RECEIVED,
    readReply: (payload, signal, options) => source.readReply(payload, signal, { ...options, ...fakes }),
    readPrompt: (payload, signal, options) => source.readPrompt(payload, signal, { ...options, ...fakes }),
    fetch: async (url, init) => {
      requests.push(JSON.parse(init.body));
      return new Response('{}', { status: 200 });
    },
  });
  await worker.start();

  const base = { workspaceId: RAW_ID, workspaceListId: LIST_ID, paneKey: PANE, sessionId: PROVIDER_ID };
  const emit = (payload) => handlers.get('agent.status.changed')({ ...base, ...payload });
  emit({
    state: 'working', receivedAt: WORKING, mainAgent: { state: 'working', stateStartedAt: WORKING },
    ...(event && 'sessionId' in event && { sessionId: event.sessionId }),
  });
  emit({
    state, receivedAt: RECEIVED,
    mainAgent: { state, stateStartedAt: STARTED, ...(state === 'done' && { outcome: 'success' }) },
    ...event,
  });
  const resume = () => emit({
    state: 'working', receivedAt: RECEIVED + 10,
    mainAgent: { state: 'working', stateStartedAt: RECEIVED + 10 },
  });
  const queries = () => calls.filter(([name]) => name === 'agents.list');
  return { worker, requests, cli, calls, posts, stored, handlers, resume, queries };
}

async function run(options) {
  const context = await start(options);
  await ticks();
  context.worker.stop();
  assert.equal(context.requests.length, 1, '每个事件都应发送且只发送一次');
  // 任何情况下都只查询事件所属的工作区。
  for (const [, params] of context.calls.filter(([name]) => /^agents?\.list/.test(name))) {
    assert.ok([LIST_ID, RAW_ID].includes(params?.workspaceId), '宿主查询必须限定工作区');
  }
  for (const { args } of context.cli.filter((item) => item.args[1] === 'list')) {
    assert.deepEqual(args, ['agent', 'list', '--worktree', `id:${RAW_ID}`, '--json']);
  }
  return { ...context, card: context.requests[0] };
}

/** 结果必须与关闭读取时逐字相同。 */
function fallsBack(name, options) {
  test(`回退：${name}`, async () => {
    const { card } = await run(options);
    const plain = await run({ ...options, content: OFF });
    assert.equal(plain.cli.length, 0);
    assert.deepEqual(card, plain.card);
  });
}

// ---- 1. Chat 时间错位 ----

for (const [name, updatedAt] of [
  ['介于结束与接收之间', JOURNAL],
  ['早于结束', STARTED - 5],
  ['晚于接收', RECEIVED + 900],
]) {
  test(`Chat 日志时间${name}，由 agents.list 证明本轮后读到回复`, async () => {
    const { card, cli } = await run({ row: { updatedAt } });
    assert.match(card.body, /报表导出已改为分页查询/);
    assert.deepEqual(cli.map(({ args }) => args[1]), ['list', 'read', 'list']);
  });
}

test('Bot 使用其他 Agent 时同样适用', async () => {
  const { card } = await run({
    row: { agent: 'codex' }, host: (item) => ({ agents: [{ ...item, agent: 'codex' }] }),
  });
  assert.match(card.body, /报表导出已改为分页查询/);
});

test('同工作区的其他会话不影响唯一匹配', async () => {
  const { card } = await run({
    host: (item) => ({ agents: [{ ...item, sessionId: 'provider-2' }, { ...item, sessionId: null }, item] }),
  });
  assert.match(card.body, /报表导出已改为分页查询/);
});

const hostChange = (change) => (item) => ({ agents: [{ ...item, ...change }] });
const hostChangeAfter = (change) => (item, afterRead) => ({ agents: [afterRead ? { ...item, ...change } : item] });

for (const [name, options] of Object.entries({
  '事件没有服务商会话 ID': { event: { sessionId: undefined } },
  '服务商会话 ID 不同': { host: hostChange({ sessionId: 'provider-2' }) },
  '把 orcaSessionId 当成服务商会话 ID': { host: hostChange({ sessionId: 'orca-1' }) },
  '宿主没有会话 ID': { host: hostChange({ sessionId: null }) },
  '服务商会话 ID 重复': { host: (item) => ({ agents: [item, { ...item }] }) },
  '宿主 Agent 不同': { host: hostChange({ agent: 'codex' }) },
  '宿主 Agent 缺失': { host: hostChange({ agent: null }) },
  '宿主仍在运行': { host: hostChange({ state: 'working' }) },
  '宿主时间早 1 毫秒': { host: hostChange({ stateStartedAt: STARTED - 1 }) },
  '宿主时间晚 1 毫秒': { host: hostChange({ stateStartedAt: STARTED + 1 }) },
  '宿主时间是字符串': { host: hostChange({ stateStartedAt: String(STARTED) }) },
  '宿主列表达到 50 条上限，无法证明唯一': {
    host: (item) => ({
      agents: [item, ...Array.from({ length: 49 }, (_, i) => ({ ...item, sessionId: `other-${i}` }))],
    }),
  },
  '旧版宿主拒绝工作区参数': { host: () => { throw new Error('invalid_params'); } },
  '宿主返回格式异常': { host: () => ({ agents: null }) },
  '事件缺少主 Agent 时间': { event: { mainAgent: { state: 'done', outcome: 'success' } } },
  '主 Agent 结束晚于接收': {
    event: { mainAgent: { state: 'done', outcome: 'success', stateStartedAt: RECEIVED + 1 } },
    host: hostChange({ stateStartedAt: RECEIVED + 1 }),
  },
  '读取后宿主进入下一轮': { host: hostChangeAfter({ stateStartedAt: STARTED + 9 }) },
  '读取后宿主恢复运行': { host: hostChangeAfter({ state: 'working' }) },
  '读取后宿主会话切换': { host: hostChangeAfter({ sessionId: 'provider-2' }) },
  '读取后宿主会话消失': { host: (item, afterRead) => ({ agents: afterRead ? [] : [item] }) },
  '读取后宿主会话重复': { host: (item, afterRead) => ({ agents: afterRead ? [item, item] : [item] }) },
  '读取后 CLI 时间变化': { secondRow: { updatedAt: JOURNAL + 1 } },
  '读取后 CLI 会话变化': { secondRow: { orcaSessionId: 'orca-2' } },
  '读取后 CLI 主机变化': { secondRow: { hostId: 'ssh:other' } },
  '读取后 CLI 预览变化': { secondRow: { lastAssistantMessage: '下一轮。' } },
  'CLI 窗格不同': { row: { paneKey: 'elsewhere:pane' } },
  'CLI 窗格重复': { cliRows: (item) => [item, item] },
  'CLI 日志时间无效': { row: { updatedAt: null } },
  '预览与正文不同': { row: { lastAssistantMessage: '上一轮的回答。' } },
  '读取结果属于其他会话': { read: { orcaSessionId: 'orca-2' } },
  '读取结果未证明本轮结束': { read: { state: undefined } },
  'Terminal 不适用宿主时间证据': { row: { kind: 'terminal' } },
})) fallsBack(`时间错位，${name}`, options);

test('宿主核验期间恢复工作：立即取消，不发送也不再读取', async () => {
  const context = await start({ holdHost: true });
  await ticks();
  assert.ok(context.queries().length >= 2, '除标题查询外，还应查询宿主证据');
  const before = context.cli.length;
  context.resume();
  await ticks();
  assert.equal(context.requests.length, 0);
  assert.equal(context.cli.length, before);
  context.worker.stop();
});

// ---- 2. 等待回答与等待授权 ----

test('等待回答：显示具体问题，不带其他消息或工具名', async () => {
  const { card } = await run({ state: 'waiting' });
  assert.match(card.title, /等待回答/);
  assert.ok(card.body.includes(QUESTION));
  assert.equal(card.type, 'warning');
  assert.doesNotMatch(card.title + card.body, /先看一下|请调整报表|Bash/);
});

test('等待授权：显示具体标题', async () => {
  const { card } = await run({ state: 'blocked' });
  assert.match(card.title, /等待授权/);
  assert.ok(card.body.includes(APPROVAL));
  assert.equal(card.type, 'warning');
  assert.doesNotMatch(card.title + card.body, /先看一下|Bash/);
});

test('Orca 的固定授权标题可以显示', async () => {
  for (const title of ['Run a command?', 'Apply file changes?', 'Allow Bash?']) {
    const { card } = await run({ state: 'blocked', entries: [approval(title)] });
    assert.match(card.title, /等待授权/, title);
    assert.ok(card.body.includes(title), title);
  }
});

test('已处理的旧问题不影响当前唯一的待处理项', async () => {
  const { card } = await run({
    state: 'waiting', entries: [question('旧问题要继续吗？', { pending: false }), question()],
  });
  assert.ok(card.body.includes(QUESTION));
  assert.doesNotMatch(card.body, /旧问题/);
});

const CUSTOM = {
  ...TARGET_INPUT,
  preset: 'custom',
  template: JSON.stringify(Object.fromEntries(
    ['event', 'status', 'detail', 'type', 'question', 'replyStatus', 'title', 'body'].map((key) => [key, `{{${key}}}`]),
  )),
};

test('自定义模板：event、status、detail 保持原义，新内容走已有变量', async () => {
  const { card } = await run({ state: 'waiting', target: CUSTOM });
  assert.equal(card.event, 'attention');
  assert.equal(card.status, '需要处理');
  assert.equal(card.detail, '请回到 Orca 继续');
  assert.equal(card.type, 'warning');
  assert.equal(card.replyStatus, '等待回答');
  assert.equal(card.question, QUESTION);
});

test('没有使用回复变量的自定义样式，输出逐字不变', async () => {
  const style = {
    ...DEFAULT_STYLE, preset: 'custom', title: '{{status}}｜{{session}} {{code}}', body: '{{workspace}} {{detail}}',
  };
  for (const state of ['waiting', 'blocked']) {
    const { card } = await run({ state, style });
    assert.deepEqual(card, (await run({ state, style, content: OFF })).card);
  }
});

test('关闭状态识别时仍显示需要处理，只补充具体问题', async () => {
  const { card } = await run({ state: 'waiting', content: { ...ON, detectStatus: false } });
  assert.match(card.title, /需要处理/);
  assert.doesNotMatch(card.title, /等待回答/);
  assert.ok(card.body.includes(QUESTION));
});

const secretTail = `${'报表参数需要确认。'.repeat(60)}\n${['api_', 'key=EXAMPLE_ONLY_000000'].join('')}`;
for (const [name, options] of Object.entries({
  '没有待处理项': { state: 'waiting', entries: [message('要不要我继续？')] },
  '普通文本看似授权请求': { state: 'blocked', entries: [message('需要你授权：是否允许部署？')] },
  '问题已回答': { state: 'waiting', entries: [question(QUESTION, { pending: false })] },
  'pending 不是布尔值': { state: 'waiting', entries: [question(QUESTION, { pending: 'true' })] },
  '两个待回答问题': { state: 'waiting', entries: [question(), question('另一个问题？')] },
  '问题与授权并存': { state: 'blocked', entries: [question(), approval()] },
  '等待状态却只有授权': { state: 'waiting', entries: [approval()] },
  '阻塞状态却只有提问': { state: 'blocked', entries: [question()] },
  '内容被截短': { state: 'waiting', entries: [question(QUESTION, { shortened: true })] },
  '内容为空': { state: 'waiting', entries: [question(' \n ')] },
  '内容类型错误': { state: 'waiting', entries: [question({ text: QUESTION })] },
  '问题尾部有凭据': { state: 'waiting', entries: [question(secretTail)] },
  '授权标题是命令': { state: 'blocked', entries: [approval('rm -rf build')] },
  '授权标题带命令参数': { state: 'blocked', entries: [approval('Allow npm publish --tag beta?')] },
  '授权标题带行内代码': { state: 'blocked', entries: [approval('允许运行 `make deploy` 吗？')] },
  '授权标题带路径': { state: 'blocked', entries: [approval('Allow Edit /home/alice/private.ts?')] },
  '授权标题带网址': { state: 'blocked', entries: [approval('允许访问 https://internal.example.test/a 吗？')] },
  '授权标题带赋值': { state: 'blocked', entries: [approval('允许设置 MODE=release 吗？')] },
  '授权标题带 JSON': { state: 'blocked', entries: [approval('Allow {"command":"ls"}?')] },
  'Terminal 会话': { state: 'waiting', row: { kind: 'terminal' } },
  'CLI 状态已变化': { state: 'waiting', row: { state: 'working' } },
  'CLI 窗格不同': { state: 'waiting', row: { paneKey: 'elsewhere:pane' } },
  'CLI 窗格重复': { state: 'waiting', cliRows: (item) => [item, item] },
  '读取结果属于其他会话': { state: 'waiting', read: { orcaSessionId: 'orca-2' } },
  '读取结果来源不同': { state: 'waiting', read: { source: 'transcript' } },
  '事件没有服务商会话 ID': { state: 'waiting', event: { sessionId: undefined } },
  '事件缺少主 Agent': { state: 'waiting', event: { mainAgent: undefined } },
  '宿主等待时刻不同': { state: 'waiting', host: hostChange({ stateStartedAt: STARTED + 1 }) },
  '宿主会话重复': { state: 'waiting', host: (item) => ({ agents: [item, { ...item }] }) },
  '宿主不可用': { state: 'waiting', host: () => { throw new Error('unavailable'); } },
  '读取后换成新问题': { state: 'waiting', host: hostChangeAfter({ stateStartedAt: STARTED + 5 }) },
  '读取后宿主已恢复': { state: 'waiting', host: hostChangeAfter({ state: 'working' }) },
  '读取后 CLI 已恢复': { state: 'waiting', secondRow: { state: 'working' } },
  '读取后 CLI 会话变化': { state: 'waiting', secondRow: { orcaSessionId: 'orca-2' } },
})) fallsBack(`等待处理，${name}`, options);

test('读取问题期间恢复工作：中止子进程，旧提醒不发送', async () => {
  const context = await start({ state: 'waiting', holdRead: true });
  await ticks();
  const reading = context.cli.find(({ args }) => args[1] === 'read');
  assert.ok(reading, '应已开始读取待处理项');
  context.resume();
  await ticks();
  assert.equal(reading.signal.aborted, true);
  assert.equal(context.requests.length, 0);
  context.worker.stop();
});

test('未开启或分类关闭时，不读 CLI，也不做额外的宿主查询', async () => {
  for (const state of ['done', 'waiting', 'blocked']) {
    for (const content of [OFF, { ...ON, showSummary: false }]) {
      const { cli, queries } = await run({ state, content });
      assert.equal(cli.length, 0);
      assert.ok(queries().length <= 1); // 仅原有的标题查询
    }
    const context = await start({ state, config: { ...CONFIG, attention: false, success: false } });
    await ticks();
    context.worker.stop();
    assert.equal(context.requests.length + context.cli.length + context.calls.filter(
      ([name]) => name !== 'statusBar.update').length, 0);
  }
});

test('问题、授权标题和回复不进入日志、面板、存储、快照或宿主调用', async (t) => {
  const logs = [];
  for (const method of ['log', 'info', 'warn', 'error', 'debug']) {
    t.mock.method(console, method, (...args) => logs.push(args));
  }
  for (const [state, text] of [['done', REPLY], ['waiting', QUESTION], ['blocked', APPROVAL]]) {
    const context = await start({ state });
    await ticks();
    assert.ok(JSON.stringify(context.requests).includes(text), state);
    const visible = JSON.stringify([
      await context.handlers.get('notify.snapshot')(), context.posts, context.calls, [...context.stored], logs,
    ]);
    assert.equal(visible.includes(text), false, state);
    context.worker.stop();
  }
});

// ---- 3. 开发 ID 局部脱敏 ----

const FIELDS = ['reply', 'summary', 'question', 'conclusion', 'topic', 'replyStatus'];
const analyze = (text, options = {}) => analyzeReply(text, { ...ON, ...options }, 'success');
const HEX = /[0-9a-f]{8}/i;

for (const [name, text] of Object.entries({
  UUID: `报表重构已经结束，任务 ID ${UUID}。旧参数保持不变。`,
  '大写 UUID': `报表重构已经结束，任务 ID ${UUID.toUpperCase()}。旧参数保持不变。`,
  '行内代码中的 UUID': `报表重构已经结束，任务是 \`${UUID}\`。旧参数保持不变。`,
  '代码块中的 UUID': `报表重构已经结束。旧参数保持不变。\n\n\`\`\`\n${UUID}\n\`\`\``,
  '中文提交标签': `报表重构已经提交，提交 ${SHA1}。旧参数保持不变。`,
  '英文 commit 标签': `报表重构已经合入，commit ${SHA1}。旧参数保持不变。`,
  'SHA-256 校验值': `报表重构已经打包，SHA-256: ${SHA256}。旧参数保持不变。`,
  '中文校验值': `报表重构已经打包，校验值：${SHA256}。旧参数保持不变。`,
})) {
  test(`脱敏：${name}只隐藏 ID，正文保留`, () => {
    for (const mode of ['rules', 'excerpt']) {
      const result = analyze(text, { mode });
      assert.match(result.reply, /报表重构已经/);
      assert.match(result.reply, /旧参数保持不变/);
      for (const field of FIELDS) assert.doesNotMatch(result[field], HEX, field);
    }
  });
}

test('脱敏先于截断，截断点附近不留下 ID 片段', () => {
  for (let length = 20; length <= 60; length += 1) {
    const result = analyze(`${'表'.repeat(length)} ${UUID} 后续说明。`, { maxChars: 50 });
    assert.notEqual(result.reply, '');
    for (const field of FIELDS) assert.doesNotMatch(result[field], /3f2b|9a4e|4b7f/i);
  }
});

const EMPTY = Object.fromEntries(FIELDS.map((field) => [field, '']));
for (const [name, text] of Object.entries({
  'token 后的 UUID': `处理结束。token: ${UUID}`,
  '无分隔符 token 后的 UUID': `处理结束。session token ${UUID}`,
  '括号中的密钥': `处理结束。密钥（${UUID}）`,
  '上一行说明是令牌': `处理结束。访问令牌如下：\n${UUID}`,
  'Bearer UUID': `处理结束。${['Bear', 'er'].join('')} ${UUID}`,
  '带密钥前缀的 UUID': `处理结束。${['sk', UUID].join('-')}`,
  '没有标签的 40 位十六进制': `处理结束。${SHA1}`,
  '没有标签的 64 位十六进制': `处理结束。${SHA256}`,
  '有提交标签但不是十六进制': `处理结束。commit ${'Zx9Kq2Lm7P'.repeat(4)}`,
  '有提交标签但长度不对': `处理结束。commit ${SHA1}abc`,
  '凭据写成提交值': `处理结束。访问密钥的 commit ${SHA1}`,
  'ID 正常但尾部有密码': `任务 ID ${UUID}。\n${'说明。'.repeat(300)}\n${['pass', 'word=EXAMPLE_ONLY'].join('')}`,
  'ID 正常但尾部有邮箱': `提交 ${SHA1}。\n联系 ${['someone', 'example.com'].join('@')}`,
  'ID 正常但尾部有未知长 token': `任务 ID ${UUID}。\n${'Zx9Kq2Lm7P'.repeat(4)}`,
})) {
  test(`拒绝：${name}`, () => assert.deepEqual(analyze(text), EMPTY));
}

test('链接或更长标识中的 UUID 不外泄，是否保留其余正文不限', () => {
  for (const text of [`处理结束。https://api.example.test/cb?id=${UUID}`, `处理结束。x${UUID}`, `处理结束。${UUID}_x`]) {
    const result = analyze(text);
    for (const field of FIELDS) assert.doesNotMatch(result[field], HEX, text);
  }
});

test('全链路：带 UUID 的报告可发送，ID 不出现在任何变量中', async () => {
  const target = {
    ...TARGET_INPUT, preset: 'custom',
    template: JSON.stringify(Object.fromEntries([...FIELDS, 'title', 'body'].map((key) => [key, `{{${key}}}`]))),
  };
  const { card } = await run({ target, entries: [message(`${REPLY}任务 ID ${UUID}。`)] });
  assert.match(card.body, /报表导出已改为分页查询/);
  assert.doesNotMatch(JSON.stringify(card), /3f2b8c1d|5d6e7f8a/i);
});

test('等待回答的问题同样只隐藏 ID', async () => {
  const { card } = await run({ state: 'waiting', entries: [question(`任务 ${UUID} 要继续吗？`)] });
  assert.match(card.title, /等待回答/);
  assert.match(card.body, /要继续吗？/);
  assert.doesNotMatch(card.title + card.body, HEX);
});

// ---- 4. 工具后回复 ----
// agent read 的条目不带轮次。以下前两种的 CLI 输出完全相同，因此无法区分，只能一律回退。

for (const [name, entries] of [
  ['本轮回复后还有工具', [message('请调整', 'user'), message(REPLY), tool()]],
  ['Agent 自行开始的新一轮只有工具，前面是上一轮回复', [message('请调整', 'user'), message(REPLY), tool()]],
  ['回复后有多个工具', [message(REPLY), tool('Read'), tool('TodoWrite')]],
  ['工具后是用户消息', [message(REPLY), tool(), message('继续', 'user')]],
]) fallsBack(`工具结尾，${name}`, { entries });

test('回退：工具结尾时，时间与接收完全相同也不向前查找', async () => {
  const { card, cli } = await run({ entries: [message(REPLY), tool()], row: { updatedAt: RECEIVED } });
  assert.doesNotMatch(card.body, /分页查询/);
  for (const { args } of cli.filter((item) => item.args[1] === 'read')) {
    assert.equal(args[args.indexOf('--limit') + 1], '1');
  }
});

test('工具之后又有最终回复时正常读取', async () => {
  const { card } = await run({ entries: [message('先运行检查。'), tool(), message(REPLY)] });
  assert.match(card.body, /报表导出已改为分页查询/);
  assert.doesNotMatch(card.body, /先运行检查/);
});

// ---- 5. 工作区与会话名称 ----

const INPUT = { workspace: 'Report', agent: 'claude', code: '7A3F', kind: 'success', seconds: 5, now: RECEIVED };
const show = (change, style) => variables({ ...INPUT, ...change }, style, ON);
/** 允许把可能组成 Markdown 的半角符号换成全角或方头括号。 */
const plain = (text) => text.normalize('NFKC').replaceAll('【', '[').replaceAll('】', ']');

test('工作区显示括号等常用符号', () => {
  for (const workspace of ['Report (Stable)', '报表（第二版）', '[Demo] 报表 + 账单', 'R&D 工具', '报表 #3：导出', '报表, 账单!']) {
    assert.equal(plain(show({ workspace }).workspace), plain(workspace));
  }
});

test('长工作区名截断显示，不整体丢弃', () => {
  for (const workspace of ['中'.repeat(60), 'feature-report-aggregate-refactor-and-scheduler-checks', `报表 ${'账单 '.repeat(20)}`]) {
    const shown = show({ workspace }).workspace;
    assert.ok(shown.startsWith(workspace.slice(0, 20)), workspace);
    assert.ok(shown.endsWith('…'), workspace);
    assert.ok([...shown].length <= 40, workspace);
  }
});

test('拒绝：工作区名含路径、凭据或标记，包括截断范围之外', () => {
  const long = '报表工作区 '.repeat(12);
  for (const tail of [
    'C:\\Users\\alice\\proj', '/home/alice/proj', '~/alice', 'src/alice/proj', ['api_', 'key=alice0000'].join(''),
    ['密码', '：alice'].join(''), ['alice', 'example.com'].join('@'), 'https://alice.example.test', '[alice](x)',
    '<at id=alice>', 'alice&#60;', '@所有人 alice', '`alice`', 'Zx9Kq2Lm7P'.repeat(4), SHA1, 'alice\nx',
  ]) {
    for (const workspace of [tail, `${long}${tail}`]) assert.equal(show({ workspace }).workspace, '工作区', workspace);
  }
});

test('含括号的名称不会让已有自定义样式发送失败', () => {
  for (const [workspace, body] of [['报表 [1]', '{{workspace}}: {{code}}'], ['报表 [1]', '{{workspace}}({{code}})'],
    ['(beta) 报表', '[x]{{workspace}}'], ['R&D', '{{workspace}};']]) {
    const style = { ...DEFAULT_STYLE, preset: 'custom', title: '通知', body };
    assert.match(show({ workspace }, style).body, /报表|D/);
  }
});

test('会话名显示常用符号，长标题截断', () => {
  for (const session of ['[WIP] 报表修复（第二轮）', 'CI/CD 报表检查', '报表 & 账单对比']) {
    assert.equal(plain(show({ session }).session), plain(session));
  }
  const long = show({ session: '报表导出修复与参数整理'.repeat(8) }).session;
  assert.ok(long.startsWith('报表导出修复') && long.endsWith('…'));
});

test('拒绝：会话名含路径或凭据，包括截断范围之外', () => {
  for (const tail of ['/home/alice/a.ts', 'C:\\Users\\alice', 'src/alice/a.ts', ['tok', 'en=alice'].join(''), UUID]) {
    for (const session of [`修改 ${tail}`, `${'报表修复 '.repeat(20)}${tail}`]) {
      const card = show({ session });
      assert.equal(card.session, 'Claude', session);
      assert.doesNotMatch(card.title + card.body, /alice|3f2b8c1d/);
    }
  }
});

const lookup = (responses, showTitle = true) => {
  const calls = [];
  const host = {
    call: async (name, params) => {
      calls.push([name, params]);
      return responses[name];
    },
  };
  const payload = { workspaceId: RAW_ID, workspaceListId: LIST_ID, paneKey: PANE, sessionId: PROVIDER_ID };
  return sessionContext(host, payload, showTitle, 'salt', new AbortController().signal)
    .then((result) => ({ ...result, calls }));
};
const past = (title, change = {}) => ({
  workspaceId: LIST_ID, sessionId: PROVIDER_ID, agent: 'claude', title, ...change,
});
const agentRow = (change = {}) => ({
  terminalId: null, title: null, agent: 'claude', state: 'done', stateStartedAt: STARTED,
  sessionId: PROVIDER_ID, task: null, ...change,
});

test('历史中同一会话重复出现但标题一致时，采用该标题', async () => {
  const result = await lookup({
    'agents.list': { agents: [agentRow()] },
    'agent.listSessions': { sessions: [past('报表导出修复'), past('报表导出修复')] },
  });
  assert.equal(result.session, '报表导出修复');
});

test('没有历史标题时，使用同一会话的已派发任务标题', async () => {
  const result = await lookup({
    'agents.list': { agents: [agentRow({ task: { title: '报表导出修复' } })] },
    'agent.listSessions': { sessions: [] },
  });
  assert.equal(result.session, '报表导出修复');
});

test('会话名不取自冲突记录、其他会话或其他工作区', async () => {
  for (const [sessions, agents] of [
    [[past('标题一'), past('标题二')], [agentRow()]],
    [[past('别处', { workspaceId: 'identity:other' })], [agentRow()]],
    [[past('别处', { sessionId: 'provider-2' })], [agentRow({ sessionId: 'provider-2', task: { title: '别处' } })]],
    [[], [agentRow({ task: { title: '甲' } }), agentRow({ task: { title: '乙' } })]],
  ]) {
    const result = await lookup({ 'agents.list': { agents }, 'agent.listSessions': { sessions } });
    assert.equal(result.session, '');
    for (const [name, params] of result.calls) {
      if (name !== 'workspace.list') assert.equal(params.workspaceId, LIST_ID);
    }
  }
});

test('隐藏标题时不查历史，任何来源的标题都不返回', async () => {
  const result = await lookup({
    'agents.list': { agents: [agentRow({ title: '终端标题', task: { title: '任务标题' } })] },
    'agent.listSessions': { sessions: [past('历史标题')] },
  }, false);
  assert.equal(result.session, '');
  assert.equal(result.calls.some(([name]) => name === 'agent.listSessions'), false);
  const hidden = show({ session: '历史标题' }, { ...DEFAULT_STYLE, showTitle: false });
  assert.doesNotMatch(hidden.title + hidden.body, /历史标题/);
});
