# Orca Notify Bridge 0.14.0

**English** · [简体中文](#简体中文)

Get Orca agent task notifications on your phone or in your team chat, through one HTTPS service that you choose.

### Highlights

- **Four-step setup guide** Save a service, test it, turn on notifications and confirm that a real one arrived. You can skip the guide and return to it later.
- **Language follows Orca** Simplified and Traditional Chinese use the Simplified Chinese interface, and other languages use English. You can still choose a language yourself.
- **Bilingual documentation** The English and Chinese home pages and guides are included in the plugin package.

The `orca-notify` control tool is unchanged at 0.9.0.

### Downloads

| File | Purpose |
| --- | --- |
| [orca-notify-bridge-0.14.0.zip](https://github.com/Lazarus-glhf/orca-notify-bridge/releases/download/v0.14.0/orca-notify-bridge-0.14.0.zip) | The plugin, only for a manual install |
| [orca-notify-0.9.0-windows-x64.zip](https://github.com/Lazarus-glhf/orca-notify-bridge/releases/download/v0.14.0/orca-notify-0.9.0-windows-x64.zip) | Optional phone and terminal controls, Windows x64 only |

### Install

You need Orca 1.4.277 or later and an HTTPS service that can receive notifications.

**1. Orca plugin directory (try this first).** Open [Orca Notify Bridge by Lazarus-glhf](https://orca.dev/plugins/Lazarus-glhf/orca-notify-bridge), review the permissions and install it in Orca. If it is not listed yet, use the command below.

**2. Orca CLI.** With Orca running, use this command to follow the `main` branch:

```powershell
orca plugin install Lazarus-glhf/orca-notify-bridge@main
```

If it returns `approval_required`, [review and approve the install](https://github.com/Lazarus-glhf/orca-notify-bridge/blob/v0.14.0/docs/guide.md#install-from-github). This is Orca's own `orca` command, not the optional `orca-notify` tool.

<details>
<summary><strong>3. Manual ZIP (optional)</strong></summary>

1. Download the plugin ZIP from the table above and extract it to a new permanent folder. Check that `orca-plugin.json` is at the top level.
2. In Orca, open **Settings → Plugins → Development folders** and add that folder.
3. Review the permissions and enable the plugin.

</details>

**Keep only one copy enabled.** Turn off any other copy first to avoid duplicate notifications. A copy loaded from a local folder keeps separate settings, so check your setup after switching. Then open Notify Bridge and follow the four steps on the Overview page.

If a service is already saved when you upgrade, the guide does not open by itself. Click **Setup guide** at the bottom of the Overview page if you want to use it.

Saving a target always turns the main switch off, so turn notifications back on afterward.

A manual test uses the network immediately and bypasses the main switch, mutes, quiet hours, filters and send policy. Real notifications follow all of these rules.

### Also in 0.14.0

- Quiet hours, rule presets, and workspace and agent filters
- Presets for Discord, Slack and WeCom group bots, alongside Apprise, Feishu cards and custom JSON
- Service error detection for official Feishu, Lark and WeCom bots
- Manual resend within 5 minutes, and an optional single retry for receivers that support `Idempotency-Key`
- Idle detection on macOS and Linux X11, with computer idle only on GNOME Wayland
- Export and import of non-sensitive preferences

### Before you use it

- Orca provides its language only when the sidebar loads. When following Orca, the plugin uses English until the first sync, then remembers the last result, Chinese or English. Reload the panel after you change the Orca language.
- Reading replies and questions, Orca Bot muting and local control require Windows.
- Notifications may include the workspace name, session title, agent, status and time. A session title may contain part of your first message and can be turned off.
- Reading replies, questions and approval titles is off by default. Sensitive data detection can miss things.
- If any Orca Bot mute is on, a local ownership query may return text from other workspaces. The plugin uses only the ownership, host, status and time fields. It does not save or send the rest.
- "Sent" means that the service accepted the request. Check your receiver to confirm delivery.
- A manual resend can cause a duplicate.

Read the [home page](https://github.com/Lazarus-glhf/orca-notify-bridge/blob/v0.14.0/README.md), [guide](https://github.com/Lazarus-glhf/orca-notify-bridge/blob/v0.14.0/docs/guide.md), [control tool instructions](https://github.com/Lazarus-glhf/orca-notify-bridge/blob/v0.14.0/cli/README.md) and [acceptance checklist](https://github.com/Lazarus-glhf/orca-notify-bridge/blob/v0.14.0/docs/maintaining.zh-CN.md#验收清单) (Chinese).

## 简体中文

通过你选定的一个 HTTPS 服务，在手机或团队群聊中接收 Orca 的 Agent 任务通知。

### 主要更新

- **四步引导**　依次保存服务、测试、开启通知，并确认收到真实通知。引导可以跳过，之后也能重新打开。
- **语言跟随 Orca**　简体和繁体中文都使用简体中文界面，其他语言使用英文，也可手动选择。
- **双语文档**　插件包内附英文和简体中文的首页与指南。

`orca-notify` 控制工具仍为 0.9.0，没有变化。

### 下载

| 文件 | 用途 |
| --- | --- |
| [orca-notify-bridge-0.14.0.zip](https://github.com/Lazarus-glhf/orca-notify-bridge/releases/download/v0.14.0/orca-notify-bridge-0.14.0.zip) | 插件，仅手动安装时需要 |
| [orca-notify-0.9.0-windows-x64.zip](https://github.com/Lazarus-glhf/orca-notify-bridge/releases/download/v0.14.0/orca-notify-0.9.0-windows-x64.zip) | 可选的手机和终端控制工具，仅 Windows x64 |

### 安装

需要 Orca 1.4.277 或更新版本，以及一个可接收通知的 HTTPS 服务。

**1. Orca 插件目录（首选）**　打开 [Orca Notify Bridge（发布者 Lazarus-glhf）](https://orca.dev/plugins/Lazarus-glhf/orca-notify-bridge)，核对权限后在 Orca 中安装。如果目录尚未收录，请使用下面的命令。

**2. Orca CLI**　保持 Orca 运行，执行以下命令，跟随 `main` 分支安装：

```powershell
orca plugin install Lazarus-glhf/orca-notify-bridge@main
```

如果返回 `approval_required`，请[核对并批准安装](https://github.com/Lazarus-glhf/orca-notify-bridge/blob/v0.14.0/docs/guide.zh-CN.md#从-github-安装)。这里用的是 Orca 自带的 `orca` 命令，不是可选的 `orca-notify` 工具。

<details>
<summary><strong>3. 手动安装 ZIP（可选）</strong></summary>

1. 从上方表格下载插件 ZIP，解压到固定的新文件夹，确认根目录有 `orca-plugin.json`。
2. 在 Orca 中打开 **Settings → Plugins → Development folders**，添加该文件夹。
3. 核对权限并启用插件。

</details>

**只启用一份插件。** 请先停用其他副本，避免重复提醒。从本地文件夹加载的副本使用独立的设置，切换后请重新核对配置。然后打开 Notify Bridge，按「概览」页的四步引导操作。

升级时若已保存过服务，引导不会自动显示。需要时可点击「概览」页底部的「使用引导」。

每次保存目标都会关闭总开关，之后请重新开启通知。

手动测试会立即联网，并绕过总开关、静音、免打扰、过滤和发送策略。真实通知遵守这些规则。

### 0.14.0 的其他变化

- 新增定时免打扰、规则预设、工作区过滤和 Agent 过滤。
- 在 Apprise、飞书卡片和自定义 JSON 之外，新增 Discord、Slack 和企业微信群机器人预设。
- 可识别飞书、Lark 和企业微信官方机器人的业务错误。
- 发送失败后 5 分钟内可手动重发。接收端支持 `Idempotency-Key` 时，可开启一次自动重试。
- 不活跃检测支持 macOS 和 Linux X11，GNOME Wayland 只支持操作系统不活跃。
- 可导出与导入非敏感偏好。

### 使用前请了解

- Orca 只在侧栏载入时提供界面语言。跟随 Orca 时，插件在首次同步前使用英文，之后记住上一次的中文或英文。切换 Orca 语言后，请重新载入面板。
- 读取回复与问题、Orca Bot 静音和本机控制需要 Windows。
- 通知可能包含工作区名、会话标题、Agent、状态和时间。会话标题可能含首条消息片段，可以关闭。
- 读取回复、问题和授权标题默认关闭。敏感信息识别可能漏判。
- 开启任一 Orca Bot 静音后，本机归属查询可能返回其他工作区的正文。插件只使用归属、主机、状态和时间字段，不保存或外发其余内容。
- 「已发送」表示服务接收了请求，是否送达请以接收端为准。
- 手动重发可能造成重复通知。

详见[首页](https://github.com/Lazarus-glhf/orca-notify-bridge/blob/v0.14.0/README.zh-CN.md)、[完整指南](https://github.com/Lazarus-glhf/orca-notify-bridge/blob/v0.14.0/docs/guide.zh-CN.md)、[控制工具说明](https://github.com/Lazarus-glhf/orca-notify-bridge/blob/v0.14.0/cli/README.md)和[验收清单](https://github.com/Lazarus-glhf/orca-notify-bridge/blob/v0.14.0/docs/maintaining.zh-CN.md#验收清单)。
