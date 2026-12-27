// 公开示例的隐私回归：内置示例只用虚构工作区，仓库文本中的用户目录只用占位名称。
// 这里只列允许的虚构值，失败信息也只给出文件名，不要写入或回显任何真实名称。
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { test } from 'node:test';

import { DEFAULT_CONTENT } from '../src/content.mjs';
import { DEFAULT_STYLE } from '../src/style.mjs';
import { createWorker } from '../src/worker.mjs';

const ROOT = new URL('../', import.meta.url);
const FOLDERS = ['cli', 'panel', 'scripts', 'src', 'test'];
const TEXT = /\.(?:css|go|html|js|json|md|mjs|py|sh)$/;
const USER_FOLDER = /[\\/](?:home|users)[\\/]+([^\\/\s'"`,;:?)\]]+)/gi;
const PLACEHOLDERS = ['alice', 'alice.w', '爱丽丝alice', 'me', 'u', '甲'];

async function samples(language) {
  const handlers = new Map();
  const register = (name, handler) => {
    handlers.set(name, handler);
    return { dispose() {} };
  };
  const stored = new Map([['language', language]]);
  const worker = createWorker({
    events: { on: register }, commands: { register }, panels: { handle: register, post() {} },
    storage: { get: async (key) => stored.get(key), set: async () => {}, delete: async () => {} },
    secrets: { get: async () => undefined, set: async () => {}, delete: async () => {} },
    host: { call: async () => undefined },
  }, {
    startMonitor: () => () => {},
    bridge: {
      available: true, inspect: async () => 'missing', verify: async () => 'missing',
      start: async () => {}, check: async () => {}, running: () => false, stop() {},
    },
    fetch: async () => { throw new Error('示例不应联网'); },
  });
  await worker.start();
  const style = { ...DEFAULT_STYLE, preset: 'custom', title: '{{workspace}}', body: '{{workspace}}', keyword: '' };
  const results = [];
  for (const kind of ['attention', 'success', 'failure', 'cancelled', 'neutral']) {
    for (const replyExample of ['question', 'completed', 'replied', 'missing', 'sensitive']) {
      results.push(await handlers.get('notify.sample')({
        kind, replyExample, style, content: { ...DEFAULT_CONTENT, enabled: true },
      }));
    }
  }
  worker.stop();
  return results;
}

test('内置示例在两种语言下都只用虚构的工作区名', async () => {
  for (const language of ['zh-CN', 'en']) {
    for (const { ok, title, body } of await samples(language)) {
      assert.deepEqual({ ok, title, body }, { ok: true, title: 'Demo', body: 'Demo' });
    }
  }
});

test('仓库文本中的用户目录只用占位名称', async () => {
  const files = (await readdir(ROOT)).filter((name) => TEXT.test(name));
  for (const folder of FOLDERS) {
    for (const name of await readdir(new URL(`${folder}/`, ROOT))) {
      if (TEXT.test(name)) files.push(`${folder}/${name}`);
    }
  }
  assert.ok(files.length > 50);
  const found = [];
  for (const file of files) {
    const text = await readFile(new URL(file, ROOT), 'utf8');
    if ([...text.matchAll(USER_FOLDER)].some((match) => !PLACEHOLDERS.includes(match[1]))) found.push(file);
  }
  assert.deepEqual(found, [], '以上文件含未登记的用户目录名，请改用占位名称');
});
