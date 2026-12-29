# Notify Bridge for Orca 0.15.0

[English](README.md) · **简体中文**

> **0.15.0 新增** Orca Bot 的[事项通知](docs/guide.zh-CN.md#事项通知)，需要 Windows。八项提醒各有开关，默认全部关闭。详见[发布说明](https://github.com/Lazarus-glhf/orca-notify-bridge/releases/tag/v0.15.0)。

**离开 Orca，也能及时知道 Agent 在等你。** Notify Bridge 通过你选定的一个 HTTPS 服务，把 Agent 任务通知发到手机或团队群聊。

[安装](#安装) · [收到第一条通知](#收到第一条通知) · [支持的服务](#支持的服务) · [隐私和权限](#隐私和权限) · [排障](#排障) · [完整指南](docs/guide.zh-CN.md)

## 安装

需要 Orca 1.4.277 或更新版本，以及一个可接收通知的 HTTPS 服务。插件不提供推送服务。

**1. Orca 插件目录（首选）**　打开 [Notify Bridge for Orca（发布者 Lazarus-glhf）](https://orca.dev/plugins/Lazarus-glhf/orca-notify-bridge)，核对权限后在 Orca 中安装。如果目录尚未收录，请使用下面的命令。

**2. Orca CLI**　保持 Orca 运行，执行以下命令，跟随 `main` 分支安装：

```powershell
orca plugin install Lazarus-glhf/orca-notify-bridge@main
```

如果返回 `approval_required`，请[核对并批准安装](docs/guide.zh-CN.md#从-github-安装)。这里用的是 Orca 自带的 `orca` 命令，不是可选的 `orca-notify` 工具。

<details>
<summary><strong>3. 手动安装 ZIP（可选）</strong></summary>

1. 从 [0.15.0 发布页](https://github.com/Lazarus-glhf/orca-notify-bridge/releases/tag/v0.15.0)下载 [`orca-notify-bridge-0.15.0.zip`](https://github.com/Lazarus-glhf/orca-notify-bridge/releases/download/v0.15.0/orca-notify-bridge-0.15.0.zip)。解压到固定的新文件夹，确认根目录有 `orca-plugin.json`。
2. 在 Orca 中打开 **Settings → Plugins → Development folders**，添加该文件夹。
3. 核对权限并启用插件。

</details>

**只启用一份插件。** 请先停用其他副本，避免重复提醒。从本地文件夹加载的副本使用独立的设置，切换后请重新核对配置。然后从侧栏打开 **Notify Bridge**。

![Notify Bridge cover with an orca fin above a wave and one simulated alert](images/cover.png)

## 适合这些时候

- **Agent 在等你**　任务提出问题或需要授权时提醒你。
- **Orca Bot 有事项找你**　在 Windows 上有八项提醒可分别开启，例如需要选择或回复、事项转交给你、事项已完成，默认全部关闭。
- **长任务结束了**　你在用其他应用或离开座位时，也能知道任务已完成或失败。
- **你就在电脑前**　默认等 Orca 连续 3 分钟不活跃后才发送，减少打扰。
- **需要安静**　可设置免打扰时段，过滤工作区和 Agent，或分类静音 Orca Bot 通知。
- **有多台电脑**　给每台电脑设置别名，一眼看出通知来自哪里。

## 界面预览

| Idle time and message example | Quiet hours | Request body preview |
| --- | --- | --- |
| [![Notify Bridge overview with alerts set to send after Orca is idle for 3 minutes, and a message example](images/overview.png)](images/overview.png) | [![Scheduled quiet hours set for 22:00 to 08:00, Monday to Friday](images/rules.png)](images/rules.png) | [![Request body preview showing the JSON for a needs attention notification](images/services.png)](images/services.png) |

The images show the real panel with simulated data.

## 收到第一条通知

首次使用时，「概览」页会显示四步引导，记录进度并带你前往对应设置。发送和开关始终由你操作。

- [ ] **保存消息服务**　在「服务」页选择格式，填写 HTTPS 地址和需要的请求头，核对外发内容后点击「保存目标」。每次保存都会关闭总开关。
- [ ] **测试能否收到**　点击「发送测试通知」，在手机或群聊中找到带「模拟测试」标记的消息后，点击「收到了，继续」。也可以选择「跳过测试」。
- [ ] **核对并开启通知**　核对将发送的内容，再点击「开启通知」。
- [ ] **收到第一条真实通知**　新开一个简短的 Agent 任务，结束后约 3 分钟内不要操作 Orca。收到通知后，点击「已收到真实通知」。

**已经在用 Notify Bridge？** 升级时若已保存过服务，引导不会自动显示。需要时可点击「概览」页底部的「使用引导」。整个引导也可以跳过，之后从同一位置重新打开。

**手动测试会立即联网。** 它绕过总开关、临时静音、免打扰、过滤和发送策略，使用已保存的服务和样式发送模拟内容，失败后不会自动重试。

**真实通知遵守全部规则。** 开启通知前已在运行的任务可能不会提醒。等待期间更改设置，可能清空待发通知。

「已发送」表示服务接收了请求，是否送达请以手机或群聊为准。

## 选择发送时机

打开「规则 → 发送策略」，选择后点击「保存策略」。

| 策略 | 效果 |
| --- | --- |
| Orca 不活跃时发送（默认） | Orca 连续不活跃达到设定时长后发送。操作其他应用不会重新计时。 |
| 操作系统不活跃时发送 | 整台电脑连续没有输入达到设定时长后发送。 |
| 永远发送 | 立即发送已开启的通知类型，不检测活跃状态。适合首次验证真实通知。 |
| 永远不发送 | 暂停发送，保留其他设置。 |

不活跃时长可设为 1 至 120 分钟。详见[发送策略](docs/guide.zh-CN.md#发送策略)和[免打扰与过滤](docs/guide.zh-CN.md#免打扰与过滤)。

## 支持的服务

| 服务 | 需要准备 |
| --- | --- |
| Apprise | 已有的 Apprise HTTPS 接口，以及服务要求的认证头。默认路由标签为 `mobile`。 |
| 飞书卡片 | 可接收飞书原生 `interactive` JSON 的服务 |
| Discord | Discord 官方 Webhook 地址 |
| Slack | Slack 官方 Incoming Webhook 地址 |
| 企业微信 | 企业微信群机器人地址 |
| 自定义 JSON | 任何可接收 JSON 的 HTTPS 服务，字段由模板决定 |

同一时间只使用一个服务。Webhook 地址等同于密码，请勿公开。地址格式和长度限制见[消息服务](docs/guide.zh-CN.md#消息服务)。

## 隐私和权限

通知只发往你保存的服务，默认可能包含工作区名、会话标题、Agent、状态和时间。**会话标题可能含首条消息片段**，可以关闭。

读取回复、问题和授权标题默认关闭。敏感信息识别可能漏判，开启前请确认你信任所用服务及其下游渠道。

事项通知也默认关闭。开启任一类别后，插件通过本机 Orca CLI 读取 Bot 事项，其中含标题、问题和选项，是否外发由全局的标题和回复开关决定。备注和附件从不外发。**对于共享 Bot，CLI 可能返回队友的内容。** 插件会过滤已识别的队友事项，但归属数据可能不完整，不保证完全隔离，建议仅用于你信任的个人 Bot。详见[事项通知](docs/guide.zh-CN.md#事项通知)。

| 权限 | 用途 |
| --- | --- |
| `agent:read` | 接收任务状态变化 |
| `history:read` | 查询会话标题 |
| `workspace:read` | 读取工作区名称和归属 |
| `storage:own` | 保存插件自己的设置 |
| `secrets:own` | 保存服务地址和请求头 |

插件以受信任的 Worker 运行，会按你使用的功能调用本机系统工具或 Orca CLI。请只从信任的来源安装。本机数据和进程的说明见[隐私细节](docs/guide.zh-CN.md#隐私细节)。

## 语言

默认为「跟随 Orca」。简体和繁体中文都使用简体中文界面，其他语言使用英文。也可以在「概览」页底部手动选择简体中文或英文。

Orca 只在 Notify Bridge 侧栏载入时提供界面语言。首次同步前，插件使用英文。之后会记住上一次的结果，即中文或英文。切换 Orca 语言后，请重新载入面板来更新。

语言设置作用于面板和内置通知文字。会话标题、回复和自定义模板保持原文。详见指南中的[语言](docs/guide.zh-CN.md#语言)。

## 可选的手机和终端控制

不安装 `orca-notify` 命令行工具，也能正常收发通知。需要用手机上的 Orca 快捷命令或终端调整通知设置时，再安装它。工具仅支持 Windows x64。

从 [0.15.0 发布页](https://github.com/Lazarus-glhf/orca-notify-bridge/releases/tag/v0.15.0)下载 [`orca-notify-0.9.0-windows-x64.zip`](https://github.com/Lazarus-glhf/orca-notify-bridge/releases/download/v0.15.0/orca-notify-0.9.0-windows-x64.zip)，再按[控制工具说明](cli/README.md)操作。

## 排障

| 现象 | 检查项 |
| --- | --- |
| 测试失败 | 地址、请求头、网络和证书。服务重定向会被拒绝。 |
| 服务已接收测试，接收端没有消息 | 机器人安全设置、Apprise 标签、服务关键词、频道和手机通知权限 |
| 能收到测试，收不到真实通知 | 总开关、通知类型、发送策略、静音、免打扰与过滤 |
| 事项通知来得晚或没有 | 该项自己的开关、[规则预设](docs/guide.zh-CN.md#事项通知)、总开关、静音、免打扰、发送策略和过滤，以及「事项通知」页显示的查询状态。与通知类型开关无关。未开启心跳时，只在会话结束、等待或受阻后查询。 |
| 通知一直待发 | 让 Orca 保持不活跃达到设定时长，或选择「永远发送」并保存 |
| 无法检测不活跃状态 | 核对[平台支持](#平台支持)，或改用「永远发送」 |
| 界面语言不对 | 重新载入面板以同步 Orca 语言，或[手动选择](#语言) |
| 真实通知发送失败 | 查看「概览」中「最近」显示的原因，5 分钟内可手动重发 |

「概览 → 最近记录与诊断」在内存中保留最多 20 条记录，分享前请自行检查。可在 [GitHub Issues](https://github.com/Lazarus-glhf/orca-notify-bridge/issues) 反馈问题，请勿附上服务地址、密钥或通知内容。

## 平台支持

| 环境 | Orca 不活跃 | 操作系统不活跃 | 永远发送 |
| --- | --- | --- | --- |
| Windows | 支持 | 支持 | 支持 |
| macOS | 支持 | 支持 | 支持 |
| Linux X11 | 支持 | 支持 | 支持 |
| Linux GNOME Wayland | 不支持 | 支持 | 支持 |
| 其他 Linux Wayland | 不支持 | 不支持 | 支持 |

读取回复与问题、Orca Bot 静音、事项通知和本机控制需要 Windows。Linux 的不活跃检测依赖[系统中已有的工具](docs/guide.zh-CN.md#各系统的不活跃检测)。macOS 和 Linux 的检测效果取决于系统和桌面环境，请先在自己的电脑上确认。

## 更多说明

- [完整指南](docs/guide.zh-CN.md)，包括通知样式、模板、Orca Bot、重试和偏好
- [控制工具说明](cli/README.md)
- [维护说明和验收清单](docs/maintaining.zh-CN.md)
- [0.15.0 发布说明和下载](https://github.com/Lazarus-glhf/orca-notify-bridge/releases/tag/v0.15.0)

## 许可

[MIT](LICENSE) © 2026 Lazarus-glhf。控制工具中的第三方组件沿用各自的许可，全文随工具包提供。
