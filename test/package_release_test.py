"""打包脚本测试。只在临时目录中创建 Git 仓库，不联网。

python3 -I -B test/package_release_test.py
"""
import contextlib
import importlib.util
import io
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from unittest import mock
import zipfile

sys.dont_write_bytecode = True
ROOT = Path(__file__).resolve().parent.parent
SPEC = importlib.util.spec_from_file_location(
    'package_release', ROOT / 'scripts' / 'package_release.py')
release = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(release)

EXE = b'MZ\0fake-cli'
VERSION = '1.2.3'


def sample():
    plugin = {
        'id': release.PLUGIN_ID, 'version': VERSION, 'license': 'MIT',
        'engines': {'orca': release.MIN_ORCA}, 'main': 'src/worker.mjs',
        'capabilities': [{'kind': kind} for kind in release.CAPABILITIES],
        'contributes': {'panels': [{'entry': 'panel/index.html'}]},
    }
    files = {
        'LICENSE': (ROOT / 'LICENSE').read_bytes(),
        'README.md': f'# 示例 {VERSION}\n'.encode(),
        'orca-plugin.json': json.dumps(plugin).encode(),
        'package.json': json.dumps({'version': VERSION, 'license': 'MIT'}).encode(),
        'cli/README.md': f'{release.CLI_VERSION} {release.sha256(EXE)}\n'.encode(),
        'cli/main.go': f'const version = "{release.CLI_VERSION}"\n'.encode(),
        'src/worker.mjs': b"import { SHA } from './tool.mjs';\n",
        'src/tool.mjs': f"export const SHA = '{release.sha256(EXE)}';\n".encode(),
        'panel/index.html': b'<script src="panel.js" defer></script>\n',
        'panel/panel.js': b'// panel\n',
        'test/a.test.mjs': b'// test\n',
    }
    for name in release.CLI_LICENSES:
        files[f'bin/{name}'] = (ROOT / 'bin' / name).read_bytes()
    return files


class ReleaseTest(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.temp = Path(temp.name).resolve()
        self.repo = self.temp / 'repo'
        self.repo.mkdir()
        self.exe = self.temp / 'input.exe'
        self.exe.write_bytes(EXE)
        patch = mock.patch.object(release, 'CLI_SHA256', release.sha256(EXE))
        patch.start()
        self.addCleanup(patch.stop)
        self.git('init', '-q')

    def git(self, *args):
        env = {key: value for key, value in os.environ.items() if not key.startswith('GIT_')}
        return subprocess.run(['git', '-C', str(self.repo), '-c', 'core.autocrlf=false', *args],
                              env=env, check=True, capture_output=True).stdout.decode().strip()

    def tree(self, files):
        for name, data in files.items():
            target = self.repo / name
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_bytes(data)
        self.git('add', '-A', '-f')
        return self.git('write-tree')

    def rejected(self, message, change, **options):
        files = sample()
        change(files)
        with self.assertRaisesRegex(release.Rejected, message):
            release.check(self.repo, self.tree(files), **options)

    def test_repeatable_build_contains_only_expected_files(self):
        tree = self.tree(sample())
        first, second = self.temp / 'one', self.temp / 'two'
        release.build(self.repo, tree, self.exe, first, VERSION, tree)
        release.build(self.repo, tree, self.exe, second)
        release.build(self.repo, tree, self.exe, first)
        names = sorted(path.name for path in first.iterdir())
        plugin, cli = f'orca-notify-bridge-{VERSION}.zip', f'{release.CLI_DIR}.zip'
        self.assertEqual(names, sorted(['MANIFEST.json', 'SHA256SUMS', plugin, cli]))
        for name in names:
            self.assertEqual((first / name).read_bytes(), (second / name).read_bytes())
        with zipfile.ZipFile(first / plugin) as archive:
            self.assertEqual(archive.namelist(), [
                'LICENSE', 'README.md', 'cli/README.md', 'orca-plugin.json', 'package.json',
                'panel/index.html', 'panel/panel.js', 'src/tool.mjs', 'src/worker.mjs'])
        with zipfile.ZipFile(first / cli) as archive:
            self.assertEqual(archive.namelist(), sorted(
                f'{release.CLI_DIR}/{name}'
                for name in ('LICENSE', 'README.md', 'orca-notify.exe', *release.CLI_LICENSES)))
            self.assertEqual(archive.read(f'{release.CLI_DIR}/orca-notify.exe'), EXE)
        for line in (first / 'SHA256SUMS').read_text().splitlines():
            digest, name = line.split('  ')
            self.assertEqual(digest, release.sha256((first / name).read_bytes()))

    def test_rejects_binaries_and_unknown_files(self):
        self.rejected('不允许二进制', lambda f: f.update({'bin/orca-notify.exe': EXE}))
        (self.repo / 'bin/orca-notify.exe').unlink()
        self.rejected('未知二进制文件', lambda f: f.update({'test/blob.txt': b'a\0b'}))
        (self.repo / 'test/blob.txt').unlink()
        self.rejected('未知类型', lambda f: f.update({'src/notes.txt': b'x'}))

    def test_rejects_symlink_in_tree(self):
        self.tree(sample())
        oid = self.git('rev-parse', ':README.md')
        self.git('update-index', '--add', '--cacheinfo', f'120000,{oid},src/link.mjs')
        with self.assertRaisesRegex(release.Rejected, '软链'):
            release.check(self.repo, self.git('write-tree'))

    def test_rejects_version_license_and_permission_changes(self):
        def manifest(**values):
            return lambda f: f.update({'orca-plugin.json': json.dumps(
                {**json.loads(f['orca-plugin.json']), **values}).encode()})
        self.rejected('不是指定的 9.9.9', lambda f: None, expected='9.9.9')
        self.rejected('与插件版本', manifest(version='1.2.4'))
        self.rejected('未声明 MIT', manifest(license='ISC'))
        self.rejected('权限', manifest(capabilities=[]))
        self.rejected('完整的 MIT', lambda f: f.update(
            {'LICENSE': f['LICENSE'].replace(b'free of charge', b'for a fee')}))
        self.rejected('版权行', lambda f: f.update({'LICENSE': f['LICENSE'].replace(b'2026', b'2025')}))

    def test_rejects_changed_third_party_license(self):
        base = self.tree(sample())
        self.rejected('第三方许可', lambda f: f.update({'bin/LICENSE-Go.txt': b'changed\n'}), base=base)

    def test_rejects_reference_outside_package(self):
        self.rejected('包外文件', lambda f: f.update({
            'src/tool.mjs': f['src/tool.mjs']
            + b"new URL('../bin/orca-notify.exe', import.meta.url);\n"}))

    def test_rejects_wrong_or_linked_exe(self):
        self.exe.write_bytes(b'other')
        with self.assertRaisesRegex(release.Rejected, 'SHA256 不符'):
            release.read_exe(self.exe)
        self.exe.write_bytes(EXE)
        link = self.temp / 'link.exe'
        try:
            link.symlink_to(self.exe)
        except OSError:
            self.skipTest('当前系统不能创建软链')
        with self.assertRaisesRegex(release.Rejected, '不是普通文件'):
            release.read_exe(link)

    def test_output_stays_outside_repo_and_never_overwrites(self):
        tree = self.tree(sample())
        with self.assertRaisesRegex(release.Rejected, '之外'):
            release.build(self.repo, tree, self.exe, self.repo / 'dist')
        self.assertFalse((self.repo / 'dist').exists())
        out = self.temp / 'out'
        out.mkdir()
        (out / 'SHA256SUMS').write_text('keep')
        with self.assertRaisesRegex(release.Rejected, '未覆盖'):
            release.build(self.repo, tree, self.exe, out)
        self.assertEqual([path.name for path in out.iterdir()], ['SHA256SUMS'])
        self.assertEqual((out / 'SHA256SUMS').read_text(), 'keep')

    def test_command_exit_codes(self):
        tree = self.tree(sample())
        with contextlib.redirect_stdout(io.StringIO()), contextlib.redirect_stderr(io.StringIO()):
            self.assertEqual(release.main(['check', '--ref', tree], self.repo), 0)
            self.assertEqual(release.main(['check', '--ref', 'missing'], self.repo), 1)


class PinnedHashTest(unittest.TestCase):
    def test_real_cli_hash_is_pinned(self):
        self.assertEqual(
            release.CLI_SHA256, '1a8a59370922debda84d8fc9f867c6b9284b9f94a9270580a97204973f995ebe')


if __name__ == '__main__':
    unittest.main()
