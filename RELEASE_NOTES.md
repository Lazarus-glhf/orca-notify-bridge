# Notify Bridge for Orca 0.14.1

**English** · [简体中文](#简体中文)

**The display name is now Notify Bridge for Orca.** The Orca plugin directory reserves names that start with "Orca", so it rejected the name used in 0.14.0.

The plugin ID `notify-bridge`, your settings and all functionality are unchanged. The optional `orca-notify` control tool stays at 0.9.0.

### Install

You need Orca 1.4.277 or later and an HTTPS service that can receive notifications.

**1. Orca plugin directory (try this first).** Open [Notify Bridge for Orca by Lazarus-glhf](https://orca.dev/plugins/Lazarus-glhf/orca-notify-bridge), review the permissions and install it in Orca. If it is not listed yet, use the command below.

**2. Orca CLI.** With Orca running, use this command to follow the `main` branch:

```powershell
orca plugin install Lazarus-glhf/orca-notify-bridge@main
```

If it returns `approval_required`, [review and approve the install](https://github.com/Lazarus-glhf/orca-notify-bridge/blob/v0.14.1/docs/guide.md#install-from-github).

**3. Manual ZIP.** Download [orca-notify-bridge-0.14.1.zip](https://github.com/Lazarus-glhf/orca-notify-bridge/releases/download/v0.14.1/orca-notify-bridge-0.14.1.zip) and extract it to a new permanent folder. Add that folder in **Settings → Plugins → Development folders**, then review the permissions and enable the plugin.

**Keep only one copy enabled** to avoid duplicate notifications. A copy loaded from a local folder keeps separate settings.

**Optional control tool.** To change notification settings from your phone or a terminal, download [orca-notify-0.9.0-windows-x64.zip](https://github.com/Lazarus-glhf/orca-notify-bridge/releases/download/v0.14.1/orca-notify-0.9.0-windows-x64.zip) (Windows x64 only) and follow the [instructions](https://github.com/Lazarus-glhf/orca-notify-bridge/blob/v0.14.1/cli/README.md). If you already have 0.9.0, you do not need to reinstall it.

Read the [home page](https://github.com/Lazarus-glhf/orca-notify-bridge/blob/v0.14.1/README.md), [guide](https://github.com/Lazarus-glhf/orca-notify-bridge/blob/v0.14.1/docs/guide.md) and [acceptance checklist](https://github.com/Lazarus-glhf/orca-notify-bridge/blob/v0.14.1/docs/maintaining.zh-CN.md#验收清单) (Chinese).

## 简体中文

**显示名称改为 Notify Bridge for Orca。** Orca 插件目录保留以「Orca」开头的名称，因此拒绝了 0.14.0 使用的名称。

插件 ID `notify-bridge`、已有设置和全部功能均无变化。可选的 `orca-notify` 控制工具仍为 0.9.0。

### 安装

需要 Orca 1.4.277 或更新版本，以及一个可接收通知的 HTTPS 服务。

**1. Orca 插件目录（首选）**　打开 [Notify Bridge for Orca（发布者 Lazarus-glhf）](https://orca.dev/plugins/Lazarus-glhf/orca-notify-bridge)，核对权限后在 Orca 中安装。如果目录尚未收录，请使用下面的命令。

**2. Orca CLI**　保持 Orca 运行，执行以下命令，跟随 `main` 分支安装：

```powershell
orca plugin install Lazarus-glhf/orca-notify-bridge@main
```

如果返回 `approval_required`，请[核对并批准安装](https://github.com/Lazarus-glhf/orca-notify-bridge/blob/v0.14.1/docs/guide.zh-CN.md#从-github-安装)。

**3. 手动安装 ZIP**　下载 [orca-notify-bridge-0.14.1.zip](https://github.com/Lazarus-glhf/orca-notify-bridge/releases/download/v0.14.1/orca-notify-bridge-0.14.1.zip)，解压到固定的新文件夹。在 **Settings → Plugins → Development folders** 中添加该文件夹，核对权限并启用插件。

**只启用一份插件**，避免重复提醒。从本地文件夹加载的副本使用独立的设置。

**可选的控制工具**　需要用手机或终端调整通知设置时，下载 [orca-notify-0.9.0-windows-x64.zip](https://github.com/Lazarus-glhf/orca-notify-bridge/releases/download/v0.14.1/orca-notify-0.9.0-windows-x64.zip)（仅 Windows x64），再按[说明](https://github.com/Lazarus-glhf/orca-notify-bridge/blob/v0.14.1/cli/README.md)操作。已安装 0.9.0 的无需重装。

详见[首页](https://github.com/Lazarus-glhf/orca-notify-bridge/blob/v0.14.1/README.zh-CN.md)、[完整指南](https://github.com/Lazarus-glhf/orca-notify-bridge/blob/v0.14.1/docs/guide.zh-CN.md)和[验收清单](https://github.com/Lazarus-glhf/orca-notify-bridge/blob/v0.14.1/docs/maintaining.zh-CN.md#验收清单)。
