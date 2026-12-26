import assert from 'node:assert/strict';
import { EventEmitter, once } from 'node:events';
import { PassThrough } from 'node:stream';
import { test } from 'node:test';
import { muteEnd } from '../src/control.mjs';
import { localBridge } from '../src/local-bridge.mjs';

test('静音期限按电脑日历计算，最长 7 天', () => {
  const now = new Date(2026, 11, 31, 22, 35, 12).getTime();
  assert.equal(muteEnd('tomorrow-08:00', now), new Date(2027, 0, 1, 8).getTime());
  assert.equal(muteEnd('168h', now), now + 7 * 86400000);
  for (const value of ['169h', '0m', '-1h', '60', '1.5h', '30m extra']) assert.equal(muteEnd(value, now), 0);
});

const TOOL = 'C:\\Users\\me\\AppData\\Local\\OrcaNotifyBridge\\orca-notify.exe';
const flush = () => new Promise((resolve) => { setImmediate(resolve); });

function harness() {
  const children = [];
  const calls = [];
  const bridge = localBridge({ platform: 'win32',
    locate: async () => ({ state: 'ready', file: TOOL }),
    launch(file, args, opts) {
      assert.equal(file, TOOL);
      assert.deepEqual(args, ['--bridge']);
      assert.deepEqual(opts.stdio, ['pipe', 'pipe', 'ignore']);
      const proc = Object.assign(new EventEmitter(), {
        stdout: new PassThrough(), stdin: new PassThrough(),
        kill() { this.killed = true; },
      });
      children.push(proc);
      return proc;
    },
    async run(file, [arg]) {
      assert.equal(file, TOOL);
      calls.push(arg);
      return { stdout: 'Notify Bridge · 本机' };
    },
  });
  return { children, calls, bridge };
}

test('子进程握手、分帧、请求异常、断开与重连', async () => {
  const { children, bridge } = harness();
  const lost = [];
  const start = () => bridge.start(async (s) => {
    if (s !== 'status') throw new Error('private');
    return { ok: true, message: '中文\n状态' };
  }, (msg) => lost.push(msg));
  const pending = start();
  await flush();
  const [child] = children;
  child.stdout.write('rea');
  child.stdout.write('dy\r\n');
  await pending;
  for (const cmd of ['status', 'unknown']) {
    const data = once(child.stdin, 'data');
    child.stdout.write(`${cmd}\n`);
    const [line] = await data;
    const reply = JSON.parse(line.toString());
    assert.equal(reply.ok, cmd === 'status');
    assert.equal(reply.message.includes('private'), false);
    assert.equal(line.toString().split('\n').length, 2);
  }
  child.emit('close');
  assert.equal(bridge.running(), false);
  assert.equal(lost.length, 1);
  const again = start();
  await flush();
  children[1].stdout.write('ready\n');
  await again;
  bridge.stop();
  children[1].emit('close');
  assert.equal(children[1].killed, true);
  assert.equal(lost.length, 1);
});

test('握手失败关闭子进程，检测和检查只调用已安装的工具', async () => {
  const { bridge, children, calls } = harness();
  const pending = bridge.start(assert.fail, assert.fail);
  await flush();
  children[0].stdout.write('invalid\n');
  await assert.rejects(pending, /连接失败/);
  assert.equal(children[0].killed, true);
  assert.equal(bridge.running(), false);
  assert.equal(await bridge.inspect(), 'ready');
  assert.deepEqual(calls, []);
  assert.equal(await bridge.verify(), 'ready');
  await bridge.check();
  assert.deepEqual(calls, ['--installed', 'status']);
});
