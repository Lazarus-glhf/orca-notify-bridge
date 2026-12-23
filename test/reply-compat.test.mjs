import assert from 'node:assert/strict';
import { test } from 'node:test';

import { renderCard } from '../src/card.mjs';
import { DEFAULT_CONTENT } from '../src/content.mjs';
import { readReply } from '../src/reply-source.mjs';
import { DEFAULT_STYLE } from '../src/style.mjs';

// Orca 的列表对两类会话给出不同的预览：Chat（含 Bot）是单行、最多 200 个 UTF-16 单元，
// Terminal 保留换行、最多 8000。Chat 行的 updatedAt 来自会话日志，事件的 receivedAt 是主机观察时间。

const RECEIVED = 1_800_000_000_123;
const SETTLED = RECEIVED - 37;
const WORKSPACE = 'repo-1::C:\\work\\camera';
const PANE = 'structured-agent-session-s1:00000000-0000-4000-a000-000000000000';

const EVENT = { workspaceId: WORKSPACE, paneKey: PANE, receivedAt: RECEIVED, state: 'done' };
/** 原生 Chat 的本轮证据：主 Agent 成功结束，结束时间与列表行一致。 */
const SETTLED_EVENT = { mainAgent: { state: 'done', outcome: 'success', stateStartedAt: SETTLED } };
const SETTLED_ROW = { updatedAt: SETTLED };

const CARD = {
  workspace: 'Camera', session: 'Claude', agent: 'claude', code: '2E3B',
  seconds: 14, now: Date.UTC(2026, 11, 22, 12, 45), kind: 'success',
};
const ENABLED = { ...DEFAULT_CONTENT, enabled: true };
const render = (replyText) => renderCard({ ...CARD, replyText }, undefined, DEFAULT_STYLE, ENABLED);

/** 按 Orca 的规则生成 Chat 预览：只折叠换行，其他空白原样保留，不留下半个代理对。 */
function chatPreview(text) {
  const line = text.trimStart().replace(/(?:\r\n|[\n\r\u2028\u2029])+/g, ' ');
  if (line.length < 200) return line.trimEnd();
  return line.slice(0, 200).replace(/[\ud800-\udbff]$/, '');
}

const SENTENCE = '画面在切换时保持平稳。';
const fill = (length) => SENTENCE.repeat(Math.ceil(length / SENTENCE.length)).slice(0, length);

const STEP = '修选择器，再用 DebugCameraProperties 1 对比一辆正常车和一辆异常车，确认上面的判断。';
const ASK = '要你定的：是否按方案 C 出设计稿？我默认先只配乘员座位，墙边空间不足时用淡出处理。';

/** 虚构的相机测试回复，总长固定；问题在最后一段，不会出现在预览里。 */
function cameraReply(length) {
  const head = [
    '看完了三种车内视角。靠墙停车时，镜头会贴近车窗，乘员的头部会挡住一部分画面。',
    '两辆测试车的差别在座位配置：一辆写了镜头位置，另一辆沿用默认位置。',
    STEP,
  ].join('\n\n');
  return `${head}\n\n${fill(length - head.length - ASK.length - 4)}\n\n${ASK}`;
}
const LONG = cameraReply(1167);

const listOutput = (agents, extra = {}) => JSON.stringify({
  ok: true, result: { agents, truncated: false, ...extra },
});

/**
 * 用真实 readReply 跑一次，只替换外部依赖。row、event、read、entry 覆盖默认的正常数据；
 * second(row) 决定第二次列表的输出：字符串、Error，或 undefined 表示一直不结束。
 */
async function run({ text = LONG, row, event, read, entry, second, timeoutMs, signal } = {}) {
  const listed = {
    worktreeId: WORKSPACE, paneKey: PANE, kind: 'chat', agent: 'claude', state: 'done',
    orcaSessionId: 'orca-1', title: '相机测试', updatedAt: RECEIVED,
    lastAssistantMessage: chatPreview(text), ...row,
  };
  const other = { ...listed, paneKey: 'other:pane', lastAssistantMessage: '其他会话' };
  const transcript = JSON.stringify({ ok: true, result: {
    orcaSessionId: listed.orcaSessionId, agent: listed.agent, kind: listed.kind, state: 'done',
    source: listed.kind === 'chat' ? 'chat' : 'transcript', limited: true,
    entries: [{ kind: 'message', role: 'assistant', text, ...entry }], ...read,
  } });
  const args = [];
  let lists = 0;
  const reply = await readReply({ ...EVENT, ...event }, signal ?? new AbortController().signal, {
    platform: 'win32', electron: true, bun: false, env: {},
    execPath: 'C:\\Orca\\Orca.exe', resourcesPath: 'C:\\Orca\\resources',
    lstat: async () => ({ isFile: () => true }),
    ...(timeoutMs && { timeoutMs }),
    execFile(file, callArgs, options, callback) {
      args.push(callArgs);
      let output = transcript;
      if (callArgs[1] === 'list') {
        lists += 1;
        output = lists > 1 && second ? second(listed) : listOutput([other, listed]);
      }
      if (output instanceof Error) queueMicrotask(() => callback(output, '', ''));
      else if (output !== undefined) queueMicrotask(() => callback(null, output, ''));
    },
  });
  return { reply, args, calls: args.map((item) => item[1]) };
}

/** 必须返回空；给出 calls 时一并核对执行过的命令。 */
function rejects(name, input, calls) {
  test(name, async () => {
    const result = await run(input);
    assert.equal(result.reply, '');
    if (calls) assert.deepEqual(result.calls, calls);
  });
}

test('夹具自检：预览规则与长文长度', () => {
  assert.equal(chatPreview(' \n甲  乙\r\n\r\n丙\u2028丁\t戊 \n'), '甲  乙 丙 丁\t戊');
  assert.equal(chatPreview(fill(201)).length, 200);
  assert.equal(LONG.length, 1167);
  assert.ok(LONG.includes(STEP) && LONG.endsWith(ASK));
  assert.ok(!chatPreview(LONG).includes('要你定的'));
});

// ---- 200 字预览 ----

for (const length of [199, 200, 201, 1167]) {
  test(`Chat 回复 ${length} 字时返回全文并进入卡片`, async () => {
    const text = length === 1167 ? LONG : fill(length);
    const { reply, calls } = await run({ text });
    assert.equal(reply, text);
    assert.notDeepEqual(render(reply), render(''));
    if (length > 200) assert.deepEqual(calls, ['list', 'read', 'list']); // 预览被截短，读后重核
  });
}

test('重核使用与第一次相同的列表命令', async () => {
  const { args } = await run();
  assert.equal(args.length, 3);
  assert.deepEqual(args[2], args[0]);
});

test('换行折叠成一个空格，其他空白保持原样', async () => {
  const text = `  \n镜头  检查。\r\n\r\n第二段\u2028第三段\t结束。\n\n${fill(400)}\n`;
  assert.ok(chatPreview(text).startsWith('镜头  检查。 第二段 第三段\t结束。 '));
  assert.equal((await run({ text })).reply, text.trim());
});

test('截断点正好是换行时，预览末尾保留空格', async () => {
  const text = `${fill(199)}\n\n${fill(300)}`;
  assert.equal(chatPreview(text), `${fill(199)} `);
  assert.equal((await run({ text })).reply, text);
});

test('截断点拆开 emoji 时预览少一个单元，完整 emoji 则保留', async () => {
  const split = `${fill(199)}🎥${fill(300)}`;
  assert.equal(chatPreview(split).length, 199);
  assert.equal((await run({ text: split })).reply, split);

  const whole = `${fill(198)}🎥${fill(300)}`;
  assert.equal(chatPreview(whole).length, 200);
  assert.equal((await run({ text: whole })).reply, whole);
});

// ---- 预览必须精确对应，不能只比较开头 ----

const SPACED = `镜头  检查。\n${fill(600)}`;
const EMOJI = `${fill(199)}🎥${fill(300)}`;
for (const [name, text, lastAssistantMessage] of [
  ['短前缀', LONG, LONG.slice(0, 20)],
  ['少一个字', fill(600), fill(199)],
  ['多一个字', fill(600), fill(201)],
  ['末字不同', fill(600), `${fill(199)}异`],
  ['取自中段', LONG, chatPreview(LONG.slice(30))],
  ['连续空格被合并', SPACED, chatPreview(SPACED.replace('  ', ' '))],
  ['换行没有折叠', SPACED, SPACED.slice(0, 200)],
  ['大小写不同', `Camera ${fill(600)}`, chatPreview(`camera ${fill(600)}`)],
  ['留有半个代理对', EMOJI, EMOJI.slice(0, 200)],
  ['半个代理对变成替换符', EMOJI, `${fill(199)}\ufffd`],
  ['带省略号', fill(600), `${fill(199)}…`],
  ['短预览后面多出正文', '好的，镜头已经调整。', '好的'],
]) {
  rejects(`预览不符：${name}`, { text, row: { lastAssistantMessage } });
}

// ---- 读取结果本身不可用 ----

for (const [name, input] of [
  ['工具输出', { row: { lastAssistantMessageIsToolOutput: true } }],
  ['消息附带工具调用', { entry: { tools: [{ name: 'Read' }] } }],
  ['最后一项是工具', { entry: { kind: 'tool', name: 'Read' } }],
  ['最后一项是用户消息', { entry: { role: 'user' } }],
  ['正文被截短', { entry: { shortened: true } }],
  ['正文超过 20000 字', { text: fill(20_001) }],
  ['新一轮已开始', { read: { state: 'working' } }],
  ['轮次状态未知', { read: { state: undefined } }],
  ['会话不同', { read: { orcaSessionId: 'orca-2' } }],
  ['来源不是聊天记录', { read: { source: 'transcript' } }],
  ['没有消息', { read: { entries: [] } }],
]) {
  rejects(`长回复不可用：${name}`, input);
}

rejects('Bot 静默回答时，不采用预览里的旧回答', {
  row: { ...SETTLED_ROW, lastAssistantMessage: '上一轮的回答。' },
  event: SETTLED_EVENT, entry: { text: 'NO_REPLY' },
});

// ---- 读后重核 ----

const changed = (change) => (row) => listOutput([{ ...row, ...change }]);
for (const [name, second] of [
  ['时间前进', changed({ updatedAt: RECEIVED + 1 })],
  ['重新开始工作', changed({ state: 'working' })],
  ['预览变化', changed({ lastAssistantMessage: chatPreview(`下一轮。${LONG}`) })],
  ['会话切换', changed({ orcaSessionId: 'orca-2' })],
  ['Agent 切换', changed({ agent: 'codex' })],
  ['类型变化', changed({ kind: 'terminal' })],
  ['变成工具输出', changed({ lastAssistantMessageIsToolOutput: true })],
  ['行已消失', () => listOutput([])],
  ['出现重复行', (row) => listOutput([row, row])],
  ['列表不完整', (row) => listOutput([row], { truncated: true })],
  ['输出无效', () => 'not json'],
  ['命令失败', () => new Error('exit 1')],
]) {
  rejects(`重核不通过：${name}`, { second });
  rejects(`时钟分离的短回复重核不通过：${name}`, {
    text: '镜头已经调整。', row: SETTLED_ROW, event: SETTLED_EVENT, second,
  });
}

rejects('开头 200 字相同的下一轮回复，靠重核识别', {
  text: `${fill(600)}这是下一轮。`,
  row: { lastAssistantMessage: chatPreview(fill(600)) },
  second: changed({ updatedAt: RECEIVED + 900 }),
});

test('重核时只有标题变化，不影响本轮正文', async () => {
  assert.equal((await run({ second: changed({ title: '自动生成的新标题' }) })).reply, LONG);
});

rejects('重核一直不结束时按总时限返回', { second: () => undefined, timeoutMs: 20 });

test('重核期间取消立即返回空', async () => {
  const controller = new AbortController();
  const { reply } = await run({
    signal: controller.signal,
    second: () => { queueMicrotask(() => controller.abort()); },
  });
  assert.equal(reply, '');
});

// ---- Chat 的两个时钟 ----

for (const [name, text] of [['短回复', '镜头已经调整。'], ['长回复', LONG]]) {
  test(`Chat ${name}：本轮结束时间与列表行一致时，允许与 receivedAt 不同`, async () => {
    const { reply, calls } = await run({ text, row: SETTLED_ROW, event: SETTLED_EVENT });
    assert.equal(reply, text);
    assert.deepEqual(calls, ['list', 'read', 'list']);
  });
}

const evidence = (change) => ({ mainAgent: { ...SETTLED_EVENT.mainAgent, ...change } });
for (const [name, event, row = SETTLED_ROW] of [
  ['没有 mainAgent', {}],
  ['缺少结束时间', evidence({ stateStartedAt: undefined })],
  ['早 1 毫秒', evidence({ stateStartedAt: SETTLED - 1 })],
  ['晚 1 毫秒', evidence({ stateStartedAt: SETTLED + 1 })],
  ['缺少结果', evidence({ outcome: undefined })],
  ['结果为失败', evidence({ outcome: 'failure' })],
  ['结果为取消', evidence({ outcome: 'cancellation' })],
  ['结果为中断', evidence({ outcome: 'interruption' })],
  ['列表仍是上一轮', SETTLED_EVENT, { updatedAt: SETTLED - 60_000 }],
  ['列表已是下一轮', SETTLED_EVENT, { updatedAt: RECEIVED + 60_000 }],
  ['结束时间晚于 receivedAt', evidence({ stateStartedAt: RECEIVED + 1 }), { updatedAt: RECEIVED + 1 }],
  ['两边都是字符串', evidence({ stateStartedAt: String(SETTLED) }), { updatedAt: String(SETTLED) }],
  ['两边都是 null', evidence({ stateStartedAt: null }), { updatedAt: null }],
]) {
  rejects(`Chat 时间证据不足：${name}`, { event, row }, ['list']);
}

// ---- Terminal ----

const TERMINAL = { kind: 'terminal', paneKey: 'tab-1:pane-1' };
const TERMINAL_EVENT = { paneKey: 'tab-1:pane-1' };

test('Terminal 列表带有完整长文，时间相同时返回全文', async () => {
  const { reply } = await run({
    row: { ...TERMINAL, lastAssistantMessage: LONG }, event: TERMINAL_EVENT,
  });
  assert.equal(reply, LONG);
});

rejects('Terminal 不适用 Chat 的时间规则', {
  row: { ...TERMINAL, ...SETTLED_ROW, lastAssistantMessage: LONG },
  event: { ...TERMINAL_EVENT, ...SETTLED_EVENT },
}, ['list']);

rejects('Terminal 不接受 200 字预览', { row: TERMINAL, event: TERMINAL_EVENT });

// ---- 从读取到卡片 ----

for (const [name, row, agent, label] of [
  ['Chat', {}, 'claude', 'Claude'],
  ['Bot', { agent: 'codex', title: '值班 Bot' }, 'codex', 'Codex'],
]) {
  test(`${name} 长回复到卡片：待你确认，问题在最前，调试命令不当标题`, async () => {
    const { reply } = await run({ row: { ...SETTLED_ROW, ...row }, event: SETTLED_EVENT });
    assert.equal(reply, LONG);
    const card = renderCard({ ...CARD, session: label, agent, replyText: reply }, undefined, DEFAULT_STYLE, ENABLED);
    assert.equal(card.title, `❓ 待你确认｜${label} · 2E3B`);
    assert.equal(card.type, 'warning');
    assert.match(card.body, /^(?:要你定的：)?是否按方案 C 出设计稿？/);
  });
}

test('敏感内容在预览之外时，整段正文都不进入卡片', async () => {
  const secret = ['api_', 'key=EXAMPLE_ONLY_000000'].join('');
  const text = `${LONG}\n\n${secret}`;
  const { reply } = await run({ text, row: SETTLED_ROW, event: SETTLED_EVENT });
  assert.equal(reply, text); // 读取成功，由内容检查拦下
  assert.deepEqual(render(reply), render(''));
});

// ---- 主题 ----

for (const text of [
  STEP,
  '再用 `DebugCameraProperties 1` 对比两辆车。',
  '运行 DebugCameraProperties 1 后对比两辆车。',
]) {
  test(`调试命令不当标题：${text}`, () => {
    assert.match(render(text).title, /｜Claude · 2E3B$/);
  });
}

for (const [text, topic] of [
  ['主题：镜头过渡\n\n再用 DebugCameraProperties 1 对比两辆车。', '镜头过渡'],
  ['## 镜头过渡\n\n再用 DebugCameraProperties 1 对比两辆车。', '镜头过渡'],
  ['CameraRigController 负责切换视角。\n再用 DebugCameraProperties 1 对比两辆车。', 'CameraRigController'],
  ['主题：DebugCameraProperties 用法', 'DebugCameraProperties 用法'],
  ['DebugCameraComponent 负责切换视角。', 'DebugCameraComponent'],
  ['已改用 OrderExporter 生成文件。', 'OrderExporter'],
  ['OrderExporter 2 个问题已经修复。', 'OrderExporter'],
]) {
  test(`合理主题保留：${text.replace(/\n+/g, ' ')}`, () => {
    assert.ok(render(text).title.endsWith(`｜${topic} · 2E3B`), render(text).title);
  });
}
