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

/** Bot 事项的八种提醒。event 供接收端判断，除创建外与会话的同类通知相同。 */
const ITEMS = new Map([
  ['created', { status: '创建事项', type: 'info', icon: '🆕', event: 'created', detail: '请回到 Orca 查看事项' }],
  ['done', { status: '事项已完成', type: 'success', icon: '✅', event: 'completed', detail: '请回到 Orca 查看事项' }],
  ['canceled', { status: '事项已取消', type: 'warning', icon: '⏹️', event: 'cancelled', detail: '请回到 Orca 查看事项' }],
  ['choice', { status: '等待选择', type: 'warning', icon: '❓', event: 'attention', detail: '请回到 Orca 继续' }],
  ['reply', { status: '等待回复', type: 'warning', icon: '💬', event: 'attention', detail: '请回到 Orca 继续' }],
  ['assigned', { status: '转交给我', type: 'warning', icon: '📥', event: 'attention', detail: '请回到 Orca 继续' }],
  ['snooze', { status: '暂缓已到期', type: 'warning', icon: '⏰', event: 'attention', detail: '请回到 Orca 继续' }],
  ['usage', { status: '用量限制暂停', type: 'warning', icon: '⏸️', event: 'attention', detail: '请回到 Orca 查看事项' }],
]);
/** 只有这两种事项显示提问，其余只有状态、编号和标题。 */
const ASKING = new Set(['choice', 'reply']);

const FALLBACK_WORKSPACE = '工作区';
const FALLBACK_BOT = 'Bot';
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

const isText = (value) => typeof value === 'string' && value.trim() !== '';
const oneLine = (text) => text.replace(/\s+/g, ' ').trim();
// 原文自带的编号；3.5 这类版本号和 e.g. 这类缩写不算。
const NUMBERED = /^(?:\d{1,2}[.)、](?!\d)|[A-Za-z][.)、](?![\dA-Za-z]))\s*/;

/** 排成一行并编号，各项都已自带编号时保持原样。 */
const listOf = (items) => (items.every((item) => NUMBERED.test(item)) ? items
  : items.map((item, index) => `${index + 1}. ${item}`)).join(' ');

const isAsk = (ask) => typeof ask?.question === 'string' && Array.isArray(ask.replies ?? [])
  && (ask.replies ?? []).every((reply) => isText(reply?.label));

/** 一个问题及其选项，各占一行；number 为 0 时不编号。 */
function askLines({ question, replies, multi }, number, language) {
  const labels = (replies ?? []).map(({ label, recommended }) => {
    const text = oneLine(label);
    return recommended === true && !/推荐|recommended/i.test(text) ? format('{0}（推荐）', language, text) : text;
  });
  const list = listOf(labels);
  const text = question.trim();
  return [
    number ? format('问题 {0}：{1}', language, number, text.replace(NUMBERED, '')) : text,
    list && multi === true ? format('可多选：{0}', language, list) : list,
  ];
}

/**
 * 把事项的问题和选项拼成待回答的问题，由 analyzePrompt 统一检查全文、清理和截断。
 * 有 decisions 时按问题分组，否则用 question 和 options。
 * 任何一项格式不符时返回 null，只显示状态，不展示残缺的选项。
 */
export function itemPrompt(detail, language = DEFAULT_LANGUAGE) {
  const { question, options, decisions, gist, partiallyAnswered, openAsk } = detail ?? {};
  const groups = decisions ?? [];
  const choices = options ?? [];
  const open = openAsk?.questions ?? [];
  if (![groups, choices, open].every(Array.isArray) || !open.every(isText)) return null;
  const asks = groups.length ? groups : [{ question, replies: choices.map((label) => ({ label })) }];
  if (!asks.every(isAsk)) return null;

  const older = open.map(oneLine).filter((text) => !asks.some((ask) => oneLine(ask.question) === text));
  const lines = [
    isText(gist) && !asks.some((ask) => ask.question.includes(gist.trim())) && gist.trim(),
    ...asks.flatMap((ask, index) => askLines(ask, asks.length > 1 ? index + 1 : 0, language)),
    older.length > 0 && format('之前仍未回答：{0}', language, listOf(older)),
  ].filter(Boolean);
  if (!lines.length) return null;
  if (partiallyAnswered === true) lines.unshift(format('已回答部分问题。', language));
  return { kind: 'question', text: lines.join('\n'), multiline: true };
}

const itemNumber = (value) => (Number.isSafeInteger(value) && value > 0 ? String(value) : '');

/**
 * language 只翻译插件生成的状态、说明和标签，名称、回复与 event、type、color 等字段不变。
 * item 为 Bot 事项的类别，此时 workspace 是 Bot 名称，session 是事项标题，number 是编号。
 */
export function variables({ workspace, kind, seconds, now, session, agent, code, replyText, prompt, item, number } = {},
  style = DEFAULT_STYLE, content = DEFAULT_CONTENT, language = DEFAULT_LANGUAGE) {
  const meta = item === undefined ? KINDS.get(kind) : ITEMS.get(item);
  if (!meta) throw new TypeError('不支持的通知类型');
  const name = safeWorkspace(workspace, item ? FALLBACK_BOT : format(FALLBACK_WORKSPACE, language));
  const time = beijingTime(now);
  const duration = Number.isFinite(seconds) && seconds >= 0 ? Math.floor(seconds) : null;
  const provider = typeof agent === 'string' && /^[a-z0-9][a-z0-9 ._-]{0,23}$/i.test(agent) && !/www\./i.test(agent)
    ? AGENTS.get(agent.toLowerCase()) ?? agent : '';
  const fields = kind === 'attention' ? analyzePrompt(item && !ASKING.has(item) ? null : prompt, content, language)
    : analyzeReply(item ? '' : replyText, content, kind, language);
  fields.topic = style.showTitle ? safeTitle(fields.topic) : '';
  // 保留原始事件与状态，颜色和图标只反映本次卡片的展示状态。
  let { icon, type } = meta;
  if (kind === 'success' && !item) {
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
  if (item) {
    const id = itemNumber(number);
    Object.assign(vars, {
      item, event: meta.event, detail: format(meta.detail, language), code: id || '----',
      replyStatus: fields.replyStatus && vars.status, // 显示事项自己的状态，不用「等待回答」
      session: [id ? format('事项 {0}', language, id) : format('事项', language), style.showTitle && safeTitle(session)]
        .filter(Boolean).join(' · '),
    });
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
