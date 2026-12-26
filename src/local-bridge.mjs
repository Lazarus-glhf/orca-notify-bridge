import { execFile, spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { promisify } from 'node:util';

import { findTool } from './control-tool.mjs';

const exec = promisify(execFile);
const failure = '本机控制连接失败，请检查是否有其他 Orca 实例已开启控制，再重新检测。';

// The separately installed executable owns the Windows pipe. Its hash is checked
// before every launch. Only a bounded command string crosses stdout. Never send
// panel snapshots or service configuration to it.
export function localBridge({ launch = spawn, run = exec, platform = process.platform,
  locate = () => findTool({ platform }) } = {}) {
  let child;
  let turn = 0; // invalidates a start that is still checking the file
  const execute = (file, arg) => run(file, [arg], { windowsHide: true, timeout: 6000, maxBuffer: 4096 });
  async function trusted() {
    const { state, file } = await locate();
    if (state !== 'ready') throw new Error(failure);
    return file;
  }
  function stop() {
    turn += 1;
    const previous = child;
    child = undefined;
    previous?.kill();
  }
  return {
    available: platform === 'win32', stop,
    running: () => Boolean(child),
    /** File check only, never runs the tool. */
    inspect: async () => (await locate()).state,
    /** File check, then the tool's own check of its install record and user PATH. */
    async verify() {
      const { state, file } = await locate();
      if (state !== 'ready') return state;
      return execute(file, '--installed').then(() => 'ready', () => 'unregistered');
    },
    async check() {
      const { stdout } = await execute(await trusted(), 'status');
      if (!stdout.includes('Notify Bridge')) throw new Error(failure);
    },
    async start(handle, disconnected) {
      if (child) return;
      turn += 1;
      const current = turn;
      const file = await trusted();
      if (current !== turn) throw new Error(failure);
      await new Promise((resolve, reject) => {
        const proc = launch(file, ['--bridge'], { windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] });
        child = proc;
        let ready = false;
        const lines = createInterface({ input: proc.stdout, crlfDelay: Infinity });
        const timer = setTimeout(fail, 3000);
        function fail() {
          clearTimeout(timer);
          lines.close();
          if (child === proc) {
            stop();
            if (ready) disconnected(failure);
          }
          if (!ready) reject(new Error(failure));
        }
        for (const emitter of [proc, lines, proc.stdin]) emitter.on('error', fail);
        proc.once('close', fail);
        lines.on('line', async (command) => {
          if (proc !== child) return;
          if (!ready) {
            if (command !== 'ready') return fail();
            clearTimeout(timer);
            ready = true;
            resolve();
            return;
          }
          let reply;
          try { reply = await handle(command); }
          catch { reply = { ok: false, message: '操作失败，请检查插件状态。' }; }
          if (child === proc) proc.stdin.write(JSON.stringify(reply) + '\n');
        });
      });
    },
  };
}
