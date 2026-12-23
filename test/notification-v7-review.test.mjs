import assert from 'node:assert/strict';
import { test } from 'node:test';

import { DEFAULT_CONTENT, analyzePrompt, analyzeReply } from '../src/content.mjs';
import { readPrompt, readReply } from '../src/reply-source.mjs';

// v0.7.0 独立验收问题的回归。全部为虚构数据，样本中的命令只作为文本传入，不会执行。

const ON = { ...DEFAULT_CONTENT, enabled: true };
const EMPTY = { reply: '', summary: '', question: '', conclusion: '', topic: '', replyStatus: '' };
const analyze = (text) => analyzeReply(text, ON, 'success');
const ask = (text) => analyzePrompt({ kind: 'question', text }, ON);

// ---- 1. 数字较多的 UUID ----

const NUMERIC_IDS = [
  '00000000-1111-2222-3333-444444444444',
  '00000000-1111-4222-a333-444444444444',
  '12345678-1234-1234-1234-123456789abc',
];
const CARD = ['6222 0000 ', '0000 0000'].join('');
const PHONE = ['138', '0013 8000'].join('');

test('数字较多的独立 UUID 只隐藏 ID，不被当成银行卡号', () => {
  for (const id of NUMERIC_IDS) {
    for (const shown of [id, `\`${id}\``, `**${id}**`, `（${id}）`]) {
      const result = analyze(`碰撞规则已更新。任务 ID ${shown}。`);
      assert.match(result.reply, /碰撞规则已更新。任务 ID/, shown);
      // 行内代码只保留简单标识符，占位符会随代码一起去掉。
      if (!shown.startsWith('`')) assert.match(result.reply, /【已隐藏】/, shown);
      for (const value of Object.values(result)) assert.doesNotMatch(value, /\d{4}/, shown);
    }
    assert.match(ask(`任务 ${id} 要继续吗？`).question, /要继续吗/);
  }
});

test('放行数字 UUID 不影响其前后的敏感信息检查', () => {
  for (const id of NUMERIC_IDS) {
    for (const text of [
      `任务 ID ${id}。${CARD}`, `${CARD} ${id}`, `${id} ${CARD}`, `任务 ID ${id}。联系 ${PHONE}`,
      `任务 ID ${id}。\n${'说明。'.repeat(300)}\n${CARD}`,
      `任务 ID ${id}。\n${'说明。'.repeat(300)}\n${['pass', 'word=EXAMPLE_ONLY'].join('')}`,
      `token: ${id}`, `访问令牌如下：\n${id}`, `${id} 是新的 API key。`, `密钥（${id}）`,
      `银行卡号：${id}`, `银行卡 ${id}`, `ID=${id}`, `/data/${id}/a.ts`, `${id}-1234`, `1234-${id}`,
    ]) assert.deepEqual(analyze(`处理结束。${text}`), EMPTY, text);
  }
});

test('不完整的 UUID 和单独的卡号仍被拒绝', () => {
  for (const text of [CARD, CARD.replaceAll(' ', '-'), '00000000-1111-2222-3333', '00000000-1111-2222-3333-44444444']) {
    assert.deepEqual(analyze(`处理结束。${text}。`), EMPTY, text);
  }
});

// ---- 2. 不含数字的十六进制串 ----

const LETTER_UUID = 'abcdefab-cdef-abcd-efab-cdefabcdefab';

test('未标注的纯字母十六进制长串和嵌套标识整条放弃', () => {
  for (const token of [
    'a'.repeat(32), 'a'.repeat(40), 'ABCDEF'.repeat(8), 'abcdef'.repeat(20), `task_${'a'.repeat(40)}`,
    `x${'abcdef'.repeat(7)}z`, `task_${LETTER_UUID}`, `${LETTER_UUID}_x`, `x${LETTER_UUID}`,
    'dead-beef-'.repeat(5), `/data/${LETTER_UUID}/a.ts`, `https://example.test/${'a'.repeat(40)}`,
    `${'a'.repeat(20)}**${'b'.repeat(20)}**`,
  ]) {
    assert.deepEqual(analyze(`处理结束。${token} 已保存。`), EMPTY, token);
    assert.deepEqual(ask(`${token} 要保留吗？`), EMPTY, token);
  }
});

test('清理后才拼成的纯字母十六进制串不会输出', () => {
  const { reply } = analyze(`处理结束。${'a'.repeat(20)}~~${'b'.repeat(20)}~~ 已保存。`);
  assert.doesNotMatch(reply, /[a-f]{16}/);
});

test('独立的纯字母 UUID 和带标签的提交号只隐藏 ID', () => {
  for (const text of [`任务 ID ${LETTER_UUID}`, `任务 ID ${LETTER_UUID.toUpperCase()}`, `commit ${'a'.repeat(40)}`]) {
    const { reply } = analyze(`碰撞规则已更新。${text}。`);
    assert.match(reply, /碰撞规则已更新.*【已隐藏】/, text);
    assert.doesNotMatch(reply, /[a-f]{8}/i, text);
  }
});

test('普通长文、长单词和分隔线照常显示', () => {
  for (const text of [
    '镜头碰撞已经改好。'.repeat(100), 'The camera collision rules have been updated. '.repeat(20),
    'feature-camera-occlusion-refactor-and-collision-checks 分支可用。', `碰撞规则已更新。\n\n${'-'.repeat(60)}\n\n参数不变。`,
  ]) assert.notEqual(analyze(text).reply, '', text);
});

// ---- 3. 结构化问题 ----

test('含命令、参数、路径、链接或代码的问题不发送任何片段', () => {
  for (const text of [
    '执行 git clean -fd 吗？', '是否继续运行 `npm publish`？', '要执行 rm -rf ./demo 吗？',
    '确认运行 curl https://example.com？', '是否使用 C:\\Demo\\test.txt？',
    '是否 npm publish？', '要 make deploy 吗？', '是否 ng serve？', '执行ls吗？', '运行命令：whoami，可以吗？',
    '要 git push 吗？', '要 Git push 吗？', 'g**it** push 可以吗？', 'ｇｉｔ　ｐｕｓｈ 可以吗？', '要 git\npush 吗？',
    'Should I run ls?', 'Should I run git status?', 'Should I npm publish now?', 'Can I sudo it?',
    '要加上 --force 吗？', '是否使用 -f？', '是否设置 MODE=release？', '参数 verbose 要保留吗？',
    '要读取 src/app 吗？', '要读取 /etc/hosts 吗？', '要清空 ~/demo 吗？', '是否修改 package.json？', '要删除 .env 吗？',
    '要删除 测试.txt 吗？', '要修改 Dockerfile 吗？', '是否访问 example.com？', '是否连接 localhost:3000？',
    '是否打开[文档](https://example.com/a)？', '允许 {"command":"ls"} 吗？', '调用 Bash 吗？', '允许 Bash(ls) 吗？',
    '使用 max_retries 吗？', '是否 DROP TABLE users？', '是否 Remove-Item demo？', '保留 $HOME 吗？',
    '要继续吗？\n\n```\nls\n```', '要继续吗？\n\n~~~\nls\n~~~', '要继续吗？\n\n    ls', '要继续吗？\n> ls',
    `${'镜头参数需要确认。'.repeat(100)}要执行 git clean -fd 吗？`,
  ]) assert.deepEqual(ask(text), EMPTY, text);
});

test('安全的中英文问题照常显示', () => {
  for (const text of [
    '这次镜头改动要保留旧接口吗？', '要运行全部测试吗？', '是否执行 A 方案？', '你希望用方案 A 还是方案 B？',
    '要用 Git 管理历史吗？', '要改用 git 吗？', '要升级到 1.4.277 版本吗？', '要让 HTSweepableActor 支持联机吗？',
    '测试 3/5 通过，要继续完善 CI/CD 吗？', '方案 A（推荐）可以吗？', '是否删除旧接口？',
    'Should I continue with the first one?', 'Should I run the tests again?', 'Which option do you prefer: A or B?',
    'Should I keep the old interface, or remove it?', 'Should I use git for this?',
    'Do you want me to make the change now?',
  ]) {
    const result = ask(text);
    assert.equal(result.question, text, text);
    assert.equal(result.replyStatus, '等待回答', text);
  }
  assert.match(ask('需要你选择：\n\n1. 保留旧接口\n2. 删除旧接口').question, /保留旧接口.*删除旧接口/);
});

test('问题检查不会因重复输入长时间回溯', () => {
  for (const unit of ['git ', '执行 ', 'a ', '命令', '%a', '-', '.', '&a', '镜 a', ' ', '3/', '_', 'run ']) {
    const start = performance.now();
    ask(unit.repeat(Math.floor(20_000 / unit.length)));
    assert.ok(performance.now() - start < 2000, JSON.stringify(unit));
  }
});

// ---- 4. 宿主列表声明不完整 ----

const STARTED = 1_800_000_000_000;
const REPLY = '镜头碰撞已改为射线检测。';
const QUESTION = '要保留旧接口吗？';

/** truncated 依次给出每次宿主查询的标记；undefined 表示不带该字段。 */
async function read(state, truncated) {
  let hostCalls = 0;
  const done = state === 'done';
  const value = await (done ? readReply : readPrompt)({
    workspaceId: 'w', paneKey: 'p', sessionId: 'provider-1', state, receivedAt: STARTED + 40,
    mainAgent: { state, stateStartedAt: STARTED, ...(done && { outcome: 'success' }) },
  }, new AbortController().signal, {
    platform: 'win32', electron: true, bun: false, env: {},
    execPath: 'C:\\Orca\\Orca.exe', resourcesPath: 'C:\\Orca\\resources',
    lstat: async () => ({ isFile: () => true }),
    listAgents: async () => {
      const flag = truncated[hostCalls];
      hostCalls += 1;
      return {
        agents: [{ agent: 'claude', state, stateStartedAt: STARTED, sessionId: 'provider-1' }],
        ...(flag !== undefined && { truncated: flag }),
      };
    },
    execFile(file, args, options, callback) {
      const row = { kind: 'chat', agent: 'claude', state, orcaSessionId: 'orca-1' };
      const result = args[1] === 'list' ? {
        truncated: false,
        agents: [{
          ...row, worktreeId: 'w', paneKey: 'p', hostId: 'local', updatedAt: STARTED + 15, lastAssistantMessage: REPLY,
        }],
      } : {
        orcaSessionId: 'orca-1', agent: 'claude', kind: 'chat', source: 'chat',
        ...(done && { state }),
        entries: [done ? { kind: 'message', role: 'assistant', text: REPLY }
          : { kind: 'question', text: QUESTION, pending: true }],
      };
      queueMicrotask(() => callback(null, JSON.stringify({ ok: true, result }), ''));
    },
  });
  return { value, hostCalls };
}

for (const [state, expected, empty] of [
  ['done', REPLY, ''],
  ['waiting', { kind: 'question', text: QUESTION }, null],
]) {
  test(`宿主声明列表被截断时不采用内容：${state}`, async () => {
    for (const flag of [true, 'true', 1, null]) {
      assert.deepEqual(await read(state, [flag, false]), { value: empty, hostCalls: 1 });
      assert.deepEqual(await read(state, [false, flag]), { value: empty, hostCalls: 2 });
    }
  });

  test(`宿主声明完整或不带该字段时照常读取：${state}`, async () => {
    for (const flags of [[false, false], [undefined, undefined]]) {
      assert.deepEqual(await read(state, flags), { value: expected, hostCalls: 2 });
    }
  });
}
