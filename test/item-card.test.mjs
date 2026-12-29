// Bot 事项的八种卡片，以及提问内容的分组、标记和降级。不联网，不经过 Worker。
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { itemPrompt, renderCard, variables } from '../src/card.mjs';
import { DEFAULT_CONTENT } from '../src/content.mjs';
import { localize } from '../src/i18n.mjs';
import { DEFAULT_STYLE, STYLES } from '../src/style.mjs';

const NOW = Date.UTC(2026, 0, 2, 3, 4, 5); // 北京时间 01-02 11:04
const SUMMARY = { ...DEFAULT_CONTENT, enabled: true };
const SECRET = 'api_key=EXAMPLE_ONLY_NOT_A_REAL_KEY_000000';
const INPUT = { workspace: '数据助手', agent: 'claude', number: 12, session: '选择数据库', now: NOW };
// 类别：[kind, 图标, 中文, 英文, 颜色类型, event, 中文说明]
const ITEMS = {
  created: ['success', '🆕', '创建事项', 'Item created', 'info', 'created', '请回到 Orca 查看事项'],
  done: ['success', '✅', '事项已完成', 'Item completed', 'success', 'completed', '请回到 Orca 查看事项'],
  canceled: ['cancelled', '⏹️', '事项已取消', 'Item canceled', 'warning', 'cancelled', '请回到 Orca 查看事项'],
  choice: ['attention', '❓', '等待选择', 'Waiting for your choice', 'warning', 'attention', '请回到 Orca 继续'],
  reply: ['attention', '💬', '等待回复', 'Waiting for your reply', 'warning', 'attention', '请回到 Orca 继续'],
  assigned: ['attention', '📥', '转交给我', 'Assigned to you', 'warning', 'attention', '请回到 Orca 继续'],
  snooze: ['attention', '⏰', '暂缓已到期', 'Snooze ended', 'warning', 'attention', '请回到 Orca 继续'],
  usage: ['attention', '⏸️', '用量限制暂停', 'Paused by usage limit', 'warning', 'attention', '请回到 Orca 查看事项'],
};
const DECISIONS = [
  { question: '用哪个数据库？', replies: [{ label: '保留现状', recommended: true }, { label: '改用新库' }] },
  { question: '同步哪些表？', replies: [{ label: '订单' }, { label: '库存' }], multi: true },
];

const render = (item, { language, style, content = SUMMARY, ...rest } = {}) => renderCard(
  { ...INPUT, item, kind: ITEMS[item][0], ...rest }, undefined, { ...DEFAULT_STYLE, ...style }, content, false, language);
/** 正文中提问的部分，即「请回到 Orca」之前的各行。 */
function asked(detail, { language, ...options } = {}) {
  const { body } = render('choice', { language, prompt: itemPrompt(detail, language), ...options });
  const lines = body.split('\n');
  return lines.slice(0, lines.findIndex((line) => /^(?:请回到 Orca|Return to Orca)/.test(line)));
}

test('八种事项的标题、正文、颜色和机器字段', () => {
  for (const [item, [kind, icon, zh, en, type, event, detail]] of Object.entries(ITEMS)) {
    assert.deepEqual(render(item), {
      title: `${icon} ${zh}｜事项 12 · 选择数据库`,
      body: `${detail}\n数据助手 · Claude\n北京时间 01-02 11:04 · Notify`,
      type, format: 'markdown', tag: 'mobile',
    });
    assert.equal(render(item, { language: 'en' }).title, `${icon} ${en} | Item 12 · 选择数据库`);
    assert.equal(localize(`已发送（${zh}）`, 'en'), `Sent (${en})`);
    const vars = variables({ ...INPUT, item, kind });
    assert.deepEqual([vars.event, vars.status, vars.code], [event, zh, '12']);
  }
});

test('各样式都显示类别、编号和 Bot 名称，英文界面不含中文', () => {
  for (const [item, [, , zh, en]] of Object.entries(ITEMS)) {
    for (const preset of Object.keys(STYLES)) {
      for (const [language, status, number] of [['zh-CN', zh, '事项 12'], ['en', en, 'Item 12']]) {
        const { title, body } = render(item, { language, style: { preset }, workspace: 'Data Bot', session: 'Pick one' });
        const text = `${title}\n${body}`;
        for (const part of [status, number, 'Pick one', 'Data Bot']) {
          assert.ok(text.includes(part), `${item} ${preset} ${language}：${part}`);
        }
        assert.doesNotMatch(text, /本轮|Turn ended|----/);
        if (language === 'en') assert.doesNotMatch(text, /\p{Script=Han}/u);
      }
    }
  }
});

test('标题跟随隐私开关，不安全的标题和名称不显示', () => {
  for (const [item, [, icon, zh]] of Object.entries(ITEMS)) {
    assert.equal(render(item, { style: { showTitle: false } }).title, `${icon} ${zh}｜事项 12`);
    const { title, body } = render(item, { session: SECRET, workspace: '<b>', number: 'x' });
    assert.equal(title, `${icon} ${zh}｜事项`);
    assert.doesNotMatch(title + body, /EXAMPLE_ONLY|<b>/);
  }
});

test('只有等待选择和等待回复显示提问，其他类别即使收到内容也不显示', () => {
  const prompt = itemPrompt({ question: '用哪个数据库？', options: ['保留现状'] });
  for (const item of Object.keys(ITEMS)) {
    const { body } = render(item, { prompt, replyText: '备注：导出功能已完成。' });
    assert.equal(/用哪个数据库/.test(body), ['choice', 'reply'].includes(item), item);
    assert.doesNotMatch(body, /备注|导出功能/);
  }
});

test('旧格式的问题和选项保持原样，已有编号不重复', () => {
  assert.deepEqual(asked({ question: '用哪个数据库？', options: ['保留现状', '改用新库'] }),
    ['用哪个数据库？', '1. 保留现状 2. 改用新库']);
  assert.deepEqual(asked({ question: '用哪个？', options: ['1. 保留现状', '2. 改用新库'] }),
    ['用哪个？', '1. 保留现状 2. 改用新库']);
  assert.deepEqual(asked({ question: '选哪版？', options: ['3.5 版', '4.0 版'] }), ['选哪版？', '1. 3.5 版 2. 4.0 版']);
  assert.deepEqual(asked({ question: '报表发给谁？', options: [] }), ['报表发给谁？']);
  assert.deepEqual(asked({ question: '报表发给谁？' }), ['报表发给谁？']);
});

test('多个问题各自成组，标出多选和推荐', () => {
  assert.deepEqual(asked({ question: '忽略', options: ['忽略'], decisions: DECISIONS }), [
    '问题 1：用哪个数据库？', '1. 保留现状（推荐） 2. 改用新库', '问题 2：同步哪些表？', '可多选：1. 订单 2. 库存',
  ]);
  assert.deepEqual(asked({ decisions: DECISIONS.slice(0, 1) }), ['用哪个数据库？', '1. 保留现状（推荐） 2. 改用新库']);
  // 问题自带编号，或选项已写明推荐时不重复。
  assert.deepEqual(asked({ decisions: [
    { question: '1. 用哪个？', replies: [{ label: '新库（推荐）', recommended: true }] }, { question: '2. 何时开始？', replies: [] },
  ] }), ['问题 1：用哪个？', '1. 新库（推荐）', '问题 2：何时开始？']);
  assert.deepEqual(asked({ decisions: [
    { question: 'Which database?', replies: [{ label: 'Keep it', recommended: true }, { label: 'Use the new one' }] },
    { question: 'Which tables?', replies: [{ label: 'Orders' }, { label: 'Stock' }], multi: true },
  ] }, { language: 'en' }), [
    'Question 1: Which database?', '1. Keep it (recommended) 2. Use the new one',
    'Question 2: Which tables?', 'Select all that apply: 1. Orders 2. Stock',
  ]);
});

test('显示概要、已部分回答和之前未回答的问题，不显示事件 ID', () => {
  const detail = {
    gist: '迁移前需要确认', decisions: DECISIONS.slice(0, 1), partiallyAnswered: true,
    openAsk: { eventId: 'e77', questions: ['报表发给谁？', '用哪个数据库？'] },
  };
  const expected = ['已回答部分问题。', '迁移前需要确认', '用哪个数据库？', '1. 保留现状（推荐） 2. 改用新库', '之前仍未回答：1. 报表发给谁？'];
  assert.deepEqual(asked(detail), expected);
  assert.doesNotMatch(itemPrompt(detail).text, /e77/);
  // 概要已包含在问题中时不重复。
  assert.deepEqual(asked({ question: '迁移前需要确认\n何时开始？', gist: '迁移前需要确认' }), ['迁移前需要确认', '何时开始？']);
  // 中文标签后接英文问题，不会被当作命令而隐藏。
  assert.deepEqual(asked({
    question: 'which one should we use?', partiallyAnswered: true, openAsk: { eventId: 'e1', questions: ['who gets the report?'] },
  }), ['已回答部分问题。', 'which one should we use?', '之前仍未回答：1. who gets the report?']);
});

test('自定义模板的 question 仍为单行', () => {
  const prompt = itemPrompt({ decisions: DECISIONS });
  const target = { preset: 'custom', template: '{"q":"{{question}}"}' };
  const { q } = renderCard({ ...INPUT, item: 'choice', kind: 'attention', prompt }, target, DEFAULT_STYLE, SUMMARY);
  assert.equal(q, '问题 1：用哪个数据库？1. 保留现状（推荐） 2. 改用新库 问题 2：同步哪些表？可多选：1. 订单 2. 库存');
});

test('超长时截断并保留省略号，两种提取方式和极简样式都可用', () => {
  const decisions = Array.from({ length: 9 }, () => DECISIONS[0]);
  for (const mode of ['rules', 'excerpt']) {
    const lines = asked({ decisions }, { content: { ...SUMMARY, mode, maxChars: 50 } });
    assert.ok([...lines.join('\n')].length <= 50);
    assert.equal(lines[0], '问题 1：用哪个数据库？');
    assert.match(lines.at(-1), /…$/);
  }
  const { body } = render('choice', { style: { preset: 'compact' }, prompt: itemPrompt({ decisions: DECISIONS }) });
  assert.match(body, /^问题 1：用哪个数据库？ · 1\. 保留现状（推荐） 2\. 改用新库 · 问题 2：/);
});

test('关闭读取或摘要、内容有风险、格式不符时只显示状态', () => {
  for (const content of [DEFAULT_CONTENT, { ...SUMMARY, showSummary: false }]) {
    assert.deepEqual(asked({ decisions: DECISIONS }, { content }), []);
  }
  const [first, second] = DECISIONS;
  for (const risky of [SECRET, 'rm -rf /srv/data', '见 https://example.test/x', '<at id=all></at>']) {
    for (const detail of [
      { decisions: [first, { ...second, question: risky }] },
      { decisions: [first, { ...second, replies: [{ label: '订单' }, { label: risky }] }] },
      { decisions: DECISIONS, gist: risky },
      { decisions: DECISIONS, openAsk: { eventId: 'e1', questions: [risky] } },
    ]) assert.deepEqual(asked(detail), [], JSON.stringify(detail));
  }
  for (const detail of [
    undefined, null, {}, { question: 7 }, { question: '' }, { question: '用哪个？', options: 'x' },
    { question: '用哪个？', options: ['保留现状', 7] }, { question: '用哪个？', options: [' '] },
    { decisions: 'x' }, { decisions: [null] }, { decisions: [{ question: 7, replies: [] }] },
    { decisions: [first, { question: '同步哪些表？', replies: [{ label: 7 }] }] },
    { decisions: [{ question: '同步哪些表？', replies: 'x' }] },
    { question: '用哪个？', openAsk: { eventId: 'e1', questions: [7] } }, { question: '', partiallyAnswered: true },
  ]) assert.equal(itemPrompt(detail), null, JSON.stringify(detail));
});
