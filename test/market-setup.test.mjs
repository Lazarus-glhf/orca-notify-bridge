// 消息时间标准与首次配置的离线回归。面板交互见 panel.browser.mjs。
import assert from 'node:assert/strict';
import { after, test } from 'node:test';

import { renderCard } from '../src/card.mjs';
import { DEFAULT_CONTENT, normalizeContent } from '../src/content.mjs';
import { DEFAULT_STYLE, STYLES } from '../src/style.mjs';
import { normalizeTarget } from '../src/transport.mjs';
import { createWorker } from '../src/worker.mjs';

const NOW = Date.UTC(2026, 11, 22, 11, 48); // 与 worker 的离线示例相同，北京时间 12-22 19:48
const LOCAL = { ...DEFAULT_CONTENT, timeZone: 'local' };
const { timeZone, ...LEGACY } = DEFAULT_CONTENT;
const CONFIG = {
  enabled: true, attention: true, success: true, failure: true, cancelled: false, neutral: false,
};
const POLICY = { mode: 'always', orcaMinutes: 3, systemMinutes: 3, waitForIdle: true };
const TARGET = normalizeTarget({ preset: 'apprise', url: 'https://notify.example.test/path', headers: '{}' });

const originalZone = process.env.TZ;
function restoreZone() {
  if (originalZone === undefined) delete process.env.TZ;
  else process.env.TZ = originalZone;
}
after(restoreZone);

/** 在指定时区运行，模拟不同地区的电脑。 */
async function inZone(zone, run) {
  process.env.TZ = zone;
  try {
    return await run();
  } finally {
    restoreZone();
  }
}

const lastLine = (body) => body.split('\n').at(-1);
const render = (now, content, style = DEFAULT_STYLE, target) => (
  renderCard({ workspace: 'demo', code: '7A3F', kind: 'success', seconds: 5, now }, target, style, content));

async function setup({ target = TARGET, ...saved } = {}) {
  const handlers = new Map();
  const register = (name, handler) => {
    handlers.set(name, handler);
    return { dispose: () => handlers.delete(name) };
  };
  const area = (map) => ({
    get: async (key) => map.get(key),
    set: async (key, value) => { map.set(key, structuredClone(value)); },
    delete: async (key) => { map.delete(key); },
  });
  // orcaLanguage 模拟 Orca 为中文界面。
  const stored = new Map(Object.entries({ config: CONFIG, policy: POLICY, orcaLanguage: 'zh-CN', ...saved }));
  const secret = new Map(target ? [['target', JSON.stringify(target)]] : []);
  const orca = {
    events: { on: register }, commands: { register }, panels: { handle: register, post() {} },
    storage: area(stored), secrets: area(secret), host: { call: async () => undefined },
  };
  const cards = [];
  let worker;
  async function start() {
    worker = createWorker(orca, {
      bridge: { available: false, running: () => false, stop() {} },
      startMonitor: () => () => {},
      now: () => NOW,
      readReply: async () => '',
      readPrompt: async () => null,
      readBotWorker: async () => 'other',
      fetch: async (url, init) => {
        cards.push(JSON.parse(init.body));
        return new Response('{}', { status: 200 });
      },
    });
    await worker.start();
  }
  await start();
  let turn = 0;
  return {
    stored, secret, cards,
    request: (name, params) => handlers.get(name)(params),
    toggle: () => handlers.get('toggle')(),
    stop: () => worker.stop(),
    async restart() {
      worker.stop();
      await start();
    },
    /** 完成一轮任务，返回实际发出的请求体。 */
    async finish() {
      const base = turn * 10_000;
      turn += 1;
      for (const [state, at, outcome] of [['working', base], ['done', base + 1000, 'success']]) {
        handlers.get('agent.status.changed')({
          workspaceId: 'w', paneKey: 'p', sessionId: 's', state, receivedAt: NOW + at,
          mainAgent: { state, outcome, stateStartedAt: NOW + at },
        });
      }
      await new Promise((resolve) => { setImmediate(resolve); });
      return cards.at(-1);
    },
  };
}

test('旧版内容设置没有时间标准时沿用北京时间，其余字段不变，无效值被拒绝', () => {
  assert.equal(timeZone, 'beijing');
  assert.deepEqual(normalizeContent({ ...LEGACY, enabled: true, maxChars: 500 }),
    { ...DEFAULT_CONTENT, enabled: true, maxChars: 500 });
  assert.equal(normalizeContent(LOCAL).timeZone, 'local');
  for (const value of ['', 'utc', 'Asia/Shanghai', 'toString', null, undefined, 1, ['local']]) {
    assert.throws(() => normalizeContent({ ...DEFAULT_CONTENT, timeZone: value }), { message: '消息时间设置无效' });
  }
});

test('默认和旧设置在任何时区都输出北京时间', async () => {
  for (const zone of ['UTC', 'Asia/Shanghai', 'America/New_York']) {
    await inZone(zone, () => {
      for (const content of [undefined, DEFAULT_CONTENT, LEGACY]) {
        assert.equal(lastLine(render(NOW, content).body), '北京时间 12-22 19:48 · Notify', zone);
      }
    });
  }
});

test('电脑本地时间附事件当时的 UTC 偏移，跨日、半小时时区和夏令时都正确', async () => {
  const cases = [
    ['UTC', NOW, '12-22 11:48 UTC+0'],
    ['Asia/Shanghai', NOW, '12-22 19:48 UTC+8'],
    ['Asia/Kolkata', NOW, '12-22 17:18 UTC+5:30'],
    ['America/St_Johns', NOW, '12-22 08:18 UTC-3:30'],
    ['Asia/Shanghai', Date.UTC(2025, 11, 31, 16, 0), '01-01 00:00 UTC+8'],
    ['America/New_York', Date.UTC(2026, 2, 8, 6, 59), '03-08 01:59 UTC-5'],
    ['America/New_York', Date.UTC(2026, 2, 8, 7, 0), '03-08 03:00 UTC-4'],
    // 秋季 01:30 出现两次，靠偏移区分。
    ['America/New_York', Date.UTC(2026, 10, 1, 5, 30), '11-01 01:30 UTC-4'],
    ['America/New_York', Date.UTC(2026, 10, 1, 6, 30), '11-01 01:30 UTC-5'],
  ];
  for (const [zone, now, expected] of cases) {
    await inZone(zone, () => {
      for (const preset of Object.keys(STYLES)) {
        const { body } = render(now, LOCAL, { ...DEFAULT_STYLE, preset });
        assert.ok(body.endsWith(`电脑本地时间 ${expected} · Notify`), `${zone} ${preset}`);
        assert.doesNotMatch(body, /北京时间/);
      }
    });
  }
  assert.doesNotMatch(render(NOW, { ...LOCAL, showTime: false }).body, /时间/);
});

test('切换时间标准不影响自定义样式和自定义 JSON，两个变量各自固定', async () => {
  await inZone('UTC', () => {
    const style = { ...DEFAULT_STYLE, preset: 'custom', title: '{{status}}', body: '北京时间 {{time}}' };
    const both = { ...style, body: '{{time}} / {{localTime}}' };
    const target = { preset: 'custom', template: '{"cn":"{{time}}","pc":{{localTime}},"body":"{{body}}"}' };
    for (const content of [LEGACY, DEFAULT_CONTENT, LOCAL]) {
      assert.equal(render(NOW, content, style).body, '北京时间 12-22 19:48 · Notify');
      assert.equal(render(NOW, content, both).body, '12-22 19:48 / 12-22 11:48 UTC+0 · Notify');
      assert.deepEqual(render(NOW, content, style, target),
        { cn: '12-22 19:48', pc: '12-22 11:48 UTC+0', body: '北京时间 12-22 19:48 · Notify' });
    }
  });
});

test('UTC 电脑从旧版升级后不变，改为本地时间后示例、预览、实际发送和重启一致', async () => {
  await inZone('UTC', async () => {
    const legacy = { ...LEGACY, enabled: true, maxChars: 500 };
    const p = await setup({ content: legacy });
    const everywhere = async (expected) => {
      const sample = await p.request('notify.sample', { kind: 'success' });
      const preview = await p.request('notify.preview', { kind: 'success', preset: 'apprise' });
      const bodies = [sample.body, JSON.parse(preview.body).body, (await p.finish()).body];
      assert.deepEqual(bodies.map(lastLine), Array(3).fill(expected));
    };
    const beijing = '北京时间 12-22 19:48 · Notify';
    const local = '电脑本地时间 12-22 11:48 UTC+0 · Notify';

    const before = await p.request('notify.snapshot');
    assert.deepEqual(before.content, { ...legacy, timeZone: 'beijing' });
    assert.deepEqual(p.stored.get('content'), legacy); // 只读取，不改写
    assert.deepEqual(before.config, CONFIG); // 已开启的用户升级后仍开启
    await everywhere(beijing);

    const content = { ...legacy, timeZone: 'local' };
    const saved = await p.request('notify.content', { content });
    assert.deepEqual(saved.snapshot.content, content);
    assert.deepEqual(saved.snapshot.config, CONFIG);
    await everywhere(local);
    await p.restart();
    assert.deepEqual((await p.request('notify.snapshot')).content, content);
    await everywhere(local);

    assert.equal((await p.request('notify.content', { content: { ...content, timeZone: 'utc' } })).ok, false);
    await everywhere(local);
    await p.request('notify.content', { content: { ...content, timeZone: 'beijing' } });
    await everywhere(beijing);
    assert.equal(p.cards.length, 5); // 每次核对都实际发送了一条
    p.stop();
  });
});

test('没有目标时状态栏无法开启；保存或更换目标始终先关闭；已有目标可直接开启', async () => {
  const p = await setup({ target: null, config: { ...CONFIG, enabled: false } });
  const enabled = async () => (await p.request('notify.snapshot')).config.enabled;
  await p.toggle();
  assert.equal(await enabled(), false);
  const target = { preset: 'apprise', url: 'https://new.example.test/a' };
  await p.request('notify.configure', { config: CONFIG, target });
  assert.equal(await enabled(), false);
  await p.toggle();
  assert.equal(await enabled(), true);
  await p.request('notify.configure', { config: CONFIG, target: { ...target, url: 'https://other.example.test/a' } });
  assert.equal(await enabled(), false);
  p.stop();
});
