# Orca Notify Bridge 0.13.0

Orca Notify Bridge 将 Orca 的 Agent 任务通知发送到你配置的一个 HTTPS 服务，支持 Apprise、飞书卡片和自定义 JSON。

*Sends Orca agent task notifications to one HTTPS service that you configure. The interface is in Chinese. See the [English quick start](https://github.com/Lazarus-glhf/orca-notify-bridge/blob/v0.13.0/README.md#quick-start).*

## 下载

| 文件 | 用途 |
| --- | --- |
| [orca-notify-bridge-0.13.0.zip](https://github.com/Lazarus-glhf/orca-notify-bridge/releases/download/v0.13.0/orca-notify-bridge-0.13.0.zip) | 插件，必需 |
| [orca-notify-0.9.0-windows-x64.zip](https://github.com/Lazarus-glhf/orca-notify-bridge/releases/download/v0.13.0/orca-notify-0.9.0-windows-x64.zip) | 控制工具，可选，用于从手机或终端调整通知 |

普通通知只需要插件包。

## 主要变化

- 保存消息服务前，列出将要外发的内容。
- 保存后可发送一条模拟测试通知，不含真实任务信息。
- Apprise 路由标签可以修改或清空，默认仍为 `mobile`。
- 内置样式可改用电脑本地时间，默认仍为北京时间。模板新增 `{{localTime}}`。
- 新增脱敏诊断，最多保留最近 20 条，只存在内存中。
- 控制工具改为独立下载，插件包不再包含 exe。
- 项目自有代码采用 MIT 许可。

## 安装与测试

需要 Orca 1.4.277 或更新版本，以及一个可接收通知的 HTTPS 服务。

1. 将插件包解压到固定的新文件夹，在 Orca 的 Settings → Plugins → Development folders 中添加该文件夹，核对权限后启用。
2. 在 Notify Bridge 侧栏的「服务」页填写地址和需要的请求头，核对外发内容后点击「保存目标」。
3. 点击「发送测试通知」，在手机等接收端确认收到。
4. 打开顶部的总开关。默认在 Orca 连续 3 分钟不活跃后发送。想立即收到通知，可在「规则 → 发送策略」选择「永远发送」并保存。

详细说明见 [README](https://github.com/Lazarus-glhf/orca-notify-bridge/blob/v0.13.0/README.md)，控制工具的校验和安装方法见[控制工具说明](https://github.com/Lazarus-glhf/orca-notify-bridge/blob/v0.13.0/cli/README.md)。

## 使用前请了解

- 完整功能仅支持 Windows。不活跃策略、回复与问题读取、Orca Bot 静音和本机控制都需要 Windows。其他系统可尝试「永远发送」的状态通知，未经验证。
- 现有功能已在 Windows 上实测通过，但没有逐一验证所有消息服务和下游渠道。
- 「已发送」只表示服务返回了 HTTP 2xx，不代表手机已收到。插件不自动重试。
- 通知默认可能包含工作区名、会话标题、Agent、状态和时间。会话标题可能含首条消息片段，可以关闭。
- 读取回复、问题和授权标题默认关闭。敏感信息识别可能漏判，开启前请确认可以把这些内容发给所配置的服务及其下游渠道。
- 开启任一 Orca Bot 静音后，插件会在本机查询工作区归属，返回的数据可能包含其他工作区的正文。插件只在内存中使用归属、主机、状态和时间字段，不保存或外发其余内容。
