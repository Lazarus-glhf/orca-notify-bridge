import { REPLY_FIELDS } from './reply-fields.mjs';
import { SERVICE_PRESETS, renderService } from './services.mjs';

const MAX_TEMPLATE_BYTES = 16 * 1024;
const MAX_RESULT_BYTES = 28 * 1024;
const MAX_DEPTH = 16;

const STRING_VARS = ['title', 'body', 'type', 'workspace', 'event', 'time',
  'session', 'code', 'agent', 'status', 'detail', 'icon'];
const VAR_NAMES = new Set([...STRING_VARS, ...REPLY_FIELDS, 'duration', 'color', 'device', 'localTime']);
const COLORS = new Set(['green', 'red', 'orange', 'blue']);
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

export const EXAMPLE_TEMPLATE = String.raw`{
  "title": "{{title}}",
  "body": "{{body}}",
  "type": "{{type}}",
  "tag": "mobile",
  "format": "markdown"
}`;

/** 旧配置没有保存过路由标签，继续使用原来固定的值。 */
export const DEFAULT_TAG = 'mobile';
const MAX_TAG = 100;
const TAG = /^(?=.*[\p{L}\p{N}])[\p{L}\p{N} ,._-]+$/u;

// 错误文案固定,不拼接任何输入,也不附带 cause。
function fail(message) {
  throw new Error(message);
}

/** 校验 Apprise 路由标签，返回去掉首尾空格的文字；空字符串表示不发送 tag。 */
export function normalizeTag(value) {
  const tag = typeof value === 'string' ? value.replace(/^ +| +$/g, '') : null;
  if (tag === null || [...tag].length > MAX_TAG || (tag && !TAG.test(tag))) {
    fail(`路由标签限 ${MAX_TAG} 字，仅支持文字、数字、空格、逗号、点、短横线和下划线`);
  }
  return tag;
}

function checkVars(input) {
  if (input === null || typeof input !== 'object') fail('变量无效');
  const vars = new Map();
  for (const name of VAR_NAMES) {
    vars.set(name, Object.hasOwn(input, name) ? input[name] : undefined);
  }
  for (const name of STRING_VARS) {
    if (typeof vars.get(name) !== 'string') fail('变量无效');
  }
  for (const name of [...REPLY_FIELDS, 'device', 'localTime']) {
    if (!Object.hasOwn(input, name)) vars.set(name, '');
    if (typeof vars.get(name) !== 'string') fail('变量无效');
  }
  const duration = vars.get('duration');
  if (duration !== null && !(Number.isSafeInteger(duration) && duration >= 0)) fail('变量无效');
  if (!COLORS.has(vars.get('color'))) fail('变量无效');
  return vars;
}

function nextSignificant(text, index) {
  while (index < text.length && ' \t\r\n'.includes(text[index])) index += 1;
  return text[index];
}

// 单次从左到右扫描:替换值只写入输出,不会被再次扫描。
function substitute(template, vars) {
  const variable = /\{\{(replyStatus|localTime|[a-z]+)\}\}/y;
  const unicodeEscape = /\\u[0-9a-fA-F]{4}/y;
  let output = '';
  let insertedBytes = 0;
  let depth = 0;
  let inString = false;
  let stringHasVar = false;
  let previous = '';
  let i = 0;

  const insert = (text) => {
    // 提前限流,避免重复变量造成内存放大。
    insertedBytes += Buffer.byteLength(text);
    if (insertedBytes > MAX_RESULT_BYTES) fail('结果过长');
    output += text;
  };

  while (i < template.length) {
    const char = template[i];

    if (template.startsWith('{{', i)) {
      variable.lastIndex = i;
      const match = variable.exec(template);
      if (!match) fail('变量格式错误');
      if (!VAR_NAMES.has(match[1])) fail('未知变量');
      const value = vars.get(match[1]);
      i = variable.lastIndex;
      if (inString) {
        stringHasVar = true;
        insert(JSON.stringify(value === null ? '' : String(value)).slice(1, -1));
      } else {
        const next = nextSignificant(template, i);
        if (![':', '[', ','].includes(previous) || ![',', '}', ']'].includes(next)) {
          fail('变量位置错误');
        }
        insert(JSON.stringify(value));
        previous = 'v';
      }
      continue;
    }

    if (inString) {
      if (template.startsWith('}}', i)) fail('变量格式错误');
      if (char === '\\') {
        // \u 必须自身完整,否则变量值可能被拼进转义序列。
        let length = 2;
        if (template[i + 1] === 'u') {
          unicodeEscape.lastIndex = i;
          if (!unicodeEscape.test(template)) fail('模板不是有效 JSON');
          length = 6;
        }
        output += template.slice(i, i + length);
        i += length;
        continue;
      }
      if (char === '"') {
        inString = false;
        previous = '"';
        if (stringHasVar && nextSignificant(template, i + 1) === ':') fail('键名不能使用变量');
      }
    } else if (char === '"') {
      inString = true;
      stringHasVar = false;
    } else {
      if (char === '{' || char === '[') {
        depth += 1;
        if (depth > MAX_DEPTH) fail('模板嵌套过深');
      } else if (char === '}' || char === ']') {
        depth -= 1;
      }
      if (!' \t\r\n'.includes(char)) previous = char;
    }
    output += char;
    i += 1;
  }
  return output;
}

// 解析后检查,\u 转义写法的危险键也能识别。深度已由扫描限制。
function checkTree(value) {
  if (typeof value === 'number' && !Number.isFinite(value)) fail('数值超出范围');
  if (value === null || typeof value !== 'object') return;
  for (const key of Object.keys(value)) {
    if (FORBIDDEN_KEYS.has(key)) fail('模板包含禁用键名');
    checkTree(value[key]);
  }
}

function renderCustom(template, vars) {
  if (typeof template !== 'string') fail('模板必须是文本');
  if (Buffer.byteLength(template) > MAX_TEMPLATE_BYTES) fail('模板过长');
  const text = substitute(template, vars);
  let result;
  try {
    result = JSON.parse(text);
  } catch {
    fail('模板不是有效 JSON');
  }
  if (result === null || typeof result !== 'object' || Array.isArray(result)) {
    fail('模板必须是 JSON 对象');
  }
  checkTree(result);
  return result;
}

function renderApprise(vars, input = DEFAULT_TAG) {
  const tag = normalizeTag(input);
  return {
    title: vars.get('title'),
    body: vars.get('body'),
    type: vars.get('type'),
    ...(tag && { tag }),
    format: 'markdown',
  };
}

function renderFeishu(vars) {
  return {
    msg_type: 'interactive',
    card: {
      config: { wide_screen_mode: true },
      header: {
        template: vars.get('color'),
        title: { tag: 'plain_text', content: vars.get('title') },
      },
      elements: [{ tag: 'div', text: { tag: 'lark_md', content: vars.get('body') } }],
    },
  };
}

export function renderPayload(options, vars) {
  const { preset, template, tag } = options ?? {};
  const values = checkVars(vars);
  let result;
  if (preset === 'apprise') result = renderApprise(values, tag);
  else if (preset === 'feishu') result = renderFeishu(values);
  else if (preset === 'custom') result = renderCustom(template, values);
  else if (SERVICE_PRESETS.includes(preset)) result = renderService(preset, values.get('title'), values.get('body'));
  else fail('未知预设');
  if (Buffer.byteLength(JSON.stringify(result)) > MAX_RESULT_BYTES) fail('结果过长');
  return result;
}
