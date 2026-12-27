"""打包脚本测试。只在临时目录中创建 Git 仓库，不联网。

python3 -I -B test/package_release_test.py
"""
import contextlib
import importlib.util
import io
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import unittest
from unittest import mock
import zipfile
import zlib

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
        'README.md': f'# Sample {VERSION}\n\n[中文](README.zh-CN.md) [Guide](docs/guide.md#setup)\n'.encode(),
        'README.zh-CN.md': f'# 示例 {VERSION}\n\n[English](README.md) [指南](docs/guide.zh-CN.md#设置)\n'.encode(),
        'docs/guide.md': b'# Guide\n\n## Setup\n\n[Home](../README.md)\n',
        'docs/guide.zh-CN.md': '# 指南\n\n## 设置\n\n[首页](../README.zh-CN.md)\n'.encode(),
        'docs/maintaining.zh-CN.md': '# 维护\n\n[工具](../cli/README.md)\n'.encode(),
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


def png(width=1600, height=1000):
    def chunk(kind, body):
        return (len(body).to_bytes(4, 'big') + kind + body
                + zlib.crc32(kind + body).to_bytes(4, 'big'))
    header = width.to_bytes(4, 'big') + height.to_bytes(4, 'big') + b'\x08\x00\x00\x00\x00'
    pixels = zlib.compress((b'\0' * (width + 1)) * height)
    return (release.PNG_SIGNATURE + chunk(b'IHDR', header) + chunk(b'IDAT', pixels)
            + chunk(b'IEND', b''))


COVER, SHOT = 'images/cover.png', 'images/overview.png'
DOCS = ['LICENSE', 'README.md', 'README.zh-CN.md', 'cli/README.md',
        'docs/guide.md', 'docs/guide.zh-CN.md', 'docs/maintaining.zh-CN.md']
REPO = 'https://github.com/Lazarus-glhf/orca-notify-bridge'


def add_gallery(files, **changes):
    """在清单中声明一张封面和一张截图，changes 可替换清单字段。"""
    plugin = json.loads(files['orca-plugin.json'])
    plugin.update({
        'cover': {'path': COVER, 'alt': '封面'},
        'screenshots': [{'path': SHOT, 'alt': '概览', 'caption': '概览说明'}],
        **changes,
    })
    files.update({'orca-plugin.json': json.dumps(plugin).encode(), COVER: png(), SHOT: png()})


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
                *DOCS, 'orca-plugin.json', 'package.json', 'panel/index.html', 'panel/panel.js', 'src/tool.mjs', 'src/worker.mjs'])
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

    def test_declared_images_are_packaged_unchanged(self):
        files = sample()
        add_gallery(files)
        out = self.temp / 'gallery'
        release.build(self.repo, self.tree(files), self.exe, out)
        with zipfile.ZipFile(out / f'orca-notify-bridge-{VERSION}.zip') as archive:
            self.assertEqual(archive.namelist(), [
                *DOCS, COVER, SHOT, 'orca-plugin.json',
                'package.json', 'panel/index.html', 'panel/panel.js', 'src/tool.mjs', 'src/worker.mjs'])
            for name in (COVER, SHOT):
                self.assertEqual(archive.read(name), files[name])

    def rejected_gallery(self, message, change=lambda files: None, **manifest):
        shutil.rmtree(self.repo / 'images', ignore_errors=True)

        def apply(files):
            add_gallery(files, **manifest)
            change(files)
        self.rejected(message, apply)

    def test_rejects_missing_and_undeclared_images(self):
        self.rejected_gallery('缺少清单声明的图片：images/cover.png', lambda f: f.pop(COVER))
        self.rejected_gallery('缺少清单声明的图片：images/overview.png', lambda f: f.pop(SHOT))
        self.rejected_gallery('未声明的文件：images/extra.png', lambda f: f.update({'images/extra.png': png()}))
        self.rejected_gallery('未声明的文件：images/notes.txt', lambda f: f.update({'images/notes.txt': b'x'}))
        self.rejected_gallery('未声明的文件：images/overview.png', screenshots=[])
        # 声明图片后，其他位置的二进制文件仍不允许。
        self.rejected_gallery('未知二进制文件：test/extra.png', lambda f: f.update({'test/extra.png': png()}))

    def test_rejects_invalid_gallery_manifest(self):
        for path in ('src/cover.png', 'images/../cover.png', '/images/cover.png', 'images/cover.svg',
                     'images/a/b.png', 'https://example.test/cover.png', 'README.md'):
            with self.subTest(path=path):
                self.rejected_gallery('图片路径无效', cover={'path': path, 'alt': '封面'})
        shot = {'path': SHOT, 'alt': '概览', 'caption': '概览说明'}
        for cover in (None, COVER, {'path': COVER}, {'path': COVER, 'alt': ' '},
                      {'path': COVER, 'alt': '封面', 'extra': 'x'}):
            with self.subTest(cover=cover):
                self.rejected_gallery('cover 须只含非空文字', cover=cover)
        self.rejected_gallery(r'screenshots\[0\] 须只含非空文字', screenshots=[{'path': SHOT, 'alt': '概览'}])
        self.rejected_gallery('重复声明的图片', screenshots=[shot, shot])
        self.rejected_gallery('screenshots 须为最多', screenshots=[shot] * (release.MAX_SCREENSHOTS + 1))
        self.rejected_gallery('screenshots 须为最多', screenshots=shot)

    def test_rejects_invalid_image_content(self):
        valid = png()
        for message, data in (
                ('不是 PNG', b'text'),
                ('尺寸为 800x500', png(800, 500)),
                ('末尾有多余数据', valid + b'MZ'),
                ('数据不完整', valid[:-12]),
                ('数据损坏', valid[:-1] + bytes([valid[-1] ^ 1]))):
            with self.subTest(message=message):
                self.rejected_gallery(message, lambda f: f.update({COVER: data}))

    def test_rejects_oversized_images(self):
        limit = len(png()) - 1
        for name, message in (('MAX_COVER_BYTES', '图片超过 .*cover'),
                              ('MAX_SCREENSHOT_BYTES', '图片超过 .*overview'),
                              ('MAX_IMAGES_BYTES', '图片总大小超过')):
            with self.subTest(limit=name), mock.patch.object(release, name, limit):
                self.rejected_gallery(message)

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

    def test_requires_bilingual_docs(self):
        self.rejected('缺少文件或内容为空：README.zh-CN.md', lambda f: f.pop('README.zh-CN.md'))
        self.rejected('缺少文件或内容为空：docs/guide.md', lambda f: f.update({'docs/guide.md': b''}))
        self.rejected('README.zh-CN.md 首行没有版本', lambda f: f.update({'README.zh-CN.md': '# 示例\n'.encode()}))

    def test_rejects_broken_document_links(self):
        def link(name, target):
            return lambda f: f.update({name: f.get(name, b'') + f'\n[x]({target})\n'.encode()})
        for name, target, message in (
                ('README.md', 'docs/missing.md', '不存在或包外的文件'),
                ('README.md', 'test/a.test.mjs', '不存在或包外的文件'),
                ('docs/guide.md', '../../README.md', '不存在或包外的文件'),
                ('README.md', '#missing', '标题不存在'),
                ('README.md', 'docs/guide.zh-CN.md#setup', '标题不存在'),
                ('cli/README.md', '../README.md', '须使用完整网址'),
                ('README.md', f'{REPO}/blob/v{VERSION}-preview.3/docs/missing.md', '不存在或包外的文件'),
                ('README.md', f'{REPO}/blob/v{VERSION}-preview.3/docs/guide.md#missing', '标题不存在'),
                ('README.md', f'{REPO}/releases/download/v{VERSION}/other.zip', '附件名称无效'),
                ('README.md', f'{REPO}/releases/tag/v9.9.9', '标签与版本')):
            with self.subTest(name=name, target=target):
                self.rejected(message, link(name, target))

        def mixed(files):
            link('README.md', f'{REPO}/releases/tag/v{VERSION}-preview.2')(files)
            link('RELEASE_NOTES.md', f'{REPO}/releases/tag/v{VERSION}-preview.3')(files)
        self.rejected('不同的标签', mixed)

    def test_ignores_external_links_and_code(self):
        files = sample()
        files['README.md'] += (
            '\n## 设置、预览\n\n## 设置、预览\n\n[a](#设置预览) [b](#设置预览-1) [c](https://example.test/x#y)\n'
            '`[d](missing.md)`\n\n```md\n# 代码\n[e](missing.md)\n```\n').encode()
        release.check(self.repo, self.tree(files))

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


class ManifestGalleryTest(unittest.TestCase):
    def test_real_manifest_declares_valid_gallery(self):
        images, problems = release.gallery(
            {'orca-plugin.json': (ROOT / 'orca-plugin.json').read_bytes()})
        self.assertEqual(problems, [])
        self.assertEqual(list(images), [
            'images/cover.png', 'images/overview.png', 'images/rules.png', 'images/services.png'])


class DocumentLinksTest(unittest.TestCase):
    def test_real_documents_have_valid_links(self):
        names = [*release.PLUGIN_DOCS, 'RELEASE_NOTES.md']
        files = {name: (ROOT / name).read_bytes() for name in names}
        images, _ = release.gallery(files)
        files.update({name: (ROOT / name).read_bytes() for name in images})
        version = json.loads(files['orca-plugin.json'])['version']
        self.assertEqual(release.check_links(files, version), [])
        self.assertIn('](README.zh-CN.md)', files['README.md'].decode())
        self.assertIn('](README.md)', files['README.zh-CN.md'].decode())


class PinnedHashTest(unittest.TestCase):
    def test_real_cli_hash_is_pinned(self):
        self.assertEqual(
            release.CLI_SHA256, '1a8a59370922debda84d8fc9f867c6b9284b9f94a9270580a97204973f995ebe')


if __name__ == '__main__':
    unittest.main()
