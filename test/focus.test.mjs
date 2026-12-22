import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { test } from 'node:test';

import { startMonitor } from '../src/focus.mjs';

const env = { SystemRoot: 'C:\\Windows', PSModulePath: 'C:\\ps7', TEMP: 'C:\\Temp' };
const START = 1_800_000_000_000;

/** 手动推进的时钟。 */
function fakeClock() {
  let time = START;
  let nextId = 1;
  const timers = new Map();
  return {
    timers,
    now: () => time,
    setTimeout(callback, ms) {
      const id = nextId++;
      timers.set(id, { at: time + ms, callback });
      return id;
    },
    clearTimeout: (id) => { timers.delete(id); },
    jump(ms) { time += ms; },
    advance(ms) {
      const end = time + ms;
      while (true) {
        const due = [...timers].filter(([, t]) => t.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
        if (!due) break;
        timers.delete(due[0]);
        time = Math.max(time, due[1].at);
        due[1].callback();
      }
      time = end;
    },
  };
}

/** 启动一个使用假进程的监听；behavior 可让 spawn 抛错。 */
function setup(t, mode = 'orca', { behavior, onSample, ...options } = {}) {
  const clock = fakeClock();
  const children = [];
  const samples = [];
  const spawn = (file, args, spawnOptions) => {
    behavior?.();
    const child = new EventEmitter();
    child.stdout = new EventEmitter();
    child.stdout.setEncoding = () => {};
    child.stdout.destroy = () => { child.destroyed = true; };
    child.kill = () => { child.killed = true; };
    Object.assign(child, { file, args, options: spawnOptions, killed: false, destroyed: false });
    child.send = (text) => child.stdout.emit('data', text);
    child.frame = (idleMs, at = clock.now()) => child.send(`${at} ${idleMs}\n`);
    children.push(child);
    return child;
  };
  const stop = startMonitor(mode, (sample) => {
    samples.push(sample);
    onSample?.(sample);
  }, {
    platform: 'win32', env, spawn, parentPid: 42, electron: true,
    now: clock.now, setTimeout: clock.setTimeout, clearTimeout: clock.clearTimeout, ...options,
  });
  t.after(stop);
  return { clock, children, samples, stop };
}

test('非 Windows 或 SystemRoot 无效时异步返回一次 null，不启动进程', async (t) => {
  const cases = [
    { platform: 'linux' }, { platform: 'darwin' },
    ...[undefined, '', 'Windows', '\\\\server\\share'].map((SystemRoot) => ({ env: { SystemRoot } })),
  ];
  for (const options of cases) {
    const { clock, children, samples } = setup(t, 'orca', options);
    assert.deepEqual(samples, []);
    await Promise.resolve();
    assert.deepEqual(samples, [null]);
    clock.advance(600_000);
    assert.equal(children.length, 0);
    assert.deepEqual(samples, [null]);
  }
});

test('在首个回调前停止则不再回调', async (t) => {
  const { samples, stop } = setup(t, 'orca', { platform: 'linux' });
  stop();
  await Promise.resolve();
  assert.deepEqual(samples, []);
});

test('参数无效时抛出 TypeError', () => {
  assert.throws(() => startMonitor('other', () => {}), TypeError);
  assert.throws(() => startMonitor('orca'), TypeError);
});

test('以隐藏方式启动系统 PowerShell 5.1，脚本固定', (t) => {
  const first = setup(t, 'orca');
  first.clock.advance(0);
  const second = setup(t, 'system', { electron: false });
  second.clock.advance(0);
  const [a] = first.children;
  const [b] = second.children;

  assert.equal(a.file, 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe');
  assert.deepEqual(a.args.slice(0, -1), ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command']);
  assert.equal(a.options.windowsHide, true);
  assert.equal(a.options.shell, false);
  assert.deepEqual(a.options.stdio, ['ignore', 'pipe', 'ignore']);
  assert.deepEqual(a.options.env, {
    SystemRoot: 'C:\\Windows', TEMP: 'C:\\Temp',
    ORCA_NOTIFY_MODE: 'orca', ORCA_NOTIFY_PARENT_PID: '42', ORCA_NOTIFY_ELECTRON: '1',
  });
  assert.equal(b.options.env.ORCA_NOTIFY_MODE, 'system');
  assert.equal('ORCA_NOTIFY_ELECTRON' in b.options.env, false);
  assert.deepEqual(a.args, b.args); // 不拼接任何输入
});

test('脚本只使用所需 API，不读取窗口文字、按键、坐标或进程列表', (t) => {
  const { clock, children } = setup(t);
  clock.advance(0);
  const script = children[0].args.at(-1);
  for (const api of ['GetLastInputInfo', 'GetForegroundWindow', 'GetWindowThreadProcessId',
    'GetTickCount64', 'WaitForSingleObject', 'IsIconic', 'IsWindowVisible']) {
    assert.ok(script.includes(api), api);
  }
  assert.doesNotMatch(script,
    /GetWindowText|MainWindowTitle|WM_GETTEXT|GetAsyncKeyState|GetKeyState|GetCursorPos|SetWindowsHook|Get-Process|GetProcesses|EnumProcesses/i);
  assert.match(script, /^'@$/m); // here-string 结束符必须顶格
});

test('原样传递采样时刻，支持分块、合并和 CRLF', (t) => {
  const { clock, children, samples } = setup(t);
  clock.advance(0);
  const [child] = children;
  child.send(`${START - 20} 12`);
  assert.deepEqual(samples, []);
  child.send(`34\r\n${START - 10} 0\n`);
  assert.deepEqual(samples, [{ idleMs: 1234, at: START - 20 }, { idleMs: 0, at: START - 10 }]);
});

test('格式异常的输出返回 null 并终止子进程', (t) => {
  for (const text of ['unknown\n', '\n', `${START}\n`, `${START} -1\n`, `${START} 1.5\n`,
    `${START} 1 2\n`, 'x'.repeat(100)]) {
    const { clock, children, samples } = setup(t);
    clock.advance(0);
    children[0].send(text);
    assert.deepEqual(samples, [null], JSON.stringify(text));
    assert.equal(children[0].killed, true);
  }
});

test('积压的旧帧和时刻异常的帧被丢弃，不终止子进程', (t) => {
  const { clock, children, samples } = setup(t);
  clock.advance(0);
  const [child] = children;
  child.frame(100, START - 60_000);
  child.frame(100, START + 60_000);
  child.frame(7);
  assert.deepEqual(samples, [{ idleMs: 7, at: START }]);
  assert.equal(child.killed, false);
});

test('启动无输出或中途静默时超时，持续有帧则不超时', (t) => {
  const { clock, children, samples } = setup(t);
  clock.advance(0);
  clock.advance(29_000);
  assert.deepEqual(samples, []);
  clock.advance(1000);
  assert.deepEqual(samples, [null]);
  assert.equal(children[0].killed, true);
  assert.equal(children[0].destroyed, true);

  clock.advance(2000);
  assert.equal(children.length, 2);
  for (let i = 0; i < 30; i += 1) {
    clock.advance(1000);
    children[1].frame(i);
  }
  assert.equal(children[1].killed, false);
  clock.advance(6000);
  assert.equal(children[1].killed, true);
  assert.equal(samples.at(-1), null);
});

test('休眠唤醒造成的一次时间跳跃不会误判超时', (t) => {
  const { clock, children, samples } = setup(t);
  clock.advance(0);
  children[0].frame(1);
  clock.jump(3_600_000);
  clock.advance(0);
  assert.equal(children[0].killed, false);
  children[0].frame(3_600_000);
  assert.equal(samples.includes(null), false);
});

test('同步启动失败、error 和 exit 都返回 null，单次故障只计一次', (t) => {
  const throwing = setup(t, 'orca', { behavior() { throw new Error('spawn'); } });
  throwing.clock.advance(0);
  assert.deepEqual(throwing.samples, [null]);

  const { clock, children, samples } = setup(t);
  clock.advance(0);
  children[0].emit('error', new Error('ENOENT'));
  children[0].emit('exit', 1);
  children[0].frame(5);
  assert.deepEqual(samples, [null]);
  assert.equal(clock.timers.size, 1);
});

test('重试间隔翻倍且有上限，稳定运行后重置', (t) => {
  const { clock, children } = setup(t);
  clock.advance(0);
  for (const wait of [2, 4, 8, 16, 32, 64, 128, 256, 300, 300]) {
    const count = children.length;
    children.at(-1).emit('exit', 1);
    clock.advance(wait * 1000 - 1);
    assert.equal(children.length, count, `${wait}s`);
    clock.advance(1);
    assert.equal(children.length, count + 1, `${wait}s`);
  }
  for (let i = 0; i < 60; i += 1) {
    clock.advance(1000);
    children.at(-1).frame(i);
  }
  const count = children.length;
  children.at(-1).emit('exit', 1);
  clock.advance(2000);
  assert.equal(children.length, count + 1);
});

test('停止会同步清理子进程和定时器，可重复调用，迟到事件无影响', (t) => {
  const { clock, children, samples, stop } = setup(t);
  clock.advance(0);
  stop();
  stop();
  const [child] = children;
  assert.equal(child.killed, true);
  assert.equal(child.destroyed, true);
  assert.equal(clock.timers.size, 0);
  child.frame(1);
  child.emit('error', new Error('late'));
  child.stdout.emit('error', new Error('late'));
  child.emit('exit', null);
  clock.advance(600_000);
  assert.deepEqual(samples, []);
  assert.equal(children.length, 1);
});

test('等待重试时停止、以及在 null 回调中停止，都不再重启', (t) => {
  const waiting = setup(t);
  waiting.clock.advance(0);
  waiting.children[0].emit('exit', 1);
  waiting.stop();
  assert.equal(waiting.clock.timers.size, 0);

  let stop;
  const inside = setup(t, 'orca', { onSample: () => stop() });
  stop = inside.stop;
  inside.clock.advance(0);
  inside.children[0].emit('exit', 1);
  assert.equal(inside.clock.timers.size, 0);
});

test('回调中停止后，同一块中的后续帧不再传递', (t) => {
  let stop;
  const { clock, children, samples, stop: stopMonitor } = setup(t, 'orca', { onSample: () => stop() });
  stop = stopMonitor;
  clock.advance(0);
  children[0].send(`${START} 1\n${START} 2\n`);
  assert.deepEqual(samples, [{ idleMs: 1, at: START }]);
});

test('回调抛错不影响后续采样', (t) => {
  const { clock, children, samples } = setup(t, 'orca', { onSample() { throw new Error('callback'); } });
  clock.advance(0);
  children[0].frame(1);
  children[0].frame(2);
  assert.equal(samples.length, 2);
  assert.equal(children[0].killed, false);
});

test('重复启动会停止旧监听，旧 stop 不影响新监听', (t) => {
  const first = setup(t, 'orca');
  first.clock.advance(0);
  const second = setup(t, 'system');
  second.clock.advance(0);
  assert.equal(first.children[0].killed, true);
  assert.equal(first.clock.timers.size, 0);
  first.stop();
  second.children[0].frame(3);
  assert.deepEqual(second.samples, [{ idleMs: 3, at: START }]);

  const third = setup(t, 'orca');
  third.clock.advance(0);
  assert.equal(second.children[0].killed, true);
});

// 假进程无法覆盖内嵌的 C#，在 Windows 上用真实 PowerShell 做一次本地冒烟测试。
for (const mode of ['orca', 'system']) {
  test(`真实 PowerShell 能输出采样：${mode}`, { skip: process.platform !== 'win32' }, async () => {
    let stop;
    let timeout;
    try {
      const sample = await new Promise((resolve, reject) => {
        timeout = setTimeout(() => reject(new Error('没有收到采样')), 35_000);
        stop = startMonitor(mode, resolve);
      });
      assert.ok(sample, '监听进程启动失败');
      assert.ok(Number.isSafeInteger(sample.idleMs) && sample.idleMs >= 0);
      assert.ok(Math.abs(Date.now() - sample.at) < 5000);
    } finally {
      clearTimeout(timeout);
      stop?.();
    }
  });
}
