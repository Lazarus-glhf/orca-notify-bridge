import { execFile, spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const exec = promisify(execFile);
const binary = fileURLToPath(new URL('../bin/orca-notify.exe', import.meta.url));
const failure = '本机控制连接失败，请检查是否有其他 Orca 实例已开启控制，再重新检查。';

// The bundled executable owns the Windows pipe. Only a bounded command string
// crosses stdout. Never send panel snapshots or service configuration to it.
export function localBridge({ launch = spawn, run = exec, platform = process.platform } = {}) {
  let child;
  const invoke = (arg) => run(binary, [arg], { windowsHide: true, timeout: 6000, maxBuffer: 4096 });
  function stop() {
    const previous = child;
    child = undefined;
    previous?.kill();
  }
  return {
    available: platform === 'win32', stop,
    running: () => Boolean(child),
    installed: () => invoke('--installed').then(() => true, () => false),
    install: () => invoke('--install'),
    uninstall: () => invoke('--uninstall'),
    async check() {
      const { stdout } = await invoke('status');
      if (!stdout.includes('Notify Bridge')) throw new Error(failure);
    },
    start(handle, disconnected) {
      if (child) return Promise.resolve();
      return new Promise((resolve, reject) => {
        const proc = launch(binary, ['--bridge'], { windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] });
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
