// macOS 与 Linux 不活跃检测的离线测试：全部使用假进程、假文件系统和手动时钟，不运行任何系统工具。
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { test } from 'node:test';

import { idleSupport } from '../src/desktop-idle.mjs';
import { startMonitor } from '../src/focus.mjs';
import { activeSince } from '../src/policy.mjs';

const WALL = 1_800_000_000_000;
const MONO = 10_000_000;
const X11 = { XDG_SESSION_TYPE: 'x11', DISPLAY: ':0', HOME: '/home/u', XAUTHORITY: '/home/u/.Xauthority' };
const BUS = { XDG_CURRENT_DESKTOP: 'ubuntu:GNOME', DBUS_SESSION_BUS_ADDRESS: 'unix:path=/run/user/1000/bus' };
const GNOME_WAYLAND = { ...BUS, XDG_SESSION_TYPE: 'wayland', WAYLAND_DISPLAY: 'wayland-0', DISPLAY: ':0' };
const LINUX = { platform: 'linux', env: X11, electron: true, bun: false, execPath: '/opt/Orca/orca-ide' };
const MAC = {
  platform: 'darwin', env: { HOME: '/Users/u' }, electron: true, bun: false,
  execPath: '/Applications/Orca.app/Contents/Frameworks/Orca Helper.app/Contents/MacOS/Orca Helper',
};
const TOOLS = {
  ioreg: '/usr/sbin/ioreg', lsappinfo: '/usr/bin/lsappinfo', gdbus: '/usr/bin/gdbus',
  xprintidle: '/usr/bin/xprintidle', xprop: '/usr/bin/xprop',
};

async function flush() {
  for (let i = 0; i < 3; i += 1) await new Promise((resolve) => { setImmediate(resolve); });
}

/** 手动时钟。shift 只改变墙上时间，模拟用户或 NTP 调整。 */
function fakeClock() {
  let time = 0;
  let nextId = 1;
  const timers = new Map();
  const clock = {
    timers,
    shift: 0,
    mono: () => MONO + time,
    now: () => WALL + time + clock.shift,
    setTimeout(callback, ms) {
      nextId += 1;
      timers.set(nextId, { at: time + ms, callback });
      return nextId;
    },
    clearTimeout: (id) => { timers.delete(id); },
    jump(ms) { time += ms; },
    // 每次触发后先等异步操作完成，再推进剩余时间，否则剩余时间会被误算成工具耗时。
    async advance(ms) {
      const end = time + ms;
      for (;;) {
        const due = [...timers].filter(([, item]) => item.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
        if (!due) break;
        timers.delete(due[0]);
        time = Math.max(time, due[1].at);
        due[1].callback();
        await flush();
      }
      time = Math.max(time, end);
    },
  };
  return clock;
}

/** state 描述假桌面；respond 可返回字符串、退出码、Error 或 'hang' 覆盖某个工具。 */
function setup(t, mode, options, { respond, links = {}, realpath = async (file) => file, onSample } = {}) {
  const clock = fakeClock();
  const samples = [];
  const children = [];
  const state = {
    inputAt: MONO - 60_000, latency: 0, front: 'orca',
    fronts: {
      orca: { window: '0x3a00007', pid: 100, asn: 'ASN:0x0-0x1a01a:', app: '/Applications/Orca.app' },
      other: { window: '0x4c00003', pid: 200, asn: 'ASN:0x0-0x2b02b:', app: '/Applications/Other.app' },
      none: { window: '0x0', asn: '[ NULL ]' },
    },
  };
  const files = { '/proc/100/exe': '/opt/Orca/orca-ide', '/proc/200/exe': '/usr/bin/other', ...links };

  function answer(file, args) {
    const custom = respond?.(file, args, state);
    if (custom !== undefined) return custom;
    const idle = Math.max(0, Math.floor(clock.mono() - state.inputAt));
    const front = state.fronts[state.front];
    const byKey = Object.values(state.fronts).find((item) => args.includes(item.window) || args.includes(item.asn));
    if (file === TOOLS.ioreg) {
      return `+-o IOHIDSystem  <class IOHIDSystem>\n    {\n      "HIDIdleTime" = ${idle * 1e6}\n    }\n`;
    }
    if (file === TOOLS.gdbus) return `(uint64 ${idle},)\n`;
    if (file === TOOLS.xprintidle) return `${idle}\n`;
    if (file === TOOLS.lsappinfo) return args[0] === 'front' ? `${front.asn}\n` : `"LSBundlePath"="${byKey.app}"\n`;
    if (args[0] === '-root') return `_NET_ACTIVE_WINDOW(WINDOW): window id # ${front.window}\n`;
    return `_NET_WM_PID(CARDINAL) = ${byKey.pid}\n`;
  }

  const spawn = (file, args, spawnOptions) => {
    const child = new EventEmitter();
    child.stdout = new EventEmitter();
    child.stdout.setEncoding = () => {};
    child.stdout.destroy = () => { child.destroyed = true; };
    child.kill = (signal) => { child.killed = signal; };
    Object.assign(child, { file, args, options: spawnOptions, killed: null, destroyed: false });
    children.push(child);
    // 工具在启动后一半时刻读取，再经过一半时间才返回。
    clock.jump(state.latency / 2);
    const result = answer(file, args);
    clock.jump(state.latency / 2);
    if (result !== 'hang') {
      queueMicrotask(() => {
        if (result instanceof Error) child.emit('error', result);
        else if (typeof result === 'number') child.emit('close', result);
        else {
          child.stdout.emit('data', result.slice(0, 7));
          child.stdout.emit('data', result.slice(7));
          child.emit('close', 0);
        }
      });
    }
    return child;
  };
  const stop = startMonitor(mode, (sample) => {
    samples.push(sample);
    onSample?.(sample);
  }, {
    ...options, spawn, now: clock.now, monotonic: clock.mono,
    setTimeout: clock.setTimeout, clearTimeout: clock.clearTimeout,
    fs: {
      realpath,
      readlink: async (file) => {
        if (files[file]) return files[file];
        throw Object.assign(new Error('EACCES'), { code: 'EACCES' });
      },
    },
  });
  t.after(stop);
  return {
    clock, samples, children, state, stop,
    step: async (ms = 1000) => {
      await clock.advance(ms);
      await flush();
      return samples.at(-1);
    },
    used: () => [...new Set(children.map((child) => child.file))],
  };
}

test('支持矩阵：只在能可靠判断的环境返回 ok，并区分原因', () => {
  const all = () => true;
  const without = (...names) => (file) => !names.some((name) => file === TOOLS[name]);
  const cases = [
    [{ platform: 'win32', env: {}, exists: () => false }, 'ok', 'ok'],
    [MAC, 'ok', 'ok'],
    [{ ...MAC, execPath: '/usr/local/bin/node' }, 'host', 'ok'],
    [{ ...MAC, electron: false }, 'host', 'ok'],
    [{ ...MAC, electron: false, bun: true, execPath: '/Users/u/data/orca-runtime-0123456789abcdef',
      env: { ORCA_APP_RESOURCES_PATH: '/Applications/Orca.app/Contents/Resources' } }, 'ok', 'ok'],
    [{ ...MAC, exists: without('lsappinfo') }, 'tool', 'ok'],
    [LINUX, 'ok', 'ok'],
    [{ ...LINUX, exists: without('xprop') }, 'tool', 'ok'],
    [{ ...LINUX, exists: without('xprintidle') }, 'tool', 'tool'],
    [{ ...LINUX, env: { ...X11, ...BUS }, exists: without('xprintidle') }, 'ok', 'ok'],
    [{ ...LINUX, electron: false }, 'host', 'ok'],
    [{ ...LINUX, electron: false, bun: true, execPath: '/home/u/data/orca-runtime',
      env: { ...X11, ORCA_APP_RESOURCES_PATH: '/opt/Orca/../x/resources' } }, 'host', 'ok'],
    [{ ...LINUX, env: GNOME_WAYLAND }, 'wayland', 'ok'],
    [{ ...LINUX, env: { ...GNOME_WAYLAND, XDG_CURRENT_DESKTOP: 'KDE' } }, 'wayland', 'wayland'],
    [{ ...LINUX, env: { ...X11, WAYLAND_DISPLAY: 'wayland-0' } }, 'wayland', 'wayland'],
    [{ ...LINUX, env: { DISPLAY: ':0' } }, 'session', 'session'],
    [{ ...LINUX, env: { ...X11, XDG_SESSION_TYPE: 'tty' } }, 'session', 'session'],
    [{ ...LINUX, env: { ...X11, DISPLAY: 'localhost:10.0' } }, 'session', 'session'],
    [{ ...LINUX, env: { ...BUS, DBUS_SESSION_BUS_ADDRESS: 'tcp:host=x', XDG_SESSION_TYPE: 'wayland' } },
      'wayland', 'wayland'],
    [{ ...LINUX, platform: 'freebsd' }, 'platform', 'platform'],
  ];
  for (const [options, orca, system] of cases) {
    assert.deepEqual(idleSupport({ exists: all, ...options }), { orca, system }, JSON.stringify(options));
  }
});

test('不支持的环境只回报一次 null，不启动任何进程', async (t) => {
  for (const [mode, options] of [
    ['orca', { ...LINUX, env: GNOME_WAYLAND }],
    ['system', { ...LINUX, env: { ...GNOME_WAYLAND, XDG_CURRENT_DESKTOP: 'sway' } }],
    ['system', { ...LINUX, env: {} }],
    ['orca', { ...MAC, electron: false }],
  ]) {
    const { samples, children, clock, step } = setup(t, mode, options);
    assert.deepEqual(samples, []);
    await step(600_000);
    assert.deepEqual(samples, [null]);
    assert.equal(children.length, 0);
    assert.equal(clock.timers.size, 0);
  }
});

test('只用固定路径和参数，不经过 shell，只传递必要的环境变量', async (t) => {
  const env = { ...X11, ...BUS, LD_PRELOAD: '/tmp/x.so', LD_LIBRARY_PATH: '/tmp', PATH: '/tmp', SECRET: 'secret' };
  const linux = setup(t, 'orca', { ...LINUX, env });
  await linux.step(0);
  assert.deepEqual(linux.children.map(({ file, args }) => [file, args]), [
    [TOOLS.xprop, ['-root', '_NET_ACTIVE_WINDOW']],
    [TOOLS.xprop, ['-id', '0x3a00007', '_NET_WM_PID']],
    [TOOLS.gdbus, ['call', '--session', '--timeout', '2', '--dest', 'org.gnome.Mutter.IdleMonitor',
      '--object-path', '/org/gnome/Mutter/IdleMonitor/Core',
      '--method', 'org.gnome.Mutter.IdleMonitor.GetIdletime']],
  ]);
  // 前台未变时不再查询程序信息。
  await linux.step();
  assert.deepEqual(linux.children.slice(3).map(({ file, args }) => [file, args[0]]),
    [[TOOLS.xprop, '-root'], [TOOLS.gdbus, 'call']]);

  const mac = setup(t, 'orca', MAC); // 同时停止上一个监听
  await mac.step(0);
  assert.deepEqual(mac.children.map(({ file, args }) => [file, args]), [
    [TOOLS.lsappinfo, ['front']],
    [TOOLS.lsappinfo, ['info', '-only', 'bundlepath', 'ASN:0x0-0x1a01a:']],
    [TOOLS.ioreg, ['-r', '-d', '1', '-w', '0', '-c', 'IOHIDSystem']],
  ]);
  for (const { options } of [...linux.children, ...mac.children]) {
    assert.equal(options.shell, false);
    assert.equal(options.cwd, '/');
    assert.deepEqual(options.stdio, ['ignore', 'pipe', 'ignore']);
  }
  assert.deepEqual(linux.children[0].options.env, {
    LC_ALL: 'C', DISPLAY: ':0', XAUTHORITY: X11.XAUTHORITY, HOME: '/home/u',
    DBUS_SESSION_BUS_ADDRESS: BUS.DBUS_SESSION_BUS_ADDRESS,
  });
  // 采样中只有两个数字，不含任何程序信息。
  for (const sample of [...linux.samples, ...mac.samples]) assert.deepEqual(Object.keys(sample), ['idleMs', 'at']);
});

test('系统策略在各来源下返回整机空闲时长，不查询前台', async (t) => {
  for (const [options, tool] of [
    [MAC, 'ioreg'], [LINUX, 'xprintidle'],
    [{ ...LINUX, env: GNOME_WAYLAND }, 'gdbus'], [{ ...LINUX, env: { ...X11, ...BUS } }, 'gdbus'],
  ]) {
    const { state, clock, step, used } = setup(t, 'system', options);
    assert.deepEqual(await step(0), { idleMs: 60_000, at: WALL });
    assert.deepEqual(await step(), { idleMs: 61_000, at: WALL + 1000 });
    state.inputAt = clock.mono() + 400;
    assert.deepEqual(await step(), { idleMs: 600, at: WALL + 2000 });
    assert.deepEqual(used(), [TOOLS[tool]]);
  }
});

test('工具输出异常一律回报 null，不会产生采样', async (t) => {
  for (const [options, outputs] of [
    [MAC, ['', '"HIDIdleTime" = <00ff>\n', '"HIDIdleTime" = -5\n', '"HIDIdleTime" = 99999999999999999999\n']],
    [LINUX, ['', 'couldn\'t open display\n', '-1\n', '12 34\n', '1.5\n', '99999999999999\n', 'x'.repeat(300_000)]],
    [{ ...LINUX, env: GNOME_WAYLAND }, ['()\n', '(uint32 5,)\n', '(uint64 18446744073709551615,)\n']],
  ]) {
    for (const output of [...outputs, 1, new Error('ENOENT')]) {
      const { samples, step } = setup(t, 'system', options, { respond: () => output });
      await step(0);
      assert.deepEqual(samples, [null], String(output).slice(0, 40));
    }
  }
});

test('GNOME 接口不可用时，X11 改用 xprintidle，Wayland 绝不使用', async (t) => {
  const respond = (file) => (file === TOOLS.gdbus ? 1 : undefined);
  const x11 = setup(t, 'system', { ...LINUX, env: { ...X11, ...BUS } }, { respond });
  assert.equal((await x11.step(0)).idleMs, 60_000);
  await x11.step();
  assert.deepEqual(x11.children.map(({ file }) => file), [TOOLS.gdbus, TOOLS.xprintidle, TOOLS.xprintidle]);

  const wayland = setup(t, 'system', { ...LINUX, env: GNOME_WAYLAND }, { respond });
  assert.equal(await wayland.step(0), null);
  assert.deepEqual(wayland.used(), [TOOLS.gdbus]);
});

test('Orca 策略：其他程序中的输入不计，切回 Orca 重新计时，暂无前台时沿用上次', async (t) => {
  for (const options of [LINUX, MAC]) {
    const { state, clock, step } = setup(t, 'orca', options);
    assert.equal((await step(0)).idleMs, 60_000);
    state.front = 'other';
    assert.equal((await step()).idleMs, 61_000);
    state.inputAt = clock.mono();
    assert.equal((await step()).idleMs, 62_000);
    state.front = 'none'; // 沿用其他程序
    state.inputAt = clock.mono();
    assert.equal((await step()).idleMs, 63_000);
    state.front = 'orca';
    assert.equal((await step()).idleMs, 0);
    assert.equal((await step()).idleMs, 1000);
    state.front = 'none'; // 沿用 Orca，输入仍计入
    state.inputAt = clock.mono();
    assert.equal((await step()).idleMs, 1000);
  }
});

test('启动时不在 Orca 中，先按整机空闲估计，不会偏长', async (t) => {
  const { state, clock, step } = setup(t, 'orca', LINUX);
  state.front = 'other';
  state.inputAt = MONO - 500;
  assert.equal((await step(0)).idleMs, 500);
  state.inputAt = clock.mono();
  assert.equal((await step()).idleMs, 1500);
});

test('识别 Orca：同目录、升级后被删除的程序、同名程序和不同安装位置', async (t) => {
  for (const [exe, orca] of [
    ['/opt/Orca/orca-ide (deleted)', true], ['/home/u/other-copy/orca', true],
    ['/usr/bin/other', false], ['/opt/Orca-tools/x', false],
  ]) {
    const { state, clock, step } = setup(t, 'orca', LINUX, { links: { '/proc/200/exe': exe } });
    state.front = 'other';
    await step(0);
    state.inputAt = clock.mono() + 1000;
    assert.equal((await step()).idleMs, orca ? 0 : 61_000, exe);
  }
  for (const [app, orca] of [
    ['/applications/orca.app', true], ['/Users/u/Apps/Orca.app/', true], ['/Applications/OrcaX.app', false],
  ]) {
    const { state, clock, step } = setup(t, 'orca', MAC);
    state.fronts.other.app = app;
    state.front = 'other';
    await step(0);
    state.inputAt = clock.mono() + 1000;
    assert.equal((await step()).idleMs, orca ? 0 : 61_000, app);
  }
});

test('AOT Worker 须确认安装目录带有 Electron 运行时，符号链接会先解析', async (t) => {
  const options = { ...LINUX, electron: false, bun: true, execPath: '/home/u/data/orca-runtime',
    env: { ...X11, ORCA_APP_RESOURCES_PATH: '/usr/lib/orca/resources' } };
  const linked = setup(t, 'orca', options, {
    realpath: async (file) => file.replace('/usr/lib/orca/', '/opt/Orca/'),
  });
  linked.state.inputAt = MONO;
  await linked.step(0);
  linked.state.inputAt = linked.clock.mono() + 1000;
  assert.equal((await linked.step()).idleMs, 0);

  const missing = setup(t, 'orca', options, { realpath: async () => { throw new Error('ENOENT'); } });
  assert.equal(await missing.step(0), null);
  assert.equal(missing.children.length, 0);
});

test('无法确认前台程序时回报 null，恢复后从整机空闲重新估计，不进入长退避', async (t) => {
  const breaks = [
    [LINUX, (file, args) => (args[0] === '-id' ? '_NET_WM_PID:  not found.\n' : undefined)],
    [LINUX, (file, args) => (args[0] === '-id' ? 1 : undefined)], // 窗口恰好关闭
    [LINUX, (file, args) => (args[0] === '-id' ? '_NET_WM_PID(CARDINAL) = 999\n' : undefined)], // 其他用户的进程
    [LINUX, (file, args) => (args[0] === '-root' ? '_NET_ACTIVE_WINDOW:  not found.\n' : undefined)],
    [MAC, (file, args) => (args[0] === 'info' ? '"LSBundlePath"=[ NULL ]\n' : undefined)],
    [MAC, (file, args) => (args[0] === 'front' ? 'error\n' : undefined)],
  ];
  for (const [options, broken] of breaks) {
    let failing = false;
    const { state, clock, step } = setup(t, 'orca', options, {
      respond: (...params) => (failing ? broken(...params) : undefined),
    });
    await step(0);
    failing = true;
    state.front = 'other';
    for (let i = 0; i < 10; i += 1) assert.equal(await step(), null);
    failing = false;
    state.inputAt = clock.mono(); // 中断期间的输入归属不明，按操作过 Orca 处理
    assert.equal((await step()).idleMs, 1000);
  }
});

test('进程耗时抖动不会被当成新操作，空闲时长不会多算，真实输入能被发现', async (t) => {
  const { state, clock, samples, step } = setup(t, 'system', LINUX);
  const event = WALL - 60_000 + 200; // 事件紧跟在最后输入之后
  for (const latency of [80, 4, 60, 0, 90, 12, 30]) {
    state.latency = latency;
    await step();
  }
  assert.equal(samples.length, 7);
  for (const sample of samples) {
    assert.ok(sample.at - sample.idleMs >= WALL - 60_000);
    assert.equal(activeSince(sample, event), false);
  }
  state.inputAt = clock.mono() + 10;
  assert.equal(activeSince(await step(), event), true);
});

test('上次读取后紧接着又有输入，即使被进程耗时掩盖也不会多算空闲时长', async (t) => {
  const { state, clock, step } = setup(t, 'system', LINUX);
  state.inputAt = MONO - 10;
  state.latency = 4;
  const before = await step(0);
  assert.ok(before.at - before.idleMs >= WALL - 10);

  state.inputAt = clock.mono() + 1; // 与上次输入只差十几毫秒，小于下次采样的耗时
  const inputAt = state.inputAt - MONO + WALL;
  for (const latency of [80, 80, 4, 90]) {
    state.latency = latency;
    const sample = await step();
    assert.ok(sample.at - sample.idleMs >= inputAt, `${latency}ms`);
    assert.equal(activeSince(sample, inputAt), false, `${latency}ms`);
  }
});

test('调整系统时间不会拉长空闲时长', async (t) => {
  const { state, clock, step } = setup(t, 'orca', LINUX);
  state.front = 'other';
  await step(0);
  for (const shift of [7_200_000, -7_200_000]) {
    clock.shift = shift;
    const before = clock.mono();
    const { idleMs } = await step();
    assert.equal(idleMs, before + 1000 - (MONO - 60_000));
  }
});

test('采样中断过久后重新估计；单次采样过慢时不下结论', async (t) => {
  const { state, clock, step } = setup(t, 'orca', LINUX);
  state.front = 'other';
  await step(0);
  clock.jump(10_000); // 休眠或进程卡住，期间可能操作过 Orca
  state.inputAt = clock.mono() - 2000;
  assert.equal((await step(0)).idleMs, 2000);
  state.latency = 1500; // 两次查询合计超过时限
  assert.equal(await step(), null);
});

test('超时会强制结束进程并退避重试，恢复后继续', async (t) => {
  let hang = true;
  const { clock, samples, children, step } = setup(t, 'system', LINUX, {
    respond: () => (hang ? 'hang' : undefined),
  });
  await step(0);
  await step(1999);
  assert.deepEqual(samples, []);
  await step(1);
  assert.deepEqual(samples, [null]);
  assert.equal(children[0].killed, 'SIGKILL');
  assert.equal(children[0].destroyed, true);
  children[0].stdout.emit('data', '999999\n'); // 迟到的事件无影响
  children[0].emit('close', 0);
  children[0].emit('error', new Error('late'));
  await flush();
  assert.deepEqual(samples, [null]);
  await step(1999);
  assert.equal(children.length, 1);
  hang = false;
  assert.ok((await step(1)).idleMs > 0);
  assert.equal(clock.timers.size, 1);
});

test('工具持续故障时重试间隔翻倍且有上限，稳定后重置', async (t) => {
  let broken = true;
  const { children, step } = setup(t, 'system', LINUX, {
    respond: () => (broken ? new Error('ENOENT') : undefined),
  });
  await step(0);
  for (const wait of [2, 4, 8, 16, 32, 64, 128, 256, 300, 300]) {
    const count = children.length;
    await step(wait * 1000 - 1);
    assert.equal(children.length, count, `${wait}s`);
    await step(1);
    assert.equal(children.length, count + 1, `${wait}s`);
  }
  broken = false;
  await step(300_000);
  for (let i = 0; i < 60; i += 1) await step();
  broken = true;
  assert.equal(await step(), null);
  const count = children.length;
  await step(2000);
  assert.equal(children.length, count + 1);
});

test('停止会立即结束正在运行的工具，不留定时器；回调中停止或抛错也安全', async (t) => {
  const running = setup(t, 'orca', MAC, { respond: () => 'hang' });
  await running.step(0);
  running.stop();
  running.stop();
  assert.equal(running.children[0].killed, 'SIGKILL');
  assert.equal(running.children[0].destroyed, true);
  running.children[0].emit('error', new Error('late'));
  await running.step(600_000);
  assert.equal(running.children.length, 1);
  assert.deepEqual(running.samples, []);
  assert.equal(running.clock.timers.size, 0);

  let stop;
  const inside = setup(t, 'system', LINUX, { onSample: () => stop() });
  stop = inside.stop;
  await inside.step(0);
  await inside.step(10_000);
  assert.equal(inside.samples.length, 1);
  assert.equal(inside.clock.timers.size, 0);

  const throwing = setup(t, 'system', LINUX, { onSample() { throw new Error('callback'); } });
  await throwing.step(0);
  await throwing.step();
  assert.equal(throwing.samples.length, 2);
});

test('重新启动监听会结束旧监听的进程', async (t) => {
  const first = setup(t, 'system', LINUX, { respond: () => 'hang' });
  await first.step(0);
  const second = setup(t, 'orca', LINUX);
  assert.equal(first.children[0].killed, 'SIGKILL');
  assert.equal(first.clock.timers.size, 0);
  first.stop();
  assert.equal((await second.step(0)).idleMs, 60_000);
});
