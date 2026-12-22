const MAX_TITLE = 120;
const MAX_BODY = 1000;
const MAX_VALUE = 200;
const MAX_TITLE_OUTPUT = 300;
const MAX_BODY_OUTPUT = 4000;
const SIGNATURE = '· Notify';

const STYLE_KEYS = ['preset', 'title', 'body', 'showTitle'];
const STRING_VARS = [
  'workspace', 'agent', 'session', 'code', 'status', 'icon',
  'detail', 'time', 'event', 'type', 'color',
];
const VAR_NAMES = new Set([...STRING_VARS, 'duration']);

const template = (title, ...lines) => Object.freeze({ title, body: lines.join('\n') });

// 末尾的「· Notify」由 renderStyle 统一补上。
export const STYLES = Object.freeze({
  status: template(
    '{{icon}} {{status}}｜{{session}} · {{code}}',
    '{{workspace}} · {{agent}}',
    '{{detail}}',
    '北京时间 {{time}}',
  ),
  session: template(
    '{{session}} #{{code}} · {{status}}',
    '{{workspace}} · {{agent}} · {{detail}}',
    '北京时间 {{time}}',
  ),
  compact: template(
    '{{workspace}} / {{session}} / {{code}} {{icon}} {{status}}',
    '{{detail}} · 北京时间 {{time}}',
  ),
  detail: template(
    '[{{status}}] {{workspace}} · {{code}}',
    '会话：{{session}}',
    'Agent：{{agent}}',
    '{{detail}}',
    '北京时间 {{time}}',
  ),
});

export const DEFAULT_STYLE = Object.freeze({
  preset: 'status',
  title: STYLES.status.title,
  body: STYLES.status.body,
  showTitle: true,
});

// 控制、格式、行段分隔字符和孤立代理项。零宽连字用于组合 emoji，单独放行。
const CONTROL = /(?!\u200d)[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/u;
const MARKUP = /<\s*[a-z/!?]|&(?:#x?[0-9a-f]+|[a-z][a-z0-9]*);|\]\(|\]:/i;
const MENTION = /@\s*_?(?:所有人|全体成员|(?:all|everyone|here|channel)(?![a-z0-9]))/i;
const LINK = /:\/\/|\bwww\.|\b(?:javascript|vbscript|mailto):/i;

// 错误文案固定，不拼接任何输入，也不附带 cause。
function fail(message) {
  throw new Error(message);
}

// 按码点计数，一个普通 emoji 算一个字符。
function tooLong(text, max) {
  return text.length > max * 2 || (text.length > max && [...text].length > max);
}

function checkUnsafe(text) {
  const raw = text.replaceAll('\u200d', '');
  // 全角变体只对提及和网址归一化，否则「]（」这类中文标点会被误判。
  const folded = raw.normalize('NFKC');
  if (MARKUP.test(raw) || MENTION.test(folded) || LINK.test(folded)) {
    fail('包含禁用的提及、标签或链接');
  }
}

// 单次从左到右替换，变量值不会被再次扫描。
function substitute(source, valueOf) {
  return source.replace(/\{\{([a-z]+)\}\}|[{}]/g, (_, name) => {
    if (name === undefined) fail('变量格式错误');
    if (!VAR_NAMES.has(name)) fail('未知变量');
    return valueOf(name);
  });
}

function checkTemplate(text) {
  // 用占位内容试填，提前发现 <{{agent}}> 这类必然无法发送的写法。
  checkUnsafe(substitute(text, () => 'x'));
  checkUnsafe(substitute(text, () => ' '));
}

export function normalizeStyle(input) {
  let copy;
  try {
    const keys = Reflect.ownKeys(input);
    if (keys.length === STYLE_KEYS.length && STYLE_KEYS.every((key) => keys.includes(key))) {
      copy = Object.fromEntries(STYLE_KEYS.map((key) => [key, input[key]]));
    }
  } catch {
    // 统一在下方报错，不透出原始异常。
  }
  if (!copy) fail('样式格式无效');

  const { preset, title, body, showTitle } = copy;
  if (typeof preset !== 'string' || (preset !== 'custom' && !Object.hasOwn(STYLES, preset))) {
    fail('未知样式');
  }
  if (typeof showTitle !== 'boolean') fail('会话名开关无效');

  if (typeof title !== 'string') fail('标题必须是文本');
  if (tooLong(title, MAX_TITLE)) fail('标题过长');
  if (!title.trim()) fail('标题不能为空');
  if (/[\r\n\u2028\u2029]/.test(title)) fail('标题只能有一行');
  if (CONTROL.test(title)) fail('标题包含禁用字符');

  if (typeof body !== 'string') fail('正文必须是文本');
  if (tooLong(body, MAX_BODY)) fail('正文过长');
  if (!body.trim()) fail('正文不能为空');
  if (CONTROL.test(body.replaceAll('\n', ''))) fail('正文包含禁用字符');

  checkTemplate(title);
  checkTemplate(body);
  return { preset, title, body, showTitle };
}

function readVars(input) {
  const values = new Map();
  try {
    for (const name of VAR_NAMES) {
      if (Object.hasOwn(input, name)) values.set(name, input[name]);
    }
  } catch {
    fail('变量无效');
  }
  for (const name of STRING_VARS) {
    const value = values.get(name);
    if (typeof value !== 'string' || tooLong(value, MAX_VALUE) || CONTROL.test(value)) {
      fail('变量无效');
    }
  }
  const duration = values.get('duration');
  if (duration !== null && !(Number.isSafeInteger(duration) && duration >= 0)) fail('变量无效');
  values.set('duration', duration === null ? '' : String(duration));
  return values;
}

function sign(body) {
  let text = body.trimEnd();
  if (!text.endsWith(SIGNATURE)) return text ? `${text} ${SIGNATURE}` : SIGNATURE;
  for (;;) {
    const head = text.slice(0, -SIGNATURE.length).trimEnd();
    if (!head.endsWith(SIGNATURE)) return text;
    text = head;
  }
}

/** showTitle 不影响渲染，vars.session 由调用方按开关降级。 */
export function renderStyle(style, vars) {
  const normalized = normalizeStyle(style);
  const source = normalized.preset === 'custom' ? normalized : STYLES[normalized.preset];
  const values = readVars(vars);
  const valueOf = (name) => values.get(name);

  const title = substitute(source.title, valueOf).trim();
  const body = sign(substitute(source.body, valueOf));
  if (!title) fail('标题不能为空');
  if (tooLong(title, MAX_TITLE_OUTPUT) || tooLong(body, MAX_BODY_OUTPUT)) fail('通知内容过长');
  // 对成品再查一次，防止模板与变量拼出禁用内容。
  checkUnsafe(title);
  checkUnsafe(body);
  return { title, body };
}
