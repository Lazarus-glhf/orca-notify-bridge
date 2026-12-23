import assert from 'node:assert/strict';
import { test } from 'node:test';

import { renderCard, safeTitle, variables } from '../src/card.mjs';
import { DEFAULT_CONTENT, analyzePrompt, analyzeReply } from '../src/content.mjs';
import { readPrompt, readReply } from '../src/reply-source.mjs';
import { DEFAULT_STYLE } from '../src/style.mjs';
import { normalizeTarget } from '../src/transport.mjs';
import { createWorker } from '../src/worker.mjs';

// notification-v7.test.mjs 的补充：重读一次、待处理项的边界、会话 ID 来源、ID 上下文和名称。全部为虚构数据。

const STARTED = 1_800_000_000_000;
const RECEIVED = STARTED + 40;
const REPLY = '镜头碰撞已改为射线检测。';
const QUESTION = '要保留旧接口吗？';
const UUID = '3f2b8c1d-9a4e-4b7f-8c21-5d6e7f8a9b0c';
const SHA1 = 'a1b2c3d4e5'.repeat(4);
const ON = { ...DEFAULT_CONTENT, enabled: true };

const message = (text, role = 'assistant') => ({ kind: 'message', role, text });
const tool = { kind: 'tool', name: 'Bash', state: 'completed' };
const ask = (extra) => ({ kind: 'question', text: QUESTION, pending: true, ...extra });

/** reads 依次给出每次读取的结果；list 与 host 收到此前完成的读取次数，返回该行的变化。 */
async function run(reader, { state = 'done', reads, list = () => ({}), host = () => ({}), row, event } = {}) {
  const calls = [];
  let count = 0;
  const listed = {
    worktreeId: 'w', paneKey: 'p', kind: 'chat', agent: 'claude', state, hostId: 'local',
    orcaSessionId: 'orca-1', updatedAt: STARTED + 15, lastAssistantMessage: REPLY, ...row,
  };
  const payload = {
    workspaceId: 'w', paneKey: 'p', sessionId: 'provider-1', state, receivedAt: RECEIVED,
    mainAgent: { state, stateStartedAt: STARTED, ...(state === 'done' && { outcome: 'success' }) }, ...event,
  };
  const value = await reader(payload, new AbortController().signal, {
    platform: 'win32', electron: true, bun: false, env: {},
    execPath: 'C:\\Orca\\Orca.exe', resourcesPath: 'C:\\Orca\\resources',
    lstat: async () => ({ isFile: () => true }),
    listAgents: async () => {
      calls.push('host');
      return { agents: [{ agent: 'claude', state, stateStartedAt: STARTED, sessionId: 'provider-1', ...host(count) }] };
    },
    execFile(file, args, options, callback) {
      let result;
      if (args[1] === 'list') {
        calls.push('list');
        result = { agents: [{ ...listed, ...list(count) }], truncated: false };
      } else {
        calls.push(`read ${args[args.indexOf('--limit') + 1]}`);
        result = {
          orcaSessionId: 'orca-1', agent: 'claude', kind: listed.kind,
          source: listed.kind === 'chat' ? 'chat' : 'transcript', limited: true,
          ...reads[Math.min(count, reads.length - 1)],
        };
        count += 1;
      }
      queueMicrotask(() => callback(null, JSON.stringify({ ok: true, result }), ''));
    },
  });
  return { value, calls };
}

// ---- 日志稍晚落盘时重读一次 ----

const DONE = { state: 'done', entries: [message(REPLY)] };
const ONCE = ['list', 'host', 'read 1', 'list', 'host'];
const TWICE = [...ONCE, 'read 1', 'list', 'host'];

for (const [name, first] of [
  ['末条是工具', { entries: [tool] }],
  ['回复已在但轮次未结束', { entries: [message(REPLY)] }],
]) {
  test(`重读：${name}，核验同一轮后只再读最后一条`, async () => {
    const { value, calls } = await run(readReply, { reads: [first, DONE] });
    assert.equal(value, REPLY);
    assert.deepEqual(calls, TWICE);
  });
}

test('重读：时间已相符的 Chat 同样须有宿主证据', async () => {
  const reads = [{ entries: [tool] }, DONE];
  const row = { updatedAt: RECEIVED };
  assert.equal((await run(readReply, { reads, row })).value, REPLY);
  const denied = await run(readReply, { reads, row, host: () => ({ sessionId: 'provider-2' }) });
  assert.equal(denied.value, '');
  assert.equal(denied.calls.filter((name) => name === 'read 1').length, 1);
});

for (const [name, options, reads] of [
  ['仍是工具，最多读两次', {}, 2],
  ['重读得到其他回答', { reads: [{ entries: [tool] }, { state: 'done', entries: [message('上一轮的回答。')] }] }, 2],
  ['重读后仍未结束', { reads: [{ entries: [tool] }, { entries: [message(REPLY)] }] }, 2],
  ['重读前预览变化', { list: (count) => (count ? { lastAssistantMessage: '下一轮。' } : {}) }, 1],
  ['重读前进入下一轮', { host: (count) => (count ? { stateStartedAt: STARTED + 9 } : {}) }, 1],
  ['重读后进入下一轮', { reads: [{ entries: [tool] }, DONE], host: (count) => (count > 1 ? { state: 'working' } : {}) }, 2],
  ['重读后时间变化', { reads: [{ entries: [tool] }, DONE], list: (count) => (count > 1 ? { updatedAt: RECEIVED } : {}) }, 2],
  ['新一轮已开始，不重读', { reads: [{ state: 'working', entries: [tool] }, DONE] }, 1],
  ['末条是用户消息，不重读', { reads: [{ entries: [message('继续', 'user')] }, DONE] }, 1],
  ['Terminal 不重读', { reads: [{ entries: [tool] }, DONE], row: { kind: 'terminal', updatedAt: RECEIVED } }, 1],
]) {
  test(`重读回退：${name}`, async () => {
    const { value, calls } = await run(readReply, { reads: [{ entries: [tool] }], ...options });
    assert.equal(value, '');
    assert.equal(calls.filter((item) => item === 'read 1').length, reads);
  });
}

// ---- 待处理项 ----

test('待处理项：前后各核对一次列表和宿主，只读一次', async () => {
  const { value, calls } = await run(readPrompt, { state: 'waiting', reads: [{ entries: [ask(), tool] }] });
  assert.deepEqual(value, { kind: 'question', text: QUESTION });
  assert.deepEqual(calls, ['list', 'host', 'read 20', 'list', 'host']);
});

for (const [name, reads, options] of [
  ['其后有用户消息', { entries: [ask(), message('换个做法', 'user')] }],
  ['其后清除了上下文', { entries: [ask(), message('Context cleared', 'system')] }],
  ['其后出错', { entries: [ask(), { kind: 'error', text: '连接中断' }] }],
  ['其后有未知条目', { entries: [ask(), null] }],
  ['另一待处理项的标记无效', { entries: [{ kind: 'approval', text: '允许修改吗？' }, ask()] }],
  ['读取状态为运行中', { state: 'working', entries: [ask()] }],
  ['读取状态为已结束', { state: 'done', entries: [ask()] }],
  ['主 Agent 与合并状态不同', { entries: [ask()] },
    { event: { mainAgent: { state: 'blocked', stateStartedAt: STARTED } } }],
  ['读取后预览变化', { entries: [ask()] }, { list: (count) => (count ? { lastAssistantMessage: '新内容' } : {}) }],
]) {
  test(`待处理项回退：${name}`, async () => {
    assert.equal((await run(readPrompt, { state: 'waiting', reads: [reads], ...options })).value, null);
  });
}

test('授权标题只接受固定标题、单个工具名和纯中文问句', () => {
  const show = (text) => analyzePrompt({ kind: 'approval', text }, ON).question;
  for (const text of ['Approve this action?', 'Allow this tool call?', 'Allow mcp__github__create_issue?', '是否允许修改配置？']) {
    assert.equal(show(text), text);
  }
  for (const text of ['ls', 'Allow ls -la?', 'Allow a.sh?', '允许运行 ls 吗？', '允许修改\n配置吗？', '修改配置', `Allow ${SHA1}?`]) {
    assert.equal(show(text), '', text);
  }
});

test('问题遵守字数上限、摘录模式和开关，不影响其他事件', () => {
  const input = {
    workspace: 'Camera', agent: 'claude', code: '7A3F', seconds: 5, now: RECEIVED,
    prompt: { kind: 'question', text: `${'镜头'.repeat(80)}要保留吗？` },
  };
  const long = variables({ ...input, kind: 'attention' }, DEFAULT_STYLE, { ...ON, maxChars: 50 });
  assert.equal([...long.question].length, 50);
  const excerpt = variables({ ...input, kind: 'attention', prompt: ask() }, DEFAULT_STYLE, { ...ON, mode: 'excerpt' });
  assert.equal(excerpt.body.split(QUESTION).length, 2);
  for (const [kind, content] of [['attention', DEFAULT_CONTENT], ['attention', { ...ON, showSummary: false }],
    ['success', ON], ['failure', ON]]) {
    assert.deepEqual(renderCard({ ...input, kind }, undefined, DEFAULT_STYLE, content),
      renderCard({ ...input, kind, prompt: undefined }, undefined, DEFAULT_STYLE, content));
  }
});

// ---- 会话 ID 来源 ----

test('结束事件没有会话 ID 时，读取不使用本轮早先事件的 ID', async () => {
  for (const [state, name] of [['done', 'readReply'], ['waiting', 'readPrompt']]) {
    const seen = [];
    const handlers = new Map();
    const register = (key, handler) => { handlers.set(key, handler); return { dispose() {} }; };
    const stored = new Map(Object.entries({
      config: { enabled: true, attention: true, success: true, failure: true, cancelled: true, neutral: true },
      policy: { mode: 'always', orcaMinutes: 3, systemMinutes: 3 }, content: ON,
    }));
    const target = normalizeTarget({ preset: 'apprise', url: 'https://notify.example.test/inbox', headers: '{}' });
    const worker = createWorker({
      events: { on: register }, commands: { register }, panels: { handle: register, post() {} },
      storage: { get: async (key) => stored.get(key), set: async () => {} },
      secrets: { get: async () => JSON.stringify(target) },
      host: { call: async () => undefined },
    }, {
      now: () => RECEIVED,
      readReply: async () => '', readPrompt: async () => null,
      [name]: async (payload) => { seen.push(payload.sessionId); return null; },
      fetch: async () => new Response('{}'),
    });
    await worker.start();
    const base = { workspaceId: 'w', paneKey: 'p' };
    const emit = handlers.get('agent.status.changed');
    emit({ ...base, sessionId: 'provider-1', state: 'working', receivedAt: STARTED });
    emit({ ...base, state, receivedAt: RECEIVED, mainAgent: { state, outcome: 'success', stateStartedAt: STARTED } });
    await new Promise((resolve) => { setImmediate(resolve); });
    worker.stop();
    assert.deepEqual(seen, [undefined], state);
  }
});

// ---- 开发 ID ----

test('凭据字样在 ID 之后，或 ID 位于路径、赋值中时，整条放弃', () => {
  for (const text of [
    `处理结束。${UUID} 是新的 API key。`, `处理结束。${UUID}（访问令牌）`, `处理结束。key ${UUID}`,
    `处理结束。ID=${UUID}`, `处理结束。/data/${UUID}/a.ts`, `处理结束。commit ${SHA1}/x`,
    `处理结束。commit ${SHA1} ${SHA1}`,
  ]) assert.equal(analyzeReply(text, ON, 'success').reply, '', text);
});

test('同一回复中的多个开发 ID 全部隐藏', () => {
  const { reply } = analyzeReply(`已合入 commit ${SHA1}，任务 ${UUID} 和 ${UUID} 结束。`, ON, 'success');
  assert.equal(reply.split('【已隐藏】').length, 4);
  assert.doesNotMatch(reply, /[0-9a-f]{8}/i);
});

// ---- 名称 ----

test('会话名重复处理结果不变，斜杠只放行缩写和分数', () => {
  for (const title of ['[WIP] 镜头 (第二轮)', '镜头碰撞修复与参数整理'.repeat(4), 'fix(camera): 碰撞 3/5']) {
    const once = safeTitle(title);
    assert.notEqual(once, '');
    assert.equal(safeTitle(once), once);
  }
  for (const title of ['src/alice', '修改 a/b.ts', '/CI/CD', 'CI/CD/alice', '用户/文档']) {
    assert.equal(safeTitle(title), '', title);
  }
});
