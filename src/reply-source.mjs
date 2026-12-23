import { execFile as nodeExecFile } from 'node:child_process';
import { lstat as nodeLstat } from 'node:fs/promises';
import path from 'node:path';

const TIMEOUT_MS = 5000; // 整次读取的总时限，包含列表与消息核对
const MAX_BYTES = 1024 * 1024;
const MAX_ID_LENGTH = 512;
const PREVIEW_LENGTH = 200; // Orca 的 Chat 预览上限
const PREVIEW_SCAN = PREVIEW_LENGTH * 8 + 64; // Orca 生成预览时最多扫描的原文长度
// 前者会让 Electron 程序变成普通 Node，后者可注入代码或参数。
const OMITTED_ENV = new Set(['ELECTRON_RUN_AS_NODE', 'NODE_OPTIONS', 'BUN_BE_BUN', 'BUN_OPTIONS']);

const isId = (v) => typeof v === 'string' && v.length > 0 && v.length <= MAX_ID_LENGTH
  && !/[\u0000-\u001f\u007f]/.test(v);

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

/**
 * 列表时间须与事件时间完全相同。Chat 的列表时间来自会话日志，
 * 因此也接受与本轮主 Agent 成功结束时间完全相同的值，不设任何容差。
 */
function isSameTurn(row, { receivedAt, mainAgent }) {
  if (row.updatedAt === receivedAt) return true;
  return row.kind === 'chat' && mainAgent?.state === 'done' && mainAgent.outcome === 'success'
    && Number.isFinite(mainAgent.stateStartedAt) && mainAgent.stateStartedAt <= receivedAt
    && row.updatedAt === mainAgent.stateStartedAt;
}

function matchRow(stdout, worktreeId, payload) {
  let response;
  try {
    response = JSON.parse(stdout);
  } catch {
    return '';
  }
  const result = response?.ok === true ? response.result : null;
  // 列表不完整时无法证明匹配唯一。
  if (!Array.isArray(result?.agents) || result.truncated !== false) return '';

  const matches = result.agents.filter(row => row?.worktreeId === worktreeId && row.paneKey === payload.paneKey);
  if (matches.length !== 1) return null;
  const [row] = matches;
  if (row.state !== 'done' || !isSameTurn(row, payload) || !isId(row.agent)
    || !['chat', 'terminal'].includes(row.kind) || !isId(row.orcaSessionId)
    || !/^[\w-]+$/.test(row.orcaSessionId) || row.lastAssistantMessageIsToolOutput
    || typeof row.lastAssistantMessage !== 'string' || !row.lastAssistantMessage.trim()
    || /(?:…|\.\.\.)$/.test(row.lastAssistantMessage.trim())) return null;
  return row;
}

/** 与 Orca 的 normalizeOptionalField(text, 200) 等价：只折叠换行，按 UTF-16 单元截断，不留半个代理对。 */
function chatPreview(text) {
  const line = text.slice(0, PREVIEW_SCAN).trimStart().replace(/[\r\n\u2028\u2029]+/g, ' ');
  if (line.length < PREVIEW_LENGTH) return line.trimEnd();
  return line.slice(0, PREVIEW_LENGTH).replace(/[\ud800-\udbff]$/, '');
}

const normalize = (value) => value.trim().replace(/\s+/gu, ' ');
const isFullText = (text, row) => normalize(text) === normalize(row.lastAssistantMessage);

// 列表不区分工具与助手。仅核对这一会话最后一项，禁止向前寻找旧回答。
function verifiedText(stdout, row) {
  const response = JSON.parse(stdout);
  const result = response?.ok === true && response.result;
  if (result?.orcaSessionId !== row.orcaSessionId || result.agent !== row.agent
    || result.kind !== row.kind || result.state !== 'done'
    || result.source !== (row.kind === 'chat' ? 'chat' : 'transcript')
    || !Array.isArray(result.entries) || result.entries.length !== 1) return '';
  const [entry] = result.entries;
  if (entry?.kind !== 'message' || entry.role !== 'assistant' || entry.shortened
    || entry.tools?.length || typeof entry.text !== 'string' || entry.text.length > 20_000) return '';
  // 全文不一致时，只有 Chat 的截断预览可以比正文短，且必须逐字相同。
  return isFullText(entry.text, row)
    || (row.kind === 'chat' && row.lastAssistantMessage === chatPreview(entry.text)) ? entry.text.trim() : '';
}

// 工作区、窗格和结束状态已由 matchRow 核对；标题可能随时更新，不参与比较。
const STABLE_FIELDS = ['orcaSessionId', 'hostId', 'kind', 'agent', 'updatedAt', 'lastAssistantMessage'];
const isUnchanged = (before, after) => Boolean(after) && STABLE_FIELDS.every((key) => before[key] === after[key]);

async function read(payload, signal, {
  platform = process.platform,
  electron = Boolean(process.versions.electron),
  bun = Boolean(process.versions.bun),
  execPath = process.execPath,
  resourcesPath = process.resourcesPath,
  env = process.env,
  execFile = nodeExecFile,
  lstat = nodeLstat,
  timeoutMs = TIMEOUT_MS,
}) {
  const { paneKey, receivedAt } = payload;
  const state = payload.mainAgent?.state ?? payload.state;
  if (state !== 'done' || !isId(paneKey) || !Number.isFinite(receivedAt)) return '';
  const id = payload.workspaceId ?? payload.workspaceListId;
  const file = cliPath({ platform, electron, bun, execPath, resourcesPath, env });
  if (!file || !isId(id) || signal?.aborted) return '';

  const controller = new AbortController();
  const cancel = () => controller.abort();
  const timer = setTimeout(cancel, timeoutMs);
  signal?.addEventListener('abort', cancel, { once: true });
  try {
    if (!(await lstat(file)).isFile()) return ''; // 符号链接也不接受
    const options = {
      cwd: path.win32.dirname(file),
      env: Object.fromEntries(
        Object.entries(env).filter(([name]) => !OMITTED_ENV.has(name.toUpperCase())),
      ),
      shell: false,
      windowsHide: true,
      encoding: 'utf8',
      timeout: timeoutMs,
      maxBuffer: MAX_BYTES,
    };
    const invoke = args => run(execFile, file, args, options, controller.signal);
    const selector = id.startsWith('identity:') ? id : `id:${id}`;
    const listRow = async () => matchRow(
      await invoke(['agent', 'list', '--worktree', selector, '--json']), id, payload,
    );
    const row = await listRow();
    if (controller.signal.aborted || !row) return '';
    const last = await invoke(['agent', 'read', `orca_session_id:${row.orcaSessionId}`, '--limit', '1', '--json']);
    if (controller.signal.aborted) return '';
    const text = verifiedText(last, row);
    if (!text) return '';
    // 预览被截断或两个时钟不同时，单次核对不足以排除读取期间开始了新一轮。
    if (row.updatedAt !== receivedAt || !isFullText(text, row)) {
      const again = await listRow();
      if (controller.signal.aborted || !isUnchanged(row, again)) return '';
    }
    return text;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', cancel);
  }
}

/**
 * 通过 Orca 自带的 CLI 读取本轮助手回复，无法确认属于本轮时返回空字符串，从不抛错。
 * payload 为原始 agent.status.changed 事件。payload.sessionId 是服务商的会话 ID，
 * 与 orcaSessionId 无关，不参与匹配。正文只去除首尾空白，长度与转义由调用方处理。
 * options 仅供测试注入。
 */
export async function readReply(payload, signal, options = {}) {
  try {
    return await read(payload, signal, options);
  } catch {
    return '';
  }
}
