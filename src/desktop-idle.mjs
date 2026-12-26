// macOS 与 Linux 的不活跃检测。只运行固定路径的系统自带或用户已装工具，不提权、不安装、不经过 shell。
// 工具输出只在内存中解析；前台程序只比较是否为 Orca，不输出、不记录，也不读取窗口标题和输入内容。
// 任何一步无法确认时都回报 null，由调用方停止发送。
import { spawn as nodeSpawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import * as nodeFs from 'node:fs/promises';
import path from 'node:path';

const IOREG = '/usr/sbin/ioreg';
const LSAPPINFO = '/usr/bin/lsappinfo';
const GDBUS = '/usr/bin/gdbus';
const XPRINTIDLE = '/usr/bin/xprintidle';
const XPROP = '/usr/bin/xprop';

const INTERVAL_MS = 1000;
const TIMEOUT_MS = 2000; // 单个工具的时限，也是一次完整采样可接受的最长耗时
const GAP_MS = 5000; // 两次采样间隔过长时，期间可能操作过 Orca，须重新计时
const RETRY_BASE_MS = 2000;
const RETRY_MAX_MS = 300_000;
const HEALTHY_SAMPLES = 60;
const MAX_OUTPUT = 256 * 1024;
const MAX_IDLE_MS = 1e11; // 约三年，更大的值视为异常
const SLACK_MS = 5; // 工具按毫秒取整的误差
const CHILD_ENV = ['DISPLAY', 'XAUTHORITY', 'HOME', 'DBUS_SESSION_BUS_ADDRESS', 'XDG_RUNTIME_DIR'];

const { posix } = path;

/** 取出唯一的数字，格式不符时抛错。 */
function idleFrom(pattern, unitsPerMs = 1) {
  return (output) => {
    const idle = Number(pattern.exec(output)?.[1] ?? NaN) / unitsPerMs;
    if (!(idle >= 0 && idle <= MAX_IDLE_MS)) throw new Error('idle');
    return idle;
  };
}

const HID = {
  file: IOREG,
  args: ['-r', '-d', '1', '-w', '0', '-c', 'IOHIDSystem'],
  parse: idleFrom(/"HIDIdleTime" = (\d{1,20})\s*$/m, 1e6), // 纳秒
};
/** GNOME 自带接口，X11 和 Wayland 会话都由合成器统计真实输入。 */
const MUTTER = {
  file: GDBUS,
  args: ['call', '--session', '--timeout', '2', '--dest', 'org.gnome.Mutter.IdleMonitor',
    '--object-path', '/org/gnome/Mutter/IdleMonitor/Core',
    '--method', 'org.gnome.Mutter.IdleMonitor.GetIdletime'],
  parse: idleFrom(/^\(uint64 (\d{1,20}),\)\s*$/),
};
const XSCREENSAVER = { file: XPRINTIDLE, args: [], parse: idleFrom(/^(\d{1,20})\s*$/) };

/** 只认宿主自身的位置：Electron 可执行文件，或 Orca 传给 AOT Worker 的安装资源目录。 */
function hostOf({ platform, env, electron, bun, execPath }) {
  const runtime = !electron && bun && /^orca-runtime(?:-[a-f0-9]{16})?$/i.test(posix.basename(execPath ?? ''));
  const file = electron ? execPath : runtime ? env.ORCA_APP_RESOURCES_PATH : null;
  if (typeof file !== 'string' || !file.startsWith('/') || file.split('/').includes('..')) return null;
  if (platform === 'darwin') {
    // 取最外层的 .app，Worker 可能运行在内嵌的 Helper 中。
    return /^(\/.*?\.app)\/Contents\//i.exec(`${file}/`)?.[1] ?? null;
  }
  if (electron) return { dir: posix.dirname(file) };
  // 只有同目录带有 Electron 运行时，才能确定主程序也在这里。
  return posix.basename(file) === 'resources' ? { marker: posix.join(posix.dirname(file), 'resources.pak') } : null;
}

/** 按环境选择检测方式；不支持时只有 reason。 */
function planFor(mode, options) {
  const { platform, env } = options;
  let sources;
  if (platform === 'darwin') sources = [HID];
  else if (platform !== 'linux') return { reason: 'platform' };
  else {
    const wayland = env.XDG_SESSION_TYPE === 'wayland' || Boolean(env.WAYLAND_DISPLAY);
    // 须明确为本机 X11。XWayland 和远程显示都只能看到部分输入。
    const x11 = !wayland && env.XDG_SESSION_TYPE === 'x11' && /^:\d+(?:\.\d+)?$/.test(env.DISPLAY ?? '');
    const gnome = (x11 || wayland) && (env.XDG_CURRENT_DESKTOP ?? '').split(':').includes('GNOME')
      && /^unix:/.test(env.DBUS_SESSION_BUS_ADDRESS ?? '');
    sources = [gnome && MUTTER, x11 && XSCREENSAVER].filter(Boolean);
    // Wayland 没有通用的前台窗口接口，因此不支持 Orca 模式。
    if (!sources.length || (mode === 'orca' && !x11)) return { reason: wayland ? 'wayland' : 'session' };
  }
  if (mode !== 'orca') return { sources };
  const host = hostOf(options);
  return host ? { sources, host, frontTool: platform === 'darwin' ? LSAPPINFO : XPROP } : { reason: 'host' };
}

const hostOptions = () => ({
  platform: process.platform,
  env: process.env,
  electron: Boolean(process.versions.electron),
  bun: Boolean(process.versions.bun),
  execPath: process.execPath,
});

/**
 * 当前环境对两种模式的支持情况，只返回固定代码：
 * ok | platform | session | wayland | host | tool。ok 不代表运行时一定成功，失败仍会回报 null。
 */
export function idleSupport({ exists = existsSync, ...overrides } = {}) {
  const options = { ...hostOptions(), ...overrides };
  const check = (mode) => {
    if (options.platform === 'win32') return 'ok';
    const { reason, sources, frontTool } = planFor(mode, options);
    if (reason) return reason;
    return sources.some(({ file }) => exists(file)) && (!frontTool || exists(frontTool)) ? 'ok' : 'tool';
  };
  return { orca: check('orca'), system: check('system') };
}

/**
 * 开始轮询，返回同步且可重复调用的 stop()；当前环境不支持时返回 null，不启动任何进程。
 * onSample 约每秒收到 { idleMs, at }，无法确认时收到 null，不会在本函数返回前调用。
 */
export function startDesktopIdle(mode, onSample, {
  spawn = nodeSpawn,
  fs = nodeFs,
  now = Date.now,
  monotonic = () => performance.now(),
  setTimeout = globalThis.setTimeout,
  clearTimeout = globalThis.clearTimeout,
  ...overrides
} = {}) {
  const options = { ...hostOptions(), ...overrides };
  const { reason, sources, host, frontTool } = planFor(mode, options);
  if (reason) return null;

  // 不继承 LD_PRELOAD、AppImage 的库路径等，只留连接会话所需的变量。
  const env = { LC_ALL: 'C' };
  for (const name of CHILD_ENV) if (options.env[name]) env[name] = options.env[name];

  let stopped = false;
  let timer = null; // 轮询与重试共用
  let cancel = null; // 结束正在运行的工具，同时最多一个
  let failures = 0;
  let healthy = 0;
  let source = null; // 上次成功的空闲来源
  let hostDir = null;
  let front = { key: '', side: '' }; // 只记住当前窗口或应用的编号及是否为 Orca

  // 以下时刻均为单调时钟，不受系统时间调整影响。
  let input = null; // 估算的最后输入时刻
  let activity = 0;
  let inOrca = true;
  let previous = 0;
  let probed = 0; // 上次启动空闲工具的时刻

  function reset() {
    input = null;
    inOrca = true;
  }

  function schedule(ms) {
    clearTimeout(timer);
    timer = setTimeout(tick, ms);
    timer?.unref?.();
  }

  /** 运行一次工具并返回标准输出；出错、超时或停止时立即结束进程。 */
  function run(file, args) {
    return new Promise((resolve, reject) => {
      if (stopped) {
        reject(new Error('stopped'));
        return;
      }
      let child = null;
      let deadline = null;
      let output = '';
      let settled = false;
      const finish = (error) => {
        if (settled) return;
        settled = true;
        cancel = null;
        clearTimeout(deadline);
        if (!error) {
          resolve(output);
          return;
        }
        try {
          child?.kill('SIGKILL');
        } catch {
          // 进程可能已退出。
        }
        try {
          child?.stdout?.destroy();
        } catch {
          // 管道可能已关闭。
        }
        reject(error);
      };
      cancel = () => finish(new Error('stopped'));
      try {
        child = spawn(file, args, { cwd: '/', env, shell: false, stdio: ['ignore', 'pipe', 'ignore'] });
        // 监听器保留到进程结束，迟到的 error 不会变成未捕获异常。
        child.on('error', finish);
        child.on('close', (code) => (
          finish(code === 0 ? null : Object.assign(new Error('exit'), { exited: true }))));
        child.stdout.on('error', finish);
        child.stdout.on('data', (chunk) => {
          if (settled) return;
          output += chunk;
          if (output.length > MAX_OUTPUT) finish(new Error('output'));
        });
        child.stdout.setEncoding('utf8');
        child.unref?.();
        child.stdout.unref?.();
        deadline = setTimeout(() => finish(new Error('timeout')), TIMEOUT_MS);
        deadline?.unref?.();
      } catch (error) {
        finish(error);
      }
    });
  }

  // ---- 前台是否为 Orca：orca | other | unknown（暂无前台，沿用上次） | null（无法确认） ----

  /** 对象可能恰好关闭，此时工具以非零状态退出，不算工具故障。 */
  async function query(args) {
    try {
      return await run(frontTool, args);
    } catch (error) {
      if (error?.exited) return null;
      throw error;
    }
  }

  async function macSide(asn) {
    const output = await query(['info', '-only', 'bundlepath', asn]);
    const app = /^\s*"LSBundlePath"\s*=\s*"(\/[^"\\\n]+?)\/?"\s*$/.exec(output ?? '')?.[1];
    if (!app) return null;
    const same = [host, hostDir].some((item) => item.toLowerCase() === app.toLowerCase());
    return same || posix.basename(app).toLowerCase() === 'orca.app' ? 'orca' : 'other';
  }

  async function linuxSide(id) {
    const output = await query(['-id', id, '_NET_WM_PID']);
    const pid = /^_NET_WM_PID\(CARDINAL\) = ([1-9]\d{0,9})\s*$/.exec(output ?? '')?.[1];
    if (!pid) return null;
    let file;
    try {
      file = await fs.readlink(`/proc/${pid}/exe`);
    } catch {
      return null; // 进程已退出，或属于其他用户
    }
    if (!file.startsWith('/')) return null;
    // 升级后旧程序的路径会带上 (deleted)，目录仍然有效。
    return posix.dirname(file) === hostDir || /^orca(?: \(deleted\))?$/i.test(posix.basename(file))
      ? 'orca' : 'other';
  }

  async function readSide() {
    const mac = frontTool === LSAPPINFO;
    if (hostDir === null) {
      // 解析失败会抛错并稍后重试，绝不把 Orca 误认为其他程序。
      hostDir = mac ? await fs.realpath(host)
        : host.dir ? await fs.realpath(host.dir) : posix.dirname(await fs.realpath(host.marker));
    }
    const output = await run(frontTool, mac ? ['front'] : ['-root', '_NET_ACTIVE_WINDOW']);
    const key = (mac ? /^\s*(ASN:0x[0-9a-f]+-0x[0-9a-f]+:?)\s*$/i
      : /^_NET_ACTIVE_WINDOW\(WINDOW\): window id # (0x[0-9a-f]+)(?:, 0x[0-9a-f]+)*\s*$/i).exec(output)?.[1];
    if (!key) return mac && /^\s*\[ NULL \]\s*$/.test(output) ? 'unknown' : null;
    if (!mac && Number(key) === 0) return 'unknown';
    if (key !== front.key) {
      front = { key: '', side: '' };
      const side = await (mac ? macSide(key) : linuxSide(key));
      if (!side) return null;
      front = { key, side };
    }
    return front.side;
  }

  // ---- 计时 ----

  async function readIdle() {
    let failure;
    for (const item of source ? [source] : sources) {
      const started = monotonic();
      const at = now();
      try {
        const idle = item.parse(await run(item.file, item.args));
        source = item;
        return { idle, at, started, ended: monotonic() };
      } catch (error) {
        if (stopped) throw error;
        failure = error;
      }
    }
    source = null;
    throw failure;
  }

  /** 返回一次采样；暂时无法确认时返回 null，工具故障时抛错。 */
  async function read() {
    const begun = monotonic();
    const side = mode === 'orca' ? await readSide() : 'orca';
    if (!side) return null;
    const { idle, at, started, ended } = await readIdle();
    if (ended - begun > TIMEOUT_MS) return null;
    if (ended - previous > GAP_MS) reset();
    previous = ended;

    // 真实输入时刻必在 [lower, upper] 内。上次读取之后的新输入不会早于 probed，因此 upper 早于 probed
    // 时必无新输入，沿用仍在范围内的旧估算，避免进程耗时的抖动被当成新操作。
    // 有新输入或无法排除时取较晚的一端，宁可少算空闲时长。
    const lower = started - idle;
    const upper = ended - idle;
    const first = input === null;
    if (first || upper >= probed || input < lower - SLACK_MS || input > upper) input = upper;
    probed = started;

    if (mode === 'system') activity = input;
    else {
      const wasOrca = inOrca;
      if (side !== 'unknown') inOrca = side === 'orca';
      // 不知道此前何时离开 Orca，先按整机空闲估计，只会偏短。
      if (first) activity = input;
      else if (inOrca && !wasOrca) activity = ended;
      else if (inOrca || wasOrca) activity = Math.max(activity, input);
    }
    // 只对工具启动前的时段下结论。
    return { idleMs: Math.max(0, Math.floor(started - activity)), at };
  }

  async function tick() {
    timer = null;
    let sample = null;
    let wait = INTERVAL_MS;
    try {
      sample = await read();
      healthy += 1;
      if (healthy >= HEALTHY_SAMPLES) failures = 0;
    } catch {
      healthy = 0;
      wait = Math.min(RETRY_BASE_MS * 2 ** failures, RETRY_MAX_MS);
      failures = Math.min(failures + 1, 20);
    }
    if (stopped) return;
    if (!sample) reset(); // 中断期间可能操作过 Orca
    schedule(wait);
    try {
      onSample(sample);
    } catch {
      // 回调异常不影响检测。
    }
  }

  schedule(0);
  return function stop() {
    if (stopped) return;
    stopped = true;
    clearTimeout(timer);
    timer = null;
    cancel?.();
  };
}
