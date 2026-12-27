// 使用引导的状态、确认条件和持久化：真实 worker，模拟宿主和 fetch，不联网。
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { normalizeTarget } from '../src/transport.mjs';
import { createWorker } from '../src/worker.mjs';

const CONFIG = {
  enabled: false, attention: true, success: true, failure: true, cancelled: false, neutral: false,
};
const ALWAYS = { mode: 'always', orcaMinutes: 3, systemMinutes: 3, waitForIdle: true };
const TARGET = { preset: 'apprise', url: 'https://notify.example.test/private-path' };
const OTHER = { ...TARGET, url: 'https://other.example.test/private-path' };
const NEW = { status: 'active', tested: false, real: '' };
const OFF = { status: 'off', tested: false, real: '' };

const status = (code) => async () => new Response('{}', { status: code });
const hang = (url, { signal }) => new Promise((resolve, reject) => {
  signal.addEventListener('abort', () => reject(signal.reason), { once: true });
});

async function flush() {
  for (let i = 0; i < 5; i += 1) await new Promise((resolve) => { setImmediate(resolve); });
}

function deferred() {
  let resolve;
  const promise = new Promise((done) => { resolve = done; });
  return { promise, resolve };
}

async function setup({ target = null, saved = {}, policy = ALWAYS, failRead = '' } = {}) {
  const area = (map) => ({
    get: async (key) => {
      if (key === failRead) throw new Error('private-detail');
      return map.get(key);
    },
    set: async (key, value) => { map.set(key, structuredClone(value)); },
    delete: async (key) => { map.delete(key); },
  });
  // orcaLanguage 模拟 Orca 为中文界面，传 undefined 表示从未报告。
  const stored = new Map(Object.entries({ config: CONFIG, policy, orcaLanguage: 'zh-CN', ...saved }));
  const secret = new Map(target ? [['target', JSON.stringify(normalizeTarget(target))]] : []);
  const handlers = new Map();
  const register = (name, handler) => {
    handlers.set(name, handler);
    return { dispose: () => handlers.delete(name) };
  };
  const orca = {
    events: { on: register }, commands: { register },
    panels: { handle: register, post() {} },
    storage: area(stored), secrets: area(secret), host: { call: async () => undefined },
  };
  const c = { orca, stored, secret, requests: [], respond: status(200) };
  let clock = Date.now();
  let session = 0;
  let worker;
  async function start() {
    worker = createWorker(orca, {
      bridge: { available: false, running: () => false, stop() {} },
      startMonitor: () => () => {},
      readReply: async () => '',
      readPrompt: async () => null,
      readBotWorker: async () => 'other',
      fetch: (url, init) => {
        c.requests.push(url);
        return c.respond(url, init);
      },
    });
    await worker.start();
  }
  await start();
  const request = (name, params) => handlers.get(name)(params);
  const snapshot = () => request('notify.snapshot');
  return Object.assign(c, {
    request, snapshot,
    guide: async () => (await snapshot()).guide,
    id: async () => (await snapshot()).target.id,
    act: async (action, id) => request('notify.guide', { action, id: id ?? (await snapshot()).target.id }),
    save: (next = TARGET) => request('notify.configure', { config: CONFIG, target: next }),
    clear: () => request('notify.configure', { config: CONFIG, clear: true }),
    sendTest: async () => request('notify.test', { id: (await snapshot()).target.id }),
    toggle: () => handlers.get('toggle')(),
    async finish() {
      session += 1;
      for (const [state, outcome] of [['working'], ['done', 'success']]) {
        clock += 1000;
        handlers.get('agent.status.changed')({
          workspaceId: 'w', paneKey: `p${session}`, sessionId: `s${session}`, state, receivedAt: clock,
          mainAgent: { state, outcome, stateStartedAt: clock },
        });
      }
      await flush();
    },
    stop: () => worker.stop(),
    async restart() {
      worker.stop();
      await start();
    },
  });
}

test('新用户显示引导，已配置用户和无法确认时不显示，加载时不写入', async () => {
  const damaged = [{ status: 'off', tested: false }, { status: 'active' }, 'x'];
  for (const [options, expected] of [
    [{}, NEW],
    [{ target: TARGET }, OFF],
    [{ failRead: 'target' }, OFF],
    [{ failRead: 'guide' }, OFF],
    ...damaged.map((guide) => [{ saved: { guide } }, OFF]),
    [{ target: TARGET, saved: { guide: { status: 'active', tested: true } } }, { ...NEW, tested: true }],
  ]) {
    const c = await setup(options);
    assert.deepEqual(await c.guide(), expected);
    assert.equal((await c.snapshot()).last === '暂无记录', options.failRead !== 'target');
    assert.deepEqual(c.stored.get('guide'), options.saved?.guide);
    c.stop();
  }
});

test('完整流程：每次确认都要有当前目标的实际尝试，服务接收不会自动完成，只保存两个字段', async () => {
  const c = await setup();
  assert.match((await c.act('tested')).error, /请先发送一条测试通知/);
  assert.match((await c.act('received')).error, /还没有真实通知/);
  await c.save();
  assert.deepEqual(c.stored.get('guide'), { status: 'active', tested: false });
  await c.restart(); // 首次配置中途重启后仍能继续
  assert.deepEqual(await c.guide(), NEW);
  assert.match((await c.act('tested')).error, /请先发送/);

  assert.deepEqual(await c.sendTest(), { ok: true });
  assert.deepEqual(await c.guide(), NEW);
  assert.match((await c.act('received')).error, /还没有真实通知/);
  assert.match((await c.act('tested', 'old')).error, /消息服务已更改/);
  const tested = await c.act('tested');
  assert.equal(tested.ok, true);
  assert.deepEqual(tested.snapshot.guide, { ...NEW, tested: true });
  assert.equal(tested.snapshot.config.enabled, false);

  await c.toggle();
  await c.finish();
  assert.deepEqual(await c.guide(), { status: 'active', tested: true, real: 'sent' });
  assert.match((await c.act('received', 'old')).error, /消息服务已更改/);
  assert.equal((await c.act('received')).snapshot.guide.status, 'done');
  assert.deepEqual(c.stored.get('guide'), { status: 'done', tested: true });
  assert.match((await c.act('received')).error, /未在进行/);
  assert.equal(c.requests.length, 2);
  await c.restart();
  assert.equal((await c.guide()).status, 'done');
  c.stop();
});

test('引导的错误默认英文，随 Orca 语言变化，手动选择优先，语言变化不影响进度', async () => {
  const c = await setup({ saved: { orcaLanguage: undefined } });
  await c.save();
  const error = async () => (await c.act('tested')).error;
  assert.equal(await error(), 'Send a test notification first');
  await c.request('notify.locale', { locale: 'zh-TW' });
  assert.equal(await error(), '请先发送一条测试通知');
  await c.request('notify.language', { language: 'en' });
  await c.request('notify.locale', { locale: 'zh-CN' });
  assert.equal(await error(), 'Send a test notification first');

  await c.sendTest();
  assert.equal((await c.act('tested')).ok, true);
  await c.request('notify.language', { language: 'auto' });
  await c.request('notify.locale', { locale: 'ja' });
  assert.deepEqual(await c.guide(), { ...NEW, tested: true });
  assert.deepEqual(c.stored.get('guide'), { status: 'active', tested: true });
  assert.equal((await c.act('received')).error, 'No real notification has been sent yet');
  c.stop();
});

test('测试失败后仍可确认，取消的测试不算', async () => {
  const c = await setup();
  await c.save();
  c.respond = status(500);
  assert.equal((await c.sendTest()).ok, false);
  assert.equal((await c.act('tested')).ok, true);

  c.respond = hang;
  const pending = c.sendTest();
  await flush();
  await c.save(OTHER);
  assert.match((await pending).error, /测试已取消/);
  assert.match((await c.act('tested')).error, /请先发送/);
  c.stop();
});

test('真实结果区分失败、中断和未发送，手动重发会更新', async () => {
  const c = await setup();
  await c.save();
  await c.toggle();
  c.respond = status(500);
  await c.finish();
  assert.equal((await c.guide()).real, 'failed');
  const { delivery: { failure } } = await c.snapshot();
  c.respond = status(200);
  await c.request('notify.delivery', { action: 'resend', id: failure.id, confirmed: true });
  assert.equal((await c.guide()).real, 'sent');

  c.respond = hang;
  await c.finish();
  await c.toggle();
  assert.equal((await c.guide()).real, 'unknown');
  c.stop();

  const waiting = await setup({ policy: { ...ALWAYS, mode: 'orca' } });
  await waiting.save();
  await waiting.toggle();
  await waiting.finish();
  await waiting.toggle(); // 尚未发出就被取消
  assert.equal(waiting.requests.length, 0);
  assert.equal((await waiting.guide()).real, '');
  waiting.stop();
});

test('更换、重存或清除目标后旧确认和旧结果失效，不自动重开引导', async () => {
  for (const change of [(c) => c.save(OTHER), (c) => c.save(TARGET), (c) => c.clear()]) {
    for (const last of ['', 'dismiss', 'received']) {
      const c = await setup();
      await c.save();
      const old = await c.id();
      await c.sendTest();
      await c.act('tested');
      await c.toggle();
      await c.finish();
      if (last) assert.equal((await c.act(last)).ok, true);
      const before = await c.guide();
      await change(c);
      assert.deepEqual(await c.guide(), { ...before, tested: false, real: '' });
      assert.deepEqual(c.stored.get('guide'), { status: before.status, tested: false });
      for (const action of ['tested', 'received', 'dismiss', 'resume']) {
        assert.match((await c.act(action, old)).error, /消息服务已更改/);
      }
      c.stop();
    }
  }
});

test('与更换目标同时提交的旧确认不能写回', async () => {
  const c = await setup();
  await c.save();
  const old = await c.id();
  await c.sendTest();
  const saving = c.save(OTHER);
  const late = c.act('tested', old);
  await saving;
  assert.match((await late).error, /消息服务已更改/);
  assert.deepEqual(c.stored.get('guide'), { status: 'active', tested: false });
  c.stop();
});

test('跳过后恢复保留进度，完成或未显示时重新打开则从头开始', async () => {
  const c = await setup();
  await c.save();
  await c.sendTest();
  await c.act('tested');
  assert.equal((await c.act('dismiss')).snapshot.guide.status, 'dismissed');
  assert.match((await c.act('dismiss')).error, /未在进行/);
  await c.restart();
  assert.deepEqual((await c.act('resume')).snapshot.guide, { ...NEW, tested: true });
  await c.toggle();
  await c.finish();
  await c.act('received');
  assert.deepEqual((await c.act('resume')).snapshot.guide, NEW);
  assert.match((await c.act('tested')).error, /请先发送/);
  assert.equal((await c.snapshot()).config.enabled, true);
  c.stop();

  const existing = await setup({ target: TARGET });
  assert.deepEqual((await existing.act('resume')).snapshot.guide, NEW);
  assert.match((await existing.act('other')).error, /不支持该操作/);
  assert.equal((await existing.request('notify.guide')).ok, false);
  existing.stop();
});

test('引导写入不取消待发通知、不改设置；写入失败保持原状态且不泄露底层错误', async () => {
  const c = await setup({ policy: { ...ALWAYS, mode: 'orca' } });
  await c.save();
  await c.toggle();
  await c.finish();
  const before = await c.snapshot();
  assert.equal((await c.request('notify.diagnostics')).pending, 1);
  const { set } = c.orca.storage;
  c.orca.storage.set = async () => { throw new Error('private-detail'); };
  const failed = await c.act('dismiss');
  assert.deepEqual([failed.ok, failed.error], [false, '保存引导进度失败']);
  assert.deepEqual(failed.snapshot, before);
  c.orca.storage.set = set;

  await c.act('dismiss');
  await c.act('resume');
  assert.equal((await c.request('notify.diagnostics')).pending, 1);
  assert.deepEqual(await c.snapshot(), before);
  assert.equal(c.requests.length, 0);
  c.stop();
});

test('引导记录写入期间不影响真实发送', async () => {
  const c = await setup();
  await c.save();
  await c.toggle();
  const gate = deferred();
  const { set } = c.orca.storage;
  c.orca.storage.set = () => gate.promise;
  const pending = c.act('dismiss');
  await c.finish();
  assert.equal(c.requests.length, 1);
  assert.equal((await c.guide()).real, 'sent');
  gate.resolve();
  assert.equal((await pending).ok, true);
  c.orca.storage.set = set;
  c.stop();
});

test('引导记录无法重置时不更换目标；记录损坏时更换目标会清除旧确认', async () => {
  const c = await setup();
  await c.save();
  await c.sendTest();
  await c.act('tested');
  const secret = c.secret.get('target');
  const { set } = c.orca.storage;
  c.orca.storage.set = async (key, value) => {
    if (key === 'guide') throw new Error('private-detail');
    return set(key, value);
  };
  await assert.rejects(c.save(OTHER), { message: '保存设置失败' });
  assert.equal(c.secret.get('target'), secret);
  assert.deepEqual(c.stored.get('guide'), { status: 'active', tested: true });
  c.stop();

  const damaged = await setup({ target: TARGET, saved: { guide: { status: 'x', tested: true } } });
  await damaged.save(OTHER);
  assert.deepEqual(damaged.stored.get('guide'), { status: 'dismissed', tested: false });
  damaged.stop();
});
