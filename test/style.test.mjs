import test from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_STYLE, STYLES, normalizeStyle, renderStyle } from '../src/style.mjs';

const VARS = Object.freeze({
  workspace: 'Demo',
  agent: 'Claude',
  session: '订单导出',
  code: '7A3F',
  status: '正常结束',
  icon: '✅',
  detail: '观察 55 秒',
  time: '12-22 19:48',
  event: 'completed',
  type: 'success',
  color: 'green',
  duration: 55,
});

const UNSAFE = '包含禁用的提及、标签或链接';
const style = (overrides = {}) => ({ ...DEFAULT_STYLE, ...overrides });
const custom = (templates, vars = {}) =>
  renderStyle(style({ preset: 'custom', title: '标题', body: '正文', ...templates }), { ...VARS, ...vars });

const rejects = (fn, message) =>
  assert.throws(fn, (error) => {
    assert.equal(error.constructor, Error);
    assert.equal(error.message, message);
    assert.equal(error.cause, undefined);
    return true;
  });

test('导出契约', () => {
  assert.deepEqual(Object.keys(STYLES), ['status', 'session', 'compact', 'detail']);
  for (const item of Object.values(STYLES)) assert.deepEqual(Object.keys(item), ['title', 'body']);
  assert.deepEqual(DEFAULT_STYLE, {
    preset: 'status', title: STYLES.status.title, body: STYLES.status.body, showTitle: true,
  });
  assert.ok(Object.isFrozen(STYLES) && Object.isFrozen(STYLES.status) && Object.isFrozen(DEFAULT_STYLE));
});

const EXPECTED = {
  status: {
    title: '✅ 正常结束｜订单导出 · 7A3F',
    body: 'Demo · Claude\n观察 55 秒\n北京时间 12-22 19:48 · Notify',
  },
  session: {
    title: '订单导出 #7A3F · 正常结束',
    body: 'Demo · Claude · 观察 55 秒\n北京时间 12-22 19:48 · Notify',
  },
  compact: {
    title: 'Demo / 订单导出 / 7A3F ✅ 正常结束',
    body: '观察 55 秒 · 北京时间 12-22 19:48 · Notify',
  },
  detail: {
    title: '[正常结束] Demo · 7A3F',
    body: '会话：订单导出\nAgent：Claude\n观察 55 秒\n北京时间 12-22 19:48 · Notify',
  },
};

for (const [preset, expected] of Object.entries(EXPECTED)) {
  test(`预设 ${preset} 的输出，转为自定义后一致`, () => {
    assert.deepEqual(renderStyle(style({ preset }), VARS), expected);
    assert.deepEqual(renderStyle(style({ preset: 'custom', ...STYLES[preset] }), VARS), expected);
  });

  test(`预设 ${preset} 覆盖其他状态`, () => {
    for (const [icon, status] of [['🔔', '需要处理'], ['❌', '执行失败'], ['⏹️', '已取消'], ['ℹ️', '已结束']]) {
      const result = renderStyle(style({ preset }), { ...VARS, icon, status, detail: '请回到 Orca 继续', duration: null });
      assert.ok(result.title.includes(status));
      assert.ok(result.body.includes('请回到 Orca 继续'));
      assert.ok(result.body.endsWith(' · Notify'));
    }
  });
}

test('normalizeStyle 返回四个字段的副本', () => {
  const input = style();
  const result = normalizeStyle(input);
  assert.deepEqual(result, input);
  assert.notEqual(result, input);
  assert.deepEqual(normalizeStyle(DEFAULT_STYLE), DEFAULT_STYLE);
});

test('选择内置样式时保留并校验草稿，但不用于渲染', () => {
  const input = style({ preset: 'status', title: '我的 {{session}}', body: '  草稿\n', showTitle: false });
  assert.deepEqual(normalizeStyle(input), input);
  assert.deepEqual(renderStyle(input, VARS), EXPECTED.status);
  rejects(() => normalizeStyle(style({ title: '{{unknown}}' })), '未知变量');
});

test('拒绝无效的样式结构', () => {
  const { showTitle, ...missing } = DEFAULT_STYLE;
  const throwing = { ...missing, get showTitle() { throw new Error('secret'); } };
  for (const input of [undefined, null, 'session', 1, [], {}, missing, throwing,
    style({ extra: 1 }), Object.create(DEFAULT_STYLE), JSON.parse('{"__proto__":{}}')]) {
    rejects(() => normalizeStyle(input), '样式格式无效');
  }
  for (const preset of ['', 'Session', 'constructor', '__proto__', 'toString', null, ['session']]) {
    rejects(() => normalizeStyle(style({ preset })), '未知样式');
  }
  for (const value of [undefined, null, 1, 'true']) {
    rejects(() => normalizeStyle(style({ showTitle: value })), '会话名开关无效');
  }
});

test('标题和正文的类型、空值与长度', () => {
  for (const value of [null, 1, {}, ['x']]) {
    rejects(() => normalizeStyle(style({ title: value })), '标题必须是文本');
    rejects(() => normalizeStyle(style({ body: value })), '正文必须是文本');
  }
  for (const value of ['', '   ', '\u3000']) {
    rejects(() => normalizeStyle(style({ title: value })), '标题不能为空');
    rejects(() => normalizeStyle(style({ body: value })), '正文不能为空');
  }
  rejects(() => normalizeStyle(style({ body: '\n\n' })), '正文不能为空');

  for (const char of ['字', '✅', '🔔']) {
    normalizeStyle(style({ title: char.repeat(120), body: char.repeat(1000) }));
    rejects(() => normalizeStyle(style({ title: char.repeat(121) })), '标题过长');
    rejects(() => normalizeStyle(style({ body: char.repeat(1001) })), '正文过长');
  }
});

test('拒绝换行标题与危险字符', () => {
  for (const char of ['\n', '\r', '\u2028', '\u2029']) {
    rejects(() => normalizeStyle(style({ title: `a${char}b` })), '标题只能有一行');
  }
  for (const char of ['\0', '\t', '\x1b', '\x7f', '\x85', '\u200b', '\u202e', '\u2066', '\ufeff', '\ud800']) {
    rejects(() => normalizeStyle(style({ title: `a${char}b` })), '标题包含禁用字符');
    rejects(() => normalizeStyle(style({ body: `a${char}b` })), '正文包含禁用字符');
    rejects(() => renderStyle(style(), { ...VARS, session: `a${char}b` }), '变量无效');
  }
  rejects(() => normalizeStyle(style({ body: 'a\r\nb' })), '正文包含禁用字符');
  rejects(() => renderStyle(style(), { ...VARS, session: 'a\nb' }), '变量无效');
});

test('拒绝畸形和未知变量', () => {
  for (const text of ['{{session', 'session}}', '{session}', '{{}}', '{{ session }}', '{{{session}}}',
    '{{session}}}', '{{Session}}', '{{__proto__}}', '{{session.length}}', '{{a+b}}', '${session}', '{{{{session}}}}']) {
    rejects(() => normalizeStyle(style({ title: text })), '变量格式错误');
    rejects(() => normalizeStyle(style({ body: text })), '变量格式错误');
  }
  for (const text of ['{{constructor}}', '{{prototype}}', '{{title}}', '{{secret}}']) {
    rejects(() => normalizeStyle(style({ title: text })), '未知变量');
    rejects(() => normalizeStyle(style({ body: text })), '未知变量');
  }
});

const INJECTIONS = [
  '@所有人', '@ 所有人', '＠所有人', '@全体成员', '@all', '@ALL', '@_all', '@ａｌｌ', '@everyone', '@here', '@\u200dall',
  '<at id=all></at>', '</at>', '<font color=red>', '<!-- x', '<https://a.cn>', '&lt;at', '&#60;at', '&#x3c;at',
  '[点我](a)', '![图](a)', '[a]: b', 'https://a.cn', 'HTTPS：//a.cn', 'www.a.cn', 'mailto:a', 'javascript:a',
];

test('模板拒绝提及、标签和链接', () => {
  for (const text of INJECTIONS) {
    rejects(() => normalizeStyle(style({ title: text })), UNSAFE);
    rejects(() => normalizeStyle(style({ body: `前文\n${text}` })), UNSAFE);
  }
  for (const text of ['<{{agent}}>', '[{{session}}]({{code}})', '@all{{code}}']) {
    rejects(() => normalizeStyle(style({ body: text })), UNSAFE);
  }
});

test('变量拒绝提及、标签和链接，包括拼接形成的', () => {
  for (const session of INJECTIONS) {
    rejects(() => renderStyle(style(), { ...VARS, session }), UNSAFE);
  }
  rejects(() => custom({ body: '@{{session}}' }, { session: '所有人' }), UNSAFE);
  rejects(() => custom({ body: '{{agent}}{{session}}' }, { agent: '[a]', session: '(b)' }), UNSAFE);
  rejects(() => custom({ title: '{{agent}}{{session}}' }, { agent: '<', session: 'at' }), UNSAFE);
});

test('允许加粗、换行、中文标点和组合 emoji', () => {
  const body = '**{{status}}**：（{{session}}）、“好”！\n[状态]（{{code}}）\n耗时 < 60 秒 & 正常 👨‍💻\ndev@allen';
  assert.equal(custom({ body }).body,
    '**正常结束**：（订单导出）、“好”！\n[状态]（7A3F）\n耗时 < 60 秒 & 正常 👨‍💻\ndev@allen · Notify');
});

test('变量值不二次替换，也不解释替换符号', () => {
  assert.equal(custom({ title: '{{session}}' }, { session: '{{agent}} $& $1 $$' }).title, '{{agent}} $& $1 $$');
});

test('所有变量均可使用，duration 支持数字和 null', () => {
  const names = Object.keys(VARS);
  assert.equal(custom({ body: names.map((name) => `{{${name}}}`).join('|') }).body,
    `${names.map((name) => VARS[name]).join('|')} · Notify`);
  assert.equal(custom({ body: '用时 {{duration}} 秒' }, { duration: 0 }).body, '用时 0 秒 · Notify');
  assert.equal(custom({ body: '[{{duration}}]' }, { duration: null }).body, '[] · Notify');
});

test('末尾署名只出现一次', () => {
  for (const [body, expected] of [
    ['正文', '正文 · Notify'],
    ['正文 \n', '正文 · Notify'],
    ['正文 · Notify', '正文 · Notify'],
    ['正文 · Notify\n', '正文 · Notify'],
    ['正文 · Notify · Notify', '正文 · Notify'],
    ['正文\n· Notify', '正文\n· Notify'],
    ['· Notify', '· Notify'],
    ['Notify 正文', 'Notify 正文 · Notify'],
  ]) assert.equal(custom({ body }).body, expected);
  assert.equal(custom({ body: '{{duration}}' }, { duration: null }).body, '· Notify');
});

test('拒绝无效变量集合', () => {
  const { agent, ...missing } = VARS;
  const throwing = { ...missing, get agent() { throw new Error('secret'); } };
  for (const vars of [undefined, null, 'x', [], {}, missing, throwing, Object.create(VARS)]) {
    rejects(() => renderStyle(style(), vars), '变量无效');
  }
  for (const duration of [undefined, '55', -1, 1.5, NaN, Infinity]) {
    rejects(() => renderStyle(style(), { ...VARS, duration }), '变量无效');
  }
  rejects(() => renderStyle(style(), { ...VARS, code: 7 }), '变量无效');
  rejects(() => renderStyle(style(), { ...VARS, session: '字'.repeat(201) }), '变量无效');
});

test('输出上限与空标题', () => {
  const session = '字'.repeat(200);
  assert.equal([...custom({ title: '{{session}}' }, { session }).title].length, 200);
  rejects(() => custom({ title: '{{session}}{{session}}' }, { session }), '通知内容过长');
  rejects(() => custom({ body: '{{session}}'.repeat(20) }, { session }), '通知内容过长');
  rejects(() => custom({ title: '{{session}}' }, { session: '' }), '标题不能为空');
});

test('showTitle 不改变渲染，也不修改输入', () => {
  const input = Object.freeze(style({ showTitle: false }));
  assert.deepEqual(renderStyle(input, VARS), EXPECTED.status);
});

test('错误不回显输入', () => {
  const secret = 'secretvalue';
  for (const run of [
    () => normalizeStyle(style({ preset: secret })),
    () => normalizeStyle(style({ title: `{{${secret}}}` })),
    () => normalizeStyle(style({ body: `https://${secret}` })),
    () => renderStyle(style(), { ...VARS, session: `<at id=${secret}>` }),
  ]) {
    assert.throws(run, (error) => !error.message.includes(secret) && error.message.length <= 20);
  }
});
