import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const script = fileURLToPath(new URL('package_release_test.py', import.meta.url));
const missing = ['python3', 'git'].find((name) => spawnSync(name, ['--version']).status !== 0);

test('发布打包脚本', { skip: missing && `未找到 ${missing}` }, () => {
  const result = spawnSync('python3', ['-I', '-B', script], { encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
});
