import test from 'node:test';
import assert from 'node:assert/strict';
import { EXAMPLE_TEMPLATE, renderPayload } from '../src/template.mjs';

const VARS = Object.freeze({
  title: '任务完成',
  body: '**构建** 通过',
  type: 'success',
  session: '订单导出', code: '7A3F', agent: 'Claude', status: '正常结束', detail: '观察 42 秒', icon: '✅',
  workspace: 'demo',
  event: 'done',
  duration: 42,
  time: '12:30',
  color: 'green',
});

const custom = (template, overrides = {}) =>
  renderPayload({ preset: 'custom', template }, { ...VARS, ...overrides });

const rejects = (fn, message) =>
  assert.throws(fn, (error) => {
    assert.equal(error.message, message);
    assert.equal(error.cause, undefined);
    return true;
  });

test('apprise 预设', () => {
  assert.deepEqual(renderPayload({ preset: 'apprise' }, VARS), {
    title: '任务完成',
    body: '**构建** 通过',
    type: 'success',
    tag: 'mobile',
    format: 'markdown',
  });
});

test('apprise 标签可配置，空值不输出 tag 字段，其他格式不受影响', () => {
  const render = (tag, preset = 'apprise') => renderPayload({ preset, tag }, VARS);
  assert.equal(render(undefined).tag, 'mobile');
  assert.equal(render('ops team').tag, 'ops team');
  assert.deepEqual(Object.keys(render('')), ['title', 'body', 'type', 'format']);
  assert.throws(() => render('a/b'), /路由标签限/);
  assert.deepEqual(render('ops', 'feishu'), render(undefined, 'feishu'));
});

test('feishu 预设支持全部颜色', () => {
  for (const color of ['green', 'red', 'orange', 'blue']) {
    assert.deepEqual(renderPayload({ preset: 'feishu' }, { ...VARS, color }), {
      msg_type: 'interactive',
      card: {
        config: { wide_screen_mode: true },
        header: { template: color, title: { tag: 'plain_text', content: '任务完成' } },
        elements: [{ tag: 'div', text: { tag: 'lark_md', content: '**构建** 通过' } }],
      },
    });
  }
});

test('预设不解释变量值中的占位符', () => {
  const vars = { ...VARS, body: '{{title}} "\\\n' };
  assert.equal(renderPayload({ preset: 'apprise' }, vars).body, vars.body);
  assert.equal(renderPayload({ preset: 'feishu' }, vars).card.elements[0].text.content, vars.body);
});

test('未知预设', () => {
  for (const preset of ['secret', '__proto__', undefined]) {
    rejects(() => renderPayload({ preset }, VARS), '未知预设');
  }
  rejects(() => renderPayload(undefined, VARS), '未知预设');
  rejects(() => renderPayload(null, VARS), '未知预设');
});

test('变量校验', () => {
  const bad = [
    undefined, null, 'x', {}, Object.create(VARS),
    { ...VARS, title: 1 },
    { ...VARS, body: undefined },
    { ...VARS, color: 'purple' },
    ...[undefined, '42', 1.5, -1, NaN, Infinity].map((duration) => ({ ...VARS, duration })),
  ];
  for (const vars of bad) rejects(() => renderPayload({ preset: 'apprise' }, vars), '变量无效');
});

test('示例模板可渲染', () => {
  assert.deepEqual(custom(EXAMPLE_TEMPLATE), {
    title: '任务完成',
    body: '**构建** 通过',
    type: 'success',
    tag: 'mobile',
    format: 'markdown',
  });
});

test('字符串内嵌与完整值', () => {
  const template = '{"project":"{{workspace}}","elapsed":{{duration}},"s":"时间 {{time}}"}';
  assert.deepEqual(custom(template), { project: 'demo', elapsed: 42, s: '时间 12:30' });
  assert.equal(custom(template, { duration: null }).elapsed, null);
  assert.equal(custom(template, { duration: 0 }).elapsed, 0);
});

test('duration 在字符串内转为文本,null 为空', () => {
  assert.deepEqual(custom('{"a":"{{duration}}s"}'), { a: '42s' });
  assert.deepEqual(custom('{"a":"{{duration}}"}', { duration: null }), { a: '' });
});

test('全部变量可用于两种位置', () => {
  for (const name of Object.keys(VARS)) {
    assert.deepEqual(custom(`{"q":"{{${name}}}","r": {{${name}}} }`), {
      q: String(VARS[name]),
      r: VARS[name],
    });
  }
});

test('数组、嵌套结尾和空白', () => {
  assert.deepEqual(custom('{"a":{"b":{{duration}}}}'), { a: { b: 42 } });
  assert.deepEqual(custom('{"a":[{{title}},\n{{duration}} , {{duration}}]}'), {
    a: ['任务完成', 42, 42],
  });
});

test('特殊字符自动转义且不能注入结构', () => {
  const values = [
    'C:\\new\\u0041\\', '"引号"', '多行\r\n\t文本', '","admin":true,"x":"', '\u0000\u2028😀',
    '\ud800', '$& $1 $$',
  ];
  for (const body of values) {
    assert.deepEqual(custom('{"a":"<{{body}}|{{body}}>","b":{{body}}}', { body }), {
      a: `<${body}|${body}>`,
      b: body,
    });
  }
});

test('不递归替换', () => {
  assert.deepEqual(custom('{"a":"{{title}}{{body}}","b":{{title}}}', {
    title: '{{body}}',
    body: '{{title}}',
  }), { a: '{{body}}{{title}}', b: '{{body}}' });
});

test('模板中的转义', () => {
  assert.deepEqual(custom(String.raw`{"a":"\\{{title}}","b":"\"{{title}}\"","c":"\u0041{{time}}"}`), {
    a: '\\任务完成',
    b: '"任务完成"',
    c: 'A12:30',
  });
  for (const template of [String.raw`{"a":"\u{{time}}"}`, String.raw`{"a":"\u00{{time}}"}`]) {
    rejects(() => custom(template, { time: '0041' }), '模板不是有效 JSON');
  }
});

test('键名禁止变量', () => {
  for (const template of ['{"{{title}}":1}', '{"x{{title}}" \n: 1}', '{"a":{"{{type}}":1}}']) {
    rejects(() => custom(template), '键名不能使用变量');
  }
  rejects(() => custom('{{{title}}:1}'), '变量格式错误');
  rejects(() => custom('{ {{title}}:1}'), '变量位置错误');
  rejects(() => custom('{"a":1,{{title}}:1}'), '变量位置错误');
});

test('未加引号的变量必须占据完整值', () => {
  for (const value of ['1{{duration}}', '{{duration}}0', '-{{duration}}', '{{duration}}{{duration}}', '"x"{{title}}']) {
    rejects(() => custom(`{"a":${value}}`), '变量位置错误');
  }
  rejects(() => custom('{{title}}'), '变量位置错误');
});

test('未知变量', () => {
  for (const name of ['secret', 'constructor', 'titles']) {
    rejects(() => custom(`{"a":"{{${name}}}"}`), '未知变量');
  }
});

test('畸形变量和表达式', () => {
  const bad = [
    '{{}}', '{{ title }}', '{{title', '{{title}', 'title}}', '{{{title}}}', '{{Title}}',
    '{{title.length}}', '{{1+1}}', '{{title|upper}}', '{{#if title}}', '{{__proto__}}',
  ];
  for (const text of bad) rejects(() => custom(`{"a":"${text}"}`), '变量格式错误');
});

test('普通单花括号可用', () => {
  assert.deepEqual(custom('{"a":"{title} ${title}"}'), { a: '{title} ${title}' });
});

test('非法 JSON', () => {
  for (const template of ['', ' ', '{', '{"a":1,}', "{'a':1}", '{"a":1}//x', '{"a":"\n"}', '{"a":"x', '{"a":"\\', '{"a":NaN}', '{"a":1}}']) {
    rejects(() => custom(template), '模板不是有效 JSON');
  }
});

test('模板类型和根类型', () => {
  for (const template of [undefined, null, 1, {}]) rejects(() => custom(template), '模板必须是文本');
  for (const template of ['[]', 'null', '1', '"x"']) rejects(() => custom(template), '模板必须是 JSON 对象');
});

test('原型污染键', () => {
  const bad = [
    '{"__proto__":{"polluted":1}}', '{"a":[{"constructor":1}]}', '{"prototype":1}',
    String.raw`{"\u005f_proto__":{"polluted":1}}`,
  ];
  for (const template of bad) rejects(() => custom(template), '模板包含禁用键名');
  assert.equal({}.polluted, undefined);
});

test('数值溢出', () => {
  rejects(() => custom('{"a":1e999}'), '数值超出范围');
});

test('深度边界', () => {
  const nested = (depth) => `{"a":${'['.repeat(depth - 1)}${']'.repeat(depth - 1)}}`;
  assert.doesNotThrow(() => custom(nested(16)));
  rejects(() => custom(nested(17)), '模板嵌套过深');
  rejects(() => custom(nested(5000)), '模板嵌套过深');
  assert.deepEqual(custom(`{"a":"${'['.repeat(50)}"}`), { a: '['.repeat(50) });
});

test('模板 16 KiB 边界按字节计算', () => {
  const limit = 16 * 1024;
  assert.deepEqual(custom('{}'.padEnd(limit)), {});
  rejects(() => custom('{}'.padEnd(limit + 1)), '模板过长');
  rejects(() => custom(`{"a":"${'中'.repeat(6000)}"}`), '模板过长');
});

test('结果 28 KiB 边界', () => {
  const room = 28 * 1024 - Buffer.byteLength('{"b":""}');
  const template = '{"b":"{{body}}"}';
  assert.equal(custom(template, { body: 'x'.repeat(room) }).b.length, room);
  rejects(() => custom(template, { body: 'x'.repeat(room + 1) }), '结果过长');
  rejects(() => custom(template, { body: '中'.repeat(10000) }), '结果过长');
  rejects(() => custom(template, { body: '"'.repeat(15000) }), '结果过长');
  rejects(() => custom(`{"b":"${'{{body}}'.repeat(1000)}"}`, { body: 'x'.repeat(100000) }), '结果过长');
  for (const preset of ['apprise', 'feishu']) {
    rejects(() => renderPayload({ preset }, { ...VARS, body: 'x'.repeat(28 * 1024) }), '结果过长');
  }
});

test('错误不泄露输入', () => {
  const secret = 'SECRETtoken';
  const bad = [
    `{"a":${secret}}`, `{"a":"{{${secret}}}"}`, `{"a":"{{secrettoken}}"}`,
    `{"${secret}{{title}}":1}`, `{"__proto__":"${secret}"}`, `["${secret}"]`,
  ];
  for (const template of bad) {
    assert.throws(() => custom(template, { title: secret }), (error) => {
      assert.doesNotMatch(`${error.message}${error.stack.split('\n')[0]}`, /secret/i);
      assert.match(error.message, /[\u4e00-\u9fff]/);
      assert.ok(error.message.length <= 20);
      return true;
    });
  }
});
