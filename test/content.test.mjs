import assert from 'node:assert/strict';
import { test } from 'node:test';

import { DEFAULT_CONTENT, analyzeReply, normalizeContent } from '../src/content.mjs';

const ON = { ...DEFAULT_CONTENT, enabled: true };
const EMPTY = { reply: '', summary: '', question: '', conclusion: '', topic: '', replyStatus: '' };
const analyze = (text, options = {}, kind = 'success') => analyzeReply(text, { ...ON, ...options }, kind);

const REGRESSION = [
  '类型转换是既有低风险问题。HTSweepableActor.h:31 只面向混合模式和单机。',
  '所以我的结论是：就代码审查而言，这两个文件可以先不改，但还没有编译和实测。',
  '',
  '需要你确认：这个清扫目标会不会用在普通联机关卡里？会的话，每个客户端会各自结算和销毁，需要先改设计；不会的话，就按现状继续。',
].join('\n');

// ---- 设置 ----

test('默认设置冻结且有效，返回独立副本', () => {
  assert.ok(Object.isFrozen(DEFAULT_CONTENT));
  const copy = normalizeContent(DEFAULT_CONTENT);
  assert.deepEqual(copy, DEFAULT_CONTENT);
  assert.notEqual(copy, DEFAULT_CONTENT);
  for (const maxChars of [50, 1000]) assert.equal(normalizeContent({ ...ON, maxChars }).maxChars, maxChars);
  assert.equal(normalizeContent({ ...ON, mode: 'excerpt' }).mode, 'excerpt');
});

test('缺少、多余或类型错误的字段被拒绝，错误文案固定', () => {
  const { showTime, ...missing } = ON;
  const throwing = new Proxy({}, { ownKeys() { throw new Error('PRIVATE'); } });
  for (const input of [undefined, null, 'x', 1, [], {}, missing, { ...ON, extra: 1 }, throwing]) {
    assert.throws(() => normalizeContent(input), { message: '通知内容格式无效' });
  }
  for (const mode of ['', 'RULES', 'toString', null, ['rules']]) {
    assert.throws(() => normalizeContent({ ...ON, mode }), { message: '内容提取方式无效' });
  }
  for (const maxChars of [49, 1001, 50.5, '300', NaN, Infinity, null]) {
    assert.throws(() => normalizeContent({ ...ON, maxChars }), { message: '内容长度须为 50 至 1000 的整数' });
  }
  for (const key of Object.keys(ON).filter((name) => typeof ON[name] === 'boolean')) {
    for (const value of [0, 'true', null, undefined]) {
      assert.throws(() => normalizeContent({ ...ON, [key]: value }), { message: '内容开关无效' });
    }
  }
});

// ---- 开关与输入边界 ----

test('关闭、非成功事件、设置无效或文本缺失时完全为空', () => {
  assert.deepEqual(analyzeReply(REGRESSION, DEFAULT_CONTENT, 'success'), EMPTY);
  assert.deepEqual(analyze(REGRESSION, { showSummary: false }), EMPTY);
  assert.deepEqual(analyzeReply(REGRESSION, null, 'success'), EMPTY);
  for (const kind of ['attention', 'failure', 'cancelled', 'neutral', undefined]) {
    assert.deepEqual(analyzeReply(REGRESSION, ON, kind), EMPTY);
  }
  for (const text of [undefined, null, 1, {}, [], '', ' \n\t', '---', '😀']) {
    assert.deepEqual(analyze(text), EMPTY);
  }
});

test('过长文本整体放弃', () => {
  assert.notDeepEqual(analyze('好'.repeat(20_000)), EMPTY);
  assert.deepEqual(analyze('好'.repeat(20_001)), EMPTY);
});

// ---- 回归 ----

test('回归：结论、未验证情况和待确认问题分开返回', () => {
  const result = analyze(REGRESSION);
  assert.equal(result.replyStatus, '待你确认');
  assert.equal(result.topic, 'HTSweepableActor');
  assert.equal(result.conclusion, '就代码审查而言，这两个文件可以先不改，但还没有编译和实测。');
  assert.ok(result.summary.startsWith(result.conclusion));
  assert.doesNotMatch(result.summary, /联机关卡|会的话/);
  assert.equal(result.question, REGRESSION.split('\n').at(-1));
  assert.match(result.reply, /^类型转换是既有低风险问题。HTSweepableActor\.h:31/);
});

test('问题优先与状态判定互相独立', () => {
  const noQuestion = analyze(REGRESSION, { prioritizeQuestion: false });
  assert.equal(noQuestion.question, '');
  assert.equal(noQuestion.replyStatus, '待你确认');
  const noStatus = analyze(REGRESSION, { detectStatus: false });
  assert.equal(noStatus.replyStatus, '');
  assert.match(noStatus.question, /联机关卡/);
});

test('excerpt 模式的摘要就是原文摘录', () => {
  const result = analyze(REGRESSION, { mode: 'excerpt' });
  assert.equal(result.summary, result.reply);
  assert.match(result.summary, /^类型转换/);
});

// ---- 问题识别 ----

test('识别最后一段中需要用户决定的问题', () => {
  for (const text of [
    '改好了。\n\n要不要我现在提交？',
    '有两种做法。\n\n你希望用方案 A 还是方案 B？',
    '需要你确认后我再继续。',
    '请确认是否删除旧接口。',
    'Two options exist.\n\nShould I continue with the first one?',
    '## 需要你确认\n\n是否保留旧接口？',
  ]) {
    const result = analyze(text);
    assert.equal(result.replyStatus, '待你确认', text);
    assert.notEqual(result.question, '', text);
  }
});

test('冒号引导的选项与问题一起保留', () => {
  const { question } = analyze('需要你选择：\n\n1. 保留旧接口\n2. 删除旧接口');
  assert.match(question, /保留旧接口.*删除旧接口/);
});

test('反问、问候、否定、自问自答和引用不算提问', () => {
  for (const text of [
    '难道你要我重写一遍吗？',
    '还有什么需要我帮忙的吗？',
    '如果需要，请告诉我。',
    '有问题请你告诉我。',
    '不需要你确认，按现状继续即可。',
    '无需用户确认。',
    '没有需要你确认的内容。',
    '是否需要迁移？不需要，结构没有变化。',
    '为什么会这样？因为缓存过期。',
    '页面会显示“是否继续？”这句话。',
    '命令会输出 `是否继续？` 字样。',
    '说明如下。\n\n> 需要你确认：是否继续？',
    '说明如下。\n\n```\n需要你确认：是否继续？\n```',
    '要不要我提交？\n\n这一点已经在上次讨论过。',
  ]) {
    const result = analyze(text);
    assert.equal(result.question, '', text);
    assert.notEqual(result.replyStatus, '待你确认', text);
  }
});

// ---- 状态 ----

test('只有明确完成才显示已完成', () => {
  for (const text of [
    '任务已完成，全部测试通过。', '所有修改已完成。', '已修复登录跳转，测试 12 个通过，0 失败。',
    'The task is complete.',
  ]) assert.equal(analyze(text).replyStatus, '已完成', text);
});

test('未完成、未验证或不确定时只算已回复', () => {
  for (const text of [
    '任务未完成。', '修改已完成，但还没有编译。', '已完成第一步。', '已完成 80%。',
    '修改已完成，尚未验证。', '已修复，测试 10 失败。', '任务已完成的提示会显示在顶部。',
    '界面显示“任务已完成”。', '这个函数负责读取配置。', 'The task is not complete.',
    '任务已完成。\n\n| 项目 | 情况 |\n| 实测 | 未运行 |',
  ]) assert.equal(analyze(text).replyStatus, '已回复', text);
});

// ---- 摘要与主题 ----

test('摘要优先结论，并带上风险和验证情况', () => {
  const { summary, conclusion } = analyze(
    '先看了调用关系。\n结论：缓存键写错了。\n有风险的是旧数据无法读取。\n单元测试通过。',
  );
  assert.equal(conclusion, '缓存键写错了。');
  assert.equal(summary, '缓存键写错了。有风险的是旧数据无法读取。单元测试通过。');
  assert.equal(analyze('## 结论\n\n接口可以保留。').conclusion, '接口可以保留。');
});

test('没有标记时摘要回退原文，只有问题时不重复', () => {
  const plain = analyze('这个函数读取配置。它会缓存结果。');
  assert.equal(plain.summary, '这个函数读取配置。它会缓存结果。');
  assert.equal(plain.conclusion, '');
  const asking = analyze('要不要我现在提交？');
  assert.equal(asking.summary, '');
  assert.equal(asking.question, '要不要我现在提交？');
});

test('主题只取原文写明的内容，最长 24 个字符', () => {
  assert.equal(analyze('主题：订单导出，已整理。').topic, '订单导出');
  assert.equal(analyze('## 订单导出\n\n内容如上。').topic, '订单导出');
  assert.equal(analyze('这里没有明确的标识。').topic, '');
  assert.equal(analyze('用 JavaScript 写的。').topic, '');
  assert.equal([...analyze(`主题：${'长'.repeat(40)}`).topic].length, 24);
});

test('带参数的命令不作主题，同样位置的类名仍保留', () => {
  for (const text of ['执行命令：ShowFrameStats 1。', 'Then run ShowFrameStats 0.', '打开 ShowFrameStats true 再看。',
    '用 ShowFrameStats 1 处理异常帧。']) assert.equal(analyze(text).topic, '', text);
  for (const text of ['用 OrderExporter 处理 3 个文件。', '运行 OrderExporter 2 次，结果一致。',
    '运行 ShowFrameStats 1 后，OrderExporter 恢复正常。']) assert.equal(analyze(text).topic, 'OrderExporter', text);
});

test('各字段分别限长，不拆开 emoji', () => {
  const long = analyze(`结论：${'😀好'.repeat(200)}。\n\n需要你确认：${'是否保留'.repeat(60)}？`, { maxChars: 50 });
  for (const key of ['reply', 'summary', 'question', 'conclusion']) {
    assert.equal([...long[key]].length, 50, key);
    assert.ok(long[key].endsWith('…'), key);
    assert.ok(long[key].isWellFormed(), key);
  }
});

// ---- 安全 ----

// 样本分段拼接，避免触发仓库的密钥扫描。
const SECRETS = {
  私钥: ['-----BEGIN ', 'PRIVATE KEY-----'],
  JWT: ['eyJ', 'hbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.c2ln'],
  OpenAI: ['sk', '-proj-abcdefghijklmnop'],
  GitHub: ['gh', 'p_abcdefghijklmnopqrst'],
  AWS: ['AKIA', 'ABCDEFGHIJKLMNOP'],
  认证头: ['Author', 'ization: Basic abc'],
  Bearer: ['Bear', 'er abcdef123456'],
  环境变量: ['DB_PASS', 'WORD=hunter'],
  中文密码: ['密码', '：hunter'],
  无分隔符密码: ['password ', 'hunter22'],
  全角: ['ｐａｓｓｗｏｒｄ', '＝hunter'],
  零宽拆分: ['s\u200bk', '-abcdefghijklmnop'],
  加粗拆分: ['s**k**', '-abcdefghijklmnop'],
  网址账号: ['https://user', ':pw@example.com/'],
  邮箱: ['someone', '@example.com'],
  手机号: ['138', '0013 8000'],
  身份证: ['11010519491231', '002X'],
  银行卡: ['6222 0000 ', '0000 0000'],
  内网地址: ['10.0', '.0.12'],
  随机串: ['0123456789abcdef', '0123456789abcdef'],
};

test('任何位置出现凭据或隐私信息时整段放弃', () => {
  for (const [name, parts] of Object.entries(SECRETS)) {
    const secret = parts.join('');
    for (const text of [
      `任务已完成。${secret}`,
      `任务已完成。\n\n\`\`\`\n${secret}\n\`\`\``,
      `${'前文。'.repeat(400)}\n${secret}`, // 位于截断范围之外
    ]) assert.deepEqual(analyze(text, { maxChars: 50 }), EMPTY, name);
  }
});

test('普通技术文字不会被当成凭据', () => {
  for (const text of ['已修复 token 刷新问题。', 'task-management-system 可以启动。', '版本 1.4.277 可用。']) {
    assert.notEqual(analyze(text).reply, '', text);
  }
});

test('剔除代码、引用、链接、提及、标签、变量和控制字符', () => {
  const { reply } = analyze([
    '# 说明', '正文**开始**\u0007 [文档](https://example.com/a) ![图](x.png) https://example.com/b',
    '@所有人 @someone <at id="all">标签</at> &lt; {{title}} ${HOME}', '- [x] 列表项',
    '', '> 引用内容', '延续引用', '', '```js', 'codeBlock()', '```', '', '    indentedCode()',
    '', '| 表格 |', '', '<!-- 注释', '跨行 -->', '结尾。', '', '~~~', '未闭合代码',
  ].join('\n'));
  for (const kept of ['说明', '正文开始', '文档', '标签', '列表项', '结尾。']) assert.ok(reply.includes(kept), kept);
  assert.doesNotMatch(
    reply,
    /https?:|example|x\.png|所有人|someone|[@<>&{}*`#\n\u0007]|title|HOME|引用|codeBlock|indentedCode|表格|注释|跨行|未闭合/,
  );
});

test('路径只保留文件名，用户目录名不外泄', () => {
  for (const path of [
    '/home/alice/proj/content.mjs', 'C:\\Users\\alice\\proj\\content.mjs', '~/alice/content.mjs',
    'src/alice/content.mjs', '/Users/爱丽丝alice/content.mjs',
  ]) {
    const { reply } = analyze(`已修改 ${path} 文件。`);
    assert.match(reply, /content\.mjs/, path);
    assert.doesNotMatch(reply, /alice|爱丽丝|Users|home|src|[\\/~]/, path);
  }
  for (const path of ['/home/alice', '/home/alice.w', 'C:\\Users\\alice', '/etc/nginx/alice']) {
    assert.doesNotMatch(analyze(`目录是 ${path} 这里。`).reply, /alice/, path);
  }
  assert.match(analyze('测试 3/5 通过，CI/CD 正常。').reply, /3\/5 通过，CI\/CD/);
});

test('清理后重新拼成的链接、提及或标签不会输出', () => {
  for (const text of [
    'htt<b></b>ps://example.com 说明', 'ｈｔｔｐｓ：／／example.com 说明', '＠ａｌｌ 说明', '<<b>script>说明',
  ]) {
    for (const value of Object.values(analyze(text))) {
      assert.doesNotMatch(value.normalize('NFKC'), /:\/\/|@\s*all|<\s*script/i, text);
    }
  }
});

test('所有字段都是单行文本', () => {
  for (const value of Object.values(analyze(REGRESSION.replaceAll('\n', '\r\n')))) {
    assert.equal(typeof value, 'string');
    assert.doesNotMatch(value, /[\r\n\t\u2028\u2029]/);
  }
});

test('极端重复输入不会造成长时间回溯', () => {
  for (const unit of [
    'a', ' ', '*', '`', '[', '](', '<', '<!--', '/', '\\', '@', '-', '_ ', '1', '1.', 'a.', '“', '"', '？', '）',
    '{{', 'eyJ-', '://', 'token ', 'basic ', '请你', '已', 'a@a.', '~', '~/', '\n', '> ', '好。', '好：\n\n',
  ]) {
    const text = unit.repeat(Math.floor(20_000 / unit.length));
    const start = performance.now();
    analyze(text);
    analyze(`${text.slice(0, 19_990)}\n\n完成。`);
    assert.ok(performance.now() - start < 2000, JSON.stringify(unit));
  }
});
