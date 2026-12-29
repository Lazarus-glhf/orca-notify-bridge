# orca-notify 控制工具

[English](#english) · **简体中文**

`orca-notify` 是 Notify Bridge for Orca 的可选附件，让 Orca 快捷命令可以调整这台 Windows 电脑的通知设置。插件不含此工具，也不会自动下载或安装。不安装不影响通知。

当前版本为 0.9.0，仅支持 Windows x64。工具版本独立于插件，Notify Bridge for Orca 0.15.0 沿用此版本。

从 [0.15.0 发布页](https://github.com/Lazarus-glhf/orca-notify-bridge/releases/tag/v0.15.0)下载 [`orca-notify-0.9.0-windows-x64.zip`](https://github.com/Lazarus-glhf/orca-notify-bridge/releases/download/v0.15.0/orca-notify-0.9.0-windows-x64.zip)。命令列表见[完整指南](https://github.com/Lazarus-glhf/orca-notify-bridge/blob/v0.15.0/docs/guide.zh-CN.md#手机快捷命令)。

## 工具包内容

```text
orca-notify-0.9.0-windows-x64/
├── orca-notify.exe
├── README.md               本文件
├── LICENSE                 本工具自有代码（MIT）
├── LICENSE-Go.txt          Go 标准库与运行时
├── LICENSE-go-winio.txt    github.com/Microsoft/go-winio
└── LICENSE-x-sys.txt       golang.org/x/sys
```

转发或重新打包时，请保留 `LICENSE` 和三份第三方许可证。在源码仓库中，前者位于根目录，后者位于 `bin/` 目录。

## 校验

将工具包解压到新建的文件夹，不要解压到 `%LOCALAPPDATA%\OrcaNotifyBridge`。在该文件夹打开 PowerShell，运行以下命令。

```powershell
(Get-FileHash .\orca-notify.exe -Algorithm SHA256).Hash -eq '1a8a59370922debda84d8fc9f867c6b9284b9f94a9270580a97204973f995ebe'
```

结果为 `True` 才能继续。结果为 `False` 时请勿运行，重新下载后再校验。

在 Linux 或 macOS 上可用 `sha256sum orca-notify.exe` 或 `shasum -a 256 orca-notify.exe` 核对。

## 安装或更新

1. 若已开启「允许本机当前用户进程控制」，先在 Notify Bridge 侧栏「规则 → 快捷命令」关闭，避免文件被占用。
2. 在解压文件夹运行以下命令。

   ```powershell
   .\orca-notify.exe --install
   ```

   成功时没有输出。工具会复制到 `%LOCALAPPDATA%\OrcaNotifyBridge\orca-notify.exe`，并把该目录加入当前用户的 PATH。
3. 回到侧栏点击「重新检测」，再开启本机控制。
4. 完全退出并重启 Orca，使新终端能找到 `orca-notify`。

以前通过插件安装过同一 0.9.0 原版的，无需重装，原有开关和静音设置继续有效。

## 卸载

1. 在侧栏关闭本机控制。当前静音会保留。
2. 在解压文件夹运行以下命令。

   ```powershell
   .\orca-notify.exe --uninstall
   ```

   成功时没有输出。工具只移除自己安装的文件，以及由它添加的 PATH 条目。
3. 已在 Orca 中添加的快捷命令需自行删除。

安装和卸载都必须使用下载的那份工具，并保留 `.\` 前缀。已安装的工具不能更新或卸载自己。解压文件夹已删除时，重新下载并校验即可。

## 插件何时运行它

- 插件只检查上述固定位置，不查 PATH，也不接受其他路径。
- 每次运行前都会核对 SHA256，不一致就不运行。符号链接和目录联接也不接受。
- 未开启本机控制时，插件只读取并校验文件。开启时或开启后，才会用 `--installed` 核对安装状态，用 `--bridge` 建立本机管道，用 `status` 检查连接。
- 校验能发现损坏或被替换的文件，但不能防御已在同一 Windows 账户下运行的恶意程序。

## 常见问题

| 侧栏提示 | 处理方法 |
| --- | --- |
| 未检测到控制工具 | 按「安装或更新」操作。 |
| 未通过校验 | 用校验过的原版重新运行 `--install`。 |
| 安装记录或用户 PATH 异常 | 用校验过的原版重新运行 `--install`。 |

`--install` 或 `--uninstall` 提示「控制工具安装状态异常」时，先确认本机控制已关闭，且运行的是解压文件夹中的工具。若安装目录中的文件与安装记录不符，工具不会覆盖或删除它。请确认该目录中没有需要保留的文件，手动移走整个 `%LOCALAPPDATA%\OrcaNotifyBridge` 目录，再重新安装。

## 从源码构建

需要 Go 1.21 或更新版本。

```sh
sh cli/build.sh /path/to/output
```

输出目录必须已存在，且位于仓库之外。省略时使用新建的临时目录，并显示文件路径。

自行构建的文件可能因 Go 版本等差异而与原版 SHA256 不同，此时插件不会运行它。发布新版工具时，需要同步更新 `src/control-tool.mjs`、侧栏说明和本文件中的 SHA256。

## English

`orca-notify` is an optional companion to Notify Bridge for Orca. It lets Orca quick commands change the notification settings on this Windows computer. The plugin does not include, download or install it, and notifications work without it.

The current version is 0.9.0, for Windows x64 only. The tool is versioned separately from the plugin, and Notify Bridge for Orca 0.15.0 uses this version. The tool's help and error messages are in Chinese.

Download [`orca-notify-0.9.0-windows-x64.zip`](https://github.com/Lazarus-glhf/orca-notify-bridge/releases/download/v0.15.0/orca-notify-0.9.0-windows-x64.zip) from the [0.15.0 release](https://github.com/Lazarus-glhf/orca-notify-bridge/releases/tag/v0.15.0). The commands are listed in the [full guide](https://github.com/Lazarus-glhf/orca-notify-bridge/blob/v0.15.0/docs/guide.md#phone-quick-commands).

### Package contents

```text
orca-notify-0.9.0-windows-x64/
├── orca-notify.exe
├── README.md               This file
├── LICENSE                 The tool's own code (MIT)
├── LICENSE-Go.txt          Go standard library and runtime
├── LICENSE-go-winio.txt    github.com/Microsoft/go-winio
└── LICENSE-x-sys.txt       golang.org/x/sys
```

If you share or repackage the tool, keep `LICENSE` and the three third-party licenses. In the source repository, the first is at the top level and the others are in `bin/`.

### Verify

Extract the package to a new folder outside `%LOCALAPPDATA%\OrcaNotifyBridge`. Open PowerShell in that folder and run this command.

```powershell
(Get-FileHash .\orca-notify.exe -Algorithm SHA256).Hash -eq '1a8a59370922debda84d8fc9f867c6b9284b9f94a9270580a97204973f995ebe'
```

Continue only if the result is `True`. If it is `False`, do not run the tool. Download it again and repeat the check.

On Linux or macOS, compare the value with `sha256sum orca-notify.exe` or `shasum -a 256 orca-notify.exe`.

### Install or update

1. If **Allow control by this user's local processes** is on, turn it off in **Rules → Quick commands** so that the file is not in use.
2. Run this command in the extracted folder.

   ```powershell
   .\orca-notify.exe --install
   ```

   It prints nothing on success. The tool is copied to `%LOCALAPPDATA%\OrcaNotifyBridge\orca-notify.exe`, and that folder is added to your user PATH.
3. Return to the sidebar, click **Check again**, then turn on local control.
4. Quit and restart Orca completely so that new terminals can find `orca-notify`.

If the plugin installed the original 0.9.0 tool earlier, you do not need to reinstall it. Your existing switch and mute settings still apply.

### Uninstall

1. Turn off local control in the sidebar. The current mute is kept.
2. Run this command in the extracted folder.

   ```powershell
   .\orca-notify.exe --uninstall
   ```

   It prints nothing on success. The tool removes only the files it installed and the PATH entry it added.
3. Remove any quick commands that you added to Orca.

Always install and uninstall with the downloaded copy, and keep the `.\` prefix. The installed tool cannot update or uninstall itself. If you deleted the extracted folder, download and verify the tool again.

### When the plugin runs it

- The plugin checks only the fixed location above. It does not search PATH or accept another path.
- It verifies the SHA256 before every run and does not run a file that differs. Symbolic links and directory junctions are refused.
- While local control is off, the plugin only reads and verifies the file. When you turn it on, and while it stays on, the plugin uses `--installed` to check the installation, `--bridge` to open the local pipe and `status` to test the connection.
- Verification detects damaged or replaced files. It cannot protect against malware already running under the same Windows account.

### Common problems

| Sidebar message | What to do |
| --- | --- |
| The control tool was not found | Follow "Install or update". |
| The installed tool failed verification | Run `--install` again with a verified original copy. |
| The install record or user PATH is wrong | Run `--install` again with a verified original copy. |

If `--install` or `--uninstall` reports `控制工具安装状态异常`, the installation is in an invalid state. First confirm that local control is off and that you are running the tool from the extracted folder. If the installed file does not match the install record, the tool will not overwrite or remove it. Check that `%LOCALAPPDATA%\OrcaNotifyBridge` contains nothing you want to keep, move the whole folder elsewhere, then install again.

### Build from source

You need Go 1.21 or later.

```sh
sh cli/build.sh /path/to/output
```

The output folder must already exist and be outside the repository. If you leave it out, a new temporary folder is used and the file path is printed.

Your build may have a different SHA256 from the original, for example because of the Go version. The plugin will not run it in that case. When you release a new version of the tool, update the SHA256 in `src/control-tool.mjs`, the sidebar instructions and this file.
