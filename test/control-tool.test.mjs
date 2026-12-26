// 控制工具不随插件分发。这里用假文件系统和假进程模拟 Windows，不运行任何外部程序。
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { readdir, readFile } from 'node:fs/promises';
import { PassThrough } from 'node:stream';
import { test } from 'node:test';

import { createControl } from '../src/control.mjs';
import { findTool, TOOL_SHA256, toolPath } from '../src/control-tool.mjs';
import { localBridge } from '../src/local-bridge.mjs';

const HOME = 'C:\\Users\\me';
const DIR = `${HOME}\\AppData\\Local\\OrcaNotifyBridge`;
const FILE = `${DIR}\\orca-notify.exe`;
const GOOD = Buffer.from('trusted tool');
const SHA = createHash('sha256').update(GOOD).digest('hex');
const NOW = 1_700_000_000_000;
const flush = () => new Promise((resolve) => { setImmediate(resolve); });
const missing = () => Object.assign(new Error('missing'), { code: 'ENOENT' });

/** content 为 null 表示未安装。 */
function fakeDisk(content = null) {
  const disk = { content, dirType: 'dir', fileType: 'file', size: undefined, reads: 0 };
  const info = (type, size) => ({ isDirectory: () => type === 'dir', isFile: () => type === 'file', size });
  disk.options = {
    platform: 'win32', env: { LOCALAPPDATA: `${HOME}\\AppData\\Local` }, home: HOME, sha256: SHA,
    async lstat(name) {
      assert.ok(name === DIR || name === FILE, name);
      if (disk.content === null) throw missing();
      return name === DIR ? info(disk.dirType) : info(disk.fileType, disk.size ?? disk.content.length);
    },
    async readFile(name) {
      assert.equal(name, FILE);
      disk.reads += 1;
      return disk.content;
    },
  };
  return disk;
}

function setup({ content = null, saved, platform = 'win32', runFails = [] } = {}) {
  const disk = fakeDisk(content);
  const executed = [];
  const children = [];
  const stored = new Map(saved ? [['quickControl', saved]] : []);
  let stopped = false;
  const bridge = localBridge({
    platform,
    locate: () => findTool({ ...disk.options, platform }),
    async run(file, args) {
      assert.equal(file, FILE);
      executed.push(...args);
      if (runFails.includes(args[0])) throw new Error('exit 1');
      return { stdout: 'Notify Bridge · 本机' };
    },
    launch(file, args) {
      assert.equal(file, FILE);
      executed.push(...args);
      const proc = Object.assign(new EventEmitter(), {
        stdout: new PassThrough(), stdin: new PassThrough(), kill() { this.killed = true; },
      });
      children.push(proc);
      proc.stdout.write('ready\n');
      return proc;
    },
  });
  const control = createControl({
    bridge, now: () => NOW, timers: { setTimeout: () => 0, clearTimeout() {} },
    storage: {
      get: async (key) => stored.get(key),
      set: async (key, value) => { stored.set(key, structuredClone(value)); },
    },
    stopped: () => stopped, busy: () => false, onMute() {}, publish() {},
    read: assert.fail, setEnabled: assert.fail, setPolicy: assert.fail,
  });
  return { disk, executed, children, stored, bridge, control, halt() { stopped = true; control.stop(); } };
}

test('插件目录不含 exe，可信 SHA256 与面板和工具文档一致', async () => {
  const root = new URL('../', import.meta.url);
  const found = [];
  async function walk(url) {
    for (const entry of await readdir(url, { withFileTypes: true })) {
      if (entry.name === '.git' || entry.name === 'node_modules') continue;
      if (entry.isDirectory()) await walk(new URL(`${entry.name}/`, url));
      else if (/\.exe$/i.test(entry.name)) found.push(entry.name);
    }
  }
  await walk(root);
  assert.deepEqual(found, []);
  assert.equal(TOOL_SHA256, '1a8a59370922debda84d8fc9f867c6b9284b9f94a9270580a97204973f995ebe');
  for (const name of ['panel/index.html', 'cli/README.md']) {
    assert.ok((await readFile(new URL(name, root), 'utf8')).includes(TOOL_SHA256), name);
  }
});

test('只使用当前用户的固定绝对路径', () => {
  assert.equal(toolPath({ LOCALAPPDATA: 'D:\\Data\\Local' }, HOME), 'D:\\Data\\Local\\OrcaNotifyBridge\\orca-notify.exe');
  assert.equal(toolPath({ PATH: 'C:\\evil' }, HOME), FILE);
  for (const LOCALAPPDATA of ['Local', '.\\Local', '\\\\server\\share', 'C:Local', 'C:\\a\\..\\b', 'C:\\a;b', '%TEMP%', 'C:\\%X%']) {
    assert.equal(toolPath({ LOCALAPPDATA }, HOME), null, LOCALAPPDATA);
  }
});

test('校验区分可用、未安装、内容不符、链接、过大、读取失败和非 Windows', async () => {
  const find = (change = {}, options = {}) => {
    const disk = Object.assign(fakeDisk(GOOD), change);
    return findTool({ ...disk.options, ...options });
  };
  assert.deepEqual(await find(), { state: 'ready', file: FILE });
  assert.deepEqual(await find({ content: null }), { state: 'missing' });
  assert.deepEqual(await find({ content: Buffer.from('other') }), { state: 'invalid' });
  assert.deepEqual(await find({ dirType: 'link' }), { state: 'invalid' });
  assert.deepEqual(await find({ fileType: 'link' }), { state: 'invalid' });
  assert.deepEqual(await find({}, { readFile: async () => { throw new Error('EACCES'); } }), { state: 'invalid' });
  assert.deepEqual(await find({}, { sha256: undefined }), { state: 'invalid' }); // 默认只信任原版
  const large = Object.assign(fakeDisk(GOOD), { size: 64 * 1024 * 1024 });
  assert.deepEqual(await findTool(large.options), { state: 'invalid' });
  assert.equal(large.reads, 0);
  assert.deepEqual(await find({}, { platform: 'linux', lstat: assert.fail }), { state: 'unsupported' });
});

test('未开启控制时，无论是否安装都不运行外部程序', async () => {
  for (const [content, installed, error] of [
    [null, false, /^$/], [GOOD, true, /^$/], [Buffer.from('other'), false, /未通过校验.*不影响通知/],
  ]) {
    const { control, executed } = setup({ content });
    assert.equal(await control.load(), true);
    assert.equal(control.snapshot().installed, installed);
    assert.match(control.snapshot().error, error);
    assert.equal(Boolean(await control.manage('check')), !installed);
    assert.deepEqual(executed, []);
  }
});

test('手动安装后重新检测、开启、检查和关闭，每次运行前都重新校验', async () => {
  const { control, disk, executed, children, stored } = setup();
  await control.load();
  assert.match(await control.manage('check'), /未检测到控制工具，不影响通知/);
  assert.match(await control.manage('enable'), /未检测到控制工具/);
  assert.equal(stored.has('quickControl'), false);

  disk.content = GOOD;
  assert.equal(await control.manage('check'), '');
  assert.deepEqual(executed, []);
  disk.reads = 0;
  assert.equal(await control.manage('enable'), '');
  assert.deepEqual(executed, ['--installed', '--bridge']);
  assert.equal(disk.reads, 2);
  assert.equal(control.snapshot().running, true);
  assert.equal(await control.manage('check'), '');
  assert.deepEqual(executed.slice(2), ['--installed', 'status']);
  assert.equal(disk.reads, 4);

  assert.equal(await control.manage('disable'), '');
  assert.equal(children[0].killed, true);
  assert.deepEqual(control.snapshot(),
    { enabled: false, installed: true, running: false, available: true, error: '', muteUntil: 0 });
  assert.equal(executed.length, 4);
});

test('升级后沿用已开启的控制、静音和已安装的原版工具', async () => {
  const saved = { enabled: true, muteUntil: NOW + 60_000 };
  const { control, executed, stored, halt, children } = setup({ content: GOOD, saved });
  assert.equal(await control.load(), true);
  assert.deepEqual(control.snapshot(),
    { enabled: true, installed: true, running: true, available: true, error: '', muteUntil: NOW + 60_000 });
  assert.deepEqual(executed, ['--installed', '--bridge']);
  assert.deepEqual(stored.get('quickControl'), saved);
  halt();
  assert.equal(children[0].killed, true);
});

test('已开启但工具缺失、不符或安装记录异常时说明原因，不启动管道，可关闭并保留静音', async () => {
  const saved = { enabled: true, muteUntil: NOW + 60_000 };
  for (const [options, message, ran] of [
    [{ content: null }, /未检测到控制工具/, []],
    [{ content: Buffer.from('other') }, /未通过校验/, []],
    [{ content: GOOD, runFails: ['--installed'] }, /安装记录或用户 PATH 异常/, ['--installed']],
  ]) {
    const { control, executed, stored } = setup({ ...options, saved });
    assert.equal(await control.load(), true); // 返回 false 才会暂停通知
    assert.match(control.snapshot().error, message);
    assert.match(control.snapshot().error, /不影响通知/);
    assert.equal(control.snapshot().running, false);
    assert.equal(await control.manage('disable'), '');
    assert.deepEqual(stored.get('quickControl'), { enabled: false, muteUntil: NOW + 60_000 });
    assert.deepEqual(executed, ran);
  }
});

test('运行期间工具被替换，重新检测会断开且不再运行它', async () => {
  const { control, disk, executed, children } = setup({ content: GOOD, saved: { enabled: true, muteUntil: 0 } });
  await control.load();
  disk.content = Buffer.from('other');
  const before = executed.length;
  assert.match(await control.manage('check'), /未通过校验/);
  assert.equal(children[0].killed, true);
  assert.equal(control.snapshot().running, false);
  assert.equal(executed.length, before);
});

test('非 Windows 不检测也不运行工具，可关闭以前开启的控制', async () => {
  const { control, disk, executed, stored } = setup({
    content: GOOD, platform: 'linux', saved: { enabled: true, muteUntil: 0 },
  });
  assert.equal(await control.load(), true);
  for (const action of ['check', 'enable']) assert.match(await control.manage(action), /仅支持 Windows.*不影响通知/);
  assert.equal(await control.manage('disable'), '');
  assert.deepEqual(stored.get('quickControl'), { enabled: false, muteUntil: 0 });
  assert.equal(disk.reads, 0);
  assert.deepEqual(executed, []);
});

test('插件不再提供安装或卸载操作', async () => {
  const { control, executed } = setup({ content: GOOD });
  await control.load();
  for (const action of ['install', 'uninstall', undefined]) {
    assert.match(await control.manage(action), /不支持该操作/);
  }
  assert.deepEqual(executed, []);
});

test('校验文件期间停止，不会再启动子进程', async () => {
  let release;
  const bridge = localBridge({
    platform: 'win32', launch: assert.fail, run: assert.fail,
    locate: () => new Promise((resolve) => { release = resolve; }),
  });
  const pending = bridge.start(assert.fail, assert.fail);
  await flush();
  bridge.stop();
  release({ state: 'ready', file: FILE });
  await assert.rejects(pending, /连接失败/);
  assert.equal(bridge.running(), false);
});
