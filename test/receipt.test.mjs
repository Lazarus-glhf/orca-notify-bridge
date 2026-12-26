// 已知协议的业务返回码识别，全部使用假 fetch，不联网。
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { REASONS, sendReason } from '../src/diagnostics.mjs';
import { RECEIPT_MAX_BYTES, readReceipt, receiptProtocol } from '../src/receipt.mjs';
import { normalizeTarget, sendCard } from '../src/transport.mjs';

const FEISHU = 'https://open.feishu.cn/open-apis/bot/v2/hook/private-token';
const LARK = 'https://open.larksuite.com/open-apis/bot/v2/hook/private-token';
const WECOM = 'https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=private-token';
const SECRET = '机密原文';
const ACCEPTED = { ok: true, message: '服务已接收' };
const UNVERIFIED = { ...ACCEPTED, code: 'accepted-unverified' };

const target = (url) => normalizeTarget({ preset: 'custom', template: '{}', url });
const send = (url, body, options = {}) => sendCard({}, target(url), {
  fetch: async () => new Response(typeof body === 'string' || body === null ? body : JSON.stringify(body)),
  ...options,
});

test('只识别官方机器人的完整地址', () => {
  for (const url of [FEISHU, LARK, WECOM]) assert.ok(receiptProtocol(url), url);
  for (const url of [
    'https://a.example/open-apis/bot/v2/hook/x', 'https://open.feishu.cn.a.example/open-apis/bot/v2/hook/x',
    'https://open.feishu.cn:8443/open-apis/bot/v2/hook/x', 'https://open.feishu.cn/open-apis/im/v1/messages',
    'https://open.feishu.cn/open-apis/bot/v2/hook/', 'https://qyapi.weixin.qq.com/cgi-bin/message/send',
    'http://open.feishu.cn/open-apis/bot/v2/hook/x', '', undefined,
  ]) assert.equal(receiptProtocol(url), null, String(url));
});

test('返回码为零时已接收，非零时给出固定错误码，不含服务原文和数字', async () => {
  for (const [url, body] of [
    [FEISHU, { code: 0, msg: 'success' }], [LARK, { StatusCode: 0, StatusMessage: 'success' }],
    [FEISHU, { code: 0, StatusCode: 0 }], [WECOM, { errcode: 0, errmsg: 'ok' }],
  ]) assert.deepEqual(await send(url, body), ACCEPTED);

  for (const [url, body, code] of [
    [FEISHU, { code: 19001 }, 'business-target'], [FEISHU, { code: 19021 }, 'business-security'],
    [LARK, { StatusCode: 19024 }, 'business-security'], [FEISHU, { code: 0, StatusCode: 9499 }, 'business'],
    [FEISHU, { code: 11232 }, 'business-rate'], [FEISHU, { code: -1 }, 'business'],
    [WECOM, { errcode: 93000 }, 'business-target'], [WECOM, { errcode: 45009 }, 'business-rate'],
    [WECOM, { errcode: 40008 }, 'business'],
  ]) {
    const result = await send(url, { ...body, msg: SECRET, errmsg: SECRET });
    assert.deepEqual([result.ok, result.code], [false, code]);
    assert.match(result.message, /^业务失败：[\p{Script=Han}]+$/u);
    assert.equal(sendReason(result), code);
    assert.equal(REASONS[code], 'failed');
  }
});

test('无法解读的响应按 HTTP 语义接收，并标明未确认', async () => {
  for (const body of [null, '', SECRET, '[]', 'null', '{}', { code: '19001' }, { code: 1.5 }, { code: null },
    { code: 0, StatusCode: 'x' }, { errcode: 93000 }]) {
    const result = await send(FEISHU, body);
    assert.deepEqual(result, UNVERIFIED, JSON.stringify(body));
    assert.equal(sendReason(result), 'accepted-unverified');
  }
});

test('未知协议和非 2xx 不读取响应', async () => {
  assert.deepEqual(await send('https://a.example/hook', { code: 19001, errcode: 93000 }), ACCEPTED);
  for (const [status, message] of [[400, '服务返回 HTTP 400'], [403, '认证失败（HTTP 403）']]) {
    const result = await send(FEISHU, null, { fetch: async () => new Response('{"code":19001}', { status }) });
    assert.deepEqual(result, { ok: false, message });
  }
});

/** 可观察是否被取消的响应流。 */
function stream(chunks, close = true) {
  const state = { cancelled: false };
  const body = new ReadableStream({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(Buffer.from(chunk));
      if (close) controller.close();
    },
    cancel() { state.cancelled = true; },
  });
  return { state, response: new Response(body) };
}

test('分块读取，超过长度、超时或取消即停止并释放连接', async () => {
  const protocol = receiptProtocol(FEISHU);
  const split = stream(['{"co', 'de":19', '001}']);
  assert.equal((await readReceipt(split.response, protocol)).code, 'business-target');

  const failure = '{"code":19001}';
  const longest = stream([failure.padEnd(RECEIPT_MAX_BYTES)]);
  assert.equal((await readReceipt(longest.response, protocol)).code, 'business-target');
  const long = stream([failure, ' '.repeat(RECEIPT_MAX_BYTES)], false);
  assert.deepEqual(await readReceipt(long.response, protocol), UNVERIFIED);
  assert.equal(long.state.cancelled, true);

  const slow = stream([failure], false);
  assert.deepEqual(await readReceipt(slow.response, protocol, { timeoutMs: 5 }), UNVERIFIED);
  assert.equal(slow.state.cancelled, true);

  const controller = new AbortController();
  const held = stream([failure], false);
  const pending = send(FEISHU, null, { fetch: async () => held.response, signal: controller.signal });
  await new Promise((resolve) => { setImmediate(resolve); });
  controller.abort();
  assert.deepEqual(await pending, { ok: false, message: '已取消' });
  assert.equal(held.state.cancelled, true);
});

test('仅明确的连接错误标为暂时，重定向和证书错误不标记', async () => {
  const fail = (cause) => send('https://a.example/', null, {
    fetch: async () => { throw new TypeError('fetch failed', { cause }); },
  });
  const coded = (code) => Object.assign(new Error(SECRET), { code });
  for (const code of ['ECONNRESET', 'ECONNREFUSED', 'UND_ERR_CONNECT_TIMEOUT']) {
    assert.deepEqual(await fail(coded(code)), { ok: false, message: '网络请求失败', transient: true });
  }
  for (const cause of [undefined, new Error('unexpected redirect'), coded('CERT_HAS_EXPIRED'), coded('ENOTFOUND')]) {
    assert.deepEqual(await fail(cause), { ok: false, message: '网络请求失败' });
  }
});

test('提供幂等键时才写入请求头，并覆盖用户填写的同名头', async () => {
  const seen = [];
  const fetch = async (url, { headers }) => { seen.push(headers['idempotency-key']); return new Response(); };
  const plain = target('https://a.example/');
  const custom = normalizeTarget({
    preset: 'custom', template: '{}', url: 'https://a.example/', headers: '{"Idempotency-Key":"fixed"}',
  });
  await sendCard({}, plain, { fetch });
  await sendCard({}, custom, { fetch });
  await sendCard({}, custom, { fetch, idempotencyKey: 'key-1' });
  assert.deepEqual(seen, [undefined, 'fixed', 'key-1']);
});
