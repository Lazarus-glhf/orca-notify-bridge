import { spawn as nodeSpawn } from 'node:child_process';
import path from 'node:path';

import { startDesktopIdle } from './desktop-idle.mjs';

const MODE_ENV = 'ORCA_NOTIFY_MODE';
const PARENT_ENV = 'ORCA_NOTIFY_PARENT_PID';
const ELECTRON_ENV = 'ORCA_NOTIFY_ELECTRON';

// 看门狗按次数而非总时长判断：系统休眠唤醒后最多多计一次，不会误杀正常的子进程。
const WATCH_MS = 2000;
const STARTUP_TICKS = 15; // 首次编译可能较慢，约 30 秒
const SILENT_TICKS = 3; // 正常每秒一帧，静默约 4 到 6 秒视为卡死
const STALE_MS = 5000;
const RETRY_BASE_MS = 2000;
const RETRY_MAX_MS = 300_000;
const HEALTHY_FRAMES = 60; // 稳定运行约一分钟后重置退避
const MAX_LINE = 64;

// 固定脚本，每秒输出一行「采样时刻 空闲毫秒」。
// 前台进程的映像路径只在内存中比较，不输出；不读取标题、按键、坐标或进程列表。
// C# 须兼容 PowerShell 5.1 自带的 C# 5 编译器。
const SCRIPT = String.raw`
$ErrorActionPreference = 'Stop'
$WarningPreference = 'SilentlyContinue'
try {
  Add-Type -IgnoreWarnings -TypeDefinition @'
using System;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;

namespace OrcaNotify {
  public static class Monitor {
    [StructLayout(LayoutKind.Sequential)]
    struct LastInput { public uint Size; public uint Time; }
    enum Side { Unknown, Orca, Other }

    [DllImport("user32.dll")] static extern bool GetLastInputInfo(ref LastInput info);
    [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr window, out uint pid);
    [DllImport("user32.dll")] static extern bool IsIconic(IntPtr window);
    [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr window);
    [DllImport("kernel32.dll")] static extern ulong GetTickCount64();
    [DllImport("kernel32.dll")] static extern IntPtr OpenProcess(uint access, bool inherit, uint pid);
    [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr handle);
    [DllImport("kernel32.dll")] static extern uint WaitForSingleObject(IntPtr handle, uint timeout);
    [DllImport("kernel32.dll")] static extern IntPtr GetStdHandle(int id);
    [DllImport("kernel32.dll")]
    static extern bool WriteFile(IntPtr file, byte[] data, uint size, out uint written, IntPtr overlapped);
    [DllImport("kernel32.dll", EntryPoint = "QueryFullProcessImageNameW", CharSet = CharSet.Unicode)]
    static extern bool QueryFullProcessImageName(IntPtr process, uint flags, StringBuilder path, ref uint size);

    static ulong now;
    static ulong inputTick;
    static uint inputRaw;
    static bool hasInput;
    static string hostPath;
    static uint cachedPid;
    static bool cachedOrca;

    static void ReadInput() {
      LastInput info = new LastInput();
      info.Size = 8;
      info.Time = 0;
      if (!GetLastInputInfo(ref info)) throw new InvalidOperationException();
      now = GetTickCount64();
      // 原始值未变就沿用已换算的 64 位时刻，空闲超过 49.7 天也不会回绕。
      if (hasInput && info.Time == inputRaw) return;
      uint elapsed = unchecked((uint)now - info.Time);
      // 输入时刻略晚于当前时刻或明显无效时，保守地视为刚刚有输入。
      if (elapsed > now || elapsed > uint.MaxValue - 5000) elapsed = 0;
      inputTick = Math.Max(inputTick, now - elapsed);
      inputRaw = info.Time;
      hasInput = true;
    }

    static string ImagePath(uint pid) {
      IntPtr process = OpenProcess(0x1000, false, pid); // PROCESS_QUERY_LIMITED_INFORMATION
      if (process == IntPtr.Zero) return null;
      try {
        StringBuilder path = new StringBuilder(4096);
        uint size = 4096;
        return QueryFullProcessImageName(process, 0, path, ref size) ? path.ToString() : null;
      } finally { CloseHandle(process); }
    }

    static Side Foreground() {
      IntPtr window = GetForegroundWindow();
      if (window == IntPtr.Zero) return Side.Unknown;
      uint pid;
      GetWindowThreadProcessId(window, out pid);
      if (pid == 0) return Side.Unknown;
      if (pid != cachedPid) {
        string path = ImagePath(pid);
        if (path == null) return Side.Unknown;
        cachedOrca = String.Equals(Path.GetFileName(path), "Orca.exe", StringComparison.OrdinalIgnoreCase)
          || (hostPath != null && String.Equals(path, hostPath, StringComparison.OrdinalIgnoreCase));
        cachedPid = pid;
      }
      if (!cachedOrca || IsIconic(window) || !IsWindowVisible(window)) return Side.Other;
      return Side.Orca;
    }

    static long Wall() {
      return (DateTime.UtcNow.Ticks - 621355968000000000L) / 10000L;
    }

    public static int Run() {
      bool orcaMode = Environment.GetEnvironmentVariable("ORCA_NOTIFY_MODE") == "orca";
      uint parentPid = UInt32.Parse(Environment.GetEnvironmentVariable("ORCA_NOTIFY_PARENT_PID"));
      IntPtr parent = OpenProcess(0x00100000, false, parentPid); // SYNCHRONIZE
      if (parent == IntPtr.Zero) return 1;
      IntPtr output = GetStdHandle(-11);
      if (orcaMode && Environment.GetEnvironmentVariable("ORCA_NOTIFY_ELECTRON") == "1") {
        hostPath = ImagePath(parentPid);
      }

      uint interval = orcaMode ? 250u : 1000u;
      int samplesPerFrame = orcaMode ? 4 : 1;
      int sample = 0;
      bool first = true;
      bool inOrca = true;
      ulong activity = 0;
      long offset = 0;

      while (true) {
        ReadInput();
        // 用固定偏移换算墙上时间，无操作时「采样时刻 - 空闲」逐帧完全相同；仅在时钟明显变化时校准。
        long drift = Wall() - (long)now - offset;
        if (first || Math.Abs(drift) > 100) offset += drift;

        if (!orcaMode) {
          activity = inputTick;
        } else {
          bool wasOrca = inOrca;
          Side side = Foreground();
          // 取不到前台（锁屏、切换瞬间）时沿用上次归属；从未确定过则按 Orca 处理。
          if (side != Side.Unknown) inOrca = side == Side.Orca;
          if (first) activity = inputTick;
          else if (inOrca && !wasOrca) activity = now;
          else if (inOrca || wasOrca) activity = Math.Max(activity, inputTick);
        }
        first = false;

        if (sample == 0) {
          string line = ((long)now + offset).ToString() + " " + (now - activity).ToString() + "\n";
          byte[] data = Encoding.ASCII.GetBytes(line);
          uint written;
          // 直接 WriteFile：.NET 控制台流会吞掉管道断开错误。
          if (!WriteFile(output, data, (uint)data.Length, out written, IntPtr.Zero)) return 0;
        }
        sample = (sample + 1) % samplesPerFrame;

        // 等待父进程句柄兼作休眠，父进程退出时立即返回。
        if (WaitForSingleObject(parent, interval) != 0x102) return 0;
      }
    }
  }
}
'@
  exit [OrcaNotify.Monitor]::Run()
} catch { exit 1 }
`;

function childEnv(env, mode, parentPid, electron) {
  // PowerShell 7 的 PSModulePath 会让 5.1 加载到不兼容的模块，去掉后由 5.1 自行生成。
  const omitted = new Set(['PSMODULEPATH', MODE_ENV, PARENT_ENV, ELECTRON_ENV]);
  const result = Object.fromEntries(
    Object.entries(env).filter(([name]) => !omitted.has(name.toUpperCase())),
  );
  result[MODE_ENV] = mode;
  result[PARENT_ENV] = String(parentPid);
  // 只有宿主是 Electron 时才按宿主映像识别；普通 node.exe 不能代表 Orca。
  if (electron) result[ELECTRON_ENV] = '1';
  return result;
}

function powershellPath(systemRoot) {
  if (typeof systemRoot !== 'string' || !/^[A-Za-z]:[\\/]/.test(systemRoot)) return null;
  return path.win32.join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
}

function parseFrame(line) {
  const match = /^(\d{1,15}) (\d{1,15})\r?$/.exec(line);
  return match && { idleMs: Number(match[2]), at: Number(match[1]) };
}

let stopActive = null; // 同一模块内最多一个监听

/**
 * 持续监听不活跃时间，返回同步且可重复调用的 stop()。
 * mode：'orca' 为距最近一次操作 Orca 的时间，'system' 为距整机最后输入的时间。
 * onSample：约每秒收到 { idleMs, at }；状态不可用时收到 null。不会在本函数返回前调用。
 * 再次调用会先停止上一个监听。options 仅供测试注入。
 * Windows 使用下方的常驻脚本，其他系统见 desktop-idle.mjs。
 */
export function startMonitor(mode, onSample, {
  platform = process.platform,
  env = process.env,
  spawn = nodeSpawn,
  parentPid = process.pid,
  electron = Boolean(process.versions.electron),
  now = Date.now,
  setTimeout = globalThis.setTimeout,
  clearTimeout = globalThis.clearTimeout,
  ...desktopOptions
} = {}) {
  if (mode !== 'orca' && mode !== 'system') throw new TypeError('监听模式无效');
  if (typeof onSample !== 'function') throw new TypeError('缺少采样回调');
  stopActive?.();

  let stopped = false;
  let child = null;
  let stopDesktop = null; // 仅非 Windows
  let timer = null; // 看门狗与重试共用，两者不会同时存在
  let failures = 0;

  function emit(sample) {
    if (stopped) return;
    try {
      onSample(sample);
    } catch {
      // 回调异常不影响监听。
    }
  }

  function schedule(callback, ms) {
    clearTimeout(timer);
    timer = setTimeout(callback, ms);
    timer?.unref?.();
  }

  function release() {
    clearTimeout(timer);
    timer = null;
    const old = child;
    child = null; // 先置空，旧进程之后的事件都会被忽略
    if (!old) return;
    try {
      old.kill();
    } catch {
      // 进程可能已退出。
    }
    try {
      old.stdout?.destroy();
    } catch {
      // 管道可能已关闭。
    }
  }

  function fail() {
    release();
    const wait = Math.min(RETRY_BASE_MS * 2 ** failures, RETRY_MAX_MS);
    failures = Math.min(failures + 1, 20);
    schedule(launch, wait);
    emit(null);
  }

  function launch() {
    let current;
    try {
      current = spawn(
        powershell,
        ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', SCRIPT],
        {
          env: childEnv(env, mode, parentPid, electron),
          shell: false,
          // 不留 stdin，避免 PowerShell 等待管道输入。
          stdio: ['ignore', 'pipe', 'ignore'],
          windowsHide: true,
        },
      );
    } catch {
      fail();
      return;
    }
    child = current;

    let buffer = '';
    let frames = 0;
    let silent = 0;
    const failCurrent = () => { if (child === current) fail(); };

    function watch() {
      silent += 1;
      if (silent >= (frames ? SILENT_TICKS : STARTUP_TICKS)) failCurrent();
      else schedule(watch, WATCH_MS);
    }

    function onData(chunk) {
      if (child !== current) return;
      const lines = (buffer + chunk).split('\n');
      buffer = lines.pop();
      for (const line of lines) {
        const sample = parseFrame(line);
        if (!sample) {
          failCurrent();
          return;
        }
        // 本进程卡顿后积压的旧帧直接丢弃，等待新帧。
        if (Math.abs(now() - sample.at) > STALE_MS) continue;
        silent = 0;
        frames += 1;
        if (frames === HEALTHY_FRAMES) failures = 0;
        emit(sample);
        if (child !== current) return;
      }
      if (buffer.length > MAX_LINE) failCurrent();
    }

    // 监听器保留到进程结束，避免停止后的迟到 error 变成未捕获异常。
    current.on('error', failCurrent);
    current.on('exit', failCurrent);
    current.stdout.on('error', failCurrent);
    current.stdout.on('data', onData);
    current.stdout.setEncoding('utf8');
    current.unref?.();
    current.stdout.unref?.();
    schedule(watch, WATCH_MS);
  }

  function stop() {
    if (stopped) return;
    stopped = true;
    if (stopActive === stop) stopActive = null;
    stopDesktop?.();
    release();
  }

  stopActive = stop;
  const powershell = platform === 'win32' ? powershellPath(env.SystemRoot) : null;
  if (platform !== 'win32') {
    stopDesktop = startDesktopIdle(mode, emit, {
      ...desktopOptions, platform, env, spawn, electron, now, setTimeout, clearTimeout,
    });
  }
  if (powershell) schedule(launch, 0);
  else if (!stopDesktop) queueMicrotask(() => emit(null)); // 环境不支持，重试没有意义
  return stop;
}
