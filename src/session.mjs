import { createHmac, randomBytes } from 'node:crypto';
import { safeTitle } from './card.mjs';

// Same installation, same short label. Neither identifiers nor titles go into storage.
export async function loadSalt(storage) {
  const salt = randomBytes(16).toString('hex');
  try {
    const stored = await storage.get('labelSalt');
    if (typeof stored === 'string' && /^[a-f0-9]{32}$/.test(stored)) return stored;
    await storage.set('labelSalt', salt);
  } catch { /* A temporary salt still works until restart. */ }
  return salt;
}

function unique(rows, predicate) {
  const matches = Array.isArray(rows) ? rows.filter(row => row && predicate(row)) : [];
  return matches.length === 1 ? matches[0] : undefined;
}

// Repeated records of one session count as one only when they do not conflict.
function agreed(rows, predicate) {
  const matches = Array.isArray(rows) ? rows.filter(row => row && predicate(row)) : [];
  const [first] = matches;
  return matches.every(row => row.title === first.title && row.agent === first.agent) ? first : undefined;
}

// A slow or unsupported host method must not hide other successful lookups.
async function lookup(host, name, args, signal, ms) {
  if (signal.aborted) return;
  let timer, cancel;
  try {
    const timeout = new Promise(resolve => {
      cancel = () => resolve(undefined);
      timer = setTimeout(cancel, ms);
      signal.addEventListener('abort', cancel, { once: true });
    });
    return await Promise.race([host.call(name, args), timeout]);
  } catch { return undefined; }
  finally {
    clearTimeout(timer);
    signal.removeEventListener('abort', cancel);
  }
}

export async function sessionContext(host, payload, showTitle, salt, signal, timeout = 2000) {
  const workspaceId = payload.workspaceListId ?? payload.workspaceId;
  const { sessionId, terminalId, paneKey } = payload;
  const key = JSON.stringify([workspaceId, sessionId ? 'session' : 'pane', sessionId || paneKey]);
  const code = createHmac('sha256', salt).update(key).digest('hex').slice(0, 4).toUpperCase();
  const pane = showTitle ? safeTitle(payload.title) : '';
  if (!workspaceId) return { session: pane, code };
  const call = (name, params) => lookup(host, name, params, signal, timeout);
  const [list, live, history] = await Promise.all([
    call('workspace.list', {}),
    (sessionId || terminalId) && call('agents.list', { workspaceId }),
    showTitle && sessionId && call('agent.listSessions', { workspaceId, limit: 200 }),
  ]);
  const workspace = unique(list?.workspaces, row => row.id === workspaceId)?.name;
  const current = unique(live?.agents, row => {
    if (terminalId && row.terminalId && row.terminalId !== terminalId) return false;
    if (sessionId && row.sessionId) return row.sessionId === sessionId;
    return terminalId && row.terminalId === terminalId;
  });
  const past = agreed(history?.sessions, row => row.workspaceId === workspaceId
    && row.sessionId === sessionId && (!current?.agent || row.agent === current.agent));
  const agent = past?.agent || current?.agent;
  // The dispatched task names this session only when the host confirms the same session ID.
  const task = sessionId && current?.sessionId === sessionId ? current.task?.title : '';
  const session = showTitle
    ? safeTitle(past?.title) || safeTitle(task) || pane || safeTitle(current?.title) : '';
  return { workspace, session, agent, code };
}
