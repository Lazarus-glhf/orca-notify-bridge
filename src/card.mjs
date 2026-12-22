import { DEFAULT_CONTENT, analyzeReply } from './content.mjs';
import { DEFAULT_STYLE, renderStyle } from './style.mjs';
import { renderPayload } from './template.mjs';

const KINDS = new Map([
  ['success', { status: '正常结束', type: 'success', icon: '✅' }],
  ['failure', { status: '执行失败', type: 'failure', icon: '❌' }],
  ['cancelled', { status: '已取消', type: 'warning', icon: '⏹️' }],
  ['neutral', { status: '结果未确认', type: 'info', icon: 'ℹ️' }],
  ['attention', { status: '需要处理', type: 'warning', icon: '⚠️' }],
]);

const FALLBACK_WORKSPACE = '工作区';
const SAFE_WORKSPACE = /^[\p{Script=Han}A-Za-z0-9._ -]{1,40}$/u;
const HAS_WORD = /[\p{Script=Han}A-Za-z0-9]/u;

const BEIJING_OFFSET_MS = 8 * 60 * 60 * 1000;

function safeWorkspace(value) {
  if (typeof value !== 'string' || !SAFE_WORKSPACE.test(value) || !HAS_WORD.test(value) || /www\./i.test(value)) {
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

// History titles may be derived from a prompt. Drop common sensitive patterns before truncating.
export function safeTitle(value) {
  if (typeof value !== 'string' || value.length > 1024) return '';
  const text = value.normalize('NFKC').trim();
  if (!text || !HAS_WORD.test(text) || /[\p{C}\p{Zl}\p{Zp}<>@`{}[\]*/\\&]|www\.|[a-z0-9_-]{28,}|(?:password|token|secret|bearer|api[ _-]?key|密码|密钥|验证码|口令)/iu.test(text)) return '';
  const chars = [...text.replace(/\s+/g, ' ')];
  return chars.length > 24 ? chars.slice(0, 23).join('') + '…' : chars.join('');
}

const AGENTS = new Map(Object.entries({
  claude: 'Claude', codex: 'Codex', gemini: 'Gemini', opencode: 'OpenCode',
  hermes: 'Hermes', cursor: 'Cursor', copilot: 'Copilot', kimi: 'Kimi',
}));

export function variables({ workspace, kind, seconds, now, session, agent, code, replyText } = {},
  style = DEFAULT_STYLE, content = DEFAULT_CONTENT) {
  const meta = KINDS.get(kind);
  if (!meta) throw new TypeError('不支持的通知类型');
  const name = safeWorkspace(workspace);
  const time = beijingTime(now);
  const duration = Number.isFinite(seconds) && seconds >= 0 ? Math.floor(seconds) : null;
  const provider = typeof agent === 'string' && /^[a-z0-9][a-z0-9 ._-]{0,23}$/i.test(agent) && !/www\./i.test(agent)
    ? AGENTS.get(agent.toLowerCase()) ?? agent : '';
  const fields = analyzeReply(replyText, content, kind);
  fields.topic = style.showTitle ? safeTitle(fields.topic) : '';
  // 保留原始事件与状态，颜色和图标只反映本次卡片的展示状态。
  let { icon, type } = meta;
  if (kind === 'success') {
    if (fields.replyStatus === '待你确认') [icon, type] = ['❓', 'warning'];
    else if (fields.replyStatus === '已回复') [icon, type] = ['💬', 'info'];
    else if (!fields.replyStatus && style.preset !== 'custom') [icon, type] = ['ℹ️', 'info'];
  }
  const vars = {
    ...meta, ...fields, icon, type, workspace: name, time, duration,
    session: (style.showTitle && safeTitle(session)) || provider || name,
    code: typeof code === 'string' && /^[A-F0-9]{4}$/.test(code) ? code : '----',
    agent: provider || 'Orca',
    detail: kind === 'attention' ? '请回到 Orca 继续' : observation(duration),
    event: kind === 'success' ? 'completed' : kind,
    color: colors[type],
  };
  return { ...vars, ...renderStyle(style, vars, content) };
}

export function renderCard(input, options = { preset: 'apprise' }, style = DEFAULT_STYLE, content = DEFAULT_CONTENT) {
  try {
    return renderPayload(options, variables(input, style, content));
  } catch (error) {
    // 超长输出等渲染失败时只尝试无正文模板，尚未发出网络请求。
    if (!input?.replyText) throw error;
    return renderPayload(options, variables({ ...input, replyText: '' }, style, content));
  }
}
