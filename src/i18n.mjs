// Worker 侧的本地词典：内置通知、状态栏、快捷命令回执和返回给面板的提示。不联网，无依赖。
// 以中文原文为键，中文界面不查词典，原样输出；缺少词条时回退到中文。面板的词典在 panel/i18n.js。
//
// 新增词条：
// - 错误、“最近”记录、状态栏等固定文字加到 MESSAGES，由 localize 在返回前统一翻译。
//   可变部分写作 {0}、{1}，匹配到的内容会再次查词典，因此不能用于含用户输入的文字。
// - 需要插入用户输入或字段值的文字加到 LABELS，用 format 填充，参数原样保留。

/** 固定文字的原文语言，不是用户的默认语言。 */
export const DEFAULT_LANGUAGE = 'zh-CN';
/** 不知道 Orca 的界面语言，或没有对应译文时使用。 */
export const FALLBACK_LANGUAGE = 'en';
export const LANGUAGES = Object.freeze([DEFAULT_LANGUAGE, 'en']);
/** 语言设置：跟随 Orca，或手动选择的一种语言。 */
export const AUTO_LANGUAGE = 'auto';
export const LANGUAGE_MODES = Object.freeze([AUTO_LANGUAGE, ...LANGUAGES]);

/** 从未保存或值无效时跟随 Orca。 */
export const restoreLanguage = (value) => (LANGUAGE_MODES.includes(value) ? value : AUTO_LANGUAGE);

// 只认简繁中文：zh，可带 Hans 或 Hant，再可带中文地区。zh-Latn 等其他标签不算。
const CHINESE_LOCALE = /^zh(?:[-_]han[st])?(?:[-_](?:cn|sg|tw|mo|hk))?$/i;

/** Orca 界面语言（BCP 47）对应的插件语言。简体和繁体中文都用简体文案，规则与 panel/i18n.js 一致。 */
export const languageOf = (locale) => (
  typeof locale === 'string' && CHINESE_LOCALE.test(locale.trim()) ? DEFAULT_LANGUAGE : FALLBACK_LANGUAGE);

export const MESSAGES = Object.freeze({
  // 通知类型
  需要处理: 'Needs attention',
  正常结束: 'Completed',
  执行失败: 'Failed',
  已取消: 'Canceled',
  已结束: 'Ended',
  结果未确认: 'Outcome unconfirmed',
  创建事项: 'Item created',
  等待选择: 'Waiting for your choice',
  等待回复: 'Waiting for your reply',
  事项已完成: 'Item completed',
  事项已取消: 'Item canceled',
  转交给我: 'Assigned to you',
  暂缓已到期: 'Snooze ended',
  用量限制暂停: 'Paused by usage limit',

  // “最近”记录
  暂无记录: 'No records yet',
  '已发送（{0}）': 'Sent ({0})',
  '已发送（{0}）：未能确认是否为 Bot Worker': 'Sent ({0}): could not confirm whether this is a Bot Worker',
  '已发送（{0}）：未能确认是否为 Bot 会话': 'Sent ({0}): could not confirm whether this is a Bot session',
  '已发送（{0}）：手动重发': 'Sent ({0}): resent manually',
  '已发送（{0}）：未能确认业务结果': 'Sent ({0}): could not confirm that the service processed it',
  '已发送（{0}）：手动重发，未能确认业务结果':
    'Sent ({0}): resent manually, could not confirm that the service processed it',
  '已发送（{0}）：未能确认是否为 Bot Worker，未能确认业务结果':
    'Sent ({0}): could not confirm whether this is a Bot Worker, or that the service processed it',
  '已发送（{0}）：未能确认是否为 Bot 会话，未能确认业务结果':
    'Sent ({0}): could not confirm whether this is a Bot session, or that the service processed it',
  // 同一前缀按顺序匹配，较具体的写在前面。
  '发送失败（{0}）：{1}，稍后自动重试一次': 'Send failed ({0}): {1}. Retrying once shortly',
  '发送失败（{0}）：{1}，已取消自动重试': 'Send failed ({0}): {1}. Automatic retry canceled',
  '发送失败（{0}）：{1}': 'Send failed ({0}): {1}',
  '未发送（{0}）：{1}': 'Not sent ({0}): {1}',
  已发送: 'Sent',
  发送失败: 'Send failed',
  未发送: 'Not sent',
  '等待超时，提醒已过时': 'wait timed out, the reminder is out of date',
  期间有新操作: 'new activity while waiting',
  '事件发生时不活跃时长未满，不补发': 'not idle long enough when the event occurred, and late sending is off',
  无法确认是否无人操作: 'could not confirm that nobody was active',
  '已静音 Bot 的需要处理': 'Bot attention requests are muted',
  '已静音 Bot Worker': 'Bot Workers are muted',
  '已静音核心 Bot 回复': 'core Bot replies are muted',
  生成卡片失败: 'could not build the message',
  '目标已保存，通知已关闭': 'Target saved, notifications turned off',
  已清除目标: 'Target cleared',
  '未开启，请先配置消息服务': 'Not turned on. Set up the message service first',
  '样式读取失败，已隐藏会话标题': 'Could not read the style. Session titles are hidden',
  '回复摘要设置读取失败，已关闭摘要': 'Could not read the reply summary settings. Summaries are off',
  'Bot Worker 设置读取失败，已关闭静音': 'Could not read the Bot Worker setting. Its mute is off',
  'Bot 通知设置读取失败，已关闭静音': 'Could not read the Bot notification setting. Its mute is off',
  '推送策略读取失败，已暂停发送，请重新选择': 'Could not read the send policy. Sending is paused, choose a policy again',
  '通知规则读取失败，已暂停发送，请在规则页重新保存':
    'Could not read the notification rules. Sending is paused, save them again on the Rules page',
  '通知规则已重新保存，恢复发送': 'Notification rules saved again. Sending has resumed',
  '自动重试设置读取失败，已关闭自动重试': 'Could not read the automatic retry setting. Automatic retry is off',
  '上次偏好导入未完成，已恢复原设置': 'The last preferences import did not finish. The previous settings were restored',
  读取设置失败: 'Could not read the settings',
  '读取目标失败，请重新配置': 'Could not read the target. Set it up again',

  // 发送结果
  服务已接收: 'Accepted by the service',
  '认证失败（HTTP {0}）': 'Authentication failed (HTTP {0})',
  '服务返回 HTTP {0}': 'The service returned HTTP {0}',
  请求超时: 'Request timed out',
  网络请求失败: 'Network request failed',
  '业务失败：服务拒绝了消息': 'Service error: the message was refused',
  '业务失败：机器人地址无效': 'Service error: the bot address is invalid',
  '业务失败：未通过机器人安全设置': 'Service error: blocked by the bot’s security settings',
  '业务失败：发送过于频繁': 'Service error: sending too often',

  // 规则拦截的原因
  通知规则读取失败: 'could not read the notification rules',
  规则预设不含此类型: 'not included in the rule preset',
  免打扰时段: 'quiet hours',
  工作区过滤: 'workspace filter',
  'Agent 过滤': 'Agent filter',
  无法确认是否在允许的范围内: 'could not confirm that it is allowed',

  // 重新发送与自动重试
  '当前规则不允许发送：{0}': 'Blocked by the current rules: {0}',
  当前设置不允许发送这类通知: 'The current settings do not allow this type of notification',
  无法重新确认发送条件: 'Could not check the sending conditions again',
  请先确认可能重复通知: 'Confirm that a duplicate notification is acceptable first',
  '上一次重发仍在进行，请稍候': 'The previous resend is still in progress. Please wait',
  '这条失败通知已失效，不能重发': 'This failed notification is no longer valid and cannot be resent',
  '这条失败通知已过期，不能重发': 'This failed notification has expired and cannot be resent',
  '消息服务已更改，不能重发': 'The message service has changed, so this cannot be resent',
  '这条失败通知已失效，没有重新发送': 'This failed notification is no longer valid and was not resent',
  '重发已取消，服务可能已收到请求': 'Resend canceled. The service may have received the request',
  自动重试设置无效: 'Invalid automatic retry setting',
  '消息服务已更改，请核对后重试': 'The message service has changed. Check it and try again',
  '当前服务不支持幂等键，不能自动重试': 'This service does not support idempotency keys, so automatic retry is unavailable',
  请先确认接收端支持幂等键: 'Confirm that the receiver supports idempotency keys first',
  保存自动重试设置失败: 'Could not save the automatic retry setting',
  不支持该操作: 'Unsupported action',

  // 使用引导
  使用引导未在进行: 'The setup guide is not in progress',
  请先发送一条测试通知: 'Send a test notification first',
  还没有真实通知的发送记录: 'No real notification has been sent yet',
  保存引导进度失败: 'Could not save the guide progress',

  // 测试通知
  '{0}，请检查机器人地址、安全设置和请求体格式': '{0}. Check the bot address, security settings and body format',
  '{0}，请检查请求头': '{0}. Check the request headers',
  '{0}，服务可能已收到，请先查看手机，再决定是否重试':
    '{0}. The service may have received it, so check your phone before retrying',
  '{0}，请检查地址、网络和证书，服务重定向也会被拒绝':
    '{0}. Check the address, network and certificate. Redirects are also refused',
  '{0}，请检查服务地址、请求体格式和服务状态': '{0}. Check the service address, body format and service status',
  '设置正在更新，请稍后重试': 'Settings are being updated. Try again shortly',
  '上一条测试仍在发送，请稍候': 'The previous test is still being sent. Please wait',
  请先保存消息服务: 'Save the message service first',
  '消息服务已更改，请核对主机后重试': 'The message service has changed. Check the host and try again',
  '生成测试内容失败，请检查消息样式和模板': 'Could not build the test message. Check the style and template',
  '测试已取消，服务可能已收到请求': 'Test canceled. The service may have received the request',

  // 保存与校验
  配置格式无效: 'Invalid settings format',
  '设置已在别处更改，请刷新后重试': 'Settings were changed elsewhere. Refresh and try again',
  请刷新设置后重试: 'Refresh the settings and try again',
  插件已停止: 'The plugin has stopped',
  保存设置失败: 'Could not save the settings',
  请稍后重试: 'Try again shortly',
  保存样式失败: 'Could not save the style',
  '策略已在别处更改，请放弃旧草稿后重新编辑。': 'The policy was changed elsewhere. Discard this draft and edit again.',
  保存推送策略失败: 'Could not save the send policy',
  保存回复摘要设置失败: 'Could not save the reply summary settings',
  'Bot Worker 设置无效': 'Invalid Bot Worker setting',
  '保存 Bot Worker 设置失败': 'Could not save the Bot Worker setting',
  'Bot 通知设置无效': 'Invalid Bot notification setting',
  '保存 Bot 通知设置失败': 'Could not save the Bot notification setting',
  事项提醒设置无效: 'Invalid item notification setting',
  保存事项提醒设置失败: 'Could not save the item notification setting',
  '事项提醒仅支持 Windows 本机': 'Item notifications work only on a local Windows PC',
  '事项提醒设置读取失败，已关闭': 'Could not read the item notification settings. They are off',
  事项已处理或无法确认: 'the item was handled or could not be confirmed',
  '事项已处理或无法确认，没有重新发送': 'The item was handled or could not be confirmed, so it was not resent',
  语言设置无效: 'Invalid language setting',
  保存语言设置失败: 'Could not save the language setting',
  回复示例无效: 'Invalid sample reply',
  推送策略无效: 'Invalid send policy',
  '等待时长须为 1 至 {0} 的整数分钟': 'The wait must be a whole number of minutes from 1 to {0}',
  到时补发设置无效: 'Invalid late sending setting',

  // 通知规则
  工作区: 'Workspace',
  免打扰开关无效: 'Invalid quiet hours switch',
  '免打扰时间须为 00:00 至 23:59': 'Quiet hours must be between 00:00 and 23:59',
  免打扰的开始和结束时间不能相同: 'Quiet hours must start and end at different times',
  请至少选择一个有效的免打扰日: 'Choose at least one valid quiet day',
  '{0}过滤方式无效': '{0}: invalid filter mode',
  '{0}列表中有无效的内容': '{0}: the list contains an invalid entry',
  '{0}最多填写 {1} 项': '{0}: enter at most {1} items',
  '请至少填写一个{0}': '{0}: enter at least one',
  规则预设无效: 'Invalid rule preset',
  '规则已在别处更改，请放弃旧草稿后重新编辑。': 'The rules were changed elsewhere. Discard this draft and edit again.',
  保存通知规则失败: 'Could not save the notification rules',
  '暂时无法读取工作区，可手动填写名称或 ID': 'Could not read the workspaces for now. You can enter names or IDs yourself',

  // 偏好导入
  偏好数据无效: 'Invalid preferences data',
  '偏好数据过长，最多 {0} 个字符': 'The preferences data is too long. The maximum is {0} characters',
  '不是有效的 JSON，请粘贴完整的导出内容': 'This is not valid JSON. Paste the complete export',
  '不是 Notify Bridge 导出的偏好数据': 'This is not preferences data exported by Notify Bridge',
  不支持此偏好数据的版本: 'This version of preferences data is not supported',
  偏好数据含有未知字段或缺少字段: 'The preferences data has unknown or missing fields',
  偏好数据中有无效的值: 'The preferences data contains an invalid value',
  偏好数据含有重复字段或非标准写法: 'The preferences data has repeated fields or a non-standard form',
  '当前设置不会发送任何通知，导入会恢复发送。请先关闭总开关再导入，核对后手动开启':
    'The current settings send nothing, and importing would resume sending. '
    + 'Turn notifications off before importing, then check the settings and turn them on again',
  '已保存的设置读取异常，请先检查并重新保存各项设置，再导入':
    'The saved settings could not be read correctly. Check and save each setting again before importing',
  '设置刚刚有更改，请重新预览': 'The settings just changed. Preview again',
  '预览已失效，请重新预览': 'The preview is no longer valid. Preview again',
  '预览已过期，请重新预览': 'The preview has expired. Preview again',
  '设置在预览后有更改，请重新预览': 'The settings changed after the preview. Preview again',
  '导入失败，仍使用原设置。存储恢复后会在下次保存或重启时还原':
    'The import failed and the previous settings are still in use. '
    + 'Once storage works again, they are restored at the next save or restart',
  '导入失败，已恢复原设置': 'The import failed. The previous settings were restored',
  '当前使用自定义样式，样式预设和别名位置保持不变。':
    'A custom style is in use, so the style preset and alias position stay the same.',
  '导入后通知会包含更多内容，请核对。': 'Notifications will contain more content after the import. Please check.',
  '总开关已开启，确认后立即按新设置发送。':
    'Notifications are on, so the new settings apply as soon as you confirm.',

  // 偏好差异中的名称和取值
  取消: 'Canceled',
  发送策略: 'Send policy',
  'Orca 不活跃时发送': 'Send when Orca is idle',
  操作系统不活跃时发送: 'Send when the computer is idle',
  永远发送: 'Always send',
  永远不发送: 'Never send',
  'Orca 不活跃时长': 'Orca idle time',
  系统不活跃时长: 'System idle time',
  达到时长后补发: 'Send later, once idle long enough',
  样式预设: 'Style preset',
  '状态/待办优先': 'Status and to-dos first',
  会话优先: 'Session first',
  极简两行: 'Compact, two lines',
  字段明细: 'Field list',
  别名位置: 'Alias position',
  标题开头: 'Start of the title',
  正文末尾: 'End of the body',
  提取方式: 'Extraction',
  本地规则提取: 'Local rules',
  原文摘录: 'Excerpt',
  最多字数: 'Max characters',
  优先展示待确认事项: 'Show items to confirm first',
  自动识别回复状态: 'Detect the reply status',
  显示工作区: 'Show workspace',
  '显示 Agent': 'Show Agent',
  显示会话短码: 'Show session code',
  显示时长: 'Show duration',
  显示时间: 'Show time',
  时间标准: 'Time zone',
  北京时间: 'Beijing time',
  电脑本地时间: 'Computer local time',
  开: 'On',

  // 样式
  本机别名: 'Device alias',
  服务关键词: 'Service keyword',
  '{0}限 24 字，仅支持文字、数字、空格、短横线和下划线':
    '{0} is limited to 24 characters: letters, digits, spaces, hyphens and underscores',
  '包含禁用的提及、标签或链接': 'Contains a mention, tag or link that is not allowed',
  变量格式错误: 'Malformed variable',
  未知变量: 'Unknown variable',
  样式格式无效: 'Invalid style format',
  别名位置无效: 'Invalid alias position',
  未知样式: 'Unknown style',
  会话名开关无效: 'Invalid session title setting',
  标题必须是文本: 'The title must be text',
  标题过长: 'The title is too long',
  标题不能为空: 'The title cannot be empty',
  标题只能有一行: 'The title must be a single line',
  标题包含禁用字符: 'The title contains characters that are not allowed',
  正文必须是文本: 'The body must be text',
  正文过长: 'The body is too long',
  正文不能为空: 'The body cannot be empty',
  正文包含禁用字符: 'The body contains characters that are not allowed',
  变量无效: 'Invalid variable',
  '部分通知的正文会为空，例如没有回复内容时。请在正文模板中加入固定文字或 {{status}}，或保留服务关键词。':
    'The body would be empty for some notifications, for example when there is no reply. '
    + 'Add fixed text or {{status}} to the body template, or keep the service keyword.',
  通知内容过长: 'The notification is too long',
  不支持的通知类型: 'Unsupported notification type',
  'now 必须是有效的毫秒时间戳': 'now must be a valid timestamp in milliseconds',

  // 消息内容
  通知内容格式无效: 'Invalid message content format',
  内容提取方式无效: 'Invalid extraction method',
  '内容长度须为 {0} 至 {1} 的整数': 'The length must be a whole number from {0} to {1}',
  内容开关无效: 'Invalid content switch',
  消息时间设置无效: 'Invalid message time setting',

  // 请求体模板
  '路由标签限 {0} 字，仅支持文字、数字、空格、逗号、点、短横线和下划线':
    'Routing tags are limited to {0} characters: letters, digits, spaces, commas, dots, hyphens and underscores',
  结果过长: 'The result is too long',
  变量位置错误: 'Variable in an invalid position',
  '模板不是有效 JSON': 'The template is not valid JSON',
  键名不能使用变量: 'Keys cannot contain variables',
  模板嵌套过深: 'The template is nested too deeply',
  数值超出范围: 'Number out of range',
  模板包含禁用键名: 'The template contains a key that is not allowed',
  模板必须是文本: 'The template must be text',
  模板过长: 'The template is too long',
  '模板必须是 JSON 对象': 'The template must be a JSON object',
  未知预设: 'Unknown preset',

  // 服务地址与请求头
  '服务地址无效，请填写规范的完整 HTTPS 地址': 'Invalid service address. Enter a complete, normalized HTTPS address',
  '请求头格式无效，请填写值均为字符串的 JSON 对象': 'Invalid headers. Enter a JSON object whose values are all strings',
  请求头过长: 'The headers are too long',
  请求头名称无效: 'Invalid header name',
  请求头包含禁止设置的名称: 'The headers include a name that cannot be set',
  请求头的值无效: 'Invalid header value',
  请求头名称重复: 'Duplicate header name',
  通知格式无效: 'Invalid notification format',
  模板格式无效: 'Invalid template format',
  请填写服务地址: 'Enter the service address',
  'Discord 地址格式不符': 'This is not a Discord Webhook address',
  'Slack 地址格式不符': 'This is not a Slack Incoming Webhook address',
  企业微信地址格式不符: 'This is not a WeCom group bot address',

  // 状态栏
  'Bridge · {0}': 'Bridge · {0}',
  关: 'Off',
  '静音至 {0}': 'Muted until {0}',
  'Orca {0} 分钟': 'Orca {0} min',
  '系统 {0} 分钟': 'System {0} min',
  始终发送: 'Always send',
  从不发送: 'Never send',
  '临时静音，到期按保存的设置发送': 'Temporarily muted. Saved settings apply again when it ends',
  'Orca 内无操作满 {0} 分钟后发送': 'Sends after {0} min without activity in Orca',
  'Orca 内无操作满 {0} 分钟时才发送，未满不补发':
    'Sends only if Orca has been idle for {0} min, otherwise skips the notification',
  '整台电脑无操作满 {0} 分钟后发送': 'Sends after {0} min without activity on this computer',
  '整台电脑无操作满 {0} 分钟时才发送，未满不补发':
    'Sends only if this computer has been idle for {0} min, otherwise skips the notification',
  '不检测操作，直接发送': 'Sends right away without checking activity',
  当前策略不发送任何通知: 'The current policy sends no notifications',
  '{0}，点击关闭通知': '{0}. Click to turn notifications off',
  点击开启通知: 'Click to turn notifications on',
  请先配置消息服务: 'Set up the message service first',

  // 快捷命令与控制工具
  '快捷命令仅支持 Windows 本机，不影响通知。': 'Quick commands work only on a local Windows PC. Notifications are not affected.',
  '未检测到控制工具，不影响通知。需要快捷命令时，请按“安装、更新或卸载工具”操作。':
    'The control tool was not found. Notifications are not affected. '
    + 'If you need quick commands, follow “Install, update or uninstall the tool”.',
  '已安装的控制工具未通过校验，插件不会运行它，不影响通知。请用下载的原版工具重新安装。':
    'The installed control tool failed verification and will not be run. Notifications are not affected. '
    + 'Reinstall it with the original download.',
  '控制工具的安装记录或用户 PATH 异常，或工具无法运行，不影响通知。请用下载的原版工具重新安装。':
    'The install record or user PATH of the control tool is wrong, or the tool cannot run. '
    + 'Notifications are not affected. Reinstall it with the original download.',
  '本机控制已关闭。': 'Local control is off.',
  '设置正在更新，请稍后重试。': 'Settings are being updated. Try again shortly.',
  '请先在 PC 配置消息服务。': 'Set up the message service on the PC first.',
  '静音时长无效，最长 7 天。': 'Invalid mute duration. The maximum is 7 days.',
  '不支持该命令。': 'Unsupported command.',
  '插件已停止。': 'The plugin has stopped.',
  '保存设置失败，请核对当前状态。': 'Could not save the settings. Check the current status.',
  '读取快捷设置失败，已暂停通知，请检查后手动开启。':
    'Could not read the quick settings. Notifications are paused, check them and turn them on manually.',
  '启动本机控制失败，请检查其他 Orca 实例。': 'Could not start local control. Check for other Orca instances.',
  '请稍后重试。': 'Try again shortly.',
  '不支持该操作。': 'Unsupported action.',
  '操作失败，请检查设置存储和本机连接，确认没有其他 Orca 实例已开启控制。':
    'The action failed. Check settings storage and the local connection, '
    + 'and make sure no other Orca instance has control turned on.',
  '本机控制连接失败，请检查是否有其他 Orca 实例已开启控制，再重新检测。':
    'Local control could not connect. Check whether another Orca instance has control turned on, then check again.',

  // 快捷命令回执
  通知状态: 'Notification status',
  总开关已开启: 'Notifications turned on',
  总开关已关闭: 'Notifications are off',
  已取消临时静音: 'Temporary mute removed',
  已设置临时静音: 'Temporary mute set',
  发送策略已保存: 'Send policy saved',
  '请先在 PC 配置消息服务': 'Set up the message service on the PC first',
  策略禁止发送: 'Blocked by the policy',
  未开启任何类型: 'No types are on',
  按策略发送: 'Sends according to the policy',

  // 偏好差异中的数值。匹配范围最宽，须放在最后。
  '{0} 分钟': '{0} min',
  '{0} 字': '{0} characters',
});

/** 内置通知和回执中的固定文字。参数可能是用户输入，填充后不再翻译。 */
export const LABELS = Object.freeze({
  本轮已结束: 'Turn ended',
  待你确认: 'Needs your confirmation',
  已完成: 'Done',
  已回复: 'Replied',
  等待回答: 'Waiting for your answer',
  等待授权: 'Waiting for approval',
  '观察 {0} 秒': 'Observed for {0} s',
  '请回到 Orca 查看本轮记录': 'Open Orca to see this turn',
  '请回到 Orca 继续': 'Return to Orca to continue',
  '请回到 Orca 查看事项': 'Open Orca to see this item',
  事项: 'Item',
  '事项 {0}': 'Item {0}',
  '问题 {0}：{1}': 'Question {0}: {1}',
  '可多选：{0}': 'Select all that apply: {0}',
  '{0}（推荐）': '{0} (recommended)',
  '已回答部分问题。': 'Partially answered.',
  '之前仍未回答：{0}': 'Still unanswered from before: {0}',
  '北京时间 {0}': 'Beijing time {0}',
  '电脑本地时间 {0}': 'Computer local time {0}',
  '会话：{0}': 'Session: {0}',
  'Agent：{0}': 'Agent: {0}',
  '｜': ' | ',
  '【模拟测试】': '【Simulated test】',
  '【已隐藏】': '【ID hidden】',

  '、': ', ',
  本机: 'This PC',
  无: 'None',
  已配置: 'Configured',
  未配置: 'Not configured',
  '总开关　{0}': 'Enabled   {0}',
  '策略　　{0}': 'Policy    {0}',
  '补发　　{0}': 'Send late {0}',
  '静音　　{0}': 'Mute      {0}',
  '{0} 结束': 'until {0}',
  '当前　　{0}': 'Now       {0}',
  '服务　　{0}': 'Service   {0}',
  '类型　　{0}': 'Types     {0}',
  '最近　　{0}': 'Latest    {0}',
  '静音期间的消息不补发。': 'Messages during the mute are not sent later.',
});

/** 预览与测试用的英文模拟内容，全部虚构，识别结果与中文示例相同。 */
export const EXAMPLES_EN = Object.freeze({
  question: 'OrderExport.h only targets manual mode and single tables.\n'
    + 'Conclusion: based on code review, both files can stay unchanged for now, but this is untested.\n\n'
    + 'Please confirm: will this export task be used in scheduled batch jobs? '
    + 'If so, each child process queries and writes on its own, so the design must change first. '
    + 'If not, we continue as is.',
  completed: 'The order export work is complete. All unit tests passed.',
  replied: 'This toggle only affects new sessions. Existing sessions keep their original settings.',
  missing: '',
  sensitive: 'Settings updated: api_key=EXAMPLE_ONLY_NOT_A_REAL_KEY_000000',
});

const fill = (template, args) => template.replace(/\{(\d)\}/g, (_, index) => String(args[index]));

/** 取固定文字并填入参数，参数原样保留。 */
export function format(key, language, ...args) {
  return fill(language === 'en' ? LABELS[key] ?? MESSAGES[key] ?? key : key, args);
}

const escape = (text) => text.replace(/[\\^$.*+?()[\]{}|]/g, '\\$&');
const PATTERNS = Object.entries(MESSAGES).filter(([key]) => /\{\d\}/.test(key)).map(([key, value]) => (
  [new RegExp(`^${key.split(/\{\d\}/).map(escape).join('([^]+?)')}$`), value]));

/** 翻译插件自己的固定文字；中文界面和未收录的文字原样返回。 */
export function localize(text, language) {
  if (language !== 'en' || typeof text !== 'string' || !/\p{Script=Han}/u.test(text)) return text;
  if (Object.hasOwn(MESSAGES, text)) return MESSAGES[text];
  for (const [pattern, value] of PATTERNS) {
    const match = pattern.exec(text);
    if (match) return fill(value, match.slice(1).map((part) => localize(part, language)));
  }
  return text;
}
