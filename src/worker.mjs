import { setTimeout as delay } from 'node:timers/promises';

import { renderCard as defaultRenderCard } from './card.mjs';
import { createTracker } from './events.mjs';
import { desktopState as defaultDesktopState } from './focus.mjs';
import { normalizeTarget, sendCard } from './transport.mjs';

import { EXAMPLE_TEMPLATE } from './template.mjs';

const CONFIG_KEY = 'config';
const TARGET_KEY = 'target';
const CHECK_DELAY_MS = 3000;
const WORKSPACE_TIMEOUT_MS = 3000;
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
  desktopState = defaultDesktopState,
  renderCard = defaultRenderCard,
  now = Date.now,
  sleep = (ms, signal) => delay(ms, undefined, { signal }),
} = {}) {
  let config = { ...DEFAULT_CONFIG };
  let target = null;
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
      example: EXAMPLE_TEMPLATE,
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
    const action = config.enabled ? '点击关闭通知' : '点击开启通知';
    try {
      await orca.host.call('statusBar.update', {
        id: 'notify',
        text: `Bridge · ${config.enabled ? '开' : '关'}`,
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

  function cancelJobs() {
    for (const job of jobs) job.controller.abort();
    jobs.clear();
  }

  // ---- 通知 ----

  async function workspaceName(id) {
    if (typeof id !== 'string') return undefined;
    let timer;
    try {
      const timeout = new Promise((resolve) => {
        timer = setTimeout(resolve, WORKSPACE_TIMEOUT_MS);
      });
      const list = await Promise.race([orca.host.call('workspace.list', {}), timeout]);
      return list?.workspaces?.find((item) => item?.id === id)?.name;
    } catch {
      return undefined; // 由 renderCard 回退为通用名称
    } finally {
      clearTimeout(timer);
    }
  }

  async function readDesktop() {
    try {
      const state = await desktopState();
      return state === 'active' || state === 'inactive' ? state : 'unknown';
    } catch {
      return 'unknown';
    }
  }

  function claimRound(id) {
    claimedRounds.add(id);
    if (claimedRounds.size > MAX_CLAIMED_ROUNDS) {
      claimedRounds.delete(claimedRounds.values().next().value);
    }
  }

  async function deliver(job, { kind, seconds }, workspaceId) {
    const { signal } = job.controller;
    const label = LABELS[kind];

    const destination = target;
    const workspace = await workspaceName(workspaceId);
    if (signal.aborted || !destination) return;

    // 前台检测放在最后，尽量贴近发送时刻。
    const state = await readDesktop();
    if (signal.aborted) return;
    if (state !== 'inactive') {
      const reason = state === 'active' ? 'Orca 正在前台' : '无法确认 Orca 是否在前台';
      setLast(`未发送（${label}）：${reason}`);
      return;
    }

    let card;
    try {
      card = renderCard({ workspace, kind, seconds, now: now() }, destination);
    } catch {
      setLast(`未发送（${label}）：生成卡片失败`);
      return;
    }

    // 从这里到发出请求没有 await，取消与去重不会有空隙。
    job.sending = true;
    if (kind !== 'attention') claimRound(job.round);
    const result = await sendCard(card, destination, { fetch, signal });
    if (signal.aborted) return;
    setLast(result.ok ? `已发送（${label}）` : `发送失败（${label}）：${result.message}`);
  }

  /** 同一轮有了新状态，尚未发出的旧通知已过时。 */
  function cancelRound(id) {
    for (const job of jobs) {
      if (job.round === id && !job.sending) {
        job.controller.abort();
        jobs.delete(job);
      }
    }
  }

  /** 同步返回，不等待发送，因此不会阻塞后续事件。 */
  function onStatus(payload) {
    if (!tracker || editing || stopped()) return;
    const output = tracker(payload);
    if (!output) return;

    cancelRound(output.id);
    if (!config[output.kind]) return;
    if (output.kind !== 'attention' && claimedRounds.has(output.id)) return;

    const job = { round: output.id, sending: false, controller: new AbortController() };
    jobs.add(job);
    deliver(job, output, payload.workspaceListId ?? payload.workspaceId)
      .catch(() => {})
      .finally(() => jobs.delete(job));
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
    publish();
  }

  function change(next, replacement) {
    editing++;
    cancelJobs();
    if (!next.enabled || replacement !== undefined) {
      config = { ...config, enabled: false };
      tracker = null;
      claimedRounds.clear();
    }
    const run = queue.then(() => commit(next, replacement)).finally(() => { editing--; });
    queue = run.catch(() => {});
    return run;
  }

  function validateTarget(input, previous) {
    const value = normalizeTarget(input, previous);
    for (const kind of Object.keys(LABELS)) {
      defaultRenderCard({ workspace: '示例项目', kind, seconds: 42, now: now() }, value);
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

  async function preview({ kind, preset, template } = {}) {
    try {
      const body = defaultRenderCard({ workspace: '示例项目', kind, seconds: 42, now: now() },
        { preset, template });
      return { ok: true, body: JSON.stringify(body, null, 2) };
    } catch (error) {
      return { ok: false, error: error.message };
    }
  }

  /** 只检测，不外发。 */
  async function check() {
    try {
      await sleep(CHECK_DELAY_MS, lifetime.signal);
    } catch {
      return { state: 'unknown' };
    }
    return { state: stopped() ? 'unknown' : await readDesktop() };
  }

  // ---- 生命周期 ----

  async function load() {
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
      disposables.push(orca.panels.handle('notify.check', check));
      disposables.push(orca.panels.handle('notify.preview', preview));
      disposables.push(orca.commands.register('toggle', toggle));
      disposables.push(orca.events.on('agent.status.changed', onStatus));
    } catch (error) {
      stop();
      throw error;
    }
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
