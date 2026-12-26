import assert from 'node:assert/strict';
import test from 'node:test';

import * as transport from '../src/transport.mjs';

const { normalizeTarget, sendCard, TIMEOUT_MS } = transport;

const PRESETS = ['apprise', 'feishu', 'custom'];
const URL_A = 'https://a.example/hook?key=1';
const URL_B = 'https://b.example/hook';
const SECRET = 'SECRET-VALUE';

const target = (extra = {}) => ({ preset: 'feishu', url: URL_A, ...extra });
const withHeaders = (headers) => normalizeTarget(target({
  headers: typeof headers === 'string' ? headers : JSON.stringify(headers),
})).headers;

/** 断言抛出固定中文错误，且不含输入片段或底层错误。 */
function rejects(run, pattern) {
  assert.throws(run, (error) => {
    assert.match(error.message, pattern);
    assert.match(error.message, /^[\p{Script=Han}，A-Z ]+$/u);
    assert.ok(!error.message.includes('SECRET'));
    assert.equal(error.cause, undefined);
    return true;
  });
}

/** 记录调用的假 fetch。 */
function fakeFetch(respond = () => new Response(null, { status: 200 })) {
  const calls = [];
  const fetch = async (url, options) => {
    calls.push({ url, options });
    return respond(url, options);
  };
  return { fetch, calls };
}

/** 直到被中止才 reject 的假 fetch。 */
const hanging = () => fakeFetch((url, { signal }) => new Promise((resolve, reject) => {
  signal.addEventListener('abort', () => reject(signal.reason), { once: true });
}));

test('只导出通用接口，超时默认值不变', () => {
  assert.deepEqual(Object.keys(transport).sort(), ['TIMEOUT_MS', 'normalizeTarget', 'sendCard']);
  assert.equal(TIMEOUT_MS, 35_000);
});

// ---- preset 与 template ----

test('三种格式的地址与请求头能力相同', () => {
  for (const preset of PRESETS) {
    assert.deepEqual(
      normalizeTarget({ preset, template: '', url: URL_A, headers: '{"Authorization":"Bearer x"}' }),
      { preset, template: '', url: URL_A, headers: { authorization: 'Bearer x' } },
    );
  }
});

test('拒绝未知格式与无效输入', () => {
  for (const preset of [undefined, null, '', 'Feishu', 'toString', '__proto__', ['feishu'], SECRET]) {
    rejects(() => normalizeTarget({ preset, url: URL_A }), /通知格式无效/);
  }
  for (const input of [undefined, null, 'feishu', 1]) {
    rejects(() => normalizeTarget(input), /通知格式无效/);
  }
});

test('仅 custom 保留模板原文', () => {
  const template = ' {"text": "{{title}}"}\r\n不是合法 JSON ';
  assert.equal(normalizeTarget({ preset: 'custom', template, url: URL_A }).template, template);
  for (const preset of ['apprise', 'feishu']) {
    assert.equal(normalizeTarget({ preset, template, url: URL_A }).template, '');
  }
  for (const bad of [undefined, null, 1, {}]) {
    rejects(() => normalizeTarget({ preset: 'custom', template: bad, url: URL_A }), /模板格式无效/);
  }
});

// ---- tag ----

test('仅 apprise 带标签：未设置时不补写，空值保留，未提供时沿用旧值', () => {
  const apprise = (extra, previous) => normalizeTarget({ preset: 'apprise', ...extra }, previous);
  assert.equal(Object.hasOwn(apprise({ url: URL_A }), 'tag'), false);
  assert.equal(apprise({ url: URL_A, tag: ' ops, a_b-c.d 家里 ' }).tag, 'ops, a_b-c.d 家里');
  assert.equal(apprise({ url: URL_A, tag: '  ' }).tag, '');

  const previous = apprise({ url: URL_A, tag: '', headers: '{"X-Key":"1"}' });
  assert.deepEqual(apprise({}, previous), previous);
  assert.deepEqual(apprise({ tag: 'ops' }, previous), { ...previous, tag: 'ops' });
  assert.deepEqual(apprise({ url: URL_B }, previous),
    { preset: 'apprise', template: '', url: URL_B, headers: {}, tag: '' });
  for (const preset of ['feishu', 'custom']) {
    assert.equal(Object.hasOwn(normalizeTarget({ preset, template: '', url: URL_A, tag: 'ops' }, previous), 'tag'), false);
  }
});

test('拒绝无效标签，错误不含输入', () => {
  for (const tag of [null, 1, {}, ['a'], ',', ' - ', 'a\nb', 'a\tb', '<b>', `${SECRET}/x`, 'x'.repeat(101)]) {
    assert.throws(() => normalizeTarget({ preset: 'apprise', url: URL_A, tag }), (error) => {
      assert.match(error.message, /^路由标签限 100 字/);
      assert.equal(error.message.includes('SECRET'), false);
      return true;
    });
  }
  assert.equal(normalizeTarget({ preset: 'apprise', url: URL_A, tag: 'x'.repeat(100) }).tag.length, 100);
});

// ---- url ----

test('接受规范的 HTTPS 地址', () => {
  const cases = {
    'https://a.example': 'https://a.example/',
    'https://a.example?x=1': 'https://a.example/?x=1',
    'https://a.example:8443/x': 'https://a.example:8443/x',
    'https://127.0.0.1/x': 'https://127.0.0.1/x',
    'https://[::1]/x': 'https://[::1]/x',
    'https://a.example/@user?m=a@b': 'https://a.example/@user?m=a@b',
  };
  for (const [url, expected] of Object.entries(cases)) {
    assert.equal(normalizeTarget(target({ url })).url, expected);
  }
});

test('拒绝不规范或不安全的地址', () => {
  const urls = [
    '', null, 1, {}, SECRET, 'a.example/x', '//a.example/x',
    'http://a.example/', 'ftp://a.example/', 'javascript:alert(1)',
    'https:a.example/', 'https:/a.example/', 'https:///a.example/', 'https://',
    'HTTPS://a.example/', 'https://A.example/', 'https://a.example:443/',
    'https://a.example/x/../y', 'https://a.example/a b', 'https://a.example/中文',
    'https://127.1/',
    ` ${URL_A}`, `${URL_A} `,
    `https://${SECRET}@a.example/`, `https://u:${SECRET}@a.example/`,
    'https://@a.example/', 'https://:@a.example/',
    'https://a.example/#', `https://a.example/#${SECRET}`,
    'https://a.example\\x', 'https://a.example/x\\y',
    'https://a.example/\n', 'https://a.example/\r\nx', 'https://a.exa\tmple/',
    'https://a.example/\0', 'https://a.example/\x7f', 'https://a.example/\x85',
  ];
  for (const url of urls) rejects(() => normalizeTarget(target({ url })), /服务地址无效/);
});

test('地址上限为 4096 字节', () => {
  const base = 'https://a.example/';
  const longest = base + 'x'.repeat(4096 - base.length);
  assert.equal(normalizeTarget(target({ url: longest })).url, longest);
  rejects(() => normalizeTarget(target({ url: `${longest}x` })), /服务地址无效/);

  // 补上根路径斜杠后同样不能超限。
  const bare = 'https://a.example?';
  rejects(() => normalizeTarget(target({ url: bare + 'x'.repeat(4096 - bare.length) })), /服务地址无效/);
});

// ---- 沿用旧配置 ----

test('未提供地址时仅相同格式可沿用', () => {
  const previous = normalizeTarget(target({ headers: '{"X-Key":"1"}' }));
  assert.deepEqual(normalizeTarget({ preset: 'feishu' }, previous), previous);

  rejects(() => normalizeTarget({ preset: 'apprise' }, previous), /请填写服务地址/);
  rejects(() => normalizeTarget({ preset: 'feishu' }), /请填写服务地址/);
  rejects(() => normalizeTarget({ preset: 'feishu' }, null), /请填写服务地址/);
  rejects(() => normalizeTarget({ preset: 'feishu' }, { preset: 'feishu' }), /请填写服务地址/);
});

test('沿用时不共享也不修改旧对象', () => {
  const previous = normalizeTarget(target({ headers: '{"X-Key":"1"}' }));
  const next = normalizeTarget({ preset: 'feishu' }, previous);
  next.headers['x-key'] = '2';
  assert.equal(previous.headers['x-key'], '1');
});

test('显式提供地址会清除旧头，即使地址相同', () => {
  const previous = normalizeTarget(target({ headers: '{"Authorization":"old"}' }));
  for (const url of [URL_A, URL_B]) {
    assert.deepEqual(normalizeTarget(target({ url }), previous).headers, {});
    assert.deepEqual(
      normalizeTarget(target({ url, headers: '{"X-New":"1"}' }), previous).headers,
      { 'x-new': '1' },
    );
  }
  assert.deepEqual(
    normalizeTarget({ preset: 'apprise', url: URL_A }, previous),
    { preset: 'apprise', template: '', url: URL_A, headers: {} },
  );
});

test('只提供请求头时整体替换，空对象清除', () => {
  const previous = normalizeTarget(target({ headers: '{"Authorization":"old"}' }));
  const change = (headers) => normalizeTarget({ preset: 'feishu', headers }, previous);
  assert.deepEqual(change('{"X-New":"1"}'), { ...previous, headers: { 'x-new': '1' } });
  assert.deepEqual(change('{}').headers, {});
});

test('旧配置同样经过校验', () => {
  const reuse = (previous) => () => normalizeTarget({ preset: 'feishu' }, { preset: 'feishu', ...previous });
  rejects(reuse({ url: `http://${SECRET}/` }), /服务地址无效/);
  rejects(reuse({ url: URL_A, headers: { host: SECRET } }), /禁止设置/);
  assert.deepEqual(reuse({ url: URL_A })().headers, {});
});

// ---- headers ----

test('请求头转为小写键名的普通对象', () => {
  const headers = withHeaders({ Authorization: 'Basic eDp5', 'X-Quote': 'a"b\\c', 'X-Empty': '' });
  assert.deepEqual(headers, { authorization: 'Basic eDp5', 'x-quote': 'a"b\\c', 'x-empty': '' });
  assert.equal(Object.getPrototypeOf(headers), Object.prototype);
  assert.deepEqual(withHeaders(' { } '), {});
});

test('拒绝非 JSON 对象或非字符串值', () => {
  for (const headers of ['', SECRET, `{"a":${SECRET}}`, 'null', '[]', '"x"', '1',
    '{"a":1}', '{"a":null}', '{"a":["x"]}', '{"a":{"b":"c"}}']) {
    rejects(() => withHeaders(headers), /请求头格式无效/);
  }
  for (const headers of [null, 1, {}, { authorization: SECRET }]) {
    rejects(() => normalizeTarget(target({ headers })), /请求头格式无效/);
  }
});

test('禁止覆盖传输头', () => {
  for (const name of ['Host', 'HOST', 'Content-Type', 'Content-Length', 'Content-Encoding',
    'Transfer-Encoding', 'Connection', 'Keep-Alive', 'TE', 'Trailer', 'Upgrade', 'Expect',
    'Proxy-Authorization', 'Proxy-Connection']) {
    rejects(() => withHeaders({ [name]: SECRET }), /禁止设置/);
  }
});

test('拒绝原型污染名称', () => {
  for (const name of ['__proto__', '__PROTO__', 'constructor', 'prototype']) {
    rejects(() => withHeaders(`{"${name}":"${SECRET}"}`), /禁止设置/);
  }
  rejects(() => withHeaders('{"__proto__":{"polluted":"1"}}'), /禁止设置/);
  assert.equal({}.polluted, undefined);
});

test('拒绝无效的名称与值', () => {
  for (const name of ['', ' ', 'a b', 'a:b', 'a\r\nb', 'a\n', 'a\0', '中文', `(${SECRET})`]) {
    rejects(() => withHeaders({ [name]: 'x' }), /请求头名称无效/);
  }
  for (const value of ['a\r\nX-Evil: 1', 'a\n', '\r', 'a\tb', '\0', '\x7f', '\x85', '中文']) {
    rejects(() => withHeaders({ 'X-Key': value }), /请求头的值无效/);
  }
});

test('拒绝重复名称', () => {
  for (const headers of [
    '{"X-Key":"1","x-key":"2"}',
    '{"X-Key":"1","X-Key":"2"}',
    '{"X-Key":"1","\\u0058-Key":"2"}',
    '{"X-Key":1,"X-Key":"2"}',
  ]) rejects(() => withHeaders(headers), /请求头名称重复/);
});

test('请求头上限为 8192 字节', () => {
  const overhead = JSON.stringify({ a: '' }).length;
  const longest = 'x'.repeat(8192 - overhead);
  assert.equal(withHeaders({ a: longest }).a, longest);
  rejects(() => withHeaders({ a: `${longest}x` }), /请求头过长/);
});

// ---- sendCard ----

test('三种格式均只向目标地址 POST 一次 JSON', async () => {
  const card = { title: '标题', nested: [1, null] };
  for (const preset of PRESETS) {
    const { fetch, calls } = fakeFetch();
    const to = normalizeTarget({ preset, template: '', url: URL_A, headers: '{"Authorization":"Bearer x"}' });
    assert.deepEqual(await sendCard(card, to, { fetch }), { ok: true, message: '服务已接收' });

    assert.equal(calls.length, 1);
    const [{ url, options }] = calls;
    assert.equal(url, URL_A);
    assert.equal(options.method, 'POST');
    assert.equal(options.redirect, 'error');
    assert.deepEqual(options.headers, {
      accept: 'application/json',
      authorization: 'Bearer x',
      'content-type': 'application/json',
    });
    assert.deepEqual(JSON.parse(options.body), card);
  }
});

test('未配置请求头时不附带凭据', async () => {
  const { fetch, calls } = fakeFetch();
  await sendCard({}, normalizeTarget(target()), { fetch });
  assert.deepEqual(calls[0].options.headers, {
    accept: 'application/json', 'content-type': 'application/json',
  });
});

test('所有 2xx 均视为已接收，不解读响应内容', async () => {
  for (const status of [200, 201, 202, 204, 299]) {
    const body = status === 204 ? null : '{"code":19001,"msg":"error"}';
    const { fetch } = fakeFetch(() => new Response(body, { status }));
    assert.equal((await sendCard({}, normalizeTarget(target()), { fetch })).ok, true);
  }
});

test('非 2xx 返回状态码且不重试', async () => {
  const cases = {
    302: '服务返回 HTTP 302',
    400: '服务返回 HTTP 400',
    401: '认证失败（HTTP 401）',
    403: '认证失败（HTTP 403）',
    429: '服务返回 HTTP 429',
    500: '服务返回 HTTP 500',
  };
  for (const [status, message] of Object.entries(cases)) {
    const { fetch, calls } = fakeFetch(() => new Response(SECRET, { status: Number(status) }));
    assert.deepEqual(await sendCard({}, normalizeTarget(target()), { fetch }), { ok: false, message });
    assert.equal(calls.length, 1);
  }
});

test('释放响应内容', async () => {
  let cancelled = false;
  const body = new ReadableStream({ cancel() { cancelled = true; } });
  const { fetch } = fakeFetch(() => new Response(body));
  await sendCard({}, normalizeTarget(target()), { fetch });
  assert.equal(cancelled, true);
});

test('网络错误脱敏且不重试', async () => {
  const { fetch, calls } = fakeFetch(() => { throw new Error(`connect ${SECRET}`); });
  assert.deepEqual(
    await sendCard({}, normalizeTarget(target()), { fetch }),
    { ok: false, message: '网络请求失败' },
  );
  assert.equal(calls.length, 1);
});

test('无法序列化时不发送也不 reject', async () => {
  const { fetch, calls } = fakeFetch();
  const card = {};
  card.self = card;
  assert.equal((await sendCard(card, normalizeTarget(target()), { fetch })).ok, false);
  assert.equal(calls.length, 0);
});

test('超时中止请求', async () => {
  const { fetch, calls } = hanging();
  assert.deepEqual(
    await sendCard({}, normalizeTarget(target()), { fetch, timeoutMs: 5 }),
    { ok: false, message: '请求超时' },
  );
  assert.equal(calls.length, 1);
  assert.equal(calls[0].options.signal.aborted, true);
});

test('发送前已取消则不请求', async () => {
  const { fetch, calls } = fakeFetch();
  assert.deepEqual(
    await sendCard({}, normalizeTarget(target()), { fetch, signal: AbortSignal.abort() }),
    { ok: false, message: '已取消' },
  );
  assert.equal(calls.length, 0);
});

test('发送中取消会中止请求', async () => {
  const { fetch, calls } = hanging();
  const controller = new AbortController();
  const pending = sendCard({}, normalizeTarget(target()), { fetch, signal: controller.signal });
  controller.abort(new Error(SECRET));
  assert.deepEqual(await pending, { ok: false, message: '已取消' });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].options.signal.aborted, true);
});
