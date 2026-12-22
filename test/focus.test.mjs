import assert from 'node:assert/strict';
import { test } from 'node:test';

import { desktopState } from '../src/focus.mjs';

const env = { SystemRoot: 'C:\\Windows', PSModulePath: 'C:\\ps7', TEMP: 'C:\\Temp' };

/** 模拟 execFile，记录调用并异步返回结果。 */
function fake(error, stdout = '') {
  const calls = [];
  const execFile = (file, args, options, callback) => {
    const call = { file, args, options, stdinEnded: false };
    calls.push(call);
    setImmediate(callback, error, stdout, '');
    return { stdin: { on() {}, end() { call.stdinEnded = true; } } };
  };
  return { calls, execFile };
}

test('非 Windows 返回 unknown 且不启动进程', async () => {
  for (const platform of ['linux', 'darwin']) {
    const { calls, execFile } = fake(null, 'active');
    assert.equal(await desktopState({ platform, env, execFile }), 'unknown');
    assert.equal(calls.length, 0);
  }
});

test('SystemRoot 缺失或不是绝对路径时不启动进程', async () => {
  for (const SystemRoot of [undefined, '', 'Windows', '\\\\server\\share']) {
    const { calls, execFile } = fake(null, 'active');
    assert.equal(await desktopState({ platform: 'win32', env: { SystemRoot }, execFile }), 'unknown');
    assert.equal(calls.length, 0);
  }
});

test('只接受预期的输出', async () => {
  const cases = [
    ['active\r\n', 'active'], ['inactive\r\n', 'inactive'], ['unknown\r\n', 'unknown'],
    ['', 'unknown'], ['active\r\ninactive', 'unknown'], ['Orca', 'unknown'],
  ];
  for (const [stdout, expected] of cases) {
    const { execFile } = fake(null, stdout);
    assert.equal(await desktopState({ platform: 'win32', env, execFile }), expected);
  }
});

test('超时、启动失败和同步异常都返回 unknown', async () => {
  const { execFile } = fake(new Error('timeout'), 'active');
  assert.equal(await desktopState({ platform: 'win32', env, execFile }), 'unknown');
  const throwing = () => { throw new Error('spawn'); };
  assert.equal(await desktopState({ platform: 'win32', env, execFile: throwing }), 'unknown');
});

test('以隐藏、短超时方式启动系统 PowerShell 5.1', async () => {
  const { calls, execFile } = fake(null, 'inactive');
  await desktopState({ platform: 'win32', env, execFile, hostPid: 42 });
  await desktopState({ platform: 'win32', env, execFile, hostPid: null });
  const [first, second] = calls;

  assert.equal(first.file, 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe');
  assert.deepEqual(first.args.slice(0, -1), ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command']);
  assert.equal(first.options.windowsHide, true);
  assert.equal(first.options.shell, false);
  assert.ok(first.options.timeout > 0 && first.options.timeout <= 5000);
  assert.equal(first.stdinEnded, true);

  assert.equal(first.options.env.PSModulePath, undefined);
  assert.equal(first.options.env.TEMP, 'C:\\Temp');
  assert.equal(first.options.env.ORCA_NOTIFY_HOST_PID, '42');
  assert.equal('ORCA_NOTIFY_HOST_PID' in second.options.env, false);
  assert.deepEqual(first.args, second.args); // 脚本固定，不拼接任何输入
});

test('脚本包含所需检查，且不读取窗口文字', async () => {
  const { calls, execFile } = fake(null, 'active');
  await desktopState({ platform: 'win32', env, execFile });
  const script = calls[0].args.at(-1);
  for (const api of ['GetForegroundWindow', 'GetWindowThreadProcessId', 'IsIconic', 'IsWindowVisible']) {
    assert.ok(script.includes(api), api);
  }
  assert.doesNotMatch(script, /GetWindowText|MainWindowTitle|WM_GETTEXT/i);
});
