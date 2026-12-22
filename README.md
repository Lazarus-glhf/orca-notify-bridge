# Orca Notify Bridge 0.3.0 预览版

Windows 版 Orca 的任务通知插件。只在检测到 Orca 位于后台时，向你配置的一个 HTTPS 服务发送 JSON。由服务端决定如何转发。运行时无需安装 npm 依赖。

已完成离线测试，包括 Worker、面板交互和 Apprise 卡片渲染。Windows 实机及真实服务投递尚未验证。建议先使用离线预览和后台检测。

## 从 GitHub 安装

在运行 Orca 的 Windows 电脑上，确保 Git 有权读取此私有仓库，然后在 PowerShell 中运行以下命令。

```powershell
orca plugin install Lazarus-glhf/orca-notify-bridge@main
```

首次安装时，Orca 会返回 `approval_required`。核对发布者、仓库及权限后，执行它给出的带 `--approve` 的完整命令。也可在 Settings → Plugins 中从 Git URL 安装，填写 `https://github.com/Lazarus-glhf/orca-notify-bridge.git`，分支选 `main`。安装后在 Notify Bridge 侧栏配置消息服务并打开通知。若已加载本地开发版，请先停用，避免重复提醒。

## 从本地文件夹安装

1. 使用 Orca 1.4.277 或更新版本。解压到固定目录，确认目录根部有 `orca-plugin.json`。
2. 在 Settings → Plugins → Development folders 中添加该目录，检查权限并启用 Orca Notify Bridge。这个受信任的 Worker 会读取任务状态和工作区列表，调用本机 PowerShell 检测前台窗口，并向你指定的 HTTPS 地址提交请求。
3. 如曾装过旧版通知插件，先关闭旧版，避免重复提醒。从同一插件 ID 的 0.2.0 升级时会沿用已保存的服务配置。
4. 打开 Notify Bridge 侧栏。通知总开关默认关闭，可在侧栏或状态栏切换。

## 配置通知样式

在 Notify Bridge 侧栏的「通知样式」中选择「状态优先」（默认）、「会话优先」、「极简两行」或「字段明细」。可用「复制为自定义」编辑标题和正文，例如把 `{{workspace}}` 放到标题中。点击「保存样式」生效，通知开关、服务地址和请求头保持不变。五类事件可分别开关，共用一套样式，卡片颜色按事件类型确定。切换示例事件或勾选「模拟无标题」只影响离线预览。

默认示例为

```text
✅ 正常结束｜订单导出 · 7A3F
Demo · Claude
观察 55 秒
北京时间 12-22 19:48 · Notify
```

此版本新增 `history:read` 权限，升级时 Orca 可能要求重新审批。「显示会话标题」默认开启，优先使用匹配的历史会话标题，其中可能含首条消息的片段。无法匹配时依次尝试窗格或终端名、Agent 名、工作区名。关闭后跳过历史查询，也不发送窗格或终端标题。「还原默认」会重新勾选该开关并选中「状态优先」，保留自定义草稿，保存后生效。

## 配置消息服务

使用现有 Apprise 接口时，选择 **Apprise**，填写你已有的 Orca 来源 HTTPS 地址。将服务分配的完整认证头填入请求头 JSON，例如 `{"Authorization":"Basic <替换为已有的编码值>"}`。不要直接填密码。点击「预览」可以查看示例 JSON，此操作不联网也不保存。

选择「保存目标」，核对显示的主机名，再手动开启总开关。每次更换服务、保存请求体模板或清除目标都会关闭通知。改填地址或切换请求体格式时，请重新填写需要的请求头，旧认证不会自动转移。如果只编辑同一格式的模板，地址和请求头均留空可沿用保存值。单独填写请求头会整组替换，填 `{}` 可清空。

- **Apprise** 会提交 `title`、`body`、`type`、`format` 和 `tag`。`format` 固定为 `markdown`，`tag` 保留 `mobile` 路由标签。服务端可按原有规则生成飞书卡片。
- **飞书卡片** 适用于接收飞书原生 `interactive` JSON 的自定义服务。插件不管理机器人、不生成渠道签名。
- **自定义 JSON** 可自行映射字段。切换到此格式可以填入 Apprise 示例，也可自行输入模板。

```json
{
  "source": "orca",
  "workspace": "{{workspace}}",
  "message": "{{title}}\n{{body}}",
  "event": "{{event}}",
  "severity": "{{type}}",
  "elapsed": {{duration}}
}
```

模板中的 `{{duration}}` 不加引号时会生成数字，单位为秒，缺失时为 `null`。在引号内会生成文本。`{{time}}` 为北京时间 `MM-DD HH:mm`，`{{color}}` 为卡片颜色。变量仅用于值，可嵌入字符串，替换时自动处理换行和引号。模板根节点须为对象，最大 16 KiB，最多嵌套 16 层，输出最大 28 KiB。不执行脚本。模板会显示在侧栏和预览中，请勿写入密钥。

| 事件 | 默认 | event | type | color |
| --- | --- | --- | --- | --- |
| 需要处理 | 开 | attention | warning | orange |
| 正常结束 | 开 | completed | success | green |
| 执行失败或中断 | 开 | failure | failure | red |
| 取消 | 关 | cancelled | warning | orange |
| 结果未确认 | 关 | neutral | info | blue |

## 发送时机与排查

- 开启后，插件只跟踪实际观察到开始工作的任务。连续等待只提醒一次，恢复工作后再次等待可重新提醒。已被取代的任务不提醒。观察时长从插件首次收到该轮工作状态起算。
- 插件通过系统 Windows PowerShell 5.1 和 Win32 检查前台窗口。切换到 Orca 的其他工作区仍算前台。检查超时、状态未知、非 Windows 环境均不发送。抑制的通知不会在稍后补发。
- 点击「开始检测」后保持 Orca 在前台，再试一次并在 3 秒内切到其他应用。两次应分别显示前台和后台。检测本身不推送。如果始终显示未知，请检查系统是否允许 PowerShell 调用 Win32。
- 消息只包含模板选用的通知数据。工作区名支持中英文、数字、空格、点、下划线和短横线，最多 40 个字符，校验失败时显示为「工作区」。前台检测不读取 Windows 窗口标题。
- 目标配置保存在 Orca 的 secrets 中，开关保存在插件 storage 中。完整地址和请求头保存后不回显。只填写可信服务的规范 HTTPS 地址，使用小写域名，省略默认端口，不含用户名、密码或片段。地址上限 4096 字节，请求头 JSON 上限 8192 字节，值为可打印 ASCII 字符串。`Content-Type` 固定为 `application/json`。
- 每次发送一次 HTTPS POST，禁止重定向，35 秒超时，不自动重试。面板的「已发送」表示服务返回 HTTP 2xx。最终渠道送达情况请查看服务端记录。
