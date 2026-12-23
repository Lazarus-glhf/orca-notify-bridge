import assert from 'node:assert/strict';
import { test } from 'node:test';

import { readReply } from '../src/reply-source.mjs';

const AT = 1_800_000_000_123;
const ID = 'repo-1::C:\\work\\my app';
const CLI = 'C:\\Apps\\Orca\\resources\\bin\\orca.exe';
const payload = {
  workspaceId: ID, paneKey: 'tab-1:pane-1', receivedAt: AT, sessionId: 'provider-1', state: 'done',
};
const row = {
  worktreeId: ID, paneKey: 'tab-1:pane-1', agent: 'claude', state: 'done', updatedAt: AT,
  orcaSessionId: 'orca-1', lastAssistantMessage: '本轮回复', kind: 'terminal', title: '标题',
};
const reply = (agents, extra = {}) => JSON.stringify({
  ok: true, result: { agents, truncated: false, ...extra },
});

/** 全部依赖都是假的；respond 返回标准输出、抛错，或返回 undefined 表示一直不结束。 */
const transcript = (changes = {}) => JSON.stringify({ ok: true, result: {
  orcaSessionId: row.orcaSessionId, agent: row.agent, kind: 'terminal', source: 'transcript',
  state: 'done', limited: true, entries: [{ kind: 'message', role: 'assistant', text: '本轮回复' }], ...changes,
} });
function setup(respond = () => reply([row]), overrides = {}, read = transcript()) {
  const calls = [];
  const checked = [];
  const options = {
    platform: 'win32',
    electron: true,
    execPath: 'C:\\Apps\\Orca\\Orca.exe',
    resourcesPath: 'C:\\Apps\\Orca\\resources',
    env: { SystemRoot: 'C:\\Windows' },
    lstat: async (file) => {
      checked.push(file);
      return { isFile: () => true };
    },
    execFile: (file, args, execOptions, callback) => {
      calls.push({ file, args, options: execOptions });
      const stdout = args[1] === 'read' ? read : respond(args, calls.length);
      if (stdout !== undefined) queueMicrotask(() => callback(null, stdout, ''));
    },
    ...overrides,
  };
  return { calls, checked, options };
}

const signal = () => new AbortController().signal;

test('唯一匹配时只返回正文，参数和执行选项固定', async () => {
  const other = { ...row, paneKey: 'tab-2:pane-1', lastAssistantMessage: '其他会话' };
  const { calls, checked, options } = setup(() => reply([other, row]), {
    env: { SystemRoot: 'C:\\Windows', electron_run_as_node: '1', Node_Options: '--require x' },
  });
  assert.equal(await readReply(payload, signal(), options), '本轮回复');
  assert.deepEqual(checked, [CLI]);
  assert.equal(calls.length, 2);
  assert.deepEqual(calls[1].args, ['agent', 'read', 'orca_session_id:orca-1', '--limit', '1', '--json']);
  const [call] = calls;
  assert.equal(call.file, CLI);
  assert.deepEqual(call.args, ['agent', 'list', '--worktree', `id:${ID}`, '--json']);
  assert.equal(call.options.shell, false);
  assert.equal(call.options.windowsHide, true);
  assert.equal(call.options.cwd, 'C:\\Apps\\Orca\\resources\\bin');
  assert.equal(call.options.timeout, 5000);
  assert.equal(call.options.maxBuffer, 1024 * 1024);
  assert.ok(call.options.signal instanceof AbortSignal);
  assert.deepEqual(call.options.env, { SystemRoot: 'C:\\Windows' });
});

test('任一匹配条件不符都返回空，不回退到最新一条', async () => {
  const cases = {
    工作区: { worktreeId: 'other' },
    窗格: { paneKey: 'tab-9:pane-9' },
    仍在运行: { state: 'working' },
    上一轮: { updatedAt: AT - 1 },
    下一轮: { updatedAt: AT + 1 },
    时间类型: { updatedAt: String(AT) },
    缺少会话: { orcaSessionId: undefined },
    空会话: { orcaSessionId: '' },
    缺少正文: { lastAssistantMessage: undefined },
    正文类型: { lastAssistantMessage: { text: 'x' } },
    空白正文: { lastAssistantMessage: ' \n ' },
    疑似截断: { lastAssistantMessage: '前半段…' },
    疑似截断点号: { lastAssistantMessage: 'first half...\n' },
  };
  for (const [name, change] of Object.entries(cases)) {
    const { calls, options } = setup(() => reply([{ ...row, ...change }]));
    assert.equal(await readReply(payload, signal(), options), '', name);
    assert.equal(calls.length, 1, name); // 不调用 agent read
  }
});

test('匹配不唯一或列表不完整时返回空', async () => {
  for (const stdout of [
    reply([row, { ...row, orcaSessionId: 'orca-2' }]),
    reply([row, { ...row, orcaSessionId: undefined }]),
    reply([row], { truncated: true }),
    reply([row], { truncated: undefined }),
  ]) {
    const { options } = setup(() => stdout);
    assert.equal(await readReply(payload, signal(), options), '');
  }
});

test('响应格式异常时返回空', async () => {
  for (const stdout of ['', 'not json', 'null', '[]', '{"ok":true}',
    JSON.stringify({ ok: false, result: { agents: [row], truncated: false } }),
    reply({}), reply([null])]) {
    const { options } = setup(() => stdout);
    assert.equal(await readReply(payload, signal(), options), '', stdout);
  }
});

test('服务商会话 ID 不参与匹配', async () => {
  for (const sessionId of [undefined, 'orca-1', 'provider-2']) {
    const { options } = setup();
    assert.equal(await readReply({ ...payload, sessionId }, signal(), options), '本轮回复');
  }
});

test('不使用另一个命名空间的工作区 ID 捞取回复', async () => {
  const { options, calls } = setup();
  assert.equal(await readReply({ ...payload, workspaceId: 'ws-1', workspaceListId: ID }, signal(), options), '');
  assert.equal(calls.length, 1);
});

test('核对最新消息角色、会话、正文和轮次状态，拒绝工具与截断文本', async () => {
  const message = {kind:'message',role:'assistant',text:'本轮回复'};
  for (const changes of [{state:'working'}, {state:undefined}, {agent:'other'}, {orcaSessionId:'other'},
    {source:'chat'}, {kind:'chat'}, {entries:[]}, {entries:[message,message]},
    ...[{role:'user'}, {kind:'tool'}, {text:'下一轮'}, {tools:[{}]}, {shortened:true}].map(
      part => ({ entries: [{ ...message, ...part }] }))]) {
    const { options } = setup(undefined, {}, transcript(changes));
    assert.equal(await readReply(payload, signal(), options), '');
  }
});

test('AOT 宿主和正式聊天记录', async () => {
  const { options, calls } = setup(() => reply([{...row,kind:'chat'}]), {
    electron:false, bun:true, execPath:'C:\\Orca\\runtime\\bun-aot\\1.5\\orca-runtime.exe',
    env:{ORCA_APP_RESOURCES_PATH:'C:\\Apps\\Orca\\resources'},
  }, transcript({kind:'chat',source:'chat'}));
  assert.equal(await readReply(payload, signal(), options), '本轮回复');
  assert.equal(calls[0].file, CLI);
});

test('Chat 预览被截断时，重核要求主机不变', async () => {
  const text = '镜头检查。'.repeat(60);
  const chat = { ...row, kind: 'chat', hostId: 'local', lastAssistantMessage: text.slice(0, 200) };
  const read = transcript({ kind: 'chat', source: 'chat', entries: [{ kind: 'message', role: 'assistant', text }] });
  for (const [change, expected] of [[{}, text], [{ hostId: 'ssh:other' }, ''], [{ hostId: undefined }, '']]) {
    const { calls, options } = setup((args, count) => reply([count === 1 ? chat : { ...chat, ...change }]), {}, read);
    assert.equal(await readReply(payload, signal(), options), expected, JSON.stringify(change));
    assert.equal(calls.length, 3);
  }
});

test('Chat 预览遵循 Orca 的扫描上限', async () => {
  const text = `甲${'\n'.repeat(1700)}乙`; // Orca 只扫描前 1664 个单元，预览为「甲」
  const read = transcript({ kind: 'chat', source: 'chat', entries: [{ kind: 'message', role: 'assistant', text }] });
  for (const [lastAssistantMessage, expected] of [['甲', text], ['甲 ', '']]) {
    const { options } = setup(() => reply([{ ...row, kind: 'chat', lastAssistantMessage }]), {}, read);
    assert.equal(await readReply(payload, signal(), options), expected);
  }
});

test('形似选项的工作区 ID 只能作为选择器的值', async () => {
  const { calls, options } = setup(() => reply([]));
  await readReply({ ...payload, workspaceId: '--help & calc' }, signal(), options);
  assert.deepEqual(calls[0].args, ['agent', 'list', '--worktree', 'id:--help & calc', '--json']);
});

test('事件无效时返回空且不启动进程', async () => {
  for (const input of [
    null, undefined, 'x', {},
    { ...payload, workspaceId: undefined },
    { ...payload, workspaceId: 'a\nb' },
    { ...payload, workspaceId: 'x'.repeat(513) },
    { ...payload, paneKey: '' },
    { ...payload, receivedAt: String(AT) },
    { ...payload, receivedAt: NaN },
    { ...payload, state: 'working' },
    { ...payload, mainAgent: { state: 'working' } },
  ]) {
    const { calls, options } = setup();
    assert.equal(await readReply(input, signal(), options), '');
    assert.equal(calls.length, 0);
  }
});

test('以 mainAgent 的状态为准', async () => {
  const { options } = setup();
  const input = { ...payload, state: 'working', mainAgent: { state: 'done' } };
  assert.equal(await readReply(input, signal(), options), '本轮回复');
});

test('非官方环境不检查文件也不启动进程', async () => {
  for (const change of [
    { platform: 'linux' },
    { platform: 'darwin' },
    { electron: false },
    { execPath: 'C:\\nodejs\\node.exe' },
    { execPath: 'C:\\Apps\\Orca\\orca.cmd' },
    { execPath: 'Orca.exe' },
    { execPath: '.\\Orca.exe' },
    { execPath: '\\\\server\\share\\Orca.exe' },
    { resourcesPath: 'D:\\fake\\resources' },
    { resourcesPath: 'resources' },
    { resourcesPath: 42 },
  ]) {
    const { calls, checked, options } = setup(undefined, change);
    assert.equal(await readReply(payload, signal(), options), '', JSON.stringify(change));
    assert.equal(calls.length + checked.length, 0, JSON.stringify(change));
  }
});

test('resourcesPath 缺失或仅大小写不同时仍可定位', async () => {
  for (const resourcesPath of [null, 'c:\\apps\\orca\\Resources\\']) {
    const { calls, options } = setup(undefined, { resourcesPath });
    assert.equal(await readReply(payload, signal(), options), '本轮回复');
    assert.equal(calls[0].file, CLI);
  }
});

test('官方程序不存在或不是普通文件时返回空', async () => {
  for (const lstat of [
    async () => { throw new Error('ENOENT'); },
    async () => ({ isFile: () => false }),
  ]) {
    const { calls, options } = setup(undefined, { lstat });
    assert.equal(await readReply(payload, signal(), options), '');
    assert.equal(calls.length, 0);
  }
});

test('执行失败时返回空，即使带有可用输出', async () => {
  for (const execFile of [
    () => { throw new Error('spawn'); },
    (file, args, options, callback) => {
      queueMicrotask(() => callback(new Error('maxBuffer'), reply([row]), '机密'));
    },
  ]) {
    const { options } = setup(undefined, { execFile });
    assert.equal(await readReply(payload, signal(), options), '');
  }
});

test('子进程一直不结束时按总时限返回并中止', async () => {
  const { calls, options } = setup(() => undefined, { timeoutMs: 10 });
  assert.equal(await readReply(payload, signal(), options), '');
  assert.equal(calls[0].options.signal.aborted, true);
});

test('调用前已取消则不启动，运行中取消立即返回', async () => {
  const before = setup();
  assert.equal(await readReply(payload, AbortSignal.abort(), before.options), '');
  assert.equal(before.calls.length, 0);

  const controller = new AbortController();
  const input = { ...payload, workspaceListId: 'ws-2' };
  const running = setup(() => { queueMicrotask(() => controller.abort()); });
  assert.equal(await readReply(input, controller.signal, running.options), '');
  assert.equal(running.calls.length, 1); // 取消后不再尝试第二个 ID
  assert.equal(running.calls[0].options.signal.aborted, true);
});

test('检查文件期间取消则不启动进程', async () => {
  const controller = new AbortController();
  const { calls, options } = setup(undefined, {
    lstat: async () => {
      controller.abort();
      return { isFile: () => true };
    },
  });
  assert.equal(await readReply(payload, controller.signal, options), '');
  assert.equal(calls.length, 0);
});

test('关闭子进程的标准输入并忽略其错误', async () => {
  const events = [];
  const { options } = setup(undefined, {
    execFile: (file, args, execOptions, callback) => {
      queueMicrotask(() => callback(null, args[1] === 'read' ? transcript() : reply([row]), ''));
      return { stdin: { on: (name) => events.push(name), end: () => events.push('end') } };
    },
  });
  assert.equal(await readReply(payload, signal(), options), '本轮回复');
  assert.deepEqual(events, ['error', 'end', 'error', 'end']);
});
