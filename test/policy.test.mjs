import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  DEFAULT_POLICY, MAX_SAMPLE_AGE_MS, TOLERANCE_MS, activeSince, describePolicy, idleLimit,
  isIdle, parseSample, requirePolicy, restorePolicy,
} from '../src/policy.mjs';

const T0 = 1_700_000_000_000;

test('四种策略和 1 至 120 的整数分钟有效，多余字段被丢弃', () => {
  for (const mode of ['orca', 'system', 'always', 'never']) {
    const policy = { mode, orcaMinutes: 1, systemMinutes: 120, waitForIdle: false };
    assert.deepEqual(requirePolicy({ ...policy, extra: 1 }), policy);
  }
});

test('旧策略默认补发，关闭后重启仍保留，拒绝非布尔值', () => {
  const legacy = { mode: 'orca', orcaMinutes: 3, systemMinutes: 3 };
  assert.equal(restorePolicy(legacy).waitForIdle, true);
  assert.equal(requirePolicy(legacy).waitForIdle, true);
  const policy = { ...legacy, waitForIdle: false };
  assert.deepEqual(restorePolicy(policy), policy);
  assert.match(describePolicy(policy).hint, /不补发/);
  for (const waitForIdle of [0, 'false', null]) {
    assert.throws(() => requirePolicy({ ...legacy, waitForIdle }));
  }
});

test('无效策略被拒绝', () => {
  for (const input of [undefined, null, 'orca', {}, { ...DEFAULT_POLICY, mode: 'toString' }]) {
    assert.throws(() => requirePolicy(input), /推送策略无效/);
  }
  for (const key of ['orcaMinutes', 'systemMinutes']) {
    for (const value of [0, 121, -1, 1.5, '3', NaN, Infinity, null, undefined]) {
      assert.throws(() => requirePolicy({ ...DEFAULT_POLICY, [key]: value }), /1 至 120/);
    }
  }
});

test('恢复：未保存用默认值，时长损坏逐项回退，策略损坏则抛错', () => {
  assert.deepEqual(restorePolicy(undefined), DEFAULT_POLICY);
  assert.deepEqual(restorePolicy(null), DEFAULT_POLICY);
  assert.deepEqual(
    restorePolicy({ mode: 'system', orcaMinutes: 5, systemMinutes: 500 }),
    { mode: 'system', orcaMinutes: 5, systemMinutes: 3, waitForIdle: true },
  );
  for (const stored of [{}, 'never', { mode: 'other' }]) {
    assert.throws(() => restorePolicy(stored));
  }
});

test('两种检测策略各用自己的时长，其余策略不检测', () => {
  const minutes = { orcaMinutes: 2, systemMinutes: 7 };
  assert.equal(idleLimit({ mode: 'orca', ...minutes }), 120_000);
  assert.equal(idleLimit({ mode: 'system', ...minutes }), 420_000);
  assert.equal(idleLimit({ mode: 'always', ...minutes }), null);
  assert.equal(idleLimit({ mode: 'never', ...minutes }), null);
  assert.match(describePolicy({ mode: 'orca', ...minutes }).text, /Orca 2 分钟/);
  assert.match(describePolicy({ mode: 'system', ...minutes }).text, /系统 7 分钟/);
});

test('无效、陈旧或来自未来的采样不可用', () => {
  const good = { idleMs: 0, at: T0 };
  assert.deepEqual(parseSample(good, T0 + MAX_SAMPLE_AGE_MS), good);
  assert.equal(parseSample(good, T0 + MAX_SAMPLE_AGE_MS + 1), null);
  assert.equal(parseSample(good, T0 - MAX_SAMPLE_AGE_MS - 1), null);
  for (const input of [
    null, undefined, 'x', {}, { idleMs: -1, at: T0 }, { idleMs: NaN, at: T0 },
    { idleMs: '9', at: T0 }, { idleMs: 1 }, { idleMs: Infinity, at: T0 },
  ]) assert.equal(parseSample(input, T0), null);
});

test('操作时刻允许小误差', () => {
  const at = T0 + 5000;
  assert.equal(activeSince({ at, idleMs: 5000 - TOLERANCE_MS }, T0), false);
  assert.equal(activeSince({ at, idleMs: 5000 - TOLERANCE_MS - 1 }, T0), true);
});

test('误差不超过 100 毫秒，事件后几百毫秒的操作算新操作', () => {
  assert.ok(TOLERANCE_MS <= 100);
  const at = T0 + 1000;
  for (const delay of [101, 200, 300, 500, 900]) {
    assert.equal(activeSince({ at, idleMs: 1000 - delay }, T0), true, `${delay} 毫秒`);
  }
  assert.equal(activeSince({ at, idleMs: 1000 }, T0), false);
  assert.equal(activeSince({ at, idleMs: 1200 }, T0), false); // 操作在事件之前
});

test('只有事件之后、新鲜且达到阈值的采样才允许发送', () => {
  const at = T0 + 1000;
  assert.equal(isIdle({ at, idleMs: 60_000 }, T0, 60_000, at), true);
  assert.equal(isIdle({ at, idleMs: 59_999 }, T0, 60_000, at), false);
  assert.equal(isIdle({ at: T0, idleMs: 60_000 }, T0, 60_000, at), false);
  assert.equal(isIdle({ at, idleMs: 60_000 }, T0, 60_000, at + MAX_SAMPLE_AGE_MS + 1), false);
  assert.equal(isIdle(null, T0, 60_000, at), false);
});
