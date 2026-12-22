const DEFAULT_MAX_ENTRIES = 1000;
const MAX_ID_LENGTH = 512;

const STATES = new Set(['working', 'blocked', 'waiting', 'done']);
const OUTCOMES = new Map([
  ['success', 'success'],
  ['failure', 'failure'],
  ['cancellation', 'cancelled'],
  ['interruption', 'failure'],
  ['superseded', null], // 忽略，不通知
]);

const isId = (v) => typeof v === 'string' && v.length > 0 && v.length <= MAX_ID_LENGTH;
const isTime = (v) => typeof v === 'number' && Number.isFinite(v);
const isActive = (rec) => rec.phase === 'working' || rec.phase === 'attention';

function maxKnown(a, b) {
  if (a === undefined) return b;
  if (b === undefined) return a;
  return Math.max(a, b);
}

function parse(payload) {
  if (!payload || typeof payload !== 'object') return null;
  const { paneKey, sessionId, receivedAt } = payload;
  if (!isId(paneKey) || !isTime(receivedAt)) return null;
  // 过长的 sessionId 不能当作“没有会话”，否则会串到别的会话。
  if (typeof sessionId === 'string' && sessionId.length > MAX_ID_LENGTH) return null;

  const workspace = payload.workspaceId ?? payload.workspaceListId ?? null;
  if (workspace !== null && !isId(workspace)) return null;

  const main = payload.mainAgent?.state != null ? payload.mainAgent : null;
  const state = main ? main.state : payload.state;
  if (!STATES.has(state)) return null;

  return {
    pane: JSON.stringify([workspace, paneKey]),
    session: isId(sessionId) ? sessionId : null,
    state,
    outcome: main?.outcome,
    at: receivedAt,
    // SSH 主机时钟：只与同一窗格的其他 startedAt 比较，绝不与 receivedAt 混算。
    started: isTime(main?.stateStartedAt) ? main.stateStartedAt : undefined,
  };
}

/** 严格晚于记录中已处理的最新事件。 */
function isFresh(rec, event) {
  if (event.at <= rec.at) return false;
  return event.started === undefined || rec.started === undefined || event.started > rec.started;
}

function isStale(rec, event) {
  return event.at < rec.at
    || (event.started !== undefined && rec.started !== undefined && event.started < rec.started);
}

/** 进程内全局递增，重建 tracker 后也不会重复。 */
let lastRound = 0;

function result(kind, rec, event) {
  const output = { kind, seconds: Math.max(0, Math.floor((event.at - rec.start) / 1000)) };
  // 同一轮的所有输出 id 相同，供调用方去重；不可枚举，不影响比较与序列化。
  return Object.defineProperties(output, {
    id: { value: rec.round },
    sessionId: { value: rec.session },
  });
}

function mark(rec, event) {
  rec.at = Math.max(rec.at, event.at);
  rec.started = maxKnown(rec.started, event.started);
}

function onWorking(rec, event, onExpire) {
  if (rec.phase === 'attention') {
    if (event.at <= rec.at) return null;
    onExpire?.(rec.round);
  } else if (rec.phase !== 'working') {
    if (!isFresh(rec, event)) return null;
    if (rec.round) onExpire?.(rec.round); // 确认是新一轮，上一轮的提醒已过时
    rec.start = event.at;
    lastRound += 1;
    rec.round = lastRound;
  }
  rec.phase = 'working';
  mark(rec, event);
  return null;
}

function onAttention(rec, event) {
  mark(rec, event);
  if (rec.phase !== 'working') return null;
  rec.phase = 'attention';
  return result('attention', rec, event);
}

function onDone(rec, event, onExpire) {
  const kind = OUTCOMES.has(event.outcome) ? OUTCOMES.get(event.outcome) : 'neutral';

  if (isActive(rec)) {
    // 上一轮 done 的重发，不能结束当前这一轮。
    if (event.started !== undefined && event.started === rec.doneStarted) return null;
    mark(rec, event);
    rec.phase = 'done';
    rec.doneStarted = event.started;
    rec.awaitingOutcome = kind === 'neutral';
    if (kind === null) onExpire?.(rec.round);
    return kind === null ? null : result(kind, rec, event);
  }

  mark(rec, event);
  if (rec.phase !== 'done' || !rec.awaitingOutcome) return null;

  // 已发过 neutral：同一次 done 补充明确结果时，再发一次。
  if (event.started !== undefined) {
    if (rec.doneStarted !== undefined && rec.doneStarted !== event.started) {
      rec.awaitingOutcome = false; // 另一轮，且没观察到它的 working
      return null;
    }
    rec.doneStarted = event.started;
  }
  if (kind === 'neutral') return null;
  rec.awaitingOutcome = false;
  if (kind === null) onExpire?.(rec.round); // 尚未发出的 neutral 也作废
  return kind === null ? null : result(kind, rec, event);
}

function step(rec, event, onExpire) {
  if (isStale(rec, event)) {
    // 仅放行能确认属于同一次 done 的迟到 outcome。
    const lateOutcome = event.state === 'done' && rec.phase === 'done' && rec.awaitingOutcome
      && event.started !== undefined && event.started === rec.doneStarted;
    if (!lateOutcome) return null;
  }
  if (event.state === 'working') return onWorking(rec, event, onExpire);
  if (event.state === 'done') return onDone(rec, event, onExpire);
  return onAttention(rec, event);
}

/**
 * 创建事件跟踪器。返回的 track(payload) 同步返回 null 或 {kind, seconds}，
 * kind 为 attention | success | failure | cancelled | neutral。
 * 结果另带不可枚举的 id（数字），同一轮内不变。
 * 恢复 working、superseded、同一会话开始新一轮或记录被淘汰时，会以旧提醒所属的轮次 id
 * 同步调用 onExpire，表示该轮旧提醒已过时；同一 id 可能重复通知。
 */
export function createTracker({ maxEntries = DEFAULT_MAX_ENTRIES, onExpire } = {}) {
  /** Map 的插入顺序即最近使用顺序，最旧的在前。 */
  const records = new Map();
  const keyOf = (pane, session) => JSON.stringify([pane, session]);

  function evict() {
    while (records.size > maxEntries) {
      let victim;
      for (const [key, rec] of records) {
        victim ??= key;
        if (!isActive(rec)) {
          victim = key; // 优先淘汰不在运行的记录
          break;
        }
      }
      const { round } = records.get(victim);
      records.delete(victim);
      if (round) onExpire?.(round); // 不再跟踪的轮次不留待发提醒，使其数量有界
    }
  }

  function create(pane, session) {
    return {
      pane, session, phase: 'idle', start: 0, round: 0, at: -Infinity,
      started: undefined, doneStarted: undefined, awaitingOutcome: false,
    };
  }

  function resolveIdentified(event) {
    const own = records.get(keyOf(event.pane, event.session));
    const anonKey = keyOf(event.pane, null);
    const anon = records.get(anonKey);

    if (!own) {
      if (!anon) return create(event.pane, event.session);
      // 先前事件没带 sessionId，现在补上：认领匿名记录。
      records.delete(anonKey);
      anon.session = event.session;
      return anon;
    }
    if (anon && isActive(anon) && !isActive(own) && isFresh(own, event)) {
      records.delete(anonKey);
      if (own.round) onExpire?.(own.round); // 匿名开始的新一轮确认属于本会话
      own.phase = anon.phase;
      own.start = anon.start;
      own.round = anon.round;
      own.at = Math.max(own.at, anon.at);
      own.started = maxKnown(own.started, anon.started);
    }
    return own;
  }

  function resolveAnonymous(event) {
    const anon = records.get(keyOf(event.pane, null));
    if (anon && isActive(anon)) return anon;

    const inPane = [...records.values()].filter((rec) => rec.pane === event.pane);
    const active = inPane.filter(isActive);
    if (active.length === 1) return active[0];
    if (active.length > 1) return null; // 无法归属，宁可漏发也不误报

    if (inPane.length === 0) return create(event.pane, null);
    const latest = inPane.reduce((a, b) => (b.at > a.at ? b : a));
    // 新一轮可能属于另一个会话，先放进匿名记录，等 sessionId 出现再认领。
    if (event.state === 'working' && isFresh(latest, event)) {
      return anon ?? create(event.pane, null);
    }
    return latest;
  }

  return function track(payload) {
    const event = parse(payload);
    if (!event) return null;

    const rec = event.session === null ? resolveAnonymous(event) : resolveIdentified(event);
    if (!rec) return null;

    const output = step(rec, event, onExpire);
    const key = keyOf(rec.pane, rec.session);
    records.delete(key);
    records.set(key, rec);
    evict();
    return output;
  };
}
