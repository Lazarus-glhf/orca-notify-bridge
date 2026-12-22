import test from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_CONTENT } from '../src/content.mjs';
import { renderCard } from '../src/card.mjs';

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
