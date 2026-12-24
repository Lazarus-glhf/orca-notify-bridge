const MODES = ['orca', 'system', 'always', 'never'];
const MAX_MINUTES = 120;
const MINUTE_MS = 60_000;

/** 操作时刻由采样时间减空闲时长得出；只容许时钟换算的小误差，与采样间隔无关。 */
export const TOLERANCE_MS = 100;
/** 采样约每秒一次，超过此时长即视为陈旧。 */
export const MAX_SAMPLE_AGE_MS = 3000;
/** 事件后一直无人操作时，最迟在阈值时长内满足条件；再留出检测短暂中断的余量。 */
export const GRACE_MS = 30_000;

export const DEFAULT_POLICY = Object.freeze({
  mode: 'orca', orcaMinutes: 3, systemMinutes: 3, waitForIdle: true,
});

const isMinutes = (value) => Number.isInteger(value) && value >= 1 && value <= MAX_MINUTES;

/** 旧版策略没有 waitForIdle，沿用原来的等待行为。 */
export function requirePolicy(input) {
  const { mode, orcaMinutes, systemMinutes, waitForIdle = DEFAULT_POLICY.waitForIdle } = input ?? {};
  if (!MODES.includes(mode)) throw new Error('推送策略无效');
  if (!isMinutes(orcaMinutes) || !isMinutes(systemMinutes)) {
    throw new Error(`等待时长须为 1 至 ${MAX_MINUTES} 的整数分钟`);
  }
  if (typeof waitForIdle !== 'boolean') throw new Error('到时补发设置无效');
  return { mode, orcaMinutes, systemMinutes, waitForIdle };
}

/** 从未保存过则用默认值；策略本身损坏时抛错，由调用方决定如何安全降级。 */
export function restorePolicy(stored) {
  if (stored == null) return { ...DEFAULT_POLICY };
  const minutes = (key) => (isMinutes(stored[key]) ? stored[key] : DEFAULT_POLICY[key]);
  return requirePolicy({
    mode: stored.mode, orcaMinutes: minutes('orcaMinutes'), systemMinutes: minutes('systemMinutes'),
    waitForIdle: stored.waitForIdle,
  });
}

/** 需要连续无操作的毫秒数；不检测的策略返回 null。 */
export function idleLimit({ mode, orcaMinutes, systemMinutes }) {
  if (mode === 'orca') return orcaMinutes * MINUTE_MS;
  if (mode === 'system') return systemMinutes * MINUTE_MS;
  return null;
}

/** 状态栏文字与说明。 */
export function describePolicy({ mode, orcaMinutes, systemMinutes, waitForIdle = true }) {
  const timing = waitForIdle ? '后发送' : '时才发送，未满不补发';
  switch (mode) {
    case 'orca':
      return { text: `Orca ${orcaMinutes} 分钟`, hint: `Orca 内无操作满 ${orcaMinutes} 分钟${timing}` };
    case 'system':
      return { text: `系统 ${systemMinutes} 分钟`, hint: `整台电脑无操作满 ${systemMinutes} 分钟${timing}` };
    case 'always':
      return { text: '始终发送', hint: '不检测操作，直接发送' };
    default:
      return { text: '从不发送', hint: '当前策略不发送任何通知' };
  }
}

const isFresh = (sample, now) => Math.abs(now - sample.at) <= MAX_SAMPLE_AGE_MS;

/** 无效或陈旧的采样一律视为不可用，返回 null。 */
export function parseSample(input, now) {
  const { idleMs, at } = input ?? {};
  if (!Number.isFinite(idleMs) || idleMs < 0 || !Number.isFinite(at)) return null;
  const sample = { idleMs, at };
  return isFresh(sample, now) ? sample : null;
}

/** 采样是否表明 time 之后有过操作。 */
export function activeSince(sample, time) {
  return sample.at - sample.idleMs > time + TOLERANCE_MS;
}

/** 是否可以发送 time 时产生的事件；只认事件之后的新鲜采样。 */
export function isIdle(sample, time, limit, now) {
  return sample !== null && sample.at > time && isFresh(sample, now)
    && sample.idleMs >= limit && !activeSince(sample, time);
}
