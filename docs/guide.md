# Notify Bridge Guide

**English** · [简体中文](guide.zh-CN.md) · [Back to home](../README.md)

Start with the [home page](../README.md#install) to install the plugin and set it up. This guide covers each setting and its limits.

- [Install from GitHub](#install-from-github)
- [The sidebar and saving](#the-sidebar-and-saving)
- [Language](#language)
- [Send policies](#send-policies)
- [Quiet hours and filters](#quiet-hours-and-filters)
- [Message services](#message-services)
- [Notification styles](#notification-styles)
- [Message content](#message-content)
- [Orca Bot notifications](#orca-bot-notifications)
- [Resend and automatic retry](#resend-and-automatic-retry)
- [Export and import preferences](#export-and-import-preferences)
- [Phone quick commands](#phone-quick-commands)
- [Privacy details](#privacy-details)
- [Known limits](#known-limits)

## Install from GitHub

Try the Orca plugin directory first. Open [Notify Bridge for Orca by Lazarus-glhf](https://orca.dev/plugins/Lazarus-glhf/orca-notify-bridge), review the permissions and install it in Orca. If it is not listed yet, install from GitHub with the Orca CLI as described here. A [manual ZIP install](../README.md#install) is the third option.

The [source repository](https://github.com/Lazarus-glhf/orca-notify-bridge) is public, so you do not need to sign in to GitHub. Keep Orca running. This command uses Orca's own CLI, not the optional `orca-notify` tool. It installs the current `main` branch, which may differ from the 0.14.1 release. To install exactly 0.14.1, use the ZIP on the [release page](https://github.com/Lazarus-glhf/orca-notify-bridge/releases/tag/v0.14.1).

```powershell
orca plugin install Lazarus-glhf/orca-notify-bridge@main
```

The first install returns `approval_required`. Check the publisher, repository and permissions, then run the full command that Orca gives you with `--approve`. You can also install from a Git URL in Settings → Plugins. Enter `https://github.com/Lazarus-glhf/orca-notify-bridge.git` and choose `main`.

Keep only one copy enabled. Turn off any other copy first to avoid duplicate notifications. A copy loaded from a local folder keeps separate settings, so check your setup after switching.

## The sidebar and saving

The title, current status and main switch stay at the top. Settings are grouped into four pages.

| Page | Contents |
| --- | --- |
| Overview | Setup guide, send conditions, notification types, example, latest result, resend, preferences and language |
| Rules | Notification types, send policy, quiet hours and filters, Orca Bot and quick commands |
| Message | Draft preview, reply and fields, notification style |
| Service | Address, headers, outgoing data review, request preview, test and automatic retry |

The main switch, notification types, Orca Bot mutes, local control and language save instantly. Automatic retry also saves instantly, after you confirm that your receiver supports it. The send policy, quiet hours and filters, reply and fields, notification style and message service each have their own save button.

Drafts are kept when you change pages, and a dot marks a tab with unsaved changes. Save before you close the sidebar, because unsaved input may be lost. The Overview example uses saved settings, and the Message preview uses the current draft. Both are simulated and built offline.

Press Esc, use the back button or click the current tab again to leave a subpage. If a confirmation or help section is open, Esc closes that first. When a tab has focus, the arrow keys, Home and End move between tabs.

### The setup guide

The guide appears on first use when no service is set up. It never sends a message, turns on notifications or changes a policy by itself.

| Step | What completes it |
| --- | --- |
| 1. Save the message service | You click **Save target**. This turns the main switch off. |
| 2. Test that messages arrive | You find the test message on your receiver and click **Received, continue**, or click **Skip the test**. |
| 3. Check and turn on notifications | You click **Turn on notifications** and the current settings allow sending. |
| 4. Receive the first real notification | You find a real notification on your receiver and click **I received it**. |

- **Existing users** If a service is already saved when you upgrade, the guide stays closed. Click **Setup guide** at the bottom of the Overview page to open it. It uses your saved service and changes no settings.
- **Confirming delivery** A successful response from the service does not complete a step. If nothing arrived, click **Not received** to see what to check. **I received it** appears only after the plugin has tried to send a real notification to the current service. If you restart Orca before confirming, wait for another one.
- **Skipping** **Skip the test** applies only while the panel stays loaded and does not count as a confirmation. **Skip the guide for now** closes the guide. When you reopen it, your progress is kept. If you reopen a completed guide, it starts over.
- **Saving the service again** Every save turns the main switch off and resets the test confirmation, so test again and turn notifications back on.
- **What is stored** Only the guide status and whether you confirmed a test. No service address or notification content is included.

## Language

The setting is at the bottom of the Overview page and saves instantly.

| Option | Result |
| --- | --- |
| Follow Orca (default) | Simplified Chinese when Orca uses Simplified or Traditional Chinese, and English for every other language |
| 简体中文 | Always Simplified Chinese |
| English | Always English |

Orca provides its language only when the sidebar panel loads, so **Follow Orca** works like this.

- **Before the first sync** The plugin uses English, including in notifications. If you upgraded and have never chosen a language, open the sidebar once to sync.
- **After a sync** The plugin remembers the last result, Chinese or English, and keeps using it when the sidebar is closed or Orca restarts.
- **After you change the Orca language** Reload the panel by closing and reopening Notify Bridge. Until then, the previous language stays in use.

A language you choose yourself always takes priority and is kept after a restart. Switch back to **Follow Orca** at any time.

The setting applies to the panel, status bar, built-in notification text and quick command results. Session titles, replies and custom templates stay as written. Changing the language does not cancel pending notifications.

## Send policies

Each idle policy remembers its own time. The default is 3 minutes, and you can enter a whole number from 1 to 120.

| Policy | When it sends |
| --- | --- |
| Send when Orca is idle (default) | Orca has had no activity, or another app has been in front, for the set time. Activity in other apps does not reset the timer. |
| Send when the computer is idle | The current login session has had no input for the set time. Activity in any app resets the timer. |
| Always send | Enabled notification types are sent right away, with no idle check. |
| Never send | Sending stops and other settings are kept. Skipped notifications are not sent later. |

Both idle policies share the **Send later, once idle long enough** switch, which is on by default. Suppose the time is 3 minutes and a task completes 1 minute after you leave Orca.

- **On** The plugin waits about 2 more minutes. It cancels if you return or the reminder goes out of date.
- **Off** The notification is skipped and is not sent later.

If the idle time has already been reached when the task ends, both settings send after the next valid sample. A pending "Needs attention" reminder is canceled when the task resumes. Changing settings, turning notifications off or restarting the plugin clears pending notifications.

The plugin tracks only tasks that it has seen start working since notifications were turned on. A continuous wait sends one reminder. If the task resumes and waits again, it can send another.

### Idle detection

| Environment | Orca idle | Computer idle | Tools used |
| --- | --- | --- | --- |
| Windows | Yes | Yes | Built-in Windows PowerShell 5.1 |
| macOS | Yes | Yes | Built-in `/usr/sbin/ioreg`, plus `/usr/bin/lsappinfo` for Orca idle |
| Linux, GNOME X11 | Yes | Yes | `gdbus` or else `xprintidle`, plus `xprop` for Orca idle |
| Linux, other X11 desktops | Yes | Yes | `xprintidle`, plus `xprop` for Orca idle |
| Linux, GNOME Wayland | No | Yes | `gdbus` |
| Linux, other Wayland | No | No | None |

On Linux, the plugin uses only tools already in `/usr/bin`. It never installs software or asks for elevated rights. X11 must be a local session, and Orca idle also needs a confirmed Orca install location. If detection is unavailable, the sidebar explains why and nothing is sent. **Always send** needs no detection.

When a target is saved and notifications are on, Windows uses one hidden PowerShell process to read the time of the last input. macOS and Linux run the tools above about once a second. Detection does not read keystrokes, pointer positions or window titles. Very short window switches may be missed. At startup, the time away from Orca is estimated from system idle time.

If monitoring is unavailable, a notification waits at most the set time plus 30 seconds when late sending is on, or 30 seconds when it is off. Monitoring stops when you choose **Always send** or **Never send**, set a temporary mute, turn notifications off or disable the plugin.

## Quiet hours and filters

Open **Rules → Quiet hours and filters**, make your changes and click **Save rules**. Everything is off by default. These rules only reduce notifications, and a notification must pass all of them. Manual tests are not affected.

- **Rule preset** Choose no extra limit, "Needs attention" only, or "Failed" and "Needs attention" only. A preset narrows the types that are already on.
- **Scheduled quiet hours** Times use the computer's local time, include the start and exclude the end. Overnight periods belong to the day they start. For Friday 22:00 to 08:00 the next day, select only Friday. Notifications that occur or become ready during quiet hours are skipped for good. **This includes "Needs attention", so a task may keep waiting for you.**
- **Workspace filter** Notify only for the listed workspaces, or exclude them. Enter one full name or ID per line, case-sensitive, or choose from Orca. Workspaces with the same name all match. Update the rule after renaming.
- **Agent filter** Matches the name Orca reports, such as `claude` or `codex`, ignoring case.

Each list holds up to 50 entries. Names are looked up in Orca and may be missing after a session closes. In that case, "Only notify" sends nothing and "Do not notify" sends as usual. Workspace IDs avoid this problem. If saved rules cannot be read, sending pauses until you save them again.

## Message services

When you set up or change an address, the section above **Save target** lists the host, fields, session title, reply handling and routing tag. Review it before you save.

Saving, changing or clearing a target always turns the main switch off. If you change the address or format, enter the headers again. When you edit a template in the same format, leave the address and headers empty to keep the saved values. Entering headers replaces the whole set, and `{}` clears them.

| Format | Details |
| --- | --- |
| Apprise | Sends `title`, `body`, `type`, `format` and `tag`. `format` is always `markdown`. `tag` defaults to `mobile` and must match your server. If it is empty, the field is left out and the server chooses the channels. |
| Feishu card | For services that accept native Feishu `interactive` JSON. The plugin does not manage bots or sign requests. |
| Discord | Use `https://discord.com/api/webhooks/ID/TOKEN` without `/slack` or `/github` at the end. Up to 2,000 characters. |
| Slack | Use `https://hooks.slack.com/services/…`. Workflow webhooks are not supported. Sends plain text of up to 4,000 characters after escaping. |
| WeCom | Use `https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=…`. Sends a text message of up to 2,048 bytes, about 680 Chinese characters. |
| Custom JSON | Write your own request body. Use this for proxies and compatible services too. |

Discord, Slack and WeCom accept only official addresses and need no headers. They send only the title and body, never mention anyone, and cut long messages at the end.

If Apprise needs authentication, put the complete header in the headers JSON, for example `{"Authorization":"Basic <your existing encoded value>"}`.

Use a normalized HTTPS address with a lowercase domain, no default port, no user name or password and no fragment. The limit is 4,096 bytes. Headers JSON is limited to 8,192 bytes, with printable ASCII string values. `Content-Type` is always `application/json`. Requests time out after 35 seconds, and redirects are refused.

### Manual tests

**Send test notification** connects immediately and sends one simulated message to the saved host. It bypasses the main switch, temporary mute, quiet hours, filters and send policy. It uses the saved service, style and content settings. A test reads no session, does not appear under Latest, never retries and cannot be resent. Check the receiver for the result.

### Custom JSON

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

- Put text variables inside quotes. Line breaks and quotes are escaped for you. Without quotes, `{{duration}}` is a number of seconds, or `null` if it is missing.
- `{{time}}` is always Beijing time in `MM-DD HH:mm` format. `{{localTime}}` is the computer's local time with its UTC offset.
- Variables work only in values. The root must be an object. A template can be up to 16 KiB and 16 levels deep, with output up to 28 KiB. Scripts never run.
- Templates are visible in the sidebar and previews, so do not put secrets in them. If you leave out `{{body}}`, add any keyword that your service requires.

| Event | Default | event | type | color |
| --- | --- | --- | --- | --- |
| Needs attention | On | attention | warning | orange |
| Completed, needs your confirmation | On | completed | warning | orange |
| Completed, replied or no status in a built-in style | On | completed | info | blue |
| Completed, done or no status in a custom style | On | completed | success | green |
| Failed or interrupted | On | failure | failure | red |
| Canceled | Off | cancelled | warning | orange |
| Outcome unconfirmed | Off | neutral | info | blue |

### Service errors

Some services report an error inside an HTTP 2xx response. The plugin checks the return code for these official addresses and shows a service error when it is not zero.

- Feishu and Lark v2 custom bots at `/open-apis/bot/v2/hook/…` on `open.feishu.cn` and `open.larksuite.com`
- WeCom group bots

It reads at most 16 KiB for up to 5 seconds and uses only the integer return code. The service's own text is never shown or recorded. If the response is unclear, the notification counts as sent with a note that the result could not be confirmed. Other services are judged by HTTP status.

## Notification styles

Open **Message → Notification style** to choose "Status and to-dos first" (default), "Session first", "Compact, two lines", "Field list" or "Custom". You can copy a built-in style to a custom template and edit it.

### Session titles

**Show session title** is on by default. It uses the history title first, which may contain part of your first message. Without one, it tries the task title, pane or terminal name, agent or workspace. Titles are limited to 24 characters and are rejected if they contain paths, credentials or markup. When this is off, history titles are not queried. Reply text may still mention a title.

Workspace names show up to 40 characters. Names with paths, credentials, markup or unsupported characters are replaced with a generic label.

### Device alias and service keyword

Set a different **Device alias** on each computer to tell notifications apart. It appears at the start of the title by default, for example `【Home】⚠️ Needs attention | Order export · 7A3F`, and you can move it to the end of the body. The plugin never reads the system host name.

The service keyword is `Notify` by default and is added to the end of the body. Change it if your bot requires another keyword, or leave it empty to add nothing. Both values are limited to 24 characters and accept letters, digits, spaces, hyphens and underscores. Both are sent with notifications, so do not enter secrets.

If a custom template uses `{{device}}`, the template sets the alias position.

## Message content

Reading replies is off by default. It requires the Windows desktop app and an Orca CLI that supports `agent list` and `agent read`. In **Message → Reply and fields**, turn on both **Read this turn's reply** and **Show replies and pending items**, then click **Save content**. Nothing is read if either switch is off.

"Completed" reads the assistant reply. "Needs attention" reads a pending question or approval title. Reading happens only for enabled events that are ready to send.

- **Extraction** Local rules show items to confirm and conclusions. You can choose an excerpt instead. Neither option calls a model.
- **Length** The default limit is 300 characters, and you can set 50 to 1,000.
- **Fields** Workspace, agent, session code, duration and time can each be shown or hidden. Duration is hidden by default. These switches affect only built-in styles.
- **Time** Built-in styles use Beijing time by default and can use the computer's local time.

Custom styles and custom JSON can use these variables. Missing values are empty.

| Variable | Contents |
| --- | --- |
| `{{reply}}` | Cleaned reply excerpt, question or approval title |
| `{{summary}}` | Summary |
| `{{question}}` | Question to confirm or approval title |
| `{{conclusion}}` | Conclusion |
| `{{topic}}` | Topic, empty when session titles are off |
| `{{replyStatus}}` | Detected status, such as waiting for an answer or approval |

`{{status}}` and `{{event}}` keep the original task status and event type. For completed tasks, `{{type}}`, `{{color}}` and `{{icon}}` follow the detected reply status.

### How a reply is verified

The workspace, pane and session must have a unique match. Status, time, source and text must agree, and the latest entry must be an assistant message from the finished turn. If anything is uncertain, only the status is sent. The plugin does not search older replies or read the terminal screen.

- **Terminal sessions** The list update time must equal the event time. The listed text must match the full text, ignoring only whitespace.
- **Native Chats and Bots** Orca lists a preview of up to 200 UTF-16 units, which must exactly match one built from the full reply. If the list time differs, the plugin checks the time the main agent completed or queries the host's `agents.list`. The host's session ID, agent, status and time must match exactly.
- **Second check** If a preview was cut, times differ or host evidence was used, the plugin checks again after reading and drops the reply if anything changed. It rereads at most once when a log is written late.
- **Missing evidence** Host evidence is not used when the event has no session ID, workspace queries are unsupported, the list is incomplete or it reaches 50 entries.

Pending content is read only for native Chats and Bots. The plugin checks up to 20 recent entries and needs exactly one open question or approval, verified before and after reading. Approval titles are limited to Orca's fixed titles, `Allow TOOL?` and Chinese questions with no letters, digits or other symbols. Other titles written by an agent are not shown.

The whole read has a 5-second limit. Unsupported commands, text over 20,000 UTF-16 units, mismatches and timeouts all fall back to status only. These checks cannot cover every concurrent change.

### Sensitive data

The plugin checks the full text first and drops the whole reply or question if it finds credentials or similar data. Standalone UUIDs, and hexadecimal values of the right length after labels such as commit, SHA or MD5, are replaced with a hidden marker. Code blocks, links, mentions and paths are removed where possible, though file names may remain.

A pending question is hidden entirely if it seems to contain a command, argument, path, file name, link, code or tool input. The rules prefer to hide too much, but can still miss things. An action described in plain words is still shown.

Before you turn reading on, make sure reply excerpts, questions and approval titles may be sent to your service and every channel behind it. The plugin does not write this real content to storage, logs, panel messages or status snapshots. The latest failed notification stays in memory for a short time, as described in [Privacy details](#privacy-details).

## Orca Bot notifications

### Paired host item notifications

This opt-in feature connects to one local or remote Orca host that supports encrypted direct pairing, native notifications and item summaries. Pairing and subscriptions were verified with Orca Server 1.4.311. No server or push gateway changes are required.

1. Check your message service and recipients. **Desktop pairing can grant terminal access.** Only pair a trusted plugin and host. First network pairing may make Orca listen on your LAN. Review the bind address and firewall first for local-only use.
2. Run `orca pair` on the host. Paste the `orca://pair?code=…` link under **Rules → Orca Bot → Item notifications** and select **Pair and enable**. Use a direct desktop link. Mobile and Relay links are unsupported. Treat the link like a password and keep it out of bug reports.
3. Turn on notifications and wait for **Connected**. Enable Bot questions in Orca and unmute the workspace. For a first check, choose **Always send** and have the bot ask a new question. A manual test skips this connection.
4. **Forget pairing** disconnects and deletes the local credential. To revoke access on the host, remove that device in its paired devices list or identify it with `orca pair devices` and run `orca pair revoke <id>`.

Needs you follows the host's native item question notices, the Needs attention switch and the Bot question mute. Done follows item status and the Completed switch. A chat reply and an item completion can each alert. Muting core Bot replies keeps item completions enabled. Workspace filters match bot names, and Agent filters match the bot's agent. Session titles control item titles. In templates, `workspace` is the bot name and `session` is the item number with the optional title.

An encrypted WebSocket carries notifications and client events. The plugin reads the roster and item summaries on connection and refreshes affected items on changes, without periodic scans. Responses may contain questions, links and other sessions' events. The plugin does not forward those bodies or include pairing secrets in diagnostics, exported preferences or alerts. Pairing credentials stay in Orca secrets. Check recipients before re-enabling after a service change, as pairing is retained.

Initial connection skips historical alerts. Reconnect catches up within the host's retained history. Restarts, long outages and rapid transitions can lose intermediate states. Turning notifications off, muting temporarily or choosing Never send disconnects the feeds. Resuming skips the paused period.

### Bot chat mutes

Open **Rules → Orca Bot**. All three mutes are off by default, save instantly and apply to every Bot. Muting requires Windows.

| Setting | Muted | Still sent |
| --- | --- | --- |
| Mute normal core Bot replies | Core Bot completions | Core Bot failures, cancellations, unconfirmed outcomes and attention requests |
| Mute Worker endings | Worker completions, failures, cancellations and unconfirmed outcomes | Core Bot replies and all attention requests |
| Mute questions and approval requests | Questions and approvals from the core Bot and Workers | Core Bot and Worker endings |

The last column assumes that your global settings allow the notification. **If you mute questions and approvals, tasks may keep waiting for you, so we recommend leaving that switch off.** The two cannot be told apart reliably, so they are muted together.

- **Core Bot** Sessions in Bot Home with no parent, including Home Chat, Side Chat and sessions you open yourself.
- **Worker** Every session in a Bot's non-Home workspaces, including those you open yourself, and sessions in Bot Home dispatched by another session. In other workspaces, a session counts as a Worker if it has a single parent on the same host that belongs to a Bot.
- **Other sessions** Standalone Chats, terminals and unrelated orchestration notify as usual.

The plugin uses only the ownership fields that Orca returns. The workspace and pane must have a unique match, and the status time must equal the event time. Ownership cannot be confirmed when an older Orca lacks fields, a list is cut, a workspace ID appears on several hosts, parents form a loop, the query times out or the platform is not Windows. The notification is then sent as usual.

Each query takes at most 5 seconds. With queueing and one repeat, a notification can be delayed by up to 10 seconds. Muting questions and approvals can also delay the same reminders from standalone sessions. Repeated core Bot replies are not merged. Workers whose parent is recorded only by terminal handle are treated as the core Bot. A core session in Home that was given a task by another Bot session is treated as a Worker.

## Resend and automatic retry

**Manual resend** After a real notification fails, click **Resend…** on the Overview page and confirm. The original content goes to the same target.

- Only the latest failure is kept, for up to 5 minutes. Another failure does not extend that time.
- It expires early if you change settings or the service, mute notifications, restart the plugin or the task changes status.
- A resend skips idle detection. The main switch, notification types, mutes and filters still apply.
- The service may have received the first request, so a resend can cause a duplicate.

**Automatic retry** This is off by default and can be turned on from the Service page. First make sure your receiver removes duplicates by the `Idempotency-Key` header. The plugin cannot verify that for you.

- It retries once after about 5 seconds, only for temporary network errors such as a timeout or dropped connection, or HTTP 408, 502, 503 or 504.
- Both requests use the same random key, which replaces any header with that name. The switches, rules and idle state are checked again before the retry.
- It is unavailable for official Feishu, Lark, WeCom, Discord and Slack addresses, including through custom JSON.
- Changing or clearing the service turns it off.

## Export and import preferences

In **Overview → Export and import preferences**, copy the JSON. Paste it on another device, click **Preview changes**, review the result and confirm. This works offline.

| Included | Left out |
| --- | --- |
| Five notification types | Main switch, temporary mute, Orca Bot mutes and local control |
| Send policy, minutes and late sending | Quiet hours and filters |
| Built-in style preset and alias position | Custom style text, device alias, service keyword and session title switch |
| Extraction, length, detection, built-in fields and time zone | Both reply reading switches |
| | Service format, address, headers, routing tag, JSON template and automatic retry |

Importing replaces only the included settings and clears pending notifications. If the main switch is on, new settings apply immediately. If you use a custom style, the preset and alias position stay the same.

The import is refused if the main switch is on, your current settings send nothing and the import would resume sending. Turn the main switch off first. Unknown, missing, repeated or invalid fields cause the whole import to be rejected. A preview is valid for 10 minutes and must be repeated if settings change. If an import fails partway, the previous settings are restored.

## Phone quick commands

Local control is off by default and supports only Windows x64. Verify and install `orca-notify` 0.9.0 with the [control tool instructions](../cli/README.md), then set it up.

1. In **Rules → Quick commands**, click **Check again**, turn on **Allow control by this user's local processes**, then check once more.
2. Run `orca-notify status` in a new PowerShell window. If the command is not found, quit and restart Orca completely. You may need to sign in to Windows again.
3. Connect your phone to this computer and open a regular Git workspace. Choose **More → Quick commands → New quick command**, select a terminal command, set it to Global, turn on Append Enter and paste a command. Names may differ with your Orca language.

| Suggested name | Terminal command |
| --- | --- |
| Status | `orca-notify status` |
| Notifications on | `orca-notify on` |
| Notifications off | `orca-notify off` |
| Always send | `orca-notify mode always` |
| Send when Orca is idle | `orca-notify mode orca` |
| Send when the computer is idle | `orca-notify mode system` |
| Mute for 1 hour | `orca-notify mute 1h` |
| Unmute | `orca-notify unmute` |

- You can add minutes to an idle policy, as in `orca-notify mode orca 5`. `orca-notify mode never` pauses sending.
- A mute can last up to 7 days. Enter it in minutes or hours, such as `30m` or `2h`. `orca-notify mute tomorrow-08:00` lasts until 8:00 tomorrow in the computer's local time. Muting cancels pending notifications, and messages during the mute are not sent later. A mute survives an Orca restart. Unmuting does not turn on the main switch.
- The desktop app must support `terminal.quick-commands.v1`, and the terminal must run locally on this Windows computer. SSH, WSL and container terminals are not supported. Folder and floating workspaces may not offer quick commands.
- Control uses a local named pipe and opens no network port. While it is on, other programs run by the same Windows user can use it too. Run only one Orca instance per desktop session.
- Commands and results contain no service address, headers or message text.
- Turning local control off stops the pipe and keeps your notification settings. To remove the tool, see the [control tool instructions](../cli/README.md#uninstall).

## Privacy details

- **Service settings** The address and headers are kept in Orca secrets and are not shown again. Other settings are kept in plugin storage, including filter names, the alias and the keyword.
- **Failed notifications** The content and target of the latest failure stay in memory for up to 5 minutes and are never written to storage.
- **Diagnostics** Up to 20 records stay in memory and are cleared when the plugin restarts. They contain no notification content, titles, paths, session IDs or service details.
- **Reading replies** The plugin runs the Orca CLI locally. The workspace list may include the last message of other panes, and only the matching session is used.
- **Orca Bot ownership** If any mute is on, the plugin runs `orca worktree ps --limit 2000 --json` before relevant notifications. The result may contain prompts, replies and tool arguments from other workspaces, even when reply reading is off. Only the ownership, host, status and time fields are used, in memory. The rest is never saved or sent. Nothing is queried when all three mutes are off.
- **Local processes** Depending on the features you use, the plugin runs PowerShell, macOS or Linux system tools, the Orca CLI or `orca-notify`.

## Known limits

- Idle detection on macOS and Linux depends on your system and desktop environment. Check it on your own computer, or use **Always send**.
- Not every service and channel behind it has been tested individually. Send a test through your own service.
- Reading replies and questions, Orca Bot ownership and local control work only on Windows.
- "Sent" means that the service returned HTTP 2xx and no service error was recognized. Check the receiver or server records for final delivery.
- Sensitive data detection can miss things.
