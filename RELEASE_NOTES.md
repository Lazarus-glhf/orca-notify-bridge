# Orca Notify Bridge 0.14.0 预览版（preview.2）

> 本版是供测试的 GitHub 预览版，对应预发布标签 `v0.14.0-preview.2`。新增功能待实机验收。清单和文件名只接受 `X.Y.Z`，因此其中的版本显示为 `0.14.0`。

Orca Notify Bridge 将 Orca 的 Agent 任务通知发送到你配置的一个 HTTPS 服务，支持 Apprise、飞书卡片、Discord、Slack、企业微信群机器人和自定义 JSON。

*GitHub preview build for testing. New features are awaiting verification on real devices. The interface defaults to Simplified Chinese and can be switched to English at the bottom of the Overview page. See the [English quick start](https://github.com/Lazarus-glhf/orca-notify-bridge/blob/v0.14.0-preview.2/README.md#quick-start).*

## 本次更新

使用虚构的 Demo 和订单导出示例，并更新了展示图片和回归保护。真实通知行为和控制工具不变，新增功能仍待实机验收。

*This preview uses fictional Demo and order export examples, with updated gallery images and regression safeguards. Actual notification behavior and the control tool are unchanged. New features are still awaiting verification on real devices.*

## 下载

| 文件 | 用途 |
| --- | --- |
| [orca-notify-bridge-0.14.0.zip](https://github.com/Lazarus-glhf/orca-notify-bridge/releases/download/v0.14.0-preview.2/orca-notify-bridge-0.14.0.zip) | 插件，必需 |
| [orca-notify-0.9.0-windows-x64.zip](https://github.com/Lazarus-glhf/orca-notify-bridge/releases/download/v0.14.0-preview.2/orca-notify-0.9.0-windows-x64.zip) | 控制工具，可选，仅 Windows x64，用于从手机或终端调整通知。版本没有变化 |

普通通知只需要插件包。

## 0.14.0 主要变化

- **免打扰与过滤**　可设定时免打扰，用规则预设收窄通知类型，并按工作区或 Agent 只通知或不通知。默认全部关闭，被拦截的通知不补发。
- **更多服务**　新增 Discord、Slack 和企业微信群机器人预设，只接受官方 Webhook 地址。保存失败时会指出具体原因。
- **业务错误识别**　飞书、Lark 和企业微信的官方机器人返回 HTTP 2xx 但业务码报错时，显示为业务失败。
- **手动重发**　最近一条发送失败的通知在内存中保留 5 分钟，确认后可重新发送。
- **自动重试**　默认关闭。确认接收端支持 `Idempotency-Key` 去重后才能开启，仅对暂时性失败重试一次。
- **macOS 和 Linux**　两种不活跃策略支持 macOS 和 Linux X11，GNOME Wayland 只支持「操作系统不活跃时发送」。
- **导出与导入偏好**　以 JSON 转移非敏感偏好，导入前先预览差异。不含服务、密钥、自定义文字、免打扰与过滤规则和总开关。
- **语言**　「概览」页底部可选简体中文或 English，默认中文。面板和内置通知随之切换，用户原文和自定义模板保持不变。

## 安装与测试

需要 Orca 1.4.277 或更新版本，以及一个可接收通知的 HTTPS 服务。

1. 将插件包解压到固定的新文件夹，在 Orca 的 Settings → Plugins → Development folders 中添加该文件夹，核对权限后启用。
2. 在 Notify Bridge 侧栏的「服务」页选择格式，填写地址和需要的请求头，核对外发内容后点击「保存目标」。
3. 点击「发送测试通知」，在手机等接收端确认收到。
4. 打开顶部的总开关。默认在 Orca 连续 3 分钟不活跃后发送。想立即收到通知，可在「规则 → 发送策略」选择「永远发送」并保存。

请按手边已有的平台和通知渠道选测，无需全部具备。测试通知使用模拟内容，反馈时无需提供服务地址或密钥。

详细说明见 [README](https://github.com/Lazarus-glhf/orca-notify-bridge/blob/v0.14.0-preview.2/README.md)，测试项目见[验收清单](https://github.com/Lazarus-glhf/orca-notify-bridge/blob/v0.14.0-preview.2/README.md#预览版验收清单)，控制工具的校验和安装方法见[控制工具说明](https://github.com/Lazarus-glhf/orca-notify-bridge/blob/v0.14.0-preview.2/cli/README.md)。

## 使用前请了解

- 完整功能仅支持 Windows。回复与问题读取、Orca Bot 静音和本机控制都需要 Windows。
- Linux 检测依赖 `/usr/bin` 中已有的 `gdbus`、`xprintidle` 或 `xprop`，插件不会自动安装。无法确认是否活跃时不发送。
- 「已发送」不代表手机已收到。除上述官方飞书、Lark 和企业微信机器人外，只按 HTTP 状态判断。
- 手动重发可能造成重复通知。自动重试是否重复取决于接收端的去重能力。
- 通知默认可能包含工作区名、会话标题、Agent、状态和时间。会话标题可能含首条消息片段，可以关闭。
- 读取回复、问题和授权标题默认关闭。敏感信息识别可能漏判，开启前请确认可以把这些内容发给所配置的服务及其下游渠道。
- 开启任一 Orca Bot 静音后，插件会在本机查询工作区归属，返回的数据可能包含其他工作区的正文。插件只在内存中使用归属、主机、状态和时间字段，不保存或外发其余内容。
