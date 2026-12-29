import { createItemReader, isLocalBot, isOwned } from './item-cli.mjs';
import {
  contentOf, eventBefore, findingsOf, isKey, isOpen, isSnoozed, isTime, originOf,
} from './item-events.mjs';
import { untilAbort } from './orca-cli.mjs';

const KINDS = ['created', 'choice', 'reply', 'assigned', 'done', 'canceled', 'snooze', 'usage'];
const TRIGGERS = new Set(['done', 'blocked', 'waiting']);
const DEBOUNCE_MS = 2000;
const MIN_GAP_MS = 15_000; // 任意两次查询之间的最短间隔，从上次结束算起
const ROSTER_MS = 300_000;
const MIN_INTERVAL = 30;
const MAX_INTERVAL = 3600;
const DEFAULT_INTERVAL = 120;
const MAX_BACKOFF = 600; // 秒；设定间隔更长时以设定为准
const MAX_RECORDS = 5000;
const MAX_WORKSPACES = 1000;
const MAX_TRIES = 3; // 从列表消失的事项连续几次查不到详情后放弃

/** 没有启用任何类别时等同于暂停，返回 null。 */
function normalize(settings) {
  if (!settings || !KINDS.some((kind) => settings[kind] === true)) return null;
  const { interval } = settings;
  return {
    ...Object.fromEntries(KINDS.map((kind) => [kind, settings[kind] === true])),
    poll: settings.poll === true,
    interval: Number.isInteger(interval) ? Math.min(MAX_INTERVAL, Math.max(MIN_INTERVAL, interval)) : DEFAULT_INTERVAL,
  };
}

/** 已发出的提醒是否仍然成立。列表可能缺少 key，此时只看状态。 */
const holds = ({ slot, key }, findings) => findings.some((found) => found.slot === slot
  && (found.key === undefined || found.key === key));

/**
 * 监听本机 Bot 的事项。仅由 event() 或用户启用的心跳触发查询，configure() 本身不查询。
 * onItem 只带归属信息，正文须在发送前由 verify(signal) 重新核对后取得。
 */
export function createItemFeed({
  reader = createItemReader(), now = Date.now, timers = globalThis,
  onItem = () => {}, onCancel = () => {}, onHealth = () => {},
} = {}) {
  let settings = null;
  let stopped = false;
  const since = {}; // 各类别的启用时刻，更早的内容视为历史

  let running = null;
  let queued = false;
  let endedAt = -Infinity;
  let eventTimer = null;
  let pollTimer = null;
  let failures = 0;

  let roster = null;
  let rosterStale = false;
  const workspaces = new Set();
  const records = new Map(); // uid -> 已处理的各类变化及仍可能待发的提醒
  // Bot ID -> uid -> 上次查询时的 updatedAt 和 lastEventId。包含全部开放事项，据此发现变化和关闭。
  const open = new Map();
  // 归属结论，只存 uid。own 须读到 made 事件才能确认，淘汰后可以重查；
  // others 的证据可能只出现一次（如列表里的 people），无法重查，因此一直保留。
  const own = new Set();
  const others = new Set();

  const urgent = []; // 等待中的发送前复查，先于扫描的下一次查询
  const waiting = [];
  let busy = false;

  /** reader 调用逐个执行，避免同时启动大量 CLI。失败或取消得到 undefined，排队时已取消的不再执行。 */
  function call(task, signal, queue = waiting) {
    const result = new Promise((resolve) => { queue.push({ task, signal, resolve }); });
    pump();
    return untilAbort(result, signal);
  }

  async function pump() {
    if (busy) return;
    busy = true;
    for (let job; (job = urgent.shift() ?? waiting.shift());) {
      if (!job.signal.aborted) job.resolve(await untilAbort(Promise.resolve().then(job.task), job.signal));
    }
    busy = false;
  }

  const actives = () => [...records.values()].filter((rec) => rec.active);
  const recordOf = (uid) => records.get(uid) ?? { uid, keys: {}, active: null };

  // ---- 提醒 ----

  function cancel(rec) {
    if (!rec.active) return;
    const { id } = rec.active;
    rec.active = null;
    onCancel(id);
  }

  function save(rec) {
    records.set(rec.uid, rec);
    if (records.size > MAX_RECORDS) records.delete(records.keys().next().value);
  }

  /** 记下能得出的归属结论。一旦发现涉及其他人就不再改变。 */
  function judge(item, events) {
    const { uid } = item;
    const origin = originOf(item, events);
    if (origin === 'others') {
      others.add(uid);
      own.delete(uid);
    } else if (origin === 'own' && !others.has(uid)) {
      own.add(uid);
      if (own.size > MAX_RECORDS) own.delete(own.values().next().value);
    }
  }

  /** 读取 after 之后的事件，失败时返回 null。事项可能已属于其他 Bot，由调用方核对。 */
  async function read(bot, uid, signal, after, live = null) {
    // 复查排到时提醒可能已经取消，不必再查。
    const show = () => (live && !live() ? null : reader.show(bot, uid, signal, after ?? null));
    const detail = await call(show, signal, live ? urgent : waiting);
    if (detail?.item?.uid !== uid || !Array.isArray(detail.events)) return null;
    judge(detail.item, detail.events);
    return detail;
  }

  /**
   * 提醒前确认归属，尚无结论时从头读一次历史。返回查询是否成功，结论在 own 和 others 中；
   * 查询成功但没有 made 事件时两者都没有，同样不能提醒。
   */
  async function checkOrigin(bot, uid, signal, live) {
    if (own.has(uid) || others.has(uid)) return true;
    return isOwned((await read(bot, uid, signal, null, live))?.item, bot);
  }

  /** 事项当前成立的变化，按优先级排列。涉及其他人的事项没有。 */
  const findingsFor = ({ item, events, partial }) => (others.has(item.uid) ? [] : findingsOf(item, now(), events, partial));

  function emit(bot, rec, { number, lastEventId }, kind, { slot, key }) {
    cancel(rec);
    const entry = { id: `item:${rec.uid}`, kind, slot, key, botId: bot.id };
    rec.active = entry;
    const live = () => Boolean(settings) && rec.active === entry;
    // 暂缓到期只看当前状态，不需要历史事件。
    const after = slot === 'snooze' ? lastEventId : eventBefore(key);
    const verify = async (signal = new AbortController().signal) => {
      const detail = await read(bot, rec.uid, signal, after, live);
      if (!isOwned(detail?.item, bot) || signal.aborted || !live()) return null;
      const found = findingsFor(detail).find((finding) => finding.slot === slot);
      if (!found?.ok || found.key !== key || !found.kinds.includes(kind)) return null;
      // 通常沿用提醒前的结论，已被淘汰时才重查。
      await checkOrigin(bot, rec.uid, signal, live);
      return own.has(rec.uid) && !signal.aborted && live() ? contentOf(detail, kind) : null;
    };
    onItem({ id: entry.id, kind, number, workspace: bot.name, agent: bot.agent, verify });
  }

  // ---- 核对 ----

  /** 确认是启用后的新变化时，返回应提醒的类别。 */
  const newKind = (rec, { slot, kinds, key, at, ok }) => (ok && key !== undefined && key !== rec.keys[slot]
    ? kinds.find((kind) => settings[kind] && at >= since[kind]) : undefined);

  /** 仅凭列表无法决定，需要查历史事件。启用前就没有再变动的事项除外。 */
  const isUnclear = (rec, { updatedAt }, { slot, kinds, key, at = updatedAt, ok }) => ok === undefined
    && (key === undefined || key !== rec.keys[slot]) && kinds.some((kind) => settings[kind] && !(at < since[kind]));

  const isSeen = (seen, { updatedAt, lastEventId }) => isTime(updatedAt)
    && seen.updatedAt === updatedAt && seen.lastEventId === lastEventId;

  /** 只有列表信息时不带 events。归属查询失败时返回 false，不算已处理，下次再核对。 */
  async function settle(bot, rec, detail, signal) {
    let findings = findingsFor(detail);
    if (rec.active && !holds(rec.active, findings)) cancel(rec);
    if (findings.some((finding) => newKind(rec, finding))) {
      if (!await checkOrigin(bot, rec.uid, signal) || signal.aborted) return false;
      findings = findingsFor(detail); // 等待期间归属和设置都可能已变
    }
    const found = findings.find((finding) => newKind(rec, finding));
    if (!found && !detail.events) return true;
    const kind = found && newKind(rec, found);
    // 同时有多种变化时只提醒优先的一条，其余视为已处理。
    for (const { slot, key } of findings) if (key !== undefined) rec.keys[slot] = key;
    save(rec);
    if (kind && own.has(rec.uid)) emit(bot, rec, detail.item, kind, found);
    return true;
  }

  /** 记下已核对到的位置。已关闭或换了 Bot 的不再跟踪，暂缓的等到期后再核对。 */
  function remember(known, bot, item) {
    if (!isOwned(item, bot) || !isOpen(item)) known.delete(item.uid);
    else if (!isSnoozed(item, now())) known.set(item.uid, { updatedAt: item.updatedAt, lastEventId: item.lastEventId });
  }

  /** 核对列表中的事项，返回查询是否成功。 */
  async function inspect(bot, row, known, signal) {
    const rec = recordOf(row.uid);
    if (others.has(row.uid)) {
      cancel(rec);
      remember(known, bot, row);
      return true;
    }
    const seen = known.get(row.uid);
    const next = isSeen(seen, row) ? null : findingsFor({ item: row })
      .find((finding) => newKind(rec, finding) || isUnclear(rec, row, finding));
    let detail = { item: row };
    if (next && !newKind(rec, next)) {
      detail = await read(bot, row.uid, signal, seen.lastEventId);
      if (signal.aborted || !detail) return false;
    }
    if (isOwned(detail.item, bot) && !await settle(bot, rec, detail, signal)) return false;
    remember(known, bot, detail.item);
    return true;
  }

  /** 核对从列表消失的事项：可能已关闭或换了 Bot，也可能只是翻页期间顺序变化而漏掉。 */
  async function inspectMissing(bot, uid, known, signal) {
    const rec = recordOf(uid);
    const pending = rec.active?.botId === bot.id;
    if (others.has(uid) || (!pending && !settings.done && !settings.canceled)) {
      if (pending) cancel(rec);
      known.delete(uid);
      return true;
    }
    const seen = known.get(uid);
    const detail = await read(bot, uid, signal, seen.lastEventId);
    if (signal.aborted) return false;
    let ok = Boolean(detail);
    if (isOwned(detail?.item, bot)) ok = await settle(bot, rec, detail, signal);
    else if (pending) cancel(rec);
    if (signal.aborted) return false;
    if (ok) {
      remember(known, bot, detail.item);
      return true;
    }
    seen.tries = (seen.tries ?? 0) + 1;
    if (seen.tries >= MAX_TRIES) known.delete(uid);
    return false;
  }

  async function loadBots(signal) {
    const age = roster ? now() - roster.at : -1;
    if (!rosterStale && age >= 0 && age < ROSTER_MS) return roster.bots;
    rosterStale = false;
    const bots = await call(() => reader.roster(signal), signal);
    roster = Array.isArray(bots) ? { bots: bots.filter(isLocalBot), at: now() } : null;
    return roster?.bots;
  }

  async function scan(signal) {
    const bots = await loadBots(signal);
    if (signal.aborted || !bots) return false;
    for (const rec of actives()) {
      if (!bots.some((bot) => bot.id === rec.active.botId)) cancel(rec);
    }
    for (const id of open.keys()) if (!bots.some((bot) => bot.id === id)) open.delete(id);
    let ok = true;
    for (const bot of bots) {
      const rows = await call(() => reader.list(bot, signal), signal);
      if (signal.aborted) return false;
      if (!Array.isArray(rows)) {
        roster = null; // Bot 可能已删除，下次重新读取名单
        ok = false;
        continue;
      }
      const known = open.get(bot.id) ?? new Map();
      open.set(bot.id, known);
      const owned = rows.filter((row) => isOwned(row, bot));
      for (const row of owned) judge(row); // 不论有无变化，people 可能只出现这一次
      const listed = new Map(owned.filter(isOpen).map((row) => [row.uid, row]));
      // 先全部登记，中途暂停也不会漏掉之后的关闭。
      for (const uid of listed.keys()) if (!known.has(uid)) known.set(uid, {});
      for (const row of listed.values()) {
        if (!await inspect(bot, row, known, signal)) ok = false;
        if (signal.aborted) return false;
      }
      for (const uid of [...known.keys()]) {
        if (listed.has(uid)) continue;
        if (!await inspectMissing(bot, uid, known, signal)) ok = false;
        if (signal.aborted) return false;
      }
    }
    return ok;
  }

  // ---- 调度：最多一个查询进行中，另有一次排队 ----

  function start() {
    if (running) return; // 结束时会安排下一次
    // 这次查询已涵盖此前的回调，心跳则在结束后重新计时，两者不会接连查询。
    clearEvent();
    clearPoll();
    const run = new AbortController();
    running = run;
    scan(run.signal).catch(() => false).then((ok) => {
      if (running !== run) return; // 已暂停或停止
      running = null;
      endedAt = now();
      failures = ok ? 0 : failures + 1;
      if (queued) schedule();
      queued = false;
      if (settings.poll) armPoll();
      onHealth(ok);
    });
  }

  function schedule() {
    if (eventTimer !== null) return;
    const gap = Math.min(MIN_GAP_MS, endedAt + MIN_GAP_MS - now()); // 系统时间回拨时也不会久等
    eventTimer = timers.setTimeout(start, Math.max(DEBOUNCE_MS, gap));
  }

  function clearEvent() {
    if (eventTimer !== null) timers.clearTimeout(eventTimer);
    eventTimer = null;
  }

  function clearPoll() {
    if (pollTimer !== null) timers.clearTimeout(pollTimer);
    pollTimer = null;
  }

  /** 安排下一次心跳，连续失败时逐次加倍。间隔不少于 30 秒，因此总能满足最短间隔。 */
  function armPoll() {
    clearPoll();
    const { interval } = settings;
    const seconds = Math.min(Math.max(MAX_BACKOFF, interval), interval * 2 ** Math.min(failures, 5));
    pollTimer = timers.setTimeout(start, seconds * 1000);
  }

  function halt() {
    clearEvent();
    clearPoll();
    queued = false;
    failures = 0;
    if (running) endedAt = now();
    running?.abort();
    running = null;
  }

  return {
    /** 传入 null 暂停。重复传入相同设置没有影响。 */
    configure(next) {
      if (stopped) return;
      const before = settings;
      settings = normalize(next);
      if (!settings) {
        halt();
      } else {
        for (const kind of KINDS) if (settings[kind] && !before?.[kind]) since[kind] = now();
        if (settings.poll !== before?.poll || settings.interval !== before?.interval) {
          failures = 0;
          clearPoll();
          if (settings.poll) armPoll();
        }
      }
      for (const rec of actives()) if (!settings?.[rec.active.kind]) cancel(rec);
    },

    /** payload 为原始 agent.status.changed 事件。 */
    event(payload) {
      if (!settings || (!TRIGGERS.has(payload?.state) && !TRIGGERS.has(payload?.mainAgent?.state))) return;
      // 新 Bot 有自己的工作区，首次见到时重新读取名单。
      const workspace = payload.workspaceId ?? payload.workspaceListId;
      if (isKey(workspace) && !workspaces.has(workspace)) {
        if (workspaces.size >= MAX_WORKSPACES) workspaces.clear();
        workspaces.add(workspace);
        rosterStale = true;
      }
      if (running) queued = true;
      else schedule();
    },

    stop() {
      stopped = true;
      settings = null;
      halt();
      records.clear();
      open.clear();
      own.clear();
      others.clear();
    },
  };
}
