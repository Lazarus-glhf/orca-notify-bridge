// 原生服务预设与保存错误代码的离线回归。面板交互见 services.browser.mjs。
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';

import { CONFIG_ERROR_CODES, configErrorCode } from '../src/config-errors.mjs';
import { SERVICE_PRESETS } from '../src/services.mjs';
import { DEFAULT_STYLE } from '../src/style.mjs';
import { renderPayload } from '../src/template.mjs';
import { normalizeTarget } from '../src/transport.mjs';
import { createWorker } from '../src/worker.mjs';

const NOW = Date.UTC(2026, 11, 22, 11, 48);
const CONFIG = {
  enabled: true, attention: true, success: true, failure: true, cancelled: false, neutral: false,
};
const URLS = {
  discord: 'https://discord.com/api/webhooks/123456/SECRET-token_1',
  slack: 'https://hooks.slack.com/services/T0001/B0001/SECRETtoken',
  wecom: 'https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=SECRET-key',
};
const VARS = {
  title: '标题', body: '正文', type: 'success', session: 's', code: '7A3F', agent: 'Claude', status: '正常结束',
  detail: 'd', icon: '✅', workspace: 'w', event: 'completed', duration: 1, time: '12:30', color: 'green',
};
const render = (preset, vars) => renderPayload({ preset }, { ...VARS, ...vars });

async function setup({ target = null } = {}) {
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
  const posts = [];
  const secret = new Map(target ? [['target', JSON.stringify(target)]] : []);
  const orca = {
    events: { on: register }, commands: { register },
    panels: { handle: register, post: (name, value) => { posts.push(structuredClone(value)); } },
    storage: area(new Map(Object.entries({
      config: CONFIG, policy: { mode: 'always', orcaMinutes: 3, systemMinutes: 3, waitForIdle: true },
      orcaLanguage: 'zh-CN', // 模拟 Orca 为中文界面
    }))),
    secrets: area(secret), host: { call: async () => undefined },
  };
  const requests = [];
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
        requests.push({ url, init, card: JSON.parse(init.body) });
        return new Response('{}', { status: 200 });
      },
    });
    await worker.start();
  }
  await start();
  return {
    orca, posts, secret, requests, handlers,
    request: (name, params) => handlers.get(name)(params),
    toggle: () => handlers.get('toggle')(),
    stop: () => worker.stop(),
    async restart() {
      worker.stop();
      await start();
    },
    async finish() {
      for (const [state, at, outcome] of [['working', 0], ['done', 1000, 'success']]) {
        handlers.get('agent.status.changed')({
          workspaceId: 'w', paneKey: 'p', sessionId: 's', state, receivedAt: NOW + at,
          mainAgent: { state, outcome, stateStartedAt: NOW + at },
        });
      }
      await new Promise((resolve) => { setImmediate(resolve); });
    },
  };
}

test('三种预设的请求体只含标题和正文，并关闭提及', () => {
  assert.deepEqual(SERVICE_PRESETS, ['discord', 'slack', 'wecom']);
  assert.deepEqual(render('discord'), { content: '标题\n正文', allowed_mentions: { parse: [] } });
  assert.deepEqual(render('slack'), { text: '标题\n正文', mrkdwn: false, link_names: false });
  assert.deepEqual(render('wecom'), { msgtype: 'text', text: { content: '标题\n正文' } });
});

test('提及和控制序列变为普通文字，Slack 特殊字符全部转义', () => {
  const body = '<@123> <!here> <#C1> a<b & c>d';
  assert.equal(render('discord', { body }).content, '标题\n＜@123> ＜!here> ＜#C1> a<b & c>d');
  assert.equal(render('wecom', { body }).text.content, '标题\n＜@123> ＜!here> ＜#C1> a<b & c>d');
  assert.equal(render('slack', { body }).text, '标题\n＜@123&gt; ＜!here&gt; ＜#C1&gt; a&lt;b &amp; c&gt;d');
});

test('按各服务的单位截断，恰好达到上限时不截断，不拆开字符和转义', () => {
  const exact = render('discord', { title: 'a', body: 'x'.repeat(1998) }).content;
  assert.equal(exact.length, 2000);
  assert.ok(exact.endsWith('x'));

  const discord = render('discord', { body: '😀'.repeat(1500) }).content;
  assert.ok(discord.length <= 2000 && discord.length > 1990);
  assert.ok(discord.endsWith('😀…'));
  assert.equal(discord.isWellFormed(), true);

  const slack = render('slack', { body: '&'.repeat(1500) }).text;
  assert.ok(slack.length <= 4000 && slack.length > 3990);
  assert.match(slack, /^标题\n(?:&amp;)+…$/);

  const wecom = render('wecom', { body: '中'.repeat(1000) }).text.content;
  assert.ok(Buffer.byteLength(wecom) <= 2048 && Buffer.byteLength(wecom) > 2040);
  assert.match(wecom, /^标题\n中+…$/);
});

test('只接受所选服务的官方地址', () => {
  const accepted = {
    discord: [URLS.discord, 'https://ptb.discord.com/api/v10/webhooks/1/a', `${URLS.discord}?thread_id=1`],
    slack: [URLS.slack, 'https://hooks.slack-gov.com/services/T1/B1/x'],
    wecom: [URLS.wecom],
  };
  const refused = {
    discord: [URLS.slack, `${URLS.discord}/slack`, 'https://discord.com/channels/1/2',
      'https://discord.com.example.test/api/webhooks/1/a', 'https://discord.com:8443/api/webhooks/1/a'],
    slack: [URLS.discord, 'https://hooks.slack.com/triggers/T1/1/x', 'https://hooks.slack.com/services/T1/B1'],
    wecom: [URLS.slack, 'https://qyapi.weixin.qq.com/cgi-bin/webhook/send', 'https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key='],
  };
  for (const preset of SERVICE_PRESETS) {
    for (const url of accepted[preset]) assert.equal(normalizeTarget({ preset, url }).url, url);
    for (const url of refused[preset]) {
      assert.throws(() => normalizeTarget({ preset, url }), (error) => {
        assert.match(error.message, /地址格式不符$/);
        assert.doesNotMatch(error.message, /SECRET|https/);
        return true;
      });
    }
  }
});

for (const preset of ['discord', 'slack', 'wecom']) {
  test(`${preset} 的预览、测试和实际发送一致，保存后关闭，重启后保留且不回显地址`, async () => {
    const p = await setup();
    const style = { ...DEFAULT_STYLE, preset: 'custom', title: '固定 <@123>', body: '{{event}}' };
    assert.equal((await p.request('notify.style', { style })).ok, true);
    const saved = await p.request('notify.configure', {
      config: CONFIG, target: { preset, url: URLS[preset] }, report: true,
    });
    assert.equal(saved.config.enabled, false);
    assert.equal(saved.target.preset, preset);
    assert.equal(saved.target.host, new URL(URLS[preset]).host);

    await p.restart();
    const snapshot = await p.request('notify.snapshot');
    assert.equal(snapshot.configured, true);
    assert.equal(snapshot.config.enabled, false);
    assert.equal(snapshot.target.preset, preset);
    await p.finish(); // 总开关关闭，不发送
    assert.equal(p.requests.length, 0);

    const expected = (title, body) => renderPayload({ preset }, { ...VARS, title, body });
    const preview = JSON.parse((await p.request('notify.preview', { kind: 'success', preset })).body);
    assert.deepEqual(preview, expected('固定 <@123>', 'completed · Notify'));
    assert.deepEqual(await p.request('notify.test', { id: snapshot.target.id }), { ok: true });
    assert.deepEqual(p.requests[0].card, expected('【模拟测试】固定 <@123>', '【模拟测试】completed · Notify'));
    await p.toggle();
    await p.finish();
    assert.equal(p.requests.length, 2);
    assert.deepEqual(p.requests[1].card, preview);
    for (const { url, init } of p.requests) {
      assert.equal(url, URLS[preset]);
      assert.equal(init.method, 'POST');
      assert.deepEqual(init.headers, { accept: 'application/json', 'content-type': 'application/json' });
    }
    assert.doesNotMatch(JSON.stringify([saved, snapshot, p.posts]), /SECRET/);
    p.stop();
  });
}

test('更换服务或地址时不沿用旧请求头', async () => {
  const p = await setup();
  const save = (target) => p.request('notify.configure', { config: CONFIG, target, report: true });
  const headers = () => JSON.parse(p.secret.get('target')).headers;
  await save({ preset: 'discord', url: URLS.discord, headers: '{"X-Key":"SECRET"}' });
  assert.deepEqual(headers(), { 'x-key': 'SECRET' });
  await save({ preset: 'discord', url: URLS.discord });
  assert.deepEqual(headers(), {});
  await save({ preset: 'discord', headers: '{"X-Key":"SECRET"}' });
  await save({ preset: 'slack', url: URLS.slack });
  assert.deepEqual(headers(), {});
  p.stop();
});

test('保存失败只返回白名单代码，每个代码都可触发且面板有说明，原目标不变', async () => {
  const saved = normalizeTarget({ preset: 'apprise', url: 'https://notify.example.test/SECRET' });
  const url = 'https://a.example.test/SECRET';
  const headers = (value) => ({ preset: 'feishu', url, headers: value });
  const template = (value) => ({ preset: 'custom', url, template: value });
  const cases = [
    ['preset', { preset: 'SECRET', url }],
    ['url-missing', { preset: 'discord' }],
    ['url-invalid', { preset: 'feishu', url: 'http://SECRET.example.test/' }],
    ...SERVICE_PRESETS.map((preset) => [`url-${preset}`, { preset, url }]),
    ['headers-format', headers('SECRET')],
    ['headers-size', headers(JSON.stringify({ a: 'x'.repeat(8192) }))],
    ['headers-name', headers('{"a b":"SECRET"}')],
    ['headers-forbidden', headers('{"Host":"SECRET"}')],
    ['headers-value', headers('{"X-Key":"SECRET\\n"}')],
    ['headers-duplicate', headers('{"X-Key":"SECRET","x-key":"2"}')],
    ['tag', { preset: 'apprise', url, tag: 'SECRET/x' }],
    ['template-json', template('{"a":SECRET}')],
    ['template-object', template('["SECRET"]')],
    ['template-size', template('{}'.padEnd(16 * 1024 + 1))],
    ['template-depth', template(`{"a":${'['.repeat(16)}${']'.repeat(16)}}`)],
    ['template-forbidden', template('{"constructor":"SECRET"}')],
    ['template-number', template('{"a":1e999}')],
    ['template-syntax', template('{"a":"{{ SECRET }}"}')],
    ['template-unknown', template('{"a":"{{secret}}"}')],
    ['template-place', template('{"a":1{{duration}}}')],
    ['template-key', template('{"{{title}}":1}')],
    ['template-result', template(`{"a":"${'{{body}}'.repeat(1500)}"}`)],
  ];
  const p = await setup({ target: saved });
  const before = p.secret.get('target');
  const seen = [];
  const refused = async (code, params, handler = p.handlers.get('notify.configure')) => {
    assert.deepEqual(await handler({ config: CONFIG, ...params, report: true }), { ok: false, code });
    seen.push(code);
  };
  for (const [code, target] of cases) {
    await refused(code, { target });
    // 不带 report 的旧面板仍收到拒绝。
    await assert.rejects(p.request('notify.configure', { config: CONFIG, target }));
  }
  const good = { preset: 'slack', url: URLS.slack };
  await refused('stale', { target: good, baseConfig: { ...CONFIG, neutral: true } });
  await refused('busy', { target: good, clear: true });
  assert.deepEqual((await p.request('notify.snapshot')).config, CONFIG); // 校验失败不关闭通知
  const { set } = p.orca.storage;
  p.orca.storage.set = async () => { throw new Error('SECRET'); };
  await refused('storage', { target: good });
  p.orca.storage.set = set;
  const handler = p.handlers.get('notify.configure');
  p.stop();
  await refused('stopped', { target: good }, handler);

  assert.equal(p.secret.get('target'), before);
  assert.equal(p.requests.length, 0);
  assert.doesNotMatch(JSON.stringify(p.posts), /SECRET/);
  assert.deepEqual(seen.sort(), [...CONFIG_ERROR_CODES].sort());

  const js = await readFile(new URL('../panel/panel.js', import.meta.url), 'utf8');
  const table = /const CONFIG_ERRORS = \{\n([\s\S]*?)\n {2}\};/.exec(js)[1];
  const keys = [...table.matchAll(/^ {4}"?([a-z-]+)"?: /gm)].map((match) => match[1]);
  assert.deepEqual(keys.sort(), [...CONFIG_ERROR_CODES].sort());
});

test('未列入白名单的错误只得到 unknown', () => {
  for (const error of [new Error('SECRET'), new Error('未知变量 SECRET'), new TypeError(), null, undefined, 'SECRET', {}]) {
    assert.equal(configErrorCode(error), 'unknown');
  }
});
