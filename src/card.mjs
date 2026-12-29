import { DEFAULT_CONTENT, analyzePrompt, analyzeReply, isSafe } from './content.mjs';
import { DEFAULT_LANGUAGE, format } from './i18n.mjs';
import { REPLY_FIELDS } from './reply-fields.mjs';
import { DEFAULT_STYLE, renderMessage } from './style.mjs';
import { renderPayload } from './template.mjs';

const KINDS = new Map([
  ['success', { status: '正常结束', type: 'success', icon: '✅' }],
  ['failure', { status: '执行失败', type: 'failure', icon: '❌' }],
  ['cancelled', { status: '已取消', type: 'warning', icon: '⏹️' }],
  ['neutral', { status: '结果未确认', type: 'info', icon: 'ℹ️' }],
  ['attention', { status: '需要处理', type: 'warning', icon: '⚠️' }],
]);

const FALLBACK_WORKSPACE = '工作区';
const MAX_NAME_INPUT = 1024;
const MAX_WORKSPACE = 40;
const MAX_SESSION = 24;
const SAFE_WORKSPACE = /^[\p{Script=Han}A-Za-z0-9._ \-()（）[\]【】&＆#＃+＋:：,，、。!！?？'‘’“”「」《》·—–]+$/u;
const HAS_WORD = /[\p{Script=Han}A-Za-z0-9]/u;

const BEIJING_OFFSET_MS = 8 * 60 * 60 * 1000;

// 与用户模板相邻时可能拼成链接、实体或标题的符号，换成外观相近的全角写法。
const WIDE = { '[': '【', ']': '】', '(': '（', ')': '）', '&': '＆', ':': '：', '#': '＃' };

/** 检查完整名称并换掉易组成标记的符号；含标记、链接或凭据时返回空字符串。 */
function safeName(text) {
  if (!HAS_WORD.test(text) || /\]\(|&(?:#x?[0-9a-f]+|[a-z][a-z0-9]*);|www\./i.test(text)) return '';
  const name = text.replace(/[[\]()&]|^[:#]/g, (symbol) => WIDE[symbol]);
  return isSafe(name) ? name : '';
}

function clipName(text, max) {
  const chars = [...text];
  return chars.length > max ? `${chars.slice(0, max - 1).join('').trimEnd()}…` : text;
}

function safeWorkspace(value, fallback) {
  // 没有分隔的超长字母数字串更像标识符，不像名称。
  if (typeof value !== 'string' || value.length > MAX_NAME_INPUT || !SAFE_WORKSPACE.test(value)
    || /[A-Za-z0-9]{41}/.test(value)) return fallback;
  return clipName(safeName(value.trim()), MAX_WORKSPACE) || fallback;
}

function observation(seconds, language) {
  return Number.isFinite(seconds) && seconds >= 0
    ? format('观察 {0} 秒', language, Math.floor(seconds))
    : format('请回到 Orca 查看本轮记录', language);
}

const pad = (n) => String(n).padStart(2, '0');

/** 电脑本地时间，附事件当时的 UTC 偏移，收件人在其他时区或跨夏令时也不会误读。 */
function localTime(now) {
  const date = new Date(now);
  const offset = -date.getTimezoneOffset();
  const minutes = Math.abs(offset) % 60;
  const zone = `UTC${offset < 0 ? '-' : '+'}${Math.floor(Math.abs(offset) / 60)}${minutes ? `:${pad(minutes)}` : ''}`;
  return `${pad(date.getMonth() + 1)}-${pad(date.getDate())} ` +
    `${pad(date.getHours())}:${pad(date.getMinutes())} ${zone}`;
}

function beijingTime(now) {
  const date = new Date(typeof now === 'number' ? now + BEIJING_OFFSET_MS : NaN);
  if (Number.isNaN(date.getTime())) {
    throw new TypeError('now 必须是有效的毫秒时间戳');
  }
  return `${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())} ` +
    `${pad(date.getUTCHours())}:${pad(date.getUTCMinutes())}`;
}

const colors = { success: 'green', failure: 'red', warning: 'orange', info: 'blue' };

// 只放行 CI/CD、3/5 这类写法，其余斜杠都可能是路径。
const PLAIN_SLASH = /(?<![\w./~-])(?:[A-Z]{1,5}\/[A-Z]{1,5}|\d{1,4}\/\d{1,4})(?![\w./-])/g;

// History titles may be derived from a prompt. Drop common sensitive patterns before truncating.
export function safeTitle(value) {
  if (typeof value !== 'string' || value.length > MAX_NAME_INPUT) return '';
  const text = value.normalize('NFKC').trim();
  if (/[\p{C}\p{Zl}\p{Zp}<>@`{}*\\]|[a-z0-9_-]{28,}|(?:password|token|secret|bearer|api[ _-]?key|密码|密钥|验证码|口令)/iu.test(text)
    || text.replace(PLAIN_SLASH, '').includes('/')) return '';
  return clipName(safeName(text.replace(/\s+/g, ' ')), MAX_SESSION);
}

const AGENTS = new Map(Object.entries({
  claude: 'Claude', codex: 'Codex', gemini: 'Gemini', opencode: 'OpenCode',
  hermes: 'Hermes', cursor: 'Cursor', copilot: 'Copilot', kimi: 'Kimi',
}));

/** language 只翻译插件生成的状态、说明和标签，名称、回复与 event、type、color 等字段不变。 */
export function variables({ workspace, kind, seconds, now, session, agent, code, replyText, prompt, itemNumber } = {},
  style = DEFAULT_STYLE, content = DEFAULT_CONTENT, language = DEFAULT_LANGUAGE) {
  const meta = KINDS.get(kind);
  if (!meta) throw new TypeError('不支持的通知类型');
  const name = safeWorkspace(workspace, format(FALLBACK_WORKSPACE, language));
  const time = beijingTime(now);
  const duration = Number.isFinite(seconds) && seconds >= 0 ? Math.floor(seconds) : null;
  const provider = typeof agent === 'string' && /^[a-z0-9][a-z0-9 ._-]{0,23}$/i.test(agent) && !/www\./i.test(agent)
    ? AGENTS.get(agent.toLowerCase()) ?? agent : '';
  const fields = kind === 'attention' ? analyzePrompt(prompt, content, language)
    : analyzeReply(replyText, content, kind, language);
  fields.topic = style.showTitle ? safeTitle(fields.topic) : '';
  // 保留原始事件与状态，颜色和图标只反映本次卡片的展示状态。
  let { icon, type } = meta;
  if (kind === 'success') {
    if (fields.replyStatus === '待你确认') [icon, type] = ['❓', 'warning'];
    else if (fields.replyStatus === '已回复') [icon, type] = ['💬', 'info'];
    else if (!fields.replyStatus && style.preset !== 'custom') [icon, type] = ['ℹ️', 'info'];
  }
  const vars = {
    ...meta, ...fields, status: format(meta.status, language), replyStatus: format(fields.replyStatus, language),
    icon, type, workspace: name, time, localTime: localTime(now), duration,
    session: (style.showTitle && safeTitle(session)) || provider || name,
    code: typeof code === 'string' && /^[A-F0-9]{4}$/.test(code) ? code : '----',
    agent: provider || 'Orca',
    detail: kind === 'attention' ? format('请回到 Orca 继续', language) : observation(duration, language),
    event: kind === 'success' ? 'completed' : kind,
    color: colors[type],
  };
  if (Number.isSafeInteger(itemNumber) && itemNumber > 0) {
    const label = format('事项 #{0}', language, itemNumber);
    const title = style.showTitle && safeTitle(session);
    vars.session = title ? label + ' ' + title : label;
    vars.status = format(kind === 'attention' ? '等我处理' : '已完成', language);
    vars.replyStatus = vars.status;
    vars.detail = format('在 Orca Bot 中查看事项 #{0}', language, itemNumber);
    if (kind === 'success') Object.assign(vars, { icon: '✅', type: 'success', color: colors.success });
  }
  return { ...vars, ...renderMessage(style, vars, content, language) };
}

export const SIMULATED_MARK = '【模拟测试】';
// 供人阅读的变量。event、type、color 等可能被服务用来判断，device 是真实设置，均保持原样。
const READABLE = ['title', 'body', 'workspace', 'session', 'agent', 'status', 'detail', ...REPLY_FIELDS];

/** 只改变量的值，不改请求体结构，自定义模板用到任一文字变量即可看出是模拟数据。 */
function markSimulated(vars, language) {
  const mark = format(SIMULATED_MARK, language);
  return { ...vars, ...Object.fromEntries(READABLE.filter((name) => vars[name])
    .map((name) => [name, mark + vars[name]])) };
}

/** simulated 为 true 时，在文字变量前加上模拟标记，仅用于手动发送的测试通知。 */
export function renderCard(input, options = { preset: 'apprise' }, style = DEFAULT_STYLE,
  content = DEFAULT_CONTENT, simulated = false, language = DEFAULT_LANGUAGE) {
  const render = (value) => {
    const vars = variables(value, style, content, language);
    return renderPayload(options, simulated ? markSimulated(vars, language) : vars);
  };
  try {
    return render(input);
  } catch (error) {
    // 超长输出等渲染失败时只尝试无正文模板，尚未发出网络请求。
    if (!input?.replyText && !input?.prompt) throw error;
    return render({ ...input, replyText: '', prompt: null });
  }
}
