import { renderCard as defaultRenderCard, variables } from './card.mjs';
import { createTracker } from './events.mjs';
import { startMonitor as defaultStartMonitor } from './focus.mjs';
import {
  DEFAULT_POLICY, GRACE_MS, activeSince, describePolicy, idleLimit, isIdle, parseSample,
  requirePolicy, restorePolicy,
} from './policy.mjs';
import { normalizeTarget, sendCard } from './transport.mjs';
import { loadSalt, sessionContext } from './session.mjs';
import { DEFAULT_STYLE, STYLES, normalizeStyle } from './style.mjs';
import { EXAMPLE_TEMPLATE } from './template.mjs';

const CONFIG_KEY = 'config';
const TARGET_KEY = 'target';
const STYLE_KEY = 'style';
const POLICY_KEY = 'policy';
const MAX_CLAIMED_ROUNDS = 5000;

const DEFAULT_CONFIG = Object.freeze({
  enabled: false,
  attention: true,
  success: true,
  failure: true,
  cancelled: false,
  neutral: false,
});
const CONFIG_KEYS = Object.keys(DEFAULT_CONFIG);

const LABELS = {
  attention: '需要处理',
  success: '正常结束',
  failure: '执行失败',
  cancelled: '已取消',
  neutral: '已结束',
};

function restoreConfig(stored) {
  return Object.fromEntries(CONFIG_KEYS.map((key) => [
    key, typeof stored?.[key] === 'boolean' ? stored[key] : DEFAULT_CONFIG[key],
  ]));
}

function requireConfig(input) {
  if (!CONFIG_KEYS.every((key) => typeof input?.[key] === 'boolean')) {
    throw new Error('配置格式无效');
  }
  return Object.fromEntries(CONFIG_KEYS.map((key) => [key, input[key]]));
}

/** 创建 worker；第二个参数仅供测试注入。 */
export function createWorker(orca, {
  fetch = globalThis.fetch,
  startMonitor = defaultStartMonitor,
  renderCard = defaultRenderCard,
  now = Date.now,
  timers = globalThis,
} = {}) {
  let config = { ...DEFAULT_CONFIG };
  let target = null;
  let style = DEFAULT_STYLE;
  let policy = { ...DEFAULT_POLICY };
  let monitor = null; // 仅启用、有目标且策略需要检测时存在
  let latest = null; // 当前监视器最近一次有效采样
  let salt;
  let editing = 0;
  let last = '暂无记录';
  let tracker = null; // 仅启用时存在
  let queue = Promise.resolve(); // 配置写入串行执行
  const lifetime = new AbortController();
  const jobs = new Set();
  const claimedRounds = new Set(); // 已经发出过结束推送的轮次
  const disposables = [];

  const stopped = () => lifetime.signal.aborted;

  function snapshot() {
    return {
      config: { ...config }, configured: Boolean(target), last, platform: process.platform,
      target: { preset: target?.preset ?? 'apprise', template: target?.template ?? '',
        host: target ? new URL(target.url).host : '' },
      example: EXAMPLE_TEMPLATE, style: { ...style }, styles: STYLES,
      policy: { ...policy },
    };
  }

  function postSnapshot() {
    if (stopped()) return;
    try {
      orca.panels.post('notify.changed', snapshot());
    } catch {
      // 面板未打开等情况不影响通知。
    }
  }

  async function updateStatusBar() {
    if (stopped()) return;
    const { text, hint } = describePolicy(policy);
    const action = config.enabled ? `${hint}，点击关闭通知` : '点击开启通知';
    try {
      await orca.host.call('statusBar.update', {
        id: 'notify',
        text: `Bridge · ${config.enabled ? text : '关'}`,
        tooltip: target ? action : '请先配置消息服务',
      });
    } catch {
      // 状态栏只是展示。
    }
  }

  function publish() {
    postSnapshot();
    void updateStatusBar();
  }

  function setLast(text) {
    last = text;
    postSnapshot();
  }

  function release(job) {
    timers.clearTimeout(job.timer);
    jobs.delete(job);
  }

  function discard(job) {
    job.controller.abort();
    release(job);
    job.wake?.(); // 让等待采样的 deliver 退出
  }

  function drop(job, reason) {
    discard(job);
    setLast(`未发送（${LABELS[job.kind]}）：${reason}`);
  }

  function cancelJobs() {
    for (const job of jobs) discard(job);
  }

  // ---- 操作监视 ----

  function onSample(input) {
    latest = parseSample(input, now());
    for (const job of jobs) {
      if (job.sending || job.limit === null) continue;
      // 系统休眠时定时器可能不走，这里按时钟再判断一次。
      if (now() > job.deadline) drop(job, '等待超时，提醒已过时');
      else if (latest && activeSince(latest, job.at)) drop(job, '期间有新操作');
      else job.wake?.();
    }
  }

  function stopMonitor() {
    const previous = monitor;
    monitor = null;
    latest = null;
    try {
      previous?.stop?.();
    } catch {
      // 已脱离，后续采样会被忽略。
    }
  }

  /** 让监视器与当前开关、目标和策略一致，可重复调用。 */
  function syncMonitor() {
    const needed = !stopped() && config.enabled && target && idleLimit(policy) !== null;
    if (needed && monitor?.mode === policy.mode) return;
    stopMonitor();
    if (!needed) return;

    const current = { mode: policy.mode, stop: null };
    monitor = current;
    try {
      current.stop = startMonitor(current.mode, (sample) => {
        if (monitor === current) onSample(sample);
      });
    } catch {
      monitor = null; // 没有采样就不会发送；下次配置变更时再启动
      latest = null;
    }
  }

  // ---- 通知 ----

  function claimRound(id) {
    claimedRounds.add(id);
    if (claimedRounds.size > MAX_CLAIMED_ROUNDS) {
      claimedRounds.delete(claimedRounds.values().next().value);
    }
  }

  async function deliver(job, { kind, seconds }, payload) {
    const { signal } = job.controller;
    const label = LABELS[kind];

    const destination = target;
    if (!destination) return;

    // 满足条件后才查询标题；查询是异步的，之后须用当时的采样再确认一次。
    let context = null;
    for (;;) {
      if (job.limit !== null && !isIdle(latest, job.at, job.limit, now())) {
        await new Promise((resolve) => { job.wake = resolve; });
      } else if (context) {
        break;
      } else {
        context = await sessionContext(orca.host, payload, style.showTitle, salt, signal);
      }
      if (signal.aborted) return;
    }

    let card;
    try {
      // 显示事件发生的时间，而不是等待后的发送时间。
      card = renderCard({ ...context, kind, seconds, now: job.at }, destination, style);
    } catch {
      setLast(`未发送（${label}）：生成卡片失败`);
      return;
    }

    // 从这里到发出请求没有 await，取消与去重不会有空隙。
    job.sending = true;
    timers.clearTimeout(job.timer);
    if (kind !== 'attention') claimRound(job.round);
    const result = await sendCard(card, destination, { fetch, signal });
    if (signal.aborted) return;
    setLast(result.ok ? `已发送（${label}）` : `发送失败（${label}）：${result.message}`);
  }

  /** 该轮有了新状态、已被新一轮取代或不再跟踪，尚未发出的通知作废。 */
  function cancelRound(id) {
    for (const job of jobs) {
      if (job.round === id && !job.sending) discard(job);
    }
  }

  /** 同一会话只保留最新一条待发通知。 */
  function cancelSession(session) {
    for (const job of jobs) {
      if (job.session === session && !job.sending) discard(job);
    }
  }

  /** 同步返回，不等待发送，因此不会阻塞后续事件。 */
  function onStatus(payload) {
    if (!tracker || editing || stopped()) return;
    const output = tracker(payload);
    if (!output) return;

    cancelRound(output.id);
    // never 仍跟踪轮次，切换到其他策略后进行中的任务可正常提醒。
    if (policy.mode === 'never' || !config[output.kind]) return;
    if (output.kind !== 'attention' && claimedRounds.has(output.id)) return;

    const session = JSON.stringify([
      payload.workspaceId ?? payload.workspaceListId ?? null, payload.paneKey, output.sessionId,
    ]);
    cancelSession(session);

    const at = now(); // 固定为收到事件的本地时间，与采样同一时钟
    const limit = idleLimit(policy);
    const job = {
      round: output.id, session, kind: output.kind, at, limit,
      deadline: limit === null ? Infinity : at + limit + GRACE_MS,
      sending: false, controller: new AbortController(), timer: undefined, wake: null,
    };
    jobs.add(job);
    if (limit !== null) {
      job.timer = timers.setTimeout(() => drop(job, '无法确认是否无人操作'), limit + GRACE_MS);
      job.timer?.unref?.();
    }
    deliver(job, output, { ...payload, sessionId: output.sessionId })
      .catch(() => {})
      .finally(() => release(job));
  }

  // ---- 配置 ----

  // 先持久化关闭，再替换整条服务配置。中途失败或重启也不会自动向新地址投递。
  async function commit(next, replacement) {
    if (stopped()) throw new Error('插件已停止');
    const refused = next.enabled && !target;
    if (replacement !== undefined || refused) next.enabled = false;
    try {
      await orca.storage.set(CONFIG_KEY, next);
      if (replacement !== undefined) {
        if (replacement === null) await orca.secrets.delete(TARGET_KEY);
        else await orca.secrets.set(TARGET_KEY, JSON.stringify(replacement));
        target = replacement;
        last = target ? '目标已保存，通知已关闭' : '已清除目标';
      }
    } catch {
      last = '保存设置失败';
      publish();
      throw new Error(last);
    }
    if (stopped()) return;
    config = next;
    tracker = config.enabled ? tracker ?? createTracker({ onExpire: cancelRound }) : null;
    if (refused) last = '未开启，请先配置消息服务';
    syncMonitor();
    publish();
  }

  function change(next, replacement) {
    editing++;
    cancelJobs();
    if (!next.enabled || replacement !== undefined) {
      config = { ...config, enabled: false };
      tracker = null;
      claimedRounds.clear();
      syncMonitor();
    }
    const run = queue.then(() => commit(next, replacement)).finally(() => { editing--; });
    queue = run.catch(() => {});
    return run;
  }

  function validateTarget(input, previous) {
    const value = normalizeTarget(input, previous);
    for (const kind of Object.keys(LABELS)) {
      defaultRenderCard(example(kind), value, style);
    }
    return value;
  }

  async function configure(params) {
    const next = requireConfig(params?.config);
    if (editing || params.clear && params.target !== undefined) throw new Error('请刷新设置后重试');
    const replacement = params.clear === true ? null : params.target === undefined ? undefined
      : validateTarget(params.target, target);
    await change(next, replacement);
    return snapshot();
  }

  async function toggle() {
    if (editing) return;
    try {
      await change({ ...config, enabled: !config.enabled });
    } catch {
      // 失败原因已写入 last。
    }
  }

  function example(kind, missing = false) {
    return { workspace: 'Demo', agent: 'claude', session: missing ? '' : '订单导出',
      code: '7A3F', kind, seconds: 55, now: Date.UTC(2026, 11, 22, 11, 48) };
  }

  async function sample({ kind, missing, style: draft = style } = {}) {
    try {
      const { title, body, color } = variables(example(kind, missing), normalizeStyle(draft));
      return { ok: true, title, body, color };
    } catch (error) {
      return { ok: false, error: error.message };
    }
  }

  async function preview({ kind, preset, template, missing, style: draft = style } = {}) {
    try {
      const body = defaultRenderCard(example(kind, missing), { preset, template }, normalizeStyle(draft));
      return { ok: true, body: JSON.stringify(body, null, 2) };
    } catch (error) {
      return { ok: false, error: error.message };
    }
  }

  async function saveStyle(params) {
    if (stopped() || editing) return { ok: false, error: '请稍后重试' };
    let next;
    try {
      next = normalizeStyle(params?.style);
      for (const kind of Object.keys(LABELS)) {
        for (const missing of [true, false]) {
          defaultRenderCard(example(kind, missing), target ?? { preset: 'apprise' }, next);
        }
      }
    } catch (error) {
      return { ok: false, error: error.message };
    }
    editing++;
    cancelJobs();
    try {
      await orca.storage.set(STYLE_KEY, next);
      style = next;
      postSnapshot();
      return { ok: true, snapshot: snapshot() };
    } catch {
      return { ok: false, error: '保存样式失败' };
    } finally {
      editing--;
    }
  }

  /** 独立保存，不改动开关、分类和目标。 */
  async function savePolicy(params) {
    if (stopped() || editing) return { ok: false, error: '请稍后重试' };
    let next;
    try {
      next = requirePolicy(params?.policy);
    } catch (error) {
      return { ok: false, error: error.message };
    }
    editing++;
    cancelJobs();
    try {
      await orca.storage.set(POLICY_KEY, next);
    } catch {
      return { ok: false, error: '保存推送策略失败' };
    } finally {
      editing--;
    }
    if (stopped()) return { ok: false, error: '插件已停止' };
    policy = next;
    syncMonitor();
    publish();
    return { ok: true, snapshot: snapshot() };
  }

  // ---- 生命周期 ----

  async function load() {
    salt = await loadSalt(orca.storage);
    try {
      const saved = await orca.storage.get(STYLE_KEY);
      if (saved != null) style = normalizeStyle(saved);
    } catch {
      style = { ...DEFAULT_STYLE, showTitle: false };
      last = '样式读取失败，已隐藏会话标题';
    }
    try {
      policy = restorePolicy(await orca.storage.get(POLICY_KEY));
    } catch {
      // 用户可能选过 never，读不到时不能擅自发送。
      policy = { ...DEFAULT_POLICY, mode: 'never' };
      last = '推送策略读取失败，已暂停发送，请重新选择';
    }
    try {
      config = restoreConfig(await orca.storage.get(CONFIG_KEY));
    } catch {
      last = '读取设置失败';
    }
    try {
      const raw = await orca.secrets.get(TARGET_KEY);
      if (raw) {
        const saved = JSON.parse(raw);
        target = validateTarget({ ...saved, headers: JSON.stringify(saved.headers) });
      }
    } catch {
      last = '读取目标失败，请重新配置';
    }
    if (!target) config.enabled = false;
  }

  function stop() {
    lifetime.abort();
    cancelJobs();
    stopMonitor();
    tracker = null;
    for (const item of disposables.splice(0)) {
      try {
        item?.dispose();
      } catch {
        // 继续释放其余注册。
      }
    }
  }

  async function start() {
    await load();
    if (stopped()) return;
    if (config.enabled) tracker = createTracker({ onExpire: cancelRound });
    try {
      disposables.push(orca.panels.handle('notify.snapshot', async () => snapshot()));
      disposables.push(orca.panels.handle('notify.configure', configure));
      disposables.push(orca.panels.handle('notify.policy', savePolicy));
      disposables.push(orca.panels.handle('notify.preview', preview));
      disposables.push(orca.panels.handle('notify.sample', sample));
      disposables.push(orca.panels.handle('notify.style', saveStyle));
      disposables.push(orca.commands.register('toggle', toggle));
      disposables.push(orca.events.on('agent.status.changed', onStatus));
    } catch (error) {
      stop();
      throw error;
    }
    syncMonitor();
    publish();
  }

  return { start, stop };
}

let current = null;

export default async function activate(orca) {
  current?.stop();
  current = createWorker(orca);
  await current.start();
}

export async function deactivate() {
  current?.stop();
  current = null;
}
