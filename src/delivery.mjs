// 投递可靠性：可选的一次自动重试，以及最近一次失败的手动重发。
// 失败通知的内容和目标只在内存中短时保留，对外仅提供类型、固定原因代码和时间。
import { randomUUID } from 'node:crypto';

import { sendReason } from './diagnostics.mjs';
import { receiptProtocol } from './receipt.mjs';
import { isServiceHost } from './services.mjs';
import { sendCard } from './transport.mjs';

const KEY = 'delivery';
export const RETRY_DELAY_MS = 5000;
/** 休眠等原因使重试晚于此时长时放弃。 */
export const RETRY_WINDOW_MS = 30_000;
/** 失败后可手动重发的时长，再次失败也不延长。 */
export const RESEND_TTL_MS = 5 * 60_000;

/** 是否为可自动重试的暂时失败。业务失败、认证、重定向、限流和其他状态一律不重试。 */
export function isTransient({ ok, message, code, transient }) {
  if (ok || code !== undefined) return false;
  return transient === true || message === '请求超时' || /^服务返回 HTTP (?:408|502|503|504)$/.test(message);
}

/**
 * 依赖由 worker 提供：
 * read() 返回当前 {id, destination}；unavailable() 返回暂不能操作的原因；
 * refuse(job) 返回当前不能发送该类通知的原因，只用到 kind 和 item；ready(job) 判断活跃状态是否仍满足；
 * write(key, value) 取消待发通知并保存；onWait、settle 更新记录；publish 推送快照。
 * 每个 job 另带 recheck(signal)，重新查询名称和归属，返回被过滤或静音的原因。
 */
export function createDelivery({
  storage, fetch, now, timers, read, unavailable, refuse, ready, write, onWait, settle, publish,
}) {
  let retry = false;
  let stored = false; // 存储中可能为开启，更换目标时需要清除
  let failure = null; // 最近一次可重发的失败
  let timer;
  let active = null; // 进行中的手动重发，同时最多一个

  // 官方飞书、企业微信、Discord 和 Slack 不按请求头去重，不能自动重试。
  const supports = (destination) => Boolean(destination)
    && !receiptProtocol(destination.url) && !isServiceHost(destination.url);
  /** 查询出错时不再发送，由用户决定。 */
  const recheck = (item, signal) => item.recheck(signal).catch(() => '无法重新确认发送条件');
  // 时钟被调回时同样视为过期，不延长保留时间。
  const expired = (item) => now() >= item.expiresAt || now() < item.since;

  function clear() {
    timers.clearTimeout(timer);
    failure = null;
  }

  function remember(item, expiresAt = now() + RESEND_TTL_MS) {
    clear();
    failure = { ...item, id: randomUUID(), since: now(), expiresAt };
    timer = timers.setTimeout(() => {
      clear();
      publish();
    }, expiresAt - now());
    timer?.unref?.();
  }

  /** 作废匹配的失败；进行中的重发无法收回，但失败后不再提供重发。 */
  function forget(match = () => true) {
    if (active && match(active.item)) active.outdated = true;
    if (!failure || !match(failure)) return;
    clear();
    publish();
  }

  /** 作废匹配的失败，并中止匹配的重发。 */
  function cancel(match = () => true) {
    if (active && match(active.item)) active.controller.abort();
    forget(match);
  }

  function pause(job, result) {
    job.sending = false;
    job.failed = result;
    onWait(job, result);
    return new Promise((resolve) => {
      job.controller.signal.addEventListener('abort', resolve, { once: true });
      job.timer = timers.setTimeout(resolve, RETRY_DELAY_MS);
      job.timer?.unref?.();
    });
  }

  /**
   * 发送一条自动通知，必要时重试一次，返回最终结果；已取消时返回 null。
   * 到首次发出请求为止没有 await。
   */
  async function send(job, card, destination) {
    const { signal } = job.controller;
    const key = retry && supports(destination) ? randomUUID() : '';
    const request = () => {
      job.sending = true;
      job.failed = null;
      return sendCard(card, destination, { fetch, signal, idempotencyKey: key });
    };

    let result = await request();
    if (signal.aborted) return null;
    if (key && !job.outdated && isTransient(result)) {
      const latest = now() + RETRY_WINDOW_MS;
      await pause(job, result);
      if (signal.aborted) return null;
      // 等待期间条件可能已变，不满足时以首次结果结束。查询是异步的，之后须再确认一次。
      const permitted = () => now() <= latest && read().destination === destination
        && !refuse(job) && ready(job);
      if (permitted() && !await recheck(job, signal) && !signal.aborted && permitted()) {
        result = await request();
      }
      if (signal.aborted) return null;
    }
    if (!result.ok && !job.outdated) {
      remember({
        kind: job.kind, item: job.item, at: job.at, round: job.round, session: job.session,
        reason: sendReason(result), card, destination, targetId: read().id, key, recheck: job.recheck,
      });
    }
    return result;
  }

  /** 返回错误文字，成功时为空。从最后一次检查到发出请求没有 await。 */
  async function resend({ id, confirmed } = {}) {
    if (confirmed !== true) return '请先确认可能重复通知';
    if (active) return '上一次重发仍在进行，请稍候';
    const item = failure;
    if (!item || id !== item.id) return '这条失败通知已失效，不能重发';
    if (expired(item)) {
      forget();
      return '这条失败通知已过期，不能重发';
    }
    if (read().id !== item.targetId) {
      forget();
      return '消息服务已更改，不能重发';
    }
    const refused = refuse(item);
    if (refused) return refused;

    clear(); // 每次确认只能使用一次
    const run = { item, controller: new AbortController(), outdated: false, sending: false };
    active = run;
    publish();
    const { signal } = run.controller;
    const filtered = await recheck(item, signal);
    // 请求尚未发出，只结束本次重发，不留下发送记录。
    const abandon = (error) => {
      active = null;
      publish();
      return error;
    };
    if (signal.aborted || run.outdated) return abandon('这条失败通知已失效，没有重新发送');
    if (expired(item)) return abandon('这条失败通知已过期，不能重发');
    const blocked = filtered || refuse(item);
    if (blocked) {
      if (!failure) remember(item, item.expiresAt); // 条件恢复后可再次确认
      return abandon(blocked);
    }

    run.sending = true;
    const result = await sendCard(item.card, item.destination, { fetch, signal, idempotencyKey: item.key });
    active = null;
    if (signal.aborted) {
      settle(item, null);
      return '重发已取消，服务可能已收到请求';
    }
    // 期间有更新的失败时保留新的那条。
    if (!result.ok && !run.outdated && !failure && !expired(item)) {
      remember({ ...item, reason: sendReason(result) }, item.expiresAt);
    }
    settle(item, result);
    return result.ok ? '' : result.message;
  }

  /** 开启须针对当前目标确认接收端支持幂等键。 */
  async function saveRetry({ enabled, confirmed, target } = {}) {
    if (typeof enabled !== 'boolean') return '自动重试设置无效';
    const blocked = unavailable();
    if (blocked) return blocked;
    if (enabled) {
      const { id, destination } = read();
      if (!destination) return '请先保存消息服务';
      if (target !== id) return '消息服务已更改，请核对后重试';
      if (!supports(destination)) return '当前服务不支持幂等键，不能自动重试';
      if (confirmed !== true) return '请先确认接收端支持幂等键';
    }
    try {
      await write(KEY, { retry: enabled });
    } catch {
      return '保存自动重试设置失败';
    }
    retry = enabled;
    stored = enabled;
    publish();
    return unavailable();
  }

  return {
    send, forget, cancel,
    /** 重发请求是否已发出，不含发出前的检查。 */
    resending: () => active?.sending === true,
    snapshot() {
      const { destination } = read();
      const item = failure && !expired(failure) ? failure : null;
      return {
        autoRetry: retry && supports(destination),
        supported: supports(destination),
        resending: Boolean(active),
        failure: item && {
          id: item.id, kind: item.kind, reason: item.reason, at: item.at, expiresAt: item.expiresAt,
        },
      };
    },
    /** 面板接口，返回错误文字，成功时为空。 */
    async handle(params) {
      if (params?.action === 'resend') return resend(params);
      if (params?.action === 'retry') return saveRetry(params);
      return '不支持该操作';
    },
    /** 确认只对当时的接收端有效，写入新目标前先关闭。写入失败时抛错，由调用方放弃更换。 */
    async revoke() {
      if (!stored) return;
      await storage.set(KEY, { retry: false });
      retry = false;
      stored = false;
    },
    /** 读取失败时保持关闭并返回 false。 */
    async load() {
      try {
        retry = (await storage.get(KEY))?.retry === true;
        stored = retry;
        return true;
      } catch {
        stored = true;
        return false;
      }
    },
  };
}
