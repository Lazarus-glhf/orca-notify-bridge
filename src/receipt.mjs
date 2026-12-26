// 识别“HTTP 成功但业务失败”的已知协议。只读取整数返回码，服务原文不返回也不记录。

export const RECEIPT_MAX_BYTES = 16 * 1024;
export const RECEIPT_TIMEOUT_MS = 5000;

const ACCEPTED = '服务已接收';

/** 固定错误码及文字，文字统一以“业务失败”开头。 */
const FAILURES = Object.freeze({
  business: '业务失败：服务拒绝了消息',
  'business-target': '业务失败：机器人地址无效',
  'business-security': '业务失败：未通过机器人安全设置',
  'business-rate': '业务失败：发送过于频繁',
});

/** 仅按官方机器人地址识别。中转或自建服务即使使用相同格式，仍只看 HTTP 状态。 */
const PROTOCOLS = [
  {
    hosts: ['open.feishu.cn', 'open.larksuite.com'],
    path: /^\/open-apis\/bot\/v2\/hook\/[^/]+\/?$/,
    fields: ['code', 'StatusCode'],
    reasons: {
      19001: 'business-target', 19021: 'business-security', 19022: 'business-security',
      19024: 'business-security', 11232: 'business-rate',
    },
  },
  {
    hosts: ['qyapi.weixin.qq.com'],
    path: /^\/cgi-bin\/webhook\/send\/?$/,
    fields: ['errcode'],
    reasons: { 93000: 'business-target', 45009: 'business-rate' },
  },
];

/** 地址对应的已知协议，未知时返回 null。 */
export function receiptProtocol(address) {
  if (!URL.canParse(address)) return null;
  const { protocol, host, pathname } = new URL(address);
  if (protocol !== 'https:') return null;
  return PROTOCOLS.find(({ hosts, path }) => hosts.includes(host) && path.test(pathname)) ?? null;
}

/** 限长限时读取，超限、超时、取消或出错都返回 null。 */
async function readText(body, signal, maxBytes, timeoutMs) {
  if (!body || signal?.aborted) return null;
  let reader;
  let stop;
  const stopped = new Promise((resolve) => { stop = () => resolve(null); });
  const timer = setTimeout(stop, timeoutMs);
  signal?.addEventListener('abort', stop, { once: true });
  try {
    reader = body.getReader();
    const chunks = [];
    let size = 0;
    for (;;) {
      const part = await Promise.race([reader.read(), stopped]);
      if (!part) return null;
      if (part.done) return Buffer.concat(chunks).toString('utf8');
      size += part.value.byteLength;
      if (!(size <= maxBytes)) return null;
      chunks.push(part.value);
    }
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', stop);
    reader?.cancel().catch(() => {});
  }
}

/** 按协议解读返回码。任一字段非零即失败，没有可用的整数时视为未确认。 */
function readCode(text, { fields, reasons }) {
  let value;
  try {
    value = JSON.parse(text);
  } catch {
    return 'accepted-unverified';
  }
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return 'accepted-unverified';
  const present = fields.filter((name) => Object.hasOwn(value, name)).map((name) => value[name]);
  const failed = present.find((code) => Number.isSafeInteger(code) && code !== 0);
  if (failed !== undefined) return Object.hasOwn(reasons, failed) ? reasons[failed] : 'business';
  return present.length && present.every((code) => code === 0) ? '' : 'accepted-unverified';
}

/**
 * 解读已知协议的 2xx 响应，返回 {ok, message, code?}，从不 reject。
 * 无法读取或识别时仍按 HTTP 语义视为已接收，并以 accepted-unverified 标明未确认。
 */
export async function readReceipt(response, protocol, {
  signal, maxBytes = RECEIPT_MAX_BYTES, timeoutMs = RECEIPT_TIMEOUT_MS,
} = {}) {
  const text = await readText(response.body, signal, maxBytes, timeoutMs);
  const code = text === null ? 'accepted-unverified' : readCode(text, protocol);
  if (Object.hasOwn(FAILURES, code)) return { ok: false, message: FAILURES[code], code };
  return { ok: true, message: ACCEPTED, ...(code && { code }) };
}
