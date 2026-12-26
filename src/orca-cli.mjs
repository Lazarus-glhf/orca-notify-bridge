import { execFile as nodeExecFile } from 'node:child_process';
import { lstat as nodeLstat } from 'node:fs/promises';
import path from 'node:path';

const TIMEOUT_MS = 5000; // 一次任务的总时限，包含其中全部命令
const MAX_BYTES = 1024 * 1024;
// 前者会让 Electron 程序变成普通 Node，后者可注入代码或参数。
const OMITTED_ENV = new Set(['ELECTRON_RUN_AS_NODE', 'NODE_OPTIONS', 'BUN_BE_BUN', 'BUN_OPTIONS']);

/** 通过桌面 Worker 的宿主路径定位 CLI，不查 PATH、cwd 或注册表。 */
function cliPath({ platform, electron, bun, execPath, resourcesPath, env }) {
  const win = path.win32;
  if (platform !== 'win32') return null;
  if (typeof execPath !== 'string' || !/^[A-Za-z]:[\\/]/.test(execPath)) return null;
  const host = win.normalize(execPath);
  if (bun && /^orca-runtime(?:-[a-f0-9]{16})?\.exe$/i.test(win.basename(host))) {
    // AOT Worker 由 Orca 传入安装资源目录，运行时本身可能位于用户数据目录。
    const dir = env.ORCA_APP_RESOURCES_PATH;
    if (typeof dir !== 'string' || !/^[A-Za-z]:[\\/]/.test(dir)
      || win.basename(dir).toLowerCase() !== 'resources' || dir.split(/[\\/]/).includes('..')) return null;
    return win.join(dir, 'bin', 'orca.exe');
  }
  if (!electron || win.basename(host).toLowerCase() !== 'orca.exe') return null;

  const resources = win.join(win.dirname(host), 'resources');
  // resourcesPath 可能缺失；存在时必须与宿主程序属于同一安装。
  if (resourcesPath != null && (typeof resourcesPath !== 'string'
    || win.relative(resources, win.normalize(resourcesPath)) !== '')) return null;
  return win.join(resources, 'bin', 'orca.exe');
}

/** 返回标准输出；失败、超时或取消均返回空字符串，错误内容直接丢弃。 */
function run(execFile, file, args, options, signal) {
  return new Promise((resolve) => {
    if (signal.aborted) {
      resolve('');
      return;
    }
    // 不等子进程真正退出，避免管道被孙进程占用时卡住。
    signal.addEventListener('abort', () => resolve(''), { once: true });
    try {
      const child = execFile(file, args, { ...options, signal }, (error, stdout) => {
        resolve(error ? '' : stdout);
      });
      child?.stdin?.on('error', () => {});
      child?.stdin?.end();
    } catch {
      resolve('');
    }
  });
}

/** 等待 promise；中止或失败时得到 undefined，不会一直挂起。 */
export function untilAbort(promise, signal) {
  return new Promise((resolve) => {
    const cancel = () => resolve(undefined);
    if (signal.aborted) cancel();
    signal.addEventListener('abort', cancel, { once: true });
    promise.then(resolve, cancel).finally(() => signal.removeEventListener('abort', cancel));
  });
}

/** 取出 CLI 的 JSON 结果；格式不对或命令报告失败时返回 null。 */
export function parseResult(stdout) {
  try {
    const response = JSON.parse(stdout);
    return response?.ok === true ? response.result : null;
  } catch {
    return null;
  }
}

/**
 * 核对运行环境后执行 task(invoke, signal)；环境不符、取消或超时返回 undefined。
 * invoke(args) 运行一次 Orca 自带的 CLI。其余选项仅供测试注入。
 */
export async function withOrcaCli(task, signal, {
  platform = process.platform,
  electron = Boolean(process.versions.electron),
  bun = Boolean(process.versions.bun),
  execPath = process.execPath,
  resourcesPath = process.resourcesPath,
  env = process.env,
  execFile = nodeExecFile,
  lstat = nodeLstat,
  timeoutMs = TIMEOUT_MS,
  maxBuffer = MAX_BYTES,
} = {}) {
  const file = cliPath({ platform, electron, bun, execPath, resourcesPath, env });
  if (!file || signal?.aborted) return undefined;

  const controller = new AbortController();
  const cancel = () => controller.abort();
  const timer = setTimeout(cancel, timeoutMs);
  signal?.addEventListener('abort', cancel, { once: true });
  try {
    if (!(await lstat(file)).isFile()) return undefined; // 符号链接也不接受
    const options = {
      cwd: path.win32.dirname(file),
      env: Object.fromEntries(
        Object.entries(env).filter(([name]) => !OMITTED_ENV.has(name.toUpperCase())),
      ),
      shell: false,
      windowsHide: true,
      encoding: 'utf8',
      timeout: timeoutMs,
      maxBuffer,
    };
    // 中止后各步都得到空结果，因此不会再启动新的命令或查询。
    const value = await task(
      (args) => run(execFile, file, args, options, controller.signal), controller.signal,
    );
    return controller.signal.aborted ? undefined : value;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', cancel);
  }
}
