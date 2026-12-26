import { readReceipt, receiptProtocol } from './receipt.mjs';
import { SERVICE_PRESETS, checkServiceUrl } from './services.mjs';
import { normalizeTag } from './template.mjs';

export const TIMEOUT_MS = 35_000;

/** 可确认为暂时性的连接错误。重定向、证书等其他错误不在其中，不会被自动重试。 */
const TRANSIENT_ERRORS = new Set([
  'ECONNREFUSED', 'ECONNRESET', 'ETIMEDOUT', 'EPIPE', 'ENETUNREACH', 'EHOSTUNREACH', 'EAI_AGAIN',
  'UND_ERR_CONNECT_TIMEOUT', 'UND_ERR_HEADERS_TIMEOUT', 'UND_ERR_SOCKET',
]);

const PRESETS = ['apprise', 'feishu', 'custom', ...SERVICE_PRESETS];
const MAX_URL_BYTES = 4096;
const MAX_HEADERS_BYTES = 8192;

// 由运行时或本模块决定的头，以及会污染普通对象原型的名称。
const FORBIDDEN_HEADERS = new Set([
  'host', 'content-type', 'content-length', 'content-encoding', 'transfer-encoding',
  'connection', 'keep-alive', 'te', 'trailer', 'upgrade', 'expect', 'http2-settings',
  '__proto__', 'constructor', 'prototype',
]);

function parseUrl(input) {
  const invalid = () => new Error('服务地址无效，请填写规范的完整 HTTPS 地址');
  if (typeof input !== 'string' || Buffer.byteLength(input) > MAX_URL_BYTES
    || /[\p{Cc}\\#]/u.test(input) || !URL.canParse(input)) throw invalid();

  const url = new URL(input);
  // 除可省略根路径的斜杠外，必须与规范形式逐字相同，不替用户猜测或改写。
  const expected = input.replace(/^(https:\/\/[^/?]+)(?=\?|$)/, '$1/');
  if (url.protocol !== 'https:' || url.username || url.password
    || url.href !== expected || Buffer.byteLength(url.href) > MAX_URL_BYTES) throw invalid();
  return url.href;
}

function parseHeaders(input) {
  const invalid = () => new Error('请求头格式无效，请填写值均为字符串的 JSON 对象');
  if (typeof input !== 'string') throw invalid();
  // JSON 文本总是长于对应的请求头，限制文本即可限制两者。
  if (Buffer.byteLength(input) > MAX_HEADERS_BYTES) throw new Error('请求头过长');

  let parsed;
  try {
    parsed = JSON.parse(input);
  } catch {
    throw invalid(); // 原始错误会引用输入内容
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) throw invalid();

  const headers = new Map();
  for (const [key, value] of Object.entries(parsed)) {
    const name = key.toLowerCase();
    if (!/^[!#$%&'*+.^_`|~0-9a-z-]+$/.test(name)) throw new Error('请求头名称无效');
    if (FORBIDDEN_HEADERS.has(name) || name.startsWith('proxy-')) {
      throw new Error('请求头包含禁止设置的名称');
    }
    if (typeof value !== 'string') throw invalid();
    if (!/^[\x20-\x7e]*$/.test(value)) throw new Error('请求头的值无效');
    if (headers.has(name)) throw new Error('请求头名称重复');
    headers.set(name, value);
  }

  // JSON.parse 会静默合并同名键；扁平对象的字符串数量应恰为键的两倍。
  const strings = input.match(/"(?:[^"\\]|\\.)*"/g) ?? [];
  if (strings.length !== headers.size * 2) throw new Error('请求头名称重复');
  return Object.fromEntries(headers);
}

/**
 * 校验用户输入，返回 {preset, template, url, headers}；错误只含固定文字。
 * url、headers 为 undefined 时视为未提供。显式提供 url 会丢弃旧请求头，
 * 避免把凭据带到新地址。模板的渲染与校验由调用方负责。
 * 仅 apprise 可带 tag：未提供时沿用旧值，从未设置过则不返回该字段，空字符串表示不发送。
 */
export function normalizeTarget(input, previous = null) {
  const preset = input?.preset;
  if (!PRESETS.includes(preset)) throw new Error('通知格式无效');

  const template = preset === 'custom' ? input.template : '';
  if (typeof template !== 'string') throw new Error('模板格式无效');

  const inherit = input.url === undefined;
  if (inherit && (previous?.preset !== preset || previous.url === undefined)) {
    throw new Error('请填写服务地址');
  }
  const url = checkServiceUrl(preset, parseUrl(inherit ? previous.url : input.url));

  let headers = {};
  if (input.headers !== undefined) {
    headers = parseHeaders(input.headers);
  } else if (inherit) {
    // 旧值来自存储，同样重新校验。
    headers = parseHeaders(JSON.stringify(previous.headers ?? {}));
  }

  const tag = preset !== 'apprise' ? undefined
    : input.tag !== undefined ? input.tag
      : previous?.preset === preset ? previous.tag : undefined;

  return { preset, template, url, headers, ...(tag !== undefined && { tag: normalizeTag(tag) }) };
}

/**
 * 将已渲染的 card 序列化为 JSON 并发送一次，不重试，从不 reject。
 * target 为 normalizeTarget 的返回值。返回 {ok, message}；2xx 表示服务已接收。
 * message 只含固定文字与 HTTP 状态码，不含底层错误、响应内容、地址或凭据。
 * 已知协议的 2xx 另按 receipt.mjs 解读，结果可带固定的 code；可确认的暂时连接错误带 transient。
 * 提供 idempotencyKey 时写入 Idempotency-Key 请求头，覆盖用户填写的同名头。
 */
export async function sendCard(card, target, {
  fetch = globalThis.fetch,
  signal,
  timeoutMs = TIMEOUT_MS,
  idempotencyKey = '',
} = {}) {
  if (signal?.aborted) return { ok: false, message: '已取消' };

  const controller = new AbortController();
  let timedOut = false;
  const cancel = () => controller.abort();
  signal?.addEventListener('abort', cancel, { once: true });
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);

  try {
    const response = await fetch(target.url, {
      method: 'POST',
      headers: {
        accept: 'application/json',
        ...target.headers,
        ...(idempotencyKey && { 'idempotency-key': idempotencyKey }),
        'content-type': 'application/json',
      },
      body: JSON.stringify(card),
      redirect: 'error',
      signal: controller.signal,
    });
    const protocol = response.ok ? receiptProtocol(target.url) : null;
    if (protocol) {
      const receipt = await readReceipt(response, protocol, { signal: controller.signal });
      return signal?.aborted ? { ok: false, message: '已取消' } : receipt;
    }
    // 不需要响应内容，尽快释放连接。
    response.body?.cancel().catch(() => {});

    if (response.ok) return { ok: true, message: '服务已接收' };
    if (response.status === 401 || response.status === 403) {
      return { ok: false, message: `认证失败（HTTP ${response.status}）` };
    }
    return { ok: false, message: `服务返回 HTTP ${response.status}` };
  } catch (error) {
    if (timedOut) return { ok: false, message: '请求超时' };
    if (signal?.aborted) return { ok: false, message: '已取消' };
    const transient = TRANSIENT_ERRORS.has(error?.cause?.code);
    return { ok: false, message: '网络请求失败', ...(transient && { transient }) };
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', cancel);
  }
}
