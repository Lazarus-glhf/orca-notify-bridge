# Orca Notify Bridge 0.14.0 预览版（preview.2）

> 本版是供测试的 GitHub 预览版，对应预发布标签 `v0.14.0-preview.2`。新增功能待实机验收。清单和文件名只接受 `X.Y.Z`，因此其中的版本显示为 `0.14.0`。

Orca 的任务通知插件。Agent 需要处理、正常结束或失败时，向你配置的一个 HTTPS 服务发送 JSON，由服务端转发到手机等渠道。默认在连续 3 分钟没有操作 Orca 后才发送。

需要 Orca 1.4.277 或更新版本，完整功能仅支持 Windows，macOS 和 Linux 的支持范围见[授权与已知限制](#授权与已知限制)。普通通知不需要独立的 `orca-notify` 控制工具，也无需安装 npm 依赖。

[English quick start](#quick-start) · [GitHub 预发布页](https://github.com/Lazarus-glhf/orca-notify-bridge/releases/tag/v0.14.0-preview.2) · [验收清单](#预览版验收清单)

| 下载 | 用途 |
| --- | --- |
| [orca-notify-bridge-0.14.0.zip](https://github.com/Lazarus-glhf/orca-notify-bridge/releases/download/v0.14.0-preview.2/orca-notify-bridge-0.14.0.zip) | 插件，必需 |
| [orca-notify-0.9.0-windows-x64.zip](https://github.com/Lazarus-glhf/orca-notify-bridge/releases/download/v0.14.0-preview.2/orca-notify-0.9.0-windows-x64.zip) | 控制工具，可选，仅 Windows x64，用于从手机或终端调整通知 |

## 界面预览

![Notify Bridge 封面和三条模拟通知](images/cover.png)

| 概览与消息 | 规则与免打扰 | 消息服务 |
| --- | --- | --- |
| [![概览页和消息预览](images/overview.png)](images/overview.png) | [![规则页和免打扰设置](images/rules.png)](images/rules.png) | [![服务配置、请求体预览和测试通知](images/services.png)](images/services.png) |

图片取自真实的插件面板，其中的设置、任务和通知均为模拟数据，不代表实机验收结果。生成方法见[重新生成展示图片](#重新生成展示图片)。

## 快速上手

开始前，请准备一个可接收通知的 HTTPS 服务，例如已有的 Apprise 接口，或 Discord、Slack、企业微信群机器人的 Webhook。插件不提供推送服务。

1. 下载插件包并解压到固定的新文件夹，在 Orca 的 Settings → Plugins → Development folders 中添加该文件夹，核对权限后启用。界面默认为简体中文，可在「概览」页底部切换为 English。
2. 打开 Notify Bridge 侧栏的「服务」页，选择 Apprise、飞书卡片、Discord、Slack、企业微信或自定义 JSON，填写 HTTPS 地址和需要的请求头。
3. 核对「保存目标」上方列出的外发内容，再点击「保存目标」。
4. 点击「发送测试通知」，在手机等接收端确认收到带「模拟测试」标记的消息。侧栏提示成功只表示服务已接收请求。
5. 打开顶部的总开关。默认在 Orca 连续 3 分钟不活跃后发送。想立即收到通知，或侧栏提示当前环境无法检测，请在「规则 → 发送策略」选择「永远发送」并点击「保存策略」。
6. 运行一个简短的 Agent 任务，确认能收到真实通知。没有收到时参见[发送时机与排查](#发送时机与排查)。

需要用手机或终端调整通知时，再[安装可选的控制工具](#从手机调整这台电脑的通知)。

## Quick start

Orca Notify Bridge sends Orca agent task notifications to one HTTPS service that you configure.

**Preview** This is a GitHub preview build for testing, under the pre-release tag `v0.14.0-preview.2`. Its new features are awaiting verification on real devices. The manifest and file names show `0.14.0` because they only accept `X.Y.Z`. This preview uses fictional Demo and order export examples, with updated gallery images and regression safeguards. Actual notification behavior and the control tool are unchanged.

**Requirements** Orca 1.4.277 or later, and an HTTPS service that can receive notifications, such as an existing Apprise endpoint or a Discord, Slack or WeCom group bot webhook. The plugin does not provide a push service. Full functionality requires Windows.

The interface defaults to Simplified Chinese. The steps below give the Chinese labels with English translations, which may differ slightly from the wording in the English interface.

1. Download [orca-notify-bridge-0.14.0.zip](https://github.com/Lazarus-glhf/orca-notify-bridge/releases/download/v0.14.0-preview.2/orca-notify-bridge-0.14.0.zip) and extract it to a new permanent folder. In Orca, open Settings → Plugins → Development folders, add the folder, review the permissions and enable the plugin. To switch the interface, choose English at the bottom of the 概览 (Overview) page.
2. Open the Notify Bridge sidebar and go to 服务 (Service). Choose Apprise, 飞书卡片 (Feishu card), Discord, Slack, 企业微信 (WeCom) or 自定义 JSON (custom JSON), then enter the HTTPS URL and any required headers.
3. Review the outgoing data listed above 保存目标 (Save target), then click that button.
4. Click 发送测试通知 (Send test notification) and check that a message marked as a simulated test arrives on your phone or other receiver. A success message in the sidebar only means that the service accepted the request.
5. Turn on the main switch at the top. By default, notifications are sent after Orca has been inactive for 3 minutes. To send them immediately, or if the sidebar says that your environment cannot be monitored, open 规则 → 发送策略 (Rules → Sending policy), select 永远发送 (Always send) and click 保存策略 (Save policy).
6. Run a short agent task and check that a real notification arrives. If it does not, check the main switch, notification types, sending policy, quiet hours and filters, and the latest result on the Overview page.

The separate `orca-notify` CLI is optional and Windows x64 only. You need it only to adjust notifications from your phone or a terminal.

**Platforms** Both inactivity policies support Windows, macOS and Linux X11. GNOME Wayland supports only 操作系统不活跃时发送 (send when the system is inactive), and other Wayland sessions support neither. 永远发送 (Always send) does not depend on inactivity detection. Reading replies and questions, Orca Bot muting and local control require Windows.

**Privacy** By default, notifications may include the workspace name, session title, agent, status and time. A session title may contain part of your first message and can be turned off. Reading replies, questions and approval titles is off by default. If a send fails, that notification and its target are kept in memory for up to 5 minutes so that you can resend it.

## 授权与已知限制

**插件权限**　插件以受信任的 Worker 运行，请只从你信任的来源安装。

| 权限 | 用途 |
| --- | --- |
| `agent:read` | 接收任务状态变化 |
| `history:read` | 查询会话标题 |
| `workspace:read` | 读取工作区名称和归属 |
| `storage:own` | 保存插件自己的设置 |
| `secrets:own` | 保存服务地址和请求头 |

它还会按已启用的功能在本机运行 PowerShell、macOS 或 Linux 的系统工具、Orca CLI 或 `orca-notify`，各节有具体说明。0.14.0 没有增加插件权限。

**外发内容**　通知只发往你保存的一个 HTTPS 地址，默认可能包含工作区名、会话标题、Agent、状态和时间。会话标题可能含首条消息片段，可以关闭。读取回复、问题和授权标题默认关闭。

**本机保留**　发送失败时，最近一条失败通知的内容和目标在内存中最多保留 5 分钟，供手动重发，不写入存储。填写的工作区和 Agent 过滤名称保存在本机的插件设置中，不进入诊断信息。

**已知限制**

- 0.14.0 的新增功能尚未实机验证，包括 macOS 和 Linux 的不活跃检测、三种新服务、重发与重试、偏好导入和英文界面。0.13.0 的原有功能曾在 Windows 上实测通过，但没有逐一验证所有消息服务和下游渠道。请用自己的服务发送测试通知确认。
- 读取回复与问题、Orca Bot 归属查询和本机控制只支持 Windows。
- 两种不活跃策略支持 Windows、macOS 和 Linux X11。GNOME Wayland 只支持「操作系统不活跃时发送」，其他 Wayland 会话均不支持。
- 「已发送」不代表手机已收到。除[可识别业务错误的官方机器人](#业务错误识别)外，只表示服务返回了 HTTP 2xx。
- 敏感信息识别可能漏判。开启内容读取前，请确认可以把这些内容发给所配置的服务及其下游渠道。

**许可**　本项目自有代码采用 [MIT 许可](LICENSE)，版权归 2026 Lazarus-glhf。控制工具包含的第三方组件沿用各自的许可，全文在源码仓库的 `bin/` 目录和控制工具包中。

## 0.14.0 预览版的变化

preview.2 使用虚构的 Demo 和订单导出示例，并更新了展示图片和回归保护。真实通知行为和控制工具不变。

0.14.0 的功能变化如下。

- 新增[免打扰与过滤](#免打扰与过滤)，包括定时免打扰、规则预设、工作区过滤和 Agent 过滤，默认全部关闭。
- 「服务」页新增 Discord、Slack 和企业微信群机器人预设，保存失败时指出具体原因。
- 可识别飞书、Lark 和企业微信官方机器人的[业务错误](#业务错误识别)。
- 新增[手动重发和自动重试](#失败后重发与自动重试)。自动重试默认关闭，须确认接收端支持幂等键。
- 两种不活跃策略新增 [macOS 和 Linux 支持](#各系统的不活跃检测)。
- 可[导出与导入非敏感偏好](#导出与导入偏好)。
- 面板和内置通知可[切换为英文](#切换语言)，默认仍为中文。

插件 ID、最低 Orca 版本、权限和控制工具没有改变。以上功能均待实机验证，见[验收清单](#预览版验收清单)。

## 0.13.0 的变化

- 控制工具改为独立的 Windows x64 附件。插件包不再包含 exe，也不会下载、安装或卸载它，只检测固定位置的工具并核对 SHA256。已安装的 0.9.0 原版可继续使用。
- 「服务」页在填入有效地址后、保存前，列出将外发的内容。保存后可向该主机发送一条模拟测试。
- Apprise 的标签默认仍为 `mobile`，可以修改或清空。
- 新增脱敏诊断，最多保留最近 20 条，只存在内存中，重启插件后清空。
- 内置样式的时间默认仍为北京时间，可改用电脑本地时间。模板新增 `{{localTime}}`，`{{time}}` 始终为北京时间。
- 项目自有代码采用 MIT 许可。插件 ID、最低 Orca 版本和权限没有改变。

## 0.12.0 的变化

- 「规则 → Orca Bot」原来只读的三行效果改为三项可编辑的设置，可单独静音核心 Bot 正常回复、Worker 结束通知，以及提问与授权请求。点选后立即保存。
- 每项下方用一句话说明当前实际效果。被全局设置拦截时，页面上方说明原因。
- 同一页可直达全局的「回复与字段」，并显示已保存的摘要。
- 各设置页只保留必要说明，详细规则和隐私说明移到页头右侧的「帮助」。快捷命令的手动教程和八条模板默认收起。

升级后，已保存的 Worker 静音保持原值，新增的两项默认关闭，通知行为与 0.11.0 相同。其他设置、权限和控制工具都没有改变。

## 设置 Orca Bot 的通知

打开「规则 → Orca Bot」。三项静音默认关闭，此时 Bot 的通知跟随全局设置。开启一次即对所有 Bot 生效，无需逐个配置。开启任一项后，插件会在本机查询其他工作区的信息，可能包含正文。首次成功开启时页面会提示一次，完整说明见页头右侧的「帮助」和下文。展开或收起帮助不会修改设置。是否首次由已保存的三项静音值判断。任一项保存过开或关，就不再提示，重新打开面板、全部关闭或重启插件后也一样。升级前已设置过 Worker 静音的也不会提示。保存失败不算，可以重试。插件不为此另存标记，也不使用浏览器存储。

| 设置 | 开启后不再通知 | 仍会通知 |
| --- | --- | --- |
| 静音核心 Bot 正常回复 | 核心 Bot 的正常结束 | 核心 Bot 的失败、取消、结果未确认和需要处理 |
| 静音 Worker 结束通知 | Worker 的正常结束、失败、取消和结果未确认 | 核心 Bot 的回复，以及所有需要处理 |
| 静音提问与授权请求 | 核心 Bot 和 Worker 的提问与授权请求 | 核心 Bot 和 Worker 的结束通知 |

**开启「静音提问与授权请求」的风险**　Bot 等你回答或授权时不会有任何通知，任务可能一直停在那里。建议保持关闭。事件不能可靠区分授权和提问，因此两者只能一起静音。

「仍会通知」以全局设置允许为前提。这三项只能减少通知。总开关、发送策略、临时静音或对应的全局通知类型已经拦截时，关闭静音也不会发送。例如核心 Bot 的正常回复属于「正常结束」类型，关闭该类型后就收不到。

插件按归属区分会话。

- **核心 Bot**　Bot Home 中没有父会话的会话，包括 Home Chat、Side Chat，以及你在 Home 中手动打开的会话。
- **Worker**　包括以下三种。
  - Bot 名下的非 Home 工作区中的全部会话，**包括你在其中手动打开的会话**。这与 Orca 自身的提醒规则一致。
  - Bot Home 中由其他会话派发的会话。
  - 不属于 Bot 的工作区中，父会话唯一、在同一主机且属于 Bot 的会话。
- **与 Bot 无关**　独立的 Claude、Codex Chat 和终端，以及与 Bot 无关的任务编排，照常通知。

「回复与字段」是全局设置，对所有会话生效，不能只为 Bot 修改。

**隐私**　开启任一静音后，只在可能被它静音的通知发送前，在本机运行 `orca worktree ps --limit 2000 --json`。它会向本插件返回各工作区的提示词、回复、工具参数等内容，即使「读取本轮回复」或「显示回复与待处理内容」已关闭也一样。插件只在内存中使用归属、主机、状态和时间字段，其余内容随即丢弃，不保存、不外发。归属查询不调用 `agent read`，已静音的通知也不会触发回复或问题的读取。「最近」只记录类型和「已静音 Bot Worker」这类固定文字，不含任何名称。三项都关闭时不运行该命令。

- **判断依据**　只使用 Orca 返回的归属字段，不看标题或名称。工作区和窗格须唯一匹配，进入结束或等待状态的时刻须与事件完全相同，避免窗格复用时误用旧结果。需要处理还要求列表中的等待状态与事件一致。
- **无法确认时照常发送**　包括旧版 Orca 缺少所需字段、列表被截断、数据无效、同一工作区 ID 出现在多台主机、父会话循环、状态与事件不符、超时和非 Windows 桌面环境。「最近」会显示「未能确认是否为 Bot Worker」或「未能确认是否为 Bot 会话」。
- **耗时**　每次查询最多 5 秒，连同排队和一次重查，需要查询的通知最多延迟 10 秒。开启「静音提问与授权请求」后，独立会话的提问和授权提醒也会受此影响。同时发生的事件合并查询，同一时间只运行一个。等待期间任务已恢复时，旧的「需要处理」会取消。
- **多轮回复**　核心 Bot 若在每个 Worker 完成后都回复一次，这些都是它的正常回复，插件不会合并或猜测哪条是最终汇总。选择「永远发送」时逐条发送。两种计时策略沿用原规则，新一轮开始会取消上一轮尚未发出的提醒。
- **已知限制**　Orca 的列表不提供仅以终端句柄记录的父会话，Home 中的这类 Worker 会按核心 Bot 处理。Home 中的核心会话若自身被其他 Bot 会话派发了任务，也会按 Worker 处理。

## 从手机调整这台电脑的通知

本机控制是可选功能，仅支持 Windows x64，默认关闭，自 0.9.0 起提供。它使用独立的 `orca-notify` 控制工具，不安装也能正常投递通知。工具版本仍为 0.9.0，与以前随插件提供的原版完全相同，已安装的可直接使用，设置继续有效。手机只需通过 Orca 现有连接执行终端快捷命令，无需打开浏览器或调用 AI。

1. 尚未安装时，下载独立工具包 [orca-notify-0.9.0-windows-x64.zip](https://github.com/Lazarus-glhf/orca-notify-bridge/releases/download/v0.14.0-preview.2/orca-notify-0.9.0-windows-x64.zip)，解压到新建的文件夹，按[控制工具说明](cli/README.md)核对 SHA256，再在该文件夹的 PowerShell 中运行 `.\orca-notify.exe --install`。工具会复制到 `%LOCALAPPDATA%\OrcaNotifyBridge` 并加入当前用户的 PATH。完全退出 Orca，再从开始菜单启动。
2. 在 PC 侧栏「规则 → 快捷命令」点击「重新检测」。检测通过后，开启「允许本机当前用户进程控制」，再次点击「重新检测」测试本机管道。在新建的 Windows PowerShell 中运行 `orca-notify status`，确认终端也能找到工具。若找不到，请重启启动 Orca 的父进程，必要时重新登录 Windows。
3. 手机连接这台电脑后，进入普通 Git 项目工作区，选择「更多 → 快捷命令 → 新建快捷命令」。选择「终端命令」，设为「全局」并开启「追加 Enter」。在侧栏展开「手动添加到 Orca」，复制需要的模板，逐条添加一次。建议先添加「查看状态」和「静音 1 小时」。
4. 以后点选命令即可在独立终端查看结果。菜单是静态的，查看当前设置请点「查看状态」。终端标签可能需要手动关闭。

| 建议名称 | 终端命令 |
| --- | --- |
| 查看状态 | `orca-notify status` |
| 开启通知 | `orca-notify on` |
| 关闭通知 | `orca-notify off` |
| 始终发送 | `orca-notify mode always` |
| Orca 不活跃时发送 | `orca-notify mode orca` |
| 系统不活跃时发送 | `orca-notify mode system` |
| 静音 1 小时 | `orca-notify mute 1h` |
| 取消静音 | `orca-notify unmute` |

- 两种不活跃策略沿用各自保存的分钟数，也可用 `orca-notify mode orca 5` 或 `orca-notify mode system 10` 设置 1 至 120 分钟。`orca-notify mode never` 可暂停策略发送。切换策略保留总开关、事件分类和补发设置。
- 静音可指定分钟或小时，最长 7 天。`orca-notify mute tomorrow-08:00` 静音至电脑本地时间明早 8 点。静音取消待发送的任务，期间消息不补发。断开手机或重启 Orca 会保留设置，到期按届时保存的开关和策略执行。PC 侧栏也可取消静音。取消静音不会打开已关闭的总开关。
- 需要桌面端支持 `terminal.quick-commands.v1`，且终端在这台 Windows 电脑本机运行。文件夹或浮动工作区可能没有入口。请使用受信任的本机项目和 PowerShell，远程 SSH、WSL 和容器终端不在本版支持范围内。
- 控制通道使用 Windows 本机命名管道，拒绝远程管道客户端，不监听网络端口。开启后，该 Windows 用户在本机运行的其他程序也能执行这些控制操作。每个用户的同一桌面会话只开启一个 Orca 实例。命令与回执不含服务地址、请求头或消息正文。只在 PC 端配置消息服务。
- 关闭本机控制会停止管道，通知设置继续生效。插件不会更新或卸载工具，移除插件也不会移除它。需要卸载时，先关闭本机控制，再在解压文件夹运行 `.\orca-notify.exe --uninstall`，工具会移除已安装的文件和由它添加的 PATH 条目。已添加的全局快捷命令由 Orca 管理，可自行删除。

## 区分多台设备的通知

在每台电脑的 Notify Bridge 侧栏打开「消息 → 通知样式」，填写不同的「本机别名」，例如“家里”或“公司”，再点击「保存样式」。保存前可返回「消息」首页查看草稿预览。填写别名后才会显示「别名位置」。别名保存在当前 Orca 插件的本地设置中。留空时不显示，升级后默认留空。插件不会自动读取系统主机名。别名会发给配置的服务及其下游渠道，请使用方便公开的简称。

- 默认将别名放在标题开头，手机横幅可直接显示 `【家里】⚠️ 需要处理｜订单导出 · 7A3F`。
- 选择「正文末尾」时，标题保持原样，最后一行如 `北京时间 12-22 19:48 【公司】 · Notify`。即使隐藏时间，仍会附上别名。
- 服务关键词默认保留 `Notify`。若服务依赖该关键词，请保持默认值。改用其他服务时可以修改关键词，留空可关闭自动追加。模板中手写的文字会保留。别名和关键词各限 24 字，支持文字、数字、空格、短横线和下划线。两项均为明文设置，请勿填写密钥。
- 自定义样式在标题或正文中使用 `{{device}}` 后，插件按模板放置别名，停止自动添加。自定义 JSON 也可用 `"device": "{{device}}"` 单独传递别名，未设置时为空字符串。若 JSON 省略 `{{body}}`，请自行确认请求中包含服务所需的关键词。

## 从 GitHub 安装

[源码仓库](https://github.com/Lazarus-glhf/orca-notify-bridge)是公开的，安装无需 GitHub 登录或额外授权。以下命令安装 `main` 分支当前的版本，不一定包含本预览版。测试 preview.2 时，请下载[预发布页](https://github.com/Lazarus-glhf/orca-notify-bridge/releases/tag/v0.14.0-preview.2)的插件包并[从本地文件夹安装](#从本地文件夹安装)。需要 `main` 分支时，在运行 Orca 的 Windows 电脑上打开 PowerShell，运行以下命令。

```powershell
orca plugin install Lazarus-glhf/orca-notify-bridge@main
```

首次安装时，Orca 会返回 `approval_required`。核对发布者、仓库及权限后，执行它给出的带 `--approve` 的完整命令。也可在 Settings → Plugins 中从 Git URL 安装，填写 `https://github.com/Lazarus-glhf/orca-notify-bridge.git`，分支选 `main`。安装后在 Notify Bridge 侧栏配置消息服务并打开通知。若已加载本地开发版，请先停用，避免重复提醒。

## 从本地文件夹安装

1. 使用 Orca 1.4.277 或更新版本。将[插件包](https://github.com/Lazarus-glhf/orca-notify-bridge/releases/download/v0.14.0-preview.2/orca-notify-bridge-0.14.0.zip)解压到固定的新文件夹，确认目录根部有 `orca-plugin.json`。
2. 在 Settings → Plugins → Development folders 中添加该目录，检查权限并启用 Orca Notify Bridge。这个受信任的 Worker 会读取任务状态和工作区列表，在需要计时的策略下调用本机 PowerShell 或系统工具判断不活跃时长，并向你指定的 HTTPS 地址提交请求。
3. 如曾装过旧版通知插件，先关闭旧版，避免重复提醒。
4. 打开 Notify Bridge 侧栏。通知总开关默认关闭，可在侧栏或状态栏切换。

## 使用侧栏

标题、当前状态和总开关始终显示在顶部，下方分为四页。

| 页面 | 内容 |
| --- | --- |
| 概览 | 已保存的发送条件、五种通知类型、消息示例、服务和最近记录，以及失败后重发、导出与导入偏好和页面底部的语言选择。当前设置不会发送时会说明原因。 |
| 规则 | 首页可直接开关五种通知类型。二级页面为「发送策略」「免打扰与过滤」「Orca Bot」和「快捷命令」。临时静音生效时，首页顶部显示截止时间和取消按钮。 |
| 消息 | 首页显示草稿预览和模拟条件。二级页面为「回复与字段」和「通知样式」。 |
| 服务 | 目标地址、请求头、完整请求体预览、首次外发范围说明、模拟测试和自动重试开关。选择「自定义 JSON」后显示模板编辑器。 |

总开关、通知类型、Orca Bot 的三项静音和「允许本机当前用户进程控制」点选后立即保存，概览与规则页共用同一份通知类型设置。发送策略、免打扰与过滤、回复与字段、通知样式和消息服务各自独立保存，需要点击所在页面的保存按钮。切换或返回页面不会保存或丢弃输入，有未保存修改时标签上显示圆点，对应入口显示「未保存」。关闭侧栏前请先保存，未保存的输入可能丢失。概览的消息示例使用已保存的设置，「消息」首页的预览反映当前草稿，两者均为模拟数据，不会发送。

点击左上角的返回按钮、按 Esc 或再次点击当前标签，都可从二级页面返回。有待确认的操作或已展开的帮助时，Esc 先取消确认，再收起帮助。各二级页面和「服务」页的页头右侧有「帮助」，点击或用 Enter、空格键展开。切换标签会保留各自停留的页面和滚动位置。键盘操作时，焦点在标签上可用左右方向键切换页面，用 Home 和 End 跳到首尾。

## 切换语言

在「概览」页底部的语言选择中选「简体中文」或「English」，默认为简体中文。面板和插件内置的通知文字随之切换。会话标题、工作区名、回复、别名等用户原文，以及自定义样式和自定义 JSON 模板都保持原样，不会翻译。

## 配置发送策略

打开「规则 → 发送策略」，选择一种策略并点击「保存策略」。两种计时策略各自记住时长，默认为 3 分钟，可填 1 至 120 的整数。总开关、通知类型和消息服务配置仍然有效。

| 策略 | 何时发送 |
| --- | --- |
| Orca 不活跃时发送（默认） | Orca 在前台无人操作，或切到其他应用后，连续达到设定时长。在其他应用里操作不重置 Orca 的计时。 |
| 操作系统不活跃时发送 | 当前登录会话连续没有键鼠等输入达到设定时长。使用任何应用都会重置计时。 |
| 永远发送 | 对已开启的通知类型直接发送，跳过不活跃判断。 |
| 永远不发送 | 保留其他设置，停止发送。切换回其他策略时不会补发这期间的通知。 |

两种计时策略共用「达到不活跃时长后补发」开关。修改后点击「保存策略」。以设定 3 分钟、离开 Orca 1 分钟时任务完成为例。

- **勾选（默认，旧版升级后保持开启）**　再等约 2 分钟。期间恢复活跃或提醒过时就取消。
- **取消勾选**　跳过这条通知。即使下一次采样时刚好满 3 分钟，也不会补发。

如果插件收到任务完成事件时已经连续离开满 3 分钟，两种设置都会在下一次有效采样确认后发送。任务恢复后不再发送旧的「需要处理」提醒。更改设置、关闭或重启插件会清空待发通知。

### 各系统的不活跃检测

| 环境 | Orca 不活跃 | 操作系统不活跃 | 使用的工具 |
| --- | --- | --- | --- |
| Windows | 支持 | 支持 | 系统自带的 Windows PowerShell 5.1 |
| macOS | 支持 | 支持 | 系统自带的 `/usr/sbin/ioreg`，Orca 策略另用 `/usr/bin/lsappinfo` |
| Linux，GNOME X11 | 支持 | 支持 | `gdbus`，不可用时改用 `xprintidle`，Orca 策略另需 `xprop` |
| Linux，其他 X11 桌面 | 支持 | 支持 | `xprintidle`，Orca 策略另需 `xprop` |
| Linux，GNOME Wayland | 不支持 | 支持 | `gdbus` |
| Linux，其他 Wayland | 不支持 | 不支持 | 无 |

macOS 和 Linux 的检测是 0.14.0 新增的，尚未实机验证。Linux 只使用 `/usr/bin` 中已有的工具，插件不会安装软件，也不提权。X11 须为本机会话，不支持远程显示。Orca 策略还需要确认 Orca 的安装位置。环境不支持或缺少工具时，侧栏会说明原因。「永远发送」不需要检测。

开启通知且已配置目标时，Windows 使用一个隐藏的 PowerShell 子进程读取最近输入时刻，macOS 和 Linux 约每秒运行一次上述工具。Orca 策略还会判断前台进程，切回 Orca 时重新计时。检测不会读取按键内容、鼠标坐标或窗口标题。约每秒报告一次空闲时长，极短的窗口切换可能被漏掉。启动时无法确定此前离开 Orca 的时刻，先按系统空闲时长估计。监测不可用时不发送。开启补发时最多等待所设时长加 30 秒，关闭补发时最多用 30 秒确认事件发生时的状态。选择「永远发送」「永远不发送」、关闭通知或停用插件时停止监测。

## 免打扰与过滤

打开「规则 → 免打扰与过滤」，修改后点击「保存规则」。各项默认关闭，只会减少通知，不改动通知类型、发送策略和 Orca Bot 设置。多项同时启用时须全部满足才发送。测试通知不受影响。

- **规则预设**　「不额外限制」「仅需要处理」或「仅执行失败和需要处理」。预设在已开启的通知类型中再收窄，不会开启已关闭的类型。
- **定时免打扰**　设置开始、结束时间和星期，按电脑本地时间计算，含开始时刻，不含结束时刻。可以跨午夜，此时星期按开始那天计算，例如周五 22:00 至次日 08:00 只需选周五。期间产生的通知，以及等到期间才满足条件的通知都会跳过，结束后不补发。**需要处理的提醒也会跳过，任务可能一直等你。**
- **工作区过滤**　选择只通知或不通知列出的工作区，每行填写一个完整名称或 ID，区分大小写，也可点击「从 Orca 选择」。同名工作区会一起匹配，需要区分时请用 ID。改名后需更新规则。
- **Agent 过滤**　选择只通知或不通知列出的 Agent，按 Orca 给出的名称匹配，例如 `claude`、`codex`，不分大小写。

工作区和 Agent 各最多 50 项。任务事件自带工作区 ID，名称和 Agent 需向 Orca 查询，会话已关闭时可能查不到。此时「只通知」不发送，「不通知」照常发送。用 ID 填写工作区可避免查不到名称。

已保存的规则无法读取时，插件会暂停发送，重新保存规则后恢复。

## 配置消息内容

在「消息 → 回复与字段」打开「读取本轮回复」，保持「显示回复与待处理内容」开启，点击「保存内容」。这两个开关任一关闭，插件都不会调用 `agent list` 和 `agent read`。Orca Bot 静音使用的归属查询由那三项设置单独控制。升级沿用已保存的开关，从未设置过时默认关闭。任一开关关闭时，提取方式、字数等不会生效的选项会隐藏。只有分类已启用、达到发送条件的事件才会触发读取。「正常结束」读取助手回复，「需要处理」读取待回答的问题或授权标题。助手在回复正文里提出的确认问题仍受「正常结束」分类控制。等待期间有新操作、任务恢复或提醒过时会取消读取和投递。

在「消息」首页展开「模拟条件」，选择「正常结束」和模拟回复，可离线预览待确认、明确完成、普通回复、缺少正文、敏感内容五种情况。预览只使用示例数据。默认使用本地规则，先展示明确问题，再展示结论和验证限制。原文摘录按顺序保留清理后的文字。两种模式都不调用模型。默认上限 300 字，可设为 50–1000 字。内置样式的问题和摘要共用上限，自定义模板为每个文本变量分别限长。工作区、Agent、短码、时长、时间的开关影响内置样式。时长默认隐藏。内置样式的时间默认为北京时间，可在「时间标准」改为电脑本地时间，显示时附 UTC 偏移。该选项不影响自定义样式和自定义 JSON 中的变量。

Windows 桌面版需要随安装包提供支持 `agent list` 和 `agent read` 的 Orca CLI。受信任的 Worker 使用本机 CLI 获取当前工作区的列表，其中可能包含其他窗格的最后消息。读取回复时，插件只对工作区和窗格唯一匹配、状态已结束且能证明属于本轮的条目，按 Orca 会话 ID 调用 `agent read --limit 1`。列表和读取结果的会话、Agent、来源类型和文本须一致，最新条目必须是已结束轮次的助手消息。插件不会向前查找旧回复或读取终端画面。

终端会话要求列表更新时间与事件时间完全相同，且列表中的文本与全文一致（仅忽略空白差异）。原生 Chat（含 Bot）有以下不同。

- 列表只提供最多 200 个 UTF-16 单元的单行预览。正文更长时，插件按 Orca 的规则从正文生成预览，要求与列表逐字相同。
- 列表时间来自会话日志，可能与事件时间不同。列表时间与主 Agent 成功结束的时刻完全相同，且不晚于事件时间时可以接受。
- 上述时间都不相符时，插件查询宿主的 `agents.list`，范围限定在事件所属工作区。其中必须恰好有一个会话与事件自带的会话 ID 相同，且 Agent、状态和进入该状态的时刻都完全一致，没有时间容差。事件没有会话 ID、宿主不支持按工作区查询、宿主声明列表不完整，或列表达到 50 条上限时放弃读取。

预览被截断、两个时间不同或使用了宿主证据时，插件读完正文会再查一次列表，并在使用宿主证据时再查一次宿主。工作区、窗格、会话、主机、类型、Agent、时间、状态和预览都未变化才采用正文。

最后一条是工具调用时，CLI 不提供轮次信息，无法区分前面的回复属于本轮还是上一轮，因此不会向前查找。原生 Chat 的日志可能稍晚落盘，若此时列表和宿主都证明仍是同一轮，插件会重读最后一条，最多一次。重读后仍须是已结束轮次的助手消息。

「需要处理」只对原生 Chat（含 Bot）读取内容，且始终需要宿主证据，读取前后各核对一次列表和宿主。插件调用一次 `agent read --limit 20`，要求这些条目中恰好有一个尚未处理的项目。等待回答时须为问题，等待授权时须为授权请求。同时有多个待处理项、内容被截短、状态矛盾，或其后又出现用户消息、上下文清除等边界时，回到原来的「需要处理」。更早的条目不在检查范围内。授权标题只接受 Orca 的固定标题、`Allow 工具名?`，以及不含字母、数字和其他符号的中文问句，不发送命令、路径和工具输入。Agent 自拟的其他标题不会显示。

待回答的问题含有疑似命令、参数、路径、文件名、链接、代码或工具输入时，整条不显示，回到原来的「需要处理」。检查在清理和截断之前进行，按固定规则判断，宁可误拒。例如提到 `Node.js`，或在中文里夹带「dark mode」这类小写英文词组的问题也不会显示。规则无法覆盖所有命令写法，用纯文字描述的操作仍会显示。

一次读取的全部命令和宿主查询共用 5 秒总时限。CLI 不支持、列表不完整、时间或文本不符、正文疑似截断或超过 20000 个 UTF-16 单元、二次核验有变化、读取超时或失败时，仅发送状态。主任务已结束但子任务仍在运行时也可能匹配失败。二次核验只能发现列表中可见的变化，不能保证覆盖所有并发情况。

插件会先检查全文，尝试识别常见凭据等敏感信息，命中时放弃整条回复或问题。独立的 UUID，以及紧跟在提交、SHA、MD5、校验值等标签后且长度正确的十六进制串，会替换为「【已隐藏】」，其余文字保留。附近出现令牌、密钥等字样时仍按凭据处理。其他长串照旧整条放弃，包括不含数字的十六进制长串。代码块、链接、提及和路径等会尽量清理，可能保留文件名。识别可能漏掉敏感内容，也可能误判状态。开启前请确认你允许把回复片段、待回答的问题和授权标题发送给所配置的服务及其下游渠道。切换目标后重新开启通知前请再次核对。插件不把这些真实内容写入存储、日志、面板消息或状态快照。

自定义样式和自定义 JSON 均支持 `{{reply}}`（清理后的摘录）、`{{summary}}`（摘要）、`{{question}}`（待确认问题和分支）、`{{conclusion}}`（结论）、`{{topic}}`（主题）、`{{replyStatus}}`（识别出的回复状态）。缺失字段为空，建议在标题中保留 `{{session}}` 或 `{{status}}`。主题取自原文写明的主题、标题或类名，「运行某命令 1」这类带参数的操作步骤不作主题。关闭会话标题会清空主题变量，回复正文仍可能提及主题。`{{status}}` 和 `{{event}}` 保留原执行状态和事件分类。`{{type}}`、`{{color}}`、`{{icon}}` 随卡片展示状态变化。

「需要处理」读到内容时，`{{question}}` 和 `{{reply}}` 为问题或授权标题，`{{replyStatus}}` 为「等待回答」或「等待授权」，其余回复变量为空。`{{status}}`、`{{detail}}`、`{{event}}`、`{{type}}` 保持原值，没有使用回复变量的自定义模板输出不变。内置样式的标题改为显示「等待回答」或「等待授权」，关闭「自动识别回复状态」后仍显示「需要处理」，只在正文补充内容。没有读到内容时统一显示「需要处理」。

## 配置通知样式

在「消息 → 通知样式」中，可选「状态/待办优先」（默认）、「会话优先」、「极简两行」、「字段明细」或「自定义」。复制内置样式可得到基础模板，动态去重和字段开关仅用于内置样式。自定义模板的字段由你选择。点击「保存样式」生效，通知开关、服务地址和请求头保持不变。

开启读取后，待确认示例会显示为

```text
❓ 待你确认｜导出任务代码审查 · 7A3F
这个导出任务会不会用在定时批量作业里？
会的话，每个子进程会各自查询和写入，需要先改设计；不会的话，就按现状继续。
就代码审查而言，这两个文件可以先不改，但还没有编译和实测。
Demo · Claude
北京时间 12-22 19:48 · Notify
```

「显示会话标题」默认开启，优先使用 `history:read` 查到的历史标题，可能含首条消息片段。同一会话的重复记录标题一致时照常使用，有冲突时不采用。缺失时依次尝试同一会话已派发任务的标题、窗格或终端名。标题最多显示 24 个字符，含路径、凭据或标记时不采用。名称缺失或与 Agent、工作区重复时，内置样式可使用提取的主题，再回退到 Agent 或工作区。关闭标题会跳过历史标题查询，正文读取由「回复与字段」单独控制。

## 配置消息服务

打开「服务」页。使用现有 Apprise 接口时，选择 **Apprise**，填写你已有的 Orca 来源 HTTPS 地址。将服务分配的完整认证头填入请求头 JSON，例如 `{"Authorization":"Basic <替换为已有的编码值>"}`。不要直接填密码。点击「预览」可以查看示例 JSON，此操作不联网也不保存。

首次配置或更换地址时，填入有效地址后，「保存目标」上方会列出目标主机、外发字段、会话标题和回复的处理方式，Apprise 还会说明是否发送路由标签。自定义样式、自定义 JSON 中的固定文字和服务关键词会原样发送，页面只提示来源，不显示具体值。

核对后选择「保存目标」，确认显示的主机名，再手动开启总开关。每次更换服务、保存请求体模板或清除目标都会关闭通知。改填地址或切换请求体格式时，请重新填写需要的请求头，旧认证不会自动转移。如果只编辑同一格式的模板，地址和请求头均留空可沿用保存值。单独填写请求头会整组替换，填 `{}` 可清空。

保存目标后，可向已保存的主机发送一条模拟测试，内容为示例数据，不含真实任务信息。测试只使用已保存的服务、样式和内容设置，未保存的修改不生效。这会真实联网，总开关关闭、临时静音、免打扰时段或策略为「永远不发送」时也会发送。测试失败不会自动重试，也不能用「重新发送」。请以接收端是否收到为准。

保存失败时，页面会指出地址、请求头、标签或模板的具体问题，例如地址不属于所选服务、请求头重复或模板变量有误。提示均为固定文字，不会显示你填写的地址和密钥。

- **Apprise** 会提交 `title`、`body`、`type`、`format` 和 `tag`。`format` 固定为 `markdown`。`tag` 是服务端的路由标签，默认为 `mobile`，可按服务端配置修改。清空后请求中不含 `tag` 字段，由服务端决定转给哪些渠道，接收渠道可能改变，请先核对服务端配置。服务端可按原有规则生成飞书卡片。
- **飞书卡片** 适用于接收飞书原生 `interactive` JSON 的自定义服务。插件不管理机器人、不生成渠道签名。
- **Discord** 填写官方 Webhook 地址 `https://discord.com/api/webhooks/编号/令牌`，末尾不加 `/slack` 或 `/github`。最多 2000 字符。
- **Slack** 填写官方 Incoming Webhook 地址 `https://hooks.slack.com/services/…`，不支持工作流 Webhook。以纯文本发送，转义后最多 4000 字符。
- **企业微信** 填写群机器人地址 `https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=…`。以 text 消息发送，最多 2048 字节，约 680 个汉字。
- **自定义 JSON** 可自行映射字段。切换到此格式可以填入 Apprise 示例，也可自行输入模板。

Discord、Slack 和企业微信预设只发送标题和正文，不会提及任何人，超长时从末尾截断，无需填写请求头。它们只接受官方地址，代理或兼容服务请使用自定义 JSON。Webhook 地址本身就是凭据，请勿公开。

自定义 JSON 示例如下。

```json
{
  "source": "orca",
  "device": "{{device}}",
  "workspace": "{{workspace}}",
  "message": "{{title}}\n{{body}}",
  "event": "{{event}}",
  "severity": "{{type}}",
  "elapsed": {{duration}}
}
```

模板中的 `{{duration}}` 不加引号时会生成数字，单位为秒，缺失时为 `null`。在引号内会生成文本。`{{time}}` 的格式为 `MM-DD HH:mm`，始终为北京时间。`{{localTime}}` 为电脑本地时间，附 UTC 偏移，例如 `12-22 11:48 UTC+0`。两者都不受「时间标准」影响。`{{color}}` 为卡片颜色。变量仅用于值，可嵌入字符串，替换时自动处理换行和引号。模板根节点须为对象，最大 16 KiB，最多嵌套 16 层，输出最大 28 KiB。不执行脚本。模板会显示在侧栏和预览中，请勿写入密钥。

| 事件 | 默认 | event | type | color |
| --- | --- | --- | --- | --- |
| 需要处理 | 开 | attention | warning | orange |
| 正常结束 · 待你确认 | 开 | completed | warning | orange |
| 正常结束 · 已回复或内置样式无可用状态 | 开 | completed | info | blue |
| 正常结束 · 已完成或自定义样式无可用状态 | 开 | completed | success | green |
| 执行失败或中断 | 开 | failure | failure | red |
| 取消 | 关 | cancelled | warning | orange |
| 结果未确认 | 关 | neutral | info | blue |

### 业务错误识别

有些服务会在 HTTP 2xx 响应中返回业务错误。目标为以下官方机器人地址时，无论选择哪种请求体格式，插件都会检查返回码，非零时显示「业务失败」，并尽量区分地址无效、未通过安全设置和发送过于频繁。

- 飞书和 Lark 的 v2 自定义机器人，即 `open.feishu.cn` 和 `open.larksuite.com` 的 `/open-apis/bot/v2/hook/…`。
- 企业微信群机器人。

插件最多读取 16 KiB 响应，最长 5 秒，只使用其中的整数返回码，不显示也不记录服务原文。响应无法读取或识别时仍记为已发送，并注明「未能确认业务结果」。Discord、Slack、Apprise、中转和自建服务只按 HTTP 状态判断。

## 失败后重发与自动重试

**手动重发**　真实通知发送失败后，「概览」会显示「上次发送失败」。点击「重新发送…」并确认，会把当时的内容原样发给同一目标。

- 只保留最近一条失败通知，从失败起最多 5 分钟，再次失败也不延长。内容和目标只存在内存中，重启插件后清空。
- 更改设置、更换服务、临时静音，或任务有了新状态时，这条通知会提前失效。
- 重发不检测活跃状态，但总开关、通知类型、临时静音、免打扰与过滤和 Orca Bot 静音仍然有效。
- 服务可能已经收到上一次请求，因此重发可能造成重复通知。请先查看接收端。

**自动重试**　在「服务」页开启「暂时失败时自动重试一次」。默认关闭，须先确认接收端会按 `Idempotency-Key` 请求头去重。插件无法验证接收端是否真的支持，若不支持，可能收到重复通知。

- 仅在请求超时、连接中断等暂时性网络错误，或 HTTP 408、502、503、504 时重试。认证失败、限流、业务失败和其他状态不重试。
- 约 5 秒后重试一次，两次使用同一个随机幂等键，并覆盖请求头中填写的同名项。重试前会再次核对开关、规则和活跃状态，不满足时放弃。
- 飞书、Lark、企业微信、Discord 和 Slack 的官方地址不支持此功能，使用自定义 JSON 时也一样。
- 更换或清除服务后自动关闭，需要对新的接收端重新确认。

## 导出与导入偏好

在「概览 → 导出与导入偏好」复制偏好 JSON，粘贴到另一台设备后点击「预览差异」，核对后确认导入。导出和导入都不联网。

| 包含 | 不包含 |
| --- | --- |
| 五种通知类型 | 总开关、临时静音、Orca Bot 静音和本机控制 |
| 发送策略、分钟数和补发开关 | 免打扰与过滤规则 |
| 内置样式预设和别名位置 | 自定义样式文字、本机别名、服务关键词和会话标题开关 |
| 提取方式、字数、识别选项、内置字段和时间标准 | 「读取本轮回复」和「显示回复与待处理内容」开关 |
| | 服务格式、地址、请求头、路由标签、JSON 模板和自动重试 |

- 导入只替换包含的项目，其他设置不变，待发通知会清空。总开关已开启时，确认后立即按新设置发送。
- 当前使用自定义样式时，样式预设和别名位置保持不变。导出方使用自定义样式时，导入不改变现有的样式预设。
- 若总开关已开启但当前设置不会发送任何通知，而导入会恢复发送，插件会拒绝导入，请先关闭总开关。
- 只接受完整的导出内容，有未知、缺少、重复或无效的字段时整份拒绝。预览 10 分钟内有效，期间设置有更改须重新预览。
- 导入中途失败时恢复原设置。存储暂时不可用时，会在下次保存或重启时还原。

## 发送时机与排查

- 开启后，插件只跟踪实际观察到开始工作的任务。连续等待只提醒一次，恢复工作后再次等待可重新提醒。已被取代的任务不提醒。观察时长从插件首次收到该轮工作状态起算。
- 若一直收不到通知，请核对总开关、事件分类、发送策略、免打扰与过滤和「最近」记录。使用计时策略时，Windows 需允许 PowerShell 调用 Win32，macOS 和 Linux 请核对[环境和工具](#各系统的不活跃检测)。
- 脱敏诊断在「概览 → 最近记录与诊断」查看，最多保留最近 20 条，只存在内存中，不写入存储，重启插件后清空。反馈问题前仍请自行检查一遍再公开。
- 消息只包含模板选用的通知数据。工作区名支持中英文、数字、空格，以及括号、`&`、`#`、`+` 和常用中英文标点，最多显示 40 个字符，过长时截断。半角括号和 `&` 等会换成全角写法，避免与模板拼成标记。插件先检查完整名称再截断，含路径、凭据、标记或其他字符时显示为「工作区」。前台检测不读取 Windows 窗口标题。
- 目标配置保存在 Orca 的 secrets 中，开关保存在插件 storage 中。完整地址和请求头保存后不回显。只填写可信服务的规范 HTTPS 地址，使用小写域名，省略默认端口，不含用户名、密码或片段。地址上限 4096 字节，请求头 JSON 上限 8192 字节，值为可打印 ASCII 字符串。`Content-Type` 固定为 `application/json`。
- 每条通知默认只发出一次 HTTPS POST，禁止重定向，35 秒超时。只有明确开启[自动重试](#失败后重发与自动重试)后，才可能在暂时失败时再发一次。
- 面板的「已发送」表示服务返回 HTTP 2xx，且没有[识别到业务错误](#业务错误识别)。最终渠道送达情况请查看服务端记录。

## 从源码构建控制工具

一般用户使用独立工具包即可，无需安装 Go。源码仓库中运行 `sh cli/build.sh /仓库外的已有目录`，使用 Go 交叉编译 Windows x64 工具，仓库内不保存 exe。自行构建的文件可能与原版 SHA256 不同，此时插件不会运行它。分发时请保留 `bin/` 下的第三方许可证。

在 `cli/` 下运行 `go test ./...`。在 Windows 测试账户中请先关闭本机控制，测试会临时创建同名管道。可用 `GOOS=windows GOARCH=amd64 go vet ./...` 静态检查 Windows 实现。

## 校验与打包

以下命令在源码仓库中运行，需要 Python 3 和 Git，不联网，也不修改仓库。内容取自已提交的 Git 树，未提交的改动不会进入候选包，因此请先提交再校验。脚本的版本参数只接受 `X.Y.Z`，这里使用 `0.14.0`，不要写成 `0.14.0-preview.2`。预览标识只用于 GitHub 标签 `v0.14.0-preview.2`。脚本不会创建标签或发布。

```bash
# 只校验版本、许可、权限、文件类型和引用
npm run release:check -- --ref HEAD --version 0.14.0 --base 46052dc

# 校验后生成两个 ZIP
npm run release:build -- --ref HEAD --version 0.14.0 --base 46052dc \
  --exe /仓库外/orca-notify.exe --out /仓库外/输出目录
```

`--base` 用于确认第三方许可与该提交逐字节相同。`--ref` 也接受标签或树 ID。输出目录会得到以下文件，已有内容不同的同名文件时停止，不覆盖。

- `orca-notify-bridge-0.14.0.zip`，插件运行所需的文件和文档，根部即为 `orca-plugin.json`。
- `orca-notify-0.9.0-windows-x64.zip`，独立控制工具、说明、项目许可和第三方许可。只接受 SHA256 与原版一致的 exe。
- `MANIFEST.json`，Git 树 ID 和包内每个文件的 SHA256。
- `SHA256SUMS`，以上三个文件的校验值，可用 `sha256sum -c SHA256SUMS` 核对。

相同的 Git 树和 exe 会生成逐字节相同的结果。

插件包只收录清单中 `cover` 和 `screenshots` 声明的 `images/*.png`。缺少声明的图片、`images/` 中有其他文件，或图片的格式、尺寸、体积不符时，校验不通过。

## 面板回归测试

`npm test` 无需外部依赖，未设置下面两个环境变量时跳过浏览器用例。修改 `panel/` 后，可用已有的 playwright-core 和 Chromium 系浏览器运行交互测试，全程不联网。

```bash
PLAYWRIGHT_CORE=/绝对路径/playwright-core CHROME_BIN=/usr/bin/google-chrome \
  node --test test/panel.browser.mjs test/diagnostics.browser.mjs test/rules.browser.mjs \
  test/services.browser.mjs test/delivery.browser.mjs test/preferences.browser.mjs
```

自动化测试使用虚构数据和模拟的系统工具，不能代替下面的实机验收。

## 重新生成展示图片

修改面板后，可用已有的 playwright-core 和 Chrome 重新生成封面与三张截图。需要安装中文字体和彩色 emoji 字体，推荐 Noto Sans CJK SC 和 Noto Color Emoji。

```bash
PLAYWRIGHT_CORE=/绝对路径/playwright-core CHROME_BIN=/usr/bin/google-chrome \
  node scripts/render_gallery.mjs
```

脚本打开真实的 `panel/index.html`，使用固定时间、内存中的模拟设置和保留域名 `notify.example.test`，不联网，也不发送通知。页面报错、内容缺失或图片超出限制时停止，不写入图片。同一台电脑上结果稳定，更换 Chrome 或字体版本后，文字边缘可能略有差异。

## 预览版验收清单

以下项目均待实机验收。请按手边已有的平台和通知渠道选测，无需全部具备，未测的项目留空即可。

「发送测试通知」使用模拟内容。服务地址和密钥由你在自己的侧栏中填写，反馈时无需提供。请记录系统、Orca 版本和所用服务，勿公开地址、密钥或通知内容。

- [ ] 从 ZIP 安装并启用，诊断信息中的版本为 `0.14.0`。
- [ ] 新建配置并保存，重启 Orca 后设置仍然保留。
- [ ] 语言默认为中文，切换 English 后面板和内置通知随之改变，用户原文和自定义模板不变，重启后仍为所选语言。
- [ ] 从 Discord、Slack 和企业微信中选择手边已有的渠道，发送测试通知并在接收端确认，填错地址时提示具体原因。
- [ ] 有飞书、Lark 或企业微信官方机器人时，机器人拒绝消息后显示「业务失败」。
- [ ] 跨午夜的免打扰时段内不发送，结束后恢复且不补发。
- [ ] 三种规则预设，以及工作区和 Agent 的「只通知」「不通知」均按预期生效。
- [ ] 在手边的 Windows、macOS 或 Linux X11 设备上，两种不活跃策略按时发送，恢复操作后取消。
- [ ] 有 GNOME Wayland 环境时，「操作系统不活跃时发送」可用。
- [ ] 遇到不支持的环境或缺少工具时，侧栏说明原因，且不发送。
- [ ] 发送失败后可在 5 分钟内确认重发，过期、更改设置或重启插件后不能重发。
- [ ] 自动重试默认关闭，未确认时不能开启。暂时失败时只重试一次，两次幂等键相同，更换服务后关闭。
- [ ] 偏好导出不含上文列出的排除项，导入前显示差异，导入后总开关和服务不变。
- [ ] 有 Windows 设备时，回归原有功能，包括回复读取、Orca Bot 静音、临时静音和本机控制。
