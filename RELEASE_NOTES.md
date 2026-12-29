# Notify Bridge for Orca 0.15.0

**English** · [简体中文](#简体中文)

### What is new

**Item alerts for Orca Bots (Windows).** Open **Rules → Orca Bot → Item alerts**. Eight alerts have their own switches, and all are off by default:

- **Needs my action** Choice needed, Text reply needed, Handed to me, and Remind again when a snooze ends.
- **Item progress** Item created, Item done and Item canceled.
- **Problems** Paused by a usage limit. It is sent only when Orca explicitly reports the limit.

**Independent switches.** The eight switches do not follow the "Notification types" switches for sessions, such as "Completed", "Canceled" and "Needs attention". The three Orca Bot session mutes do not affect them either. The main switch, temporary mute, quiet hours, send policy, rule preset and filters still apply.

**Rule preset.** Only here do item alerts count as a notification type. Created and done count as "Completed", canceled counts as "Canceled", and the other five count as "Needs attention". "Needs attention only" and "Failed and Needs attention only" therefore leave out created, done and canceled items.

Created, handed over, done and canceled alerts cover only actions taken by a Bot. Done and canceled also require that the plugin has already seen the item open.

**Optional heartbeat.** With the heartbeat off, which is the default, the plugin checks items only after a session is done, waiting or blocked. Opening the panel, changing settings or restarting never starts a check, so items may be found late or missed. Turn on the heartbeat to also check 30 to 3600 seconds after the last check ends. Repeated failures make the wait longer. Changes made while the plugin is restarting or turned off are not sent later.

**Privacy.** When any alert is on, the plugin reads Bot items through the local Orca CLI, including titles, questions and options. Titles are sent only when **Show session title** is on. Questions and options are sent only when both **Read this turn's reply** and **Show replies and pending items** are on. Notes and attachments are never sent.

**Shared Bots.** The CLI may return teammates' content. The plugin skips alerts when it cannot read the creation event or finds evidence of another member. This data can be incomplete, so full separation is not guaranteed. We recommend using item alerts only with personal Bots that you trust.

Only Bots on this computer that are not paused are checked. There is no pairing, WebSocket connection or background service to install.

The plugin ID `notify-bridge`, permissions and existing settings are unchanged. The optional `orca-notify` control tool stays at 0.9.0.

See [Item alerts](https://github.com/Lazarus-glhf/orca-notify-bridge/blob/v0.15.0/docs/guide.md#item-alerts) in the guide for details.

### Install

You need Orca 1.4.277 or later.

1. **Orca plugin directory (try this first).** Open [Notify Bridge for Orca by Lazarus-glhf](https://orca.dev/plugins/Lazarus-glhf/orca-notify-bridge). If it is not listed yet, use the command below.
2. **Orca CLI.** Run `orca plugin install Lazarus-glhf/orca-notify-bridge@main` to follow the `main` branch.
3. **Manual ZIP.** Extract `orca-notify-bridge-0.15.0.zip` to a new permanent folder. Add that folder in **Settings → Plugins → Development folders**, then review the permissions and enable the plugin.

**Keep only one copy enabled** to avoid duplicate notifications. A copy loaded from a local folder keeps separate settings.

### Downloads

- [`orca-notify-bridge-0.15.0.zip`](https://github.com/Lazarus-glhf/orca-notify-bridge/releases/download/v0.15.0/orca-notify-bridge-0.15.0.zip) The plugin, for manual installation.
- [`orca-notify-0.9.0-windows-x64.zip`](https://github.com/Lazarus-glhf/orca-notify-bridge/releases/download/v0.15.0/orca-notify-0.9.0-windows-x64.zip) The optional control tool. See its [instructions](https://github.com/Lazarus-glhf/orca-notify-bridge/blob/v0.15.0/cli/README.md#english).

## 简体中文

### 新增内容

**Orca Bot 事项通知（Windows）**　打开「规则 → Orca Bot → 事项通知」。八项提醒各有开关，默认全部关闭：

- **需要我处理**　需要选择、需要文字回复、转交给我、暂缓到期后再次提醒。
- **事项进展**　创建事项、完成事项、取消事项。
- **异常情况**　用量限制导致暂停，只在 Orca 明确标明时提醒。

**开关相互独立**　八个开关不跟随会话的「正常结束」「取消」「需要处理」等通知类型开关，也不受三项 Orca Bot 会话静音影响。总开关、临时静音、免打扰、发送策略、规则预设和过滤规则照常生效。

**规则预设**　只有规则预设会按类型归类事项：创建和完成算「正常结束」，取消算「取消」，其余五项算「需要处理」。因此选择「仅需要处理」或「仅执行失败和需要处理」时，创建、完成和取消事项都不提醒。

创建、转交、完成和取消只提醒 Bot 执行的操作，其中完成和取消还要求插件已见过该开放事项。

**可选的心跳**　默认关闭，此时只在会话结束、等待或受阻后查询。打开面板、更改设置或重启都不会查询，因此可能晚发现或漏掉事项。开启后，另外在上一次查询结束 30 至 3600 秒后再次查询，连续失败时延长等待。插件重启或停用期间的变化不补发。

**隐私**　开启任一提醒后，插件通过本机 Orca CLI 读取 Bot 事项，其中含标题、问题和选项。标题只在「显示会话标题」开启时发送，问题和选项只在「读取本轮回复」和「显示回复与待处理内容」都开启时发送。备注和附件从不发送。

**共享 Bot**　CLI 可能返回队友的内容。插件读不到创建事件或发现事项涉及其他成员时，不会提醒。这些数据可能不完整，不保证完全隔离，建议仅用于你信任的个人 Bot。

只查询本机未暂停的 Bot。无需配对、WebSocket 连接或另外安装常驻服务。

插件 ID `notify-bridge`、权限和已有设置均无变化。可选的 `orca-notify` 控制工具仍为 0.9.0。

详见指南中的[事项通知](https://github.com/Lazarus-glhf/orca-notify-bridge/blob/v0.15.0/docs/guide.zh-CN.md#事项通知)。

### 安装

需要 Orca 1.4.277 或更新版本。

1. **Orca 插件目录（首选）**　打开 [Notify Bridge for Orca（发布者 Lazarus-glhf）](https://orca.dev/plugins/Lazarus-glhf/orca-notify-bridge)。如果目录尚未收录，请使用下面的命令。
2. **Orca CLI**　运行 `orca plugin install Lazarus-glhf/orca-notify-bridge@main`，跟随 `main` 分支安装。
3. **手动安装 ZIP**　将 `orca-notify-bridge-0.15.0.zip` 解压到固定的新文件夹。在 **Settings → Plugins → Development folders** 中添加该文件夹，核对权限并启用插件。

**只启用一份插件**，避免重复提醒。从本地文件夹加载的副本使用独立的设置。

### 下载

- [`orca-notify-bridge-0.15.0.zip`](https://github.com/Lazarus-glhf/orca-notify-bridge/releases/download/v0.15.0/orca-notify-bridge-0.15.0.zip)　插件，供手动安装。
- [`orca-notify-0.9.0-windows-x64.zip`](https://github.com/Lazarus-glhf/orca-notify-bridge/releases/download/v0.15.0/orca-notify-0.9.0-windows-x64.zip)　可选的控制工具，见[使用说明](https://github.com/Lazarus-glhf/orca-notify-bridge/blob/v0.15.0/cli/README.md)。
