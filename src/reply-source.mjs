import { execFile as nodeExecFile } from 'node:child_process';
import { lstat as nodeLstat } from 'node:fs/promises';
import path from 'node:path';

const TIMEOUT_MS = 5000; // 整次读取的总时限，包含列表与消息核对
const MAX_BYTES = 1024 * 1024;
const MAX_ID_LENGTH = 512;
const HOST_LIST_LIMIT = 50; // 宿主 agents.list 的条数上限
const PROMPT_ENTRIES = 20; // 待处理项之后可能还有并行的工具，只在最近这些条目中查找
const MAX_TEXT = 20_000;
const PREVIEW_LENGTH = 200; // Orca 的 Chat 预览上限
const PREVIEW_SCAN = PREVIEW_LENGTH * 8 + 64; // Orca 生成预览时最多扫描的原文长度
// 前者会让 Electron 程序变成普通 Node，后者可注入代码或参数。
const OMITTED_ENV = new Set(['ELECTRON_RUN_AS_NODE', 'NODE_OPTIONS', 'BUN_BE_BUN', 'BUN_OPTIONS']);

const isId = (v) => typeof v === 'string' && v.length > 0 && v.length <= MAX_ID_LENGTH
  && !/[\u0000-\u001f\u007f]/.test(v);
const isTime = (v) => Number.isFinite(v) && v > 0;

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
function untilAbort(promise, signal) {
  return new Promise((resolve) => {
    if (signal.aborted) resolve(undefined);
    signal.addEventListener('abort', () => resolve(undefined), { once: true });
    promise.then(resolve, () => resolve(undefined));
  });
}

function parseResult(stdout) {
  try {
    const response = JSON.parse(stdout);
    return response?.ok === true ? response.result : null;
  } catch {
    return null;
  }
}

/** 在完整的列表中找到事件所属窗格的唯一一行。 */
function matchRow(stdout, worktreeId, paneKey) {
  const result = parseResult(stdout);
  // 列表不完整时无法证明匹配唯一。
  if (!Array.isArray(result?.agents) || result.truncated !== false) return null;
  const matches = result.agents.filter(row => row?.worktreeId === worktreeId && row.paneKey === paneKey);
  if (matches.length !== 1) return null;
  const [row] = matches;
  return isId(row.agent) && ['chat', 'terminal'].includes(row.kind) && isId(row.orcaSessionId)
    && /^[\w-]+$/.test(row.orcaSessionId) ? row : null;
}

/** 该行已结束，且带有可用于核对正文的助手消息预览。 */
function isReplyRow(row) {
  return row?.state === 'done' && !row.lastAssistantMessageIsToolOutput
    && typeof row.lastAssistantMessage === 'string' && row.lastAssistantMessage.trim() !== ''
    && !/(?:…|\.\.\.)$/.test(row.lastAssistantMessage.trim());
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

/**
 * 仅用于原生 Chat：由宿主 agents.list 证明会话仍处于事件所述的那个状态。
 * 会话 ID 只取事件自带的值；进入状态的时刻须完全相同，不设容差。
 */
async function isHostTurn(cli, row, { sessionId, state, receivedAt, mainAgent }) {
  const startedAt = mainAgent?.stateStartedAt;
  if (row.kind !== 'chat' || !isTime(row.updatedAt) || !isId(sessionId)
    || state !== row.state || mainAgent?.state !== row.state || !isTime(startedAt) || startedAt > receivedAt
    || (state === 'done' && mainAgent.outcome !== 'success')) return false;
  const { agents, truncated = false } = (await cli.hostAgents()) ?? {};
  // 宿主可能不带 truncated；带了就必须明确为 false。列表达到上限时也可能被截断，无法证明唯一。
  if (truncated !== false || !Array.isArray(agents) || agents.length >= HOST_LIST_LIMIT) return false;
  const matches = agents.filter(item => item?.sessionId === sessionId);
  return matches.length === 1 && matches[0].agent === row.agent && matches[0].state === state
    && matches[0].stateStartedAt === startedAt;
}

/** 与 Orca 的 normalizeOptionalField(text, 200) 等价：只折叠换行，按 UTF-16 单元截断，不留半个代理对。 */
function chatPreview(text) {
  const line = text.slice(0, PREVIEW_SCAN).trimStart().replace(/[\r\n\u2028\u2029]+/g, ' ');
  if (line.length < PREVIEW_LENGTH) return line.trimEnd();
  return line.slice(0, PREVIEW_LENGTH).replace(/[\ud800-\udbff]$/, '');
}

const normalize = (value) => value.trim().replace(/\s+/gu, ' ');
const isFullText = (text, row) => normalize(text) === normalize(row.lastAssistantMessage);

/** 读取结果须属于列表中的同一会话。 */
const belongsTo = (result, row) => result?.orcaSessionId === row.orcaSessionId && result.agent === row.agent
  && result.kind === row.kind && result.source === (row.kind === 'chat' ? 'chat' : 'transcript')
  && Array.isArray(result.entries);

/** 条目是与列表预览一致的助手消息时返回正文。 */
function entryText(entry, row) {
  if (entry?.kind !== 'message' || entry.role !== 'assistant' || entry.shortened
    || entry.tools?.length || typeof entry.text !== 'string' || entry.text.length > MAX_TEXT) return '';
  // 全文不一致时，只有 Chat 的截断预览可以比正文短，且必须逐字相同。
  return isFullText(entry.text, row)
    || (row.kind === 'chat' && row.lastAssistantMessage === chatPreview(entry.text)) ? entry.text.trim() : '';
}

// 列表不区分工具与助手。仅核对这一会话最后一项，禁止向前寻找旧回答。
function verifiedText(result, row) {
  return belongsTo(result, row) && result.state === 'done' && result.entries.length === 1
    ? entryText(result.entries[0], row) : '';
}

/** Chat 的会话日志可能稍晚落盘：末条仍是工具，或回复已在但轮次尚未标记结束。 */
function isUnsettled(result, row) {
  return row.kind === 'chat' && belongsTo(result, row) && result.state === undefined && result.entries.length === 1
    && (result.entries[0]?.kind === 'tool' || entryText(result.entries[0], row) !== '');
}

// 工作区和窗格已由 matchRow 核对；标题可能随时更新，不参与比较。
const STABLE_FIELDS = ['state', 'orcaSessionId', 'hostId', 'kind', 'agent', 'updatedAt', 'lastAssistantMessage'];
const isUnchanged = (before, after) => Boolean(after) && STABLE_FIELDS.every((key) => before[key] === after[key]);

async function findReply(cli, payload) {
  const row = await cli.listRow();
  if (!isReplyRow(row)) return '';
  let viaHost = !isSameTurn(row, payload);
  if (viaHost && !(await isHostTurn(cli, row, payload))) return '';
  const recheck = async () => {
    const again = await cli.listRow();
    return isReplyRow(again) && isUnchanged(row, again) && (!viaHost || await isHostTurn(cli, row, payload));
  };

  let result = await cli.read(row, 1);
  if (isUnsettled(result, row)) {
    // 仅在列表与宿主都证明仍是同一轮时重读一次，仍只看最后一条。
    viaHost = true;
    if (!(await recheck())) return '';
    result = await cli.read(row, 1);
  }
  const text = verifiedText(result, row);
  if (!text) return '';
  // 预览被截断或两个时钟不同时，单次核对不足以排除读取期间开始了新一轮。
  const settled = !viaHost && row.updatedAt === payload.receivedAt && isFullText(text, row);
  return settled || await recheck() ? text : '';
}

const PROMPT_KINDS = { waiting: 'question', blocked: 'approval' };

/** 返回唯一的待处理项；有任何歧义，或其后出现用户消息、上下文清除等边界时返回 null。 */
function pendingPrompt(result, row) {
  // 有待处理项时 Orca 不给出轮次状态；给出时不得与列表矛盾。
  if (!belongsTo(result, row) || result.entries.length > PROMPT_ENTRIES
    || (result.state !== undefined && result.state !== row.state)) return null;
  let found = null;
  for (const entry of result.entries) {
    const asks = entry?.kind === 'question' || entry?.kind === 'approval';
    if (asks && typeof entry.pending !== 'boolean') return null;
    if (asks && entry.pending) {
      if (found) return null;
      found = entry;
    } else if (found && !asks && entry?.kind !== 'tool'
      && !(entry?.kind === 'message' && entry.role === 'assistant')) return null;
  }
  if (found?.kind !== PROMPT_KINDS[row.state] || found.shortened || typeof found.text !== 'string'
    || !found.text.trim() || found.text.length > MAX_TEXT) return null;
  return { kind: found.kind, text: found.text.trim() };
}

async function findPrompt(cli, payload) {
  const row = await cli.listRow();
  if (!row || !(await isHostTurn(cli, row, payload))) return null;
  const prompt = pendingPrompt(await cli.read(row, PROMPT_ENTRIES), row);
  if (!prompt || !isUnchanged(row, await cli.listRow())) return null;
  return await isHostTurn(cli, row, payload) ? prompt : null;
}

/** 核对运行环境后执行 task；环境不符、取消或超时返回 undefined。 */
async function withCli(task, payload, signal, {
  platform = process.platform,
  electron = Boolean(process.versions.electron),
  bun = Boolean(process.versions.bun),
  execPath = process.execPath,
  resourcesPath = process.resourcesPath,
  env = process.env,
  execFile = nodeExecFile,
  lstat = nodeLstat,
  timeoutMs = TIMEOUT_MS,
  listAgents,
}) {
  const { paneKey, receivedAt } = payload;
  if (!isId(paneKey) || !Number.isFinite(receivedAt)) return undefined;
  const id = payload.workspaceId ?? payload.workspaceListId;
  const file = cliPath({ platform, electron, bun, execPath, resourcesPath, env });
  if (!file || !isId(id) || signal?.aborted) return undefined;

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
      maxBuffer: MAX_BYTES,
    };
    const invoke = args => run(execFile, file, args, options, controller.signal);
    const selector = id.startsWith('identity:') ? id : `id:${id}`;
    // 中止后各步都得到空结果，因此不会再启动新的命令或查询。
    const value = await task({
      listRow: async () => matchRow(
        await invoke(['agent', 'list', '--worktree', selector, '--json']), id, paneKey,
      ),
      read: async (row, limit) => parseResult(await invoke(
        ['agent', 'read', `orca_session_id:${row.orcaSessionId}`, '--limit', String(limit), '--json'],
      )),
      hostAgents: async () => (typeof listAgents === 'function' && !controller.signal.aborted
        ? untilAbort(Promise.resolve().then(listAgents), controller.signal) : undefined),
    }, payload);
    return controller.signal.aborted ? undefined : value;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', cancel);
  }
}

/**
 * 通过 Orca 自带的 CLI 读取本轮助手回复，无法确认属于本轮时返回空字符串，从不抛错。
 * payload 为原始 agent.status.changed 事件。payload.sessionId 是服务商的会话 ID，
 * 与 orcaSessionId 无关，只用于核对宿主状态。正文只去除首尾空白，长度与转义由调用方处理。
 * options.listAgents 查询事件所属工作区的 agents.list；其余选项仅供测试注入。
 */
export async function readReply(payload, signal, options = {}) {
  try {
    if ((payload.mainAgent?.state ?? payload.state) !== 'done') return '';
    return await withCli(findReply, payload, signal, options) ?? '';
  } catch {
    return '';
  }
}

/**
 * 读取原生 Chat（含 Bot）当前唯一的待回答问题或授权标题，参数同 readReply。
 * 返回 { kind: 'question' | 'approval', text }；无法确认时返回 null，从不抛错。
 */
export async function readPrompt(payload, signal, options = {}) {
  try {
    if (!Object.hasOwn(PROMPT_KINDS, payload.mainAgent?.state)) return null;
    return await withCli(findPrompt, payload, signal, options) ?? null;
  } catch {
    return null;
  }
}
