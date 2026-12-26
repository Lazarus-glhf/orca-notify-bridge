// 面板的静态检查，不需要浏览器。交互见 panel.browser.mjs。
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';

const read = (name) => readFile(new URL(`../panel/${name}`, import.meta.url), 'utf8');
const [html, js, css] = await Promise.all(['index.html', 'panel.js', 'panel.css'].map(read));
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

test('二级页面只有五个，默认收起，各有入口、返回按钮和可聚焦的标题', () => {
  const views = [...html.matchAll(/<section id="view-(\w+)" class="view" aria-labelledby="([\w-]+)"( hidden)?>/g)];
  assert.deepEqual(views.map((match) => match[1]), ['policy', 'bot', 'commands', 'content', 'style']);
  assert.deepEqual(views.map((match) => match[3]), Array(5).fill(' hidden'));
  assert.deepEqual(all(html, /\sdata-open="([^"]+)"/g), ['policy', 'bot', 'commands', 'content', 'style']);
  assert.equal(html.match(/\sdata-back /g).length, 5);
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
  assert.equal(plugin.version, '0.11.0');
  assert.equal(pack.version, plugin.version);
});

test('面板没有内联脚本、内联样式或外部资源', () => {
  assert.doesNotMatch(html, /<style|\sstyle=|\son\w+=|<script(?![^>]*\ssrc=)/i);
  assert.deepEqual(all(html, /\s(?:src|href)="([^"#][^"]*)"/g).sort(), ['panel.css', 'panel.js']);
  assert.doesNotMatch(css, /@import|url\(/i);
  assert.doesNotMatch(js, /innerHTML|insertAdjacentHTML|\beval\(|new Function/);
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
  assert.deepEqual([...actions].sort(), ['check', 'install', 'uninstall', 'unmute']);
  assert.match(js, /enabled \? "enable" : "disable"/);
  assert.doesNotMatch(js, /navigator\.permissions/);
});

test('Orca Bot 页说明静音范围和本机读取的内容', () => {
  assert.match(html, /id="workers-mute"[^>]*aria-describedby="workers-help workers-scope workers-privacy workers-result"/);
  assert.match(html, /id="workers-help"[^>]*>默认关闭[^<]*“需要处理”都会保留/);
  assert.match(html, /id="workers-scope"[^>]*>[^<]*非 Home 工作区[^<]*手动打开的会话[^<]*无法确认归属时照常发送/);
  assert.match(html, /id="workers-privacy"[\s\S]*?orca worktree ps[\s\S]*?提示词、回复和工具参数[\s\S]*?已关闭回复摘要[\s\S]*?不保存、不外发/);
});

test('面板说明使用电脑本地时间，并兼容缺少 control 的快照', () => {
  assert.doesNotMatch(html, /北京时间/);
  assert.match(html, /电脑本地时间/);
  assert.match(js, /new Intl\.DateTimeFormat\(undefined/);
  assert.match(js, /value\?\.control === undefined/);
});
