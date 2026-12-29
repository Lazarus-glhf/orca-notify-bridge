// 面板的本地词典与切换，不联网，无依赖，须在 panel.js 之前加载。Worker 的词典在 src/i18n.mjs。
//
// 以中文原文为键，缺少词条时显示中文。新增词条：
// - index.html 的文字和 aria-label、placeholder、title：把去掉首尾空格的原文加到 EN。
//   含 <code> 等子元素时，每段文字各是一条，译文首尾的空格会保留。
//   同一中文需要不同译文时，在元素上用 data-i18n 指定另一个键，中文界面仍显示原文。
// - panel.js 显示的文字用 t`…${值}…`，键中依次写作 {0}、{1}。值原样插入，不翻译。
// - 交给 showStatus 的文字在切换语言后会重新翻译：固定文字直接传入，含变量的用 msg`…${值}…`。
(() => {
  "use strict";

  const DEFAULT = "zh-CN"; // 原文语言
  const FALLBACK = "en"; // 不知道 Orca 的界面语言，或没有对应译文时使用
  // 只认简繁中文：zh，可带 Hans 或 Hant，再可带中文地区。zh-Latn 等其他标签不算。
  const CHINESE_LOCALE = /^zh(?:[-_]han[st])?(?:[-_](?:cn|sg|tw|mo|hk))?$/i;

  const EN = {
    // ---- 通用 ----
    "、": ", ",
    "。": ".",
    "帮助": "Help",
    "复制": "Copy",
    "选中": "Select",
    "取消静音": "Unmute",
    "取消操作": "Cancel",
    "保留": "Keep",
    "覆盖": "Overwrite",
    "放弃修改": "Discard",
    "即时保存": "Saved instantly",
    "未保存": "Unsaved",
    "已保存": "Saved",
    "已保存。": "Saved.",
    "未配置": "Not set up",
    "正在保存…": "Saving…",
    "正在处理…": "Working…",
    "无": "none",

    // ---- 语言 ----
    "语言 / Language": "Language / 语言",
    "跟随 Orca": "Follow Orca",
    "简体中文": "简体中文",
    "语言已保存。": "Language saved.",
    "语言未保存，请重试。": "The language was not saved. Try again.",
    "语言未能确认保存，请重试。": "Could not confirm that the language was saved. Try again.",

    // ---- 页头与标签 ----
    "正在读取设置…": "Reading settings…",
    "启用通知": "Enable notifications",
    "设置分区": "Settings sections",
    "概览": "Overview",
    "规则": "Rules",
    "消息": "Message",
    "服务": "Service",
    "，有未保存的修改": ", unsaved changes",
    "重新读取": "Reload",
    "返回规则": "Back to Rules",
    "返回消息": "Back to Message",
    "已开启": "On",
    "已关闭": "Off",
    "未配置服务": "No service set up",
    "当前不会发送": "Not sending now",
    "设置不可用": "Settings unavailable",
    "无法读取设置，请确认插件已启用且为最新版本。":
      "Could not read the settings. Make sure the plugin is enabled and up to date.",

    // ---- 概览 ----
    "先配置消息服务，再开启通知。": "Set up the message service, then turn on notifications.",
    "去配置": "Set up",
    "通知已静音": "Notifications muted",
    "发送条件": "Send when",
    "通知类型": "Notification types",
    "需要处理": "Needs attention",
    "正常结束": "Completed",
    "执行失败": "Failed",
    "取消": "Canceled",
    "结果未确认": "Outcome unconfirmed",
    "消息示例": "Message example",
    "模拟 · 已保存": "Simulated · Saved",
    "编辑消息": "Edit message",
    "通知示例": "Notification example",
    "重试示例": "Retry example",
    "消息服务": "Message service",
    "最近": "Latest",
    "暂无记录": "No records yet",
    "{0}页有未保存的修改。": "Unsaved changes in: {0}.",
    "Orca 不活跃 {0} 分钟": "Orca idle for {0} min",
    "系统不活跃 {0} 分钟": "System idle for {0} min",
    "达到条件后发送": "Sends once the condition is met",
    "未满时长就跳过，不补发": "Skipped if not idle long enough, not sent later",
    "已开 {0} / {1}": "{0} / {1} on",
    "尚未配置": "Not set up",
    "尚未配置消息服务，不会发送": "No message service is set up, nothing will be sent",
    "总开关已关闭，不会发送": "Notifications are off, nothing will be sent",
    "策略为永远不发送": "The policy is Never send",
    "未开启任何通知类型，不会发送": "No notification types are on, nothing will be sent",
    "{0}，此策略不会发送": "{0}, so this policy sends nothing",
    "免打扰与过滤规则读取失败，已暂停发送": "Could not read the quiet hours and filter rules, sending is paused",
    "规则预设为“{0}”，对应的通知类型未开启，不会发送":
      "The rule preset is “{0}” but those notification types are off, nothing will be sent",
    "免打扰时段（{0}），暂不发送": "Quiet hours ({0}), not sending for now",
    "已启用免打扰与过滤规则": "Quiet hours or filters are on",
    "静音至 {0}（电脑本地时间）": "Muted until {0} (computer local time)",
    "当前未静音": "Not muted",
    "{0}，暂不发送": "{0}, not sending for now",
    "{0}，到时自动恢复。": "{0}. Notifications resume automatically.",
    "设置已保存。": "Settings saved.",
    "设置未生效，请检查后重试。": "The setting did not take effect. Check it and try again.",
    "设置未能确认保存，请检查开关后重试。": "Could not confirm that the setting was saved. Check the switch and try again.",
    "目标有未保存的修改，请先保存或放弃，再开启通知。":
      "The target has unsaved changes. Save or discard them before turning on notifications.",
    "请先保存推送目标，再开启通知。": "Save a target before turning on notifications.",

    // ---- 使用引导 ----
    "使用引导": "Setup guide",
    "切换语言": "Language",
    "开始接收通知": "Start receiving notifications",
    "第 {0} 步，共 4 步": "Step {0} of 4",
    "保存消息服务": "Save the message service",
    "测试能否收到": "Test that messages arrive",
    "核对并开启通知": "Check and turn on notifications",
    "收到第一条真实通知": "Receive the first real notification",
    "当前": "Current",
    "未测试": "Not tested",
    "去填写": "Enter details",
    "返回服务页": "Back to Service",
    "去测试": "Go to test",
    "跳过测试": "Skip the test",
    "开启通知": "Turn on notifications",
    "已收到真实通知": "I received it",
    "没收到": "Not received",
    "查看规则": "View rules",
    "打开诊断": "Open diagnostics",
    "暂时跳过引导": "Skip the guide for now",
    "收到了，继续": "Received, continue",
    "服务页有未保存的修改。请先保存或放弃，再测试或开启。":
      "The Service page has unsaved changes. Save or discard them before testing or turning on notifications.",
    "填写地址后会列出将发送的内容，请核对后保存。保存不会发送消息，也不会开启通知。":
      "After you enter an address, the content to be sent is listed. Check it, then save. Saving sends nothing and does not turn on notifications.",
    "在服务页点击“发送测试通知”才会联网，只发送一条模拟通知，不会开启真实通知。":
      "Nothing uses the network until you click “Send test notification” on the Service page. It sends one simulated notification and does not turn on real ones.",
    "请核对以下内容。点击“开启通知”后才会发送真实通知。":
      "Check the following. Real notifications are sent only after you click “Turn on notifications”.",
    "总开关已开启，但当前设置下不会发送。": "Notifications are on, but nothing is sent with the current settings.",
    "服务已接收真实通知，但不代表你已收到。请在接收端确认，不要与带“模拟测试”标记的消息混淆。":
      "The service accepted a real notification, but that does not mean you received it. Check the receiving app, and do not confuse it with the message marked “Simulated test”.",
    "真实通知发送失败，原因见“最近”。如果接收端其实已收到，也可以确认。":
      "The real notification failed to send. See “Latest” for the reason. If it did arrive, you can still confirm it.",
    "真实通知在发送途中被中断，服务可能已收到，请在接收端核对。":
      "The real notification was interrupted while sending. The service may have received it, so check the receiving app.",
    "请新开一个简短任务，完成后约 {0} 分钟内不要操作 Orca。":
      "Start a new short task, then do not use Orca for about {0} min after it finishes.",
    "请新开一个任务，并在它结束前至少 {0} 分钟不操作 Orca。":
      "Start a new task and do not use Orca for at least {0} min before it finishes.",
    "请新开一个简短任务，完成后约 {0} 分钟内不要操作电脑。":
      "Start a new short task, then do not use the computer for about {0} min after it finishes.",
    "请新开一个任务，并在它结束前至少 {0} 分钟不操作电脑。":
      "Start a new task and do not use the computer for at least {0} min before it finishes.",
    "请新开一个简短任务，完成后会立即发送。": "Start a new short task. The notification is sent as soon as it finishes.",
    "开启后，任务通知会发送到 {0}。": "Once on, task notifications are sent to {0}.",
    "开启后仍不会发送：{0}。": "Nothing will be sent even after turning on: {0}.",
    "只跟踪开启后开始的任务。等待期间不要修改设置，否则待发通知会取消。":
      "Only tasks started after turning on are tracked. Do not change settings while waiting, or the pending notification is canceled.",
    "已启用过滤或 Orca Bot 静音，这个任务可能被拦截。":
      "Filters or Orca Bot mutes are on, so this task may be blocked.",
    "其他页有未保存的修改，以上按已保存的设置列出。":
      "Other pages have unsaved changes. The list above uses the saved settings.",
    "检查接收端的机器人、频道和手机通知权限。":
      "Check the bot, the channel and the phone’s notification permission on the receiving side.",
    "检查 Apprise 路由标签是否与服务端一致。没有匹配的渠道时，服务仍可能返回成功。":
      "Check that the Apprise routing tags match the server. It may report success even when no channel matches.",
    "机器人要求关键词时，检查是否与“通知样式”中的服务关键词一致。":
      "If the bot requires a keyword, check that it matches the service keyword in “Notification style”.",
    "未设置服务关键词。机器人要求关键词时，请在“通知样式”中填写。":
      "No service keyword is set. If the bot requires one, enter it in “Notification style”.",
    "请在接收端查找带“模拟测试”标记的消息，收到后再继续。":
      "Look for the message marked “Simulated test” in the receiving app. Continue only after it arrives.",
    "如果接收端其实已收到带“模拟测试”标记的消息，可以继续。否则请按上面的提示处理后重试。":
      "If the message marked “Simulated test” did arrive, you can continue. Otherwise follow the advice above and try again.",
    "引导进度未能确认保存，请重试。": "Could not confirm that the guide progress was saved. Try again.",
    "已确认能收到真实通知，引导完成。": "Real notifications confirmed. The guide is complete.",
    "已跳过引导，可在概览底部重新打开。": "Guide skipped. You can reopen it at the bottom of Overview.",

    // ---- 重新发送 ----
    "上次发送失败": "Last send failed",
    "重新发送…": "Resend…",
    "服务可能已收到上一次请求，重新发送可能造成重复通知。会原样发送当时的内容，不检测活跃状态。确定发送？":
      "The service may have received the last request, so resending may cause a duplicate. The original content is sent as it was, without checking activity. Send it?",
    "确认重新发送": "Resend now",
    "{0} · {1} · {2}前可重新发送": "{0} · {1} · Can be resent until {2}",
    "正在重新发送…": "Resending…",
    "服务已接收重新发送的通知。": "The service accepted the resent notification.",
    "重新发送未成功：{0}": "Not resent: {0}",
    "请稍后再试。": "Try again shortly.",
    "未能确认重新发送的结果，请先查看手机。": "Could not confirm the result of resending. Check your phone first.",

    // ---- 偏好 ----
    "导出与导入偏好": "Export and import preferences",
    "只含通知类型、发送策略、内置样式和字段显示。不含总开关、服务、标签、自定义文字、别名、关键词、会话标题与回复读取授权、静音和本机控制。":
      "Covers only notification types, the send policy, built-in styles and shown fields. Leaves out the main switch, service, tags, custom text, alias, keyword, permission for session titles and reading replies, mutes and local control.",
    "复制偏好 JSON": "Copy preferences JSON",
    "偏好 JSON": "Preferences JSON",
    "粘贴偏好 JSON": "Paste preferences JSON",
    "预览差异": "Preview changes",
    "确认导入以下更改": "Confirm these changes",
    "其他设置不变，待发通知会清空。": "Other settings stay the same. Pending notifications are cleared.",
    "确认导入": "Import",
    "{0}：{1} → {2}": "{0}: {1} → {2}",
    "未保存的草稿会保留，之后保存草稿可能覆盖导入的设置。":
      "Unsaved drafts are kept. Saving them later may overwrite the imported settings.",
    "语言已更改，请重新预览。": "The language changed. Preview again.",
    "导出失败，请重试。": "The export failed. Try again.",
    "导出失败，请确认插件已更新并仍在运行。": "The export failed. Make sure the plugin is up to date and running.",
    "已复制偏好 JSON。": "Preferences JSON copied.",
    "无法直接写入剪贴板，已选中偏好 JSON，请按 Ctrl+C 复制。":
      "Could not write to the clipboard. The preferences JSON is selected, press Ctrl+C to copy.",
    "偏好数据过长，最多 {0} 个字符。": "The preferences data is too long. The maximum is {0} characters.",
    "请先粘贴偏好 JSON。": "Paste the preferences JSON first.",
    "正在检查…": "Checking…",
    "无法预览，请检查后重试。": "Could not preview the changes. Check and try again.",
    "无法预览，请确认插件已更新并仍在运行。":
      "Could not preview the changes. Make sure the plugin is up to date and running.",
    "没有需要导入的更改。": "There is nothing to import.",
    "{0}没有需要导入的更改。": "{0}There is nothing to import.",
    "正在导入…": "Importing…",
    "偏好已导入，总开关和消息服务未改变。": "Preferences imported. The main switch and message service are unchanged.",
    "导入失败，请重新预览。": "The import failed. Preview again.",
    "未能确认导入结果，请重新预览核对。": "Could not confirm the import. Preview again to check.",

    // ---- 诊断 ----
    "无法确认是否无人操作，期间不会发送。若持续出现，可在“规则 → 发送策略”改为“永远发送”。":
      "Idle time cannot be confirmed, so nothing is sent for now. If this continues, switch to “Always send” in “Rules → Send policy”.",
    "最近记录与诊断": "Recent activity and diagnostics",
    "最多 20 条": "Up to 20",
    "待发通知": "Pending",
    "活动监测": "Activity monitor",
    "复制诊断信息": "Copy diagnostics",
    "诊断信息文本": "Diagnostics text",
    "暂无记录。": "No records yet.",
    "最近通知记录，新的在前": "Recent notifications, newest first",
    "仅保存在内存，插件重启后清空。不含通知内容、标题、路径、会话 ID 和服务信息。":
      "Kept in memory only and cleared when the plugin restarts. Contains no notification content, titles, paths, session IDs or service details.",
    "已发送": "Sent",
    "发送失败": "Send failed",
    "未发送": "Not sent",
    "结果未知": "Result unknown",
    "服务已接收": "Accepted by the service",
    "服务已接收，未能确认是否为 Bot 会话": "Accepted by the service, could not confirm whether it was a Bot session",
    "服务已接收，未能确认业务结果": "Accepted by the service, could not confirm that it processed the message",
    "业务失败，服务拒绝了消息": "Service error, the message was refused",
    "业务失败，机器人地址无效": "Service error, the bot address is invalid",
    "业务失败，未通过机器人安全设置": "Service error, blocked by the bot’s security settings",
    "业务失败，发送过于频繁": "Service error, sending too often",
    "认证失败": "Authentication failed",
    "服务限流（HTTP 429）": "Rate limited by the service (HTTP 429)",
    "服务拒绝请求（HTTP 4xx）": "Refused by the service (HTTP 4xx)",
    "服务端错误（HTTP 5xx）": "Server error (HTTP 5xx)",
    "服务返回其他状态": "The service returned another status",
    "请求超时": "Request timed out",
    "网络请求失败": "Network request failed",
    "发送途中因静音或设置更改而中止": "Interrupted while sending by a mute or settings change",
    "等待期间有新操作": "New activity while waiting",
    "等待超时，提醒已过时": "Wait timed out, the reminder is out of date",
    "无法确认是否无人操作": "Could not confirm that nobody was active",
    "不活跃时长未满，不补发": "Not idle long enough, not sent later",
    "任务已恢复或被新状态取代": "The task resumed or a newer status replaced it",
    "本轮已提醒过": "Already notified for this turn",
    "临时静音": "Temporary mute",
    "Orca Bot 专属静音": "Orca Bot mute",
    "通知类型已关闭": "Notification type is off",
    "通知规则读取失败，已暂停发送": "Could not read the notification rules, sending is paused",
    "规则预设不含此类型": "Not included in the rule preset",
    "免打扰时段": "Quiet hours",
    "工作区过滤": "Workspace filter",
    "Agent 过滤": "Agent filter",
    "查不到名称，无法确认是否在允许的范围内": "Name not found, could not confirm that it is allowed",
    "设置已更改，待发通知已清空": "Settings changed, pending notifications cleared",
    "生成卡片失败": "Could not build the message",
    "内部错误": "Internal error",
    "其他原因": "Other reason",
    "无需监测": "Not needed",
    "启动中": "Starting",
    "正常": "OK",
    "不可用": "Unavailable",
    "采样已过期": "Sample out of date",
    "未知": "unknown",
    "（共 {0} 次）": " ({0} times)",
    "{0} 条": "{0}",
    "，另有 {0} 条发送中": ", {0} sending",
    "Notify Bridge 诊断信息": "Notify Bridge diagnostics",
    "版本：{0}": "Version: {0}",
    "平台：{0}": "Platform: {0}",
    "总开关：{0}": "Notifications: {0}",
    "策略：{0}": "Policy: {0}",
    "临时静音：{0}": "Temporary mute: {0}",
    "活动监测：{0}": "Activity monitor: {0}",
    "待发通知：{0}": "Pending: {0}",
    "最近记录：{0}": "Recent activity: {0}",
    "开": "on",
    "关": "off",
    "是": "yes",
    "否": "no",
    "到时补发": "sent once idle long enough",
    "不补发": "not sent later",
    "暂时无法读取诊断信息，正在重试。若持续出现，请更新或重启插件。":
      "Diagnostics are unavailable for now, retrying. If this continues, update or restart the plugin.",
    "已复制诊断信息。": "Diagnostics copied.",
    "无法直接写入剪贴板，已选中诊断信息，请按 Ctrl+C 复制。":
      "Could not write to the clipboard. The diagnostics are selected, press Ctrl+C to copy.",

    // ---- 规则首页 ----
    "通知规则": "Notification rules",
    "发送策略": "Send policy",
    "本机控制": "Local control",
    "快捷命令": "Quick commands",
    "已静音": "Muted",
    "未静音": "Not muted",
    "{0}后发送": "{0}, then send",
    "当前环境无法检测": "Cannot be detected here",
    "跟随全局通知设置": "Follows the global notification settings",
    "当前版本不支持": "Not supported by this version",
    "已静音：{0}": "Muted: {0}",
    " · 正常结束已关闭": " · Completed is off",
    "核心回复": "core replies",
    "Worker 结束": "Worker endings",
    "提问与授权": "questions and approvals",
    "已安装 · {0}": "Installed · {0}",

    // ---- 发送策略 ----
    "发送策略帮助": "Send policy help",
    "总开关、通知类型和临时静音始终有效，任何策略都不会绕过它们。":
      "The main switch, notification types and temporary mute always apply. No policy bypasses them.",
    "两种不活跃策略支持 Windows、macOS 和 Linux X11，各自记住时长。GNOME Wayland 只支持操作系统不活跃，其他 Wayland 会话均不支持。“永远发送”不限平台。":
      "Both idle policies work on Windows, macOS and Linux X11, and each remembers its own time. GNOME Wayland supports only computer idle time, and other Wayland sessions support neither. “Always send” works on any platform.",
    "Linux 上，GNOME 需要": "On Linux, GNOME needs",
    "，其他 X11 桌面需要": ", other X11 desktops need",
    "，Orca 不活跃还需要": ", and Orca idle time also needs",
    "。插件只使用": ". The plugin only uses tools already in",
    "中已有的工具，不会自动安装。无法确认时不发送。":
      "and never installs any. If idle time cannot be confirmed, nothing is sent.",
    "更改设置、关闭或重启插件会清空待发通知。切换策略后不补发之前跳过的通知。":
      "Changing settings, or turning off or restarting the plugin, clears pending notifications. Skipped notifications are not sent after you switch policies.",
    "平台提示": "Platform note",
    "当前不是 Windows 桌面版": "This is not the Windows desktop app",
    "当前系统不支持不活跃检测": "This system does not support idle detection",
    "无法确认当前是本机 X11 或 GNOME 会话": "Could not confirm a local X11 or GNOME session",
    "当前 Wayland 会话无法可靠检测": "Idle time cannot be detected reliably in this Wayland session",
    "无法确认 Orca 的安装位置": "Could not confirm where Orca is installed",
    "缺少检测所需的系统工具": "A system tool needed for detection is missing",
    "{0}，已保存的不活跃策略不会发送通知。可改用“永远发送”，保存后生效。":
      "{0}, so the saved idle policy sends no notifications. You can switch to “Always send”, which applies after you save.",
    "{0}，已保存的不活跃策略不会发送通知。可改用“操作系统不活跃时发送”或“永远发送”，保存后生效。":
      "{0}, so the saved idle policy sends no notifications. You can switch to “Send when the computer is idle” or “Always send”, which applies after you save.",
    "{0}，已保存的不活跃策略不会发送。": "{0}, so the saved idle policy sends nothing.",
    "{0}，选择此策略不会发送。": "{0}, so this policy sends nothing.",
    "改为永远发送": "Switch to Always send",
    "Orca 不活跃时发送": "Send when Orca is idle",
    "（默认）": " (default)",
    "减少一分钟": "One minute less",
    "增加一分钟": "One minute more",
    "Orca 不活跃分钟数，1 到 120": "Orca idle minutes, 1 to 120",
    "系统不活跃分钟数，1 到 120": "System idle minutes, 1 to 120",
    "分钟": "min",
    "操作系统不活跃时发送": "Send when the computer is idle",
    "永远发送": "Always send",
    "永远不发送": "Never send",
    "达到不活跃时长后补发": "Send later, once idle long enough",
    "保存发送策略": "Save send policy",
    "已保存的策略已在别处更改。草稿仍保留；为避免覆盖，该草稿不能直接保存，请放弃后重新编辑。":
      "The saved policy was changed elsewhere. Your draft is kept, but it cannot be saved over that change. Discard it and edit again.",
    "保存策略": "Save policy",
    "无人操作 Orca 或切到其他软件时计时，切回后重新计时。":
      "Counts while nobody uses Orca or another app is in front, and restarts when you return.",
    "整机没有键鼠输入时计时，在任何应用中操作都会重新计时。":
      "Counts while there is no keyboard or mouse input, and restarts on input in any app.",
    "不检测活跃状态，直接发送。": "Sends right away without checking activity.",
    "停止发送所有通知。": "Stops all notifications.",
    "未满时等待剩余时间，期间恢复活跃则取消。": "Waits for the remaining time, and cancels if activity resumes.",
    "事件发生时未满时长就跳过，之后不补发。": "Skips the notification if not idle long enough when the event occurs. It is not sent later.",
    "已选择“永远发送”，点击“保存策略”后生效。": "“Always send” is selected. It applies after you click “Save policy”.",
    "已放弃未保存的策略修改。": "Unsaved policy changes discarded.",
    "请填写 1 到 {0} 的整数分钟。": "Enter a whole number of minutes from 1 to {0}.",
    "策略已保存。": "Policy saved.",
    "策略未保存，请检查后重试。": "The policy was not saved. Check it and try again.",
    "策略未能确认生效，请检查后重试。": "Could not confirm that the policy took effect. Check it and try again.",
    "策略未能确认保存，请检查后重试。": "Could not confirm that the policy was saved. Check it and try again.",

    // ---- 免打扰与过滤 ----
    "免打扰与过滤": "Quiet hours and filters",
    "免打扰与过滤帮助": "Quiet hours and filters help",
    "保存免打扰与过滤": "Save quiet hours and filters",
    "这些规则默认全部关闭，只会减少通知，不改动通知类型、发送策略和 Orca Bot 设置。测试通知不受影响。":
      "These rules are all off by default. They only reduce notifications and never change notification types, the send policy or Orca Bot settings. Test notifications are not affected.",
    "免打扰": "Quiet hours",
    "期间产生或等到期间才满足条件的通知会跳过，结束后不补发。需要处理的提醒也会跳过，任务可能一直等你。":
      "Notifications that occur, or become ready to send, during quiet hours are skipped and not sent later. This includes “Needs attention”, so tasks may keep waiting for you.",
    "名称与 ID": "Names and IDs",
    "工作区按 Orca 中的完整名称或 ID 匹配，区分大小写。改名后需更新规则，同名工作区会一起匹配，需要区分时请用 ID。":
      "Workspaces match by their full name or ID in Orca, case-sensitive. Update the rule after renaming. Workspaces with the same name all match, so use IDs to tell them apart.",
    "Agent 按 Orca 给出的名称匹配，例如 claude、codex，不分大小写。":
      "Agents match by the name Orca reports, such as claude or codex, ignoring case.",
    "查不到名称时": "When a name is not found",
    "任务事件自带工作区 ID，名称和 Agent 需向 Orca 查询，会话已关闭时可能查不到。此时“只通知”不发送，“不通知”照常发送。用 ID 填写工作区可避免查不到名称。":
      "Task events include the workspace ID. The name and Agent are looked up in Orca and may be missing once a session is closed. In that case “Only notify” sends nothing and “Do not notify” sends as usual. Entering workspaces by ID avoids missing names.",
    "名称和 ID 保存在本机的插件设置中，诊断信息只记录原因，不含名称。":
      "Names and IDs are kept in the plugin settings on this computer. Diagnostics record only the reason, never names.",
    "已保存的规则无法读取，为避免误发，通知已暂停。请核对下方设置并保存，保存后恢复。":
      "The saved rules could not be read, so notifications are paused to avoid sending by mistake. Check the settings below and save them to resume.",
    "当前插件版本不支持这些规则，请更新 Notify Bridge。": "This plugin version does not support these rules. Update Notify Bridge.",
    "规则预设": "Rule preset",
    "不额外限制（默认）": "No extra limit (default)",
    "仅需要处理": "Needs attention only",
    "仅执行失败和需要处理": "Failed and Needs attention only",
    "仅失败和需要处理": "Failed and Needs attention only",
    "在已开启的通知类型中再收窄，不会改动那些开关。":
      "Narrows down the notification types that are on, without changing their switches.",
    "定时免打扰": "Scheduled quiet hours",
    "开始": "Start",
    "结束": "End",
    "免打扰日": "Quiet days",
    "每天": "Every day",
    "周一": "Mon",
    "周二": "Tue",
    "周三": "Wed",
    "周四": "Thu",
    "周五": "Fri",
    "周六": "Sat",
    "周日": "Sun",
    "全部工作区（默认）": "All workspaces (default)",
    "只通知以下工作区": "Only notify for these workspaces",
    "不通知以下工作区": "Do not notify for these workspaces",
    "工作区名称或 ID，每行一个": "Workspace names or IDs, one per line",
    "从 Orca 选择": "Choose from Orca",
    "Orca 中的工作区": "Workspaces in Orca",
    "全部 Agent（默认）": "All Agents (default)",
    "只通知以下 Agent": "Only notify for these Agents",
    "不通知以下 Agent": "Do not notify for these Agents",
    "Agent 名称，每行一个": "Agent names, one per line",
    "常用 Agent": "Common Agents",
    "添加": "Add",
    "已保存的规则已在别处更改。草稿仍保留；为避免覆盖，该草稿不能直接保存，请放弃后重新编辑。":
      "The saved rules were changed elsewhere. Your draft is kept, but it cannot be saved over that change. Discard it and edit again.",
    "保存规则": "Save rules",
    "{0} 至 {1}": "{0} to {1}",
    "{0} 至次日 {1}": "{0} to {1} the next day",
    "在固定时段内不发送通知，适合夜间休息。": "Sends nothing during a set period, for example at night.",
    "按电脑本地时间计算。": "Uses the computer’s local time.",
    "{0} {1} 不发送，按电脑本地时间，到结束时刻恢复，不补发。":
      "{0}, {1}: nothing is sent. Uses the computer’s local time, resumes at the end time, and skipped notifications are not sent later.",
    "星期按开始那天计算。": "The day is the one on which quiet hours start.",
    "不按此项过滤。": "Not used for filtering.",
    "只有列出的工作区会通知，查不到名称时不发送。":
      "Only the listed workspaces notify. Nothing is sent if the name is not found.",
    "列出的工作区不通知，查不到名称时照常发送。":
      "The listed workspaces do not notify. Notifications are sent as usual if the name is not found.",
    "只有列出的 Agent 会通知，查不到名称时不发送。":
      "Only the listed Agents notify. Nothing is sent if the name is not found.",
    "列出的 Agent 不通知，查不到名称时照常发送。":
      "The listed Agents do not notify. Notifications are sent as usual if the name is not found.",
    "只通知 {0} 个工作区": "Only {0} workspace(s)",
    "不通知 {0} 个工作区": "Except {0} workspace(s)",
    "只通知 {0} 个 Agent": "Only {0} Agent(s)",
    "不通知 {0} 个 Agent": "Except {0} Agent(s)",
    "免打扰 {0}": "Quiet hours {0}",
    "需要重新保存": "Save again",
    "读取失败，已暂停发送": "Could not be read, sending is paused",
    "未开启": "Off",
    "请填写开始时间。": "Enter a start time.",
    "请填写结束时间。": "Enter an end time.",
    "开始和结束时间不能相同。": "The start and end times must differ.",
    "请至少选择一天。": "Choose at least one day.",
    "请至少填写一个工作区。": "Enter at least one workspace.",
    "工作区最多填写 {0} 项。": "Enter at most {0} workspaces.",
    "工作区列表中有过长或无效的内容。": "The workspace list contains an entry that is too long or invalid.",
    "该工作区已在列表中。": "This workspace is already in the list.",
    "请至少填写一个Agent。": "Enter at least one Agent.",
    "Agent最多填写 {0} 项。": "Enter at most {0} Agents.",
    "Agent列表中有过长或无效的内容。": "The Agent list contains an entry that is too long or invalid.",
    "该 Agent 已在列表中。": "This Agent is already in the list.",
    "已添加，保存后生效。": "Added. It applies after you save.",
    "正在读取工作区…": "Reading workspaces…",
    "{0}（{1}）": "{0} ({1})",
    "暂时无法读取工作区，可手动填写名称或 ID。":
      "Could not read the workspaces for now. You can enter names or IDs yourself.",
    "选择工作区后点击“添加”。": "Choose a workspace, then click “Add”.",
    "Orca 中没有可选的工作区。": "There are no workspaces to choose in Orca.",
    "已放弃未保存的规则修改。": "Unsaved rule changes discarded.",
    "规则已保存。": "Rules saved.",
    "规则未保存，请检查后重试。": "The rules were not saved. Check them and try again.",
    "规则未能确认生效，请检查后重试。": "Could not confirm that the rules took effect. Check them and try again.",
    "规则未能确认保存，请检查后重试。": "Could not confirm that the rules were saved. Check them and try again.",

    // ---- Orca Bot ----
    "规则预设不含“正常结束”，不通知。": "The rule preset leaves out “Completed”, so there is no notification.",
    "规则预设不含已开启的结束类通知，不通知。":
      "The rule preset leaves out the ending types that are on, so there is no notification.",
    "Orca Bot 帮助": "Orca Bot help",
    "静音范围": "What is muted",
    "三项默认关闭，此时跟随全局设置。静音只会减少通知，对所有 Orca Bot 生效，不影响独立 Chat 和终端。无法确认归属时照常发送。":
      "All three are off by default and follow the global settings. Muting only reduces notifications. It applies to every Orca Bot, not to standalone Chats or terminals. If ownership cannot be confirmed, the notification is sent as usual.",
    "静音核心 Bot 正常回复后，失败、取消和结果未确认仍按全局设置通知。提问与授权无法可靠区分，只能一起静音。":
      "After you mute normal core Bot replies, failed, canceled and unconfirmed outcomes still follow the global settings. Questions and approvals cannot be told apart reliably, so they are muted together.",
    "归属判断": "How ownership is decided",
    "Bot 名下的非 Home 工作区：全部会话按 Worker 处理，包括你手动打开的会话。":
      "Non-Home workspaces owned by a Bot: every session counts as a Worker, including those you open yourself.",
    "Bot Home：没有父会话的按核心 Bot 处理，由其他会话派发的按 Worker 处理。":
      "Bot Home: sessions without a parent count as the core Bot. Those dispatched by another session count as Workers.",
    "其他工作区：父会话唯一、在同一主机且属于 Bot 时按 Worker 处理。":
      "Other workspaces: a session counts as a Worker when it has a single parent session on the same host that belongs to a Bot.",
    "隐私": "Privacy",
    "开启任一静音后，仅在对应类型的通知发送前，在本机运行":
      "When any mute is on, just before sending a notification of that type, the plugin runs this locally:",
    "。它会向本插件返回各工作区的提示词、回复和工具参数等内容，即使已关闭回复摘要也一样。插件只使用归属、主机、状态和时间字段，其余内容不保存、不外发。三项都关闭时不查询。":
      ". It returns prompts, replies, tool arguments and other content from all workspaces to this plugin, even if reply summaries are off. The plugin uses only the ownership, host, status and time fields. The rest is never saved or sent out. Nothing is queried when all three are off.",
    "对所有 Bot 生效": "Applies to all Bots",
    "静音核心 Bot 正常回复": "Mute normal core Bot replies",
    "静音 Worker 结束通知": "Mute Worker endings",
    "静音提问与授权请求": "Mute questions and approval requests",
    "消息内容": "Message content",
    "全局设置": "Global setting",
    "任务可能一直等你处理，建议保持关闭。": "Tasks may keep waiting for you. We recommend leaving this off.",
    "本机查询可能返回其他工作区的正文，详情见右上角“帮助”。":
      "The local query may return text from other workspaces. See “Help” at the top right.",
    "已静音核心 Bot 正常回复。": "Normal core Bot replies muted.",
    "已取消核心 Bot 回复静音，按全局设置提醒。": "Core Bot replies unmuted. Global settings apply.",
    "已静音 Worker 结束通知。": "Worker endings muted.",
    "已恢复 Worker 结束通知。": "Worker endings unmuted.",
    "已静音 Bot 的提问与授权请求。": "Bot questions and approval requests muted.",
    "已取消 Bot 提问与授权静音，按全局设置提醒。": "Bot questions and approvals unmuted. Global settings apply.",
    "Orca Bot 设置未能确认保存，请检查开关后重试。":
      "Could not confirm that the Orca Bot setting was saved. Check the switch and try again.",
    "{0}当前版本不支持单独设置。": "{0} This version cannot set it separately.",
    "受全局限制，当前不通知。": "Blocked by the global settings, not notifying now.",
    "全局“正常结束”已关闭，不通知。": "The global “Completed” type is off, so there is no notification.",
    "核心 Bot 正常结束时不通知，其他结果仍按全局设置。":
      "No notification when the core Bot completes. Other outcomes follow the global settings.",
    "核心 Bot 正常结束时通知，{0}。": "Notifies when the core Bot completes, {0}.",
    "可附回复摘要": "with a reply summary if available",
    "仅提醒状态": "status only",
    "全局的结束类通知均已关闭，不通知。": "All global ending types are off, so there is no notification.",
    "Worker 结束时不再单独通知，“需要处理”不受影响。":
      "No separate notification when a Worker ends. “Needs attention” is not affected.",
    "Worker {0}时通知。": "Notifies when a Worker ends as: {0}.",
    "受全局限制，核心 Bot 和 Worker 均不通知。": "Blocked by the global settings for both the core Bot and Workers.",
    "全局“需要处理”已关闭，核心 Bot 和 Worker 均不通知。":
      "The global “Needs attention” type is off, so neither the core Bot nor Workers notify.",
    "核心 Bot 和 Worker 提问或请求授权时不通知。": "No notification when the core Bot or a Worker asks a question or requests approval.",
    "核心 Bot 和 Worker 提问或请求授权时通知。": "Notifies when the core Bot or a Worker asks a question or requests approval.",
    "{0}。": "{0}.",
    "三项静音只作用于会话，不影响“事项通知”。": "The three mutes apply only to sessions and do not affect “Item alerts”.",

    // ---- 事项通知 ----
    "事项通知": "Item alerts",
    "事项通知帮助": "Item alerts help",
    "返回 Orca Bot": "Back to Orca Bot",
    " · 事项通知已开启": " · Item alerts are on",
    "通知范围": "What is covered",
    "只查询本机未暂停的 Bot，其他主机上的 Bot 会跳过。":
      "Only Bots on this computer that are not paused are checked. Bots on other hosts are skipped.",
    "各项事项通知与“通知类型”开关和三项会话静音互不影响，同一件事可能同时触发两种通知。":
      "Item alerts are independent of the “Notification types” switches and the three session mutes, so one event can cause both kinds of notification.",
    "总开关、临时静音、免打扰、发送策略和过滤规则照常生效。工作区过滤按 Bot 名称匹配。规则预设仍按类型限制：创建和完成算“正常结束”，取消算“取消”，其余算“需要处理”。":
      "The main switch, temporary mute, quiet hours, send policy and filters still apply. The workspace filter matches the Bot name. The rule preset still limits items by type: created and done count as “Completed”, canceled as “Canceled”, and the rest as “Needs attention”.",
    "查询时机": "When it checks",
    "关闭定时查询（心跳）时，只在会话更新后查询，即状态变为 done、waiting 或 blocked 时。打开面板、更改设置和重启插件都不会查询。此时可能晚发现或漏掉事项，暂缓到期的提醒也会推迟到下次查询。":
      "With timed checks (heartbeat) off, the plugin checks only after a session update, when the status becomes done, waiting or blocked. Opening the panel, changing settings or restarting the plugin never starts a check. Items may then be found late or missed, and reminders for ended snoozes wait until the next check.",
    "Orca 只在聊天中提问、没有更新事项时，没有事项信号，不会触发事项通知。":
      "If Orca only asks in the chat without updating an item, there is no item signal and no item alert.",
    "发送前会再次核对，已处理或状态已变的事项不发送。":
      "Each item is checked again before sending. Nothing is sent if it was handled or its status changed.",
    "开启任一项后，插件用本机 Orca CLI 读取 Bot 名单、事项列表和待发事项的详情，其中含标题、问题和选项。面板和诊断信息不显示这些内容。":
      "When any item alert is on, the plugin uses the local Orca CLI to read the Bot list, item lists and the details of items about to be sent, including titles, questions and options. The panel and diagnostics never show this content.",
    "事项标题只在“显示会话标题”开启时发送。问题和选项只在“读取本轮回复”和“显示回复与待处理内容”都开启时发送。备注和附件不会发送。":
      "Item titles are sent only when “Show session title” is on. Questions and options are sent only when both “Read this turn’s reply” and “Show replies and pending items” are on. Notes and attachments are never sent.",
    "多人共享的 Bot，他人的事项也可能被读取并触发通知。事项含敏感内容时，请关闭标题和回复的显示，避免外发。":
      "With a Bot shared by several people, other people’s items may also be read and cause notifications. If items contain sensitive content, turn off showing titles and replies so that it is not sent out.",
    "需要我处理": "Needs my action",
    "需要选择": "Choice needed",
    "需要文字回复": "Text reply needed",
    "转交给我": "Handed to me",
    "暂缓到期后再次提醒": "Remind again when a snooze ends",
    "事项进展": "Item progress",
    "创建事项": "Item created",
    "完成事项": "Item done",
    "取消事项": "Item canceled",
    "异常情况": "Problems",
    "用量限制导致暂停": "Paused by a usage limit",
    "选择": "choices",
    "回复": "replies",
    "转交": "handoffs",
    "暂缓到期": "ended snoozes",
    "创建": "new items",
    "完成": "done items",
    "已取消": "canceled items",
    "用量限制": "usage limits",
    "已开启 {0} 项": "{0} on",
    "到期后仍需你处理时提醒一次。": "Reminds you once if it still needs you after the snooze ends.",
    "到期后仍需你处理时提醒一次，心跳关闭时会等到下次会话更新。":
      "Reminds you once if it still needs you after the snooze ends. With the heartbeat off, this waits for the next session update.",
    "规则预设不含“取消”，不通知。": "The rule preset leaves out “Canceled”, so there is no notification.",
    "未开启任何类别，不查询。": "No category is on, so nothing is checked.",
    "已暂停，暂不查询。": "Paused. Nothing is checked for now.",
    "等待会话更新，不定时查询。": "Waiting for a session update. No timed checks.",
    "会话更新时查询，并每 {0} 秒查询一次。": "Checks after session updates and every {0} seconds.",
    "最近一次查询失败，将在下次查询时重试。": "The last check failed. It is retried at the next check.",
    "最近一次查询失败，将在下次会话更新时重试。": "The last check failed. It is retried at the next session update.",
    "查询失败": "check failed",
    "每 {0} 秒": "every {0} s",
    "当前系统不支持": "Not supported on this system",
    "当前系统不支持。事项通知需要 Windows 版 Orca，已开启的项目仍可关闭。":
      "Not supported on this system. Item alerts need Orca for Windows. You can still turn off anything that is on.",
    "当前插件版本不支持事项通知，请更新 Notify Bridge。":
      "This plugin version does not support item alerts. Update Notify Bridge.",
    "定时查询（心跳）": "Timed checks (heartbeat)",
    "开启心跳": "Turn on heartbeat",
    "已关闭，只在 Orca 报告会话更新后查询。打开面板、更改设置或重启都不会查询。":
      "Off. Checks run only after Orca reports a session update. Opening the panel, changing settings or restarting never starts one.",
    "除会话更新外，每 {0} 秒查询一次。间隔越短，运行 Orca CLI 越频繁。":
      "Checks every {0} seconds in addition to session updates. A shorter interval runs the Orca CLI more often.",
    "间隔秒数（30–3600）": "Interval in seconds (30–3600)",
    "保存间隔": "Save interval",
    "请填写 {0} 到 {1} 的整数秒。": "Enter a whole number of seconds from {0} to {1}.",
    "已放弃未保存的间隔修改。": "Unsaved interval change discarded.",
    "事项通知设置已保存。": "Item alert settings saved.",
    "事项通知设置未能确认保存，请检查后重试。":
      "Could not confirm that the item alert setting was saved. Check it and try again.",

    // ---- 快捷命令 ----
    "快捷命令帮助": "Quick commands help",
    "控制工具是可选的独立下载，插件不会自动下载或安装。不安装不影响通知。":
      "The control tool is an optional separate download. The plugin never downloads or installs it. Notifications work without it.",
    "插件只使用": "The plugin only uses the original tool in",
    "中通过 SHA256 校验的原版工具。未开启本机控制时不会运行它。":
      "after its SHA256 is verified. It is not run while local control is off.",
    "开启本机控制后，当前 Windows 用户运行的其他程序也能修改通知设置。关闭后，快捷命令不能修改设置。":
      "While local control is on, other programs run by the current Windows user can also change notification settings. While it is off, quick commands cannot change settings.",
    "本机连接": "Local connection",
    "正在读取本机控制状态…": "Reading local control status…",
    "允许本机当前用户进程控制": "Allow control by this user’s local processes",
    "重新检测": "Check again",
    "安装、更新或卸载工具": "Install, update or uninstall the tool",
    "手动操作": "Manual",
    "仅支持 Windows x64。以前通过插件安装的 0.9.0 原版可继续使用，无需重装。":
      "Windows x64 only. The original 0.9.0 tool installed earlier by the plugin still works and does not need reinstalling.",
    "从 Notify Bridge 发布页下载控制工具包，解压到新建的文件夹。":
      "Download the control tool package from the Notify Bridge release page and extract it to a new folder.",
    "在该文件夹打开 PowerShell，运行": "Open PowerShell in that folder and run",
    "，确认 SHA256 为": ". Confirm that the SHA256 is",
    "。不一致时请勿运行。": ". Do not run the tool if it differs.",
    "若已开启本机控制，先在上方关闭。": "If local control is on, turn it off above first.",
    "安装或更新：运行": "To install or update, run",
    "。成功时没有输出。回到这里点击“重新检测”，再开启本机控制，并重启 Orca 使新终端能找到命令。":
      ". It prints nothing on success. Come back and click “Check again”, turn on local control, then restart Orca so new terminals can find the command.",
    "卸载：运行": "To uninstall, run",
    "。当前静音会保留，已添加的快捷命令需自行删除。":
      ". The current mute is kept. Remove any quick commands you added yourself.",
    "请保留": "Keep the",
    "前缀，并使用下载的那份工具。已安装的工具不能更新或卸载自己。":
      "prefix and use the downloaded copy. The installed tool cannot update or uninstall itself.",
    "手动添加到 Orca": "Add to Orca manually",
    "8 条模板": "8 templates",
    "打开 Windows 本机 Git 工作区，依次选择“更多 → 快捷命令 → 新建快捷命令”。逐条选择“终端命令”，设为“全局”，并开启“追加 Enter”。":
      "Open a local Windows Git workspace and choose “More → Quick commands → New quick command”. For each one, choose “Terminal command”, set it to “Global” and turn on “Append Enter”. Names may differ with your Orca language.",
    "快捷命令模板": "Quick command templates",
    "复制 {0}": "Copy {0}",
    "版本不支持": "Unsupported version",
    "本机不可用": "Not available here",
    "工具不可用": "Tool unavailable",
    "未安装": "Not installed",
    "控制已关闭": "Control is off",
    "已连接": "Connected",
    "待检查": "Needs a check",
    "当前插件版本未提供快捷命令，请更新 Notify Bridge。":
      "This plugin version does not provide quick commands. Update Notify Bridge.",
    "快捷命令仅支持 Windows 桌面版，不影响通知。":
      "Quick commands need the Windows desktop app. Notifications are not affected.",
    "控制工具为可选下载，不安装不影响通知。安装后点击“重新检测”。":
      "The control tool is an optional download. Notifications work without it. After installing it, click “Check again”.",
    "开启下方开关后才能使用快捷命令。": "Turn on the switch below to use quick commands.",
    "点击“重新检测”检查与 Orca 的连接。": "Click “Check again” to test the connection to Orca.",
    "操作失败，请检查后重试。": "The action failed. Check and try again.",
    "操作已完成，但未能确认最新状态，请重新打开面板。":
      "The action finished, but the latest status could not be confirmed. Reopen the panel.",
    "操作失败，请确认插件仍在运行后重试。": "The action failed. Make sure the plugin is running and try again.",
    "已允许本机当前用户进程控制。": "Control by this user’s local processes is allowed.",
    "本机控制已关闭。": "Local control is off.",
    "已检测到控制工具，可以开启本机控制。": "The control tool was found. You can turn on local control.",
    "本机连接正常，请在新终端运行 orca-notify status 确认 PATH 已生效。":
      "The local connection works. Run orca-notify status in a new terminal to confirm that PATH is set.",
    "尚未连接，请重新检测或重启 Orca。": "Not connected yet. Check again or restart Orca.",
    "已取消静音。": "Unmuted.",
    "已复制：{0}": "Copied: {0}",
    "无法直接写入剪贴板，已选中命令，请按 Ctrl+C 复制。":
      "Could not write to the clipboard. The command is selected, press Ctrl+C to copy.",

    // ---- 消息首页 ----
    "消息预览": "Message preview",
    "模拟 · 当前草稿": "Simulated · Current draft",
    "草稿通知示例": "Draft notification example",
    "模拟条件": "Simulation",
    "示例事件": "Example event",
    "模拟无标题": "Without a title",
    "模拟回复": "Simulated reply",
    "待确认（导出任务审查）": "Needs confirmation (export task review)",
    "已完成": "Done",
    "普通回复": "Plain reply",
    "未取得回复": "No reply available",
    "含敏感信息": "Contains sensitive data",
    "选择“正常结束”，并在“回复与字段”开启读取和显示后可用。":
      "Available for “Completed” when reading and showing are both on in “Reply and fields”.",
    "不含回复": "No reply",
    "无标题": "No title",
    "消息设置": "Message settings",
    "回复与字段": "Reply and fields",
    "通知样式": "Notification style",
    "示例生成失败，请重试。": "Could not build the example. Try again.",
    "无法生成示例，请检查模板。": "Could not build the example. Check the template.",

    // ---- 回复与字段 ----
    "回复与字段帮助": "Reply and fields help",
    "这些设置对所有会话生效。读取默认关闭，“读取本轮回复”和“显示回复与待处理内容”都开启后才会读取。":
      "These settings apply to all sessions. Reading is off by default and happens only when both “Read this turn’s reply” and “Show replies and pending items” are on.",
    "插件用本机 Orca CLI 列出工作区会话，其中含其他窗格的末条消息，再核对目标会话的最后一条助手回复。":
      "The plugin uses the local Orca CLI to list the workspace’s sessions, which includes the last message of other panes, then checks the last assistant reply of the target session.",
    "“需要处理”通知会读取原生 Chat 和 Bot 最近的条目，查找待回答的问题或授权标题。无法确认属于本轮时，只发送状态。":
      "“Needs attention” notifications read recent entries of native Chats and Bots to find a pending question or approval title. If it cannot be tied to this turn, only the status is sent.",
    "内置样式按所选字段显示，自定义样式由模板决定。":
      "Built-in styles show the selected fields. In a custom style, the template decides.",
    "读取本轮回复": "Read this turn’s reply",
    "开启后，回复片段、问题和授权标题会发给已配置的服务，过滤可能遗漏敏感信息。":
      "When on, reply excerpts, questions and approval titles are sent to your service. Filtering may miss sensitive data.",
    "显示回复与待处理内容": "Show replies and pending items",
    "提取方式": "Extraction",
    "本地规则提取": "Local rules",
    "原文摘录": "Excerpt",
    "最多字数（50–1000）": "Max characters (50–1000)",
    "优先展示待确认事项": "Show items to confirm first",
    "自动识别回复状态": "Detect the reply status",
    "内置样式字段": "Built-in style fields",
    "工作区": "Workspace",
    "会话短码": "Session code",
    "时长": "Duration",
    "时间": "Time",
    "时间标准": "Time zone",
    "北京时间（默认）": "Beijing time (default)",
    "电脑本地时间": "Computer local time",
    "北京时间": "Beijing time",
    "保存回复与字段": "Save reply and fields",
    "已保存的消息内容设置已在别处更改。草稿仍保留，保存会覆盖该更改。":
      "The saved content settings were changed elsewhere. Your draft is kept, and saving it will overwrite that change.",
    "保存内容": "Save content",
    "用本地规则从回复中提取待确认事项和结论。": "Uses local rules to extract items to confirm and conclusions from the reply.",
    "按字数上限摘录回复原文，可能带出更多细节。": "Quotes the reply up to the character limit, which may reveal more detail.",
    "最多字数请填写 {0} 到 {1} 的整数。": "Enter a whole number of characters from {0} to {1}.",
    "“显示回复与待处理内容”已关闭，不会读取回复。": "“Show replies and pending items” is off, so replies are not read.",
    "未选择字段": "No fields selected",
    "已选 {0} / {1}": "{0} / {1} selected",
    "{0} · 最多 {1} 字": "{0} · up to {1} characters",
    "不读取回复": "Replies are not read",
    "字段由自定义模板决定": "fields set by the custom template",
    "字段：{0}": "Fields: {0}",
    "当前为自定义样式，字段由模板决定。{{time}} 始终为北京时间，{{localTime}} 为电脑本地时间。":
      "A custom style is in use, so the template decides the fields. {{time}} is always Beijing time and {{localTime}} is the computer’s local time.",
    "已放弃未保存的内容设置修改。": "Unsaved content changes discarded.",
    "内容设置已保存，之后会读取本轮回复。": "Content settings saved. This turn’s reply will be read from now on.",
    "内容设置已保存，不会读取回复。": "Content settings saved. Replies will not be read.",
    "内容设置未保存，请检查后重试。": "The content settings were not saved. Check them and try again.",
    "内容设置未能确认生效，请检查后重试。": "Could not confirm that the content settings took effect. Check them and try again.",
    "内容设置未能确认保存，请检查后重试。": "Could not confirm that the content settings were saved. Check them and try again.",

    // ---- 通知样式 ----
    "通知样式帮助": "Notification style help",
    "本机别名": "Device alias",
    "每台设备分别填写，留空不显示。插件不会读取系统设备名。自定义模板可用":
      "Set it separately on each device, or leave it empty to hide it. The plugin never reads the system device name. In a custom template,",
    "安排位置，此时不再自动添加。": "sets its position, and it is no longer added automatically.",
    "服务关键词": "Service keyword",
    "默认在正文末尾追加「· Notify」，留空不追加。服务校验关键词时，缺少它可能收不到通知。别名和关键词各限 24 字，仅支持文字、数字、空格、短横线和下划线。":
      "By default “· Notify” is added to the end of the body. Leave it empty to add nothing. If your service checks for a keyword, notifications without it may not arrive. The alias and keyword are limited to 24 characters each: letters, digits, spaces, hyphens and underscores.",
    "会话标题": "Session title",
    "优先使用 Orca 历史标题，缺失时依次使用任务标题、窗格或终端名、Agent 或工作区。关闭后不查询历史，也不发送任务标题、窗格名和主题。回复正文由“回复与字段”控制，其中仍可能提到标题。":
      "Uses the Orca history title first, then the task title, pane or terminal name, Agent or workspace. When off, history is not queried and task titles, pane names and topics are not sent. Reply text is controlled by “Reply and fields” and may still mention a title.",
    "样式预设": "Style preset",
    "状态/待办优先（默认）": "Status and to-dos first (default)",
    "状态/待办优先": "Status and to-dos first",
    "会话优先": "Session first",
    "极简两行": "Compact, two lines",
    "字段明细": "Field list",
    "自定义": "Custom",
    "先看状态和待确认事项，再看是哪个会话。": "Shows the status and items to confirm first, then which session it is.",
    "先看是哪个会话，再看结果。": "Shows which session it is first, then the result.",
    "只留两行，适合手机横幅。": "Keeps only two lines, for phone banners.",
    "逐项列出“回复与字段”中开启的字段。": "Lists each field that is on in “Reply and fields”.",
    "自行编写标题和正文。": "Write your own title and body.",
    "标题模板": "Title template",
    "正文模板": "Body template",
    "支持文字和变量，不支持脚本或链接。": "Text and variables are supported. Scripts and links are not.",
    "样式变量": "Style variables",
    "状态": "Status",
    "状态图标": "Status icon",
    "详情": "Details",
    "电脑本地时间，含 UTC 偏移": "Computer local time with UTC offset",
    "事件": "Event",
    "类型": "Type",
    "颜色": "Color",
    "回复内容": "Reply text",
    "回复摘要": "Reply summary",
    "待确认事项": "Items to confirm",
    "结论": "Conclusion",
    "主题": "Topic",
    "回复状态": "Reply status",
    "回复相关变量需在“回复与字段”中开启读取和显示。":
      "Reply variables need reading and showing turned on in “Reply and fields”. ",
    "还受“显示会话标题”控制。": "also depends on “Show session title”. ",
    "始终为北京时间，“时间标准”只影响内置样式。": "is always Beijing time. “Time zone” only affects built-in styles.",
    "复制为自定义": "Copy to custom",
    "还原默认": "Restore default",
    "已有自定义内容，要用当前预设覆盖吗？": "There is already custom content. Overwrite it with the current preset?",
    "本机别名（可选）": "Device alias (optional)",
    "例如 家里台式机、公司笔记本": "For example Home desktop, Work laptop",
    "别名位置": "Alias position",
    "标题开头（默认）": "Start of the title (default)",
    "正文末尾，服务关键词之前": "End of the body, before the service keyword",
    "模板已使用": "The template uses",
    "，别名位置由模板决定。": ", so the template sets the alias position.",
    "留空不追加": "Leave empty to add nothing",
    "有关键词校验时请保留。请勿填写密钥。": "Keep it if your service checks keywords. Do not enter secrets.",
    "显示会话标题": "Show session title",
    "标题可能包含首条消息的片段。": "Titles may contain part of the first message.",
    "保存通知样式": "Save notification style",
    "已保存的样式已在别处更改。草稿仍保留，保存会覆盖该更改。":
      "The saved style was changed elsewhere. Your draft is kept, and saving it will overwrite that change.",
    "保存样式": "Save style",
    "本机别名「{0}」": "device alias “{0}”",
    "未设别名": "no alias",
    "标题": "Title",
    "正文": "Body",
    "{0}最多 {1} 字。": "{0}: at most {1} characters.",
    "{0}中有无法识别的变量，请对照样式变量列表。": "{0}: contains an unknown variable. Check the style variable list.",
    "{0}中不能包含脚本或链接。": "{0}: scripts and links are not allowed.",
    "{0}限 {1} 字，仅支持文字、数字、空格、短横线和下划线。":
      "{0} is limited to {1} characters: letters, digits, spaces, hyphens and underscores.",
    "请填写{0}模板。": "{0}: enter a template.",
    "自定义草稿有误，{0}": "The custom draft has an error. {0}",
    "已复制基础模板，请预览并按需调整字段。保存后生效。":
      "Base template copied. Preview it and adjust the fields as needed. It applies after you save.",
    "已还原为状态/待办优先，保存后生效。本机别名、服务关键词和自定义内容仍保留。":
      "Restored to “Status and to-dos first”. It applies after you save. The device alias, service keyword and custom content are kept.",
    "已还原为状态/待办优先。": "Restored to “Status and to-dos first”.",
    "已放弃未保存的样式修改。": "Unsaved style changes discarded.",
    "样式已保存。": "Style saved.",
    "样式未保存，请检查后重试。": "The style was not saved. Check it and try again.",
    "样式未能确认生效，请检查后重试。": "Could not confirm that the style took effect. Check it and try again.",
    "样式未能确认保存，请检查后重试。": "Could not confirm that the style was saved. Check it and try again.",
    // 复制内置样式为自定义时使用，不改动已有模板。
    "｜": " | ",
    "会话：": "Session: ",
    "Agent：": "Agent: ",
    "北京时间 {{time}}": "Beijing time {{time}}",
    "电脑本地时间 {{localTime}}": "Computer local time {{localTime}}",

    // ---- 服务 ----
    "消息服务帮助": "Message service help",
    "通知只发送到这里填写的服务。地址和请求头保存后不再显示，只显示主机名。":
      "Notifications go only to the service entered here. The address and headers are not shown again after saving, only the host name.",
    "更换地址或格式时，已保存的请求头不会沿用，需要认证时请重新填写。每次保存都会关闭总开关，核对后请手动开启。":
      "If you change the address or format, the saved headers are not reused. Enter them again if authentication is needed. Every save turns notifications off, so check the settings and turn them on again.",
    "Apprise 路由标签决定服务端把通知转给哪些渠道，需与服务端配置的标签一致。逗号分隔表示匹配任一标签，空格分隔表示同时匹配。":
      "Apprise routing tags decide which channels the server forwards to, and must match the tags set on the server. Commas match any tag, spaces match all tags.",
    "请求体预览使用当前草稿和“消息”页的模拟条件离线生成，不含地址和请求头，不发送也不保存。":
      "The request body preview is built offline from the current draft and the simulation on the “Message” page. It contains no address or headers, and is neither sent nor saved.",
    "测试通知会真正联网，只使用已保存的服务、样式和内容设置，总开关关闭或静音时也会发送。内容均为模拟数据，不读取会话。每次只发送一条，不重试，也不改变任何设置。":
      "The test notification really uses the network, with only the saved service, style and content settings. It is sent even when notifications are off or muted. All content is simulated and no session is read. It sends one message, never retries and changes no settings.",
    "请求体格式": "Request body format",
    "飞书卡片": "Feishu card",
    "自定义 JSON": "Custom JSON",
    "Apprise 路由标签（可选）": "Apprise routing tags (optional)",
    "留空不发送标签": "Leave empty to send no tag",
    "只转给服务端带此标签的渠道。留空时不发送 tag，由服务端决定转给谁，接收渠道可能改变。":
      "Forwards only to server channels with this tag. If empty, no tag is sent and the server decides, so the receiving channels may change.",
    "服务 HTTPS 地址": "Service HTTPS address",
    "请求头 JSON": "Headers JSON",
    "JSON 模板": "JSON template",
    "模板会在面板中显示，请勿写入密钥。": "The template is shown in this panel. Do not put secrets in it.",
    "填入 Apprise 示例": "Insert Apprise example",
    "可用变量": "Available variables",
    "文字变量请放在引号内。不加引号的": "Put text variables inside quotes. Without quotes,",
    "输出数字。": "outputs a number.",
    "已保存的目标已在别处更改。草稿仍保留，保存前请重新填写地址和请求头。":
      "The saved target was changed elsewhere. Your draft is kept. Enter the address and headers again before saving.",
    "保存前请核对": "Check before saving",
    "“消息”页有未保存的修改，以上按已保存的设置列出。":
      "The “Message” page has unsaved changes. The list above uses the saved settings.",
    "调整标题": "Adjust title",
    "调整回复": "Adjust reply",
    "调整策略": "Adjust policy",
    "保存后总开关会关闭，核对后请手动开启。": "Saving turns notifications off. Check the settings, then turn them on again.",
    "保存目标": "Save target",
    "清除": "Clear",
    "确定清除已保存的地址和请求头？通知将关闭，未保存的目标修改也会丢弃。":
      "Clear the saved address and headers? Notifications will turn off and unsaved target changes will be lost.",
    "确认清除": "Clear target",
    "已保存：{0}": "Saved: {0}",
    "留空沿用已保存的地址": "Leave empty to keep the saved address",
    "无需认证可留空。": "Leave empty if no authentication is needed.",
    "更换地址后需重新填写，留空即无认证。": "Enter them again for the new address. Empty means no authentication.",
    "留空沿用已保存的请求头，填 {} 可删除。": "Leave empty to keep the saved headers, or enter {} to remove them.",
    "地址格式无效，请填写完整的 HTTPS 地址。": "Invalid address. Enter a complete HTTPS address.",
    "只支持 HTTPS 地址。": "Only HTTPS addresses are supported.",
    "地址中不能包含用户名或密码，请改用请求头。": "The address cannot contain a user name or password. Use headers instead.",
    "请使用规范 HTTPS 地址，域名小写，省略默认端口，不含片段。":
      "Use a normalized HTTPS address: lowercase domain, no default port and no fragment.",
    "路由标签限 {0} 字，仅支持文字、数字、空格、逗号、点、短横线和下划线。":
      "Routing tags are limited to {0} characters: letters, digits, spaces, commas, dots, hyphens and underscores.",
    "请填写目标地址。": "Enter the target address.",
    "请填写 JSON 模板。": "Enter a JSON template.",
    "已放弃未保存的修改。": "Unsaved changes discarded.",
    "目标未能确认保存，请检查地址、请求头和模板后重试。":
      "Could not confirm that the target was saved. Check the address, headers and template, then try again.",
    "目标未能确认生效，请检查后重试。": "Could not confirm that the target took effect. Check it and try again.",
    "目标已保存，总开关已关闭。请核对后手动开启。":
      "Target saved and notifications turned off. Check the settings, then turn them on again.",
    "目标已保存，总开关已关闭。接下来可以发送测试通知。":
      "Target saved and notifications turned off. You can now send a test notification.",
    "目标未能确认清除，请重试。": "Could not confirm that the target was cleared. Try again.",
    "目标仍存在，请重试清除。": "The target still exists. Try clearing it again.",
    "目标已清除，通知已关闭。": "Target cleared and notifications turned off.",

    // ---- 服务预设 ----
    "企业微信": "WeCom",
    "企业微信群机器人": "WeCom group bot",
    "编号": "ID",
    "令牌": "TOKEN",
    "地址格式：{0}。只发送标题和正文，{1}，超出部分从末尾截断。":
      "Address format: {0}. Sends only the title and body, {1}. Anything longer is cut off at the end.",
    "最多 2000 字符，不会提及任何人": "up to 2000 characters, and never mentions anyone",
    "以纯文本发送，转义后最多 4000 字符，不会触发提及":
      "as plain text of up to 4000 characters after escaping, and never triggers mentions",
    "以 text 消息发送，最多 2048 字节（约 680 个汉字），不会提及成员":
      "as a text message of up to 2048 bytes (about 680 Chinese characters), and never mentions members",
    "此服务无需请求头，请留空。Content-Type 会自动设置。":
      "This service needs no headers, so leave this empty. Content-Type is set automatically.",

    // ---- 保存服务失败的说明 ----
    "不支持所选的请求体格式，请重新选择。": "The selected body format is not supported. Choose another one.",
    "地址无效。请使用规范的 HTTPS 地址，不含空格、片段、用户名或密码。":
      "Invalid address. Use a normalized HTTPS address without spaces, a fragment, a user name or a password.",
    "地址不是 Discord Webhook。格式为 {0}，末尾不加 /slack 或 /github。":
      "This is not a Discord Webhook address. The format is {0}, without /slack or /github at the end.",
    "地址不是 Slack Incoming Webhook。格式为 {0}，不支持工作流 Webhook。":
      "This is not a Slack Incoming Webhook address. The format is {0}. Workflow webhooks are not supported.",
    "地址不是企业微信群机器人。格式为 {0}，key 不能为空。":
      "This is not a WeCom group bot address. The format is {0}, and the key cannot be empty.",
    "请求头须为 JSON 对象，且值均为字符串。": "Headers must be a JSON object whose values are all strings.",
    "请求头过长，最多 8192 字节。": "The headers are too long. The maximum is 8192 bytes.",
    "请求头名称无效，只能使用英文字母、数字和短横线等符号。":
      "Invalid header name. Use only English letters, digits and symbols such as hyphens.",
    "请求头包含不能自行设置的名称，如 Host、Content-Type、Content-Length 或 Proxy- 开头的名称。":
      "The headers include a name you cannot set, such as Host, Content-Type, Content-Length or one starting with Proxy-.",
    "请求头的值只能使用英文、数字和半角符号，不能换行。":
      "Header values can use only English letters, digits and ASCII symbols, without line breaks.",
    "请求头名称重复，不区分大小写。": "A header name is repeated. Case is ignored.",
    "模板不是有效的 JSON，请检查引号、逗号和括号。":
      "The template is not valid JSON. Check the quotes, commas and brackets.",
    "模板最外层必须是 JSON 对象，即以 { 开头、以 } 结尾。":
      "The template must be a JSON object that starts with { and ends with }.",
    "模板过长，最多 16 KiB。": "The template is too long. The maximum is 16 KiB.",
    "模板嵌套过深，最多 16 层。": "The template is nested too deeply. The maximum is 16 levels.",
    "模板使用了禁止的键名，如 constructor 或 prototype。":
      "The template uses a key that is not allowed, such as constructor or prototype.",
    "模板中的数字超出范围。": "A number in the template is out of range.",
    "模板变量格式有误，请写成 {{title}}，括号内不留空格。":
      "Malformed template variable. Write it as {{title}}, with no spaces inside the braces.",
    "模板中有未知变量，请对照“可用变量”列表。":
      "The template contains an unknown variable. Check the “Available variables” list.",
    "模板变量的位置有误。变量须放在引号内，或单独作为一个值。":
      "A template variable is in the wrong place. Put it inside quotes or use it alone as a value.",
    "模板的键名中不能使用变量。": "Template keys cannot contain variables.",
    "生成的请求体超过 28 KiB，请精简模板或减少重复变量。":
      "The request body exceeds 28 KiB. Shorten the template or repeat fewer variables.",
    "设置已在别处更改，请核对后重新保存。": "Settings were changed elsewhere. Check them and save again.",
    "设置正在更新，请稍后重试。": "Settings are being updated. Try again shortly.",
    "本机存储写入失败，目标未能确认保存。请核对已保存的服务后重试。":
      "Writing to local storage failed, so the target may not be saved. Check the saved service and try again.",
    "插件已停止，请重新启用后再保存。": "The plugin has stopped. Turn it on again before saving.",

    // ---- 自动重试 ----
    "暂时失败时自动重试一次": "Retry once after a temporary failure",
    "仅当接收端会按": "Turn this on only if the receiver uses the",
    "请求头去重时才能开启，否则可能收到重复通知。确定接收端支持？":
      "header to drop duplicates. Otherwise you may get duplicate notifications. Does your receiver support it?",
    "接收端支持，开启": "Supported, turn on",
    "请先保存消息服务。": "Save the message service first.",
    "当前服务不支持幂等键，不能自动重试。": "This service does not support idempotency keys, so automatic retry is unavailable.",
    "服务有未保存的修改，请先保存或放弃。": "The service has unsaved changes. Save or discard them first.",
    "默认关闭。仅在超时、连接中断或 HTTP 408、502、503、504 时，约 5 秒后重试一次，两次使用同一个幂等键。更换服务后自动关闭。":
      "Off by default. Retries once after about 5 seconds, only on a timeout, a dropped connection or HTTP 408, 502, 503 or 504. Both requests use the same idempotency key. It turns off when you change the service.",
    "自动重试设置未能确认保存，请检查开关后重试。":
      "Could not confirm that the automatic retry setting was saved. Check the switch and try again.",
    "已开启自动重试。": "Automatic retry is on.",
    "已关闭自动重试。": "Automatic retry is off.",

    // ---- 外发核对 ----
    "回复中的主题": "Topic from the reply",
    "开启通知后，以下内容会发送到 {0}。": "Once notifications are on, the following is sent to {0}.",
    "字段：{0}。": "Fields: {0}.",
    "仅模板中的固定文字": "only the fixed text in the template",
    "会话标题：不发送。": "Session title: not sent.",
    "会话标题：发送，历史标题可能含首条消息的片段。":
      "Session title: sent. History titles may contain part of the first message.",
    "会话标题：不发送，以 Agent 或工作区名代替。": "Session title: not sent. The Agent or workspace name is used instead.",
    "回复：不读取。": "Reply: not read.",
    "回复：{0}，最多 {1} 字，可能含待回答的问题和授权标题，过滤可能遗漏敏感信息。":
      "Reply: {0}, up to {1} characters. It may contain pending questions and approval titles, and filtering may miss sensitive data.",
    "回复：会在本机读取，当前模板不发送正文。": "Reply: read locally. The current template does not send its text.",
    "路由标签：发送，由服务端据此选择渠道。": "Routing tag: sent. The server uses it to choose channels.",
    "路由标签：不发送，由服务端决定渠道，可能改变路由。":
      "Routing tag: not sent. The server decides the channels, so routing may change.",
    "固定文字：{0}会原样发送。": "Fixed text sent as is: {0}.",
    "JSON 模板中的固定内容": "fixed content in the JSON template",
    "自定义样式中的文字": "text in the custom style",
    "Orca Bot 归属：仅在本机查询，结果不外发。": "Orca Bot ownership: queried locally only. The result is not sent out.",
    "Orca Bot 归属：未开启静音，不查询。": "Orca Bot ownership: no mute is on, so it is not queried.",

    // ---- 预览与测试 ----
    "请求体预览": "Request body preview",
    "预览事件": "Preview event",
    "预览": "Preview",
    "预览内容": "Preview content",
    "正在生成…": "Building…",
    "预览已生成。": "Preview ready.",
    "无法生成预览，请检查模板。": "Could not build the preview. Check the template.",
    "预览失败，请重试。": "The preview failed. Try again.",
    "测试通知": "Test notification",
    "模拟 · 会联网": "Simulated · Uses network",
    "发送测试通知": "Send test notification",
    "请先保存消息服务，再发送测试。": "Save the message service before sending a test.",
    "当前插件版本不支持发送测试，请更新 Notify Bridge。":
      "This plugin version cannot send tests. Update Notify Bridge.",
    "服务有未保存的修改，请先保存或放弃，再发送测试。":
      "The service has unsaved changes. Save or discard them before sending a test.",
    "点击后立即联网，向 {0} 发送一条模拟通知。总开关关闭或静音时也会发送。":
      "Connects right away and sends one simulated notification to {0}, even when notifications are off or muted.",
    "“消息”页有未保存的修改，测试仍使用已保存的设置。":
      "The “Message” page has unsaved changes. The test still uses the saved settings. ",
    "模板没有使用标题、正文等文字变量，消息中可能看不到“模拟测试”标记。":
      "The template uses no text variables such as the title or body, so the “Simulated test” mark may not appear in the message.",
    "正在向 {0} 发送…": "Sending to {0}…",
    "{0} 已接收请求，但不代表手机已收到，请在手机上确认。":
      "{0} accepted the request. That does not mean your phone received it, so check your phone.",
    "测试未能完成，请稍后重试。": "The test could not be completed. Try again shortly.",
    "未能确认测试结果，请先查看手机，再决定是否重试。":
      "Could not confirm the test result. Check your phone before retrying.",
  };

  const DICTIONARIES = { en: EN };
  let language = DEFAULT;

  const lookup = (key) => {
    const words = DICTIONARIES[language];
    return words && Object.hasOwn(words, key) ? words[key] : key;
  };
  const fill = (template, args) => template.replace(/\{(\d)\}/g, (_, index) => {
    const value = args[index];
    return typeof value === "object" && value ? t(value) : String(value);
  });
  // 模板字面量 `a${x}b` 的键为 "a{0}b"。
  const keyOf = (parts) => parts.reduce((text, part, index) => `${text}{${index - 1}}${part}`);

  /** 可稍后翻译的文字：msg`…${值}…` 或 msg("固定文字")。值也可以是另一个 msg。 */
  function msg(source, ...args) {
    return { key: typeof source === "string" ? source : keyOf(source), args };
  }

  /** 按当前语言取文字，可传入字符串、msg 的结果，或用作模板标签。 */
  function t(source, ...args) {
    if (typeof source === "string") return fill(lookup(source), args);
    if (Array.isArray(source)) return fill(lookup(keyOf(source)), args);
    // raw 为 worker 已经翻译好的文字，原样显示。
    return typeof source.raw === "string" ? source.raw : fill(lookup(source.key), source.args);
  }

  // ---- 静态文字 ----
  // 只记录并改写文字节点和属性，不增删元素，因此不影响焦点、选择和输入框中的草稿。
  // 被脚本用 textContent 覆盖过的节点已脱离页面，改写它们没有影响。

  const CHINESE = /[\p{Script=Han}\u3000-\u303f\uff00-\uffef]/u;
  const ATTRIBUTES = ["aria-label", "placeholder", "title"];
  const texts = [];
  const attributes = [];

  function collect() {
    const walker = document.createTreeWalker(document.documentElement, 5); // SHOW_ELEMENT | SHOW_TEXT
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      if (node.nodeType === 3) {
        if (!CHINESE.test(node.data)) continue;
        const [, before, source, after] = /^(\s*)([^]*?)(\s*)$/.exec(node.data);
        texts.push([node, before, source, after, node.parentElement?.getAttribute("data-i18n") ?? source]);
      } else {
        for (const name of ATTRIBUTES) {
          const value = node.getAttribute(name);
          if (value && CHINESE.test(value)) attributes.push([node, name, value]);
        }
      }
    }
  }

  /** 切换语言并改写静态文字。脚本生成的文字由 panel.js 重新渲染。 */
  function set(next) {
    language = Object.hasOwn(DICTIONARIES, next) ? next : DEFAULT;
    document.documentElement.lang = language;
    for (const [node, before, source, after, key] of texts) {
      node.data = before + (language === DEFAULT ? source : lookup(key)) + after;
    }
    for (const [node, name, key] of attributes) node.setAttribute(name, lookup(key));
  }

  collect();
  window.NotifyI18n = {
    t, msg, set,
    languages: [DEFAULT, ...Object.keys(DICTIONARIES)],
    language: () => language,
    /** Orca 界面语言（BCP 47）对应的插件语言，规则与 src/i18n.mjs 一致。 */
    fromLocale: (value) => (
      typeof value === "string" && CHINESE_LOCALE.test(value.trim()) ? DEFAULT : FALLBACK),
    /** 日期格式用的区域。中文界面沿用浏览器设置。 */
    locale: () => (language === DEFAULT ? undefined : language),
    /** 连接两句话时的间隔，中文不留空格。 */
    gap: () => (language === DEFAULT ? "" : " "),
    dictionaries: DICTIONARIES,
  };
})();
