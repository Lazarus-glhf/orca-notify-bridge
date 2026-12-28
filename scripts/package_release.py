#!/usr/bin/env python3
"""校验候选 Git 树，并生成可重复的插件 ZIP 和独立 CLI ZIP。

只用 Python 标准库和本机 git 的只读命令，不联网，不写仓库。
内容取自 Git 对象而非工作区文件，未提交的改动不会进入候选包。

  python3 -I -B scripts/package_release.py check [--ref HEAD] [--version X.Y.Z] [--base REF]
  python3 -I -B scripts/package_release.py build --exe /仓库外/orca-notify.exe --out /仓库外/目录 [同上]
"""
import argparse
import hashlib
import io
import json
import os
from pathlib import Path
import posixpath
import re
import stat
import subprocess
import sys
from urllib.parse import unquote
import zipfile
import zlib

ROOT = Path(__file__).resolve().parent.parent

PLUGIN_ID = 'notify-bridge'
# Orca 插件目录保留的显示名称：以单词 Orca 开头，或含有 Official Orca。
RESERVED_NAME = re.compile(r'^\s*orca\b|official\s+orca\b', re.I | re.A)
MIN_ORCA = '>=1.4.277'
CAPABILITIES = ['agent:read', 'history:read', 'workspace:read', 'storage:own', 'secrets:own']
COPYRIGHT = 'Copyright (c) 2026 Lazarus-glhf'

CLI_VERSION = '0.9.0'
CLI_SHA256 = '1a8a59370922debda84d8fc9f867c6b9284b9f94a9270580a97204973f995ebe'
CLI_DIR = f'orca-notify-{CLI_VERSION}-windows-x64'
CLI_LICENSES = ('LICENSE-Go.txt', 'LICENSE-go-winio.txt', 'LICENSE-x-sys.txt')

HOME_DOCS = ('README.md', 'README.zh-CN.md')
GUIDE_DOCS = ('docs/guide.md', 'docs/guide.zh-CN.md', 'docs/maintaining.zh-CN.md')
PLUGIN_DOCS = ('LICENSE', *HOME_DOCS, 'cli/README.md', *GUIDE_DOCS, 'orca-plugin.json', 'package.json')
# 这些文档会离开仓库目录单独使用，引用其他文件时须用完整网址。
STANDALONE_DOCS = ('cli/README.md', 'RELEASE_NOTES.md')
PLUGIN_DIRS = {'src/': ('.mjs',), 'panel/': ('.html', '.css', '.js', '.svg')}
REQUIRED = PLUGIN_DOCS + ('cli/main.go',) + tuple(f'bin/{name}' for name in CLI_LICENSES)
BINARY_SUFFIXES = ('.exe', '.dll', '.com', '.scr', '.msi', '.node', '.so', '.dylib', '.zip')

# 除下方的社交预览图外，仓库只允许展示图片这一种二进制文件，且必须由清单逐一声明。上限与 render_gallery.mjs 一致。
IMAGE_DIR = 'images/'
IMAGE_PATH = re.compile(r'images/[a-z0-9]+(?:-[a-z0-9]+)*\.png\Z')
IMAGE_SIZE = (1600, 1000)
MAX_SCREENSHOTS = 3
MAX_COVER_BYTES = 1024 * 1024
MAX_SCREENSHOT_BYTES = 1536 * 1024
MAX_IMAGES_BYTES = 8 * 1024 * 1024
# 可选的插件图标，清单中直接写路径。体积和尺寸按 Orca 官方要求，体积计入图片总上限。
ICON_PATH = 'images/icon.png'
MIN_ICON_SIDE = 128
MAX_ICON_BYTES = 256 * 1024
# 可选的 GitHub 社交预览图，只留在仓库中，不进入任何 ZIP。
SOCIAL_PATH = '.github/social-preview.png'
SOCIAL_SIZE = (1280, 640)
MAX_SOCIAL_BYTES = 1_000_000
PNG_SIGNATURE = b'\x89PNG\r\n\x1a\n'

SAFE_PATH = re.compile(r'[A-Za-z0-9_.-]+(?:/[A-Za-z0-9_.-]+)*\Z')
VERSION = re.compile(r'\d+\.\d+\.\d+\Z')
MODULE_REF = re.compile(
    r'''(?:\bfrom\s*|\bimport\s*\(?\s*)['"](\.\.?/[^'"]+)['"]'''
    r'''|\bnew URL\(\s*['"](\.\.?/[^'"]+)['"]\s*,\s*import\.meta\.url''')
HTML_REF = re.compile(r'''\s(?:src|href)="([^"#:]+)"''')

MD_FENCE = re.compile(r'^[ \t]*```.*?^[ \t]*```[ \t]*$', re.M | re.S)
MD_CODE = re.compile(r'(`+)[^\n]+?\1')
MD_LINK = re.compile(r'''\]\(([^()\s]+)\)|\s(?:src|href)="([^"]+)"''')
MD_HEADING = re.compile(r'^#{1,6}[ \t]+(.+?)[ \t]*$', re.M)
URL_SCHEME = re.compile(r'(?:[a-z][a-z0-9+.-]*:|//)', re.I)
REPO_LINK = re.compile(
    r'https://github\.com/Lazarus-glhf/orca-notify-bridge/'
    r'(releases/tag|releases/download|blob)/([^/#]+)/?(.*)')


class Rejected(Exception):
    """候选内容或参数不符合要求。"""


def sha256(data):
    return hashlib.sha256(data).hexdigest()


def git(root, *args):
    env = {key: value for key, value in os.environ.items() if not key.startswith('GIT_')}
    env.update(GIT_OPTIONAL_LOCKS='0', GIT_NO_REPLACE_OBJECTS='1')
    result = subprocess.run(['git', '-C', str(root), *args], env=env, capture_output=True)
    if result.returncode:
        detail = result.stderr.decode('utf-8', 'replace').strip()
        raise Rejected(f'git {args[0]} 失败：{detail or "找不到指定对象"}')
    return result.stdout


def read_tree(root, ref):
    """返回 (树 ID, {路径: 内容}, 问题列表)。软链和子模块只记为问题，不读取。"""
    if not ref or ref.startswith('-'):
        raise Rejected(f'无效的 Git 引用：{ref!r}')
    tree = git(root, 'rev-parse', '--verify', '--quiet', ref + '^{tree}').decode().strip()
    files, problems = {}, []
    for record in git(root, 'ls-tree', '-r', '-z', '--full-tree', tree).split(b'\0'):
        if not record:
            continue
        meta, raw = record.split(b'\t', 1)
        mode, kind, oid = meta.decode().split()
        name = raw.decode('utf-8', 'backslashreplace')
        if mode not in ('100644', '100755') or kind != 'blob':
            problems.append(f'不接受软链、子模块或特殊文件：{name}（{mode}）')
            continue
        files[name] = git(root, 'cat-file', 'blob', oid)
    return tree, files, problems


def text(files, name):
    return files.get(name, b'').decode('utf-8', 'replace')


def gallery(files):
    """返回 ({清单声明的图片路径: (字节上限, 是否为图标)}, 问题列表)。没有声明图片也有效。"""
    try:
        plugin = json.loads(text(files, 'orca-plugin.json'))
    except ValueError:
        plugin = None
    if not isinstance(plugin, dict):
        return {}, []  # 清单格式错误由 load_json 报告
    problems, entries = [], []
    if 'cover' in plugin:
        entries.append(('cover', plugin['cover'], ('path', 'alt'), MAX_COVER_BYTES))
    screenshots = plugin.get('screenshots', [])
    if not isinstance(screenshots, list) or len(screenshots) > MAX_SCREENSHOTS:
        problems.append(f'screenshots 须为最多 {MAX_SCREENSHOTS} 项的列表')
        screenshots = []
    entries += [(f'screenshots[{index}]', item, ('path', 'alt', 'caption'), MAX_SCREENSHOT_BYTES)
                for index, item in enumerate(screenshots)]
    images = {}
    for label, item, keys, limit in entries:
        if (not isinstance(item, dict) or set(item) != set(keys)
                or not all(isinstance(value, str) and value.strip() for value in item.values())):
            problems.append(f'{label} 须只含非空文字 {"、".join(keys)}')
        elif not IMAGE_PATH.match(item['path']):
            problems.append(f'{label} 的图片路径无效：{item["path"]!r}')
        elif item['path'] in images:
            problems.append(f'重复声明的图片：{item["path"]}')
        else:
            images[item['path']] = (limit, False)
    if 'icon' in plugin:
        if plugin['icon'] != ICON_PATH:
            problems.append(f'icon 须为 {ICON_PATH!r}，实为 {plugin["icon"]!r}')
        elif ICON_PATH in images:
            problems.append(f'重复声明的图片：{ICON_PATH}')
        else:
            images[ICON_PATH] = (MAX_ICON_BYTES, True)
    return images, problems


def size_problem(size, icon, expected):
    actual = f'尺寸为 {size[0]}x{size[1]}'
    if icon:
        valid = size[0] == size[1] and size[0] >= MIN_ICON_SIDE
        return '' if valid else f'{actual}，图标应为边长至少 {MIN_ICON_SIDE} 的正方形'
    return '' if size == expected else f'{actual}，应为 {expected[0]}x{expected[1]}'


def png_problem(data, icon=False, expected=IMAGE_SIZE):
    """检查 PNG 的结构、校验和与尺寸，有效时返回空字符串。"""
    if not data.startswith(PNG_SIGNATURE):
        return '不是 PNG'
    start = position = len(PNG_SIGNATURE)
    while position + 12 <= len(data):
        length = int.from_bytes(data[position:position + 4], 'big')
        end = position + 12 + length
        if end > len(data):
            break
        kind, body = data[position + 4:position + 8], data[position + 8:end - 4]
        if zlib.crc32(kind + body) != int.from_bytes(data[end - 4:end], 'big'):
            return 'PNG 数据损坏'
        if position == start:
            if kind != b'IHDR' or length != 13:
                return 'PNG 数据损坏'
            size = tuple(int.from_bytes(body[at:at + 4], 'big') for at in (0, 4))
            problem = size_problem(size, icon, expected)
            if problem:
                return problem
        if kind == b'IEND':
            return '' if end == len(data) else 'PNG 末尾有多余数据'
        position = end
    return 'PNG 数据不完整'


def check_images(files, images):
    problems = [f'{IMAGE_DIR} 中有未声明的文件：{name}' for name in sorted(files)
                if name.startswith(IMAGE_DIR) and name not in images]
    for name, (limit, icon) in images.items():
        if name not in files:
            problems.append(f'缺少清单声明的图片：{name}')
            continue
        if len(files[name]) > limit:
            problems.append(f'图片超过 {limit // 1024} KiB：{name}')
        problem = png_problem(files[name], icon)
        if problem:
            problems.append(f'图片无效：{name}，{problem}')
    if sum(len(files.get(name, b'')) for name in images) > MAX_IMAGES_BYTES:
        problems.append(f'图片总大小超过 {MAX_IMAGES_BYTES // 1024} KiB')
    return problems


def plugin_names(files):
    images, _ = gallery(files)
    return sorted(name for name in files if name in PLUGIN_DOCS or name in images
                  or any(name.startswith(prefix) for prefix in PLUGIN_DIRS))


def check_files(files):
    images, problems = gallery(files)
    problems += check_images(files, images)
    folded = {}
    for name, data in sorted(files.items()):
        parts = name.split('/')
        if not SAFE_PATH.match(name) or any(p.endswith('.') or p.lower() == '.git' for p in parts):
            problems.append(f'不安全的路径：{name!r}')
        if folded.setdefault(name.lower(), name) != name:
            problems.append(f'路径仅大小写不同：{folded[name.lower()]} 与 {name}')
        if name.lower().endswith(BINARY_SUFFIXES):
            problems.append(f'仓库内不允许二进制或压缩文件：{name}')
            continue
        if name in images:
            continue  # 已由 check_images 按 PNG 检查
        if name == SOCIAL_PATH:
            if len(data) > MAX_SOCIAL_BYTES:
                problems.append(f'图片超过 {MAX_SOCIAL_BYTES} 字节：{name}')
            problem = png_problem(data, expected=SOCIAL_SIZE)
            if problem:
                problems.append(f'图片无效：{name}，{problem}')
            continue
        try:
            data.decode('utf-8')
            is_text = b'\0' not in data
        except UnicodeDecodeError:
            is_text = False
        if not is_text:
            problems.append(f'未知二进制文件：{name}')
    for name in REQUIRED:
        if not files.get(name, b'').strip():
            problems.append(f'缺少文件或内容为空：{name}')
    for name in files:
        for prefix, suffixes in PLUGIN_DIRS.items():
            if name.startswith(prefix) and not name.endswith(suffixes):
                problems.append(f'{prefix} 中有未知类型的文件：{name}')
    return problems


def load_json(files, name, problems):
    try:
        value = json.loads(text(files, name))
    except ValueError:
        value = None
    if not isinstance(value, dict):
        problems.append(f'{name} 不是有效的 JSON 对象')
        return {}
    return value


def check_metadata(files, expected=None):
    """核对版本、许可和清单，返回 (版本, 问题列表)。"""
    problems = []
    plugin = load_json(files, 'orca-plugin.json', problems)
    package = load_json(files, 'package.json', problems)
    version = plugin.get('version')
    if not isinstance(version, str) or not VERSION.match(version):
        problems.append(f'插件版本无效：{version!r}')
        version = '0.0.0'
    if package.get('version') != version:
        problems.append(f'package.json 版本 {package.get("version")!r} 与插件版本 {version} 不同')
    if expected and version != expected:
        problems.append(f'插件版本 {version} 不是指定的 {expected}')
    for name in HOME_DOCS:
        if version not in text(files, name).partition('\n')[0]:
            problems.append(f'{name} 首行没有版本 {version}')

    for name, value in (('orca-plugin.json', plugin), ('package.json', package)):
        if value.get('license') != 'MIT':
            problems.append(f'{name} 未声明 MIT 许可')
    # go-winio 同为 MIT，用它的条款逐字核对项目许可正文，忽略换行差异。
    marker = 'Permission is hereby granted'
    own = text(files, 'LICENSE')
    head, _, terms = own.partition(marker)
    _, _, reference = text(files, 'bin/LICENSE-go-winio.txt').partition(marker)
    if not terms or terms.split() != reference.split():
        problems.append('LICENSE 不是完整的 MIT 条款')
    if head.split() != f'MIT License {COPYRIGHT}'.split():
        problems.append(f'LICENSE 的标题或版权行不符，应为“{COPYRIGHT}”')

    if plugin.get('id') != PLUGIN_ID:
        problems.append(f'插件 id 应为 {PLUGIN_ID}')
    name = plugin.get('name')
    if not isinstance(name, str) or not name.strip():
        problems.append(f'插件显示名称无效：{name!r}')
    elif RESERVED_NAME.search(name):
        problems.append(f'插件显示名称为 Orca 目录保留名称：{name!r}')
    if plugin.get('engines') != {'orca': MIN_ORCA}:
        problems.append(f'最低 Orca 版本应为 {MIN_ORCA}')
    if plugin.get('capabilities') != [{'kind': kind} for kind in CAPABILITIES]:
        problems.append('插件权限与既定列表不同')
    return version, problems


def check_references(files):
    """插件引用的文件必须都在包内，也能发现仍指向随附 exe 的旧代码。"""
    problems = []
    names = set(plugin_names(files))
    try:
        plugin = json.loads(text(files, 'orca-plugin.json'))
        entries = [plugin['main'], *(panel['entry'] for panel in plugin['contributes']['panels'])]
    except (ValueError, KeyError, TypeError):
        return ['无法读取清单中的 main 或面板入口']
    problems += [f'清单入口不在插件包内：{name}' for name in entries if name not in names]
    for name in sorted(names):
        if name.endswith(('.mjs', '.js')):
            targets = [a or b for a, b in MODULE_REF.findall(text(files, name))]
        elif name.endswith('.html'):
            targets = HTML_REF.findall(text(files, name))
        else:
            continue
        for target in targets:
            path = posixpath.normpath(posixpath.join(posixpath.dirname(name), target))
            if path not in names:
                problems.append(f'{name} 引用了包外文件：{target}')
    return problems


def anchors(markdown):
    """按 GitHub 的规则返回文档中的标题锚点。"""
    found, seen = set(), {}
    for title in MD_HEADING.findall(MD_FENCE.sub('', markdown)):
        slug = re.sub(r'[^\w\- ]', '', title.lower()).replace(' ', '-')
        count = seen.get(slug, 0)
        seen[slug] = count + 1
        found.add(f'{slug}-{count}' if count else slug)
    return found


def check_links(files, version):
    """离线检查文档中的相对链接、标题锚点，以及指向本仓库标签的网址。"""
    problems, tags = [], set()
    packaged = set(plugin_names(files))
    assets = (f'orca-notify-bridge-{version}.zip', f'{CLI_DIR}.zip')
    documents = {name for name in (*packaged, *STANDALONE_DOCS) if name.endswith('.md') and name in files}
    for name in sorted(documents):
        source = MD_CODE.sub('', MD_FENCE.sub('', text(files, name)))
        for link in (a or b for a, b in MD_LINK.findall(source)):
            own = REPO_LINK.match(link)
            if own:
                kind, tag, rest = own.groups()
                tags.add(tag)
                if kind == 'releases/download' and rest not in assets:
                    problems.append(f'{name} 的附件名称无效：{link}')
                if kind != 'blob':
                    continue
                path, _, anchor = unquote(rest).partition('#')
                known = files
            elif URL_SCHEME.match(link):
                continue
            else:
                path, _, anchor = unquote(link).partition('#')
                if path and name in STANDALONE_DOCS:
                    problems.append(f'{name} 会单独分发，须使用完整网址：{link}')
                    continue
                path = posixpath.normpath(posixpath.join(posixpath.dirname(name), path)) if path else name
                known = packaged | {name}
            if path not in known:
                problems.append(f'{name} 链接了不存在或包外的文件：{link}')
            elif anchor and anchor not in anchors(text(files, path)):
                problems.append(f'{name} 链接的标题不存在：{link}')
    if len(tags) > 1:
        problems.append(f'文档链接使用了不同的标签：{"、".join(sorted(tags))}')
    problems += [f'文档链接的标签与版本 {version} 不符：{tag}' for tag in sorted(tags)
                 if tag != f'v{version}' and not tag.startswith(f'v{version}-')]
    return problems


def check_cli(files):
    problems = []
    if f'const version = "{CLI_VERSION}"' not in text(files, 'cli/main.go'):
        problems.append(f'cli/main.go 的版本不是 {CLI_VERSION}')
    readme = text(files, 'cli/README.md')
    if CLI_SHA256 not in readme.lower() or CLI_VERSION not in readme:
        problems.append('cli/README.md 缺少 CLI 版本或 SHA256')
    if not any(CLI_SHA256 in text(files, name).lower()
               for name in files if name.startswith('src/')):
        problems.append('src/ 中没有 CLI 的 SHA256，插件无法识别独立安装的工具')
    return problems


def check_base(root, files, base):
    """第三方许可必须与基线逐字节相同。"""
    _, old, _ = read_tree(root, base)
    names = {name for name in (*old, *files) if name.startswith('bin/LICENSE-')}
    return [f'第三方许可与基线 {base} 不同：{name}' for name in sorted(names)
            if old.get(name) != files.get(name)]


def check(root, ref, expected=None, base=None):
    tree, files, problems = read_tree(root, ref)
    problems += check_files(files)
    version, found = check_metadata(files, expected)
    problems += found + check_references(files) + check_links(files, version) + check_cli(files)
    if base:
        problems += check_base(root, files, base)
    if problems:
        raise Rejected('\n'.join(f'- {item}' for item in problems))
    return tree, version, files


def read_exe(path):
    """拒绝软链，只返回通过校验的内容。之后写入的就是这份内容，不再重读文件。"""
    try:
        if not stat.S_ISREG(os.lstat(path).st_mode):
            raise Rejected(f'CLI 不是普通文件：{path}')
        with open(path, 'rb') as stream:
            data = stream.read()
    except OSError as error:
        raise Rejected(f'无法读取 CLI：{error}') from error
    if sha256(data) != CLI_SHA256:
        raise Rejected(f'CLI 的 SHA256 不符\n  应为 {CLI_SHA256}\n  实为 {sha256(data)}')
    return data


def make_zip(entries):
    """固定顺序、时间和权限，且不压缩，避免不同 zlib 版本产生不同结果。"""
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, 'w', zipfile.ZIP_STORED) as archive:
        for name in sorted(entries):
            info = zipfile.ZipInfo(name, (1980, 1, 1, 0, 0, 0))
            info.create_system = 3
            info.external_attr = (stat.S_IFREG | 0o644) << 16
            archive.writestr(info, entries[name])
    return buffer.getvalue()


def output_dir(root, value):
    out = Path(value).resolve()
    trees = [Path(root).resolve()]
    for line in git(root, 'worktree', 'list', '--porcelain').split(b'\n'):
        if line.startswith(b'worktree '):
            trees.append(Path(os.fsdecode(line[len(b'worktree '):])).resolve())
    if any(out == tree or tree in out.parents for tree in trees):
        raise Rejected(f'输出目录必须位于仓库及其所有工作树之外：{out}')
    if out.exists() and not out.is_dir():
        raise Rejected(f'输出路径不是目录：{out}')
    return out


def write_outputs(out, outputs):
    """已有同名文件时，仅在内容相同时视为成功，从不覆盖。"""
    pending = []
    for name, data in outputs.items():
        target = out / name
        if target.is_symlink() or (target.exists() and not target.is_file()):
            raise Rejected(f'输出位置已有软链或特殊文件：{target}')
        if not target.exists():
            pending.append((target, data))
        elif target.read_bytes() != data:
            raise Rejected(f'已有内容不同的文件，未覆盖：{target}')
    out.mkdir(parents=True, exist_ok=True)
    for target, data in pending:
        with open(target, 'xb') as stream:
            stream.write(data)


def build(root, ref, exe, out, expected=None, base=None):
    tree, version, files = check(root, ref, expected, base)
    out = output_dir(root, out)
    binary = read_exe(exe)
    packages = {
        f'orca-notify-bridge-{version}.zip': {name: files[name] for name in plugin_names(files)},
        f'{CLI_DIR}.zip': {
            f'{CLI_DIR}/orca-notify.exe': binary,
            f'{CLI_DIR}/README.md': files['cli/README.md'],
            f'{CLI_DIR}/LICENSE': files['LICENSE'],
            **{f'{CLI_DIR}/{name}': files[f'bin/{name}'] for name in CLI_LICENSES},
        },
    }
    outputs = {name: make_zip(entries) for name, entries in packages.items()}
    manifest = {
        'tree': tree,
        'pluginVersion': version,
        'cliVersion': CLI_VERSION,
        'packages': [{
            'file': name,
            'size': len(outputs[name]),
            'sha256': sha256(outputs[name]),
            'contents': [{'path': path, 'size': len(entries[path]), 'sha256': sha256(entries[path])}
                         for path in sorted(entries)],
        } for name, entries in packages.items()],
    }
    outputs['MANIFEST.json'] = (
        json.dumps(manifest, ensure_ascii=False, indent=2) + '\n').encode()
    outputs['SHA256SUMS'] = ''.join(
        f'{sha256(data)}  {name}\n' for name, data in outputs.items()).encode()
    write_outputs(out, outputs)
    return out, manifest


def parse_args(argv):
    common = argparse.ArgumentParser(add_help=False)
    common.add_argument('--ref', default='HEAD', help='提交、标签或树 ID，默认 HEAD')
    common.add_argument('--version', help='要求插件版本等于此值')
    common.add_argument('--base', help='要求第三方许可与此引用一致')
    parser = argparse.ArgumentParser(description='校验并打包 Notify Bridge for Orca 发布候选')
    commands = parser.add_subparsers(dest='command', required=True)
    commands.add_parser('check', parents=[common], help='只校验候选 Git 树')
    builder = commands.add_parser('build', parents=[common], help='校验后生成两个 ZIP')
    builder.add_argument('--exe', required=True, help='独立保存的 orca-notify.exe')
    builder.add_argument('--out', required=True, help='仓库外的输出目录')
    return parser.parse_args(argv)


def main(argv=None, root=ROOT):
    args = parse_args(argv)
    try:
        if args.command == 'check':
            tree, version, files = check(root, args.ref, args.version, args.base)
            print(f'校验通过：版本 {version}，MIT，Git 树 {tree}')
            print('插件包将包含：')
            for name in plugin_names(files):
                print(f'  {sha256(files[name])}  {name}')
        else:
            out, manifest = build(root, args.ref, args.exe, args.out, args.version, args.base)
            print(f'候选包已生成：{out}\nGit 树 {manifest["tree"]}')
            for package in manifest['packages']:
                print(f'\n{package["file"]}  {package["size"]} 字节\nSHA256 {package["sha256"]}')
                for item in package['contents']:
                    print(f'  {item["sha256"]}  {item["path"]}')
        if git(root, 'status', '--porcelain').strip():
            print('注意：工作区有未提交的改动，未包含在本次结果中。', file=sys.stderr)
    except (Rejected, OSError) as error:
        print(f'未通过：\n{error}', file=sys.stderr)
        return 1
    return 0


if __name__ == '__main__':
    sys.exit(main())
