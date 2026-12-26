import { parseResult, untilAbort, withOrcaCli } from './orca-cli.mjs';

const ARGS = ['worktree', 'ps', '--limit', '2000', '--json'];
const MAX_BUFFER = 16 * 1024 * 1024; // 列表含各工作区的提示词和回复，可能较大
const LOCAL_HOST = 'local';
const MAX_DEPTH = 32; // 父窗格链的核对上限，远超正常派发层数
const NEEDS_PERSON = new Set(['blocked', 'waiting']);

const isKey = (v) => typeof v === 'string' && v.length > 0;
const isTime = (v) => Number.isFinite(v) && v > 0;
const isHost = (v) => typeof v === 'string' && /^(?:local|(?:ssh|runtime):\S.*)$/.test(v);
const isHostList = (v) => Array.isArray(v) && v.every(isHost);

// ---- 投影：只留归属与核对字段，提示词、回复、工具参数和名称随原始输出一起丢弃 ----

/** 工作区与 Bot 的关系：none、home、below（Bot 名下的非 Home 工作区）或 invalid。 */
function placeOf({ bot, botHome }) {
  if (bot === undefined && botHome === undefined) return 'none';
  if (!isKey(bot) || !bot.trim()) return 'invalid';
  if (botHome === undefined) return 'below';
  return botHome === true ? 'home' : 'invalid';
}

/** 两处主机字段都有时必须一致；都没有时，Orca 表示由本机存储的工作区。 */
function hostOf({ identity, hostId }) {
  const known = [identity?.executionHostId, hostId].filter((value) => value !== undefined);
  if (!known.length) return LOCAL_HOST;
  return known.every((value) => isHost(value) && value === known[0]) ? known[0] : null;
}

function projectAgent({
  paneKey, parentPaneKey, state, stateStartedAt, updatedAt, mainAgent, restoredUnconfirmed,
}) {
  if (!isKey(paneKey)) throw new Error('invalid agent');
  return {
    paneKey, parentPaneKey, state, stateStartedAt, updatedAt,
    restored: Boolean(restoredUnconfirmed),
    main: mainAgent == null ? null : {
      state: mainAgent.state, outcome: mainAgent.outcome, stateStartedAt: mainAgent.stateStartedAt,
    },
  };
}

/**
 * 返回工作区列表和按窗格 ID 建立的索引。
 * 列表不完整或任何一行无法识别时返回 null，此时无法证明匹配唯一。
 */
function project(result) {
  const scope = result?.hostScope;
  if (!Array.isArray(result?.worktrees) || result.truncated !== false
    || result.totalCount !== result.worktrees.length
    || !isHostList(scope?.hostIds) || !isHostList(scope.omittedHostIds)) return null;
  try {
    const workspaces = result.worktrees.map((row) => {
      if (!isKey(row.worktreeId)) throw new Error('invalid worktree');
      const host = hostOf(row);
      return {
        id: row.worktreeId,
        // 不在本次列表覆盖范围内的主机不能作为证据。
        host: scope.hostIds.includes(host) && !scope.omittedHostIds.includes(host) ? host : null,
        place: placeOf(row),
        agents: row.agents.map(projectAgent),
      };
    });
    const panes = new Map();
    for (const workspace of workspaces) {
      for (const agent of workspace.agents) {
        const found = panes.get(agent.paneKey);
        if (found) found.push({ workspace, agent });
        else panes.set(agent.paneKey, [{ workspace, agent }]);
      }
    }
    return { workspaces, panes };
  } catch {
    return null;
  }
}

// ---- 判定 ----

const locate = ({ panes }, paneKey) => panes.get(paneKey) ?? [];

/**
 * 该行与事件是否为同一次结束或同一次等待。时间须完全相同，没有容差，避免窗格被复用时误用别的轮次。
 * behind 表示列表还停在事件之前，可以重查；conflict 表示已变化或互相矛盾。
 */
function compareTurn({ state, stateStartedAt, updatedAt, main, restored }, payload) {
  if (restored) return 'conflict';
  // 事件给出进入状态的时刻时只比较该时刻，更新时间相同也不能抵消冲突；旧事件没有时才比较更新时间。
  const [actual, expected] = payload.mainAgent == null ? [updatedAt, payload.receivedAt]
    : [main ? main.stateStartedAt : stateStartedAt, payload.mainAgent.stateStartedAt];
  if (!isTime(actual) || actual > expected) return 'conflict';
  if (actual < expected) return 'behind';

  // 等待用户处理时，整行和主 Agent 都须仍处于事件所述的同一状态。
  if (NEEDS_PERSON.has(payload.state)) {
    return state === payload.state && (!main || main.state === state) ? 'same' : 'conflict';
  }
  // 主 Agent 已结束时，子任务可能让整行仍为 working；等待用户处理的一律不算结束。
  if (main ? main.state !== 'done' || !['done', 'working'].includes(state) : state !== 'done') return 'conflict';
  const outcome = payload.mainAgent?.outcome;
  return main?.outcome && outcome && main.outcome !== outcome ? 'conflict' : 'same';
}

/** 父窗格链含自指、任意循环或超过深度上限时不可信。父窗格已关闭或不唯一时到此为止。 */
function isBrokenChain(list, { paneKey, parentPaneKey }) {
  const seen = new Set([paneKey]);
  let key = parentPaneKey;
  while (key) {
    if (seen.has(key) || seen.size > MAX_DEPTH) return true;
    seen.add(key);
    const found = locate(list, key);
    key = found.length === 1 ? found[0].agent.parentPaneKey : null;
  }
  return false;
}

/** 返回 core（Bot Home 中没有父窗格）、worker、other（可确认与 Bot 无关）、behind 或 unknown。 */
function classify(list, payload) {
  if (!list) return 'unknown';
  const id = payload.workspaceId ?? payload.workspaceListId;
  const workspaces = list.workspaces.filter((workspace) => workspace.id === id);
  const matches = locate(list, payload.paneKey);
  // 同一 ID 可能出现在多台主机上，事件不带主机，因此不猜。
  if (workspaces.length !== 1 || matches.length !== 1 || matches[0].workspace !== workspaces[0]) return 'unknown';
  const [{ workspace, agent }] = matches;
  const { host, place } = workspace;
  const { parentPaneKey } = agent;
  if (!host || place === 'invalid' || (parentPaneKey !== null && !isKey(parentPaneKey))) return 'unknown';

  const turn = compareTurn(agent, payload);
  if (turn !== 'same') return turn === 'behind' ? 'behind' : 'unknown';

  if (isBrokenChain(list, agent)) return 'unknown';
  // 与 Orca 一致：Bot 名下的非 Home 工作区都算，包括用户在其中手动打开的会话。
  if (place === 'below') return 'worker';
  if (parentPaneKey === null) return place === 'home' ? 'core' : 'other';

  const parents = locate(list, parentPaneKey);
  // Home 中有父窗格即为派发的 Worker，父窗格可能已关闭。
  if (!parents.length) return place === 'home' ? 'worker' : 'unknown';
  const [parent] = parents;
  if (parents.length > 1 || parent.workspace.host !== host || parent.workspace.place === 'invalid') return 'unknown';
  // 父窗格与 Bot 无关时属于独立编排。
  return parent.workspace.place === 'none' ? 'other' : 'worker';
}

// ---- 查询 ----

/**
 * 合并并发查询：最多一个进行中、一个排队。只加入尚未启动的查询，
 * 因此每个调用方得到的列表都晚于它的事件。没有调用方等待时立即取消。
 */
function createBatcher(read) {
  let running = null;
  let queued = null;

  const open = () => {
    const batch = { controller: new AbortController(), waiters: 0, started: false, done: false };
    batch.result = new Promise((resolve) => { batch.resolve = resolve; });
    return batch;
  };

  function start(batch) {
    running = batch;
    const { signal } = batch.controller;
    const work = Promise.resolve().then(() => {
      batch.started = true;
      return signal.aborted ? undefined : read(signal);
    });
    untilAbort(work, signal).then((value) => {
      batch.done = true;
      running = null;
      const next = queued;
      queued = null;
      if (next) start(next);
      batch.resolve(value);
    });
  }

  function join() {
    if (!running) start(open());
    if (!running.started && !running.controller.signal.aborted) return running;
    queued ??= open();
    return queued;
  }

  return async function request(signal) {
    if (signal.aborted) return undefined;
    const batch = join();
    batch.waiters += 1;
    try {
      return await untilAbort(batch.result, signal);
    } finally {
      batch.waiters -= 1;
      if (!batch.waiters && !batch.done) {
        if (batch === queued) queued = null;
        else batch.controller.abort();
      }
    }
  };
}

/** 事件是否带有足够的核对字段：已结束，或整体与主 Agent 一致地等待用户处理。 */
function isCheckable({ workspaceId, workspaceListId, paneKey, receivedAt, state, mainAgent }) {
  if (!isKey(workspaceId ?? workspaceListId) || !isKey(paneKey) || !isTime(receivedAt)
    || (mainAgent != null && !isTime(mainAgent.stateStartedAt))) return false;
  if (NEEDS_PERSON.has(state)) return mainAgent == null || mainAgent.state === state;
  return (mainAgent?.state ?? state) === 'done';
}

/**
 * 创建 Bot 归属查询。返回的 lookup(payload, signal) 从不抛错，结果为 core（核心 Bot）、
 * worker、other（可确认与 Bot 无关）或 unknown（没有可信证据，应照常发送）。
 * payload 为原始 agent.status.changed 事件。options 仅供测试注入。
 */
export function createBotWorkerLookup(options = {}) {
  const request = createBatcher((signal) => withOrcaCli(
    async (invoke) => project(parseResult(await invoke(ARGS))), signal, { maxBuffer: MAX_BUFFER, ...options },
  ));

  return async function lookup(payload, signal) {
    try {
      if (!isCheckable(payload)) return 'unknown';
      // 列表可能稍晚更新，只重查一次。
      for (let attempt = 0; attempt < 2; attempt += 1) {
        const verdict = classify(await request(signal), payload);
        if (verdict !== 'behind') return verdict;
      }
    } catch {
      // 无法判断时照常发送。
    }
    return 'unknown';
  };
}
