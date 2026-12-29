import { randomBytes } from 'node:crypto';
import { connect, readPairingLink } from './paired-socket.mjs';

const ASK = /^bot-item-ask:([a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}):([1-9]\d*)$/i;
const round = (uid) => 'item:' + uid;
const isId = (v) => typeof v === 'string' && v.length > 0 && v.length <= 256;
const options = { includeDesktopSuppressed: true };

export async function pairItems(input, signal, save) {
  const offer = readPairingLink(input);
  const socket = await connect(offer, signal, { pairing: true });
  try {
    const status = await socket.request('status.get', {});
    if (status.deviceScope !== 'runtime') throw new Error('scope');
    await socket.request('bots.roster', { withoutChats: true });
    // A fresh device token retires the pasted ticket at the next successful sign-in.
    if (status.capabilities?.includes('pairing.ticket-exchange.v1')) {
      const deviceToken = randomBytes(24).toString('hex');
      await socket.request('pairing.exchangeTicket', { deviceToken });
      offer.deviceToken = deviceToken;
    }
    if (signal.aborted) throw new Error('stopped');
    await save(offer);
    if (status.capabilities?.includes('pairing.ticket-exchange.v1')) {
      // Also retire the ticket if global delivery is currently off.
      const fresh = await connect(offer, signal).catch(() => null);
      fresh?.close();
    }
    return offer;
  } finally {
    socket.close();
  }
}

// Notifications identify an ask, while botsChanged also covers answers, reopens and completions.
export function createItemFeed({ notify, showTitle }) {
  const known = new Map();
  const asks = new Map();
  const owners = new Map();
  let cursor;

  function notice(event, touch) {
    if (event.executionHost || !isId(event.notificationId)) return;
    const match = ASK.exec(event.notificationId);
    if (!match) return;
    const [, uid, serial] = match;
    if (event.type === 'dismiss') {
      if (asks.get(uid)?.serial === serial) {
        asks.delete(uid);
        notify({ id: round(uid) });
      }
    } else if (event.type === 'notification' && event.paneKey === 'bot-item:' + uid) {
      const previous = asks.get(uid);
      if (previous && Number(previous.serial) >= Number(serial)) return;
      asks.set(uid, { serial, sent: false });
      touch(owners.get(uid), [uid]);
    }
  }

  function update(bot, items, requested, superseded) {
    const previous = known.get(bot.id);
    const open = requested ? new Set(previous?.open) : new Set();
    let newest = previous?.newest ?? 0;
    const found = new Set();
    for (const item of items) {
      const { uid, status, closedAt, number } = item;
      if (!isId(uid) || !Number.isSafeInteger(number) || number < 1 || item.people?.length
        || item.owner?.botId !== bot.id || (requested && !requested.has(uid))) continue;
      found.add(uid);
      // A native question can arrive while the host is answering an older list request.
      if (superseded(uid)) {
        if (previous?.open.has(uid)) open.add(uid);
        continue;
      }
      const closing = status === 'done' || status === 'canceled';
      if (closing) {
        open.delete(uid);
        owners.delete(uid);
        if (Number.isFinite(closedAt)) newest = Math.max(newest, closedAt);
      } else {
        open.add(uid);
        owners.set(uid, bot.id);
      }
      const ask = asks.get(uid);
      const id = round(uid);
      if (previous && !previous.open.has(uid) && !closing && !ask) notify({ id });
      if (status !== 'needs_you' && ask) {
        asks.delete(uid);
        notify({ id });
      }
      const done = status === 'done' && previous && Number.isFinite(closedAt)
        && (previous.open.has(uid) || closedAt > previous.newest);
      const attention = status === 'needs_you' && ask && !ask.sent && !item.snoozedUntil;
      if (bot.paused || (!done && !attention)) continue;
      if (attention) ask.sent = true;
      notify({
        id, kind: attention ? 'attention' : 'success', number,
        workspace: bot.name, agent: bot.agent, title: showTitle() ? item.title : undefined,
      });
    }
    for (const uid of requested ?? previous?.open ?? []) {
      if (found.has(uid) || owners.get(uid) !== bot.id || superseded(uid)) continue;
      open.delete(uid);
      owners.delete(uid);
      asks.delete(uid);
      notify({ id: round(uid) });
    }
    known.set(bot.id, { open, newest });
  }

  async function subscribe(socket, signal) {
    const { request } = socket;
    let roster = new Map();
    let ready = false;
    let running = false;
    let all = true;
    const dirty = new Map();
    const early = [];
    let ended = false;
    socket.closed.then(() => { ended = true; });
    const stopped = () => ended || signal.aborted;

    function touch(botId, uids) {
      if (!botId || !roster.has(botId)) all = true;
      else if (!uids?.length || uids.length > 100) dirty.set(botId, null);
      else if (dirty.get(botId) !== null) {
        const set = dirty.get(botId) ?? new Set();
        for (const uid of uids) if (isId(uid)) set.add(uid);
        dirty.set(botId, set.size > 100 ? null : set);
      }
      if (ready && !running) queueMicrotask(() => drain().catch(() => socket.close('rpc')));
    }

    async function drain() {
      if (running || stopped()) return;
      running = true;
      try {
        while ((all || dirty.size) && !stopped()) {
          let work = new Map(dirty);
          dirty.clear();
          if (all) {
            all = false;
            const result = await request('bots.roster', { withoutChats: true });
            roster = new Map(result.bots.filter((b) => isId(b.id) && !b.server).map((b) => [b.id, b]));
            work = new Map([...roster.keys()].map((id) => [id, null]));
            for (const [id, record] of known) {
              if (roster.has(id)) continue;
              for (const uid of record.open) {
                owners.delete(uid);
                asks.delete(uid);
                notify({ id: round(uid) });
              }
              known.delete(id);
            }
          }
          for (const [botId, ids] of work) {
            if (stopped()) return;
            const result = await request('bots.items.owner.list', {
              botId, person: null, summary: true, ...(ids && { uids: [...ids] }),
            });
            if (!stopped()) update(roster.get(botId), result.items, ids,
              (uid) => all || dirty.get(botId) === null || dirty.get(botId)?.has(uid));
          }
        }
      } finally { running = false; }
    }

    function changed(event) {
      if (event.type !== 'botsChanged' || stopped()) return;
      if (!event.kinds || event.kinds.includes('bot')) return touch();
      if (!event.kinds.includes('items')) return;
      const ids = event.kindBots?.items ?? event.botIds;
      if (!ids?.length) return touch();
      for (const id of ids) touch(id, event.itemUids?.[id]);
    }

    function receive(event) {
      if (stopped() || !Number.isSafeInteger(event.notificationSeq)) return;
      if (!cursor || event.notificationEpoch !== cursor.epoch || event.notificationSeq <= cursor.seq) return;
      cursor.seq = event.notificationSeq;
      notice(event, touch);
    }

    const stream = await request('notifications.subscribe', options, (event) => {
      if (ready) receive(event);
      else {
        if (early.length === 256) early.shift();
        const { type, notificationId, paneKey, executionHost, notificationEpoch, notificationSeq } = event;
        early.push({ type, notificationId, paneKey, executionHost, notificationEpoch, notificationSeq });
      }
    });
    await request('runtime.clientEvents.subscribe', {}, changed);
    const reconnect = cursor?.epoch === stream.epoch;
    if (!reconnect) cursor = { epoch: stream.epoch, seq: 0 };
    const replay = await request('notifications.getMissedSince', {
      ...options, epoch: cursor.epoch, lastSeenSeq: cursor.seq,
    });
    if (stopped()) return;
    // A cold start ignores history, including when the host restarted with a new epoch.
    if (reconnect) for (const event of replay.notifications) receive(event);
    for (const event of early) receive(event);
    for (const event of replay.notifications) {
      if (Number.isSafeInteger(event.notificationSeq)) cursor.seq = Math.max(cursor.seq, event.notificationSeq);
    }
    early.length = 0;
    ready = true;
    await drain();
  }

  return subscribe;
}

export function watchItems({ offer, timers, notify, report, showTitle }) {
  const controller = new AbortController();
  const { signal } = controller;
  const subscribe = createItemFeed({ notify, showTitle });
  let timer;
  let delay = 1000;
  async function start() {
    let socket;
    let reason;
    try {
      socket = await connect(offer, signal);
      await subscribe(socket, signal);
      if (signal.aborted) return;
      report('ready');
      delay = 1000;
      reason = await socket.closed;
    } catch (error) {
      reason = error.message;
    } finally {
      socket?.close();
    }
    if (signal.aborted) return;
    if (['denied', 'identity', 'protocol', 'pairing'].includes(reason)) return report('failed');
    report('retry');
    timer = timers.setTimeout(start, delay);
    timer?.unref?.();
    delay = Math.min(60_000, delay * 2);
  }
  void start();
  return () => {
    controller.abort();
    timers.clearTimeout(timer);
  };
}
