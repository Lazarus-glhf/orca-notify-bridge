import { createHash } from 'node:crypto';
import { lstat as nodeLstat, readFile as nodeReadFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';

/** 独立发布的 orca-notify 0.9.0（Windows x64）原版。更换工具时必须同步修改。 */
export const TOOL_SHA256 = '1a8a59370922debda84d8fc9f867c6b9284b9f94a9270580a97204973f995ebe';
const MAX_BYTES = 32 * 1024 * 1024;

/**
 * 与 cli/install_windows.go 相同的固定安装位置。不查 PATH，也不接受面板传入的路径。
 * 环境变量只决定去哪里找，能否运行由 SHA256 决定。
 */
export function toolPath(env = process.env, home = homedir()) {
  const win = path.win32;
  const base = env.LOCALAPPDATA || win.join(home, 'AppData', 'Local');
  if (!/^[A-Za-z]:[\\/]/.test(base) || /[;%]/.test(base) || base.split(/[\\/]/).includes('..')) return null;
  return win.join(base, 'OrcaNotifyBridge', 'orca-notify.exe');
}

/**
 * 只读取和校验文件，不运行任何程序。state 为 ready、missing、invalid 或 unsupported，
 * 只有 ready 才附带 file。其余选项仅供测试注入。
 */
export async function findTool({
  platform = process.platform, env, home, sha256 = TOOL_SHA256,
  lstat = nodeLstat, readFile = nodeReadFile,
} = {}) {
  if (platform !== 'win32') return { state: 'unsupported' };
  const file = toolPath(env, home);
  if (!file) return { state: 'missing' };
  try {
    // lstat 会把符号链接和目录联接都识别为链接，两者均不接受。
    if (!(await lstat(path.win32.dirname(file))).isDirectory()) return { state: 'invalid' };
    const info = await lstat(file);
    if (!info.isFile() || info.size > MAX_BYTES) return { state: 'invalid' };
    const digest = createHash('sha256').update(await readFile(file)).digest('hex');
    return digest === sha256 ? { state: 'ready', file } : { state: 'invalid' };
  } catch (error) {
    return { state: error?.code === 'ENOENT' ? 'missing' : 'invalid' };
  }
}
