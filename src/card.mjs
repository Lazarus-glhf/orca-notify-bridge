import { renderPayload } from './template.mjs';

const KINDS = new Map([
  ['success', { status: '本轮正常结束', type: 'success' }],
  ['failure', { status: '本轮执行失败', type: 'failure' }],
  ['cancelled', { status: '本轮已取消', type: 'warning' }],
  ['neutral', { status: '本轮已结束，结果未确认', type: 'info' }],
  ['attention', { status: '需要你的处理', type: 'warning' }],
]);

const FALLBACK_WORKSPACE = '工作区';
const SAFE_WORKSPACE = /^[\p{Script=Han}A-Za-z0-9. -]{1,40}$/u;
const HAS_WORD = /[\p{Script=Han}A-Za-z0-9]/u;

const BEIJING_OFFSET_MS = 8 * 60 * 60 * 1000;

function safeWorkspace(value) {
  if (typeof value !== 'string' || !SAFE_WORKSPACE.test(value) || !HAS_WORD.test(value)) {
    return FALLBACK_WORKSPACE;
  }
  return value.trim();
}

function observation(seconds) {
  return Number.isFinite(seconds) && seconds >= 0
    ? `观察 ${Math.floor(seconds)} 秒`
    : '请回到 Orca 查看本轮记录';
}

function beijingTime(now) {
  const date = new Date(typeof now === 'number' ? now + BEIJING_OFFSET_MS : NaN);
  if (Number.isNaN(date.getTime())) {
    throw new TypeError('now 必须是有效的毫秒时间戳');
  }
  const pad = (n) => String(n).padStart(2, '0');
  return `${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())} ` +
    `${pad(date.getUTCHours())}:${pad(date.getUTCMinutes())}`;
}

const colors = { success: 'green', failure: 'red', warning: 'orange', info: 'blue' };

export function variables({ workspace, kind, seconds, now } = {}) {
  const meta = KINDS.get(kind);
  if (!meta) throw new TypeError('不支持的通知类型');
  const name = safeWorkspace(workspace);
  const time = beijingTime(now);
  const duration = Number.isFinite(seconds) && seconds >= 0 ? Math.floor(seconds) : null;
  return {
    title: `Orca · ${name} ${meta.status}`,
    body: `${observation(duration)}\n北京时间 ${time} · Notify`,
    type: meta.type, workspace: name, time, duration,
    event: kind === 'success' ? 'completed' : kind,
    color: colors[meta.type],
  };
}

export function renderCard(input, options = { preset: 'apprise' }) {
  return renderPayload(options, variables(input));
}
