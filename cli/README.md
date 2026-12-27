# orca-notify 控制工具

[English](#english) · **简体中文**

`orca-notify` 是 Orca Notify Bridge 的可选附件，让 Orca 快捷命令可以调整这台 Windows 电脑的通知设置。插件不含此工具，也不会自动下载或安装。不安装不影响通知。

当前版本为 0.9.0，仅支持 Windows x64。工具本身没有随 Orca Notify Bridge 0.14.0 预览版 preview.3 更新。

下载 [orca-notify-0.9.0-windows-x64.zip](https://github.com/Lazarus-glhf/orca-notify-bridge/releases/download/v0.14.0-preview.3/orca-notify-0.9.0-windows-x64.zip)。该链接对应 GitHub 预发布 `v0.14.0-preview.3`。命令列表见[完整指南](https://github.com/Lazarus-glhf/orca-notify-bridge/blob/v0.14.0-preview.3/docs/guide.zh-CN.md#手机快捷命令)。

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

`orca-notify` is an optional tool that lets Orca quick commands and local terminals change notification settings on a Windows x64 computer. Notifications work without it. The current version is 0.9.0.

### Verify and install

1. Download [orca-notify-0.9.0-windows-x64.zip](https://github.com/Lazarus-glhf/orca-notify-bridge/releases/download/v0.14.0-preview.3/orca-notify-0.9.0-windows-x64.zip) and extract it to a new folder outside `%LOCALAPPDATA%\OrcaNotifyBridge`.
2. Open PowerShell in that folder and verify the file. Continue only if the result is `True`.

   ```powershell
   (Get-FileHash .\orca-notify.exe -Algorithm SHA256).Hash -eq '1a8a59370922debda84d8fc9f867c6b9284b9f94a9270580a97204973f995ebe'
   ```

3. If local control is on, turn it off in **Rules → Quick commands**.
4. Run `.\orca-notify.exe --install`. It prints nothing on success, copies the tool to `%LOCALAPPDATA%\OrcaNotifyBridge` and adds that folder to your user PATH.
5. Click **Check again** in the sidebar, turn on local control, then quit and restart Orca completely.

An original 0.9.0 tool that is already installed needs no update. See the [guide](https://github.com/Lazarus-glhf/orca-notify-bridge/blob/v0.14.0-preview.3/docs/guide.md#phone-quick-commands) for the commands.

### Uninstall

Turn off local control, then run `.\orca-notify.exe --uninstall` from the folder with the downloaded copy. It removes only its own files and the PATH entry it added. Remove any Orca quick commands yourself.

### Fix an install problem

Verify the downloaded tool and run `--install` again. If an install or uninstall still reports an invalid state, confirm that local control is off and that you are running the downloaded copy. Check `%LOCALAPPDATA%\OrcaNotifyBridge` for files you want to keep, move the whole folder elsewhere, then install again.

The plugin checks only that fixed location and verifies the SHA256 before every run. This detects damaged or replaced files. It cannot protect against malware already running under the same Windows account.

If you share the package, keep `LICENSE` and the three third-party license files.
