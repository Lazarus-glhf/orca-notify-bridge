// 脱敏诊断：只在内存中保留固定代码、时间和次数，不接收任何内容、标题、路径、ID、地址或错误对象。
import { readFileSync } from 'node:fs';

import { parseSample } from './policy.mjs';

export const MAX_RECORDS = 20;
/** 监听器的首次编译最多约 30 秒，超过此时长仍无任何回报才视为不可用。 */
const STARTUP_MS = 45_000;

const KINDS = new Set(['attention', 'success', 'failure', 'cancelled', 'neutral']);

/** 全部原因代码及其结果。文字由面板提供，未列出的代码不会被记录。 */
export const REASONS = Object.freeze({
  accepted: 'sent',
  'accepted-unconfirmed': 'sent', // 已发送，但未能确认是否为 Bot 会话
  'accepted-unverified': 'sent', // 已知协议返回 2xx，但未能读到有效的业务返回码
  business: 'failed',
  'business-target': 'failed',
  'business-security': 'failed',
  'business-rate': 'failed',
  auth: 'failed',
  'rate-limit': 'failed',
  'http-client': 'failed',
  'http-server': 'failed',
  'http-other': 'failed',
  timeout: 'failed',
  network: 'failed',
  interrupted: 'unknown', // 请求已发出后被中止，服务可能已收到
  activity: 'dropped',
  expired: 'dropped',
  unconfirmed: 'dropped',
  'not-idle': 'dropped',
  superseded: 'dropped',
  duplicate: 'dropped',
  muted: 'dropped',
  'bot-muted': 'dropped',
  'type-off': 'dropped',
  'policy-never': 'dropped',
  'rules-unreadable': 'dropped',
  'rule-type': 'dropped',
  'quiet-hours': 'dropped',
  'rule-workspace': 'dropped',
  'rule-agent': 'dropped',
  'rule-unconfirmed': 'dropped',
  settings: 'dropped',
  render: 'dropped',
  internal: 'dropped',
});

function readVersion() {
  try {
    const { version } = JSON.parse(readFileSync(new URL('../orca-plugin.json', import.meta.url), 'utf8'));
    return /^\d{1,5}\.\d{1,5}\.\d{1,5}$/.test(version) ? version : '';
  } catch {
    return '';
  }
}

/** 插件版本，读取失败时为空。 */
export const VERSION = readVersion();

/** 把 sendCard 的固定结果归类为原因代码。 */
export function sendReason({ ok, message, code }, unconfirmed = false) {
  if (code !== undefined && Object.hasOwn(REASONS, code)) return code;
  if (ok) return unconfirmed ? 'accepted-unconfirmed' : 'accepted';
  if (message === '请求超时') return 'timeout';
  const status = Number(/HTTP (\d{3})/.exec(message)?.[1]);
  if (!status) return 'network';
  if (status === 401 || status === 403) return 'auth';
  if (status === 429) return 'rate-limit';
  if (status >= 400 && status < 500) return 'http-client';
  return status >= 500 ? 'http-server' : 'http-other';
}

/** 一次采样回报的状态；格式正确但时间不符的为过期。 */
export function sampleState(input, sample) {
  if (sample) return 'ok';
  return Number.isFinite(input?.idleMs) && input.idleMs >= 0 && Number.isFinite(input.at)
    ? 'stale' : 'unavailable';
}

/** 监测状态：none | starting | ok | unavailable | stale。与发送判断使用同一新鲜度标准。 */
export function monitorState({ needed, failed, monitor, latest, now }) {
  if (!needed) return 'none';
  if (!monitor) return failed ? 'unavailable' : 'starting';
  if (latest) return parseSample(latest, now) ? 'ok' : 'stale';
  if (monitor.reported) return monitor.reported;
  return now - monitor.since > STARTUP_MS ? 'unavailable' : 'starting';
}

/** 最近记录，最多 MAX_RECORDS 条。 */
export function createRecords() {
  const records = []; // 最旧的在前

  return {
    /** 相邻两次发送之间，相同的未发送记录合并计数，避免刷屏。 */
    add(at, kind, reason) {
      if (!KINDS.has(kind) || !Object.hasOwn(REASONS, reason) || !Number.isFinite(at)) return;
      const result = REASONS[reason];
      let count = 1;
      if (result === 'dropped') {
        for (let i = records.length - 1; i >= 0 && records[i].result === 'dropped'; i -= 1) {
          if (records[i].kind === kind && records[i].reason === reason) {
            count += records.splice(i, 1)[0].count;
            break;
          }
        }
      }
      records.push({ at, kind, result, reason, count });
      if (records.length > MAX_RECORDS) records.shift();
    },
    /** 副本，最新的在前。 */
    list: () => records.map((item) => ({ ...item })).reverse(),
  };
}
