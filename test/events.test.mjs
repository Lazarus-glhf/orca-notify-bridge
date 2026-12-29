import assert from 'node:assert/strict';
import { test } from 'node:test';

import { createTracker } from '../src/events.mjs';
import { createItemFeed } from '../src/bot-items.mjs';

const T0 = 1_700_000_000_000;
const SSH0 = 5_000_000; // 与本地时钟相差很大的 SSH 时钟

/** 秒 s 处、带 mainAgent 的事件。 */
function ev(state, s, { outcome, started = s, ...rest } = {}) {
  return {
    workspaceId: 'w', paneKey: 'p', sessionId: 's1', state,
    receivedAt: T0 + s * 1000,
    mainAgent: { state, outcome, stateStartedAt: SSH0 + started * 1000 },
    ...rest,
  };
}

/** 没有 mainAgent 的事件。 */
function bare(state, s, rest = {}) {
  return { ...ev(state, s), mainAgent: undefined, ...rest };
}

const anon = { sessionId: undefined };

test('各 outcome 映射正确，计时只用 receivedAt', () => {
  const cases = [
    ['success', 'success'], ['failure', 'failure'],
    ['cancellation', 'cancelled'], ['interruption', 'failure'],
    [undefined, 'neutral'], ['whatever', 'neutral'], ['constructor', 'neutral'],
  ];
  for (const [outcome, kind] of cases) {
    const track = createTracker();
    assert.equal(track(ev('working', 0)), null);
    assert.equal(track(ev('working', 5, { started: 0 })), null);
    assert.deepEqual(track(ev('done', 12, { outcome })), { kind, seconds: 12 });
  }
});

test('superseded 忽略，之后的新一轮正常', () => {
  const track = createTracker();
  track(ev('working', 0));
  assert.equal(track(ev('done', 1, { outcome: 'superseded' })), null);
  assert.equal(track(ev('done', 2, { outcome: 'success', started: 1 })), null);
  track(ev('working', 3));
  assert.deepEqual(track(ev('done', 7, { outcome: 'success' })), { kind: 'success', seconds: 4 });
});

test('没有观察到 working 就不通知', () => {
  const track = createTracker();
  assert.equal(track(ev('blocked', 0)), null);
  assert.equal(track(ev('done', 1, { outcome: 'success' })), null);
});

test('blocked/waiting 相邻只发一次，恢复 working 后可再发，计时不重置', () => {
  const track = createTracker();
  track(ev('working', 0));
  assert.deepEqual(track(ev('blocked', 2)), { kind: 'attention', seconds: 2 });
  assert.equal(track(ev('blocked', 3, { started: 2 })), null);
  assert.equal(track(ev('waiting', 4)), null);
  assert.equal(track(ev('working', 5)), null);
  assert.deepEqual(track(ev('waiting', 6)), { kind: 'attention', seconds: 6 });
  assert.deepEqual(track(ev('done', 8, { outcome: 'success' })), { kind: 'success', seconds: 8 });
});

test('优先 mainAgent，缺失时使用 state', () => {
  const track = createTracker();
  track(ev('working', 0));
  assert.equal(track(ev('working', 1, { state: 'done' })), null);
  assert.deepEqual(track(bare('done', 3)), { kind: 'neutral', seconds: 3 });
});

test('乱序与重复事件被丢弃', () => {
  const track = createTracker();
  const working = ev('working', 0);
  const done = ev('done', 10, { outcome: 'success' });
  track(working);
  assert.equal(track(done).kind, 'success');
  assert.equal(track(done), null);
  assert.equal(track(ev('blocked', 5)), null);
  assert.equal(track(working), null);
  assert.equal(track(done), null);
  // 重连后以新的 receivedAt 重放旧状态
  assert.equal(track(ev('working', 20, { started: 0 })), null);
  assert.equal(track(ev('done', 21, { outcome: 'success', started: 10 })), null);
});

test('done 先到、working 迟到时不会产生虚假的一轮', () => {
  const track = createTracker();
  assert.equal(track(ev('done', 10, { outcome: 'success' })), null);
  assert.equal(track(ev('working', 0)), null);
  assert.equal(track(ev('done', 11, { outcome: 'success', started: 10 })), null);
});

test('上一轮 done 的重发不会结束新一轮', () => {
  const track = createTracker();
  track(ev('working', 0));
  track(ev('done', 5, { outcome: 'success' }));
  track(bare('working', 10));
  assert.equal(track(ev('done', 11, { outcome: 'success', started: 5 })), null);
  assert.deepEqual(track(ev('done', 14, { outcome: 'failure' })), { kind: 'failure', seconds: 4 });
});

test('neutral 之后补充 outcome 只再发一次', () => {
  const track = createTracker();
  track(ev('working', 0));
  assert.equal(track(ev('done', 5)).kind, 'neutral');
  assert.equal(track(ev('done', 6, { started: 5 })), null);
  const late = ev('done', 7, { outcome: 'failure', started: 5 });
  assert.deepEqual(track(late), { kind: 'failure', seconds: 7 });
  assert.equal(track(late), null);
});

test('receivedAt 较早但属于同一次 done 的 outcome 仍被接受', () => {
  const track = createTracker();
  track(ev('working', 0));
  track(ev('done', 6, { started: 5 }));
  assert.equal(track(ev('done', 5, { outcome: 'success' })).kind, 'success');
});

test('未观察到 working 的另一次 done 不当作补充结果', () => {
  const track = createTracker();
  track(ev('working', 0));
  assert.equal(track(ev('done', 5)).kind, 'neutral');
  assert.equal(track(ev('done', 9, { outcome: 'success' })), null);
});

test('并发的工作区、窗格与会话互不影响', () => {
  const track = createTracker();
  const ids = [
    {}, { paneKey: 'p2' }, { workspaceId: 'w2' }, { sessionId: 's2' },
    { workspaceId: null, workspaceListId: 'l1' }, { workspaceId: null, workspaceListId: 'l2' },
  ];
  ids.forEach((id, i) => assert.equal(track(ev('working', i, id)), null));
  ids.forEach((id, i) => {
    assert.deepEqual(
      track(ev('done', 20, { outcome: 'success', ...id })),
      { kind: 'success', seconds: 20 - i },
    );
  });
});

test('完全没有 sessionId 时可连续跟踪多轮', () => {
  const track = createTracker();
  track(ev('working', 0, anon));
  assert.equal(track(ev('done', 2, { outcome: 'success', ...anon })).seconds, 2);
  track(ev('working', 5, anon));
  assert.equal(track(ev('done', 8, { outcome: 'success', ...anon })).seconds, 3);
});

test('sessionId 中途出现或消失时仍是同一轮', () => {
  const track = createTracker();
  track(ev('working', 0, anon));
  assert.equal(track(ev('blocked', 1)).kind, 'attention');
  assert.deepEqual(
    track(ev('done', 3, { outcome: 'success', ...anon })),
    { kind: 'success', seconds: 3 },
  );
  assert.equal(track(ev('done', 4, { outcome: 'success', started: 3 })), null);

  // 下一轮先匿名开始，再由已有会话认领
  track(ev('working', 10, anon));
  assert.equal(track(ev('done', 11, { outcome: 'success', started: 3 })), null);
  assert.deepEqual(track(ev('done', 14, { outcome: 'success' })), { kind: 'success', seconds: 4 });
  assert.equal(track(ev('done', 15, { outcome: 'success', started: 14, ...anon })), null);
});

test('多个会话运行时，无法归属的匿名事件被忽略', () => {
  const track = createTracker();
  track(ev('working', 0));
  track(ev('working', 1, { sessionId: 's2' }));
  assert.equal(track(ev('done', 2, { outcome: 'success', ...anon })), null);
  assert.equal(track(ev('done', 3, { outcome: 'failure' })).kind, 'failure');
});

test('超过上限时淘汰最旧记录，且优先保留运行中的', () => {
  const track = createTracker({ maxEntries: 2 });
  track(ev('working', 0, { paneKey: 'a' }));
  for (let i = 1; i <= 20; i += 1) track(ev('done', i, { paneKey: `idle${i}` }));
  assert.equal(track(ev('blocked', 30, { paneKey: 'a' })).kind, 'attention');

  track(ev('working', 31, { paneKey: 'b' }));
  track(ev('working', 32, { paneKey: 'c' })); // 全部运行中，淘汰最旧的 a
  assert.equal(track(ev('done', 33, { paneKey: 'b' })).kind, 'neutral');
  assert.equal(track(ev('done', 34, { paneKey: 'a' })), null);
});

test('确认同一会话的新一轮时旧轮过期，乱序、重放和其他会话不触发', () => {
  const expired = [];
  const track = createTracker({ onExpire: (id) => expired.push(id) });
  track(ev('working', 0));
  const first = track(ev('done', 5, { outcome: 'success' }));
  track(ev('working', 3)); // 迟到
  track(ev('working', 6, { started: 0 })); // 重放
  track(ev('working', 7, { sessionId: 's2' }));
  track(ev('working', 8, { paneKey: 'p2' }));
  assert.deepEqual(expired, []);

  track(ev('working', 10));
  assert.deepEqual(expired, [first.id]);
  assert.notEqual(track(ev('done', 12, { outcome: 'success' })).id, first.id);
  assert.deepEqual(expired, [first.id]);
});

test('匿名开始的新一轮，在会话认领后才使旧轮过期', () => {
  const expired = [];
  const track = createTracker({ onExpire: (id) => expired.push(id) });
  track(ev('working', 0));
  const first = track(ev('done', 2, { outcome: 'success' }));
  track(ev('working', 10, anon));
  assert.deepEqual(expired, []); // 尚不能确定属于哪个会话

  track(ev('working', 11));
  assert.deepEqual(expired, [first.id]);
  const next = track(ev('done', 14, { outcome: 'success' }));
  assert.equal(next.seconds, 4);
  assert.notEqual(next.id, first.id);
});

test('淘汰记录时该轮过期，不论是否仍在运行', () => {
  const expired = [];
  const track = createTracker({ maxEntries: 1, onExpire: (id) => expired.push(id) });
  track(ev('working', 0));
  const done = track(ev('done', 1, { outcome: 'success' }));
  track(ev('working', 2, { paneKey: 'p2' }));
  assert.deepEqual(expired, [done.id]);

  const attention = track(ev('blocked', 3, { paneKey: 'p2' }));
  track(ev('working', 4, { paneKey: 'p3' }));
  assert.deepEqual(expired, [done.id, attention.id]);
});

test('无效输入返回 null', () => {
  const track = createTracker();
  const inputs = [
    undefined, null, 'x', {}, ev('working', 0, { paneKey: '' }),
    ev('working', 0, { receivedAt: NaN }), ev('working', 0, { paneKey: 'x'.repeat(513) }),
    ev('unknown', 0),
  ];
  for (const input of inputs) assert.equal(track(input), null);
  assert.equal(track(ev('done', 1, { outcome: 'success' })), null);
});

test('原生事项提问与旧列表交错时不漏发，重连重放不重复，断线期间完成只发一次', async () => {
  const uid = '052e581b-26b8-45e2-83af-f5fc4353d128';
  const row = { uid, number: 7, owner: { botId: 'b' }, title: 'private', status: 'working' };
  const ask = {
    type: 'notification', notificationEpoch: 'epoch', notificationSeq: 3,
    notificationId: 'bot-item-ask:' + uid + ':42', paneKey: 'bot-item:' + uid,
    body: 'private',
  };
  const sent = [];
  const subscribe = createItemFeed({
    showTitle: () => false,
    notify(item) { if (item.kind) sent.push(item); },
  });
  let stream;
  let history = [];
  let race = true;
  const socket = {
    closed: new Promise(() => {}),
    async request(method, params, emit) {
      if (method === 'notifications.subscribe') {
        stream = emit;
        return { epoch: 'epoch' };
      }
      if (method === 'runtime.clientEvents.subscribe') return {};
      if (method === 'notifications.getMissedSince') return { notifications: history };
      if (method === 'bots.roster') return { bots: [{ id: 'b', name: 'Demo', agent: 'codex' }] };
      if (method !== 'bots.items.owner.list') throw new Error(method);
      const items = [{ ...row }];
      if (race) {
        race = false;
        row.status = 'needs_you';
        stream(ask);
      }
      return { items };
    },
  };
  const listen = () => subscribe(socket, new AbortController().signal);
  await listen();
  history = [ask];
  await listen();
  assert.deepEqual(sent.map((item) => item.kind), ['attention']);
  Object.assign(row, { status: 'done', closedAt: T0 });
  await listen();
  await listen();
  assert.deepEqual(sent.map((item) => item.kind), ['attention', 'success']);
  assert.doesNotMatch(JSON.stringify(sent), /private/);
});
