import test from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_CONTENT } from '../src/content.mjs';
import { renderCard } from '../src/card.mjs';
import { DEFAULT_STYLE } from '../src/style.mjs';

const NOW = Date.UTC(2026, 0, 2, 3, 4, 5); // 北京时间 01-02 11:04
const render = (overrides = {}, content = DEFAULT_CONTENT) =>
  renderCard({ workspace: 'demo', code: '7A3F', kind: 'success', seconds: 12, now: NOW, ...overrides }, undefined, undefined, content);
const lines = (overrides) => render(overrides, { ...DEFAULT_CONTENT, showDuration: true }).body.split('\n');

test('返回完整且仅包含约定字段的卡片', () => {
  assert.deepEqual(render(), {
    title: 'ℹ️ 本轮已结束｜demo · 7A3F',
    body: 'Orca\n北京时间 01-02 11:04 · Notify',
    type: 'info',
    format: 'markdown',
    tag: 'mobile',
  });
});

test('飞书与 Apprise 共用标记，关闭时间后仍可区分来源，自定义 JSON 可单独取别名', () => {
  const input = { workspace: 'demo', kind: 'attention', now: NOW };
  const content = { ...DEFAULT_CONTENT, showTime: false };
  for (const devicePosition of ['title', 'footer']) {
    const style = { ...DEFAULT_STYLE, device: ' 家里 ', devicePosition };
    const { title, body } = renderCard(input, undefined, style, content);
    const { card } = renderCard(input, { preset: 'feishu' }, style, content);
    assert.equal(card.header.title.content, title);
    assert.equal(card.elements[0].text.content, body);
    assert.equal(title.startsWith('【家里】'), devicePosition === 'title');
    assert.equal(body.endsWith('【家里】 · Notify'), devicePosition === 'footer');
    assert.ok(body.endsWith(' · Notify'));
    assert.doesNotMatch(body, /北京时间/);
    const target = { preset: 'custom', template: '{"source":"{{device}}"}' };
    assert.deepEqual(renderCard(input, target, style), { source: '家里' });
    assert.deepEqual(renderCard(input, target), { source: '' });
  }
});

test('模拟标记只加在有内容的文字变量前，默认不加', () => {
  const input = { workspace: 'demo', kind: 'success', seconds: 1, now: NOW, code: '7A3F' };
  const target = { preset: 'custom',
    template: '{"t":"{{title}}","a":"{{agent}}","r":"{{reply}}","e":"{{event}}","i":"{{icon}}","s":{{duration}}}' };
  const plain = renderCard(input, target);
  assert.doesNotMatch(JSON.stringify(plain), /模拟/);
  assert.deepEqual(renderCard(input, target, undefined, undefined, true),
    { ...plain, t: `【模拟测试】${plain.t}`, a: '【模拟测试】Orca', r: '' });
});

test('kind 映射状态与类型', () => {
  for (const [kind, icon, status, type] of [
    ['success', 'ℹ️', '本轮已结束', 'info'],
    ['failure', '❌', '执行失败', 'failure'],
    ['cancelled', '⏹️', '已取消', 'warning'],
    ['neutral', 'ℹ️', '结果未确认', 'info'],
    ['attention', '⚠️', '需要处理', 'warning'],
  ]) {
    const card = render({ kind });
    assert.equal(card.title, `${icon} ${status}｜demo · 7A3F`);
    assert.equal(card.type, type);
  }
});

test('未知 kind 抛错', () => {
  for (const kind of [undefined, null, '', 'SUCCESS', 'constructor', '__proto__']) {
    assert.throws(() => render({ kind }), TypeError);
  }
  assert.throws(() => renderCard(), TypeError);
});

test('保留安全工作区名', () => {
  for (const workspace of ['我的项目', 'my-app 2.0', 'a_b', 'a'.repeat(40), '中'.repeat(40)]) {
    assert.equal(render({ workspace }).title, `ℹ️ 本轮已结束｜${workspace} · 7A3F`);
  }
  assert.equal(render({ workspace: ' demo ' }).title, 'ℹ️ 本轮已结束｜demo · 7A3F');
});

test('不安全工作区名回退', () => {
  for (const workspace of [
    undefined, null, 42, {}, '', '   ', '---', 'a'.repeat(41),
    'a\nb', 'demo\n', 'a\tb', 'a/b', '**bold**', '[x](https://evil.com)',
    '<at id=all></at>', '../etc', '项目🚀', 'a\u200bb',
  ]) {
    assert.equal(render({ workspace }).title, 'ℹ️ 本轮已结束｜工作区 · 7A3F');
  }
});

test('有效秒数向下取整', () => {
  assert.equal(lines({ seconds: 0 })[0], 'Orca · 观察 0 秒');
  assert.equal(lines({ seconds: 12.9 })[0], 'Orca · 观察 12 秒');
});

test('秒数缺失或无效时显示提示', () => {
  for (const seconds of [undefined, null, -1, NaN, Infinity, '12']) {
    assert.equal(lines({ seconds })[0], 'Orca · 请回到 Orca 查看本轮记录');
  }
});

test('北京时间正确跨年', () => {
  assert.equal(lines({ now: Date.UTC(2025, 11, 31, 16, 0) }).at(-1), '北京时间 01-01 00:00 · Notify');
  assert.equal(lines({ now: Date.UTC(2025, 11, 31, 15, 59) }).at(-1), '北京时间 12-31 23:59 · Notify');
});

test('无效 now 抛错', () => {
  for (const now of [undefined, null, NaN, Infinity, 8.64e15, String(NOW)]) {
    assert.throws(() => render({ now }), TypeError);
  }
});
