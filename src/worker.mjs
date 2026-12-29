import { randomUUID } from 'node:crypto';

import { connectionOf } from './paired-socket.mjs';
import { pairItems, watchItems } from './bot-items.mjs';
import { createBotWorkerLookup } from './bot-worker.mjs';
import { renderCard as defaultRenderCard, variables } from './card.mjs';
import { DEFAULT_CONTENT, normalizeContent } from './content.mjs';
import { configErrorCode } from './config-errors.mjs';
import { createControl, localTime } from './control.mjs';
import { createDelivery } from './delivery.mjs';
import { REASONS, VERSION, createRecords, monitorState, sampleState, sendReason } from './diagnostics.mjs';
import { idleSupport as defaultIdleSupport } from './desktop-idle.mjs';
import { localBridge } from './local-bridge.mjs';
import { createTracker } from './events.mjs';
import { startMonitor as defaultStartMonitor } from './focus.mjs';
import { createGuide } from './guide.mjs';
import {
  AUTO_LANGUAGE, DEFAULT_LANGUAGE, EXAMPLES_EN, FALLBACK_LANGUAGE, LANGUAGES, LANGUAGE_MODES, languageOf,
  localize, restoreLanguage,
} from './i18n.mjs';
import {
  DEFAULT_POLICY, GRACE_MS, activeSince, describePolicy, idleLimit, isIdle, parseSample,
  requirePolicy, restorePolicy,
} from './policy.mjs';
import { createJournal, createPreferences } from './preferences.mjs';
import { readPrompt as defaultReadPrompt, readReply as defaultReadReply } from './reply-source.mjs';
import {
  DEFAULT_RULES, RULE_REASONS, factsBlock, isRuleItem, needsFacts, requireRules, restoreRules, ruleBlock,
  ruleFacts, sameRules,
} from './rules.mjs';
import { normalizeTarget, sendCard } from './transport.mjs';
import { loadSalt, sessionContext } from './session.mjs';
import { DEFAULT_STYLE, STYLES, normalizeStyle } from './style.mjs';
import { DEFAULT_TAG, EXAMPLE_TEMPLATE } from './template.mjs';

const CONFIG_KEY = 'config';
const TARGET_KEY = 'target';
const STYLE_KEY = 'style';
const POLICY_KEY = 'policy';
const CONTENT_KEY = 'content';
const RULES_KEY = 'rules';
const LANGUAGE_KEY = 'language'; // 只保存用户的选择
/** 面板最近一次报告的 Orca 语言，与用户的选择分开保存，供重启后和没有面板时使用。 */
const ORCA_LANGUAGE_KEY = 'orcaLanguage';
const MAX_LOCALE = 64; // 与 Orca 的 frame shell 截取的长度一致
const BOT_ITEMS_KEY = 'itemPairing';
const BOT_WORKERS_KEY = 'muteBotWorkers';
const BOT_REPLIES_KEY = 'muteBotReplies';
const BOT_ATTENTION_KEY = 'muteBotAttention';
/** Bot 专属静音，各占一个存储键；全部关闭时跟随全局，也不查询归属。 */
const DEFAULT_BOT = Object.freeze({
  [BOT_WORKERS_KEY]: false, [BOT_REPLIES_KEY]: false, [BOT_ATTENTION_KEY]: false,
});
const MAX_CLAIMED_ROUNDS = 5000;
/** 读取回复的兜底时限，超时按无回复发送，不让通知一直卡住。 */
const REPLY_TIMEOUT_MS = 10_000;
/** 面板读取可选工作区的时限和数量上限。 */
const OPTIONS_TIMEOUT_MS = 5000;
const MAX_OPTIONS = 200;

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

/** 预览与保存校验用的模拟回复，全部为虚构内容。 */
const REPLY_EXAMPLES = Object.freeze({
  question: 'OrderExport.h 只面向手动模式和单表。\n'
    + '所以我的结论是：就代码审查而言，这两个文件可以先不改，但还没有编译和实测。\n\n'
    + '需要你确认：这个导出任务会不会用在定时批量作业里？会的话，每个子进程会各自查询和写入，'
    + '需要先改设计；不会的话，就按现状继续。',
  completed: '订单导出功能已完成，单元测试全部通过。',
  replied: '这个开关只影响新建的会话，已有会话保持原来的设置。',
  missing: '',
  sensitive: '配置已更新：api_key=EXAMPLE_ONLY_NOT_A_REAL_KEY_000000',
});

/** 测试失败时的处理建议，按 sendCard 返回的固定文字开头匹配。 */
const TEST_ADVICE = [
  ['认证失败', '请检查请求头'],
  ['请求超时', '服务可能已收到，请先查看手机，再决定是否重试'],
  ['网络请求失败', '请检查地址、网络和证书，服务重定向也会被拒绝'],
  ['服务返回', '请检查服务地址、请求体格式和服务状态'],
  ['业务失败', '请检查机器人地址、安全设置和请求体格式'],
];

/** 只有正常结束且开启了摘要的通知才需要回复。 */
const wantsReply = (kind, content) => kind === 'success' && content.enabled && content.showSummary;
/** 「需要处理」沿用同样的开关，读取待回答的问题或授权标题。 */
const wantsPrompt = (kind, content) => kind === 'attention' && content.enabled && content.showSummary;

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
  idleSupport = defaultIdleSupport,
  renderCard = defaultRenderCard,
  readReply = defaultReadReply,
  readPrompt = defaultReadPrompt,
  readBotWorker = createBotWorkerLookup(),
  now = Date.now,
  timers = globalThis,
  bridge = localBridge(),
} = {}) {
  let config = { ...DEFAULT_CONFIG };
  let target = null;
  let targetId = ''; // 每次载入或更换目标时随机生成，用于拒绝针对旧目标的测试
  let testing = null; // 进行中的测试通知，同时最多一个
  let style = DEFAULT_STYLE;
  let policy = { ...DEFAULT_POLICY };
  let content = { ...DEFAULT_CONTENT, enabled: false };
  let rules = DEFAULT_RULES;
  let rulesDamaged = false; // 已保存的规则读不出来，重新保存前不发送
  let bot = { ...DEFAULT_BOT };
  let itemOffer = null;
  let pairing = false;
  let itemState = 'paused';
  let stopItems;
  let botConfigured = false; // 任一项静音曾保存过 true 或 false，只用于首次提示
  let monitor = null; // 仅启用、有目标且策略需要检测时存在
  let latest = null; // 当前监视器最近一次有效采样
  let monitorFailed = false; // 监视器启动时抛错，仅供诊断
  const records = createRecords(); // 脱敏的最近记录，仅在内存
  let salt;
  let editing = 0;
  let last = '暂无记录'; // 内部状态和错误始终用中文原文，只在发出时翻译
  let languageMode = AUTO_LANGUAGE;
  // Orca 没有向 worker 提供界面语言，只能由面板报告，未知时为空。
  let orcaLanguage = '';
  let savedOrcaLanguage = '';
  let language = FALLBACK_LANGUAGE; // 实际使用的语言，只由 resolveLanguage 更新
  let savingLanguage = false;
  let tracker = null; // 仅启用时存在
  let starting = false; // 正在处理的事件是否为 working
  let queue = Promise.resolve(); // 配置写入串行执行
  const lifetime = new AbortController();
  const jobs = new Set();
  const claimedRounds = new Set(); // 已经发出过结束推送的轮次
  const disposables = [];

  const stopped = () => lifetime.signal.aborted;
  const say = (text) => localize(text, language);
  const control = createControl({
    bridge, storage: orca.storage, now, timers, stopped, publish, busy: () => editing > 0,
    language: () => language,
    read: () => ({
      device: style.device, configured: Boolean(target), config, policy,
      types: Object.keys(LABELS).filter((key) => config[key]).map((key) => LABELS[key]),
      // Only expose a fixed outcome, never a transport error or a target address.
      outcome: /^(已发送|发送失败|未发送)（/.exec(last)?.[1] ?? '暂无记录',
    }),
    setEnabled: (enabled) => change({ ...config, enabled }),
    setPolicy: (next) => savePolicy({ policy: next }),
    onMute(muted) {
      if (muted) cancelJobs('muted');
      syncMonitor();
      publish();
    },
  });
  // 偏好导入涉及的四项设置都经由 settings 读写，未完成的导入会先恢复。
  const settings = createJournal(orca.storage, stopped);
  const preferences = createPreferences({
    journal: settings, now, stopped, busy: () => editing > 0,
    read: () => ({ config, policy, style, content }),
    validate: (next) => validateRender(target ?? { preset: 'apprise' }, next.style, next.content),
    begin() { editing++; cancelJobs(); },
    end() { editing--; },
    accept(next) {
      ({ config, policy, style, content } = next);
      syncMonitor();
      publish();
    },
  });
  const allowed = (kind) => config.enabled && config[kind] && policy.mode !== 'never' && !control.activeUntil();

  const unavailable = () => (stopped() ? '插件已停止' : editing ? '设置正在更新，请稍后重试' : '');
  const delivery = createDelivery({
    storage: orca.storage, fetch, now, timers, unavailable, publish: postSnapshot,
    read: () => ({ id: targetId, destination: target }),
    refuse(kind) {
      const reason = unavailable() || (allowed(kind) ? '' : '当前设置不允许发送这类通知');
      if (reason) return reason;
      const code = ruleReason(kind);
      return code && `当前规则不允许发送：${RULE_REASONS[code]}`;
    },
    ready: (job) => job.limit === null || isIdle(latest, job.at, job.limit, now()),
    async write(key, value) {
      editing++;
      cancelJobs();
      try {
        await orca.storage.set(key, value);
      } finally {
        editing--;
      }
    },
    onWait: ({ kind }, { message }) => setLast(`发送失败（${LABELS[kind]}）：${message}，稍后自动重试一次`),
    settle(kind, result, id) {
      const code = result ? sendReason(result) : 'interrupted';
      records.add(now(), kind, code);
      guide.settle(id, REASONS[code]);
      if (result) setLast(outcomeText(kind, result, '：手动重发'));
      else postSnapshot();
    },
  });
  const guide = createGuide({
    storage: orca.storage, targetId: () => targetId, stopped, publish: postSnapshot,
    enqueue(task) {
      const run = queue.then(task);
      queue = run.catch(() => {});
      return run;
    },
  });

  function snapshot() {
    const state = control.snapshot();
    return {
      config: { ...config }, configured: Boolean(target), last: say(last), platform: process.platform,
      language, languageMode, // 前者始终是实际语言，后者为 auto 或手动选择的语言
      idle: idleSupport(), // 两种不活跃策略在当前环境能否检测，只含固定代码
      target: { preset: target?.preset ?? 'apprise', template: target?.template ?? '',
        host: target ? new URL(target.url).host : '', tag: target?.tag ?? DEFAULT_TAG, id: targetId },
      example: EXAMPLE_TEMPLATE, style: { ...style }, styles: STYLES,
      policy: { ...policy }, content: { ...content }, ...bot, control: { ...state, error: say(state.error) },
      ...(itemOffer && { botItems: true, itemState }),
      rules: { ...structuredClone(rules), ...(rulesDamaged && { damaged: true }) },
      delivery: delivery.snapshot(), guide: guide.snapshot(),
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
    const until = control.activeUntil();
    const { text, hint } = until
      ? { text: `静音至 ${localTime(until, language)}`, hint: '临时静音，到期按保存的设置发送' }
      : describePolicy(policy);
    const action = config.enabled ? `${hint}，点击关闭通知` : '点击开启通知';
    try {
      await orca.host.call('statusBar.update', {
        id: 'notify',
        text: say(`Bridge · ${config.enabled ? text : '关'}`),
        tooltip: say(target ? action : '请先配置消息服务'),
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

  function outcomeText(kind, { ok, message, code }, note = '') {
    if (!ok) return `发送失败（${LABELS[kind]}）：${message}`;
    const unverified = code === 'accepted-unverified' ? `${note ? '，' : '：'}未能确认业务结果` : '';
    return `已发送（${LABELS[kind]}）${note}${unverified}`;
  }

  function release(job) {
    timers.clearTimeout(job.timer);
    jobs.delete(job);
  }

  /** 每条通知只记一次诊断结果，code 见 diagnostics.mjs 的 REASONS。 */
  function record(job, code) {
    if (job.recorded) return;
    job.recorded = true;
    records.add(now(), job.kind, code);
    if (REASONS[code] !== 'dropped') guide.settle(job.targetId, REASONS[code]);
  }

  function discard(job, code) {
    // 请求已发出时，中止后无法得知服务是否收到。等待重试时首次结果已知，按该结果记录。
    record(job, job.sending ? 'interrupted' : job.failed ? sendReason(job.failed) : code);
    job.controller.abort();
    release(job);
    job.wake?.(); // 让等待采样的 deliver 退出
    if (job.failed) setLast(`${outcomeText(job.kind, job.failed)}，已取消自动重试`);
  }

  function drop(job, reason, code) {
    discard(job, code);
    setLast(`未发送（${LABELS[job.kind]}）：${reason}`);
  }

  function cancelJobs(code = 'settings') {
    for (const job of jobs) discard(job, code);
    delivery.cancel();
  }

  /** 诊断信息：只有固定代码、数字和开关，不含 last、目标、样式或内容设置。 */
  function diagnostics() {
    const sending = [...jobs].filter((job) => job.sending).length;
    return {
      version: VERSION,
      platform: process.platform,
      enabled: config.enabled,
      muted: Boolean(control.activeUntil()),
      policy: { ...policy },
      monitor: monitorState({ needed: needsMonitor(), failed: monitorFailed, monitor, latest, now: now() }),
      pending: jobs.size - sending,
      sending: sending + Number(delivery.resending()),
      records: records.list(),
    };
  }

  // ---- 操作监视 ----

  function onSample(input) {
    latest = parseSample(input, now());
    monitor.reported = sampleState(input, latest);
    for (const job of jobs) {
      if (job.sending || job.failed || job.limit === null) continue; // 重试前另行确认
      // 系统休眠时定时器可能不走，这里按时钟再判断一次。
      if (now() > job.deadline) drop(job, '等待超时，提醒已过时', 'expired');
      else if (latest && activeSince(latest, job.at)) drop(job, '期间有新操作', 'activity');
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

  const needsMonitor = () => Boolean(!stopped() && config.enabled && target
    && !control.activeUntil() && idleLimit(policy) !== null);

  /** 让监视器与当前开关、目标和策略一致，可重复调用。 */
  function syncMonitor() {
    syncItems();
    const needed = needsMonitor();
    if (needed && monitor?.mode === policy.mode) return;
    stopMonitor();
    monitorFailed = false;
    if (!needed) return;

    // since 和 reported（最近一次回报的状态）只供诊断使用。
    const current = { mode: policy.mode, stop: null, since: now(), reported: '' };
    monitor = current;
    try {
      current.stop = startMonitor(current.mode, (sample) => {
        if (monitor === current) onSample(sample);
      });
    } catch {
      monitor = null; // 没有采样就不会发送；下次配置变更时再启动
      latest = null;
      monitorFailed = true;
    }
  }

  function syncItems() {
    if (!itemOffer || stopped() || !target || !config.enabled || control.activeUntil()
      || policy.mode === 'never' || (!config.success && (!config.attention || bot.muteBotAttention))) {
      stopItems?.();
      stopItems = null;
      itemState = 'paused';
      return;
    }
    if (stopItems) return;
    itemState = 'starting';
    stopItems = watchItems({
      offer: itemOffer, timers, showTitle: () => style.showTitle,
      report(state) {
        if (itemState === state) return;
        itemState = state;
        postSnapshot();
      },
      notify(item) {
        cancelRound(item.id);
        if (!item.kind || editing || stopped()) return;
        if (item.kind === 'attention' && bot.muteBotAttention) {
          records.add(now(), item.kind, 'bot-muted');
          return;
        }
        enqueueNotification({ id: item.id, kind: item.kind, item },
          { paneKey: item.id, title: item.title });
      },
    });
  }

  // ---- 通知 ----

  function claimRound(id) {
    claimedRounds.add(id);
    if (claimedRounds.size > MAX_CLAIMED_ROUNDS) {
      claimedRounds.delete(claimedRounds.values().next().value);
    }
  }

  /** 读取失败、超时或取消都返回 undefined；内容与底层错误均不记录。 */
  async function readBounded(read, payload, signal) {
    const workspaceId = payload.workspaceListId ?? payload.workspaceId;
    const listAgents = () => orca.host.call('agents.list', { workspaceId });
    const controller = new AbortController();
    const cancel = () => controller.abort();
    const aborted = new Promise((resolve) => {
      controller.signal.addEventListener('abort', () => resolve(undefined), { once: true });
    });
    signal.addEventListener('abort', cancel, { once: true });
    const timer = timers.setTimeout(cancel, REPLY_TIMEOUT_MS);
    timer?.unref?.();
    try {
      return await Promise.race([read(payload, controller.signal, { listAgents }), aborted]);
    } catch {
      return undefined;
    } finally {
      timers.clearTimeout(timer);
      signal.removeEventListener('abort', cancel);
    }
  }

  /** 按事件类型读取回复或待处理项，返回要并入卡片输入的字段。 */
  async function fetchContent(kind, payload, signal) {
    if (wantsReply(kind, content)) {
      const replyText = await readBounded(readReply, payload, signal);
      if (typeof replyText === 'string' && replyText.trim()) return { replyText };
    } else if (wantsPrompt(kind, content)) {
      const prompt = await readBounded(readPrompt, payload, signal);
      if (prompt) return { prompt };
    }
    return {};
  }

  /** 只有可能被 Bot 专属设置静音的通知才需要查归属。 */
  const needsBotCheck = (kind) => (kind === 'attention' ? bot.muteBotAttention
    : bot.muteBotWorkers || (kind === 'success' && bot.muteBotReplies));

  /** 确认归属后的静音原因，应照常发送时为空。 */
  function botMuteReason(kind, verdict) {
    if (verdict !== 'core' && verdict !== 'worker') return '';
    if (kind === 'attention') return bot.muteBotAttention ? '已静音 Bot 的需要处理' : '';
    if (verdict === 'worker') return bot.muteBotWorkers ? '已静音 Bot Worker' : '';
    return kind === 'success' && bot.muteBotReplies ? '已静音核心 Bot 回复' : '';
  }

  /** 当前规则不允许此类型或此刻发送的原因，允许时为空。 */
  const ruleReason = (kind) => (rulesDamaged ? 'rules-unreadable' : ruleBlock(rules, kind, now()));

  async function deliver(job, { kind, seconds, sessionId, item }, payload) {
    const { signal } = job.controller;
    const label = LABELS[kind];

    const destination = target;
    if (!destination) return;

    // 每次异步等待之后都重新判断规则。规则被修改时任务已取消，不会混用新旧规则。
    let facts = ruleFacts(payload, item);
    const blocked = () => {
      const code = ruleReason(kind) || factsBlock(rules, facts);
      if (code) drop(job, RULE_REASONS[code], code);
      return Boolean(code);
    };
    // 只查名称和 Agent，不查标题。会话可能很快关闭，因此收到事件就查一次。
    const refreshFacts = async (from = signal) => {
      facts = ruleFacts(payload,
        await sessionContext(orca.host, { ...payload, sessionId }, false, salt, from), facts);
    };
    // 自动重试和手动重发之前使用。规则或静音被修改时失败通知已清除，这里只会遇到名称或归属的变化。
    job.recheck = async (from) => {
      if (job.filtered) {
        await refreshFacts(from);
        const code = factsBlock(rules, facts);
        if (code) return `当前规则不允许发送：${RULE_REASONS[code]}`;
      }
      if (!job.screened || from.aborted) return '';
      return botMuteReason(kind, await readBounded(readBotWorker, payload, from));
    };
    if (job.filtered) {
      await refreshFacts();
      if (signal.aborted || blocked()) return;
    }

    // 收到事件就查归属，不等不活跃时长：Worker 的窗格可能很快关闭。确认后不再读标题或回复。
    let note = '';
    if (job.screened) {
      const verdict = await readBounded(readBotWorker, payload, signal);
      if (signal.aborted) return;
      const reason = botMuteReason(kind, verdict);
      if (reason) {
        drop(job, reason, 'bot-muted');
        return;
      }
      if (!['core', 'worker', 'other'].includes(verdict)) {
        note = `：未能确认是否为 Bot ${kind !== 'attention' && bot.muteBotWorkers ? 'Worker' : '会话'}`;
      }
    }

    // 满足条件后才查询标题和内容，各一次；查询是异步的，之后须用当时的采样再确认一次。
    // 标题可沿用本轮已知的会话 ID；读取内容只认事件自带的 ID，不用旧值补证。
    let context = null;
    let extra = {};
    // 等待过不活跃时长或归属查询后，名称可能已变，读取内容前再查一次。
    let stale = job.filtered && (job.limit !== null || job.screened);
    for (;;) {
      if (blocked()) return;
      // 采样可能恰好跨过阈值。关闭补发时，扣除事件到采样之间的时间。
      if (job.limit !== null && !policy.waitForIdle && latest && latest.at > job.at
        && latest.idleMs - (latest.at - job.at) < job.limit) {
        drop(job, '事件发生时不活跃时长未满，不补发', 'not-idle');
        return;
      }
      if (job.limit !== null && !isIdle(latest, job.at, job.limit, now())) {
        await new Promise((resolve) => { job.wake = resolve; });
      } else if (context) {
        break;
      } else if (stale) {
        await refreshFacts();
        stale = false;
      } else {
        [context, extra] = await Promise.all([
          sessionContext(orca.host, { ...payload, sessionId }, style.showTitle, salt, signal),
          item ? { itemNumber: item.number, workspace: item.workspace, agent: item.agent }
            : fetchContent(kind, payload, signal),
        ]);
        facts = ruleFacts(payload, context, facts);
      }
      if (signal.aborted) return;
    }
    if (!allowed(kind)) {
      record(job, blockReason(kind));
      return;
    }

    let card;
    try {
      // 显示事件发生的时间，而不是等待后的发送时间。
      const input = { ...context, kind, seconds, now: job.at, ...extra };
      card = renderCard(input, destination, style, content,
        ...(language === DEFAULT_LANGUAGE ? [] : [false, language]));
    } catch {
      record(job, 'render');
      setLast(`未发送（${label}）：生成卡片失败`);
      return;
    }

    // 从这里到发出请求没有 await，取消与去重不会有空隙。
    timers.clearTimeout(job.timer);
    if (!item && kind !== 'attention') claimRound(job.round);
    const result = await delivery.send(job, card, destination);
    if (!result) return;
    record(job, sendReason(result, Boolean(note)));
    setLast(outcomeText(kind, result, note));
  }

  /** 作废匹配的待发通知、等待中的重试和可重发的失败。发送中的不能收回，但之后不再重试或重发。 */
  function supersede(match, keep = () => false) {
    for (const job of jobs) {
      if (!match(job)) continue;
      if (job.sending) job.outdated = true;
      else if (job.failed || !keep(job)) discard(job, 'superseded');
    }
    delivery.forget(match);
  }

  /** 该轮有了新状态，尚未发出的通知作废。 */
  const cancelRound = (id) => supersede((job) => job.round === id);

  /**
   * tracker 判定旧提醒过时。直接发送时，查归属造成的延迟不应让核心 Bot 的上一轮回复丢失，
   * 因此新一轮开始不取消这类通知；superseded 等其他原因仍会取消。
   */
  const expireRound = (id) => supersede((job) => job.round === id, (job) => starting && job.keep);

  /** 同一会话只保留最新一条待发通知。 */
  const cancelSession = (session) => supersede((job) => job.session === session, (job) => job.keep);

  /** allowed 为 false 时的诊断原因，长期设置优先于临时静音。 */
  function blockReason(kind) {
    if (!config.enabled) return 'settings';
    if (policy.mode === 'never') return 'policy-never';
    return config[kind] ? 'muted' : 'type-off';
  }

  /** 同步返回，不等待发送，因此不会阻塞后续事件。 */
  function onStatus(payload) {
    if (!tracker || editing || stopped()) return;
    control.refresh();
    starting = (payload?.mainAgent?.state ?? payload?.state) === 'working'; // onExpire 同步触发
    const output = tracker(payload);
    if (!output) return;

    cancelRound(output.id);
    enqueueNotification(output, payload);
  }

  function enqueueNotification(output, payload) {
    // never 仍跟踪轮次，切换到其他策略后进行中的任务可正常提醒。
    if (!allowed(output.kind)) {
      records.add(now(), output.kind, blockReason(output.kind));
      return;
    }
    if (output.kind !== 'attention' && claimedRounds.has(output.id)) {
      records.add(now(), output.kind, 'duplicate');
      return;
    }
    const ruled = ruleReason(output.kind);
    if (ruled) {
      records.add(now(), output.kind, ruled); // 与静音相同，结束后不补发
      return;
    }

    const session = JSON.stringify([
      payload.workspaceId ?? payload.workspaceListId ?? null, payload.paneKey, output.sessionId,
    ]);
    cancelSession(session);

    const at = now(); // 固定为收到事件的本地时间，与采样同一时钟
    const limit = idleLimit(policy);
    const timeout = limit === null ? Infinity : (policy.waitForIdle ? limit : 0) + GRACE_MS;
    const screened = !output.item && needsBotCheck(output.kind);
    const filtered = !output.item && needsFacts(rules);
    const job = {
      round: output.id, session, targetId, kind: output.kind, at, limit, screened, filtered,
      // 任务恢复说明等待已处理，因此「需要处理」仍按过时提醒取消。
      keep: (screened || filtered) && limit === null && output.kind !== 'attention',
      deadline: at + timeout,
      failed: null, outdated: false, // 等待重试时为首次结果；发送期间任务有了新状态
      sending: false, recorded: false, controller: new AbortController(), timer: undefined, wake: null,
    };
    jobs.add(job);
    if (limit !== null) {
      job.timer = timers.setTimeout(() => drop(job, '无法确认是否无人操作', 'unconfirmed'), timeout);
      job.timer?.unref?.();
    }
    deliver(job, output, payload)
      .catch(() => record(job, job.sending ? 'interrupted' : 'internal'))
      .finally(() => release(job));
  }

  // ---- 配置 ----

  // 先持久化关闭，再替换整条服务配置。中途失败或重启也不会自动向新地址投递。
  async function commit(next, replacement) {
    if (stopped()) throw new Error('插件已停止');
    const refused = next.enabled && !target;
    if (replacement !== undefined || refused) next.enabled = false;
    try {
      await settings.set(CONFIG_KEY, next);
      if (replacement !== undefined) {
        await delivery.revoke();
        await guide.reset();
        if (replacement === null) await orca.secrets.delete(TARGET_KEY);
        else await orca.secrets.set(TARGET_KEY, JSON.stringify(replacement));
        target = replacement;
        targetId = target ? randomUUID() : '';
        last = target ? '目标已保存，通知已关闭' : '已清除目标';
      }
    } catch {
      last = '保存设置失败';
      publish();
      throw new Error(last);
    }
    if (stopped()) return;
    config = next;
    tracker = config.enabled ? tracker ?? createTracker({ onExpire: expireRound }) : null;
    if (refused) last = '未开启，请先配置消息服务';
    syncMonitor();
    publish();
  }

  function change(next, replacement) {
    editing++;
    cancelJobs();
    if (replacement !== undefined) testing?.abort();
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

  /** 用全部样例试渲染，任一失败即抛错。固定用中文样例，已保存的设置不会因切换语言而失效。 */
  function validateRender(destination, nextStyle, nextContent) {
    for (const kind of Object.keys(LABELS)) {
      const replies = wantsReply(kind, nextContent) ? Object.keys(REPLY_EXAMPLES) : ['missing'];
      for (const missing of [true, false]) {
        for (const replyExample of replies) {
          defaultRenderCard(example(kind, missing, nextContent, replyExample),
            destination, nextStyle, nextContent);
        }
      }
    }
  }

  function validateTarget(input, previous) {
    const value = normalizeTarget(input, previous);
    validateRender(value, style, content);
    return value;
  }

  async function configure(params) {
    const next = requireConfig(params?.config);
    if (params.baseConfig && CONFIG_KEYS.some((key) => params.baseConfig[key] !== config[key])) {
      throw new Error('设置已在别处更改，请刷新后重试');
    }
    if (editing || params.clear && params.target !== undefined) throw new Error('请刷新设置后重试');
    const replacement = params.clear === true ? null : params.target === undefined ? undefined
      : validateTarget(params.target, target);
    await change(next, replacement);
    return snapshot();
  }

  /** 以 report 请求时，失败返回 {ok: false, code}，code 只取固定白名单；其他调用仍抛错。 */
  async function configureOrReport(params) {
    try {
      return await configure(params);
    } catch (error) {
      if (params?.report !== true) throw error;
      return { ok: false, code: configErrorCode(error) };
    }
  }

  async function toggle() {
    if (editing) return;
    try {
      await change({ ...config, enabled: !config.enabled });
    } catch {
      // 失败原因已写入 last。
    }
  }

  /** 离线样例；与真实发送一样，只在需要时带上回复。 */
  function example(kind, missing, forContent, replyExample = 'question', forLanguage = DEFAULT_LANGUAGE) {
    if (!Object.hasOwn(REPLY_EXAMPLES, replyExample)) throw new Error('回复示例无效');
    const english = forLanguage === 'en';
    const replyText = wantsReply(kind, forContent) ? (english ? EXAMPLES_EN : REPLY_EXAMPLES)[replyExample] : '';
    const [review, order] = english ? ['Export task code review', 'Order export'] : ['导出任务代码审查', '订单导出'];
    return { workspace: 'Demo', agent: 'claude', session: missing ? '' : (replyText && replyExample === 'question' ? review : order),
      code: '7A3F', kind, seconds: 55, now: Date.UTC(2026, 11, 22, 11, 48),
      ...(replyText && { replyText }) };
  }

  async function sample({
    kind, missing, style: draft = style, content: draftContent = content, replyExample,
  } = {}) {
    try {
      const nextContent = normalizeContent(draftContent);
      const { title, body, color } = variables(
        example(kind, missing, nextContent, replyExample, language), normalizeStyle(draft), nextContent, language);
      return { ok: true, title, body, color };
    } catch (error) {
      return { ok: false, error: error.message };
    }
  }

  async function preview({
    kind, preset, template, tag = target?.tag, missing,
    style: draft = style, content: draftContent = content, replyExample,
  } = {}) {
    try {
      const nextContent = normalizeContent(draftContent);
      const body = defaultRenderCard(example(kind, missing, nextContent, replyExample, language),
        { preset, template, tag }, normalizeStyle(draft), nextContent, false, language);
      return { ok: true, body: JSON.stringify(body, null, 2) };
    } catch (error) {
      return { ok: false, error: error.message };
    }
  }

  /**
   * 手动发送一条模拟通知。只用已保存的目标、样式和内容设置，不受总开关、类型、策略和静音限制，
   * 不读取会话，也不改动任何设置和“最近”记录。id 须与当前目标一致，避免发到用户没有看到的地址。
   */
  async function sendTest(params) {
    const refuse = (error) => ({ ok: false, error });
    if (stopped()) return refuse('插件已停止');
    if (editing) return refuse('设置正在更新，请稍后重试');
    if (testing) return refuse('上一条测试仍在发送，请稍候');
    if (!target) return refuse('请先保存消息服务');
    if (params?.id !== targetId) return refuse('消息服务已更改，请核对主机后重试');

    const destination = target;
    let card;
    try {
      const input = { ...example('success', false, content, 'completed', language), now: now() };
      card = defaultRenderCard(input, destination, style, content, true, language);
    } catch {
      return refuse('生成测试内容失败，请检查消息样式和模板');
    }

    // 从检查目标到发出请求没有 await，不会发到刚被更换的目标。
    const controller = new AbortController();
    testing = controller;
    try {
      const { ok, message } = await sendCard(card, destination, { fetch, signal: controller.signal });
      if (controller.signal.aborted) return refuse('测试已取消，服务可能已收到请求');
      guide.attempt(params.id); // 更换目标会中止测试，因此这里仍是当前目标
      if (ok) return { ok: true };
      const advice = TEST_ADVICE.find(([prefix]) => message.startsWith(prefix))?.[1];
      return refuse([message, advice].filter(Boolean).join('，'));
    } finally {
      testing = null;
    }
  }

  async function saveStyle(params) {
    if (stopped() || editing) return { ok: false, error: '请稍后重试' };
    let next;
    try {
      next = normalizeStyle(params?.style);
      validateRender(target ?? { preset: 'apprise' }, next, content);
    } catch (error) {
      return { ok: false, error: error.message };
    }
    editing++;
    cancelJobs();
    try {
      await settings.set(STYLE_KEY, next);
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
    if (params?.basePolicy && Object.keys(DEFAULT_POLICY).some((key) => params.basePolicy[key] !== policy[key])) {
      return { ok: false, error: '策略已在别处更改，请放弃旧草稿后重新编辑。', snapshot: snapshot() };
    }
    let next;
    try {
      next = requirePolicy(params?.policy);
    } catch (error) {
      return { ok: false, error: error.message };
    }
    editing++;
    cancelJobs();
    try {
      await settings.set(POLICY_KEY, next);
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

  /** 独立保存回复摘要设置，不改动其他设置。 */
  async function saveContent(params) {
    if (stopped() || editing) return { ok: false, error: '请稍后重试' };
    let next;
    try {
      next = normalizeContent(params?.content);
      validateRender(target ?? { preset: 'apprise' }, style, next);
    } catch (error) {
      return { ok: false, error: error.message };
    }
    editing++;
    cancelJobs();
    try {
      await settings.set(CONTENT_KEY, next);
    } catch {
      return { ok: false, error: '保存回复摘要设置失败' };
    } finally {
      editing--;
    }
    if (stopped()) return { ok: false, error: '插件已停止' };
    content = next;
    postSnapshot();
    return { ok: true, snapshot: snapshot() };
  }

  /** 供面板选择的工作区，只在用户点击时读取，不保存。 */
  async function ruleOptions() {
    let timer;
    try {
      const timeout = new Promise((resolve, reject) => {
        timer = timers.setTimeout(() => reject(new Error('timeout')), OPTIONS_TIMEOUT_MS);
        timer?.unref?.();
      });
      const { workspaces } = await Promise.race([orca.host.call('workspace.list', {}), timeout]);
      return {
        ok: true,
        workspaces: workspaces.filter((row) => isRuleItem(row?.id) && isRuleItem(row.name))
          .slice(0, MAX_OPTIONS).map(({ id, name }) => ({ id, name: name.trim() })),
      };
    } catch {
      return { ok: false, error: '暂时无法读取工作区，可手动填写名称或 ID' };
    } finally {
      timers.clearTimeout(timer);
    }
  }

  /** 独立保存通知规则，写入成功后才生效，不改动开关、分类和策略。 */
  async function saveRules(params) {
    if (params?.action === 'options') return ruleOptions();
    if (stopped() || editing) return { ok: false, error: '请稍后重试' };
    if (params?.baseRules && !sameRules(params.baseRules, rules)) {
      return { ok: false, error: '规则已在别处更改，请放弃旧草稿后重新编辑。', snapshot: snapshot() };
    }
    let next;
    try {
      next = requireRules(params?.rules);
    } catch (error) {
      return { ok: false, error: error.message };
    }
    editing++;
    cancelJobs();
    try {
      await orca.storage.set(RULES_KEY, next);
    } catch {
      return { ok: false, error: '保存通知规则失败' };
    } finally {
      editing--;
    }
    if (stopped()) return { ok: false, error: '插件已停止' };
    rules = next;
    if (rulesDamaged) last = '通知规则已重新保存，恢复发送';
    rulesDamaged = false;
    postSnapshot();
    return { ok: true, snapshot: snapshot() };
  }

  /**
   * 独立保存一项 Bot 专属静音，写入成功后才生效，不改动其他设置。
   * 仅当面板以 firstTip 请求且这是首次开启时，返回值才带 firstTip。
   */
  async function saveBotMute(key, next, name, wantsTip) {
    if (stopped() || editing) return { ok: false, error: '请稍后重试' };
    if (typeof next !== 'boolean') return { ok: false, error: `${name}设置无效` };
    editing++;
    cancelJobs();
    try {
      await orca.storage.set(key, next);
    } catch {
      return { ok: false, error: `保存 ${name}设置失败` };
    } finally {
      editing--;
    }
    if (stopped()) return { ok: false, error: '插件已停止' };
    const firstTip = wantsTip === true && next && !botConfigured;
    botConfigured = true;
    bot = { ...bot, [key]: next };
    syncItems();
    postSnapshot();
    return { ok: true, snapshot: snapshot(), ...(firstTip && { firstTip }) };
  }

  /** 旧面板也使用此接口，不带 firstTip 时返回值不变。 */
  const saveBotWorkers = (params) => (
    saveBotMute(BOT_WORKERS_KEY, params?.mute, 'Bot Worker ', params?.firstTip));

  async function managePairing({ action, link }) {
    if (pairing || editing || stopped()) return { ok: false, error: '请稍后重试' };
    pairing = true;
    try {
      if (action === 'pair' && !itemOffer) {
        itemOffer = await pairItems(link, lifetime.signal, (offer) =>
          orca.secrets.set(BOT_ITEMS_KEY, JSON.stringify(offer)));
      } else if (action === 'forget') {
        await orca.secrets.delete(BOT_ITEMS_KEY);
        itemOffer = null;
        supersede((job) => typeof job.round === 'string' && job.round.startsWith('item:'));
      } else return { ok: false, error: 'Bot 通知设置无效' };
      syncItems();
      postSnapshot();
      return { ok: true, snapshot: snapshot() };
    } catch {
      return { ok: false, error: action === 'forget' ? '清除配对失败' : '配对失败，请检查直连链接和主机状态' };
    } finally {
      pairing = false;
    }
  }

  async function saveBot(params) {
    const key = params?.key;
    if (key === BOT_ITEMS_KEY) return managePairing(params);
    if (key !== BOT_REPLIES_KEY && key !== BOT_ATTENTION_KEY) return { ok: false, error: 'Bot 通知设置无效' };
    return saveBotMute(key, params.mute, 'Bot 通知', params.firstTip);
  }

  function resolveLanguage() {
    language = languageMode === AUTO_LANGUAGE ? orcaLanguage || FALLBACK_LANGUAGE : languageMode;
  }

  /**
   * 面板报告 Orca 的界面语言。手动选择时也记下，切回跟随后立即可用，但绝不写入用户的选择。
   * 保存失败只影响重启之后，面板下次打开时会再报告。
   */
  async function saveLocale(params) {
    if (stopped()) return { ok: false, error: '插件已停止' };
    const locale = params?.locale;
    if (typeof locale !== 'string' || !locale.trim() || locale.length > MAX_LOCALE) {
      return { ok: false, error: '语言设置无效' };
    }
    const previous = language;
    const next = languageOf(locale);
    orcaLanguage = next;
    resolveLanguage();
    if (language !== previous) publish();
    if (next !== savedOrcaLanguage) {
      try {
        await orca.storage.set(ORCA_LANGUAGE_KEY, next);
        savedOrcaLanguage = next;
      } catch {
        // 当前已按新语言显示。
      }
    }
    return { ok: true, snapshot: snapshot() };
  }

  /** 独立保存显示语言。只改变文字，因此不取消待发通知，也不影响事件跟踪。 */
  async function saveLanguage(params) {
    if (stopped() || savingLanguage) return { ok: false, error: '请稍后重试' };
    const next = params?.language;
    if (!LANGUAGE_MODES.includes(next)) return { ok: false, error: '语言设置无效' };
    savingLanguage = true;
    try {
      await orca.storage.set(LANGUAGE_KEY, next);
    } catch {
      return { ok: false, error: '保存语言设置失败' };
    } finally {
      savingLanguage = false;
    }
    if (stopped()) return { ok: false, error: '插件已停止' };
    languageMode = next;
    resolveLanguage();
    publish();
    return { ok: true, snapshot: snapshot() };
  }

  /** 注册面板接口，返回或抛出的固定错误在这里统一翻译。 */
  function handlePanel(name, run) {
    disposables.push(orca.panels.handle(name, async (params) => {
      try {
        const result = await run(params);
        return typeof result?.error === 'string' ? { ...result, error: say(result.error) } : result;
      } catch (error) {
        if (language === DEFAULT_LANGUAGE) throw error;
        throw new Error(say(error.message));
      }
    }));
  }

  // ---- 生命周期 ----

  async function load() {
    salt = await loadSalt(orca.storage);
    if (await settings.recover()) last = '上次偏好导入未完成，已恢复原设置';
    if (!await delivery.load()) last = '自动重试设置读取失败，已关闭自动重试';
    try {
      languageMode = restoreLanguage(await orca.storage.get(LANGUAGE_KEY));
    } catch {
      // 语言只影响显示，读取失败时跟随 Orca。
    }
    try {
      const saved = await orca.storage.get(ORCA_LANGUAGE_KEY);
      if (LANGUAGES.includes(saved)) orcaLanguage = savedOrcaLanguage = saved;
    } catch {
      // 面板打开后会重新报告，在此之前用英文。
    }
    resolveLanguage();
    try {
      const saved = await settings.get(STYLE_KEY);
      if (saved != null) style = normalizeStyle(saved);
    } catch {
      style = { ...DEFAULT_STYLE, showTitle: false };
      last = '样式读取失败，已隐藏会话标题';
    }
    try {
      const saved = await settings.get(CONTENT_KEY);
      if (saved != null) content = normalizeContent(saved);
    } catch {
      // 不确定用户是否同意读取回复时，一律不读。
      content = { ...DEFAULT_CONTENT, enabled: false };
      last = '回复摘要设置读取失败，已关闭摘要';
    }
    try {
      const saved = await orca.secrets.get(BOT_ITEMS_KEY);
      if (saved) itemOffer = connectionOf(JSON.parse(saved));
    } catch {
      last = '事项通知设置读取失败，已关闭事项通知';
    }
    // 默认关闭。归属查询会读到其他工作区的内容，未明确开启时一律不查。
    for (const key of Object.keys(DEFAULT_BOT)) {
      try {
        const saved = await orca.storage.get(key);
        bot[key] = saved === true;
        if (typeof saved === 'boolean') botConfigured = true;
      } catch {
        botConfigured = true; // 无法确认是否保存过，宁可不提示也不重复
        last = `${key === BOT_WORKERS_KEY ? 'Bot Worker ' : 'Bot 通知'}设置读取失败，已关闭静音`;
      }
    }
    try {
      policy = restorePolicy(await settings.get(POLICY_KEY));
    } catch {
      // 用户可能选过 never，读不到时不能擅自发送。
      policy = { ...DEFAULT_POLICY, mode: 'never' };
      last = '推送策略读取失败，已暂停发送，请重新选择';
    }
    try {
      rules = restoreRules(await orca.storage.get(RULES_KEY));
    } catch {
      // 用户可能设过免打扰或排除，读不到时不能擅自发送。
      rulesDamaged = true;
      last = '通知规则读取失败，已暂停发送，请在规则页重新保存';
    }
    try {
      config = restoreConfig(await settings.get(CONFIG_KEY));
    } catch {
      last = '读取设置失败';
    }
    let fresh = false; // 确认没有保存过目标，读取失败时不算
    try {
      const raw = await orca.secrets.get(TARGET_KEY);
      fresh = !raw;
      if (raw) {
        const saved = JSON.parse(raw);
        target = validateTarget({ ...saved, headers: JSON.stringify(saved.headers) });
        targetId = randomUUID();
      }
    } catch {
      last = '读取目标失败，请重新配置';
    }
    await guide.load(fresh);
    if (!target) config.enabled = false;
    if (!await control.load()) config.enabled = false;
  }

  function stop() {
    lifetime.abort();
    stopItems?.();
    control.stop();
    cancelJobs();
    testing?.abort();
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
    if (config.enabled) tracker = createTracker({ onExpire: expireRound });
    try {
      handlePanel('notify.snapshot', async () => snapshot());
      handlePanel('notify.diagnostics', async () => diagnostics());
      handlePanel('notify.control', async (params) => {
        // 任何设置更改都会清除可重发的失败；静音由 onMute 处理。
        if (['enable', 'disable'].includes(params?.action)) delivery.forget();
        const error = await control.manage(params?.action);
        return { ok: !error, error, snapshot: snapshot() };
      });
      handlePanel('notify.configure', configureOrReport);
      handlePanel('notify.policy', savePolicy);
      handlePanel('notify.content', saveContent);
      handlePanel('notify.rules', saveRules);
      handlePanel('notify.workers', saveBotWorkers);
      handlePanel('notify.bot', saveBot);
      handlePanel('notify.language', saveLanguage);
      handlePanel('notify.locale', saveLocale);
      handlePanel('notify.preferences', async (params) => {
        const result = await preferences(params);
        if (params?.action === 'apply') return { ...result, snapshot: snapshot() };
        if (!result.changes) return result; // 导出的 JSON 与语言无关，不翻译
        return {
          ...result,
          notes: result.notes.map((note) => say(note)),
          changes: result.changes.map(({ label, from, to }) => ({ label: say(label), from: say(from), to: say(to) })),
        };
      });
      handlePanel('notify.preview', preview);
      handlePanel('notify.test', sendTest);
      handlePanel('notify.delivery', async (params) => {
        const error = await delivery.handle(params);
        return { ok: !error, error, snapshot: snapshot() };
      });
      handlePanel('notify.guide', async (params) => {
        const error = await guide.handle(params);
        return { ok: !error, error, snapshot: snapshot() };
      });
      handlePanel('notify.sample', sample);
      handlePanel('notify.style', saveStyle);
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
