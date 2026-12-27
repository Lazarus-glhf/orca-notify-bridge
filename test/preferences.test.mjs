// 偏好导入导出的离线回归：模拟宿主存储、时钟和 fetch，不联网也不运行 CLI。
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';

import { DEFAULT_CONTENT } from '../src/content.mjs';
import {
  FORMAT, JOURNAL_KEY, MAX_TEXT, PREVIEW_MS, exportPreferences, parsePreferences,
} from '../src/preferences.mjs';
import { DEFAULT_STYLE } from '../src/style.mjs';
import { normalizeTarget } from '../src/transport.mjs';
import { createWorker } from '../src/worker.mjs';

const T0 = 1_700_000_000_000;
const TARGET = normalizeTarget({
  preset: 'apprise', url: 'https://notify.example.test/path-hidden?key=private-key', tag: '机密标签',
  headers: JSON.stringify({ 'X-Hidden': 'c2VjcmV0' }),
});
const CONFIG = {
  enabled: true, attention: true, success: true, failure: true, cancelled: false, neutral: false,
};
const POLICY = { mode: 'always', orcaMinutes: 3, systemMinutes: 5, waitForIdle: true };
const STYLE = { ...DEFAULT_STYLE, title: '机密模板 {{status}}', device: '机密别名', keyword: '机密关键词' };
const CONTENT = { ...DEFAULT_CONTENT, enabled: true };
const SAVED = { config: CONFIG, policy: POLICY, style: STYLE, content: CONTENT };
const KEYS = Object.keys(SAVED);
const PRIVATE = /机密|notify\.example|path-hidden|private-key|X-Hidden|c2VjcmV0|labelSalt|磁盘/;

/** 与 SAVED 在每一组都不同的有效偏好。 */
const OTHER = {
  format: FORMAT,
  version: 1,
  types: { attention: true, success: false, failure: true, cancelled: true, neutral: false },
  policy: { mode: 'system', orcaMinutes: 10, systemMinutes: 20, waitForIdle: false },
  style: { preset: 'compact', devicePosition: 'footer' },
  content: {
    mode: 'excerpt', maxChars: 500, prioritizeQuestion: false, detectStatus: false,
    showWorkspace: false, showAgent: true, showCode: false, showDuration: true, showTime: true, timeZone: 'local',
  },
};
const { showSummary, enabled } = CONTENT;
const IMPORTED = {
  config: { ...OTHER.types, enabled: true },
  policy: OTHER.policy,
  style: { ...STYLE, ...OTHER.style },
  content: { ...OTHER.content, enabled, showSummary },
};

const flush = () => new Promise((resolve) => { setImmediate(resolve); });

function deferred() {
  let resolve;
  const promise = new Promise((done) => { resolve = done; });
  return { promise, resolve };
}

function edit(change) {
  const data = structuredClone(OTHER);
  change(data);
  return JSON.stringify(data);
}

async function setup(saved = SAVED, { target = TARGET } = {}) {
  // orcaLanguage 模拟 Orca 为中文界面。
  const stored = new Map(Object.entries({ orcaLanguage: 'zh-CN', ...structuredClone(saved) }));
  const secret = new Map(target ? [['target', JSON.stringify(target)]] : []);
  const area = (map) => ({
    get: async (key) => structuredClone(map.get(key)),
    set: async (key, value) => { map.set(key, structuredClone(value)); },
    delete: async (key) => { map.delete(key); },
  });
  const handlers = new Map();
  const register = (name, handler) => {
    handlers.set(name, handler);
    return { dispose: () => handlers.delete(name) };
  };
  let time = T0;
  let requests = 0;
  const monitors = [];
  const orca = {
    events: { on: register }, commands: { register },
    panels: { handle: register, post() {} },
    storage: area(stored), secrets: area(secret),
    host: { call: async () => undefined },
  };
  const create = () => createWorker(orca, {
    bridge: {
      available: false, inspect: async () => 'unsupported', verify: async () => 'unsupported',
      start: async () => {}, check: async () => {}, stop() {}, running: () => false,
    },
    now: () => time,
    timers: { setTimeout: () => 0, clearTimeout() {} },
    startMonitor: (mode) => {
      monitors.push(mode);
      return () => {};
    },
    readReply: async () => '',
    readPrompt: async () => null,
    readBotWorker: async () => 'other',
    fetch: async () => {
      requests += 1;
      return new Response('{}');
    },
  });
  let worker = create();
  await worker.start();
  const request = (name, params) => handlers.get(name)(params);
  const send = (action, params) => request('notify.preferences', { action, ...params });
  return {
    orca, stored, secret, request, monitors,
    requests: () => requests,
    advance: (ms) => { time += ms; },
    stop: () => worker.stop(),
    restart: async () => {
      worker.stop();
      worker = create();
      await worker.start();
    },
    emit: (payload) => handlers.get('agent.status.changed')(payload),
    snapshot: () => request('notify.snapshot'),
    export: () => send('export'),
    preview: (text = JSON.stringify(OTHER)) => send('preview', { text }),
    apply: (token) => send('apply', { token }),
    /** 四项设置在存储中的值。 */
    saved: () => Object.fromEntries(KEYS.map((key) => [key, stored.get(key)])),
    current: async () => {
      const value = await request('notify.snapshot');
      return Object.fromEntries(KEYS.map((key) => [key, value[key]]));
    },
  };
}

test('导出只含白名单字段，不含目标、标签、自由文字、授权、静音和总开关', async () => {
  const p = await setup({
    ...SAVED, muteBotWorkers: true, quickControl: { enabled: true, muteUntil: T0 + 60_000 },
  });
  const { ok, text } = await p.export();
  assert.equal(ok, true);
  assert.ok(text.length < MAX_TEXT / 2);
  assert.deepEqual(JSON.parse(text), {
    format: 'orca-notify-bridge.preferences',
    version: 1,
    types: { attention: true, success: true, failure: true, cancelled: false, neutral: false },
    policy: POLICY,
    style: { preset: 'status', devicePosition: 'title' },
    content: {
      mode: 'rules', maxChars: 300, prioritizeQuestion: true, detectStatus: true, showWorkspace: true,
      showAgent: true, showCode: true, showDuration: false, showTime: true, timeZone: 'beijing',
    },
  });
  assert.doesNotMatch(text, PRIVATE);
  assert.doesNotMatch(text, /enabled|showTitle|showSummary|mute|keyword|"title":|"body"|tag|url|headers/i);

  // 自定义样式只标为空，不含文字。
  await p.request('notify.style', { style: { ...STYLE, preset: 'custom' } });
  const custom = (await p.export()).text;
  assert.equal(JSON.parse(custom).style.preset, null);
  assert.doesNotMatch(custom, PRIVATE);
  p.stop();
});

test('导出后原样导入没有差异，不产生可用的预览标识', async () => {
  const p = await setup();
  const result = await p.preview((await p.export()).text);
  assert.deepEqual(result, { ok: true, token: '', changes: [], notes: [] });
  assert.equal((await p.apply('')).ok, false);
  p.stop();
});

test('预览只列出差异，不写入；确认后只改白名单字段，重启后保留', async () => {
  const p = await setup({
    ...SAVED, muteBotWorkers: true, quickControl: { enabled: false, muteUntil: T0 + 3_600_000 },
  });
  const before = await p.snapshot();
  const untouched = JSON.stringify([...p.stored]);
  const { ok, token, changes, notes } = await p.preview();
  assert.equal(ok, true);
  assert.deepEqual(changes.slice(0, 3), [
    { label: '正常结束', from: '开', to: '关' },
    { label: '取消', from: '关', to: '开' },
    { label: '发送策略', from: '永远发送', to: '操作系统不活跃时发送' },
  ]);
  assert.equal(changes.length, 16);
  assert.match(notes.join(''), /更多内容.*总开关已开启/);
  assert.doesNotMatch(JSON.stringify([changes, notes]), PRIVATE);
  assert.equal(JSON.stringify([...p.stored]), untouched);
  assert.deepEqual(await p.snapshot(), before);

  const result = await p.apply(token);
  assert.equal(result.ok, true);
  assert.deepEqual(await p.current(), IMPORTED);
  assert.deepEqual(p.saved(), IMPORTED);
  assert.equal(p.stored.get(JOURNAL_KEY), null);
  // 服务、静音和本机控制均不变。
  assert.deepEqual(result.snapshot.target, before.target);
  assert.equal(result.snapshot.muteBotWorkers, true);
  assert.deepEqual(result.snapshot.control, before.control);
  assert.deepEqual(JSON.parse(p.secret.get('target')), TARGET);

  await p.restart();
  assert.deepEqual(await p.current(), IMPORTED);
  assert.equal(p.requests(), 0);
  p.stop();
});

test('没有确认标识时不能导入，标识只能使用一次，新的预览使旧标识失效', async () => {
  const p = await setup();
  for (const token of [undefined, null, '', 'x']) assert.equal((await p.apply(token)).ok, false);
  const first = await p.preview();
  const second = await p.preview();
  assert.match((await p.apply(first.token)).error, /已失效/);
  assert.equal((await p.apply(second.token)).ok, true);
  assert.match((await p.apply(second.token)).error, /已失效/);

  // 无效文本的预览也会作废之前的标识。
  const third = await p.preview(edit((data) => { data.content.maxChars = 60; }));
  assert.equal((await p.preview('{')).ok, false);
  assert.equal((await p.apply(third.token)).ok, false);
  for (const params of [undefined, null, {}, { action: 'reset' }, { action: 'preview' }]) {
    assert.equal((await p.request('notify.preferences', params)).ok, false);
  }
  p.stop();
});

const BAD = {
  空文本: '',
  非JSON: '{"format":',
  数组: '[]',
  空值: 'null',
  数字: '1',
  缺少格式: edit((data) => { delete data.format; }),
  其他格式: edit((data) => { data.format = 'other'; }),
  旧版本: edit((data) => { data.version = 0; }),
  新版本: edit((data) => { data.version = 2; }),
  字符串版本: edit((data) => { data.version = '1'; }),
  顶层未知字段: edit((data) => { data.target = { url: 'https://evil.example.test/' }; }),
  缺少分组: edit((data) => { delete data.policy; }),
  分组为数组: edit((data) => { data.types = []; }),
  分组为空: edit((data) => { data.style = null; }),
  夹带总开关: edit((data) => { data.types.enabled = true; }),
  夹带别名: edit((data) => { data.style.device = '机密别名'; }),
  夹带标题授权: edit((data) => { data.style.showTitle = true; }),
  夹带读取授权: edit((data) => { data.content.enabled = true; }),
  夹带显示回复: edit((data) => { data.content.showSummary = true; }),
  缺少字段: edit((data) => { delete data.content.timeZone; }),
  自定义样式: edit((data) => { data.style.preset = 'custom'; }),
  原型名称: edit((data) => { data.style.preset = 'constructor'; }),
  未知策略: edit((data) => { data.policy.mode = 'now'; }),
  分钟过大: edit((data) => { data.policy.orcaMinutes = 121; }),
  分钟为零: edit((data) => { data.policy.systemMinutes = 0; }),
  分钟非整数: edit((data) => { data.policy.systemMinutes = 1.5; }),
  分钟为字符串: edit((data) => { data.policy.systemMinutes = '5'; }),
  字数过大: edit((data) => { data.content.maxChars = 1001; }),
  字数过小: edit((data) => { data.content.maxChars = 49; }),
  开关为数字: edit((data) => { data.types.success = 1; }),
  开关为空: edit((data) => { data.types.success = null; }),
  重复字段: JSON.stringify(OTHER).replace('"mode":"system"', '"mode":"never","mode":"system"'),
  重复分组: JSON.stringify(OTHER).replace('"types":', '"types":{},"types":'),
  原型字段: JSON.stringify(OTHER).replace('"types":{', '"types":{"__proto__":{},'),
  顶层原型字段: JSON.stringify(OTHER).replace('{', '{"__proto__":{"enabled":true},'),
  转义写法: JSON.stringify(OTHER).replace('"compact"', '"\\u0063ompact"'),
  指数写法: JSON.stringify(OTHER).replace('"maxChars":500', '"maxChars":5e2'),
  尾随内容: `${JSON.stringify(OTHER)}{}`,
  超长空白: JSON.stringify(OTHER) + ' '.repeat(MAX_TEXT),
};

test('格式异常、未知字段、越界值、重复键和超长文本一律拒绝，不写入也不回显输入', async () => {
  const p = await setup();
  const before = JSON.stringify([...p.stored]);
  for (const [name, value] of [...Object.entries(BAD), ['非文本', OTHER], ['未提供', undefined]]) {
    const result = await p.request('notify.preferences', { action: 'preview', text: value });
    assert.equal(result.ok, false, name);
    assert.deepEqual(Object.keys(result), ['ok', 'error'], name);
    assert.match(result.error, /\p{Script=Han}/u, name);
    assert.doesNotMatch(result.error, /机密|evil|SyntaxError|JSON at|constructor/, name);
  }
  assert.equal(JSON.stringify([...p.stored]), before);
  assert.deepEqual(await p.current(), SAVED);
  p.stop();
});

test('接受任意缩进、换行和字段顺序，上限恰好可用', () => {
  assert.deepEqual(parsePreferences(JSON.stringify(OTHER, null, 2).replaceAll('\n', '\r\n')), OTHER);
  assert.deepEqual(parsePreferences(JSON.stringify(Object.fromEntries(Object.entries(OTHER).reverse()))), OTHER);
  assert.deepEqual(parsePreferences(JSON.stringify(OTHER).padEnd(MAX_TEXT)), OTHER);
  assert.throws(() => parsePreferences(JSON.stringify(OTHER).padEnd(MAX_TEXT + 1)), /过长/);
  assert.deepEqual(parsePreferences(exportPreferences(SAVED)).policy, POLICY);
});

test('正在使用自定义样式时保留样式，导出方使用自定义样式时保留本机预设', async () => {
  const custom = { ...STYLE, preset: 'custom' };
  const p = await setup({ ...SAVED, style: custom });
  const { token, changes, notes } = await p.preview();
  assert.equal(changes.some(({ label }) => /样式|别名/.test(label)), false);
  assert.match(notes.join(''), /自定义样式.*保持不变/);
  assert.equal((await p.apply(token)).ok, true);
  assert.deepEqual(p.stored.get('style'), custom);
  p.stop();

  const other = await setup({ ...SAVED, style: { ...STYLE, preset: 'detail' } });
  const next = await other.preview(edit((data) => { data.style.preset = null; }));
  assert.equal((await other.apply(next.token)).ok, true);
  assert.deepEqual(other.stored.get('style'), { ...STYLE, preset: 'detail', devicePosition: 'footer' });
  other.stop();
});

test('导入不会开启总开关，也不会让实际停发的设置恢复发送', async () => {
  const off = await setup({ ...SAVED, config: { ...CONFIG, enabled: false } });
  assert.equal((await off.apply((await off.preview()).token)).snapshot.config.enabled, false);
  assert.equal(off.stored.get('config').enabled, false);
  assert.deepEqual(off.monitors, []);
  off.stop();

  const none = { ...CONFIG, attention: false, success: false, failure: false };
  for (const saved of [{ policy: { ...POLICY, mode: 'never' } }, { config: none }]) {
    const p = await setup({ ...SAVED, ...saved });
    assert.match((await p.preview()).error, /先关闭总开关/);
    assert.deepEqual(p.saved(), { ...SAVED, ...saved });
    await p.request('toggle');
    const { ok, token } = await p.preview();
    assert.equal(ok, true);
    assert.equal((await p.apply(token)).snapshot.config.enabled, false);
    p.stop();
  }

  const bare = await setup({ ...SAVED, config: { ...CONFIG, enabled: false } }, { target: null });
  const { snapshot } = await bare.apply((await bare.preview()).token);
  assert.deepEqual([snapshot.configured, snapshot.config.enabled], [false, false]);
  bare.stop();
});

test('没有保存过设置时也能导入，回复读取保持关闭', async () => {
  const p = await setup({}, { target: null });
  assert.equal((await p.apply((await p.preview()).token)).ok, true);
  const { config, content, style } = await p.current();
  assert.deepEqual([config.enabled, content.enabled, content.maxChars], [false, false, 500]);
  assert.deepEqual(style, { ...DEFAULT_STYLE, ...OTHER.style });
  p.stop();
});

test('预览过期、重启或设置有任何更改后都须重新预览', async () => {
  const p = await setup();
  const changes = {
    开关: () => p.request('toggle'),
    策略: () => p.request('notify.policy', { policy: { ...POLICY, orcaMinutes: 4 } }),
    样式: () => p.request('notify.style', { style: { ...STYLE, device: '机密新别名' } }),
    内容: () => p.request('notify.content', { content: { ...CONTENT, enabled: false } }),
    服务: () => p.request('notify.configure', { config: CONFIG, target: {
      preset: 'apprise', url: 'https://other.example.test/', headers: '{}' } }),
    重启: () => p.restart(),
    超时: () => p.advance(PREVIEW_MS + 1),
    时钟回拨: () => p.advance(-PREVIEW_MS - 1),
  };
  for (const [name, change] of Object.entries(changes)) {
    const { ok, token } = await p.preview();
    assert.equal(ok, true, name);
    await change();
    const before = await p.current();
    const result = await p.apply(token);
    assert.equal(result.ok, false, name);
    assert.match(result.error, /重新预览/, name);
    assert.deepEqual(await p.current(), before, name);
  }
  const { token } = await p.preview();
  p.advance(PREVIEW_MS);
  assert.equal((await p.apply(token)).ok, true);
  p.stop();
});

test('导入期间拒绝其他写入和重复确认，其他写入期间也不能导入', async () => {
  const p = await setup();
  const { set } = p.orca.storage;
  const gate = deferred();
  const { token } = await p.preview();
  p.orca.storage.set = async (key, value) => {
    await gate.promise;
    return set(key, value);
  };
  const running = p.apply(token);
  assert.equal((await p.apply(token)).ok, false);
  assert.equal((await p.export()).ok, false);
  assert.equal((await p.preview()).ok, false);
  assert.equal((await p.request('notify.policy', { policy: POLICY })).ok, false);
  assert.equal((await p.request('notify.style', { style: STYLE })).ok, false);
  assert.equal((await p.request('notify.content', { content: CONTENT })).ok, false);
  await assert.rejects(p.request('notify.configure', { config: CONFIG }));
  await p.request('toggle');
  assert.deepEqual(await p.current(), SAVED); // 全部写完前仍使用原设置
  gate.resolve();
  assert.equal((await running).ok, true);
  assert.deepEqual(p.saved(), IMPORTED);

  const next = await p.preview(edit((data) => { data.content.maxChars = 80; }));
  const block = deferred();
  p.orca.storage.set = () => block.promise;
  const saving = p.request('notify.policy', { policy: POLICY });
  assert.match((await p.apply(next.token)).error, /正在更新/);
  block.resolve();
  await saving;
  p.stop();
});

test('任何一步写入失败都恢复原设置，之后可以重新导入', async () => {
  // 依次为记录原值、四项设置和清除记录。
  for (let step = 1; step <= 6; step += 1) {
    for (const persisted of [false, true]) { // 报错时宿主可能已经写入
      const note = `第 ${step} 次写入，${persisted ? '已写入' : '未写入'}`;
      const p = await setup();
      const { set } = p.orca.storage;
      const { token } = await p.preview();
      let count = 0;
      p.orca.storage.set = async (key, value) => {
        count += 1;
        if (count !== step) return set(key, value);
        if (persisted) await set(key, value);
        throw new Error('磁盘错误 机密路径');
      };
      const result = await p.apply(token);
      assert.equal(result.ok, false, note);
      assert.equal(result.error, '导入失败，已恢复原设置', note);
      assert.deepEqual(p.saved(), SAVED, note);
      assert.deepEqual(await p.current(), SAVED, note);
      assert.equal(p.stored.get(JOURNAL_KEY), null, note);

      p.orca.storage.set = set;
      assert.equal((await p.apply((await p.preview()).token)).ok, true, note);
      await p.restart();
      assert.deepEqual(await p.current(), IMPORTED, note);
      p.stop();
    }
  }
});

test('写入和恢复都失败时仍使用原设置，下次保存前先恢复，不会误改之后的设置', async () => {
  const p = await setup();
  const { set } = p.orca.storage;
  const { token } = await p.preview();
  let count = 0;
  p.orca.storage.set = async (key, value) => {
    count += 1;
    if (count > 3) throw new Error('磁盘错误');
    return set(key, value);
  };
  const result = await p.apply(token);
  assert.match(result.error, /仍使用原设置/);
  assert.doesNotMatch(result.error, PRIVATE);
  assert.notDeepEqual(p.saved(), SAVED); // 存储中只写入了一部分
  assert.deepEqual(await p.current(), SAVED);
  assert.equal((await p.request('notify.policy', { policy: OTHER.policy })).ok, false);

  p.orca.storage.set = set;
  assert.equal((await p.request('notify.policy', { policy: OTHER.policy })).ok, true);
  const expected = { ...SAVED, policy: OTHER.policy };
  assert.deepEqual(p.saved(), expected);
  assert.equal(p.stored.get(JOURNAL_KEY), null);
  await p.restart();
  assert.deepEqual(await p.current(), expected);
  p.stop();
});

test('导入中途退出，重启后恢复全部原设置；恢复写入失败时也不使用部分导入的值', async () => {
  for (let written = 1; written <= 5; written += 1) {
    const p = await setup();
    const { set } = p.orca.storage;
    const { token } = await p.preview();
    let count = 0;
    p.orca.storage.set = (key, value) => {
      count += 1;
      return count > written ? new Promise(() => {}) : set(key, value); // 进程在此退出
    };
    p.apply(token);
    for (let i = 0; i < 5; i += 1) await flush();
    assert.equal(count, written + 1);

    p.orca.storage.set = async () => { throw new Error('磁盘错误'); };
    await p.restart();
    assert.deepEqual(await p.current(), SAVED, `写入 ${written} 次后退出，恢复失败`);
    p.orca.storage.set = set;
    await p.restart();
    assert.deepEqual(await p.current(), SAVED, `写入 ${written} 次后退出`);
    assert.match((await p.snapshot()).last, /上次偏好导入未完成，已恢复原设置/);
    assert.deepEqual(p.saved(), SAVED);
    assert.equal(p.stored.get(JOURNAL_KEY), null);
    await p.restart();
    assert.equal((await p.snapshot()).last, '暂无记录');
    p.stop();
  }
});

test('恢复记录损坏时忽略并清除，读取失败时安全停发且不覆盖已存设置', async () => {
  for (const journal of ['x', [], [['target', {}]], [['config', null]], [['policy']]]) {
    const p = await setup({ ...SAVED, [JOURNAL_KEY]: journal });
    assert.deepEqual(await p.current(), SAVED);
    assert.equal(p.stored.get(JOURNAL_KEY), null);
    p.stop();
  }

  const p = await setup();
  const { get } = p.orca.storage;
  p.orca.storage.get = async (key) => {
    if (key === JOURNAL_KEY) throw new Error('磁盘错误');
    return get(key);
  };
  await p.restart();
  const { config, policy, content, style } = await p.current();
  assert.deepEqual([config.enabled, policy.mode, content.enabled, style.showTitle], [false, 'never', false, false]);
  assert.equal((await p.request('notify.style', { style: DEFAULT_STYLE })).ok, false);
  assert.equal((await p.preview()).ok, false);
  assert.deepEqual(p.saved(), SAVED);
  p.orca.storage.get = get;
  await p.restart();
  assert.deepEqual(await p.current(), SAVED);
  p.stop();
});

test('某项设置读取失败或已损坏时拒绝导入，不用后备值覆盖自定义文字', async () => {
  const saved = { ...SAVED, config: { ...CONFIG, cancelled: true } }; // 四项都与读取失败时的后备值不同
  for (const key of KEYS) {
    const p = await setup(saved);
    const { get } = p.orca.storage;
    p.orca.storage.get = async (name) => {
      if (name === key) throw new Error('磁盘错误');
      return get(name);
    };
    await p.restart();
    const direct = await p.preview();
    assert.equal(direct.ok, false, key);
    assert.doesNotMatch(direct.error, PRIVATE, key);
    // 存储随后恢复，但内存中仍是后备值。
    p.orca.storage.get = get;
    assert.equal((await p.preview()).ok, false, key);
    assert.deepEqual(p.saved(), saved, key);
    p.stop();
  }
  const damaged = await setup({ ...SAVED, style: { ...STYLE, title: '' } });
  assert.match((await damaged.preview()).error, /重新保存/);
  damaged.stop();

  // 预览之后才出现的读取失败，同样不写入。
  const late = await setup();
  const { token } = await late.preview();
  late.orca.storage.get = async () => { throw new Error('磁盘错误'); };
  assert.match((await late.apply(token)).error, /读取异常/);
  assert.deepEqual(late.saved(), SAVED);
  assert.equal(late.stored.has(JOURNAL_KEY), false);
  late.stop();
});

test('导入期间停止插件，不再继续写入，由下次启动恢复', async () => {
  const p = await setup();
  const { set } = p.orca.storage;
  const gate = deferred();
  const { token } = await p.preview();
  let writes = 0;
  p.orca.storage.set = async (key, value) => {
    writes += 1;
    if (writes === 3) await gate.promise;
    return set(key, value);
  };
  const running = p.apply(token);
  await flush();
  p.stop();
  gate.resolve();
  assert.equal((await running).ok, false);
  assert.equal(writes, 3);
  p.orca.storage.set = set;
  await p.restart();
  assert.deepEqual(await p.current(), SAVED);
  assert.deepEqual(p.saved(), SAVED);
  p.stop();
});

test('导入清空待发通知并按新策略监测，不补发，后续通知正常', async () => {
  const p = await setup({ ...SAVED, policy: { ...POLICY, mode: 'orca' } });
  const run = (second) => {
    for (const [state, outcome, at] of [['working', undefined, second], ['done', 'success', second + 1]]) {
      p.emit({
        workspaceId: 'w', paneKey: 'p', sessionId: 's', state, receivedAt: T0 + at * 1000,
        mainAgent: { state, outcome, stateStartedAt: T0 + at * 1000 },
      });
    }
  };
  run(0);
  assert.equal((await p.request('notify.diagnostics')).pending, 1);
  const wanted = edit((data) => {
    data.policy.mode = 'always';
    data.types.success = true;
  });
  const { token } = await p.preview(wanted);
  assert.equal((await p.request('notify.diagnostics')).pending, 1); // 预览不影响待发通知
  assert.equal((await p.apply(token)).ok, true);
  await flush();
  assert.equal((await p.request('notify.diagnostics')).pending, 0);
  assert.equal(p.requests(), 0);
  run(10);
  for (let i = 0; i < 5; i += 1) await flush();
  assert.equal(p.requests(), 1);
  p.stop();
});

test('面板的长度上限与 worker 一致，入口位于概览', async () => {
  const [html, js] = await Promise.all(['index.html', 'panel.js']
    .map((name) => readFile(new URL(`../panel/${name}`, import.meta.url), 'utf8')));
  assert.equal(Number(/const PREFS_MAX = (\d+);/.exec(js)[1]), MAX_TEXT);
  const at = html.indexOf('id="prefs"');
  assert.ok(at > html.indexOf('id="page-overview"') && at < html.indexOf('id="page-rules"'));
  assert.match(html, /<div id="prefs-preview"[^>]* hidden>/);
  assert.doesNotMatch(js, /clipboard\??\.read/);
});
