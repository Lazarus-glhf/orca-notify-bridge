// 从助手回复中提取可放进通知的纯文本。只做本地规则处理，不联网、不记录、不保存。
// 原则：拿不准就返回空字段，由外层回退到不含回复内容的通知。

import { format } from './i18n.mjs';

const MODES = ['rules', 'excerpt'];
const MIN_CHARS = 50;
const MAX_CHARS = 1000;
const MAX_INPUT = 20_000;
const MAX_TOPIC = 24;
const MAX_QUESTION_PARTS = 6;

export const DEFAULT_CONTENT = Object.freeze({
  enabled: false,
  mode: 'rules',
  maxChars: 300,
  prioritizeQuestion: true,
  detectStatus: true,
  showSummary: true,
  showWorkspace: true,
  showAgent: true,
  showCode: true,
  showDuration: false,
  showTime: true,
  timeZone: 'beijing',
});
// 只影响内置样式。模板变量 time 始终为北京时间，localTime 始终为电脑本地时间。
const TIME_ZONES = ['beijing', 'local'];
const CONTENT_KEYS = Object.keys(DEFAULT_CONTENT);
// 旧版设置没有 timeZone，沿用北京时间；其余字段仍须完整。
const REQUIRED_KEYS = CONTENT_KEYS.filter((key) => key !== 'timeZone');
const SWITCH_KEYS = CONTENT_KEYS.filter((key) => typeof DEFAULT_CONTENT[key] === 'boolean');

// 错误文案固定，不拼接任何输入，也不附带 cause。
function fail(message) {
  throw new Error(message);
}

/** 除旧版没有的 timeZone 外，字段必须完整且没有多余项。 */
export function normalizeContent(input) {
  let copy;
  try {
    const keys = Reflect.ownKeys(input);
    if (REQUIRED_KEYS.every((key) => keys.includes(key)) && keys.every((key) => CONTENT_KEYS.includes(key))) {
      copy = Object.fromEntries(CONTENT_KEYS.map((key) => (
        [key, keys.includes(key) ? input[key] : DEFAULT_CONTENT[key]])));
    }
  } catch {
    // 统一在下方报错，不透出原始异常。
  }
  if (!copy) fail('通知内容格式无效');
  if (!MODES.includes(copy.mode)) fail('内容提取方式无效');
  if (!Number.isInteger(copy.maxChars) || copy.maxChars < MIN_CHARS || copy.maxChars > MAX_CHARS) {
    fail(`内容长度须为 ${MIN_CHARS} 至 ${MAX_CHARS} 的整数`);
  }
  if (!SWITCH_KEYS.every((key) => typeof copy[key] === 'boolean')) fail('内容开关无效');
  if (!TIME_ZONES.includes(copy.timeZone)) fail('消息时间设置无效');
  return copy;
}

// ---- 敏感信息 ----
// 只需判断是否出现，因此用定长或有上限的量词，避免长文本反复回溯。

const SECRETS = [
  /-----BEGIN /i,
  /eyJ[\w-]{8}/, // JWT
  /(?<![a-z0-9])(?:sk|pk|rk)[-_][\w-]{12}/i,
  /gh[pousr]_[a-z0-9]{16}|github_pat_|glpat-|xox[a-z]-|npm_[a-z0-9]{20}|(?<![a-z0-9])hf_[a-z0-9]{16}/i,
  /(?:AKIA|ASIA|LTAI|AKID)[A-Za-z0-9]{12}|AIza[\w-]{20}|ya29\.|(?<![A-Za-z0-9])SG\.[\w-]{16}/,
  /(?:authorization|x-api-key|cookie)["'\s]{0,4}[:=]/i,
  /\b(?:bearer|basic)\s+[\w+/.~=-]{6}/i,
  /(?:passw(?:or)?d|passphrase|pwd|secret|token|credential|(?:api|access|private|auth)[_\s-]?key|密码|口令|密钥|秘钥|令牌|凭据|凭证|私钥|验证码|授权码)[\w-]{0,20}["'\s]{0,8}(?:[:=]|是(?!否)|为|is\b|(?=[\w!@#$%^&.+/-]{0,40}\d)[\w!@#$%^&.+/-]{6})/i,
  /:\/\/[^\s/@]{1,256}@/, // 网址中的账号
  /[\w.+-]@[a-z0-9-]{1,63}(?:\.[a-z0-9-]{1,63}){0,4}\.[a-z]{2}/i, // 邮箱
  /(?:身份证|银行卡|手机|电话|住址)号?码?\s{0,4}(?:[:=]|是(?!否)|为)/,
  /(?<![\w.])(?!127\.0\.0\.1|0\.0\.0\.0)(?:\d{1,3}\.){3}\d{1,3}(?![\w.])/, // IPv4
];
// 只看数字排列的规则，可能误中 UUID 内部的数字段。
const NUMBERS = [
  /(?<!\w)(?:\+?86[- ]?)?1[3-9]\d[- ]?\d{4}[- ]?\d{4}(?!\w)/, // 手机号
  /(?<!\w)\d{17}[\dx](?!\w)/i, // 身份证号
  /(?<!\w)\d{4}(?:[ -]?\d{4}){3}(?:[ -]?\d{1,3})?(?!\w)/, // 银行卡号
];
const LONG_TOKEN = /[A-Za-z0-9+_=-]{32,}/g;

const UUID = '[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}';
const EMBEDDED_UUID = new RegExp(UUID, 'i');
const HEX_RUN = /[0-9a-f]{32}/i;

function looksRandom(token) {
  if (EMBEDDED_UUID.test(token)) return true;
  if (!/\d/.test(token)) return false;
  if (/^[0-9a-f-]+$/i.test(token) || HEX_RUN.test(token)) return true;
  return /[a-z]/.test(token) && /[A-Z]/.test(token) && token.replace(/\D/g, '').length >= 3;
}

/** 不要求含数字的十六进制长串，也识别用连字符分组的写法。 */
const isHexToken = (token) => HEX_RUN.test(token)
  || (/^[a-f-]+$/i.test(token) && token.replaceAll('-', '').length >= 32);

/** 归一化全角字符，并给出去掉 Markdown 符号的版本，这些符号可用来拆开密钥。 */
function foldings(text) {
  const folded = text.normalize('NFKC');
  return [folded, folded.replace(/[\\*`]/g, '')];
}

const matchesAny = (text, patterns) => foldings(text)
  .some((value) => patterns.some((pattern) => pattern.test(value)));

const hasToken = (text, check) => foldings(text)
  .some((value) => (value.match(LONG_TOKEN) ?? []).some(check));

const hasSecret = (text) => matchesAny(text, SECRETS) || matchesAny(text, NUMBERS) || hasToken(text, looksRandom);

// ---- 开发 ID ----
// 只认独立的 UUID，以及紧跟在提交、校验值标签后且长度正确的十六进制串。
// 路径、网址、赋值和更长标识中的 ID 不在此列，仍按未知长串处理。

const ID_START = String.raw`(?<![\w./\\=+@%~$&?#-])`;
const ID_END = String.raw`(?![\w/\\=+@%-]|\.\w)`;
const LABEL_GAP = String.raw`(?:\s?(?:id|hash|sha(?:-?\d{1,3})?|号|值|哈希|记录)){0,2}`
  + String.raw`[\s"'*（(` + '`' + String.raw`]{0,4}(?:[:：=]|是|为)?[\s"'*（(` + '`]{0,4}';
const labelled = (label, lengths) => `(?=[0-9a-f]{32})(?<=(?:${label})${LABEL_GAP})`
  + `(?:${lengths.map((length) => `[0-9a-f]{${length}}`).join('|')})${ID_END}`;
const DEV_ID = new RegExp([
  `${ID_START}${UUID}${ID_END}`,
  labelled('(?<![a-z0-9_-])(?:commit|revision|rev)|提交|修订', [64, 40]),
  labelled('(?<![a-z0-9_-])(?:sha-?(?:1|224|256|384|512)|md5|checksum|digest)|校验(?:值|和|码)',
    [128, 96, 64, 56, 40, 32]),
].join('|'), 'gi');
const HIDDEN_ID = '【已隐藏】';

// 附近出现这些词时，看似普通的 ID 也可能是凭据。
const CREDENTIAL_WORD = /passw(?:or)?d|passphrase|pwd|secret|token|credential|bearer|authorization|cookie|signature|hmac|(?:api|access|private|auth)[_\s-]?key|\b(?:keys?|otp)\b|密码|口令|密钥|秘钥|密匙|令牌|凭据|凭证|私钥|公钥|签名|验证码|授权码|激活码/i;
// ID 内部的数字段像卡号时，附近又提到卡或账户，就不再当作开发 ID。
const ACCOUNT_WORD = /银行|信用卡|储蓄卡|借记卡|卡号|账[号户]|\b(?:card|cvv|iban|account)\b/i;
const CONTEXT_BEFORE = 80;
const CONTEXT_AFTER = 40;

/** 去掉控制字符并隐藏开发 ID；含凭据、未知长串或过长时返回 null。须在清理和截断之前调用。 */
function sanitize(text, language) {
  if (typeof text !== 'string' || text.length > MAX_INPUT) return null;
  const source = text
    .replace(/\r\n?|[\u2028\u2029]/g, '\n')
    .replace(/(?![\n\t])[\p{Cc}\p{Cf}\p{Cs}]/gu, '');
  // 先用未改动的全文检查凭据，隐藏 ID 不能让凭据失去上下文。
  if (matchesAny(source, SECRETS)) return null;
  const mark = format(HIDDEN_ID, language);
  let suspicious = false;
  const hidden = source.replace(DEV_ID, (id, offset) => {
    const context = source.slice(Math.max(0, offset - CONTEXT_BEFORE), offset + id.length + CONTEXT_AFTER);
    suspicious ||= matchesAny(context, [CREDENTIAL_WORD])
      || (matchesAny(id, NUMBERS) && matchesAny(context, [ACCOUNT_WORD]));
    return mark;
  });
  // 卡号等数字规则在隐藏完整 ID 之后检查，ID 以外的数字仍全部参与。
  return suspicious || matchesAny(hidden, NUMBERS) || hasToken(hidden, looksRandom) || hasToken(hidden, isHexToken)
    ? null : hidden;
}

// 与 style.mjs 的成品检查保持一致，并多查一层变量和代码标记。
const MARKUP = /<\s*[a-z/!?]|&(?:#x?[0-9a-f]+|[a-z][a-z0-9]*);|\]\(|\]:|[{}`]/i;
const MENTION = /@\s*_?(?:所有人|全体成员|(?:all|everyone|here|channel)(?![a-z0-9]))/i;
const LINK = /:\/\/|\bwww\.|\b(?:javascript|vbscript|mailto):/i;

export function isSafe(text) {
  const folded = text.normalize('NFKC');
  return !MARKUP.test(text) && !MENTION.test(folded) && !LINK.test(folded) && !hasSecret(text);
}

// 名称检查沿用 isSafe；回复和问题还不允许出现不含数字的十六进制长串。
const isSafeContent = (text) => isSafe(text) && !hasToken(text, isHexToken);

// ---- 结构化问题的检查 ----
// 问题可能夹带命令或工具输入。清理会去掉标记、留下片段，因此须在清理前对全文判断，
// 命中任何一条就整条放弃。规则宁可误拒，误拒时只是显示原来的基础提醒。

const COMMAND_NAMES = 'git|npm|npx|pnpm|yarn|bun|deno|pip3?|pipx|uv|cargo|docker|podman|kubectl|helm|terraform|curl|wget'
  + '|ssh|grep|rg|tar|unzip|powershell|pwsh|bash|zsh|sh|python3?|ruby|perl|php|javac|gcc|clang|cmake|msbuild|dotnet|mvn'
  + '|gradle|apt|apt-get|brew|choco|winget|systemctl|psql|mysql|adb|gh|svn|ffmpeg|openssl|echo|eval';
const SUBCOMMANDS = 'add|commit|push|pull|fetch|clone|clean|reset|checkout|switch|restore|merge|rebase|stash|tag|init'
  + '|publish|install|uninstall|update|upgrade|remove|run|exec|build|test|start|stop|restart|deploy|apply|delete|login|ci';
const OPERATIONAL = [
  /[`{}<>|$\\=@]|&&|~{3}|&#?\w{1,31};|%\w{1,64}%/, // 代码、变量、赋值、标记
  /\]\(|\]:|\bwww\.|\b(?:mailto|javascript|vbscript|data|file):\S/i, // 链接
  /^(?: {4}|\t)[^\S\n]*(?![-*+\s]|\d{1,3}[.)])\S/m, // 缩进代码块
  /[\p{L}\p{N}_-]\.(?!x\b)(?:[a-z][a-z0-9]*|7z)/iu, // 文件名、域名
  /(?<![\w.])\.[a-z]/i, // .env 等
  /\b(?:Dockerfile|Makefile|Jenkinsfile)\b/i,
  /\blocalhost\b|\b[a-z]{2,}:\d{2,5}\b|(?<![\w.])(?:\d{1,3}\.){3}\d{1,3}(?![\w.])/, // 主机
  /(?<![\w-])--?[a-z]/i, // 命令选项
  /[a-z0-9]_[a-z0-9]/i, // 代码标识符
  /\w\((?!e?s\))[\x21-\x7e]/, // 调用
  /(?:命令|指令|脚本|参数)[\s:"'“‘「『(]{0,6}[a-z]/i,
  /\b(?:command|cmd|args?|arguments?|input|script|params?|parameters?|pattern)\s?:/i,
  // “执行 A 方案”中的单个大写字母是选项，不是命令。
  /(?:执行|运行|调用|键入|输入|跑|敲)(?:一下|一次|下|以下|这个|该|此)?[\s:"'“‘「『(]{0,6}(?![A-Z](?![\w-]))[A-Za-z]/,
  /\b(?:run|execute|invoke|launch)\s+(?!(?:the|an?|this|that|these|those|it|them|all|any|both|more|another|again|your|our|my|its|full|unit|integration|regression|tests?|now|first|next|in|on|with|for|and|or|after|before|once|twice)\b)["'“‘]?[a-z]/i,
  /(?<![\w-])(?:rm|rmdir|mkdir|mv|cp|ls|cd|chmod|chown|sudo|sed|awk|scp|pkill|killall|taskkill)(?![\w-])|\bkill\s+\d/,
  new RegExp(`(?<![\\w-])(?:${COMMAND_NAMES})(?![\\w-])\\s+`
    + `(?!(?:for|to|and|or|as|in|on|with|be|is|instead|here|now|from|history|repo|repository|hooks?)\\b)["'“]?\\w`),
  new RegExp(`(?<![\\w-])(?:${COMMAND_NAMES}|go)\\s+(?:${SUBCOMMANDS})\\b`, 'i'),
  /\bmake\s+(?:clean|install|deploy|all|build|dist)\b/i,
  /\b(?:drop|truncate|alter|create)\s+(?:table|database|schema)\b|\bdelete\s+from\b|\binsert\s+into\b/i,
  /\b(?:Get|Set|Remove|New|Start|Stop|Invoke|Copy|Move|Out|Write|Add|Clear|Restart|Import|Export)-[A-Z]\w/,
  // 中文句子里连续的小写英文词，多为“ng serve”这类未列出的命令。
  /(?<=\p{Script=Han}[\s:"'“‘「『(]{0,3})[a-z][\w-]{0,40}\s+["'“]?[A-Za-z]/u,
];
const NATURAL_DOTS = /\b(?:e\.g|i\.e|a\.m|p\.m)\b/gi;
const NATURAL_SLASH = /(?<![\w./~-])(?:[A-Z]{1,5}\/[A-Z]{1,5}|\d{1,4}(?:\/\d{1,4}){1,2}|and\/or|[Yy]es\/[Nn]o)(?![\w/-]|\.\w)|是\/否|和\/或/g;

function hasOperation(text) {
  return foldings(text).some((value) => {
    const plain = value.replace(NATURAL_DOTS, ' ').replace(NATURAL_SLASH, ' ');
    return plain.includes('/') || OPERATIONAL.some((pattern) => pattern.test(plain));
  });
}

// ---- 清理 ----

const FENCE = /^\s*(?:(?:[-*+]|\d{1,3}[.)])\s+)?(`{3,}|~{3,})/;
const BULLET = /^\s*[-*+]\s+/;

/** 去掉围栏和缩进代码块；围栏没有闭合时，其后内容全部丢弃。 */
function dropCode(text) {
  const kept = [];
  let fence = '';
  let blank = true;
  let indented = false;
  for (const line of text.split('\n')) {
    if (fence) {
      const mark = line.trim();
      if (mark.length >= fence.length && mark === fence[0].repeat(mark.length)) fence = '';
      continue;
    }
    const open = FENCE.exec(line);
    if (open) {
      fence = open[1];
      kept.push('');
      blank = true;
      indented = false;
      continue;
    }
    if (!line.trim()) {
      kept.push('');
      blank = true;
      continue;
    }
    indented = /^(?: {4}|\t)/.test(line) && (blank || indented) && !/^\s*(?:[-*+]|\d{1,3}[.)])\s/.test(line);
    blank = false;
    if (!indented) kept.push(line);
  }
  return kept.join('\n');
}

const FILE_NAME = /^[\w+-][\w.+-]*\.[a-z][a-z0-9]{0,7}(?::\d+){0,2}$/i;
// 用户目录和盘符路径可能含中文目录名，整段处理。
const PRIVATE_PATH = /(?:(?<![a-z])[a-z]:(?=[\\/])|(?<![\w~])~(?=[\\/])|(?=[\\/]{1,2}(?:home|users)[\\/]))[^\s，。；：、！？（）()<>"'`|*,;“”「」]+/gi;
const ASCII_TOKEN = /[\w.~@%+:#\\/=-]+/g;

/** 只保留文件名，去掉目录；用户目录本身的名字不保留。 */
function cleanPrivatePath(path) {
  const parts = path.split(/[\\/]+/).filter((part) => part && !/^(?:[a-z]:|~)$/i.test(part));
  const last = parts.at(-1) ?? '';
  const depth = /^(?:home|users)$/i.test(parts[0] ?? '') ? 3 : 1;
  return parts.length >= depth && FILE_NAME.test(last) ? last : ' ';
}

function cleanPath(token) {
  if (!/[\\/]/.test(token)) return token;
  const parts = token.split(/[\\/]+/).filter(Boolean);
  if (!parts.length) return token;
  const last = parts.at(-1).replace(/[.:]$/, '');
  if (FILE_NAME.test(last)) return last;
  if (/^(?:[\\/]|[.~]{1,2}[\\/])/.test(token)) return ' ';
  // 保留 3/5、2026/12/22、CI/CD 这类普通写法。
  if (/^[\d/.:%]+$/.test(token) || (parts.length <= 2 && !/[\\/]$/.test(token))) return token;
  return ' ';
}

function cleanInline(line) {
  return line
    // 行内代码只保留标识符和简单命令。
    .replace(/(`{1,2})([^`]{1,200})\1/g, (_, mark, code) => (/^[\w.:#/\\ -]{1,60}$/.test(code) ? code : ' '))
    .replace(/\{\{[^{}]{0,200}\}\}|\$\{[^{}]{0,200}\}|\{%[^{}]{0,200}%\}|<%[^<>]{0,200}%>/g, ' ')
    .replace(/!\[[^[\]]{0,200}\]\([^()]{0,1000}\)|\[\^[^[\]]{1,40}\]/g, ' ')
    .replace(/\[([^[\]]{0,200})\]\([^()]{0,1000}\)/g, '$1')
    .replace(/(?:\b[a-z][a-z0-9+.-]{1,20}:\/\/|\bwww\.|\b(?:javascript|vbscript|mailto):|\bdata:[a-z]{1,20}\/)[^\s<>"'，。；！？、）」”]*/gi, ' ')
    .replace(/<[/!?]?[a-z][^<>]{0,500}>/gi, ' ')
    .replace(/&(?:#x?[0-9a-f]{1,8}|[a-z][a-z0-9]{1,31});/gi, ' ')
    .replace(/[@＠]\s{0,3}_?(?:所有人|全体成员|(?:all|everyone|here|channel)(?![a-z0-9]))/gi, ' ')
    .replace(/(?<!\w)[@＠][\p{L}\p{N}_./-]{1,64}/gu, ' ')
    .replace(PRIVATE_PATH, cleanPrivatePath)
    .replace(ASCII_TOKEN, cleanPath)
    .replace(/~~|(?<!\w)__|__(?!\w)|[`\\{}]/g, '')
    .replace(/(?<!\d ?)\*|\*(?! ?\d)/g, '')
    .replace(/\](?=[(:])/g, '] ')
    .replace(/\s+/g, ' ')
    .replace(/ (?=[，。；：、！？）])/g, '')
    .trim();
}

// 中文标点后直接断句；英文标点后须有空格，避免拆开版本号和文件名。
const SENTENCE_END = /(?<=[。！？][”"’」』）)]{0,3})(?![。！？”"’」』）)])|(?<=[^\d\s][.!?])\s+(?=[\p{Lu}\p{Script=Han}])|(?<=[?!])(?=\p{Script=Han})/u;
const CONCLUSION_LABEL = /^(?:最终|审查|我的)?(?:结论|总结|结果|小结|summary|conclusion|result)s?[：:]?$/i;

/** 按空行分段，每段是句子数组。不安全的句子直接丢弃。 */
function parseBlocks(prose) {
  const source = prose
    .replace(/<!--[\s\S]*?(?:-->|$)/g, ' ')
    .replace(/<(script|style)\b[\s\S]*?(?:<\/\1>|$)/gi, ' ');
  const blocks = [];
  let block = [];
  let quoted = false;
  let conclusive = false;
  const flush = () => {
    if (block.length) blocks.push(block);
    block = [];
    quoted = false;
  };
  for (const raw of source.split('\n')) {
    if (!raw.trim()) {
      flush();
      continue;
    }
    // 引用后紧接的行仍属于引用。
    if (/^\s*(?:[-*+]\s+)?>/.test(raw)) quoted = true;
    if (quoted || /^\s*\|/.test(raw) || /^\s*\[[^\]]{1,200}\]:/.test(raw)
      || /^\s*(?:[-*_=]\s*){3,}$/.test(raw)) continue;
    const heading = /^\s{0,3}#{1,6}\s/.test(raw);
    const line = cleanInline(raw
      .replace(/^\s{0,3}#{1,6}\s+/, '')
      .replace(BULLET, '')
      .replace(/^\s*\[[ x]\]\s+/i, ''));
    for (const part of line.split(SENTENCE_END)) {
      const text = part.trim();
      if (!/[\p{L}\p{N}]/u.test(text) || !isSafeContent(text)) continue;
      const lead = heading || /[：:]$/.test(text);
      block.push({ text, heading, lead, conclusive: conclusive && !lead });
      conclusive = lead && CONCLUSION_LABEL.test(text);
    }
  }
  flush();
  return blocks;
}

// ---- 文本拼接 ----

const lengthOf = (text) => [...text].length;

function clip(text, max) {
  const chars = [...text];
  return chars.length <= max ? text : `${chars.slice(0, max - 1).join('').trimEnd()}…`;
}

function join(left, right) {
  if (!left) return right;
  return '，。；：、！？”」）'.includes(left.at(-1)) ? left + right : `${left} ${right}`;
}

const joinAll = (sentences) => sentences.reduce((text, item) => join(text, item.text), '');

const unquote = (text) => text.replace(/“[^“”]{0,500}”|「[^「」]{0,500}」|『[^『』]{0,500}』|"[^"]{0,500}"/g, ' ');

// ---- 问题 ----
// 这里只识别助手在回复里的提问，与 Orca 的原生权限审批无关，不改变事件类型。

const DECIDE = '(?:确认|决定|选择|拍板|定夺|批准|同意|授权|告诉我|告知|回复|答复|提供)';
const NEGATED = new RegExp(
  `(?:不(?:再)?(?:需要|需|用|必|要求)|无需|无须|毋须|没有(?:什么|任何|其他)?(?:需要|要|待)?)`
  + `(?:你|您|用户)?(?:们)?(?:再|来|做|进行|额外|另行|任何|手动){0,2}(?:${DECIDE}|操作)`
  + `|\\bno (?:confirmation|action|decision|input)\\b|\\b(?:don't|do not) need (?:you|your)\\b`, 'i');
const RHETORICAL = /难道|何必|何尝|岂不|岂能|谁不|不是吗|不就|何乐而不为|怎么可能|(?:你|您)(?:知道|猜|想想|可能会问|也许会问|或许会问)|who (?:knows|cares)|isn't it/i;
const WHY = /为什么|为何|\bwhy\b/i;
const GREETING = /还有(?:什么|其他|其它|别的|啥)|有(?:什么|啥).{0,10}(?:帮|可以)|帮.{0,3}(?:什么|啥)|需要帮[忙助]吗|(?:你|您)(?:好吗|怎么样)|随时(?:告诉|联系|找|问)|有(?:任何|其他)?(?:问题|疑问).{0,6}(?:请|随时|告诉|联系)|anything else|(?:can|may) i help|help you with|feel free/i;
const STRONG_ASK = new RegExp(
  `(?:需要|还需|需|等待|等|待|想请|请|麻烦|由)(?:你|您)(?:们)?(?:来|再|先|帮忙|最终|尽快|进一步|手动|明确|亲自){0,2}${DECIDE}`
  + '(?!的(?!是|内容|事项|问题)|时|框|弹窗|按钮|提示|逻辑|功能)'
  + `|(?:你|您)(?:确认|决定|批准|同意)(?:之后|后|了)?[，,]?我?(?:再|才)`
  + '|\\bplease (?:confirm|choose|decide)\\b|\\blet me know (?:whether|which)\\b', 'i');
const POLITE_ASK = /请(?:先|再)?(?:确认|决定|选择|告诉我|告知|指示).{0,80}(?:是否|哪|还是|会不会|要不要|方案|[?？])/;
const OFFER = /如(?:果)?(?:你|您)?(?:还)?(?:需要?|想|有|觉得)|(?:需要|想要?)的话.{0,10}告诉我|\bif you (?:want|need|like|have)\b/i;
const DIRECTED = /要不要|需不需要|是否(?:需要|继续|要|可以|同意|保留|采用|合并|提交|部署|删除|修改)|(?:需要|要|可以|能|希望|想)让?我.{0,60}(?:吗|[?？])|我(?:可以|能|要|该|应该|需要|是否|现在).{0,60}(?:吗|呢|还是|哪)|(?:你|您).{0,60}(?:哪|还是|是否|吗|怎么|什么|能否|可否)|(?:选|用|按)(?:哪|方案)|(?:继续|可以|行|好|同意)吗|\b(?:should|shall|may|can|could) (?:i|we)\b|\b(?:do|would|could|can) you\b|\bwhich\b.{0,80}\b(?:you|should)\b/i;
const BRANCH = /^(?:\d{1,2}[.)、]|[a-d][.)、：:]|方案|选项|如果|若|要是|否则|还是|或者|.{0,10}的话|if\b|otherwise\b|or\b)/i;
const SELF_ANSWER = /^(?!.{0,8}的话)(?:答案|因为|原因|其实|当然|显然|是的|不是[，。]|不会[，。]|会[，。]|可以[，。]|不需要|无需|不用|没有|暂无|无(?:[，。\s]|$)|我(?:已|选择了|决定|就))/;

function isAsk(text) {
  const plain = unquote(text);
  if (NEGATED.test(plain) || RHETORICAL.test(plain) || GREETING.test(plain)) return false;
  if (STRONG_ASK.test(plain)) return true;
  if (WHY.test(plain) || OFFER.test(plain)) return false;
  return POLITE_ASK.test(plain) || (/[?？]/.test(plain) && DIRECTED.test(plain));
}

/** 只看最后一段，返回问题及其简短分支；没有则返回空数组。 */
function findQuestion(blocks) {
  let last = blocks.length - 1;
  let tail = blocks[last];
  // 标题或以冒号结尾的引导语与下一段视为同一段。
  while (last > 0 && blocks[last - 1].at(-1).lead) last--;
  if (last < blocks.length - 1) tail = blocks.slice(last).flat();

  const start = tail.findIndex((item) => isAsk(item.text));
  if (start < 0) return [];
  const picked = [tail[start]];
  let open = tail[start].lead;
  let index = start + 1;
  for (; index < tail.length && picked.length < MAX_QUESTION_PARTS; index++) {
    const { text } = tail[index];
    if (SELF_ANSWER.test(text)) return [];
    if (!open && !BRANCH.test(text) && !isAsk(text)) break;
    picked.push(tail[index]);
    if (/[?？]/.test(text)) open = false;
  }
  return tail.slice(start + 1).some((item) => NEGATED.test(unquote(item.text))) ? [] : picked;
}

// ---- 状态 ----

const DONE = /(?:^|[\s，,。；;：:！!✅])(?:(?:所有|全部|本次|整个|这个|该)?(?:任务|工作|修改|改动|开发|实现|修复|功能|需求|重构|迁移|代码)?(?:均已|都已|现已|已经|已|全部)(?:全部|顺利|成功|按要求)?(?:完成|修复|实现|搞定)|(?:任务|工作)完成|[\p{L}\p{N}]{1,24}功能已完成)(?!的|后|时|之?前|状态|按钮|第|率|度|一)|\b(?:tasks?|work|implementation|changes) (?:is|are|has been|have been) (?:now )?(?:complete|completed|done|finished)\b/iu;
const NO_FAILURE = /(?<![\d.])[0零]\s?个?\s?(?:失败|错误|报错|fail(?:ed|ures?)?|errors?)|(?:没有|无)(?:失败|错误|报错)|\bno (?:errors|failures)\b/gi;
const UNFINISHED = /未|没|尚|仍|依然|依旧|还(?:需|要|差|剩|有|在)|待|部分|仅|初步|阶段|第.步|下一步|接下来|剩余|后续|失败|报错|错误|无法|不能|不了|中断|阻塞|跳过|风险|暂|可能|应该|建议|预计|计划|如果|假如|是否|吗|[?？]|即将|将会|正在|接近|基本|大致|差不多|几乎|除了|\d\s?%|\b(?:todo|wip|not|if|once|will|should|almost|partial(?:ly)?|pending|remaining|unable|cannot|skip(?:ped)?|untested|unverified|fail(?:s|ed|ure|ures|ing)?|errors?)\b|n't\b/i;

/** 任何未完成、未验证或不确定的迹象都会让结果退回「已回复」。 */
function isDone(sentences, prose) {
  if (UNFINISHED.test(prose.replace(NO_FAILURE, ' '))) return false;
  return sentences.some((item) => DONE.test(unquote(item.text)));
}

// ---- 结论、摘要与主题 ----

// 按优先级排列，同级取最后一句。
const CONCLUSIONS = [
  /结论(?:是|为|[：:])|\bin conclusion\b|\bconclusion:/i,
  /综上|总之|总的来说|总结(?:一下|来说|[：:])|\bin summary\b|\bsummary:/i,
  DONE,
  /^(?:所以|因此)|根因(?:是|为|[：:])|\broot cause\b/i,
];
const CONCLUSION_PREFIX = /^(?:所以|因此|综上|总之)?[，,]?\s?(?:我的|我们的)?(?:最终|审查)?结论(?:是|为)?[：:，,]\s?/;
const RISK = /(?<!低)风险|注意|警告|阻塞|失败|无法|尚未|未(?:验证|测试|编译|完成|运行|实测)|还没|没有(?:验证|测试|编译|运行|实测)|\b(?:warning|risk|failed|untested|unverified|not (?:yet|tested|verified))\b/i;
const VERIFIED = /测试|验证|编译|构建|实测|\b(?:tests?|build|lint|verified)\b/i;

function findConclusion(sentences) {
  const marked = sentences.findLast((item) => item.conclusive);
  if (marked) return marked;
  for (const pattern of CONCLUSIONS) {
    const found = sentences.findLast((item) => pattern.test(unquote(item.text)));
    if (found) return found;
  }
  return undefined;
}

function conclusionText(item) {
  return item ? item.text.replace(CONCLUSION_PREFIX, '') || item.text : '';
}

/** 结论在前，随后是风险和验证情况；都没有时依次摘录原文。 */
function summarize(sentences, conclusion, max) {
  // 已明确说明尚未验证时，优先保留该限制，避免再拼入无关的实现细节。
  const risk = conclusion && RISK.test(conclusion.text) ? undefined
    : sentences.find((item) => item !== conclusion && RISK.test(item.text));
  const verified = sentences.find((item) => (
    item !== conclusion && item !== risk && VERIFIED.test(item.text)));
  let parts = sentences;
  if (conclusion || risk || verified) {
    parts = [...new Set([conclusion ?? sentences[0], risk, verified])].filter(Boolean);
  }
  let summary = '';
  for (const item of parts) {
    const next = join(summary, item === conclusion ? conclusionText(item) : item.text);
    if (lengthOf(next) <= max) summary = next;
    else if (!summary) return clip(next, max);
    else if (parts === sentences) break;
  }
  return summary;
}

const TOPIC_LABEL = /^(?:主题|议题|任务|topic)\s?[：:]\s?([^，。；！？,;!?]{2,200})/i;
const GENERIC_HEADING = /结论|总结|小结|结果|概述|说明|修改|改动|变更|验证|测试|问题|风险|确认|下一步|建议|背景|原因|完成|summary|conclusion|result|change|test|note|next|overview|question/i;
const COMMON_NAMES = new Set([
  'JavaScript', 'TypeScript', 'GitHub', 'GitLab', 'PowerShell', 'OpenAI', 'ChatGPT', 'PostgreSQL', 'MySQL', 'NodeJS',
]);

// “运行 某命令 1”这类带参数的调用是操作步骤，不是主题；“2 个问题”中的数字不算参数。
const COMMAND_VERB = /(?:用|运行|执行|输入|打开|开启|关闭|\b(?:run|use|using|execute|type|enter))\s?(?:控制台)?(?:命令)?\s?[：:“"「]?\s?$/i;
const COMMAND_ARGUMENT = /^\s(?:-?\d+(?:\.\d+)?|on|off|true|false)(?!\w|\.\d|\s?(?:[个项条次种页版倍份]|处(?!理)))/i;

const isCommand = (text, start, end) => COMMAND_ARGUMENT.test(text.slice(end, end + 40))
  && COMMAND_VERB.test(text.slice(Math.max(0, start - 20), start));

/** 只取原文写明的主题、标题或技术标识。 */
function findTopic(sentences) {
  for (const { text } of sentences) {
    const label = TOPIC_LABEL.exec(text);
    if (label) return clip(label[1].trim(), MAX_TOPIC);
  }
  const heading = sentences.find((item) => (
    item.heading && !GENERIC_HEADING.test(item.text) && !/[?？]/.test(item.text)));
  if (heading) return clip(heading.text.replace(/[：:。]$/, ''), MAX_TOPIC);

  const counts = new Map();
  for (const { text } of sentences) {
    for (const { 0: name, index } of text.matchAll(/\b[A-Z][A-Za-z0-9]{3,63}\b/g)) {
      if (name.length <= MAX_TOPIC && /[a-z][A-Z]/.test(name) && !/\d{3}/.test(name)
        && !COMMON_NAMES.has(name) && !isCommand(text, index, index + name.length)) counts.set(name, (counts.get(name) ?? 0) + 1);
    }
  }
  let topic = '';
  for (const [name, count] of counts) {
    if (!topic || count >= counts.get(topic)) topic = name;
  }
  return topic;
}

// ---- 入口 ----

const emptyResult = () => ({
  reply: '', summary: '', question: '', conclusion: '', topic: '', replyStatus: '',
});

/** 读取和摘要两个开关都开启时返回设置，否则返回 null。 */
function activeOptions(content) {
  try {
    const options = normalizeContent(content);
    return options.enabled && options.showSummary ? options : null;
  } catch {
    return null;
  }
}

const PROMPT_STATUS = new Map([['question', '等待回答'], ['approval', '等待授权']]);
// 授权标题可能由 Agent 填写，直接写成命令或路径，因此只接受 Orca 的固定标题、
// 单个工具名，以及不含任何字母、数字和符号的中文问句。
const APPROVAL_TITLES = new Set([
  'Run a command?', 'Apply file changes?', 'Approve this action?', 'Allow this tool call?', 'Review proposed plan',
]);
const APPROVAL_TITLE = /^(?:Allow [A-Za-z][\w-]{0,63}\?|(?:是否)?(?:允许|批准|授权|同意)[\p{Script=Han}，、]{1,60}[？?])$/u;

/**
 * 整理待回答的问题或授权标题；类型不符、内容缺失或不安全时，所有字段都是空字符串。
 * prompt.multiline 为 true 时另外返回 lines，供内置样式分行显示；question 等字段始终为单行。
 */
export function analyzePrompt(prompt, content, language) {
  const options = activeOptions(content);
  const status = PROMPT_STATUS.get(prompt?.kind);
  const source = options && status ? sanitize(prompt.text, language) : null;
  if (source === null) return emptyResult();

  let text = source.trim();
  let layout = '';
  if (prompt.kind === 'question') {
    if (hasOperation(source)) return emptyResult();
    const clean = (value) => joinAll(parseBlocks(value).flat());
    const prose = dropCode(source);
    text = clean(prose);
    if (prompt.multiline) layout = clip(prose.split('\n').map(clean).filter(Boolean).join('\n'), options.maxChars);
  } else if (!APPROVAL_TITLES.has(text) && !APPROVAL_TITLE.test(text)) return emptyResult();
  text = clip(text, options.maxChars);
  if (!text || !isSafeContent(text) || !isSafeContent(layout)) return emptyResult();
  return {
    ...emptyResult(), reply: text, question: text, replyStatus: options.detectStatus ? status : '',
    ...(layout && { lines: layout.split('\n') }),
  };
}

/**
 * 提取失败、内容缺失或不安全时，所有字段都是空字符串。
 * language 只决定隐藏 ID 的标记文字；replyStatus 始终是中文代码，由 card.mjs 翻译。
 */
export function analyzeReply(text, content, kind, language) {
  const options = activeOptions(content);
  if (!options || kind !== 'success') return emptyResult();
  // 先检查全文，再清理和截断，避免只截掉密钥的一部分。
  const source = sanitize(text, language);
  if (source === null) return emptyResult();

  const prose = dropCode(source);
  const blocks = parseBlocks(prose);
  if (!blocks.length) return emptyResult();

  const { maxChars, mode, prioritizeQuestion, detectStatus } = options;
  const all = blocks.flat();
  const asked = findQuestion(blocks);
  const statements = all.filter((item) => !item.lead && !asked.includes(item));
  const conclusion = findConclusion(statements);

  const reply = clip(joinAll(all), maxChars);
  let summary = reply;
  if (mode === 'rules') {
    const usable = prioritizeQuestion ? statements : all.filter((item) => !item.lead);
    summary = summarize(usable, conclusion, maxChars);
  }
  let replyStatus = '';
  if (detectStatus) {
    if (asked.length) replyStatus = '待你确认';
    else replyStatus = isDone(statements, prose) ? '已完成' : '已回复';
  }

  const result = {
    reply,
    summary,
    question: prioritizeQuestion ? clip(joinAll(asked), maxChars) : '',
    conclusion: clip(conclusionText(conclusion), maxChars),
    topic: findTopic(all),
    replyStatus,
  };
  // 拼接后再查一次，防止清理后的片段重新组成禁用内容。
  return Object.values(result).every(isSafeContent) ? result : emptyResult();
}
