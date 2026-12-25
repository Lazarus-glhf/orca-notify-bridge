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
    ...all(html, /\s(?:for|data-focus|data-jump)="([^"]+)"/g),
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

test('面板说明使用电脑本地时间，并兼容缺少 control 的快照', () => {
  assert.doesNotMatch(html, /北京时间/);
  assert.match(html, /电脑本地时间/);
  assert.match(js, /new Intl\.DateTimeFormat\(undefined/);
  assert.match(js, /value\?\.control === undefined/);
});
