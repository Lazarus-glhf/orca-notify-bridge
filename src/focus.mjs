import { execFile as nodeExecFile } from 'node:child_process';
import path from 'node:path';

const TIMEOUT_MS = 4000;
const HOST_PID_ENV = 'ORCA_NOTIFY_HOST_PID';

// 固定脚本，只输出 active / inactive / unknown；不读取标题或窗口文字，也不输出进程名。
const SCRIPT = String.raw`
$ErrorActionPreference = 'Stop'
try {
  Add-Type -Namespace OrcaNotify -Name User32 -MemberDefinition '
    [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint processId);
    [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr hWnd);
    [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr hWnd);
  '
  $window = [OrcaNotify.User32]::GetForegroundWindow()
  if ($window -eq [IntPtr]::Zero) { 'unknown'; exit 0 }

  [uint32]$foregroundPid = 0
  [void][OrcaNotify.User32]::GetWindowThreadProcessId($window, [ref]$foregroundPid)
  if ($foregroundPid -eq 0) { 'unknown'; exit 0 }

  $foreground = Get-Process -Id $foregroundPid
  $isOrca = $foreground.ProcessName -eq 'Orca'
  if (-not $isOrca -and $env:ORCA_NOTIFY_HOST_PID -match '^[0-9]+$') {
    $hostProcess = Get-Process -Id ([int]$env:ORCA_NOTIFY_HOST_PID)
    $isOrca = ($hostProcess.Id -eq $foreground.Id) -or
      ($hostProcess.Path -and ($hostProcess.Path -eq $foreground.Path))
  }

  if ([OrcaNotify.User32]::GetForegroundWindow() -ne $window) { 'unknown' }
  elseif (-not $isOrca) { 'inactive' }
  elseif ([OrcaNotify.User32]::IsIconic($window)) { 'inactive' }
  elseif (-not [OrcaNotify.User32]::IsWindowVisible($window)) { 'inactive' }
  else { 'active' }
} catch { 'unknown' }
`;

function childEnv(env, hostPid) {
  // PowerShell 7 的 PSModulePath 会让 5.1 加载到不兼容的模块，去掉后由 5.1 自行生成。
  const omitted = new Set(['PSMODULEPATH', HOST_PID_ENV]);
  const result = Object.fromEntries(
    Object.entries(env).filter(([name]) => !omitted.has(name.toUpperCase())),
  );
  if (hostPid !== null) result[HOST_PID_ENV] = String(hostPid);
  return result;
}

/**
 * Orca 是否在 Windows 桌面前台：active / inactive / unknown。从不 reject。
 * 参数仅供测试注入，正常调用不传。
 */
export async function desktopState({
  platform = process.platform,
  env = process.env,
  execFile = nodeExecFile,
  // 只有宿主是 Electron 时才按宿主识别；普通 node.exe 不能代表 Orca。
  hostPid = process.versions.electron ? process.pid : null,
} = {}) {
  if (platform !== 'win32') return 'unknown';

  const systemRoot = env.SystemRoot;
  if (typeof systemRoot !== 'string' || !/^[A-Za-z]:[\\/]/.test(systemRoot)) return 'unknown';
  const powershell = path.win32.join(
    systemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe',
  );

  return new Promise((resolve) => {
    try {
      const child = execFile(
        powershell,
        ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', SCRIPT],
        {
          encoding: 'utf8',
          env: childEnv(env, hostPid),
          maxBuffer: 4096,
          shell: false,
          timeout: TIMEOUT_MS,
          windowsHide: true,
        },
        (error, stdout) => {
          const state = error ? '' : String(stdout).trim();
          resolve(state === 'active' || state === 'inactive' ? state : 'unknown');
        },
      );
      // 关闭 stdin，避免 PowerShell 等待管道输入。
      child?.stdin?.on('error', () => {});
      child?.stdin?.end();
    } catch {
      resolve('unknown');
    }
  });
}
