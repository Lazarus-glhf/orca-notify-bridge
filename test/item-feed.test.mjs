import assert from 'node:assert/strict';
import { test } from 'node:test';

import { createItemReader } from '../src/item-cli.mjs';
import { createItemFeed } from '../src/item-feed.mjs';

const START = 1_800_000_000_000;
const SECRET = '机密标题-7788';
const OFF = {
  created: false, choice: false, reply: false, assigned: false, done: false, canceled: false, snooze: false,
  usage: false, poll: false, interval: 120,
};
// 最早的三类。其余类别在下面单独测试。
const ALL = { ...OFF, created: true, choice: true, reply: true };
const BOT = { id: 'bot-1', name: '小助手', agent: 'claude', paused: false };
const OTHER = { id: 'bot-2', name: '管家', agent: 'codex', paused: false };

const flush = () => new Promise((resolve) => { setImmediate(resolve); });
const signal = () => new AbortController().signal;
const done = (workspaceId = 'w1') => ({ workspaceId, paneKey: 'p', state: 'done' });

const BY = { bot: { kind: 'bot' }, owner: { kind: 'owner' }, limit: { kind: 'orca', why: 'usage-limit' } };
const made = (at, kind = 'bot') => ({ id: 'e1', kind: 'made', actor: { kind }, at, data: {} });
const question = (eventId, at, labels = [], change = {}) => ({
  eventId, text: '用哪个？', ...(at ? { asked: { actor: { kind: 'bot' }, at } } : {}),
  ...(labels.length ? { decisions: [{
    question: '用哪个？', replies: labels.map((label) => ({ label, recommended: false })),
  }] } : {}),
  ...change,
});

/** 假时钟、假 reader 与回调记录。 */
function setup(settings = ALL) {
  let time = START;
  let nextId = 0;
  let lastEvent = 10;
  const pending = new Map();
  const timers = {
    setTimeout(run, ms) { nextId += 1; pending.set(nextId, { run, at: time + ms }); return nextId; },
    clearTimeout(id) { pending.delete(id); },
  };
  const h = {
    pending, bots: [BOT], rows: new Map(), events: new Map(), gate: null, broken: new Set(),
    calls: [], items: [], cancelled: [], health: [], hidden: new Set(),
    now: () => time,
    /** 追加一个历史事件并更新事项，与 Orca 一样编号递增。 */
    log(uid, kind, actor, data = {}, change = {}) {
      lastEvent += 1;
      const id = `e${lastEvent}`;
      h.events.get(uid).push({ id, kind, actor, at: time, data });
      h.put(uid, { updatedAt: time, lastEventId: id, ...change });
      return id;
    },
    move: (uid, to, actor = BY.bot, change = {}) => h.log(uid, 'status', actor, { from: h.rows.get(uid).status, to }, {
      status: to, question: null, closedAt: ['done', 'canceled'].includes(to) ? time : null, ...change,
    }),
    assign: (uid, kind, actor = BY.bot) => h.log(uid, 'reassigned', actor, { to: { kind } }, { assignee: { kind } }),
    async advance(ms) {
      const end = time + ms;
      for (;;) {
        const [next] = [...pending].filter(([, t]) => t.at <= end).sort((a, b) => a[1].at - b[1].at);
        if (!next) break;
        pending.delete(next[0]);
        time = Math.max(time, next[1].at);
        next[1].run();
        await flush();
      }
      time = end;
      await flush();
    },
    /** 触发一次回调并等到查询完成。 */
    async trigger(payload = done()) { h.feed.event(payload); await h.advance(20_000); },
    put(uid, change = {}, events) {
      const row = {
        uid, number: 7, owner: { botId: BOT.id }, status: 'planned', title: SECRET,
        createdAt: time, updatedAt: time, snoozedUntil: null, question: null, ...h.rows.get(uid), ...change,
      };
      h.rows.set(uid, row);
      if (events || !h.events.has(uid)) h.events.set(uid, events ?? [made(row.createdAt)]);
      return row;
    },
    count: (name) => h.calls.filter((call) => call[0] === name).length,
    kinds: () => h.items.map((item) => item.kind),
  };
  const answer = async (name, value, ...args) => {
    h.calls.push([name, ...args]);
    if (h.gate) await h.gate;
    if (h.broken.has(name)) return null;
    return value();
  };
  h.reader = {
    roster: () => answer('roster', () => h.bots),
    list: (bot) => answer('list', () => [...h.rows.values()].filter((row) => row.owner.botId === bot.id
      && !['done', 'canceled'].includes(row.status) && !h.hidden.has(row.uid)), bot.id),
    show: (bot, uid, _, after) => answer('show', () => (h.rows.has(uid) ? {
      item: h.rows.get(uid),
      events: h.events.get(uid).filter(({ id }) => !after || Number(id.slice(1)) > Number(after.slice(1))),
      ...(h.partial && { partial: true }), ...(h.openAsk && { openAsk: h.openAsk }),
    } : null), bot.id, uid, after),
  };
  h.feed = createItemFeed({
    reader: h.reader, now: h.now, timers,
    onItem: (item) => { h.items.push(item); },
    onCancel: (id) => { h.cancelled.push(id); },
    onHealth: (ok) => { h.health.push(ok); },
  });
  h.feed.configure(settings);
  return h;
}

test('关闭心跳时，初始化、改设置和等待都不查询，也没有定时器', async () => {
  const h = setup();
  h.feed.configure({ ...ALL, created: false });
  h.feed.configure(null);
  h.feed.configure(ALL);
  await h.advance(86_400_000);
  assert.equal(h.pending.size, 0);
  assert.deepEqual(h.calls, []);
});

test('全部类别关闭或暂停时，心跳和回调都不查询', async () => {
  for (const settings of [{ ...OFF, poll: true }, null]) {
    const h = setup(settings);
    await h.trigger();
    await h.advance(3_600_000);
    assert.deepEqual(h.calls, []);
  }
});

test('只由完成或等待状态触发，约 2 秒内的多次回调合并', async () => {
  const h = setup();
  for (const payload of [null, {}, { state: 'working' }, { state: 'other' }]) h.feed.event(payload);
  assert.equal(h.pending.size, 0);
  h.feed.event(done());
  h.feed.event({ state: 'blocked' });
  h.feed.event({ state: 'working', mainAgent: { state: 'waiting' } });
  await h.advance(1900);
  assert.equal(h.calls.length, 0);
  await h.advance(200);
  assert.equal(h.count('list'), 1);
  assert.deepEqual(h.health, [true]);
  assert.equal(h.pending.size, 0);
});

test('连续回调受最短间隔限制，查询中只排队一次', async () => {
  const h = setup();
  for (let i = 0; i < 100; i += 1) { h.feed.event(done()); await h.advance(100); }
  assert.equal(h.count('list'), 1);
  await h.advance(6900);
  assert.equal(h.count('list'), 1);
  await h.advance(100);
  assert.equal(h.count('list'), 2, '距上次结束满 15 秒');
  const before = h.count('list');

  let open;
  h.gate = new Promise((resolve) => { open = resolve; });
  h.feed.event(done());
  await h.advance(15_000);
  for (let i = 0; i < 5; i += 1) { h.feed.event(done()); await h.advance(6000); }
  assert.equal(h.count('list'), before + 1, '查询不重叠');
  h.gate = null;
  open();
  await flush();
  await h.advance(14_999);
  assert.equal(h.count('list'), before + 1);
  await h.advance(60_000);
  assert.equal(h.count('list'), before + 2);
});

test('心跳与回调共用 15 秒最短间隔，心跳从上次查询结束重新计时', async () => {
  const settings = { ...ALL, poll: true, interval: 30 };
  const h = setup(settings);
  const lists = async (ms) => { await h.advance(ms); return h.count('list'); };
  assert.equal(await lists(29_000), 0);
  h.feed.event(done());
  assert.equal(await lists(1000), 1, '第 30 秒心跳');
  assert.equal(await lists(1000), 1, '第 31 秒不再查询');
  h.feed.event(done());
  assert.equal(await lists(13_999), 1);
  assert.equal(await lists(1), 2, '第 45 秒');
  assert.equal(await lists(29_999), 2, '原定第 60 秒的心跳已顺延');
  assert.equal(await lists(1), 3, '第 75 秒');
  h.feed.configure(null);
  h.feed.configure(settings);
  h.feed.event(done());
  assert.equal(await lists(14_999), 3, '暂停后恢复也不缩短间隔');
  assert.equal(await lists(1), 4);
});

test('失败退避最长 600 秒，设定间隔更长时以设定为准', async () => {
  for (const [interval, delays] of [[30, [30, 60, 120, 240, 480, 600, 600]], [3600, [3600, 3600, 3600]]]) {
    const h = setup({ ...ALL, poll: true, interval });
    h.broken.add('list');
    for (const [index, seconds] of delays.entries()) {
      await h.advance(seconds * 1000 - 1);
      assert.equal(h.health.length, index);
      await h.advance(1);
      assert.equal(h.health.length, index + 1);
    }
  }
});

test('首次回调不刷历史，但不漏掉启用之后的新事项', async () => {
  const h = setup(null);
  h.put('old');
  h.put('asked', { status: 'needs_you', question: question('e5', START, ['甲']) });
  await h.advance(1000);
  h.feed.configure(ALL);
  await h.advance(1000);
  h.put('new');
  h.put('old', { updatedAt: h.now() });
  await h.trigger();
  assert.deepEqual(h.items.map(({ verify, ...item }) => item), [
    { id: 'item:new', kind: 'created', number: 7, workspace: '小助手', agent: 'claude' },
  ]);
  assert.ok(!JSON.stringify(h.items).includes(SECRET));
  await h.trigger();
  assert.equal(h.items.length, 1, '重复查询不重发');
  assert.equal(h.count('show'), 1);
});

test('旧事项在启用后提问会提醒，追问再次提醒，部分回答不重报', async () => {
  const h = setup(null);
  h.put('a');
  await h.advance(1000);
  h.feed.configure(ALL);
  await h.advance(1000);
  h.put('a', { status: 'needs_you', updatedAt: h.now(), question: question('e5', h.now(), ['甲', '乙']) });
  await h.trigger();
  assert.deepEqual(h.kinds(), ['choice']);

  h.put('a', { updatedAt: h.now(), question: question('e5', h.now(), ['甲', '乙'], { partiallyAnswered: true }) });
  await h.trigger();
  assert.deepEqual(h.kinds(), ['choice']);

  h.put('a', { updatedAt: h.now(), question: question('e9', h.now()) });
  await h.trigger();
  assert.deepEqual(h.kinds(), ['choice', 'reply']);
  assert.deepEqual(h.cancelled, ['item:a'], '旧提问先取消');
  assert.equal(await h.items[0].verify(signal()), null);
  assert.equal((await h.items[1].verify(signal())).question, '用哪个？');
});

test('新建时就提问只提醒一次；提问类别关闭时按新建提醒', async () => {
  for (const [settings, kind] of [[ALL, 'choice'], [{ ...ALL, choice: false }, 'created']]) {
    const h = setup(settings);
    h.put('a', { status: 'needs_you', question: question('e2', START, ['甲']) });
    await h.trigger();
    h.put('a', { status: 'in_progress', question: null, updatedAt: h.now() });
    await h.trigger();
    assert.deepEqual(h.kinds(), [kind]);
  }
});

test('只提醒 Bot 创建的事项；waiting 不算需要用户', async () => {
  const h = setup();
  h.put('user', { madeBy: { botId: BOT.id } }, [made(START, 'user')]);
  h.put('unknown', {}, []);
  await h.trigger();
  h.put('user', { status: 'waiting', updatedAt: h.now() });
  await h.trigger();
  assert.deepEqual(h.items, []);
  assert.deepEqual(h.health, [true, true]);
});

test('没有 asked 时用历史事件判断时间；没有问题正文时按状态提醒回复', async () => {
  const h = setup(null);
  const status = (id, at) => ({ id, kind: 'status', actor: { kind: 'bot' }, at, data: { to: 'needs_you' } });
  h.put('old', { status: 'needs_you', question: question('e3', 0) }, [
    made(START), { id: 'e3', kind: 'comment', at: START, data: {} },
  ]);
  h.put('fresh', {});
  h.put('bare', {});
  await h.advance(1000);
  h.feed.configure(ALL);
  await h.advance(1000);
  const at = h.now();
  h.put('old', { updatedAt: at });
  h.put('fresh', { status: 'needs_you', updatedAt: at, question: question('e3', 0) }, [
    made(START), { id: 'e3', kind: 'comment', at, data: {} },
  ]);
  h.put('bare', { status: 'needs_you', updatedAt: at }, [made(START), status('e4', at)]);
  await h.trigger();
  assert.deepEqual(h.items.map(({ id, kind }) => [id, kind]), [['item:fresh', 'reply'], ['item:bare', 'reply']]);
  assert.deepEqual(await h.items[1].verify(signal()), { title: SECRET, question: '', options: [] });
  const shows = h.count('show');
  await h.trigger();
  assert.equal(h.count('show'), shows, '没有变化时不重复查详情');
  assert.deepEqual(h.cancelled, []);
});

test('历史不完整时不推断提问时间，已知的提问标识仍然有效', async () => {
  for (const [partial, kinds] of [[true, []], [false, ['reply']]]) {
    const h = setup({ ...ALL, created: false });
    h.partial = partial;
    h.put('a', { status: 'needs_you' }, [
      made(START), { id: 'e2', kind: 'status', actor: { kind: 'bot' }, at: START, data: { to: 'needs_you' } },
    ]);
    await h.trigger();
    await h.trigger();
    assert.deepEqual([h.kinds(), h.count('show'), h.health], [kinds, 1, [true, true]]);
    if (partial) continue;
    h.partial = true;
    assert.equal(await h.items[0].verify(signal()), null, '无法确认仍是同一次提问');
  }
  const h = setup();
  h.partial = true;
  h.put('a', { status: 'needs_you', question: question('e900', START, ['甲']) });
  await h.trigger();
  assert.deepEqual(h.kinds(), ['choice']);
  assert.deepEqual((await h.items[0].verify(signal())).options, ['甲']);
});

test('已解决、暂缓或 Bot 离开名单时取消；过期的暂缓不影响提醒', async () => {
  const asks = (at) => ({ status: 'needs_you', question: question('e5', at, ['甲']) });
  for (const change of [
    { status: 'done', question: null }, { status: 'in_progress', question: null }, { snoozedUntil: START + 1e9 },
  ]) {
    const h = setup();
    h.put('a', asks(START));
    await h.trigger();
    assert.equal(h.items.length, 1);
    h.put('a', { ...change, updatedAt: h.now() });
    assert.equal(await h.items[0].verify(signal()), null);
    await h.trigger();
    assert.deepEqual(h.cancelled, ['item:a']);
  }

  const h = setup();
  h.put('a', { ...asks(START), snoozedUntil: START - 1 });
  h.put('b', { ...asks(START), snoozedUntil: START + 7000 });
  await h.trigger();
  assert.deepEqual(h.items.map((item) => item.id), ['item:a']);
  await h.trigger();
  assert.deepEqual(h.items.map((item) => item.id), ['item:a', 'item:b'], '暂缓到期后仍会提醒');
  h.bots = [{ ...BOT, paused: true }];
  await h.advance(300_000);
  await h.trigger();
  assert.deepEqual(h.cancelled.sort(), ['item:a', 'item:b']);
});

test('缓存名单，新工作区的回调会发现新 Bot；跳过暂停和其他主机', async () => {
  const h = setup();
  await h.trigger();
  await h.trigger();
  assert.equal(h.count('roster'), 1);
  h.bots = [BOT, OTHER, { ...OTHER, id: 'bot-3', paused: true }, { ...OTHER, id: 'bot-4', server: { name: 's' } }];
  h.put('b', { owner: { botId: OTHER.id } });
  await h.trigger(done('w2'));
  assert.equal(h.count('roster'), 2);
  assert.deepEqual(h.items.map((item) => [item.workspace, item.agent]), [['管家', 'codex']]);
  assert.ok(!h.calls.some((call) => ['bot-3', 'bot-4'].includes(call[1])));
  await h.advance(240_000);
  await h.trigger(done('w2'));
  assert.equal(h.count('roster'), 2, '约 5 分钟内沿用');
  await h.advance(60_000);
  await h.trigger(done('w2'));
  assert.equal(h.count('roster'), 3);
});

test('心跳按设定秒数查询；失败时退避，恢复后还原', async () => {
  const h = setup({ ...ALL, poll: true, interval: 30 });
  await h.advance(29_000);
  assert.equal(h.health.length, 0);
  h.feed.configure({ ...ALL, poll: true, interval: 30 }); // 重复配置不重置计时
  await h.advance(1000);
  assert.deepEqual(h.health, [true]);
  h.broken.add('list');
  await h.advance(30_000);
  assert.deepEqual(h.health, [true, false]);
  await h.advance(59_000);
  assert.equal(h.health.length, 2);
  h.broken.clear();
  await h.advance(1000);
  assert.equal(h.health.length, 3);
  await h.advance(30_000);
  assert.deepEqual(h.health, [true, false, true, true]);
  h.feed.configure({ ...ALL, poll: true, interval: 60 });
  await h.advance(59_000);
  assert.equal(h.health.length, 4);
  h.feed.configure(ALL);
  assert.equal(h.pending.size, 0);
});

test('关闭心跳时失败不自动重试，下次回调补上', async () => {
  for (const name of ['roster', 'list', 'show']) {
    const h = setup();
    h.put('a');
    h.broken.add(name);
    await h.trigger();
    assert.deepEqual([h.health, h.items, h.pending.size], [[false], [], 0]);
    await h.advance(3_600_000);
    assert.equal(h.health.length, 1);
    h.broken.clear();
    await h.trigger();
    assert.deepEqual(h.kinds(), ['created']);
  }
});

test('暂停、停用类别和停止会丢弃在途结果并取消待发', async () => {
  for (const act of [(h) => h.feed.configure(null), (h) => h.feed.stop()]) {
    const h = setup({ ...ALL, poll: true });
    h.put('a');
    let open;
    h.gate = new Promise((resolve) => { open = resolve; });
    h.feed.event(done());
    await h.advance(2500);
    act(h);
    open();
    await h.advance(3_600_000);
    assert.deepEqual([h.items, h.health, h.pending.size, h.calls.length], [[], [], 0, 1]);
  }

  const h = setup();
  h.put('a');
  await h.trigger();
  h.feed.configure({ ...ALL, created: false });
  assert.deepEqual(h.cancelled, ['item:a']);
  assert.equal(await h.items[0].verify(signal()), null);
  h.feed.configure(ALL);
  await h.trigger();
  assert.equal(h.items.length, 1, '重新启用不补发旧事项');
  h.put('b');
  await h.trigger();
  h.feed.stop();
  assert.equal(await h.items[1].verify(signal()), null);
  h.feed.configure(ALL);
  h.feed.event(done());
  assert.equal(h.pending.size, 0);
});

test('verify 重新核对事项、所属 Bot、类别和问题', async () => {
  const start = async () => {
    const h = setup();
    h.put('a', { status: 'needs_you', question: question('e5', START, ['甲', '乙']) });
    await h.trigger();
    return h;
  };
  const h = await start();
  assert.deepEqual(await h.items[0].verify(signal()), {
    title: SECRET, question: '用哪个？', options: ['甲', '乙'],
    decisions: [{ question: '用哪个？', replies: [{ label: '甲' }, { label: '乙' }] }],
  });
  const aborted = new AbortController();
  aborted.abort();
  assert.equal(await h.items[0].verify(aborted.signal), null);

  for (const change of [
    { uid: 'b' }, { owner: { botId: OTHER.id } }, { status: 'waiting' }, { title: null },
    { question: question('e6', START, ['甲']) }, { question: question('e5', START) },
  ]) {
    const c = await start();
    c.put('a', change);
    assert.equal(await c.items[0].verify(signal()), null, JSON.stringify(change));
  }
  h.broken.add('show');
  assert.equal(await h.items[0].verify(signal()), null);
  h.reader.show = () => { throw new Error('x'); };
  assert.equal(await h.items[0].verify(signal()), null);
});

test('reader 调用逐个执行，复查先于扫描的后续查询，已取消的排队请求不启动', async () => {
  const h = setup();
  const original = { ...h.reader };
  const started = [];
  const release = [];
  let active = 0;
  let peak = 0;
  for (const name of ['roster', 'list', 'show']) {
    h.reader[name] = async (...args) => {
      started.push(name === 'show' ? args[1] : name);
      active += 1;
      peak = Math.max(peak, active);
      await new Promise((resolve) => { release.push(resolve); });
      active -= 1;
      return original[name](...args);
    };
  }
  const step = async () => { release.shift()(); await flush(); };
  for (const uid of ['a', 'b', 'c']) h.put(uid);
  h.feed.event(done());
  await h.advance(2000);
  for (let i = 0; i < 3; i += 1) await step();
  assert.deepEqual(started, ['roster', 'list', 'a', 'b']);

  const aborted = new AbortController();
  const dropped = h.items[0].verify(aborted.signal);
  const kept = h.items[0].verify(signal());
  aborted.abort();
  assert.equal(await dropped, null, '取消后立即返回');
  await step();
  assert.deepEqual(started.slice(4), ['a'], '不等整轮扫描结束');
  await step();
  assert.equal((await kept).title, SECRET);
  assert.deepEqual(started.slice(5), ['c']);
  await step();
  assert.deepEqual([h.items.length, h.health], [3, [true]]);

  const checks = h.items.map((item) => item.verify(signal()));
  await flush();
  assert.equal(started.length, 7, '批量复查只启动一个');
  h.feed.configure(null);
  await step();
  assert.deepEqual(await Promise.all(checks), [null, null, null]);
  assert.deepEqual([started.length, peak, active], [7, 1, 0]);
});

test('复查出错或中途取消后，后续查询照常进行', async () => {
  const h = setup();
  h.put('a');
  await h.trigger();
  const { show } = h.reader;
  h.reader.show = () => new Promise(() => {});
  const hung = new AbortController();
  const stuck = h.items[0].verify(hung.signal);
  await flush();
  h.reader.show = async () => { throw new Error('x'); };
  const failed = h.items[0].verify(signal());
  hung.abort();
  assert.deepEqual(await Promise.all([stuck, failed]), [null, null]);
  h.reader.show = show;
  assert.equal((await h.items[0].verify(signal())).title, SECRET);
  h.put('b');
  await h.trigger();
  assert.equal(h.items.length, 2);
});

test('多个问题时编号，选项对应各自的问题', async () => {
  const h = setup();
  const decisions = [
    { question: '颜色', multi: true, replies: [{ label: '红', detail: '说明', recommended: true }, { label: '蓝' }] },
    { question: '备注', replies: [] },
  ];
  h.openAsk = { eventId: 'e5', questions: ['颜色', '备注', 7], extra: 1 };
  h.put('a', {
    status: 'needs_you', question: { ...question('e5', START), gist: '请确认', decisions, partiallyAnswered: true },
  });
  await h.trigger();
  assert.deepEqual(await h.items[0].verify(signal()), {
    title: SECRET, question: '请确认\n1. 颜色\n2. 备注', options: ['1. 红', '1. 蓝'], gist: '请确认',
    decisions: [
      { question: '颜色', replies: [{ label: '红', recommended: true }, { label: '蓝' }], multi: true },
      { question: '备注', replies: [] },
    ],
    partiallyAnswered: true, openAsk: { eventId: 'e5', questions: ['颜色', '备注'] },
  });
});

// ---- 其余类别 ----

const only = (...kinds) => ({ ...OFF, ...Object.fromEntries(kinds.map((kind) => [kind, true])) });
const EVERY = only('created', 'choice', 'reply', 'assigned', 'done', 'canceled', 'snooze', 'usage');
const PLAIN = { title: SECRET, question: '', options: [] };

/** 事项都在启用之前创建，并已完成第一次查询。 */
async function baseline(settings, ...uids) {
  const h = setup(null);
  for (const uid of uids) h.put(uid, { status: 'working', lastEventId: 'e1' });
  await h.advance(1000);
  h.feed.configure(settings);
  await h.advance(1000);
  await h.trigger();
  assert.deepEqual([h.items, h.count('show'), h.health], [[], 0, [true]], '启用前的事项不查详情');
  return h;
}

test('完成和取消：从未提醒过的事项也能发现，用户自己关闭的不提醒，同一次关闭只查一次', async () => {
  const h = await baseline(only('done', 'canceled'), 'a', 'b', 'c', 'd');
  h.move('a', 'done');
  h.move('b', 'canceled');
  h.move('c', 'done', BY.owner);
  await h.trigger();
  assert.deepEqual(h.items.map(({ id, kind }) => [id, kind]), [['item:a', 'done'], ['item:b', 'canceled']]);
  assert.deepEqual(reads(h), [['a', 'e1'], ['a', null], ['b', 'e1'], ['b', null], ['c', 'e1']], '只为要提醒的核对归属');
  assert.deepEqual(await h.items[0].verify(signal()), PLAIN);
  const shows = h.count('show');
  h.log('a', 'commented', BY.bot);
  await h.trigger();
  assert.deepEqual([h.count('show'), h.items.length, h.cancelled], [shows, 2, []]);
});

test('完成和取消各自独立，都关闭时不为消失的事项查详情', async () => {
  for (const [kinds, expected, shows] of [
    [['done'], ['done'], [['a', 'e1'], ['a', null], ['b', 'e1']]],
    [['canceled'], ['canceled'], [['a', 'e1'], ['b', 'e1'], ['b', null]]],
    [['usage'], [], []],
  ]) {
    const h = await baseline(only(...kinds), 'a', 'b');
    h.move('a', 'done');
    h.move('b', 'canceled');
    await h.trigger();
    assert.deepEqual([h.kinds(), reads(h)], [expected, shows]);
  }
});

test('重新打开后旧的完成提醒作废，再次关闭会再提醒', async () => {
  const h = await baseline(only('done'), 'a');
  h.move('a', 'done');
  await h.trigger();
  h.move('a', 'working', BY.owner);
  assert.equal(await h.items[0].verify(signal()), null);
  await h.trigger();
  assert.deepEqual(h.cancelled, ['item:a']);
  h.move('a', 'done');
  await h.trigger();
  assert.deepEqual(h.kinds(), ['done', 'done']);
  assert.deepEqual(await h.items[1].verify(signal()), PLAIN);
  h.move('a', 'working');
  h.move('a', 'done');
  assert.equal(await h.items[1].verify(signal()), null, '不是同一次关闭');
});

test('列表缺页、换 Bot 和查询失败都不会误报完成', async () => {
  const h = await baseline(only('done'), 'a', 'b', 'c');
  h.hidden.add('a');
  h.put('b', { owner: { botId: OTHER.id } });
  h.move('b', 'done');
  await h.trigger();
  assert.deepEqual([h.items, h.health.at(-1), h.count('show')], [[], true, 2]);
  await h.trigger();
  assert.equal(h.count('show'), 3, '仍开放的继续核对，换了 Bot 的不再查');

  h.move('a', 'done');
  h.broken.add('list');
  await h.trigger();
  assert.deepEqual([h.items, h.health.at(-1), h.count('show')], [[], false, 3], '列表失败时不判断');
  h.broken.clear();
  h.broken.add('show');
  await h.trigger();
  assert.deepEqual([h.items, h.health.at(-1)], [[], false]);
  h.broken.clear();
  await h.trigger();
  assert.deepEqual([h.items.map(({ id }) => id), h.health.at(-1)], [['item:a'], true], '恢复后补上');

  h.rows.delete('c');
  const shows = h.count('show');
  for (let i = 0; i < 5; i += 1) await h.trigger();
  assert.deepEqual([h.count('show') - shows, h.items.length, h.health.at(-1)], [3, 1, true], '一直查不到时放弃');
});

test('读详情时才发现已关闭，立即按完成提醒；关闭时只发一条', async () => {
  const h = setup(EVERY);
  h.put('a', { lastEventId: 'e1' });
  const { list } = h.reader;
  h.reader.list = async (bot) => {
    const rows = await list(bot);
    h.reader.list = list;
    h.move('a', 'done');
    return rows;
  };
  await h.trigger();
  await h.trigger();
  assert.deepEqual([h.kinds(), h.cancelled], [['done'], []]);

  h.put('b', { status: 'needs_you', lastEventId: 'e1', question: question('e1', h.now(), ['甲']) });
  await h.trigger();
  h.assign('b', 'owner');
  h.move('b', 'canceled');
  await h.trigger();
  assert.deepEqual([h.kinds(), h.cancelled], [['done', 'choice', 'canceled'], ['item:b']]);
});

test('转交：只提醒 Bot 转给用户的，之后的评论不重发，再次转交会再提醒', async () => {
  const h = await baseline(only('assigned'), 'a', 'b', 'c');
  h.assign('a', 'owner');
  h.assign('b', 'owner', BY.owner);
  h.log('c', 'commented', BY.bot);
  await h.trigger();
  assert.deepEqual(h.items.map(({ id, kind }) => [id, kind]), [['item:a', 'assigned']]);
  assert.deepEqual(reads(h), [['a', 'e1'], ['a', null], ['b', 'e1']], '没有转给用户的不查');
  assert.deepEqual(await h.items[0].verify(signal()), PLAIN);
  h.log('a', 'commented', BY.bot);
  await h.trigger();
  assert.deepEqual([h.items.length, h.cancelled], [1, []]);
  assert.deepEqual(await h.items[0].verify(signal()), PLAIN);

  h.assign('a', 'bot', BY.owner);
  assert.equal(await h.items[0].verify(signal()), null);
  h.assign('a', 'owner');
  assert.equal(await h.items[0].verify(signal()), null, '不是同一次转交');
  await h.trigger();
  assert.deepEqual([h.kinds(), h.cancelled], [['assigned', 'assigned'], ['item:a']]);
  h.assign('a', 'bot');
  await h.trigger();
  assert.equal(h.cancelled.length, 2);
});

test('启用前已转交或已关闭的不提醒，历史不完整时也不推断', async () => {
  const h = setup(null);
  h.put('a');
  h.assign('a', 'owner');
  await h.advance(1000);
  h.feed.configure(EVERY);
  await h.advance(1000);
  h.log('a', 'commented', BY.bot);
  await h.trigger();
  assert.deepEqual(h.items, []);

  const p = await baseline(EVERY, 'a', 'b', 'c');
  p.partial = true;
  p.assign('a', 'owner');
  p.move('b', 'waiting', BY.limit);
  p.move('c', 'done');
  await p.trigger();
  assert.deepEqual([p.items, p.health.at(-1)], [[], true]);
});

test('用量暂停：只认 Orca 记录的原因，延长不重发，恢复后再次暂停会再提醒', async () => {
  const h = await baseline(only('usage'), 'a', 'b', 'c');
  h.move('a', 'waiting', BY.limit, { wait: { text: '10:00' } });
  h.move('b', 'waiting', BY.bot, { wait: { text: 'usage-limit' } });
  h.move('c', 'waiting', { kind: 'orca', why: 'wait' });
  await h.trigger();
  assert.deepEqual(h.items.map(({ id, kind }) => [id, kind]), [['item:a', 'usage']]);
  assert.deepEqual(await h.items[0].verify(signal()), PLAIN);

  h.move('a', 'waiting', BY.limit, { wait: { text: '12:00' } });
  await h.trigger();
  assert.deepEqual([h.items.length, h.cancelled], [1, []]);
  assert.deepEqual(await h.items[0].verify(signal()), PLAIN);

  h.move('a', 'working', BY.limit);
  assert.equal(await h.items[0].verify(signal()), null);
  h.move('a', 'waiting', BY.limit);
  await h.trigger();
  assert.deepEqual([h.kinds(), h.cancelled], [['usage', 'usage'], ['item:a']]);
  h.move('a', 'waiting', BY.bot);
  assert.equal(await h.items[1].verify(signal()), null, '已改为普通等待');
});

test('暂缓到期：已提醒过的提问也再提醒一次，没有新增定时器', async () => {
  const h = await baseline(only('choice', 'snooze'), 'a');
  const id = h.log('a', 'commented', BY.bot);
  h.move('a', 'needs_you', BY.bot, { question: question(id, h.now(), ['甲']) });
  await h.trigger();
  h.log('a', 'snoozed', BY.owner, {}, { snoozedUntil: h.now() + 30_000 });
  await h.trigger();
  assert.deepEqual([h.kinds(), h.cancelled], [['choice'], ['item:a']]);
  assert.equal(h.pending.size, 0);
  await h.advance(60_000);
  assert.equal(h.items.length, 1, '等到下次查询');
  await h.trigger();
  await h.trigger();
  assert.deepEqual(h.kinds(), ['choice', 'snooze']);
  assert.deepEqual(await h.items[1].verify(signal()), PLAIN);
  h.log('a', 'snoozed', BY.owner, {}, { snoozedUntil: h.now() + 10_000 });
  assert.equal(await h.items[1].verify(signal()), null, '又被暂缓');
  await h.trigger();
  await h.trigger();
  assert.deepEqual(h.kinds(), ['choice', 'snooze', 'snooze']);
});

test('暂缓到期：可单独开启；提前解除、已处理、未到期和启用前到期的都不提醒', async () => {
  const h = await baseline(only('snooze'), 'asked', 'mine', 'lifted', 'solved', 'later', 'idle');
  h.put('past', { status: 'needs_you', snoozedUntil: START });
  h.move('asked', 'needs_you');
  h.move('solved', 'needs_you');
  h.move('lifted', 'needs_you');
  h.assign('mine', 'owner');
  for (const uid of ['asked', 'mine', 'lifted', 'solved', 'idle']) {
    h.log(uid, 'snoozed', BY.owner, {}, { snoozedUntil: h.now() + 21_000 });
  }
  h.log('later', 'snoozed', BY.owner, {}, { status: 'needs_you', snoozedUntil: h.now() + 1e9 });
  await h.trigger();
  assert.deepEqual(h.items, []);
  h.log('lifted', 'unsnoozed', BY.owner, {}, { snoozedUntil: null });
  h.move('solved', 'working', BY.owner);
  await h.trigger();
  assert.deepEqual(h.items.map(({ id, kind }) => [id, kind]), [['item:asked', 'snooze'], ['item:mine', 'snooze']]);
  h.assign('mine', 'bot', BY.owner);
  assert.equal(await h.items[1].verify(signal()), null);
});

test('同时有多种变化时只发优先的一条，关闭的类别不会吞掉其他类别', async () => {
  for (const [settings, kind] of [
    [EVERY, 'choice'], [{ ...EVERY, choice: false }, 'assigned'],
    [{ ...EVERY, choice: false, assigned: false }, 'snooze'],
    [{ ...EVERY, choice: false, assigned: false, snooze: false }, 'created'],
  ]) {
    const h = setup(settings);
    h.put('a');
    const id = h.log('a', 'commented', BY.bot);
    h.move('a', 'needs_you', BY.bot, { question: question(id, h.now(), ['甲']) });
    h.assign('a', 'owner');
    h.put('a', { snoozedUntil: h.now() + 1000 });
    await h.trigger();
    h.log('a', 'commented', BY.bot);
    await h.trigger();
    assert.deepEqual(h.kinds(), [kind]);
  }
  const h = setup(EVERY);
  h.put('a');
  h.move('a', 'waiting', BY.limit);
  await h.trigger();
  assert.deepEqual(h.kinds(), ['usage']);
});

test('用户自己提问或改状态不提醒', async () => {
  const h = await baseline(EVERY, 'asked', 'comment', 'status', 'bot');
  h.move('asked', 'needs_you', BY.owner, { question: question('e90', h.now(), ['甲'], { asked: { actor: BY.owner, at: h.now() } }) });
  const id = h.log('comment', 'commented', BY.owner);
  h.move('comment', 'needs_you', BY.owner, { question: question(id, 0) });
  h.move('status', 'needs_you', BY.owner);
  h.move('bot', 'needs_you');
  await h.trigger();
  await h.trigger();
  assert.deepEqual(h.items.map(({ id: uid, kind }) => [uid, kind]), [['item:bot', 'reply']]);
  assert.deepEqual(await h.items[0].verify(signal()), PLAIN);
});

test('混合题：两个开关任一启用都能收到，只发一条', async () => {
  const decisions = [{ question: '颜色', replies: [{ label: '红' }] }, { question: '备注', replies: [] }];
  for (const [kinds, kind] of [[['choice'], 'choice'], [['reply'], 'reply'], [['choice', 'reply'], 'choice']]) {
    const h = setup(only(...kinds));
    h.put('a', { status: 'needs_you', question: { ...question('e5', START), decisions } });
    await h.trigger();
    h.log('a', 'commented', BY.bot);
    await h.trigger();
    assert.deepEqual(h.kinds(), [kind]);
    assert.deepEqual((await h.items[0].verify(signal())).decisions, decisions);
  }
});

const MATE = { kind: 'person', source: 'orca', role: 'member', userId: 'member-123' };
const OWNER = { kind: 'owner' };
const madeFor = (at, actsFor) => [{ ...made(at), data: { actsFor } }];
/** 各次 show 的起点，null 表示从头读，即核对归属或首次读取。 */
const reads = (h) => h.calls.filter(([name]) => name === 'show').map(([, , uid, after]) => [uid, after]);
const origins = (h) => reads(h).filter(([, after]) => after === null).map(([uid]) => uid);

/** 让一个已查询过的旧事项发生指定的变化。 */
const CHANGES = {
  choice(h, uid) { CHANGES.reply(h, uid, ['甲', '乙']); },
  reply(h, uid, labels = []) {
    h.move(uid, 'needs_you');
    const id = h.log(uid, 'commented', BY.bot);
    h.put(uid, { question: question(id, h.now(), labels) });
  },
  assigned(h, uid) { h.assign(uid, 'owner'); },
  usage(h, uid) { h.move(uid, 'waiting', BY.limit); },
  snooze(h, uid) { h.assign(uid, 'owner'); h.put(uid, { snoozedUntil: h.now() + 1000 }); },
  done(h, uid) { h.move(uid, 'done'); },
  canceled(h, uid) { h.move(uid, 'canceled'); },
};

/** 启用前创建、已查询过一次的事项，归属证据只在 made 事件里。 */
async function existing(settings, events, change = {}) {
  const h = setup(settings);
  const old = START - 5000;
  h.put('x', { createdAt: old, updatedAt: old, lastEventId: 'e1', status: 'in_progress', ...change }, events);
  await h.trigger();
  assert.deepEqual([h.items, h.count('show')], [[], 0], '没有变化时不查历史');
  return h;
}

test('归属：旧事项的证据只在 made 里时，队友的七类变化都不提醒，本人的照常', async () => {
  for (const [kind, change] of Object.entries(CHANGES)) {
    for (const [events, kinds] of [[madeFor(START - 5000, [MATE]), []], [[made(START - 5000)], [kind]]]) {
      const h = await existing(only(kind), events);
      change(h, 'x');
      await h.trigger();
      assert.deepEqual([h.kinds(), origins(h), h.health.at(-1)], [kinds, ['x'], true], kind);
      if (kinds.length) assert.equal((await h.items[0].verify(signal()))?.title, SECRET, kind);
      await h.trigger();
      assert.deepEqual([h.kinds(), origins(h)], [kinds, ['x']], `${kind}：只核对一次`);
    }
  }
  const h = await existing(only('created'), [made(START - 5000)]);
  h.put('y', {}, madeFor(h.now(), [MATE]));
  await h.trigger();
  assert.deepEqual(h.items, []);
});

test('归属：确认是队友的之后不再为它查询，再有变化或关闭也不提醒', async () => {
  const h = await existing(EVERY, madeFor(START - 5000, [MATE]));
  CHANGES.choice(h, 'x');
  await h.trigger();
  const shows = h.count('show');
  for (const change of [CHANGES.reply, CHANGES.assigned, CHANGES.usage, CHANGES.done]) {
    change(h, 'x');
    await h.trigger();
  }
  assert.deepEqual([h.items, h.count('show'), h.health.at(-1)], [[], shows, true]);
});

test('归属：混合成员、未知第三方和异常格式都不算本人', async () => {
  const cases = [
    // 本人
    [undefined, true], [null, true], [[], true], [[OWNER], true], [[{ kind: 'owner', role: 'owner' }], true],
    [[{ kind: 'person', source: 'orca', role: 'owner' }], true], [[{ kind: 'person', role: 'owner' }], true],
    // 含其他人
    [[MATE], false], [[MATE, OWNER], false], [[OWNER, MATE], false], [[OWNER, { kind: 'unknown' }], false],
    // role 缺失、未知或自相矛盾
    [[{ kind: 'person' }], false], [[{ kind: 'person', source: 'orca' }], false],
    [[{ kind: 'person', source: 'orca', role: 'guest' }], false], [[{ kind: 'person', source: 'orca', role: 'Owner' }], false],
    [[{ kind: 'person', source: 'slack', role: 'owner' }], false], [[{ kind: 'owner', role: 'member' }], false],
    // 未知或异常格式
    [[{ kind: 'unknown' }], false], [[{ role: 'owner' }], false], [[{}], false], [[null], false], [['owner'], false],
    [OWNER, false], ['owner', false], [0, false], [false, false],
  ];
  for (const [actsFor, own] of cases) {
    const name = JSON.stringify(actsFor) ?? 'undefined';
    const h = await existing(only('assigned'), madeFor(START - 5000, actsFor));
    h.assign('x', 'owner');
    await h.trigger();
    assert.equal(h.items.length, own ? 1 : 0, `made ${name}`);

    // 事项自身的 actsFor 同样判断，此时 made 里没有。
    const row = await existing(only('assigned'), [made(START - 5000)], { actsFor });
    row.assign('x', 'owner');
    await row.trigger();
    assert.equal(row.items.length, own ? 1 : 0, `item ${name}`);

    // 关闭事件写明是替别人做的，也不提醒。
    const closed = await existing(only('done'), [made(START - 5000)]);
    closed.log('x', 'status', BY.bot, { to: 'done', actsFor }, { status: 'done' });
    await closed.trigger();
    assert.equal(closed.items.length, own ? 1 : 0, `closed ${name}`);
  }

  const h = await existing(only('assigned'), [{ ...made(START - 5000), actor: MATE }]);
  h.assign('x', 'owner');
  await h.trigger();
  assert.deepEqual(h.items, [], '队友亲自创建');
});

test('归属：people 只在首次列表出现过也一直有效，出现时立即取消待发', async () => {
  const people = [{ accountId: 'member-123', name: 'X' }];
  for (const [kind, change] of Object.entries(CHANGES)) {
    const h = await existing(only(kind), [made(START - 5000)], { people });
    h.put('x', { people: undefined });
    change(h, 'x');
    await h.trigger();
    assert.deepEqual([h.items, h.count('show')], [[], 0], kind);
  }

  const h = await existing(only('assigned'), [made(START - 5000)]);
  h.assign('x', 'owner');
  await h.trigger();
  assert.deepEqual(h.kinds(), ['assigned']);
  h.put('x', { people }); // updatedAt 和 lastEventId 都没有变
  await h.trigger();
  assert.deepEqual(h.cancelled, ['item:x']);
  h.put('x', { people: [] });
  assert.equal(await h.items[0].verify(signal()), null);
  h.assign('x', 'owner');
  await h.trigger();
  assert.equal(h.items.length, 1);

  const odd = await existing(only('assigned'), [made(START - 5000)], { people: { 0: people[0] } });
  odd.assign('x', 'owner');
  await odd.trigger();
  assert.deepEqual(odd.items, [], '无法识别的 people 不当作本人');
});

test('归属：核对失败时不提醒也不算已处理，下次回调补上；期间没有定时器', async () => {
  for (const [kind, change] of Object.entries(CHANGES)) {
    const h = await existing(only(kind), [made(START - 5000)]);
    const { show } = h.reader;
    // 增量查询正常，只有从头读失败。
    h.reader.show = async (...args) => { const detail = await show(...args); return args[3] === null ? null : detail; };
    change(h, 'x');
    await h.trigger();
    assert.deepEqual([h.items, h.health.at(-1), h.pending.size], [[], false, 0], kind);
    await h.advance(3_600_000);
    assert.equal(h.health.length, 2);
    h.reader.show = show;
    await h.trigger();
    assert.deepEqual([h.kinds(), h.health.at(-1)], [[kind], true], kind);
  }
});

test('归属：历史里没有 made 时不提醒，增量查询的空结果不算核对过', async () => {
  for (const [kind, change] of Object.entries(CHANGES)) {
    const h = await existing(only(kind), []);
    change(h, 'x');
    await h.trigger();
    await h.trigger();
    assert.deepEqual([h.items, origins(h), h.health.at(-1)], [[], ['x'], true], `${kind}：没有变化时不反复查`);
  }
  // 之后的变化会重新核对，而不是沿用没有证据的结论。
  const h = await existing(only('assigned'), []);
  h.assign('x', 'owner');
  await h.trigger();
  h.events.get('x').unshift(...madeFor(START - 5000, [MATE]));
  h.assign('x', 'owner');
  await h.trigger();
  assert.deepEqual([h.items, origins(h)], [[], ['x', 'x']]);
});

test('归属：核对期间关闭类别、暂停或停止，都不再提醒', async () => {
  for (const act of [
    (h) => h.feed.configure(only('done')), (h) => h.feed.configure(null), (h) => h.feed.stop(),
  ]) {
    const h = await existing(only('assigned', 'done'), [made(START - 5000)]);
    const { show } = h.reader;
    let open;
    const gate = new Promise((resolve) => { open = resolve; });
    h.reader.show = async (...args) => { if (args[3] === null) await gate; return show(...args); };
    h.assign('x', 'owner');
    await h.trigger();
    act(h);
    open();
    await h.advance(20_000);
    assert.deepEqual([h.items, h.pending.size], [[], 0]);
  }
});

test('归属：发送前和重试时沿用结论，不重复从头读；发现队友后不再放行', async () => {
  const h = await existing(only('assigned'), [made(START - 5000)]);
  h.assign('x', 'owner');
  await h.trigger();
  for (let i = 0; i < 3; i += 1) assert.deepEqual(await h.items[0].verify(signal()), PLAIN);
  assert.deepEqual([origins(h), h.count('show')], [['x'], 5]);
  h.put('x', { people: [{ accountId: 'member-123' }] });
  assert.equal(await h.items[0].verify(signal()), null);
  h.put('x', { people: undefined });
  assert.equal(await h.items[0].verify(signal()), null, '重试时 people 已消失也不放行');
});

test('明确属于队友、含其他成员或来源不明的事项不提醒，缺少字段时照常', async () => {
  const h = setup(EVERY);
  h.put('people', { status: 'needs_you', question: question('e5', START), people: [{ accountId: 'u', name: 'X' }] });
  h.put('mate', {}, madeFor(START, [MATE]));
  h.put('both', {}, madeFor(START, [MATE, OWNER]));
  h.put('unknown', { people: [] }, madeFor(START, [{ kind: 'unknown' }]));
  h.put('mine', { people: [] }, madeFor(START, [OWNER]));
  h.put('plain');
  await h.trigger();
  h.move('mate', 'done');
  await h.trigger();
  assert.deepEqual(h.items.map(({ id }) => id), ['item:mine', 'item:plain']);
});

test('只续读上次查询之后的事件，归属只从头核对一次，复查从该事件读起', async () => {
  const h = await baseline(only('done', 'assigned'), 'a');
  h.log('a', 'commented', BY.bot);
  await h.trigger();
  assert.equal(h.count('show'), 0);
  const seen = h.rows.get('a').lastEventId;
  const id = h.assign('a', 'owner');
  await h.trigger();
  await h.items[0].verify(signal());
  const before = (event) => `e${Number(event.slice(1)) - 1}`;
  assert.deepEqual(reads(h), [['a', seen], ['a', null], ['a', before(id)]]);

  const last = h.rows.get('a').lastEventId;
  const closed = h.move('a', 'done');
  await h.trigger();
  await h.items[1].verify(signal());
  assert.deepEqual(reads(h).slice(3), [['a', last], ['a', before(closed)]], '之后的变化不再从头读');
});

// ---- CLI reader ----

function cli(respond) {
  const calls = [];
  const reader = createItemReader({
    platform: 'win32', electron: true, bun: false,
    execPath: 'C:\\Apps\\Orca\\Orca.exe', resourcesPath: 'C:\\Apps\\Orca\\resources', env: {},
    lstat: async () => ({ isFile: () => true }),
    execFile: (file, args, options, callback) => {
      calls.push(args);
      assert.equal(options.shell, false);
      const result = respond(args, calls.length);
      queueMicrotask(() => callback(null, JSON.stringify(result ? { ok: true, result } : { ok: false }), ''));
    },
  });
  return { calls, reader };
}
const cliRow = (uid, change) => ({ uid, owner: { botId: BOT.id }, status: 'planned', ...change });

test('reader 名单只留本机未暂停的 Bot，失败返回 null', async () => {
  const { calls, reader } = cli(() => ({ bots: [
    { ...BOT, specialty: SECRET }, { ...OTHER, paused: true }, { ...OTHER, server: { name: 's', on: 's' } },
  ] }));
  assert.deepEqual(await reader.roster(signal()), [BOT]);
  assert.deepEqual(calls, [['bot', 'list', '--json']]);
  assert.equal(await cli(() => null).reader.roster(signal()), null);
  assert.equal(await cli(() => ({})).reader.roster(signal()), null);
  assert.equal(await createItemReader({ platform: 'linux' }).roster(signal()), null);
});

test('reader 列表读完全部分页；任何一页失败或不符都返回 null', async () => {
  const good = cli((args, n) => (n === 1
    ? { botId: BOT.id, items: [cliRow('a')], nextCursor: '123:7' } : { botId: BOT.id, items: [cliRow('b')] }));
  assert.deepEqual((await good.reader.list(BOT, signal())).map((row) => row.uid), ['a', 'b']);
  const base = ['bot', 'item', 'list', '--bot', BOT.id, '--limit', '100', '--json'];
  assert.deepEqual(good.calls, [base, [...base, '--cursor', '123:7']]);

  const page = { items: [cliRow('a')], nextCursor: '1:1' };
  for (const respond of [
    (args, n) => (n === 1 ? page : null),
    () => page, // 游标不前进
    () => ({ items: null }),
    () => ({ botId: OTHER.id, items: [] }),
    () => ({ items: [cliRow('a', { owner: { botId: OTHER.id } })] }),
    () => ({ items: [cliRow('--all')] }),
    () => ({ items: [], nextCursor: '--all' }),
  ]) assert.equal(await cli(respond).reader.list(BOT, signal()), null);
});

test('reader 详情续读较新的事件，并核对事项和所属 Bot', async () => {
  const item = cliRow('a', { lastEventId: 'e3' });
  const { calls, reader } = cli((args, n) => ({ item, events: n === 1 ? [{ id: 'e1' }, { id: 'e2' }] : [{ id: 'e3' }] }));
  const detail = await reader.show(BOT, 'a', signal());
  assert.deepEqual(detail, { item, events: [{ id: 'e1' }, { id: 'e2' }, { id: 'e3' }] });
  assert.deepEqual(calls, [
    ['bot', 'item', 'show', 'a', '--json'], ['bot', 'item', 'show', 'a', '--json', '--after', 'e2'],
  ]);
  for (const change of [{ uid: 'b' }, { owner: null }, { status: 1 }]) {
    assert.equal(await cli(() => ({ item: { ...item, ...change }, events: [] })).reader.show(BOT, 'a', signal()), null);
  }
  const moved = { ...item, owner: { botId: OTHER.id } };
  assert.deepEqual(await cli(() => ({ item: moved, events: [{ id: 'e1' }] })).reader.show(BOT, 'a', signal()),
    { item: moved, events: [] }, '换了 Bot 与查询失败可以区分');
  const unsafe = cli(() => ({ item, events: [] }));
  assert.equal(await unsafe.reader.show(BOT, '--all', signal()), null);
  assert.equal(await unsafe.reader.show(BOT, 'a', signal(), '--all'), null);
  assert.equal(unsafe.calls.length, 0);
});

test('reader 详情可从指定事件之后读起，并带上 openAsk', async () => {
  const item = cliRow('a', { lastEventId: 'e9' });
  const openAsk = { eventId: 'e2', questions: ['颜色'] };
  const { calls, reader } = cli(() => ({ item, events: [{ id: 'e9' }], openAsk }));
  assert.deepEqual(await reader.show(BOT, 'a', signal(), 'e8'), { item, events: [{ id: 'e9' }], openAsk });
  assert.deepEqual(calls, [['bot', 'item', 'show', 'a', '--json', '--after', 'e8']]);
});

test('reader 详情按 nextCursor 续读，没读完时标明 partial', async () => {
  const show = async (respond) => {
    const { calls, reader } = cli(respond);
    return { calls, detail: await reader.show(BOT, 'a', signal()) };
  };
  const item = cliRow('a');
  const full = await show((args, n) => ({ item, events: [{ id: `e${n}` }], ...(n === 1 && { nextCursor: 'e1' }) }));
  assert.deepEqual(full.detail, { item, events: [{ id: 'e1' }, { id: 'e2' }] });
  assert.deepEqual(full.calls[1].slice(-2), ['--after', 'e1']);

  for (const [respond, count] of [
    [(args, n) => ({ item, events: [{ id: `e${n}` }], nextCursor: `e${n}` }), 5],
    [(args, n) => ({ item: { ...item, lastEventId: 'e99' }, events: [{ id: `e${n}` }] }), 5], // 没有 nextCursor
    [() => ({ item, events: [{ id: 'e1' }], nextCursor: 'e1' }), 2], // 游标不前进
    [() => ({ item, events: [{ id: 'e1' }], nextCursor: '--all' }), 1],
  ]) {
    const { calls, detail } = await show(respond);
    assert.deepEqual([calls.length, detail.events.length, detail.partial], [count, count, true]);
  }
  const broken = await show((args, n) => (n === 1 ? { item, events: [{ id: 'e1' }], nextCursor: 'e1' } : null));
  assert.equal(broken.detail, null);
});
