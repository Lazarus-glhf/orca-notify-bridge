# Notify Bridge for Orca 0.15.0

**English** · [简体中文](README.zh-CN.md)

> **New in 0.15.0:** [item alerts](docs/guide.md#item-alerts) for Orca Bots on Windows, with eight separate switches that are all off by default. See the [release notes](https://github.com/Lazarus-glhf/orca-notify-bridge/releases/tag/v0.15.0).

**Step away from Orca and still know when an agent needs you.** Notify Bridge sends agent task notifications to your phone or team chat through one HTTPS service that you choose.

[Install](#install) · [First notification](#get-your-first-notification) · [Services](#supported-services) · [Privacy](#privacy-and-permissions) · [Troubleshooting](#troubleshooting) · [Full guide](docs/guide.md)

## Install

You need Orca 1.4.277 or later and an HTTPS service that can receive notifications. The plugin does not include a push service.

**1. Orca plugin directory (try this first).** Open [Notify Bridge for Orca by Lazarus-glhf](https://orca.dev/plugins/Lazarus-glhf/orca-notify-bridge), review the permissions and install it in Orca. If it is not listed yet, use the command below.

**2. Orca CLI.** With Orca running, use this command to follow the `main` branch:

```powershell
orca plugin install Lazarus-glhf/orca-notify-bridge@main
```

If it returns `approval_required`, [review and approve the install](docs/guide.md#install-from-github). This is Orca's own `orca` command, not the optional `orca-notify` tool.

<details>
<summary><strong>3. Manual ZIP (optional)</strong></summary>

1. Download [`orca-notify-bridge-0.15.0.zip`](https://github.com/Lazarus-glhf/orca-notify-bridge/releases/download/v0.15.0/orca-notify-bridge-0.15.0.zip) from the [0.15.0 release](https://github.com/Lazarus-glhf/orca-notify-bridge/releases/tag/v0.15.0). Extract it to a new permanent folder and check that `orca-plugin.json` is at the top level.
2. In Orca, open **Settings → Plugins → Development folders** and add that folder.
3. Review the permissions and enable the plugin.

</details>

**Keep only one copy enabled.** Turn off any other copy first to avoid duplicate notifications. A copy loaded from a local folder keeps separate settings, so check your setup after switching. Then open **Notify Bridge** in the sidebar.

![Notify Bridge cover with an orca fin above a wave and one simulated alert](images/cover.png)

## When it helps

- **An agent is waiting for you.** Get a reminder when a task has a question or needs approval.
- **An Orca Bot has an item for you.** On Windows, choose from eight separate alerts, such as a choice or reply that is needed, an item handed to you, or an item that is done. All are off by default.
- **A long task ends.** Learn that it completed or failed while you are in another app or away from your desk.
- **You are already at the computer.** By default, notifications wait until Orca has been idle for 3 minutes.
- **You need quiet.** Set quiet hours, filter workspaces and agents, or mute Orca Bot notifications by category.
- **You use several computers.** Give each one an alias so you can tell where a notification came from.

## See it in Orca

| Idle time and message example | Quiet hours | Request body preview |
| --- | --- | --- |
| [![Notify Bridge overview with alerts set to send after Orca is idle for 3 minutes, and a message example](images/overview.png)](images/overview.png) | [![Scheduled quiet hours set for 22:00 to 08:00, Monday to Friday](images/rules.png)](images/rules.png) | [![Request body preview showing the JSON for a needs attention notification](images/services.png)](images/services.png) |

The images show the real panel with simulated data.

## Get your first notification

On first use, a four-step setup guide appears on the Overview page. It tracks your progress and takes you to the right settings. You stay in control of every send and every switch.

- [ ] **Save the message service.** On the Service page, choose a format, enter the HTTPS address and any required headers, review what will be sent, then click **Save target**. Every save turns the main switch off.
- [ ] **Test that messages arrive.** Click **Send test notification**, look for a message marked "Simulated test" on your phone or in your chat, then click **Received, continue**. You can also choose **Skip the test**.
- [ ] **Check and turn on notifications.** Review what will be sent, then click **Turn on notifications**.
- [ ] **Receive the first real notification.** Start a short new agent task and leave Orca idle for about 3 minutes after it ends. When the notification arrives, click **I received it**.

**Already using Notify Bridge?** If a service is already saved when you upgrade, the guide does not open by itself. To use it, click **Setup guide** at the bottom of the Overview page. You can also skip the whole guide and reopen it there.

**A manual test uses the network immediately.** It bypasses the main switch, temporary mute, quiet hours, filters and send policy. It uses your saved service and style with simulated content, and it never retries.

**A real notification follows all of your rules.** Tasks already running when you turn notifications on may be missed. Changing settings while you wait can clear a pending notification.

"Sent" means that the service accepted the request. Check your phone or chat to confirm delivery.

## Choose when to send

Open **Rules → Send policy**, choose a policy and click **Save policy**.

| Policy | Behavior |
| --- | --- |
| Send when Orca is idle (default) | Waits until Orca has been idle for the set time. Activity in other apps does not reset the timer. |
| Send when the computer is idle | Waits until the whole computer has had no input for the set time. |
| Always send | Sends enabled notification types right away, with no idle detection. Useful for your first real notification. |
| Never send | Pauses sending and keeps your other settings. |

Idle times can be set from 1 to 120 minutes. Learn more about [send policies](docs/guide.md#send-policies) and [quiet hours and filters](docs/guide.md#quiet-hours-and-filters).

## Supported services

| Service | What you need |
| --- | --- |
| Apprise | An existing Apprise HTTPS endpoint, plus its authentication header if required. The default routing tag is `mobile`. |
| Feishu card | A service that accepts native Feishu `interactive` JSON |
| Discord | An official Discord webhook address |
| Slack | An official Slack Incoming Webhook address |
| WeCom | A WeCom group bot address |
| Custom JSON | Any HTTPS service that accepts JSON, with fields mapped by your template |

One service is active at a time. A webhook address works like a password, so keep it private. See [service setup](docs/guide.md#message-services) for address formats and limits.

## Privacy and permissions

Notifications go only to the service you save. By default they can include the workspace name, session title, agent, status and time. **A session title may contain part of your first message**, and you can turn it off.

Reading replies, questions and approval titles is off by default. If you turn it on, sensitive data detection can miss things, so make sure you trust the service and every channel behind it.

Item alerts are also off by default. When any category is on, the plugin reads Bot items through the local Orca CLI, including titles, questions and options. The global title and reply switches decide whether they are sent. Notes and attachments are never sent. **For a shared Bot, the CLI may return teammates' content.** The plugin filters out items it can identify as a teammate's, but ownership data can be incomplete and full separation is not guaranteed. Use item alerts only with personal Bots that you trust. See [Item alerts](docs/guide.md#item-alerts).

| Permission | Used to |
| --- | --- |
| `agent:read` | Receive task status changes |
| `history:read` | Look up session titles |
| `workspace:read` | Read workspace names and ownership |
| `storage:own` | Save the plugin's settings |
| `secrets:own` | Save the service address and headers |

The plugin runs as a trusted worker and may run local system tools or the Orca CLI for features you use. Install it only from a source you trust. The guide covers [local data and processes](docs/guide.md#privacy-details).

## Language

The default is **Follow Orca**. Simplified and Traditional Chinese both use the Simplified Chinese interface, and every other language uses English. You can choose Simplified Chinese or English yourself at the bottom of the Overview page.

Orca provides its language only when the Notify Bridge sidebar loads. Until the first sync, the plugin uses English. After that, it remembers the last result, Chinese or English. If you change the Orca language, reload the panel to update it.

The language applies to the panel and built-in notification text. Your titles, replies and custom templates stay as written. See [Language](docs/guide.md#language) in the guide.

## Optional phone and terminal controls

Notifications work without the `orca-notify` command-line tool. Install it only if you want to change notification settings from Orca quick commands on your phone or from a terminal. It supports Windows x64.

Download [`orca-notify-0.9.0-windows-x64.zip`](https://github.com/Lazarus-glhf/orca-notify-bridge/releases/download/v0.15.0/orca-notify-0.9.0-windows-x64.zip) from the [0.15.0 release](https://github.com/Lazarus-glhf/orca-notify-bridge/releases/tag/v0.15.0), then follow the [control tool instructions](cli/README.md).

## Troubleshooting

| What you see | What to check |
| --- | --- |
| The test fails | The address, headers, network and certificate. Redirects are refused. |
| The service accepted the test, but nothing arrived | Bot security settings, Apprise tags, required keywords, the channel and phone notification permissions |
| The test arrives, but real notifications do not | The main switch, notification types, send policy, mute, quiet hours and filters |
| An item alert is late or missing | The alert's own switch, the [rule preset](docs/guide.md#item-alerts), the main switch, mute, quiet hours, send policy and filters, and the status on the Item alerts page. The notification type switches do not matter here. Without the heartbeat, checks run only after a session finishes, waits or is blocked. |
| Notifications stay pending | Leave Orca idle for the full time, or choose **Always send** and save it |
| Idle time cannot be detected | [Platform support](#platform-support), or use **Always send** |
| The language is wrong | Reload the panel to sync with Orca, or [choose a language](#language) |
| A real notification failed to send | The reason under Latest on the Overview page. You can resend it within 5 minutes. |

**Recent activity and diagnostics** on the Overview page keeps up to 20 records in memory. Review the text yourself before sharing it. You can report a problem on [GitHub Issues](https://github.com/Lazarus-glhf/orca-notify-bridge/issues). Leave out service addresses, keys and notification content.

## Platform support

| Environment | Orca idle | Computer idle | Always send |
| --- | --- | --- | --- |
| Windows | Yes | Yes | Yes |
| macOS | Yes | Yes | Yes |
| Linux X11 | Yes | Yes | Yes |
| Linux GNOME Wayland | No | Yes | Yes |
| Other Linux Wayland | No | No | Yes |

Reading replies and questions, Orca Bot muting, item alerts and local control require Windows. Linux idle detection needs [system tools](docs/guide.md#idle-detection) that are already installed. Results on macOS and Linux depend on your system and desktop environment, so check idle detection on your own computer first.

## More information

- [Full guide](docs/guide.md) for message styles, templates, Orca Bot, retries and preferences
- [Control tool](cli/README.md)
- [Maintenance and acceptance checklist](docs/maintaining.zh-CN.md) (Chinese)
- [0.15.0 release notes and downloads](https://github.com/Lazarus-glhf/orca-notify-bridge/releases/tag/v0.15.0)

## License

[MIT](LICENSE) © 2026 Lazarus-glhf. Third-party components in the control tool keep their own licenses, which are included in its package.
