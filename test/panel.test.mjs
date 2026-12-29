// 面板的静态检查，不需要浏览器。交互见 panel.browser.mjs。
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';

const read = (name) => readFile(new URL(`../panel/${name}`, import.meta.url), 'utf8');
const [html, js, css, i18n] = await Promise.all(['index.html', 'panel.js', 'panel.css', 'i18n.js'].map(read));
const all = (source, pattern) => [...source.matchAll(pattern)].map((match) => match[1]);
const ids = all(html, /\sid="([^"]+)"/g);

test('面板元素 id 唯一，脚本与 ARIA 引用都存在', () => {
  assert.equal(new Set(ids).size, ids.length);
  const references = [
    ...all(js, /\$\("([\w-]+)"\)/g),
    ...all(html, /\s(?:for|data-focus)="([^"]+)"/g),
    ...all(html, /\sdata-(?:open|view)="([^"]+)"/g).map((name) => `view-${name}`),
    ...all(html, /\saria-(?:controls|labelledby|describedby)="([^"]+)"/g).flatMap((value) => value.split(' ')),
    ...all(html, /<use href="#([^"]+)"/g),
  ];
  assert.deepEqual(references.filter((id) => !ids.includes(id)), []);
});

test('四个标签与页面一一对应，默认只显示概览', () => {
  const tabs = html.match(/<button[^>]*role="tab"[^>]*>/g);
  const pages = html.match(/<div[^>]*role="tabpanel"[^>]*>/g);
  assert.deepEqual(tabs.map((tag) => /aria-controls="page-(\w+)"/.exec(tag)[1]),
    ['overview', 'rules', 'message', 'service']);
  assert.deepEqual(tabs.map((tag) => tag.includes('aria-selected="true"')), [true, false, false, false]);
  assert.deepEqual(pages.map((tag) => / hidden/.test(tag)), [false, true, true, true]);
});

test('子页面只有七个，默认收起，各有入口、返回按钮和可聚焦的标题', () => {
  const names = ['policy', 'filters', 'bot', 'commands', 'items', 'content', 'style'];
  const views = [...html.matchAll(/<section id="view-(\w+)" class="view" aria-labelledby="([\w-]+)"( hidden)?>/g)];
  assert.deepEqual(views.map((match) => match[1]), names);
  assert.deepEqual(views.map((match) => match[3]), Array(7).fill(' hidden'));
  assert.deepEqual(all(html, /\sdata-open="([^"]+)"/g), names);
  assert.equal(html.match(/\sdata-back /g).length, 7);
  for (const [, name, title] of views) {
    assert.match(html, new RegExp(`id="open-${name}"[^>]*data-open="${name}"`));
    assert.match(html, new RegExp(`<h2 id="${title}" tabindex="-1">`));
    const owner = new RegExp(`\\b${name}: "(\\w+)"`).exec(/const VIEWS = \{([^}]*)\}/.exec(js)[1])[1];
    const start = html.indexOf(`id="page-${owner}"`);
    const next = html.indexOf('role="tabpanel"', start + 60);
    const at = html.indexOf(`id="view-${name}"`);
    assert.ok(at > start && at < next, `${name} 应在 ${owner} 页内`);
  }
});

test('Worker 设置只出现在 Orca Bot 子页，概览和规则首页没有', () => {
  const overview = html.slice(html.indexOf('id="page-overview"'), html.indexOf('id="page-rules"'));
  const rules = html.slice(html.indexOf('id="home-rules"'), html.indexOf('id="view-policy"'));
  for (const source of [overview, rules]) assert.doesNotMatch(source, /Worker|workers-/);
  assert.match(html.slice(html.indexOf('id="view-bot"'), html.indexOf('id="view-commands"')), /id="workers-mute"/);
});

test('插件与 package 版本一致', async () => {
  const [plugin, pack] = await Promise.all(['../orca-plugin.json', '../package.json']
    .map(async (name) => JSON.parse(await readFile(new URL(name, import.meta.url), 'utf8'))));
  assert.equal(plugin.version, '0.15.0');
  assert.equal(pack.version, plugin.version);
});

test('首屏和插件清单的默认文字为英文，不读取系统语言', async () => {
  assert.match(html, /<html lang="en">/);
  assert.match(html, /<main id="panel"[^>]* data-waiting>/);
  assert.match(css, /#panel\[data-waiting\] \{ visibility: hidden; \}/); // 中文原文在换成英文之前不显示
  assert.match(js, /i18n\.set\(i18n\.fromLocale\(""\)\);[^\n]*\n\s*watchLocale\(\);\n\s*load\(\);/);
  for (const source of [js, i18n]) assert.doesNotMatch(source, /navigator\.(?:language|userLanguage)/);

  const { contributes } = JSON.parse(await readFile(new URL('../orca-plugin.json', import.meta.url), 'utf8'));
  assert.doesNotMatch(JSON.stringify(contributes), /\p{Script=Han}/u);
});

test('面板没有内联脚本、内联样式或外部资源', () => {
  assert.doesNotMatch(html, /<style|\sstyle=|\son\w+=|<script(?![^>]*\ssrc=)/i);
  assert.deepEqual(all(html, /\s(?:src|href)="([^"#][^"]*)"/g).sort(), ['i18n.js', 'panel.css', 'panel.js']);
  assert.ok(html.indexOf('src="i18n.js"') < html.indexOf('src="panel.js"'));
  assert.doesNotMatch(css, /@import|url\(/i);
  for (const source of [js, i18n]) assert.doesNotMatch(source, /innerHTML|insertAdjacentHTML|\beval\(|new Function/);
  assert.doesNotMatch(i18n, /\bfetch\(|https?:\/\/|localStorage|sessionStorage/);
});

test('快捷命令模板固定为八条，仅使用既定控制动作', () => {
  assert.deepEqual(all(html, /\sdata-command="([^"]+)"/g), [
    'orca-notify status',
    'orca-notify on',
    'orca-notify off',
    'orca-notify mode always',
    'orca-notify mode orca',
    'orca-notify mode system',
    'orca-notify mute 1h',
    'orca-notify unmute',
  ]);
  const actions = new Set(all(js, /controlAction\("([a-z]+)"/g));
  assert.deepEqual([...actions].sort(), ['check', 'unmute']);
  assert.match(js, /enabled \? "enable" : "disable"/);
  assert.doesNotMatch(js, /navigator\.permissions/);
});

test('Orca Bot 页有三项专属静音，不混用全局开关，并可跳到全局的回复与字段', () => {
  const view = html.slice(html.indexOf('id="view-bot"'), html.indexOf('id="view-commands"'));
  assert.deepEqual(all(view, /<input id="([^"]+)"/g), ['replies-mute', 'workers-mute', 'attention-mute']);
  assert.deepEqual(all(view, /\sdata-bot="([^"]+)"/g), ['replies', 'workers', 'attention']);
  assert.doesNotMatch(view, /\sdata-(?:key|toggle)=/);
  assert.match(view, /id="bot-content"[^>]*data-go="message" data-view="content" data-focus="content-title"/);
  assert.match(view, /对所有 Bot 生效/);
  assert.match(view, /即时保存/);
  assert.match(view, /<span>静音提问与授权请求<\/span>/);
  assert.match(view, /全局设置/);
  assert.doesNotMatch(view, /实际效果|<details/);
});

test('事项通知在 Orca Bot 下的子页，八项分三组与心跳各自独立，间隔限 30 到 3600 秒，低频项默认收起', () => {
  const bot = html.slice(html.indexOf('id="view-bot"'), html.indexOf('id="view-commands"'));
  assert.match(bot, /id="open-items"[^>]*data-open="items"/);
  assert.match(js, /const PARENTS = \{ items: "bot" \}/);

  const start = html.indexOf('id="view-items"');
  const view = html.slice(start, html.indexOf('id="page-message"'));
  const groups = [...view.matchAll(/<section class="group" aria-labelledby="[\w-]+">([\s\S]*?)<\/section>/g)]
    .map(([, body]) => [/<h3 [^>]*>([^<]+)</.exec(body)[1], all(body, /\sdata-item="([^"]+)"/g)]);
  assert.deepEqual(groups, [
    ['需要我处理', ['choice', 'reply', 'assigned', 'snooze']],
    ['事项进展', ['created', 'done', 'canceled']],
    ['异常情况', ['usage']],
  ]);
  const flags = [...groups.flatMap(([, fields]) => fields), 'poll'];
  assert.deepEqual(all(view, /\sdata-item="([^"]+)"/g), flags);
  assert.deepEqual(all(view, /<input id="([^"]+)"/g), [...flags, 'interval'].map((field) => `item-${field}`));
  // 脚本中的八项与页面一致，类型只用于规则预设。
  const kinds = /const ITEM_KINDS = \{([\s\S]*?)\n {2}\};/.exec(js)[1];
  assert.deepEqual(Object.fromEntries([...kinds.matchAll(/^ {4}(\w+): \{ type: "(\w+)"/gm)].map(([, key, type]) => [key, type])), {
    choice: 'attention', reply: 'attention', assigned: 'attention', snooze: 'attention',
    created: 'success', done: 'success', canceled: 'cancelled', usage: 'attention',
  });
  assert.doesNotMatch(view, /\sdata-(?:key|toggle|bot)=|\schecked/);
  assert.match(view, /id="item-interval"[^>]*type="number" min="30" max="3600" step="1"/);
  const [, attributes, body] = /<details id="item-timing"([^>]*)>([\s\S]*?)<\/details>/.exec(view);
  assert.doesNotMatch(attributes, /\sopen\b/);
  assert.match(body, /id="item-poll"[\s\S]*id="item-interval"/);
  // 与 worker 约定的接口：每次只提交一个字段，复用现有的 notify.bot。
  assert.equal(js.match(/key: "itemSettings"/g).length, 1);
  assert.match(js, /request\("notify\.bot", \{ key: "itemSettings", field, value \}\)/);
});

test('事项通知帮助说明范围、查询时机、发送前核对和本机读取的内容', () => {
  const body = help('items-help');
  assert.match(body, /本机未暂停的 Bot[^<]*其他主机[^<]*跳过[\s\S]*“通知类型”开关和三项会话静音[^<]*互不影响/);
  assert.match(body, /总开关、临时静音、免打扰、发送策略和过滤[\s\S]*按 Bot 名称匹配/);
  assert.match(body, /规则预设仍按类型限制：创建和完成算“正常结束”，取消算“取消”，其余算“需要处理”/);
  assert.match(body, /关闭定时查询[^<]*会话更新后[^<]*done、waiting 或 blocked[^<]*打开面板、更改设置和重启插件都不会查询[^<]*漏掉[^<]*暂缓到期[^<]*推迟/);
  assert.match(body, /只在聊天中提问[^<]*没有事项信号/);
  assert.match(body, /发送前会再次核对/);
  assert.match(body, /Orca CLI[^<]*标题、问题和选项[\s\S]*“显示会话标题”[^<]*“读取本轮回复”[^<]*“显示回复与待处理内容”[^<]*备注和附件不会发送/);
  assert.match(body, /多人共享的 Bot[^<]*读取并触发通知[^<]*敏感内容[^<]*避免外发/);
});

const help = (id) => new RegExp(`<div id="${id}" class="help"[^>]*>([\\s\\S]*?)</div>`).exec(html)[1];

test('Bot 开关只朗读效果、风险和结果，不重复朗读帮助', () => {
  for (const [name, expected] of Object.entries({
    replies: ['effect-reply', 'replies-result'],
    workers: ['effect-worker', 'workers-result'],
    attention: ['effect-attention', 'attention-risk', 'attention-result'],
  })) {
    const described = new RegExp(`id="${name}-mute"[^>]*aria-describedby="([^"]+)"`).exec(html)[1];
    assert.deepEqual(described.split(' '), expected);
  }
  // 风险默认不在页面中，开启后才由脚本写入。
  assert.match(html, /<p id="attention-risk" class="notice" hidden><\/p>/);
  assert.match(js, /ATTENTION_RISK = "任务可能一直等你处理/);
});

test('Bot 帮助完整说明静音范围、归属判断和本机读取的内容', () => {
  const body = help('bot-help');
  assert.match(body, /默认关闭[^<]*跟随全局[^<]*所有 Orca Bot[^<]*不影响独立 Chat 和终端[^<]*无法确认归属时照常发送/);
  assert.match(body, /非 Home 工作区[^<]*手动打开的会话/);
  assert.match(body, /Bot Home[^<]*没有父会话/);
  assert.match(body, /父会话唯一、在同一主机/);
  assert.match(body, /orca worktree ps[\s\S]*提示词、回复和工具参数[\s\S]*已关闭回复摘要[\s\S]*不保存、不外发[\s\S]*三项都关闭时不查询/);
});

test('帮助按钮默认收起，位于所属页头，且不被其他控件引用', () => {
  const buttons = html.match(/<button[^>]*\sdata-help[^>]*>/g);
  const targets = buttons.map((tag) => /aria-controls="([^"]+)"/.exec(tag)[1]);
  assert.deepEqual(targets,
    ['policy-help', 'filters-help', 'bot-help', 'commands-help', 'items-help', 'content-help', 'style-help', 'service-help']);
  for (const [index, id] of targets.entries()) {
    assert.match(buttons[index], /type="button"/);
    assert.match(buttons[index], /aria-expanded="false"/);
    assert.match(buttons[index], /aria-label="[^"]*帮助"/);
    assert.match(html, new RegExp(`</button>\\s*</div>\\s*<div id="${id}" class="help" role="group" aria-label="[^"]+" hidden>`));
    assert.doesNotMatch(html, new RegExp(`aria-describedby="[^"]*\\b${id}\\b`));
    assert.doesNotMatch(help(id), /<(?:input|button|select|textarea)/);
  }
});

test('外发核对和平台提示默认隐藏，核对位于保存目标之前，不占用概览', () => {
  const overview = html.slice(html.indexOf('id="page-overview"'), html.indexOf('id="page-rules"'));
  // 只匹配 review 本身和 review- 开头的完整名称，不误伤 prefs-preview-title。
  assert.doesNotMatch(overview, /(?<![\w-])review(?![\w])|外发/);
  const service = html.slice(html.indexOf('id="page-service"'));
  const reviewIds = ids.filter((id) => /^review(?:-|$)/.test(id));
  assert.ok(reviewIds.length > 1);
  for (const id of reviewIds) assert.ok(service.includes(` id="${id}"`), `${id} 应在服务页内`);
  assert.match(html, /<div id="review"[^>]*aria-labelledby="review-title" hidden>/);
  assert.match(html, /<div id="platform-note"[^>]* hidden>/);
  const start = html.indexOf('id="page-service"');
  const review = html.indexOf('id="review"');
  assert.ok(start < review && review < html.indexOf('id="save"'));
});

test('偏好导入、重新发送和自动重试的确认框都默认隐藏，并可用 Esc 取消', () => {
  const table = /const CONFIRMS = \{([\s\S]*?)\n {2}\};/.exec(js)[1];
  const confirms = [...table.matchAll(/^ {4}"?([\w-]+)"?: "([\w-]+)",$/gm)].map(([, id, cancel]) => [id, cancel]);
  assert.deepEqual(confirms, [
    ['confirm', 'cancel-clear'], ['style-confirm', 'style-cancel-copy'], ['prefs-preview', 'prefs-cancel'],
    ['resend-confirm', 'resend-cancel'], ['auto-retry-confirm', 'auto-retry-cancel'],
  ]);
  for (const [id, cancel] of confirms) {
    assert.match(html, new RegExp(`<div id="${id}" class="confirm"[^>]* hidden>`));
    assert.ok(ids.includes(cancel), cancel);
  }
});

test('面板为全部检测支持代码提供文字，帮助说明各平台范围和所需工具', async () => {
  const source = await readFile(new URL('../src/desktop-idle.mjs', import.meta.url), 'utf8');
  const listed = /只返回固定代码：\s*\* ([a-z| ]+)。/.exec(source)[1].split(' | ');
  const table = /const IDLE_PROBLEMS = \{([\s\S]*?)\n {2}\};/.exec(js)[1];
  assert.deepEqual(all(table, /^ {4}([a-z]+): "/gm).sort(),
    [...listed.filter((code) => code !== 'ok'), 'legacy'].sort());
  const body = help('policy-help');
  assert.match(body, /Windows、macOS 和 Linux X11[^<]*GNOME Wayland 只支持操作系统不活跃[^<]*“永远发送”不限平台/);
  assert.match(body, /gdbus[\s\S]*xprintidle[\s\S]*xprop[\s\S]*不会自动安装[^<]*无法确认时不发送/);
});

test('常驻说明保持简短，详细规则在帮助中，快捷命令教程默认收起', () => {
  assert.match(html, /id="style-show-title-help"[^>]*>标题可能包含首条消息的片段。</);
  assert.match(html, /id="style-keyword-help"[^>]*>有关键词校验时请保留。请勿填写密钥。</);
  assert.match(html, /id="content-privacy"[^>]*>[^<]*发给已配置的服务[^<]*可能遗漏敏感信息。</);
  assert.match(help('style-help'), /各限 24 字/);
  assert.match(help('content-help'), /其他窗格的末条消息/);
  assert.match(help('service-help'), /每次保存都会关闭总开关/);
  assert.match(html, /模拟 · 已保存/);
  assert.match(html, /模拟 · 当前草稿/);
  const [, attributes, body] = /<details id="control-manual"([^>]*)>([\s\S]*?)<\/details>/.exec(html);
  assert.doesNotMatch(attributes, /\sopen\b/);
  assert.match(body, /id="control-guide"/);
  assert.equal(body.match(/\sdata-copy-command/g).length, 8);
});

test('服务页分开离线预览与联网测试，说明标签的路由作用，测试请求只带目标标识', () => {
  const service = html.slice(html.indexOf('id="page-service"'));
  assert.ok(service.indexOf('id="preview"') < service.indexOf('id="test-send"'));
  assert.match(service, /模拟 · 会联网/);
  assert.match(service, /id="test-send"[^>]*aria-describedby="test-hint test-note"/);
  assert.match(service, /id="tag-help"[^>]*>[^<]*留空时不发送 tag/);
  assert.match(help('service-help'), /离线生成[\s\S]*真正联网[^<]*不读取会话[^<]*不重试/);
  assert.equal(js.match(/request\("notify\.test"/g).length, 1);
  assert.match(js, /request\("notify\.test", \{ id \}\)/);
  assert.match(js, /不代表手机已收到/);
});

test('消息时间默认标为北京时间，可选电脑本地时间，静音用电脑本地时间，并兼容缺少 control 的快照', () => {
  assert.match(html, /<option value="beijing">北京时间（默认）<\/option>\s*<option value="local">电脑本地时间<\/option>/);
  // 样式变量和 JSON 变量两处说明一致。
  assert.equal(html.match(/<code>\{\{time\}\}<\/code> 北京时间</g).length, 2);
  assert.equal(html.match(/<code>\{\{localTime\}\}<\/code> 电脑本地时间，含 UTC 偏移</g).length, 2);
  assert.match(js, /（电脑本地时间）/);
  assert.match(js, /new Intl\.DateTimeFormat\(undefined/);
  assert.match(js, /value\?\.control === undefined/);
});
