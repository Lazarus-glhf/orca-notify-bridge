(() => {
  "use strict";

  // 下面的常量都是中文原文，显示时用 t 取当前语言。见 i18n.js。
  const i18n = window.NotifyI18n;
  const { t, msg } = i18n;

  const KEYS = ["enabled", "attention", "success", "failure", "cancelled", "neutral"];
  const PRESETS = {
    apprise: "Apprise", feishu: "飞书卡片", discord: "Discord", slack: "Slack", wecom: "企业微信", custom: "自定义 JSON",
  };
  // 原生服务预设，只发送标题和正文。长度限制与 src/services.mjs 一致。
  const SERVICES = {
    discord: {
      url: msg`https://discord.com/api/webhooks/${msg("编号")}/${msg("令牌")}`,
      limit: "最多 2000 字符，不会提及任何人",
    },
    slack: {
      url: "https://hooks.slack.com/services/T…/B…/…",
      limit: "以纯文本发送，转义后最多 4000 字符，不会触发提及",
    },
    wecom: {
      url: "https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=…",
      limit: "以 text 消息发送，最多 2048 字节（约 680 个汉字），不会提及成员",
    },
  };
  const FIELDS = ["preset", "tag", "url", "headers", "template"];
  // 与 worker 的校验一致，按码点计数。
  const TAG_MAX = 100;
  const TAG = /^(?=.*[\p{L}\p{N}])[\p{L}\p{N} ,._-]+$/u;
  const TAG_ERROR = msg`路由标签限 ${TAG_MAX} 字，仅支持文字、数字、空格、逗号、点、短横线和下划线。`;
  // 保存服务失败的全部说明，键为 src/config-errors.mjs 的代码，前缀即出错的字段。未知代码只显示通用提示。
  const CONFIG_ERRORS = {
    preset: "不支持所选的请求体格式，请重新选择。",
    "url-missing": "请填写目标地址。",
    "url-invalid": "地址无效。请使用规范的 HTTPS 地址，不含空格、片段、用户名或密码。",
    "url-discord": msg`地址不是 Discord Webhook。格式为 ${SERVICES.discord.url}，末尾不加 /slack 或 /github。`,
    "url-slack": msg`地址不是 Slack Incoming Webhook。格式为 ${SERVICES.slack.url}，不支持工作流 Webhook。`,
    "url-wecom": msg`地址不是企业微信群机器人。格式为 ${SERVICES.wecom.url}，key 不能为空。`,
    "headers-format": "请求头须为 JSON 对象，且值均为字符串。",
    "headers-size": "请求头过长，最多 8192 字节。",
    "headers-name": "请求头名称无效，只能使用英文字母、数字和短横线等符号。",
    "headers-forbidden": "请求头包含不能自行设置的名称，如 Host、Content-Type、Content-Length 或 Proxy- 开头的名称。",
    "headers-value": "请求头的值只能使用英文、数字和半角符号，不能换行。",
    "headers-duplicate": "请求头名称重复，不区分大小写。",
    tag: TAG_ERROR,
    "template-json": "模板不是有效的 JSON，请检查引号、逗号和括号。",
    "template-object": "模板最外层必须是 JSON 对象，即以 { 开头、以 } 结尾。",
    "template-size": "模板过长，最多 16 KiB。",
    "template-depth": "模板嵌套过深，最多 16 层。",
    "template-forbidden": "模板使用了禁止的键名，如 constructor 或 prototype。",
    "template-number": "模板中的数字超出范围。",
    "template-syntax": "模板变量格式有误，请写成 {{title}}，括号内不留空格。",
    "template-unknown": "模板中有未知变量，请对照“可用变量”列表。",
    "template-place": "模板变量的位置有误。变量须放在引号内，或单独作为一个值。",
    "template-key": "模板的键名中不能使用变量。",
    "template-result": "生成的请求体超过 28 KiB，请精简模板或减少重复变量。",
    stale: "设置已在别处更改，请核对后重新保存。",
    busy: "设置正在更新，请稍后重试。",
    storage: "本机存储写入失败，目标未能确认保存。请核对已保存的服务后重试。",
    stopped: "插件已停止，请重新启用后再保存。",
  };
  // 测试通知会在这些变量前加上模拟标记，均不会为空。
  const MARKED_VAR = /\{\{(?:title|body|workspace|session|agent|status|detail)\}\}/;
  const LOCKABLE = [
    ...FIELDS, "use-example", "discard", "clear", "confirm-clear", "cancel-clear",
    "preview-kind", "preview",
    "policy-mode", "policy-orca", "policy-system", "policy-wait", "policy-discard", "policy-always",
    "content-enabled", "content-summary", "content-mode", "content-max", "content-question", "content-detect",
    "content-workspace", "content-agent", "content-code", "content-duration", "content-time", "content-zone",
    "content-discard",
    "style-device", "style-position", "style-keyword",
    "style-preset", "style-title", "style-body", "style-show-title", "style-kind", "style-missing",
    "style-discard", "style-copy", "style-confirm-copy", "style-cancel-copy",
    "control-check",
    "prefs-export", "prefs-text", "prefs-check", "prefs-apply", "prefs-cancel",
  ];

  // 免打扰与过滤。类型范围和校验与 src/rules.mjs 一致。
  const RULE_PRESETS = {
    all: { types: null, name: "" },
    attention: { types: ["attention"], name: "仅需要处理" },
    problems: { types: ["attention", "failure"], name: "仅失败和需要处理" },
  };
  const RULE_ITEMS_MAX = 50;
  // 两种过滤各用完整的句子，便于翻译。
  const RULE_FILTERS = {
    workspaces: {
      include: "只有列出的工作区会通知，查不到名称时不发送。",
      exclude: "列出的工作区不通知，查不到名称时照常发送。",
      brief: {
        include: (count) => t`只通知 ${count} 个工作区`, exclude: (count) => t`不通知 ${count} 个工作区`,
      },
      empty: "请至少填写一个工作区。",
      many: msg`工作区最多填写 ${RULE_ITEMS_MAX} 项。`,
      invalid: "工作区列表中有过长或无效的内容。",
      exists: "该工作区已在列表中。",
    },
    agents: {
      include: "只有列出的 Agent 会通知，查不到名称时不发送。",
      exclude: "列出的 Agent 不通知，查不到名称时照常发送。",
      brief: {
        include: (count) => t`只通知 ${count} 个 Agent`, exclude: (count) => t`不通知 ${count} 个 Agent`,
      },
      empty: "请至少填写一个Agent。",
      many: msg`Agent最多填写 ${RULE_ITEMS_MAX} 项。`,
      invalid: "Agent列表中有过长或无效的内容。",
      exists: "该 Agent 已在列表中。",
    },
  };
  const FILTER_MODES = ["off", "include", "exclude"];
  const RULE_ITEM_LENGTH = 512;
  const CLOCK = /^(?:[01]\d|2[0-3]):[0-5]\d$/;
  const DAY_NAMES = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"];
  const DAY_ORDER = [1, 2, 3, 4, 5, 6, 0];
  const RULE_CONTROLS = [
    "filters-preset", "filters-discard", "quiet-enabled", "quiet-start", "quiet-end",
    ...DAY_ORDER.map((day) => `quiet-day-${day}`),
    ...Object.keys(RULE_FILTERS).flatMap((name) => ["mode", "items", "options", "add"].map((part) => `${name}-${part}`)),
    "workspaces-load",
  ];

  const POLICY_HINTS = {
    orca: "无人操作 Orca 或切到其他软件时计时，切回后重新计时。",
    system: "整机没有键鼠输入时计时，在任何应用中操作都会重新计时。",
    always: "不检测活跃状态，直接发送。",
    never: "停止发送所有通知。",
  };
  // worker 给出的检测支持代码。legacy 用于没有此字段的旧 worker，它只支持 Windows。
  const IDLE_PROBLEMS = {
    legacy: "当前不是 Windows 桌面版",
    platform: "当前系统不支持不活跃检测",
    session: "无法确认当前是本机 X11 或 GNOME 会话",
    wayland: "当前 Wayland 会话无法可靠检测",
    host: "无法确认 Orca 的安装位置",
    tool: "缺少检测所需的系统工具",
  };
  // 需要计时的策略：输入框 id 与快照字段。
  const POLICY_TIMERS = {
    orca: { field: "policy-orca", key: "orcaMinutes" },
    system: { field: "policy-system", key: "systemMinutes" },
  };
  const MINUTES_MAX = 120;

  const CONTENT_HINTS = {
    rules: "用本地规则从回复中提取待确认事项和结论。",
    excerpt: "按字数上限摘录回复原文，可能带出更多细节。",
  };
  // 消息内容的开关：快照字段与输入框 id。
  const CONTENT_FLAGS = {
    enabled: "content-enabled",
    prioritizeQuestion: "content-question",
    detectStatus: "content-detect",
    showSummary: "content-summary",
    showWorkspace: "content-workspace",
    showAgent: "content-agent",
    showCode: "content-code",
    showDuration: "content-duration",
    showTime: "content-time",
  };
  const TIME_ZONES = ["beijing", "local"];
  const CHARS_MIN = 50;
  const CHARS_MAX = 1000;
  const CHARS_ERROR = msg`最多字数请填写 ${CHARS_MIN} 到 ${CHARS_MAX} 的整数。`;

  const DEFAULT_PRESET = "status";
  const BUILTIN_STYLES = ["status", "session", "compact", "detail"];
  const STYLE_HINTS = {
    status: "先看状态和待确认事项，再看是哪个会话。",
    session: "先看是哪个会话，再看结果。",
    compact: "只留两行，适合手机横幅。",
    detail: "逐项列出“回复与字段”中开启的字段。",
    custom: "自行编写标题和正文。",
  };
  const STYLE_VARS = [
    "device", "session", "code", "agent", "workspace", "status", "icon",
    "detail", "duration", "time", "localTime", "event", "type", "color",
    "reply", "summary", "question", "conclusion", "topic", "replyStatus",
  ];
  // 内置样式的标题和正文各自用到的变量，与 src/style.mjs 一致。没有会话标题时可能以 Agent 或工作区代替。
  const BUILTIN_VARS = {
    status: [["status", "session", "topic", "workspace", "agent", "code"], ["reply", "workspace", "agent", "duration", "time"]],
    session: [["status", "session", "topic", "workspace", "agent", "code"], ["reply", "workspace", "agent", "duration", "time"]],
    compact: [["status", "session", "topic", "workspace", "agent", "code"], ["reply", "agent", "duration", "time"]],
    detail: [["status", "workspace", "code"], ["reply", "session", "topic", "agent", "duration", "time"]],
  };
  const VAR_FLAGS = {
    workspace: "showWorkspace", agent: "showAgent", code: "showCode", duration: "showDuration", time: "showTime",
  };
  const REPLY_VARS = ["reply", "summary", "question", "conclusion"];
  // 核对外发内容时，变量对应的说明。
  const SENT_NAMES = [
    ["状态", ["status", "icon", "detail", "event", "type", "color", "replyStatus"]],
    ["工作区", ["workspace"]], ["Agent", ["agent"]], ["会话短码", ["code"]], ["时长", ["duration", "detail"]],
    ["北京时间", ["time"]], ["电脑本地时间", ["localTime"]], ["本机别名", ["device"]], ["回复中的主题", ["topic"]],
  ];
  const TITLE_MAX = 120;
  const BODY_MAX = 1000;
  // 与 worker 的校验一致，按码点计数。
  const LABEL_MAX = 24;
  const LABEL = /^[\p{L}\p{N} _-]+$/u;
  const SAMPLE_DELAY = 250;
  const MESSAGE_TIME = 3000;
  const WAITING_TIME = 1000; // 等待确定语言的最长时间
  const LANGUAGE_MODES = ["auto", ...i18n.languages];
  const PAGE_NAMES = { rules: "规则", message: "消息", service: "服务" };
  // 子页面与所属标签。一级页面为 home-<标签>，入口为 open-<页面>。
  const VIEWS = {
    policy: "rules", filters: "rules", bot: "rules", items: "rules", commands: "rules", content: "message", style: "message",
  };
  // 入口在另一个子页面中的页面，返回时先回到那里。
  const PARENTS = { items: "bot" };
  // 需要二次确认的操作与对应的取消按钮。
  const CONFIRMS = {
    confirm: "cancel-clear",
    "style-confirm": "style-cancel-copy",
    "prefs-preview": "prefs-cancel",
    "resend-confirm": "resend-cancel",
    "auto-retry-confirm": "auto-retry-cancel",
  };
  const CONTENT_FIELD_NAMES = {
    showWorkspace: "工作区", showAgent: "Agent", showCode: "会话短码", showDuration: "时长", showTime: "北京时间",
  };
  const CONTENT_MODES = { rules: "本地规则提取", excerpt: "原文摘录" };
  const STYLE_NAMES = {
    status: "状态/待办优先", session: "会话优先", compact: "极简两行", detail: "字段明细", custom: "自定义",
  };
  const TYPE_NAMES = {
    attention: "需要处理", success: "正常结束", failure: "执行失败", cancelled: "取消", neutral: "结果未确认",
  };
  // Orca Bot 专属静音：快照字段、入口摘要与保存提示。开关为 <名称>-mute，结果为 <名称>-result。
  const BOT_MUTES = {
    replies: { key: "muteBotReplies", brief: "核心回复",
      on: "已静音核心 Bot 正常回复。", off: "已取消核心 Bot 回复静音，按全局设置提醒。" },
    workers: { key: "muteBotWorkers", brief: "Worker 结束",
      on: "已静音 Worker 结束通知。", off: "已恢复 Worker 结束通知。" },
    attention: { key: "muteBotAttention", brief: "提问与授权",
      on: "已静音 Bot 的提问与授权请求。", off: "已取消 Bot 提问与授权静音，按全局设置提醒。" },
  };
  // 八项事项通知，按页面顺序：对应的类型与入口摘要。类型只用于规则预设，与通知类型开关无关。控件为 item-<字段>。
  const ITEM_KINDS = {
    choice: { type: "attention", brief: "选择" },
    reply: { type: "attention", brief: "回复" },
    assigned: { type: "attention", brief: "转交" },
    snooze: { type: "attention", brief: "暂缓到期" },
    created: { type: "success", brief: "创建" },
    done: { type: "success", brief: "完成" },
    canceled: { type: "cancelled", brief: "已取消" },
    usage: { type: "attention", brief: "用量限制" },
  };
  const ITEM_FLAGS = [...Object.keys(ITEM_KINDS), "poll"];
  const ITEM_BASE_FLAGS = ["created", "choice", "reply", "poll"]; // 最早的开关，其余可能不存在
  const ITEM_BRIEF_MAX = 3; // 入口最多逐项列出的数量
  // 规则预设排除时的说明。各预设都含“需要处理”。
  const ITEM_EXCLUDED = {
    success: "规则预设不含“正常结束”，不通知。", cancelled: "规则预设不含“取消”，不通知。",
  };
  // worker 给出的查询状态。error 和 polling 的说明随心跳设置变化，见 itemStateText。
  const ITEM_STATES = {
    off: "未开启任何类别，不查询。", paused: "已暂停，暂不查询。", events: "等待会话更新，不定时查询。",
    polling: "", error: "",
  };
  const INTERVAL_MIN = 30;
  const INTERVAL_MAX = 3600;
  const ATTENTION_RISK = "任务可能一直等你处理，建议保持关闭。";
  const BOT_TIP = "本机查询可能返回其他工作区的正文，详情见右上角“帮助”。";

  const $ = (id) => document.getElementById(id);
  const switches = [...document.querySelectorAll("[data-key]")];
  const chips = [...document.querySelectorAll("[data-toggle]")]; // 与规则页开关共用 config
  const tabs = [...document.querySelectorAll('[role="tab"]')];
  const savebars = [...document.querySelectorAll(".savebar")];
  const helps = [...document.querySelectorAll("[data-help]")]; // 各页的“帮助”按钮

  let page = "overview";
  const opened = { rules: "", message: "" }; // 各标签当前的二级页面，空为一级
  const scrolls = new Map(); // 各页面离开时的滚动位置
  let snapshot = null;
  const statuses = new Map(); // 各提示的原文，切换语言时重新翻译
  let busy = false;
  let testing = false; // 测试通知发送中。不占用 busy，期间仍可更换或清除目标来取消
  let subscribed = false;
  let localeKnown = false; // Orca 的 hello 已到达，此后 orca.locale 才可信
  let reportedLocale = ""; // worker 已收到的 Orca 界面语言
  let stale = false; // 编辑草稿期间，已保存的目标被别处更改
  let styleStale = false; // 编辑草稿期间，已保存的样式被别处更改
  let policyStale = false; // 编辑草稿期间，已保存的策略被别处更改
  let contentStale = false; // 编辑草稿期间，已保存的消息内容设置被别处更改
  let policyBase = null; // 策略开始编辑时的原值，用于阻止旧草稿覆盖新值
  let filtersStale = false; // 编辑草稿期间，已保存的规则被别处更改
  let filtersBase = null; // 规则开始编辑时的原值，用途同 policyBase
  let quietTimer = 0;
  let messageTimer = 0;
  let muteTimer = 0;
  let botTipPending = false; // worker 已确认首次开启，提示尚未显示
  // 两处示例互相独立。job 为最近一次请求，其他响应一律丢弃。
  const draftSample = { card: "style-sample", params: draftSampleParams, job: null, timer: 0 };
  const savedSample = { card: "overview-sample", params: savedSampleParams, job: null, timer: 0 };

  const bridge = () => window.orca?.plugin;

  async function request(method, params) {
    const plugin = bridge();
    if (typeof plugin?.request !== "function") throw new Error("bridge unavailable");
    // 失败不能说明 hello 已到达，例如被限流或超时，此时仍等 theme。
    const result = await plugin.request(method, params);
    localeKnown = true; // Orca 先发 hello，再按顺序答复请求
    return result;
  }

  // Orca 的界面语言，尚不知道时为空。hello 到达前 orca.locale 会退回操作系统语言，不能使用。
  function orcaLocale() {
    const locale = localeKnown ? window.orca?.locale : "";
    return typeof locale === "string" ? locale : "";
  }

  // worker 读不到 Orca 的界面语言，由面板报告。返回新的快照，没有可报告的语言或未被接受时为 null。
  async function reportLocale() {
    const locale = orcaLocale();
    if (!locale) return null;
    const result = await request("notify.locale", { locale });
    if (result?.ok !== true) return null;
    reportedLocale = locale;
    return result.snapshot;
  }

  // textarea 会把换行统一为 LF，比较草稿前需保持一致。
  const text = (value) => (typeof value === "string" ? value.replace(/\r\n?/g, "\n") : "");

  // 单行输入框会去掉换行，标题比较前同样处理。
  const parseTemplates = (value) => ({
    title: text(value.title).replace(/\n/g, ""),
    body: text(value.body),
  });

  // 各计时策略无法检测的原因代码，可以检测时为空。未知代码按不支持处理。
  function parseIdle({ platform, idle }) {
    const code = (mode) => {
      if (!text(platform) || /^win/i.test(platform)) return "";
      if (idle === undefined) return "legacy";
      if (idle?.[mode] === "ok") return "";
      return Object.hasOwn(IDLE_PROBLEMS, idle?.[mode]) ? idle[mode] : "platform";
    };
    return Object.fromEntries(Object.keys(POLICY_TIMERS).map((mode) => [mode, code(mode)]));
  }

  const validMinutes = (value) => Number.isInteger(value) && value >= 1 && value <= MINUTES_MAX;
  const validChars = (value) => Number.isInteger(value) && value >= CHARS_MIN && value <= CHARS_MAX;

  // 旧 worker 没有此字段时为 null，规则页不可用，其他设置照常。
  function parseRules(value) {
    if (value === undefined) return null;
    const { preset, quiet } = value ?? {};
    const isFilter = (filter) => FILTER_MODES.includes(filter?.mode) && Array.isArray(filter.items)
      && filter.items.every((item) => typeof item === "string");
    if (!Object.hasOwn(RULE_PRESETS, preset) || typeof quiet?.enabled !== "boolean"
      || !CLOCK.test(quiet.start) || !CLOCK.test(quiet.end) || !Array.isArray(quiet.days)
      || !quiet.days.every((day) => DAY_ORDER.includes(day))
      || !Object.keys(RULE_FILTERS).every((name) => isFilter(value[name]))) {
      throw new Error("invalid rules snapshot");
    }
    return {
      preset,
      quiet: { enabled: quiet.enabled, start: quiet.start, end: quiet.end, days: [...quiet.days].sort() },
      ...Object.fromEntries(Object.keys(RULE_FILTERS).map((name) => (
        [name, { mode: value[name].mode, items: [...value[name].items] }]))),
      damaged: value.damaged === true,
    };
  }

  const validInterval = (value) => Number.isInteger(value) && value >= INTERVAL_MIN && value <= INTERVAL_MAX;

  // 旧 worker 没有这些字段时为 null，事项通知不可用；只缺后来新增的开关时，该项为 null。未知状态不显示。
  function parseItems({ itemSettings: saved, itemAvailable, itemState }) {
    if (!ITEM_BASE_FLAGS.every((key) => typeof saved?.[key] === "boolean") || !validInterval(saved.interval)) return null;
    return {
      ...Object.fromEntries(ITEM_FLAGS.map((key) => [key, typeof saved[key] === "boolean" ? saved[key] : null])),
      interval: saved.interval,
      available: itemAvailable === true,
      state: Object.hasOwn(ITEM_STATES, itemState) ? itemState : "",
    };
  }

  function parseSnapshot(value) {
    const missingControl = value?.control === undefined;
    if (!missingControl && (typeof value.control?.enabled !== "boolean"
      || typeof value.control.available !== "boolean"
      || typeof value.control.running !== "boolean"
      || typeof value.control.installed !== "boolean"
      || typeof value.control.error !== "string"
      || !Number.isFinite(value.control.muteUntil)
      || value.control.muteUntil < 0)) {
      throw new Error("invalid control snapshot");
    }
    if (KEYS.some((key) => typeof value?.config?.[key] !== "boolean")
      || !Object.hasOwn(POLICY_HINTS, value.policy?.mode)
      || !validMinutes(value.policy.orcaMinutes)
      || !validMinutes(value.policy.systemMinutes)
      || typeof value.policy.waitForIdle !== "boolean"
      || !Object.hasOwn(CONTENT_HINTS, value.content?.mode)
      || !validChars(value.content.maxChars)
      || Object.keys(CONTENT_FLAGS).some((key) => typeof value.content[key] !== "boolean")
      || !Object.hasOwn(PRESETS, value.target?.preset)
      || !Object.hasOwn(STYLE_HINTS, value.style?.preset)
      || BUILTIN_STYLES.some((key) => typeof value.styles?.[key]?.title !== "string"
        || typeof value.styles[key].body !== "string")) {
      throw new Error("invalid snapshot");
    }
    return {
      config: Object.fromEntries(KEYS.map((key) => [key, value.config[key]])),
      configured: value.configured === true,
      last: text(value.last).trim(),
      idle: parseIdle(value),
      // 旧 worker 没有此字段时为 null，固定用中文且不能切换。
      language: i18n.languages.includes(value.language) ? value.language : null,
      // 同上，为 null 时不能选择跟随 Orca。
      languageMode: LANGUAGE_MODES.includes(value.languageMode) ? value.languageMode : null,
      policy: {
        mode: value.policy.mode,
        orcaMinutes: value.policy.orcaMinutes,
        systemMinutes: value.policy.systemMinutes,
        waitForIdle: value.policy.waitForIdle,
      },
      rules: parseRules(value.rules),
      content: {
        mode: value.content.mode,
        maxChars: value.content.maxChars,
        ...Object.fromEntries(Object.keys(CONTENT_FLAGS).map((key) => [key, value.content[key]])),
        // 旧 worker 没有此字段且会拒绝多余项，此时不显示也不提交，消息固定为北京时间。
        ...(TIME_ZONES.includes(value.content.timeZone) && { timeZone: value.content.timeZone }),
      },
      target: {
        preset: value.target.preset,
        host: text(value.target.host),
        template: text(value.target.template),
        // 旧 worker 没有这两个字段，此时不显示标签，也不能发送测试。
        tag: typeof value.target.tag === "string" ? value.target.tag : null,
        id: text(value.target.id),
      },
      example: text(value.example),
      style: {
        preset: value.style.preset,
        device: text(value.style.device),
        devicePosition: value.style.devicePosition === "footer" ? "footer" : "title",
        keyword: text(value.style.keyword ?? "Notify"),
        ...parseTemplates(value.style),
        showTitle: value.style.showTitle !== false,
      },
      styles: Object.fromEntries(BUILTIN_STYLES.map((key) => [key, parseTemplates(value.styles[key])])),
      // 旧 worker 没有此字段时为 null，开关不可用。
      ...Object.fromEntries(Object.values(BOT_MUTES).map(({ key }) => (
        [key, typeof value[key] === "boolean" ? value[key] : null]))),
      items: parseItems(value),
      // 旧 worker 没有 control 字段时仍可使用原有面板，只把快捷命令标为不可用。
      control: missingControl ? {
        enabled: false, available: false, running: false, installed: false, error: "", muteUntil: 0,
        known: false,
      } : { ...value.control, error: text(value.control.error), known: true },
      delivery: parseDelivery(value.delivery),
      guide: parseGuide(value.guide),
    };
  }

  // worker 返回的错误已按当时的语言翻译，原样显示；没有时用面板自己的说明。
  const reported = (result, fallback) => (text(result?.error) ? { raw: text(result.error) } : fallback);

  // 同上，并统一以句号结尾。
  const sentence = (result, fallback) => (text(result?.error)
    ? { raw: text(result.error).replace(/[。.]$/, "") + t("。") } : fallback);

  // 是否含有 worker 已翻译、面板无法再翻译的文字。
  const hasRaw = (message) => typeof message?.raw === "string" || Boolean(message?.args?.some(hasRaw));

  // message 为中文原文或 msg，不能传入已翻译的文字。
  function showStatus(id, message = "", tone = "") {
    statuses.set(id, { message, tone });
    $(id).textContent = t(message);
    $(id).dataset.tone = tone;
    measure(); // 提示会改变页头或保存栏高度，随后的聚焦需要新值
    if (id !== "message") return;
    clearTimeout(messageTimer);
    if (tone === "ok") messageTimer = setTimeout(() => showStatus("message"), MESSAGE_TIME);
  }

  // 用户已离开结果所在的页面时，改在页头提示。返回是否已转到页头。
  function relay(id) {
    if (!$(id).closest("[hidden]")) return false;
    const { message, tone } = statuses.get(id) ?? {};
    showStatus("message", message, tone);
    return true;
  }

  // 跟随快照中的语言。只改写文字，不触碰输入框、焦点和展开状态；其余文字由随后的 render 更新。
  function applyLanguage() {
    const next = snapshot.language ?? i18n.languages[0];
    if (next === i18n.language()) return;
    i18n.set(next);
    clearPreview();
    clearDiagnosticsCopy();
    renewPrefsPreview();
    for (const [id, { message }] of statuses) {
      // worker 的错误无法再翻译，清除以免两种语言混在一起。
      if (hasRaw(message)) showStatus(id);
      else $(id).textContent = t(message);
    }
    if ($("bot-tip").textContent) $("bot-tip").textContent = t(BOT_TIP);
    renderDiagnostics();
    measure();
  }

  // 保存结束后聚焦结果，已移到别处的焦点不抢回。
  function settle(id, trigger) {
    if (relay(id)) return;
    const active = document.activeElement;
    if (!active || active === document.body || active === $(trigger)) $(id).focus();
  }

  // ---- 页面导航，只切换显示，不提交也不重置草稿 ----

  // 页头和保存栏高度随提示文字变化，同步给滚动定位，避免挡住聚焦的输入框。
  function measure() {
    const { style } = document.documentElement;
    style.setProperty("--top-height", `${Math.ceil($("top").offsetHeight)}px`);
    // 隐藏页面的保存栏高度为 0。
    style.setProperty("--bar-height", `${Math.ceil(Math.max(...savebars.map((bar) => bar.offsetHeight)))}px`);
  }

  const place = () => `${page}/${opened[page] ?? ""}`;

  // 不指定 view 时回到该标签上次停留的页面。fresh 从顶部开始，否则恢复滚动位置。
  function show(nextPage, view = opened[nextPage] ?? "", fresh = false) {
    const from = place();
    scrolls.set(from, window.scrollY);
    page = nextPage;
    if (Object.hasOwn(opened, page)) opened[page] = view;
    if (place() !== from) {
      // 离开页面时收起待确认的操作，避免回来后误点。
      for (const id of Object.keys(CONFIRMS)) $(id).hidden = true;
      $("bot-tip").textContent = "";
    }
    for (const tab of tabs) {
      const selected = tab.dataset.page === page;
      tab.setAttribute("aria-selected", String(selected));
      tab.tabIndex = selected ? 0 : -1;
      $(tab.getAttribute("aria-controls")).hidden = !selected;
    }
    for (const [name, owner] of Object.entries(VIEWS)) $(`view-${name}`).hidden = opened[owner] !== name;
    for (const [name, current] of Object.entries(opened)) $(`home-${name}`).hidden = current !== "";
    showBotTip();
    measure();
    window.scrollTo(0, fresh ? 0 : scrolls.get(place()) ?? 0);
    // 参数未变时不会重复请求，只补上失败的示例。
    if (page === "overview") queue(savedSample, 0);
    if (page === "message") queue(draftSample, 0);
    loadDiagnostics();
  }

  function openView(name) {
    show(VIEWS[name], name, true);
    $($(`view-${name}`).getAttribute("aria-labelledby")).focus({ preventScroll: true });
  }

  // 返回上一级页面，焦点回到对应入口。
  function closeView() {
    const name = opened[page];
    if (!name) return;
    show(page, PARENTS[name] ?? "");
    const entry = $(`open-${name}`);
    entry.focus({ preventScroll: true });
    entry.scrollIntoView({ block: "nearest" });
  }

  // 展开或收起帮助只改变显示，焦点留在按钮上。
  function setHelp(button, open) {
    button.setAttribute("aria-expanded", String(open));
    $(button.getAttribute("aria-controls")).hidden = !open;
  }

  // ---- 策略草稿，与其他草稿互不影响 ----

  const policyMode = () => $("policy-mode").querySelector("input[type=radio]:checked").value;
  const focusPolicy = () => $("policy-mode").querySelector("input[type=radio]:checked").focus();

  // 无效的分钟数读作 NaN。
  function readMinutes(field) {
    const raw = $(field).value.trim();
    const value = /^\d+$/.test(raw) ? Number(raw) : NaN;
    return validMinutes(value) ? value : NaN;
  }

  const readPolicy = () => ({
    mode: policyMode(),
    orcaMinutes: readMinutes("policy-orca"),
    systemMinutes: readMinutes("policy-system"),
    waitForIdle: $("policy-wait").checked,
  });

  // NaN 不等于任何值，因此无效输入始终视为未保存。
  const samePolicy = (a, b) => (
    a.mode === b.mode && a.orcaMinutes === b.orcaMinutes && a.systemMinutes === b.systemMinutes
    && a.waitForIdle === b.waitForIdle
  );

  const isPolicyDirty = () => Boolean(snapshot) && !samePolicy(readPolicy(), snapshot.policy);

  function clearPolicyInvalid() {
    for (const { field } of Object.values(POLICY_TIMERS)) $(field).removeAttribute("aria-invalid");
  }

  function resetPolicy() {
    $("policy-mode").querySelector(`input[value="${snapshot.policy.mode}"]`).checked = true;
    $("policy-wait").checked = snapshot.policy.waitForIdle;
    for (const { field, key } of Object.values(POLICY_TIMERS)) $(field).value = String(snapshot.policy[key]);
    policyBase = null;
    policyStale = false;
    clearPolicyInvalid();
  }

  function trackPolicyBase() {
    if (isPolicyDirty()) policyBase ??= { ...snapshot.policy };
    else {
      policyBase = null;
      policyStale = false;
    }
  }

  // ---- 免打扰与过滤草稿，与其他草稿互不影响 ----

  // 每行一项，去掉首尾空白、空行和重复项。
  const readItems = (name) => [...new Set($(`${name}-items`).value.split("\n")
    .map((line) => line.trim()).filter(Boolean))];

  const readFilters = () => ({
    preset: $("filters-preset").value,
    quiet: {
      enabled: $("quiet-enabled").checked,
      start: $("quiet-start").value,
      end: $("quiet-end").value,
      days: DAY_ORDER.filter((day) => $(`quiet-day-${day}`).checked).sort(),
    },
    ...Object.fromEntries(Object.keys(RULE_FILTERS).map((name) => (
      [name, { mode: $(`${name}-mode`).value, items: readItems(name) }]))),
  });

  // 去掉只读的 damaged，字段顺序固定，可直接比较。
  const plainRules = ({ preset, quiet, workspaces, agents }) => ({ preset, quiet, workspaces, agents });
  const sameFilters = (a, b) => JSON.stringify(plainRules(a)) === JSON.stringify(plainRules(b));
  const isFiltersDirty = () => Boolean(snapshot?.rules) && !sameFilters(readFilters(), snapshot.rules);

  function clearFiltersInvalid() {
    for (const node of document.querySelectorAll("#view-filters [aria-invalid]")) node.removeAttribute("aria-invalid");
  }

  function resetQuietFields() {
    const { start, end, days } = snapshot.rules.quiet;
    $("quiet-start").value = start;
    $("quiet-end").value = end;
    for (const day of DAY_ORDER) $(`quiet-day-${day}`).checked = days.includes(day);
  }

  const resetItems = (name) => { $(`${name}-items`).value = snapshot.rules[name].items.join("\n"); };

  function resetFilters() {
    $("filters-preset").value = snapshot.rules.preset;
    $("quiet-enabled").checked = snapshot.rules.quiet.enabled;
    resetQuietFields();
    for (const name of Object.keys(RULE_FILTERS)) {
      $(`${name}-mode`).value = snapshot.rules[name].mode;
      resetItems(name);
    }
    filtersBase = null;
    filtersStale = false;
    clearFiltersInvalid();
  }

  function quietProblem({ start, end, days }) {
    if (!CLOCK.test(start)) return { field: "quiet-start", message: "请填写开始时间。" };
    if (!CLOCK.test(end)) return { field: "quiet-end", message: "请填写结束时间。" };
    if (start === end) return { field: "quiet-end", message: "开始和结束时间不能相同。" };
    return days.length ? null : { field: "quiet-day-1", message: "请至少选择一天。" };
  }

  function itemsProblem(name, items) {
    const field = `${name}-items`;
    if (items.length > RULE_ITEMS_MAX) return { field, message: RULE_FILTERS[name].many };
    return items.some((item) => item.length > RULE_ITEM_LENGTH || /[\u0000-\u001f\u007f]/.test(item))
      ? { field, message: RULE_FILTERS[name].invalid } : null;
  }

  // 返回首个有误的可见字段，无误时返回 null。关闭的项目在关闭时已恢复有效值。
  function filtersProblem(rules) {
    const quiet = rules.quiet.enabled ? quietProblem(rules.quiet) : null;
    if (quiet) return quiet;
    for (const [name, { empty }] of Object.entries(RULE_FILTERS)) {
      const { mode, items } = rules[name];
      if (mode === "off") continue;
      if (!items.length) return { field: `${name}-items`, message: empty };
      const problem = itemsProblem(name, items);
      if (problem) return problem;
    }
    return null;
  }

  // 预设是否允许该类型。旧 worker 没有规则，一律允许。
  const presetAllows = (rules, kind) => RULE_PRESETS[rules?.preset ?? "all"].types?.includes(kind) ?? true;

  // 与 worker 的判断一致：含开始、不含结束，午夜之后仍属于开始那天。
  function inQuiet({ enabled, start, end, days }, date = new Date()) {
    if (!enabled) return false;
    const clock = [date.getHours(), date.getMinutes()].map((value) => String(value).padStart(2, "0")).join(":");
    const today = date.getDay();
    if (start < end) return days.includes(today) && clock >= start && clock < end;
    return (days.includes(today) && clock >= start) || (days.includes((today + 6) % 7) && clock < end);
  }

  const quietRange = ({ start, end }) => (end < start ? t`${start} 至次日 ${end}` : t`${start} 至 ${end}`);

  function quietHint(quiet) {
    if (!quiet.enabled) return t("在固定时段内不发送通知，适合夜间休息。");
    if (quietProblem(quiet)) return t("按电脑本地时间计算。");
    const days = quiet.days.length === 7 ? t("每天")
      : DAY_ORDER.filter((day) => quiet.days.includes(day)).map((day) => t(DAY_NAMES[day])).join(t("、"));
    return [
      t`${days} ${quietRange(quiet)} 不发送，按电脑本地时间，到结束时刻恢复，不补发。`,
      quiet.end < quiet.start && t("星期按开始那天计算。"),
    ].filter(Boolean).join(i18n.gap());
  }

  function renderFilters() {
    const { rules } = snapshot;
    $("filters-unsupported").hidden = rules !== null;
    $("filters-damaged").hidden = !rules?.damaged;
    const draft = readFilters();
    const dirty = isFiltersDirty();
    $("quiet-fields").hidden = !draft.quiet.enabled;
    $("quiet-hint").textContent = quietHint(draft.quiet);
    for (const [name, words] of Object.entries(RULE_FILTERS)) {
      const { mode } = draft[name];
      $(`${name}-fields`).hidden = mode === "off";
      $(`${name}-hint`).textContent = t(mode === "off" ? "不按此项过滤。" : words[mode]);
    }
    $("filters-state").textContent = t(!rules ? "版本不支持"
      : dirty ? "未保存" : rules.damaged ? "需要重新保存" : "已保存");
    $("filters-state").dataset.tone = !rules || dirty || rules.damaged ? "warn" : "ok";
    $("filters-discard").hidden = !dirty;
    $("filters-stale-note").hidden = busy || !filtersStale || !dirty;

    const parts = rules ? [
      t(RULE_PRESETS[rules.preset].name),
      rules.quiet.enabled && t`免打扰 ${quietRange(rules.quiet)}`,
      ...Object.entries(RULE_FILTERS).map(([name, { brief }]) => rules[name].mode !== "off"
        && brief[rules[name].mode](rules[name].items.length)),
    ].filter(Boolean) : [];
    $("filters-entry").textContent = !rules ? t("当前版本不支持")
      : rules.damaged ? t("读取失败，已暂停发送") : parts.join(" · ") || t("未开启");
    $("filters-entry").dataset.tone = rules?.damaged ? "warn" : "";
    scheduleQuiet();
  }

  // 免打扰开启时每分钟更新一次“当前不会发送”的说明，不发出请求。
  function scheduleQuiet() {
    clearTimeout(quietTimer);
    if (!snapshot.rules?.quiet.enabled) return;
    quietTimer = setTimeout(render, 60_000 - (Date.now() % 60_000) + 50);
  }

  // ---- 事项通知的间隔草稿，开关为即时保存，没有草稿 ----

  // 无效的秒数读作 NaN。
  function readInterval() {
    const raw = $("item-interval").value.trim();
    const value = /^\d+$/.test(raw) ? Number(raw) : NaN;
    return validInterval(value) ? value : NaN;
  }

  const isIntervalDirty = () => Boolean(snapshot?.items) && readInterval() !== snapshot.items.interval;

  function resetInterval() {
    $("item-interval").value = String(snapshot.items.interval);
    $("item-interval").removeAttribute("aria-invalid");
  }

  // ---- 消息内容草稿，与其他草稿互不影响 ----

  // 无效的字数读作 NaN。
  function readMaxChars() {
    const raw = $("content-max").value.trim();
    const value = /^\d+$/.test(raw) ? Number(raw) : NaN;
    return validChars(value) ? value : NaN;
  }

  const readContent = () => ({
    mode: $("content-mode").value,
    maxChars: readMaxChars(),
    ...Object.fromEntries(Object.entries(CONTENT_FLAGS).map(([key, id]) => [key, $(id).checked])),
    ...(snapshot?.content.timeZone && { timeZone: $("content-zone").value }),
  });

  // 与策略相同，NaN 始终视为未保存。
  const sameContent = (a, b) => (
    a.mode === b.mode && a.maxChars === b.maxChars && a.timeZone === b.timeZone
      && Object.keys(CONTENT_FLAGS).every((key) => a[key] === b[key])
  );

  const isContentDirty = () => Boolean(snapshot) && !sameContent(readContent(), snapshot.content);

  // 两个开关都开启才会读取回复。
  const readsReply = (content) => content.enabled && content.showSummary;

  // 已选的内置样式字段，时间按实际使用的标准标注。
  const chosenFields = (content) => Object.keys(CONTENT_FIELD_NAMES).filter((key) => content[key])
    .map((key) => t(key === "showTime" && content.timeZone === "local" ? "电脑本地时间" : CONTENT_FIELD_NAMES[key]));

  function resetContent() {
    $("content-mode").value = snapshot.content.mode;
    $("content-max").value = String(snapshot.content.maxChars);
    for (const [key, id] of Object.entries(CONTENT_FLAGS)) $(id).checked = snapshot.content[key];
    $("content-zone").value = snapshot.content.timeZone ?? "beijing";
    contentStale = false;
    $("content-max").removeAttribute("aria-invalid");
    clearPreview();
  }

  // ---- 目标草稿 ----

  const draftTag = () => $("tag").value.trim();
  const usesTag = () => $("preset").value === "apprise" && snapshot.target.tag !== null;

  function isDirty() {
    if (!snapshot) return false;
    const { preset, template, tag } = snapshot.target;
    return $("preset").value !== preset
      || (usesTag() && draftTag() !== tag)
      || $("url").value.trim() !== ""
      || $("headers").value.trim() !== ""
      || ($("preset").value === "custom" && $("template").value !== template);
  }

  const needsUrl = () => stale || !snapshot.configured || $("preset").value !== snapshot.target.preset;

  // 非自定义格式不使用模板，沿用已保存的值。
  const draftTemplate = () => (
    $("preset").value === "custom" ? $("template").value : snapshot.target.template
  );

  function clearInvalid() {
    for (const id of FIELDS) $(id).removeAttribute("aria-invalid");
  }

  function clearPreview() {
    showStatus("preview-result");
    $("preview-body").textContent = "";
    $("preview-body").hidden = true;
  }

  function resetForm() {
    $("preset").value = snapshot.target.preset;
    $("template").value = snapshot.target.template;
    $("tag").value = snapshot.target.tag ?? "";
    $("url").value = "";
    $("headers").value = "";
    stale = false;
    clearInvalid();
    clearPreview();
  }

  function invalid(field, message) {
    $(field).setAttribute("aria-invalid", "true");
    showStatus("target-result", message, "error");
    $(field).focus();
    return null;
  }

  function urlError(raw) {
    let url;
    try {
      url = new URL(raw);
    } catch {
      return "地址格式无效，请填写完整的 HTTPS 地址。";
    }
    if (url.protocol !== "https:") return "只支持 HTTPS 地址。";
    if (url.username || url.password) return "地址中不能包含用户名或密码，请改用请求头。";
    if (raw.includes("#") || raw.includes("\\") || url.href !== raw.replace(/^(https:\/\/[^/?]+)(?=\?|$)/, "$1/")) {
      return "请使用规范 HTTPS 地址，域名小写，省略默认端口，不含片段。";
    }
    return "";
  }

  // 返回 CONFIG_ERRORS 的代码，无误时为空。禁用名称、重复和长度由 worker 检查。
  function headersError(raw) {
    let value;
    try {
      value = JSON.parse(raw);
    } catch {
      return "headers-format";
    }
    if (!value || typeof value !== "object" || Array.isArray(value)
      || Object.values(value).some((item) => typeof item !== "string")) return "headers-format";
    if (Object.keys(value).some((name) => !/^[!#$%&'*+.^_`|~0-9a-z-]+$/i.test(name))) return "headers-name";
    return Object.values(value).some((item) => !/^[\x20-\x7e]*$/.test(item)) ? "headers-value" : "";
  }

  function readTarget() {
    clearInvalid();
    const preset = $("preset").value;
    const url = $("url").value.trim();
    const headers = $("headers").value.trim();
    const target = { preset, template: draftTemplate() };

    if (usesTag()) {
      const tag = draftTag();
      if ([...tag].length > TAG_MAX || (tag && !TAG.test(tag))) {
        return invalid("tag", TAG_ERROR);
      }
      target.tag = tag;
    }

    if (url) {
      const error = urlError(url);
      if (error) return invalid("url", error);
      target.url = url;
    } else if (needsUrl()) {
      return invalid("url", "请填写目标地址。");
    }

    const headersCode = headers && headersError(headers);
    if (headersCode) return invalid("headers", CONFIG_ERRORS[headersCode]);
    if (headers || url) target.headers = headers || "{}";

    if (preset === "custom" && !target.template.trim()) {
      return invalid("template", "请填写 JSON 模板。");
    }
    return target;
  }

  // ---- 样式草稿，与目标草稿互不影响 ----

  const readStyle = () => ({
    preset: $("style-preset").value,
    title: $("style-title").value,
    body: $("style-body").value,
    showTitle: $("style-show-title").checked,
    device: $("style-device").value.trim(),
    devicePosition: $("style-position").value,
    keyword: $("style-keyword").value.trim(),
  });

  const sameTemplates = (a, b) => a.title === b.title && a.body === b.body;
  const sameStyle = (a, b) => (
    a.preset === b.preset && a.showTitle === b.showTitle && sameTemplates(a, b)
    && a.device === b.device && a.devicePosition === b.devicePosition && a.keyword === b.keyword
  );

  const isStyleDirty = () => Boolean(snapshot) && !sameStyle(readStyle(), snapshot.style);

  // 内置样式不使用自定义文字，改用已保存的值，避免未完成的草稿影响预览。
  function previewStyle() {
    const style = readStyle();
    if (style.preset === "custom") return style;
    return { ...style, title: snapshot.style.title, body: snapshot.style.body };
  }

  function templateError(value, name, max) {
    if (value.length > max) return msg`${name}最多 ${max} 字。`;
    const rest = value.replace(/\{\{([a-zA-Z]+)\}\}/g, (match, key) => (STYLE_VARS.includes(key) ? " " : match));
    if (/\{\{|\}\}/.test(rest)) return msg`${name}中有无法识别的变量，请对照样式变量列表。`;
    if (/[a-z][a-z\d+.-]*:\/\/|\bwww\.|\]\(|javascript:|<[a-z/!]/i.test(rest)) {
      return msg`${name}中不能包含脚本或链接。`;
    }
    return "";
  }

  // 别名和关键词对内置、自定义样式都生效。返回首个有误的字段，无误时返回 null。
  function labelProblem({ device, keyword }) {
    const checks = [["style-device", device, msg("本机别名")], ["style-keyword", keyword, msg("服务关键词")]];
    for (const [field, value, name] of checks) {
      if ([...value].length > LABEL_MAX || (value && !LABEL.test(value))) {
        return { field, message: msg`${name}限 ${LABEL_MAX} 字，仅支持文字、数字、空格、短横线和下划线。` };
      }
    }
    return null;
  }

  // 检查标题和正文模板，返回值同上。
  function styleProblem({ preset, title, body }) {
    const checks = [
      ["style-title", title, msg("标题"), TITLE_MAX], ["style-body", body, msg("正文"), BODY_MAX],
    ];
    for (const [field, value, name, max] of checks) {
      const message = preset === "custom" && !value.trim()
        ? msg`请填写${name}模板。`
        : templateError(value, name, max);
      if (message) return { field, message };
    }
    return null;
  }

  function clearStyleInvalid() {
    for (const id of ["style-device", "style-keyword", "style-title", "style-body"]) {
      $(id).removeAttribute("aria-invalid");
    }
  }

  function resetStyle() {
    const { preset, title, body, showTitle } = snapshot.style;
    $("style-device").value = snapshot.style.device;
    $("style-position").value = snapshot.style.devicePosition;
    $("style-keyword").value = snapshot.style.keyword;
    $("style-preset").value = preset;
    $("style-title").value = title;
    $("style-body").value = body;
    $("style-show-title").checked = showTitle;
    $("style-confirm").hidden = true;
    styleStale = false;
    clearStyleInvalid();
    clearPreview();
  }

  // ---- 即时示例 ----

  // 消息页：反映当前草稿。
  function draftSampleParams() {
    return {
      style: previewStyle(),
      kind: $("style-kind").value,
      missing: $("style-missing").checked,
      content: readContent(),
      replyExample: $("style-reply").value,
    };
  }

  // 概览：只用已保存的设置，展示第一个已开启的类型。
  function savedSampleParams() {
    return {
      style: snapshot.style,
      kind: KEYS.slice(1).find((key) => snapshot.config[key]) ?? "attention",
      missing: false,
      content: snapshot.content,
      replyExample: "question",
    };
  }

  function showSampleError({ card }, message, canRetry = false) {
    $(card).dataset.outdated = "true";
    $(`${card}-retry`).hidden = !canRetry;
    showStatus(`${card}-result`, message, "error");
  }

  // 参数未变时不重复请求，后台推送因此不会引起多余刷新。
  function queue(sampler, delay) {
    if (!snapshot) return;
    const params = sampler.params();
    const key = JSON.stringify([params, snapshot.styles, snapshot.language]); // 示例由 worker 按当前语言生成
    if (sampler.job?.key === key) return;
    const job = { key, params };
    sampler.job = job;
    clearTimeout(sampler.timer);
    sampler.timer = setTimeout(() => loadSample(sampler, job), delay);
  }

  const queueSample = (delay = SAMPLE_DELAY) => queue(draftSample, delay);

  async function loadSample(sampler, job) {
    const { params } = job;
    if (Number.isNaN(params.content.maxChars)) {
      showSampleError(sampler, CHARS_ERROR);
      return;
    }
    const problem = labelProblem(params.style)
      ?? (params.style.preset === "custom" ? styleProblem(params.style) : null);
    if (problem) {
      showSampleError(sampler, problem.message);
      return;
    }
    try {
      const result = await request("notify.sample", params);
      if (sampler.job !== job) return;
      if (result?.ok !== true || typeof result.title !== "string" || typeof result.body !== "string") {
        showSampleError(sampler, reported(result, "无法生成示例，请检查模板。"));
        return;
      }
      const card = $(sampler.card);
      const retry = $(`${sampler.card}-retry`);
      const color = text(result.color);
      $(`${sampler.card}-title`).textContent = result.title;
      $(`${sampler.card}-body`).textContent = result.body;
      if (CSS.supports("color", color)) card.style.setProperty("--sample-color", color);
      else card.style.removeProperty("--sample-color");
      card.dataset.outdated = "false";
      card.hidden = false;
      if (document.activeElement === retry) card.focus();
      retry.hidden = true;
      showStatus(`${sampler.card}-result`);
    } catch {
      if (sampler.job !== job) return;
      sampler.job = null;
      showSampleError(sampler, "示例生成失败，请重试。", true);
    }
  }

  // ---- 渲染 ----

  function updateControls() {
    const locked = busy || !snapshot;
    for (const control of [...switches, ...chips]) control.disabled = locked;
    for (const id of LOCKABLE) $(id).disabled = locked;
    for (const [name, { key }] of Object.entries(BOT_MUTES)) {
      $(`${name}-mute`).disabled = locked || snapshot[key] === null;
    }
    const items = snapshot?.items;
    // 平台不支持时仍可关闭已开启的项目。间隔只在心跳开启时有效。
    for (const key of ITEM_FLAGS) {
      $(`item-${key}`).disabled = locked || !items || items[key] === null || !(items.available || items[key]);
    }
    const intervalLocked = locked || !items?.available || !items.poll;
    $("item-interval").disabled = intervalLocked;
    $("item-interval-save").disabled = intervalLocked || !isIntervalDirty();
    $("item-interval-discard").disabled = locked;
    $("language").disabled = locked || snapshot.language === null;
    $("save").disabled = locked || !isDirty();
    const style = readStyle();
    $("style-position").disabled = locked || !style.device || aliasPlaced(style);
    $("style-save").disabled = locked || !isStyleDirty();
    $("policy-save").disabled = locked || !isPolicyDirty();
    $("content-save").disabled = locked || !isContentDirty();
    const rulesLocked = locked || !snapshot.rules;
    for (const id of RULE_CONTROLS) $(id).disabled = rulesLocked;
    // 已损坏的规则无需修改也能重新保存。
    $("filters-save").disabled = rulesLocked || !(isFiltersDirty() || snapshot.rules.damaged);
    // 只有会读取回复的正常结束事件才有回复可模拟。
    const canSimulate = readsReply(readContent()) && $("style-kind").value === "success";
    $("style-reply").disabled = locked || !canSimulate;
    $("style-reply-hint").hidden = canSimulate;
    $("sample-summary").textContent = sampleSummary(canSimulate);
    $("style-default").disabled = locked
      || ($("style-preset").value === DEFAULT_PRESET && $("style-show-title").checked);
    const control = snapshot?.control;
    const canControl = !locked && control?.known && control.available;
    // 已开启的控制随时可以关闭，工具缺失或平台不支持时也一样。
    $("control-enabled").disabled = locked || !control.known
      || !(control.enabled || (canControl && control.installed));
    $("control-check").disabled = !canControl;
    const canUnmute = !locked && control?.known && isMuted(control);
    for (const id of ["header-unmute", "overview-unmute", "rules-unmute"]) {
      $(id).disabled = !canUnmute;
    }
    $("retry").disabled = busy;
    $("panel").setAttribute("aria-busy", String(busy));
    renderDrafts();
    if (snapshot) {
      renderTest();
      renderGuide();
    }
    renderDelivery();
    renderReview();
  }

  // 不能发送测试的原因，可以发送时为空。总开关、类型、策略和静音都不影响手动测试。
  function testProblem() {
    if (!snapshot.configured) return "请先保存消息服务，再发送测试。";
    if (!snapshot.target.id) return "当前插件版本不支持发送测试，请更新 Notify Bridge。";
    if (isDirty()) return "服务有未保存的修改，请先保存或放弃，再发送测试。";
    return "";
  }

  function renderTest() {
    const { host, preset, template } = snapshot.target;
    const problem = testProblem();
    $("test-hint").textContent = problem ? t(problem)
      : t`点击后立即联网，向 ${host} 发送一条模拟通知。总开关关闭或静音时也会发送。`;
    $("test-hint").dataset.tone = problem && snapshot.configured ? "warn" : "";
    const notes = problem ? [] : [
      (isStyleDirty() || isContentDirty()) && "“消息”页有未保存的修改，测试仍使用已保存的设置。",
      preset === "custom" && !MARKED_VAR.test(template)
        && "模板没有使用标题、正文等文字变量，消息中可能看不到“模拟测试”标记。",
    ].filter(Boolean);
    $("test-note").textContent = notes.map((note) => t(note)).join("").trim();
    $("test-note").hidden = !notes.length;
    $("test-send").disabled = busy || Boolean(problem);
    // 发送期间保留按钮焦点，只标记为不可用，重复点击由 sendTest 忽略。
    $("test-send").setAttribute("aria-disabled", String(testing));
  }

  // 收起模拟条件时，仍能看到当前选择。
  function sampleSummary(canSimulate) {
    const label = (id) => $(id).selectedOptions[0].textContent.replace(/\s*[（(].*$/, "");
    const reply = canSimulate ? label("style-reply") : t("不含回复");
    return [
      label("style-kind"),
      $("style-kind").value === "success" && reply,
      $("style-missing").checked && t("无标题"),
    ].filter(Boolean).join(" · ");
  }

  // 在标签和入口上标出未保存的页面，切页后仍能看到。
  function renderDrafts() {
    const views = {
      policy: isPolicyDirty(), filters: isFiltersDirty(), items: isIntervalDirty(),
      content: isContentDirty(), style: isStyleDirty(),
    };
    for (const [name, value] of Object.entries(views)) $(`draft-${name}`).hidden = !value;
    for (const id of ["draft-bot", "draft-interval"]) $(id).hidden = !views.items;
    $("item-interval-discard").hidden = !views.items;
    $("bot-content-draft").hidden = !views.content;
    const dirty = {
      rules: views.policy || views.filters || views.items,
      message: views.content || views.style,
      service: isDirty(),
    };
    for (const page of Object.keys(PAGE_NAMES)) $(`dirty-${page}`).hidden = !dirty[page];
    const names = Object.keys(PAGE_NAMES).filter((page) => dirty[page]).map((page) => t(PAGE_NAMES[page]));
    $("overview-drafts").hidden = !names.length;
    $("overview-drafts").textContent = names.length
      ? t`${names.join(t("、"))}页有未保存的修改。` : "";
  }

  function renderPolicy() {
    const mode = policyMode();
    const dirty = isPolicyDirty();
    for (const [key, { field }] of Object.entries(POLICY_TIMERS)) $(`${field}-field`).hidden = key !== mode;
    $("policy-wait-field").hidden = !Object.hasOwn(POLICY_TIMERS, mode);
    $("policy-wait-hint").textContent = t($("policy-wait").checked
      ? "未满时等待剩余时间，期间恢复活跃则取消。"
      : "事件发生时未满时长就跳过，之后不补发。");
    const problem = snapshot.idle[mode];
    $("policy-hint").textContent = [t(POLICY_HINTS[mode]),
      problem && t`${t(IDLE_PROBLEMS[problem])}，选择此策略不会发送。`].filter(Boolean).join(i18n.gap());
    $("policy-state").textContent = t(dirty ? "未保存" : "已保存");
    $("policy-state").dataset.tone = dirty ? "warn" : "ok";
    $("policy-discard").hidden = !dirty;
    $("policy-stale-note").hidden = busy || !policyStale || !dirty;
    $("policy-always").hidden = mode === "always";
  }

  function contentHint(content) {
    if (!content.enabled) return "";
    if (!content.showSummary) return "“显示回复与待处理内容”已关闭，不会读取回复。";
    return CONTENT_HINTS[content.mode];
  }

  function renderContent() {
    const content = readContent();
    const dirty = isContentDirty();
    $("content-reply-fields").hidden = !content.enabled;
    // 两个开关任一关闭时，提取选项都不会生效。
    $("content-extract-fields").hidden = !readsReply(content);
    $("content-hint").textContent = t(contentHint(content));
    $("content-hint").hidden = !content.enabled;
    const chosen = chosenFields(content);
    $("content-fields-list").textContent = chosen.join(t("、")) || t("未选择字段");
    $("content-fields-count").textContent = t`已选 ${chosen.length} / ${Object.keys(CONTENT_FIELD_NAMES).length}`;
    $("content-zone-field").hidden = !content.showTime || !content.timeZone;
    $("content-state").textContent = t(dirty ? "未保存" : "已保存");
    $("content-state").dataset.tone = dirty ? "warn" : "ok";
    $("content-discard").hidden = !dirty;
    $("content-stale-note").hidden = busy || !contentStale || !dirty;
  }

  const isMuted = (control = snapshot?.control) => control?.muteUntil > Date.now();

  function localTime(value) {
    return new Intl.DateTimeFormat(i18n.locale(), {
      year: "numeric", month: "short", day: "numeric", hour: "2-digit", minute: "2-digit",
    }).format(new Date(value));
  }

  const muteText = (control = snapshot.control) => (
    isMuted(control) ? t`静音至 ${localTime(control.muteUntil)}（电脑本地时间）` : t("当前未静音")
  );

  function scheduleMuteExpiry() {
    clearTimeout(muteTimer);
    muteTimer = 0;
    const left = snapshot.control.muteUntil - Date.now();
    if (left <= 0) return;
    muteTimer = setTimeout(() => render(), Math.min(left + 50, 2_147_483_647));
  }

  function renderMute() {
    const muted = isMuted();
    const description = muteText();
    $("header-unmute").hidden = !muted;
    $("overview-mute").hidden = !muted;
    $("overview-mute-until").textContent = description;
    $("mute").hidden = !muted;
    $("mute-state").textContent = t(muted ? "已静音" : "未静音");
    $("mute-state").dataset.tone = muted ? "warn" : "ok";
    $("mute-description").textContent = muted ? t`${description}，到时自动恢复。` : description;
    scheduleMuteExpiry();
  }

  // 与快照无关，读取设置前和失败时也须随语言更新。
  function renderCopyButtons() {
    const directCopy = window.isSecureContext && typeof navigator.clipboard?.writeText === "function";
    for (const button of document.querySelectorAll("[data-copy-command]")) {
      button.textContent = t(directCopy ? "复制" : "选中");
      button.setAttribute("aria-label", t`复制 ${button.previousElementSibling.dataset.command}`);
    }
  }

  function renderControl() {
    const control = snapshot.control;
    const state = t(!control.known ? "版本不支持"
      : !control.available ? "本机不可用"
        : !control.installed ? (control.error ? "工具不可用" : "未安装")
          : !control.enabled ? "控制已关闭"
            : control.running ? "已连接" : "待检查");
    $("commands-entry").textContent = control.known && control.available && control.installed
      ? t`已安装 · ${state}` : state;
    $("control-state").textContent = state;
    $("control-state").dataset.tone = control.running ? "ok"
      : control.error || !control.available ? "warn" : "";
    $("control-description").textContent = t(!control.known
      ? "当前插件版本未提供快捷命令，请更新 Notify Bridge。"
      : !control.available
        ? "快捷命令仅支持 Windows 桌面版，不影响通知。"
        : !control.installed ? "控制工具为可选下载，不安装不影响通知。安装后点击“重新检测”。"
          : !control.enabled ? "开启下方开关后才能使用快捷命令。"
            : control.running ? "" : "点击“重新检测”检查与 Orca 的连接。");
    $("control-error").hidden = !control.error;
    $("control-error").textContent = control.error;
    $("control-enabled").checked = control.enabled;
  }

  // 页头和概览只反映已保存的设置，不受草稿影响。
  const timerUnsupported = ({ idle, policy }) => Boolean(idle[policy.mode]);

  // 已保存的策略无法检测时的说明，只推荐当前环境确实可用的替代策略。
  function renderPlatformNotes() {
    const { idle, policy } = snapshot;
    const unsupported = timerUnsupported(snapshot);
    const problem = unsupported ? t(IDLE_PROBLEMS[idle[policy.mode]]) : "";
    const useSystem = policy.mode === "orca" && !idle.system;
    $("platform-note").hidden = !unsupported;
    $("platform-text").textContent = problem && (useSystem
      ? t`${problem}，已保存的不活跃策略不会发送通知。可改用“操作系统不活跃时发送”或“永远发送”，保存后生效。`
      : t`${problem}，已保存的不活跃策略不会发送通知。可改用“永远发送”，保存后生效。`);
    $("review-platform").textContent = problem && t`${problem}，已保存的不活跃策略不会发送。`;
  }

  const chosenItems = (items) => Object.keys(ITEM_KINDS).filter((key) => items?.[key]);

  // 是否有已开启且规则预设允许的事项通知。
  const itemsAllowed = ({ items, rules }) => Boolean(items?.available)
    && chosenItems(items).some((key) => presetAllows(rules, ITEM_KINDS[key].type));

  // 当前设置下不会发送的首要原因，会发送时为空。通知类型开关只管会话，判断事项时 sessions 为 false。
  function silence({ config, configured, policy, idle, control, rules }, sessions = true) {
    if (!configured) return t("尚未配置消息服务，不会发送");
    if (!config.enabled) return t("总开关已关闭，不会发送");
    if (policy.mode === "never") return t("策略为永远不发送");
    if (sessions && !KEYS.slice(1).some((key) => config[key])) return t("未开启任何通知类型，不会发送");
    if (timerUnsupported({ idle, policy })) return t`${t(IDLE_PROBLEMS[idle[policy.mode]])}，此策略不会发送`;
    if (isMuted(control)) return t`${muteText(control)}，暂不发送`;
    if (rules?.damaged) return t("免打扰与过滤规则读取失败，已暂停发送");
    if (sessions && !KEYS.slice(1).some((key) => config[key] && presetAllows(rules, key))) {
      return t`规则预设为“${t(RULE_PRESETS[rules.preset].name)}”，对应的通知类型未开启，不会发送`;
    }
    if (rules && inQuiet(rules.quiet)) return t`免打扰时段（${quietRange(rules.quiet)}），暂不发送`;
    return "";
  }

  // 会发送时，提醒还有规则在起作用。
  function rulesNote({ rules }) {
    const active = rules && (rules.preset !== "all" || rules.quiet.enabled
      || Object.keys(RULE_FILTERS).some((name) => rules[name].mode !== "off"));
    return active ? t("已启用免打扰与过滤规则") : "";
  }

  function conditionText({ mode, orcaMinutes, systemMinutes }) {
    if (mode === "orca") return t`Orca 不活跃 ${orcaMinutes} 分钟`;
    if (mode === "system") return t`系统不活跃 ${systemMinutes} 分钟`;
    return t(mode === "always" ? "永远发送" : "永远不发送");
  }

  function renderOverview() {
    const { config, configured, last, policy, target } = snapshot;
    const reason = silence(snapshot, !itemsAllowed(snapshot)); // 会话类型全关时，事项仍会通知
    const format = t(PRESETS[target.preset]);
    const state = t(config.enabled ? "已开启" : "已关闭");
    const detail = isMuted() ? muteText() : !configured ? t("未配置服务")
      : config.enabled && reason ? t("当前不会发送") : format;
    $("summary").textContent = `${state} · ${detail}`;
    $("summary").dataset.state = !config.enabled ? "off" : reason ? "warn" : "on";

    $("setup").hidden = configured || snapshot.guide?.status === "active";
    $("overview-condition").textContent = conditionText(policy);
    $("overview-reason").textContent = reason || [policy.mode === "always" ? ""
      : t(policy.waitForIdle ? "达到条件后发送" : "未满时长就跳过，不补发"), rulesNote(snapshot)].filter(Boolean).join(" · ");
    $("overview-reason").dataset.tone = reason ? "warn" : "";
    for (const chip of chips) chip.setAttribute("aria-pressed", String(config[chip.dataset.toggle]));
    $("types-count").textContent = t`已开 ${chips.filter((chip) => config[chip.dataset.toggle]).length} / ${chips.length}`;
    $("current-target").textContent = configured ? format : t("尚未配置");
    $("current-host").textContent = configured ? target.host : "";
    $("last").textContent = last || t("暂无记录"); // worker 已按当前语言给出
    $("saved-target").textContent = configured ? t`已保存：${[format, target.host].filter(Boolean).join(" · ")}` : "";
  }

  // 一级页面的入口摘要，只反映已保存的设置。
  function renderEntries() {
    const { policy, content, style, config } = snapshot;
    const timed = Object.hasOwn(POLICY_TIMERS, policy.mode);
    const unsupported = timerUnsupported(snapshot);
    $("policy-entry").textContent = [
      timed ? t`${conditionText(policy)}后发送` : conditionText(policy),
      unsupported ? t("当前环境无法检测") : timed && !policy.waitForIdle && t("不补发"),
    ].filter(Boolean).join(" · ");
    $("policy-entry").dataset.tone = unsupported ? "warn" : "";

    const mutes = Object.values(BOT_MUTES);
    const muted = mutes.filter(({ key }) => snapshot[key]).map(({ brief }) => t(brief));
    // Worker 已静音时，“正常结束”关闭意味着核心 Bot 的回复也收不到。
    const noReply = snapshot.muteBotWorkers && !config.success;
    let bot = t("跟随全局通知设置");
    if (mutes.every(({ key }) => snapshot[key] === null)) bot = t("当前版本不支持");
    else if (muted.length) bot = t`已静音：${muted.join(t("、"))}` + (noReply ? t(" · 正常结束已关闭") : "");
    if (snapshot.items?.available && chosenItems(snapshot.items).length) bot += t(" · 事项通知已开启");
    $("bot-entry").textContent = bot;
    $("bot-entry").dataset.tone = noReply || snapshot.muteBotAttention ? "warn" : "";

    const reply = readsReply(content)
      ? t`${t(CONTENT_MODES[content.mode])} · 最多 ${content.maxChars} 字` : t("不读取回复");
    const fields = chosenFields(content);
    $("content-entry").textContent = reply;
    $("bot-content-entry").textContent = `${reply} · ${style.preset === "custom"
      ? t("字段由自定义模板决定") : t`字段：${fields.join(t("、")) || t("无")}`}`;
    $("style-entry").textContent = `${t(STYLE_NAMES[style.preset])} · ${
      style.device ? t`本机别名「${style.device}」` : t("未设别名")}`;
  }

  const varsIn = (source) => [...source.matchAll(/\{\{([a-zA-Z]+)\}\}/g)].map((match) => match[1]);

  // 请求体实际用到的变量：自定义样式和自定义 JSON 看模板，内置样式看字段开关。
  function sentVars({ content, style, target }) {
    const sendsBuiltin = (name) => (Object.hasOwn(VAR_FLAGS, name) ? content[VAR_FLAGS[name]]
      : style.showTitle || !["session", "topic"].includes(name));
    const [title, body] = style.preset === "custom" ? [varsIn(style.title), varsIn(style.body)]
      : BUILTIN_VARS[style.preset].map((names) => names.filter(sendsBuiltin)
        .map((name) => (name === "time" && content.timeZone === "local" ? "localTime" : name)));
    if (style.device && !aliasPlaced(style)) (style.devicePosition === "footer" ? body : title).push("device");
    if (Object.hasOwn(SERVICES, target.preset)) return new Set([...title, ...body]);
    if (target.preset !== "custom") return new Set(["type", ...title, ...body]); // 类型或颜色始终附带
    const names = varsIn(target.template);
    return new Set([...names, ...(names.includes("title") ? title : []), ...(names.includes("body") ? body : [])]);
  }

  // 已保存的样式和请求体是否会带上回复内容。
  function carriesReply(state) {
    if (!readsReply(state.content)) return false;
    const sent = sentVars(state);
    return REPLY_VARS.some((name) => sent.has(name));
  }

  // 会原样发出的固定文字来自哪里，只说明来源，不显示内容。
  function literalSources({ style, target }) {
    const json = target.preset === "custom";
    const names = json ? varsIn(target.template) : ["title", "body"];
    const used = ["title", "body"].filter((name) => names.includes(name));
    const hasText = (name) => style[name].replace(/\{\{[a-zA-Z]+\}\}/g, "").trim() !== "";
    return [
      json && "JSON 模板中的固定内容",
      style.preset === "custom" && used.some(hasText) && "自定义样式中的文字",
      style.keyword && used.includes("body") && "服务关键词",
    ].filter(Boolean);
  }

  // 隐藏元素仍会被 aria-describedby 读出，因此同时清空文字。
  function showReviewLine(id, value) {
    $(id).textContent = value;
    $(id).hidden = !value;
  }

  // 逐项说明会外发的内容。保存前按目标草稿列出，引导开启前按已保存的设置列出。
  function sentLines(state) {
    const { content, style, target } = state;
    const sent = sentVars(state);
    const hasTopic = style.showTitle && readsReply(content);
    const absent = (name) => (name === "device" && !style.device) || (name === "topic" && !hasTopic);
    const fields = SENT_NAMES.filter(([, names]) => names.some((name) => sent.has(name) && !absent(name)))
      .map(([label]) => t(label));
    const literals = literalSources(state).map((source) => t(source));
    return {
      fields: t`字段：${fields.join(t("、")) || t("仅模板中的固定文字")}。`,
      session: t(!sent.has("session") ? "会话标题：不发送。"
        : style.showTitle ? "会话标题：发送，历史标题可能含首条消息的片段。"
          : "会话标题：不发送，以 Agent 或工作区名代替。"),
      reply: !readsReply(content) ? t("回复：不读取。")
        : carriesReply(state)
          ? t`回复：${t(CONTENT_MODES[content.mode])}，最多 ${content.maxChars} 字，可能含待回答的问题和授权标题，过滤可能遗漏敏感信息。`
          : t("回复：会在本机读取，当前模板不发送正文。"),
      // 旧 worker 没有标签设置（tag 为 null），固定发送默认标签。
      tag: t(target.preset !== "apprise" ? ""
        : target.tag !== "" ? "路由标签：发送，由服务端据此选择渠道。"
          : "路由标签：不发送，由服务端决定渠道，可能改变路由。"),
      literal: literals.length ? t`固定文字：${literals.join(t("、"))}会原样发送。` : "",
    };
  }

  // 首次配置或更换地址时，在保存按钮上方列出将外发的内容。没有目标就无法开启，
  // 因此状态栏和快捷命令也绕不过这一步；已保存目标的用户不受影响。只显示主机名，不显示完整地址。
  function renderReview() {
    const raw = $("url").value.trim();
    const shown = Boolean(snapshot) && raw !== "" && urlError(raw) === "";
    $("review").hidden = !shown;
    if (!shown) {
      $("save").removeAttribute("aria-describedby");
      return;
    }
    const { content, style } = snapshot;
    const lines = sentLines({ content, style, target: {
      preset: $("preset").value, template: draftTemplate(), tag: usesTag() ? draftTag() : null,
    } });
    $("review-target").textContent = t`开启通知后，以下内容会发送到 ${new URL(raw).host}。`;
    for (const name of ["fields", "session", "reply"]) $(`review-${name}`).textContent = lines[name];
    for (const name of ["tag", "literal"]) showReviewLine(`review-${name}`, lines[name]);
    $("review-bot").textContent = t(Object.values(BOT_MUTES).some(({ key }) => snapshot[key])
      ? "Orca Bot 归属：仅在本机查询，结果不外发。" : "Orca Bot 归属：未开启静音，不查询。");
    $("review-draft").hidden = !isContentDirty() && !isStyleDirty();
    const unsupported = timerUnsupported(snapshot);
    $("review-platform").hidden = !unsupported;
    $("review-policy").hidden = !unsupported;
    $("save").setAttribute("aria-describedby",
      "review-target review-fields review-session review-reply review-tag review-literal review-bot");
  }

  // Orca Bot 页每项只用一句话说明实际效果，由全部已保存的设置共同决定。
  // 依次为全局拦截、对应类型已关闭、Bot 专属静音和正常通知。全局拦截的原因只在页首说明一次。
  function renderBot() {
    const { config, rules } = snapshot;
    const reason = silence(snapshot);
    const effect = (id, name, { blocked, closed, muted, normal }) => {
      const saved = snapshot[BOT_MUTES[name].key];
      const sentence = t(reason ? blocked : closed || (saved ? muted : normal));
      $(id).textContent = saved === null ? t`${sentence}当前版本不支持单独设置。` : sentence;
      $(id).dataset.tone = reason || closed ? "warn" : "";
      $(`${name}-mute`).checked = saved === true;
    };
    effect("effect-reply", "replies", {
      blocked: "受全局限制，当前不通知。",
      closed: !config.success ? "全局“正常结束”已关闭，不通知。"
        : !presetAllows(rules, "success") && "规则预设不含“正常结束”，不通知。",
      muted: "核心 Bot 正常结束时不通知，其他结果仍按全局设置。",
      normal: msg`核心 Bot 正常结束时通知，${t(carriesReply(snapshot) ? "可附回复摘要" : "仅提醒状态")}。`,
    });
    const turnedOn = ["success", "failure", "cancelled", "neutral"].filter((key) => config[key]);
    const ended = turnedOn.filter((key) => presetAllows(rules, key));
    effect("effect-worker", "workers", {
      blocked: "受全局限制，当前不通知。",
      closed: !turnedOn.length ? "全局的结束类通知均已关闭，不通知。"
        : !ended.length && "规则预设不含已开启的结束类通知，不通知。",
      muted: "Worker 结束时不再单独通知，“需要处理”不受影响。",
      normal: msg`Worker ${ended.map((key) => t(TYPE_NAMES[key])).join(t("、"))}时通知。`,
    });
    effect("effect-attention", "attention", {
      blocked: "受全局限制，核心 Bot 和 Worker 均不通知。",
      closed: !config.attention && "全局“需要处理”已关闭，核心 Bot 和 Worker 均不通知。",
      muted: "核心 Bot 和 Worker 提问或请求授权时不通知。",
      normal: "核心 Bot 和 Worker 提问或请求授权时通知。",
    });
    // 隐藏元素仍会被 aria-describedby 读出，因此关闭时同时清空文字。
    const risky = snapshot.muteBotAttention === true;
    $("attention-risk").textContent = risky ? t(ATTENTION_RISK) : "";
    $("attention-risk").hidden = !risky;

    const note = reason && t`${reason}。`;
    // 内容未变时不重写，避免后台推送引起重复播报。
    if ($("effect-note").textContent !== note) $("effect-note").textContent = note;
    $("effect-note").hidden = !note;
  }

  function itemStateText({ state, poll, interval }) {
    if (state === "polling") return t`会话更新时查询，并每 ${interval} 秒查询一次。`;
    if (state === "error") {
      return t(poll ? "最近一次查询失败，将在下次查询时重试。" : "最近一次查询失败，将在下次会话更新时重试。");
    }
    return t(ITEM_STATES[state] ?? "");
  }

  function itemsEntry(items, chosen) {
    if (!items) return t("当前版本不支持");
    if (!items.available) return t("当前系统不支持");
    if (!chosen.length) return t("未开启");
    return [
      chosen.length > ITEM_BRIEF_MAX ? t`已开启 ${chosen.length} 项`
        : chosen.map((key) => t(ITEM_KINDS[key].brief)).join(t("、")),
      items.state === "error" ? t("查询失败") : items.poll && t`每 ${items.interval} 秒`,
    ].filter(Boolean).join(" · ");
  }

  // 事项通知页。总拦截的原因只在页首说明一次，各行只写该项特有的限制，没有时不显示。
  function renderItems() {
    const { items, rules } = snapshot;
    const chosen = chosenItems(items);
    const reason = items?.available && chosen.length ? silence(snapshot, false) : "";
    for (const [key, { type }] of Object.entries(ITEM_KINDS)) {
      const excluded = items?.[key] && !presetAllows(rules, type) ? ITEM_EXCLUDED[type] : "";
      const note = key !== "snooze" ? "" : items?.poll ? "到期后仍需你处理时提醒一次。"
        : "到期后仍需你处理时提醒一次，心跳关闭时会等到下次会话更新。";
      const effect = $(`item-${key}-effect`);
      write(effect.id, t(items?.[key] === null ? "当前版本不支持" : excluded || note));
      effect.hidden = !effect.textContent;
      effect.dataset.tone = excluded ? "warn" : "";
    }
    for (const key of ITEM_FLAGS) $(`item-${key}`).checked = items?.[key] === true;

    const failed = Boolean(items?.available) && items.state === "error";
    write("item-state", items?.available ? itemStateText(items) : "");
    $("item-state").dataset.tone = failed ? "warn" : "";
    write("items-note", !items ? t("当前插件版本不支持事项通知，请更新 Notify Bridge。")
      : !items.available ? t("当前系统不支持。事项通知需要 Windows 版 Orca，已开启的项目仍可关闭。") : reason && t`${reason}。`);
    $("items-note").hidden = !$("items-note").textContent;

    $("item-timing-value").textContent = !items ? "—" : items.poll ? t`每 ${items.interval} 秒` : t("已关闭");
    write("item-poll-effect", items?.poll
      ? t`除会话更新外，每 ${items.interval} 秒查询一次。间隔越短，运行 Orca CLI 越频繁。`
      : t("已关闭，只在 Orca 报告会话更新后查询。打开面板、更改设置或重启都不会查询。"));
    $("items-entry").textContent = itemsEntry(items, chosen);
    $("items-entry").dataset.tone = failed && chosen.length ? "warn" : "";
  }

  // 自定义模板已安排别名时，位置设置不起作用。
  const aliasPlaced = ({ preset, title, body }) => (
    preset === "custom" && (title.includes("{{device}}") || body.includes("{{device}}"))
  );

  function renderStyle() {
    const style = readStyle();
    const { preset, title, body } = style;
    const custom = preset === "custom";
    const dirty = isStyleDirty();
    const placed = aliasPlaced(style);
    $("style-hint").textContent = t(STYLE_HINTS[preset]);
    $("style-fields").hidden = !custom;
    $("content-fields-help").textContent = t(custom
      ? "当前为自定义样式，字段由模板决定。{{time}} 始终为北京时间，{{localTime}} 为电脑本地时间。" : "");
    $("content-fields-help").hidden = !custom;
    $("style-position-field").hidden = !style.device || placed;
    $("style-placed-note").hidden = !style.device || !placed;
    $("style-copy").hidden = custom;
    $("style-title-count").textContent = `${title.length}/${TITLE_MAX}`;
    $("style-body-count").textContent = `${body.length}/${BODY_MAX}`;
    $("style-state").textContent = t(dirty ? "未保存" : "已保存");
    $("style-state").dataset.tone = dirty ? "warn" : "ok";
    $("style-discard").hidden = !dirty;
    $("style-stale-note").hidden = busy || !styleStale || !dirty;
  }

  function renderForm() {
    const preset = $("preset").value;
    const { configured } = snapshot;
    const dirty = isDirty();
    const newUrl = needsUrl() || $("url").value.trim() !== "";

    $("tag-field").hidden = !usesTag();
    $("template-field").hidden = preset !== "custom";
    $("use-example").hidden = $("template").value.trim() !== "" || !snapshot.example;

    const service = Object.hasOwn(SERVICES, preset) ? SERVICES[preset] : null;
    $("preset-help").textContent = service
      ? t`地址格式：${service.url}。只发送标题和正文，${t(service.limit)}，超出部分从末尾截断。` : "";
    $("preset-help").hidden = !service;

    $("url").placeholder = needsUrl() ? "https://…" : t("留空沿用已保存的地址");
    $("url").setAttribute("aria-required", String(needsUrl()));
    $("headers-help").textContent = t(service && newUrl ? "此服务无需请求头，请留空。Content-Type 会自动设置。"
      : !configured ? "无需认证可留空。"
      : newUrl ? "更换地址后需重新填写，留空即无认证。"
        : "留空沿用已保存的请求头，填 {} 可删除。");

    $("target-state").textContent = t(dirty ? "未保存" : configured ? "已保存" : "未配置");
    $("target-state").dataset.tone = !dirty && configured ? "ok" : "warn";
    $("stale-note").hidden = busy || !stale || !dirty;
    $("draft-note").hidden = !dirty;
    $("discard").hidden = !dirty;
    $("clear").hidden = !configured;
    if (!configured) $("confirm").hidden = true;
  }

  function render() {
    if (snapshot) {
      for (const input of switches) input.checked = snapshot.config[input.dataset.key];
      $("language").querySelector('[value="auto"]').disabled = snapshot.languageMode === null;
      $("language").value = snapshot.languageMode ?? i18n.language();
      renderPlatformNotes();
      $("retry").hidden = true;
      renderOverview();
      renderEntries();
      renderBot();
      renderItems();
      renderPolicy();
      renderFilters();
      renderContent();
      renderStyle();
      renderForm();
      renderMute();
      renderControl();
    }
    renderCopyButtons();
    updateControls();
  }

  function applySnapshot(value) {
    const next = parseSnapshot(value);
    const keepDraft = isDirty();
    if (keepDraft && (next.target.preset !== snapshot.target.preset
      || next.target.host !== snapshot.target.host
      || next.target.tag !== snapshot.target.tag)) stale = true;
    const keepStyle = isStyleDirty();
    if (keepStyle && !sameStyle(next.style, snapshot.style)) styleStale = true;
    const keepPolicy = isPolicyDirty();
    if (keepPolicy && !samePolicy(next.policy, snapshot.policy)) policyStale = true;
    const keepFilters = isFiltersDirty();
    if (keepFilters && next.rules && !sameFilters(next.rules, snapshot.rules)) filtersStale = true;
    const keepContent = isContentDirty();
    if (keepContent && !sameContent(next.content, snapshot.content)) contentStale = true;
    const keepInterval = isIntervalDirty();
    snapshot = next;
    applyLanguage();
    if (!keepInterval && isIntervalDirty()) resetInterval();
    if (!keepFilters && isFiltersDirty()) resetFilters();
    if (!isFiltersDirty()) {
      filtersStale = false;
      filtersBase = null;
    }
    if (!keepPolicy && isPolicyDirty()) resetPolicy();
    if (!isPolicyDirty()) {
      policyStale = false;
      policyBase = null;
    }
    if (!keepContent && isContentDirty()) resetContent();
    if (!isContentDirty()) contentStale = false;
    if (!keepStyle && isStyleDirty()) resetStyle();
    if (!isStyleDirty()) styleStale = false;
    if (!keepDraft) {
      const { preset, template, tag } = next.target;
      if ($("preset").value !== preset || $("template").value !== template
        || draftTag() !== (tag ?? "") || stale) resetForm();
    }
    render();
    queueSample(0);
    queue(savedSample, 0);
  }

  // ---- 请求 ----

  // 所有请求共用一把锁，避免并发写入覆盖设置。
  async function exclusive(task) {
    if (busy) return;
    const focused = document.activeElement;
    busy = true;
    render();
    try {
      await task();
    } finally {
      busy = false;
      render();
      if (document.activeElement === document.body && focused?.isConnected) focused.focus();
    }
  }

  function subscribe() {
    const plugin = bridge();
    if (subscribed || typeof plugin?.on !== "function") return;
    try {
      plugin.on("notify.changed", (value) => {
        try {
          const first = !snapshot;
          applySnapshot(value);
          if (first) showStatus("message");
        } catch {
          // 忽略不完整的推送，保留上一次有效状态。
        }
      });
      subscribed = true;
    } catch {
      // 推送不可用时，面板仍可通过请求工作。
    }
  }

  // 没有快照时不知道用户的选择，先用 Orca 的界面语言，仍不知道则用英文。
  function showWithoutSnapshot(summary) {
    i18n.set(i18n.fromLocale(orcaLocale()));
    render();
    $("summary").textContent = t(summary);
    $("message").textContent = t(statuses.get("message")?.message ?? "");
  }

  const reveal = () => $("panel").removeAttribute("data-waiting");

  // Orca 目前只在页面载入时发送一次界面语言，随后触发 theme。切换语言后，重新打开面板即会更新。
  function watchLocale() {
    try {
      window.orca?.on?.("theme", () => {
        localeKnown = true;
        if (!snapshot) {
          if (!$("panel").hasAttribute("data-waiting")) showWithoutSnapshot(busy ? "正在读取设置…" : "设置不可用");
        } else if (!busy && snapshot.languageMode !== null && orcaLocale() !== reportedLocale) {
          reportLocale().then((value) => { if (value) applySnapshot(value); }).catch(() => {});
        }
      });
    } catch {
      // 收不到时，读取设置后仍会报告。
    }
  }

  function load() {
    return exclusive(async () => {
      showStatus("message");
      $("summary").textContent = t("正在读取设置…");
      subscribe();
      const timer = setTimeout(() => {
        if (!snapshot) showWithoutSnapshot("正在读取设置…");
        reveal();
      }, WAITING_TIME);
      try {
        const value = await request("notify.snapshot", {});
        // 先报告再显示，首屏即为正确的语言。报告失败时按 worker 已知的语言显示。
        const current = value?.languageMode === undefined ? null : await reportLocale().catch(() => null);
        applySnapshot(current ?? value);
      } catch {
        if (snapshot) return;
        showWithoutSnapshot("设置不可用");
        showStatus("message", "无法读取设置，请确认插件已启用且为最新版本。", "error");
        $("retry").hidden = false;
      } finally {
        clearTimeout(timer);
        reveal();
      }
    });
  }

  // 不展示或记录底层错误，防止其中夹带地址或凭据。worker 给出已知代码时改用固定说明，并交给 onRefused。
  async function configure(params, statusId, failureText, onRefused = () => {}) {
    showStatus(statusId, "正在保存…");
    const guarded = params?.config && !Object.hasOwn(params, "baseConfig")
      ? { ...params, baseConfig: { ...snapshot.config } } : params;
    let code = "";
    try {
      const result = await request("notify.configure", guarded);
      if (result?.ok === false && Object.hasOwn(CONFIG_ERRORS, result.code)) code = result.code;
      applySnapshot(result); // 失败结果不是快照，同样进入下方处理
      return true;
    } catch {
      showStatus(statusId, code ? CONFIG_ERRORS[code] : failureText, "error");
      if (code) onRefused(code);
      try {
        applySnapshot(await request("notify.snapshot", {}));
      } catch {
        // 无法重新读取时，回到最后一次已知状态。
      }
      return false;
    }
  }

  // ---- 交互 ----

  // 再次点击当前标签回到一级页面，切换标签则保留各自停留的位置。
  for (const tab of tabs) {
    tab.addEventListener("click", () => {
      if (tab.dataset.page === page) show(page, "");
      else show(tab.dataset.page);
    });
  }

  document.querySelector('[role="tablist"]').addEventListener("keydown", (event) => {
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    const index = tabs.indexOf(event.target.closest('[role="tab"]'));
    const next = {
      ArrowRight: (index + 1) % tabs.length,
      ArrowLeft: (index + tabs.length - 1) % tabs.length,
      Home: 0,
      End: tabs.length - 1,
    }[event.key];
    if (index < 0 || next === undefined) return;
    event.preventDefault();
    show(tabs[next].dataset.page);
    tabs[next].focus({ preventScroll: true });
  });

  // 入口所在页面会隐藏，因此把焦点交给目标页面的标题。
  for (const button of document.querySelectorAll("[data-go]")) {
    button.addEventListener("click", () => {
      show(button.dataset.go, button.dataset.view ?? "", true);
      const target = $(button.dataset.focus);
      target.focus({ preventScroll: true });
      // 标题在页面顶部，直达具体开关时需滚动到可见处。
      if (target.matches("input")) target.scrollIntoView({ block: "nearest" });
      else if (target === $("test-title")) target.scrollIntoView({ block: "start" });
    });
  }

  for (const button of document.querySelectorAll("[data-open]")) {
    button.addEventListener("click", () => openView(button.dataset.open));
  }
  for (const button of document.querySelectorAll("[data-back]")) button.addEventListener("click", closeView);

  for (const button of helps) {
    button.addEventListener("click", () => setHelp(button, button.getAttribute("aria-expanded") !== "true"));
  }

  // Esc 依次收起待确认的操作、收起帮助、返回一级页面。输入法组字时不处理。
  document.addEventListener("keydown", (event) => {
    if (event.key !== "Escape" || event.defaultPrevented || event.isComposing || event.repeat
      || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    // 同一页可能有多处待确认，优先收起焦点所在的一处。
    const confirms = Object.keys(CONFIRMS).filter((id) => !$(id).hidden);
    const pending = confirms.find((id) => $(id).contains(document.activeElement)) ?? confirms[0];
    const help = helps.find((button) => (
      button.getAttribute("aria-expanded") === "true" && !button.closest("[hidden]")));
    if (!pending && !help && !opened[page]) return;
    event.preventDefault();
    if (pending) $(CONFIRMS[pending]).click();
    else if (help) {
      setHelp(help, false);
      help.focus();
    } else closeView();
  });

  // 浏览器聚焦多行输入框时只露出光标所在行，这里保证整个输入框可见。
  document.addEventListener("focusin", (event) => {
    if (event.target.matches("textarea")) event.target.scrollIntoView({ block: "nearest" });
  });

  for (const sampler of [draftSample, savedSample]) {
    $(`${sampler.card}-retry`).addEventListener("click", () => queue(sampler, 0));
  }

  // 开关和概览点选共用同一份配置，即时保存。
  function setFlag(key, checked) {
    if (key === "enabled" && checked && (isDirty() || !snapshot.configured)) {
      const message = isDirty()
        ? "目标有未保存的修改，请先保存或放弃，再开启通知。"
        : "请先保存推送目标，再开启通知。";
      render();
      showStatus("message", message, "warn");
      return;
    }
    const config = { ...snapshot.config, [key]: checked };
    exclusive(async () => {
      const saved = await configure({ config }, "message", "设置未能确认保存，请检查开关后重试。");
      if (!saved) return;
      if (snapshot.config[key] === checked) showStatus("message", "设置已保存。", "ok");
      else showStatus("message", "设置未生效，请检查后重试。", "error");
    });
  }

  for (const input of switches) {
    input.addEventListener("change", () => {
      if (busy || !snapshot) render();
      else setFlag(input.dataset.key, input.checked);
    });
  }

  for (const chip of chips) {
    chip.addEventListener("click", () => {
      if (busy || !snapshot) return;
      setFlag(chip.dataset.toggle, !snapshot.config[chip.dataset.toggle]);
    });
  }

  // 首次开启任一 Bot 静音后提示一次，离开页面即收起。保存时已离开则回到该页再显示。
  // 是否首次由 worker 判断，面板运行在 opaque origin 中，没有可用的浏览器存储。
  function showBotTip() {
    if (!botTipPending || $("bot-tip").closest("[hidden]")) return;
    botTipPending = false;
    $("bot-tip").textContent = t(BOT_TIP);
  }

  // 显示语言，即时保存。快照带回新语言后，面板文字和示例随之更新，草稿不变。
  $("language").addEventListener("change", async () => {
    const next = $("language").value;
    if (busy || !snapshot) {
      render();
      return;
    }
    const failed = "语言未能确认保存，请重试。";
    await exclusive(async () => {
      showStatus("language-result", "正在保存…");
      try {
        const result = await request("notify.language", { language: next });
        if (result?.ok !== true) {
          showStatus("language-result", reported(result, "语言未保存，请重试。"), "error");
          return;
        }
        applySnapshot(result.snapshot);
        const saved = (snapshot.languageMode ?? snapshot.language) === next;
        showStatus("language-result", saved ? "语言已保存。" : failed, saved ? "ok" : "error");
      } catch {
        showStatus("language-result", failed, "error");
        try {
          applySnapshot(await request("notify.snapshot", {}));
        } catch {
          // 无法重新读取时，回到最后一次已知状态。
        }
      }
    });
    relay("language-result");
  });

  // Orca Bot 专属静音，每次只提交一项。失败时开关回到已保存的值。
  async function setBotMute(name, mute) {
    const { key, on, off } = BOT_MUTES[name];
    const status = `${name}-result`;
    const failed = "Orca Bot 设置未能确认保存，请检查开关后重试。";
    await exclusive(async () => {
      for (const other of Object.keys(BOT_MUTES)) showStatus(`${other}-result`);
      showStatus(status, "正在保存…");
      try {
        // Worker 静音沿用原有接口。开启时询问是否首次，以决定是否提示。
        const params = mute ? { mute, firstTip: true } : { mute };
        const result = await (name === "workers"
          ? request("notify.workers", params) : request("notify.bot", { key, ...params }));
        if (result?.ok !== true) {
          showStatus(status, reported(result, failed), "error");
          return;
        }
        applySnapshot(result.snapshot);
        if (snapshot[key] !== mute) {
          showStatus(status, failed, "error");
          return;
        }
        // 开关旁已有效果说明，只有转到页头提示时才需要写明是哪一项。
        const away = $(status).closest("[hidden]");
        showStatus(status, !away ? "已保存。" : mute ? on : off, "ok");
        if (result.firstTip === true) botTipPending = true;
        showBotTip();
      } catch {
        showStatus(status, failed, "error");
        try {
          applySnapshot(await request("notify.snapshot", {}));
        } catch {
          // 无法重新读取时，回到最后一次已知状态。
        }
      }
    });
    relay(status);
  }

  for (const input of document.querySelectorAll("[data-bot]")) {
    input.addEventListener("change", () => {
      if (busy || !snapshot) render();
      else setBotMute(input.dataset.bot, input.checked);
    });
  }

  // 事项通知，每次只提交一个字段，不改会话静音。失败时开关回到已保存的值，间隔草稿保留。
  async function saveItem(field, value) {
    const status = `item-${field}-result`;
    const failed = "事项通知设置未能确认保存，请检查后重试。";
    const isSaved = () => snapshot.items?.[field] === value;
    const showSaved = () => {
      if (field === "interval") resetInterval();
      // 只有转到页头提示时才需要写明是哪项设置。
      showStatus(status, $(status).closest("[hidden]") ? "事项通知设置已保存。" : "已保存。", "ok");
    };
    await exclusive(async () => {
      for (const other of [...ITEM_FLAGS, "interval"]) showStatus(`item-${other}-result`);
      showStatus(status, "正在保存…");
      try {
        const result = await request("notify.bot", { key: "itemSettings", field, value });
        if (result?.ok !== true) {
          showStatus(status, reported(result, failed), "error");
          return;
        }
        applySnapshot(result.snapshot);
        if (isSaved()) showSaved();
        else showStatus(status, failed, "error");
      } catch {
        showStatus(status, failed, "error");
        try {
          applySnapshot(await request("notify.snapshot", {}));
          if (isSaved()) showSaved();
        } catch {
          // 无法重新读取时，回到最后一次已知状态。
        }
      }
    });
    if (field === "interval") settle(status, "item-interval-save");
    else relay(status);
  }

  for (const input of document.querySelectorAll("[data-item]")) {
    input.addEventListener("change", () => {
      if (busy || !snapshot?.items) render();
      else saveItem(input.dataset.item, input.checked);
    });
  }

  function intervalChanged() {
    if (!snapshot?.items) return;
    $("item-interval").removeAttribute("aria-invalid");
    showStatus("item-interval-result");
    updateControls();
  }

  function saveInterval() {
    if (busy || $("item-interval-save").disabled) return;
    const interval = readInterval();
    if (Number.isNaN(interval)) {
      $("item-interval").setAttribute("aria-invalid", "true");
      showStatus("item-interval-result", msg`请填写 ${INTERVAL_MIN} 到 ${INTERVAL_MAX} 的整数秒。`, "error");
      $("item-interval").focus();
      return;
    }
    saveItem("interval", interval);
  }

  $("item-interval").addEventListener("input", intervalChanged);
  $("item-interval").addEventListener("keydown", (event) => {
    if (event.key === "Enter" && !event.isComposing && !event.repeat) saveInterval();
  });
  $("item-interval-save").addEventListener("click", saveInterval);
  $("item-interval-discard").addEventListener("click", () => {
    if (busy || !snapshot?.items) return;
    resetInterval();
    intervalChanged();
    showStatus("item-interval-result", "已放弃未保存的间隔修改。");
    $("item-interval-result").focus(); // 按钮随即隐藏，心跳关闭时输入框也不可用
  });

  function policyChanged() {
    if (!snapshot) return;
    trackPolicyBase();
    clearPolicyInvalid();
    showStatus("policy-result");
    renderPolicy();
    updateControls();
  }

  $("policy-mode").addEventListener("change", (event) => {
    if (!snapshot || event.target.type !== "radio") return;
    // 隐藏的输入若无效则恢复已保存的值，避免看不见的错误阻止保存。
    for (const [mode, { field, key }] of Object.entries(POLICY_TIMERS)) {
      if (mode !== policyMode() && Number.isNaN(readMinutes(field))) {
        $(field).value = String(snapshot.policy[key]);
      }
    }
    policyChanged();
  });
  $("policy-wait").addEventListener("change", policyChanged);
  $("policy-orca").addEventListener("input", policyChanged);
  $("policy-system").addEventListener("input", policyChanged);

  for (const button of document.querySelectorAll("[data-step]")) {
    button.addEventListener("click", () => {
      const timer = POLICY_TIMERS[policyMode()];
      if (busy || !snapshot || !timer) return;
      const minutes = readMinutes(timer.field);
      // 当前输入无效时先回到已保存的值。
      const next = Number.isNaN(minutes) ? snapshot.policy[timer.key] : minutes + Number(button.dataset.step);
      $(timer.field).value = String(Math.min(MINUTES_MAX, Math.max(1, next)));
      policyChanged();
    });
  }

  // 只改草稿，由用户点击“保存策略”确认；两种计时策略的分钟数保留。
  $("policy-always").addEventListener("click", () => {
    if (busy || !snapshot) return;
    const option = $("policy-mode").querySelector('input[value="always"]');
    option.checked = true;
    option.dispatchEvent(new Event("change", { bubbles: true }));
    showStatus("policy-result", "已选择“永远发送”，点击“保存策略”后生效。");
    $("policy-save").focus();
  });

  $("policy-discard").addEventListener("click", () => {
    if (busy || !snapshot) return;
    resetPolicy();
    policyChanged();
    showStatus("policy-result", "已放弃未保存的策略修改。");
    focusPolicy();
  });

  $("policy-save").addEventListener("click", async () => {
    if (busy || !snapshot || !isPolicyDirty()) return;
    const policy = readPolicy();
    const basePolicy = { ...(policyBase ?? snapshot.policy) };
    clearPolicyInvalid();
    const wrong = Object.values(POLICY_TIMERS).find(({ key }) => Number.isNaN(policy[key]));
    if (wrong) {
      $(wrong.field).setAttribute("aria-invalid", "true");
      showStatus("policy-result", msg`请填写 1 到 ${MINUTES_MAX} 的整数分钟。`, "error");
      $(wrong.field).focus();
      return;
    }
    await exclusive(async () => {
      showStatus("policy-result", "正在保存…");
      try {
        const result = await request("notify.policy", { policy, basePolicy });
        if (result?.ok !== true) {
          if (result?.snapshot) applySnapshot(result.snapshot);
          showStatus("policy-result", reported(result, "策略未保存，请检查后重试。"), "error");
          return;
        }
        applySnapshot(result.snapshot);
        if (!samePolicy(snapshot.policy, policy)) {
          showStatus("policy-result", "策略未能确认生效，请检查后重试。", "error");
          return;
        }
        resetPolicy();
        showStatus("policy-result", "策略已保存。", "ok");
      } catch {
        showStatus("policy-result", "策略未能确认保存，请检查后重试。", "error");
        try {
          applySnapshot(await request("notify.snapshot", {}));
          if (samePolicy(snapshot.policy, policy)) showStatus("policy-result", "策略已保存。", "ok");
        } catch {
          // 无法重新读取时，保留草稿和最后一次已知状态。
        }
      }
    });
    settle("policy-result", "policy-save");
  });

  // ---- 免打扰与过滤 ----

  function filtersChanged() {
    if (!snapshot?.rules) return;
    if (isFiltersDirty()) filtersBase ??= plainRules(snapshot.rules);
    else {
      filtersBase = null;
      filtersStale = false;
    }
    clearFiltersInvalid();
    showStatus("filters-result");
    renderFilters();
    updateControls();
  }

  for (const id of ["filters-preset", "quiet-start", "quiet-end", ...DAY_ORDER.map((day) => `quiet-day-${day}`)]) {
    $(id).addEventListener("change", filtersChanged);
  }
  // 关闭后字段会隐藏，无效时恢复已保存的值，避免看不见的错误阻止保存。
  $("quiet-enabled").addEventListener("change", () => {
    if (snapshot?.rules && !$("quiet-enabled").checked && quietProblem(readFilters().quiet)) resetQuietFields();
    filtersChanged();
  });

  for (const [name, words] of Object.entries(RULE_FILTERS)) {
    $(`${name}-mode`).addEventListener("change", () => {
      if (snapshot?.rules && $(`${name}-mode`).value === "off" && itemsProblem(name, readItems(name))) resetItems(name);
      showStatus(`${name}-result`);
      filtersChanged();
    });
    $(`${name}-items`).addEventListener("input", () => {
      showStatus(`${name}-result`);
      filtersChanged();
    });
    $(`${name}-add`).addEventListener("click", () => {
      const { value } = $(`${name}-options`);
      if (busy || !snapshot?.rules || !value) return;
      const items = readItems(name);
      const exists = items.includes(value);
      if (!exists) {
        $(`${name}-items`).value = [...items, value].join("\n");
        filtersChanged();
      }
      showStatus(`${name}-result`, exists ? words.exists : "已添加，保存后生效。");
    });
  }

  // 只在点击时读取，不占用保存锁。同名工作区改用 ID，避免选中一个却匹配多个。
  let loadingWorkspaces = false;
  $("workspaces-load").addEventListener("click", async () => {
    if (busy || loadingWorkspaces || !snapshot?.rules) return;
    loadingWorkspaces = true;
    showStatus("workspaces-result", "正在读取工作区…");
    const failed = "暂时无法读取工作区，可手动填写名称或 ID。";
    try {
      const result = await request("notify.rules", { action: "options" });
      const rows = result?.ok === true && Array.isArray(result.workspaces) ? result.workspaces
        .filter((row) => typeof row?.id === "string" && typeof row.name === "string") : null;
      if (!rows) {
        showStatus("workspaces-result", sentence(result, failed), "error");
        return;
      }
      const names = rows.map(({ name }) => name);
      $("workspaces-options").replaceChildren(...rows.map(({ id, name }) => {
        const unique = names.indexOf(name) === names.lastIndexOf(name);
        return new Option(unique ? name : t`${name}（${id}）`, unique ? name : id);
      }));
      $("workspaces-picker").hidden = !rows.length;
      showStatus("workspaces-result", rows.length ? "选择工作区后点击“添加”。" : "Orca 中没有可选的工作区。");
    } catch {
      showStatus("workspaces-result", failed, "error");
    } finally {
      loadingWorkspaces = false;
    }
  });

  $("filters-discard").addEventListener("click", () => {
    if (busy || !snapshot?.rules) return;
    resetFilters();
    filtersChanged();
    showStatus("filters-result", "已放弃未保存的规则修改。");
    $("filters-preset").focus();
  });

  $("filters-save").addEventListener("click", async () => {
    if (busy || !snapshot?.rules || !(isFiltersDirty() || snapshot.rules.damaged)) return;
    const rules = readFilters();
    const baseRules = filtersBase ?? plainRules(snapshot.rules);
    clearFiltersInvalid();
    const problem = filtersProblem(rules);
    if (problem) {
      $(problem.field).setAttribute("aria-invalid", "true");
      showStatus("filters-result", problem.message, "error");
      $(problem.field).focus();
      return;
    }
    const isSaved = () => sameFilters(snapshot.rules, rules) && !snapshot.rules.damaged;
    await exclusive(async () => {
      showStatus("filters-result", "正在保存…");
      try {
        const result = await request("notify.rules", { rules, baseRules });
        if (result?.ok !== true) {
          if (result?.snapshot) applySnapshot(result.snapshot);
          showStatus("filters-result", reported(result, "规则未保存，请检查后重试。"), "error");
          return;
        }
        applySnapshot(result.snapshot);
        if (!isSaved()) {
          showStatus("filters-result", "规则未能确认生效，请检查后重试。", "error");
          return;
        }
        resetFilters();
        showStatus("filters-result", "规则已保存。", "ok");
      } catch {
        showStatus("filters-result", "规则未能确认保存，请检查后重试。", "error");
        try {
          applySnapshot(await request("notify.snapshot", {}));
          if (isSaved()) showStatus("filters-result", "规则已保存。", "ok");
        } catch {
          // 无法重新读取时，保留草稿和最后一次已知状态。
        }
      }
    });
    settle("filters-result", "filters-save");
  });

  function contentChanged(delay) {
    if (!snapshot) return;
    $("content-max").removeAttribute("aria-invalid");
    showStatus("content-result");
    clearPreview();
    renderContent();
    updateControls();
    queueSample(delay);
  }

  for (const id of Object.values(CONTENT_FLAGS)) {
    $(id).addEventListener("change", () => {
      // 关闭读取或显示会隐藏字数，无效时恢复已保存的值，避免看不见的错误阻止保存。
      if (snapshot && !readsReply(readContent()) && Number.isNaN(readMaxChars())) {
        $("content-max").value = String(snapshot.content.maxChars);
      }
      contentChanged(0);
    });
  }
  $("content-mode").addEventListener("change", () => contentChanged(0));
  $("content-zone").addEventListener("change", () => contentChanged(0));
  $("content-max").addEventListener("input", () => contentChanged());

  $("content-discard").addEventListener("click", () => {
    if (busy || !snapshot) return;
    resetContent();
    contentChanged(0);
    showStatus("content-result", "已放弃未保存的内容设置修改。");
    $("content-enabled").focus();
  });

  $("content-save").addEventListener("click", async () => {
    if (busy || !snapshot || !isContentDirty()) return;
    const content = readContent();
    $("content-max").removeAttribute("aria-invalid");
    if (Number.isNaN(content.maxChars)) {
      $("content-max").setAttribute("aria-invalid", "true");
      showStatus("content-result", CHARS_ERROR, "error");
      $("content-max").focus();
      return;
    }
    const savedText = readsReply(content)
      ? "内容设置已保存，之后会读取本轮回复。"
      : "内容设置已保存，不会读取回复。";
    await exclusive(async () => {
      showStatus("content-result", "正在保存…");
      try {
        const result = await request("notify.content", { content });
        if (result?.ok !== true) {
          showStatus("content-result", reported(result, "内容设置未保存，请检查后重试。"), "error");
          return;
        }
        applySnapshot(result.snapshot);
        if (!sameContent(snapshot.content, content)) {
          showStatus("content-result", "内容设置未能确认生效，请检查后重试。", "error");
          return;
        }
        showStatus("content-result", savedText, "ok");
      } catch {
        showStatus("content-result", "内容设置未能确认保存，请检查后重试。", "error");
        try {
          applySnapshot(await request("notify.snapshot", {}));
          if (sameContent(snapshot.content, content)) showStatus("content-result", savedText, "ok");
        } catch {
          // 无法重新读取时，保留草稿和最后一次已知状态。
        }
      }
    });
    settle("content-result", "content-save");
  });

  function draftChanged() {
    if (!snapshot) return;
    clearInvalid();
    showStatus("target-result");
    if (!testing) showStatus("test-result");
    renderForm();
    updateControls();
  }

  $("preset").addEventListener("change", () => {
    // 地址和请求头不能跨格式沿用。
    $("url").value = "";
    $("headers").value = "";
    clearPreview();
    draftChanged();
  });
  $("url").addEventListener("input", draftChanged);
  $("headers").addEventListener("input", draftChanged);
  for (const id of ["tag", "template"]) {
    $(id).addEventListener("input", () => {
      clearPreview();
      draftChanged();
    });
  }

  // 两处事件选择保持一致，示例和完整 JSON 始终对应同一事件。
  function kindChanged(event) {
    $("style-kind").value = event.target.value;
    $("preview-kind").value = event.target.value;
    clearPreview();
    updateControls();
    queueSample(0);
  }
  $("preview-kind").addEventListener("change", kindChanged);
  $("style-kind").addEventListener("change", kindChanged);
  for (const id of ["style-missing", "style-reply"]) {
    $(id).addEventListener("change", () => {
      clearPreview();
      updateControls();
      queueSample(0);
    });
  }

  function styleChanged(delay) {
    if (!snapshot) return;
    clearStyleInvalid();
    $("style-confirm").hidden = true;
    showStatus("style-result");
    clearPreview();
    renderStyle();
    updateControls();
    queueSample(delay);
  }

  $("style-device").addEventListener("input", () => styleChanged());
  $("style-position").addEventListener("change", () => styleChanged(0));
  $("style-keyword").addEventListener("input", () => styleChanged());
  $("style-preset").addEventListener("change", () => styleChanged(0));
  $("style-show-title").addEventListener("change", () => styleChanged(0));
  $("style-title").addEventListener("input", () => styleChanged());
  $("style-body").addEventListener("input", () => styleChanged());

  // 内置样式的基础模板，固定文字按当前语言给出。只用于新复制的模板，不改动已有的自定义内容。
  const localTemplates = ({ title, body }) => ({
    title: title.replace("｜", t("｜")),
    body: body.replace("会话：", t("会话：")).replace("Agent：", t("Agent："))
      .replace("北京时间 {{time}}", t("北京时间 {{time}}")),
  });

  function copyStyle() {
    const preset = snapshot.styles[$("style-preset").value];
    if (!preset) return;
    const source = localTemplates(preset);
    $("style-title").value = source.title;
    const content = readContent();
    const fields = readsReply(content) ? (content.mode === "excerpt"
      ? ["{{reply}}"] : ["{{question}}", "{{summary}}"]) : [];
    // 标注和变量一起替换，之后切换时间标准也不会让模板标注错误。
    const body = content.timeZone === "local"
      ? source.body.replace(t("北京时间 {{time}}"), t("电脑本地时间 {{localTime}}")) : source.body;
    $("style-body").value = [...fields, body].join("\n");
    $("style-preset").value = "custom";
    styleChanged(0);
    showStatus("style-result", "已复制基础模板，请预览并按需调整字段。保存后生效。");
    $("style-title").focus();
  }

  $("style-copy").addEventListener("click", () => {
    if (busy || !snapshot) return;
    const draft = readStyle();
    const replaceable = (!draft.title.trim() && !draft.body.trim())
      || Object.values(snapshot.styles).some((item) => (
        sameTemplates(item, draft) || sameTemplates(localTemplates(item), draft)));
    if (replaceable) {
      copyStyle();
      return;
    }
    $("style-confirm").hidden = false;
    $("style-cancel-copy").focus();
  });

  $("style-confirm-copy").addEventListener("click", () => {
    if (!busy && snapshot) copyStyle();
  });

  $("style-cancel-copy").addEventListener("click", () => {
    $("style-confirm").hidden = true;
    $("style-copy").focus();
  });

  $("style-default").addEventListener("click", () => {
    if (busy || !snapshot) return;
    $("style-preset").value = DEFAULT_PRESET;
    $("style-show-title").checked = true;
    styleChanged(0);
    showStatus("style-result", isStyleDirty()
      ? "已还原为状态/待办优先，保存后生效。本机别名、服务关键词和自定义内容仍保留。"
      : "已还原为状态/待办优先。");
    $("style-preset").focus();
  });

  $("style-discard").addEventListener("click", () => {
    if (busy || !snapshot) return;
    resetStyle();
    styleChanged(0);
    showStatus("style-result", "已放弃未保存的样式修改。");
    $("style-preset").focus();
  });

  $("style-save").addEventListener("click", async () => {
    if (busy || !snapshot || !isStyleDirty()) return;
    const style = readStyle();
    const wrongLabel = labelProblem(style);
    const problem = wrongLabel ?? styleProblem(style);
    clearStyleInvalid();
    $("style-confirm").hidden = true;
    if (problem) {
      // 选择内置样式时模板输入框是隐藏的，别名和关键词始终可见。
      const visible = Boolean(wrongLabel) || style.preset === "custom";
      if (visible) $(problem.field).setAttribute("aria-invalid", "true");
      showStatus("style-result", visible ? problem.message : msg`自定义草稿有误，${problem.message}`, "error");
      $(visible ? problem.field : "style-preset").focus();
      return;
    }
    await exclusive(async () => {
      showStatus("style-result", "正在保存…");
      try {
        const result = await request("notify.style", { style });
        if (result?.ok !== true) {
          showStatus("style-result", reported(result, "样式未保存，请检查后重试。"), "error");
          return;
        }
        applySnapshot(result.snapshot);
        if (!sameStyle(snapshot.style, style)) {
          showStatus("style-result", "样式未能确认生效，请检查后重试。", "error");
          return;
        }
        resetStyle();
        queueSample(0);
        showStatus("style-result", "样式已保存。", "ok");
      } catch {
        showStatus("style-result", "样式未能确认保存，请检查后重试。", "error");
        try {
          applySnapshot(await request("notify.snapshot", {}));
        } catch {
          // 无法重新读取时，保留草稿和最后一次已知状态。
        }
      }
    });
    settle("style-result", "style-save");
  });

  $("use-example").addEventListener("click", () => {
    if (busy || !snapshot || $("template").value.trim()) return;
    $("template").value = snapshot.example;
    clearPreview();
    draftChanged();
    $("template").focus();
  });

  $("discard").addEventListener("click", () => {
    if (busy || !snapshot) return;
    resetForm();
    render();
    showStatus("target-result", "已放弃未保存的修改。");
    $("preset").focus();
  });

  $("save").addEventListener("click", async () => {
    if (busy || !snapshot || !isDirty()) return;
    const target = readTarget();
    if (!target) return;
    $("confirm").hidden = true;
    showStatus("message"); // 清掉“请先保存目标”之类的旧提示
    let field; // worker 指出的出错字段
    await exclusive(async () => {
      const saved = await configure(
        { config: { ...snapshot.config, enabled: false }, target, report: true },
        "target-result",
        "目标未能确认保存，请检查地址、请求头和模板后重试。",
        (code) => { field = FIELDS.find((name) => code.split("-")[0] === name); },
      );
      if (!saved) return;
      if (!snapshot.configured || snapshot.config.enabled || snapshot.target.preset !== target.preset) {
        showStatus("target-result", "目标未能确认生效，请检查后重试。", "error");
        return;
      }
      resetForm();
      showStatus("target-result", snapshot.guide?.status === "active"
        ? "目标已保存，总开关已关闭。接下来可以发送测试通知。"
        : "目标已保存，总开关已关闭。请核对后手动开启。", "ok");
    });
    if (field && !$(field).closest("[hidden]")) {
      $(field).setAttribute("aria-invalid", "true");
      if ([null, document.body, $("save")].includes(document.activeElement)) $(field).focus();
    } else settle("target-result", "save");
  });

  $("clear").addEventListener("click", () => {
    $("confirm").hidden = false;
    $("cancel-clear").focus();
  });

  $("cancel-clear").addEventListener("click", () => {
    $("confirm").hidden = true;
    $("clear").focus();
  });

  $("confirm-clear").addEventListener("click", async () => {
    if (busy || !snapshot) return;
    await exclusive(async () => {
      const done = await configure(
        { config: { ...snapshot.config, enabled: false }, clear: true },
        "target-result",
        "目标未能确认清除，请重试。",
      );
      if (!done) return;
      if (snapshot.configured) {
        showStatus("target-result", "目标仍存在，请重试清除。", "error");
        return;
      }
      resetForm();
      showStatus("target-result", "目标已清除，通知已关闭。", "ok");
    });
    settle("target-result", "confirm-clear");
  });

  $("preview").addEventListener("click", () => {
    if (busy || !snapshot) return;
    clearPreview();
    const content = readContent();
    if (Number.isNaN(content.maxChars)) {
      showStatus("preview-result", CHARS_ERROR, "error");
      return;
    }
    const params = {
      preset: $("preset").value,
      template: draftTemplate(),
      ...(usesTag() && { tag: draftTag() }),
      kind: $("preview-kind").value,
      style: previewStyle(),
      missing: $("style-missing").checked,
      content,
      replyExample: $("style-reply").value,
    };
    exclusive(async () => {
      showStatus("preview-result", "正在生成…");
      try {
        const result = await request("notify.preview", params);
        if (result?.ok === true && typeof result.body === "string") {
          $("preview-body").textContent = result.body;
          $("preview-body").hidden = false;
          showStatus("preview-result", "预览已生成。", "ok");
        } else {
          showStatus("preview-result", reported(result, "无法生成预览，请检查模板。"), "error");
        }
      } catch {
        showStatus("preview-result", "预览失败，请重试。", "error");
      }
    });
  });

  // 只提交目标标识，地址、样式和内容都由 worker 取已保存的值。失败后不自动重试。
  $("test-send").addEventListener("click", async () => {
    if (busy || testing || !snapshot || testProblem()) return;
    const { host, id } = snapshot.target;
    testing = true;
    setHelp($("test-missing"), false);
    updateControls();
    showStatus("test-result", msg`正在向 ${host} 发送…`);
    let accepted = false;
    try {
      const result = await request("notify.test", { id });
      accepted = result?.ok === true;
      if (accepted) {
        showStatus("test-result", msg`${host} 已接收请求，但不代表手机已收到，请在手机上确认。`, "ok");
      } else {
        const error = text(result?.error);
        showStatus("test-result", error ? { raw: error + t("。") } : "测试未能完成，请稍后重试。", "error");
      }
    } catch {
      showStatus("test-result", "未能确认测试结果，请先查看手机，再决定是否重试。", "error");
    } finally {
      testing = false;
      testAttempt = { id, accepted };
      showStatus("test-confirm-result");
      updateControls();
    }
    relay("test-result");
  });

  // ---- 使用引导 ----
  // 步骤由快照推导，worker 只保存是否显示和测试是否已确认。引导只负责说明和跳转，
  // 发送测试、开启通知和确认收到都须由用户点击。

  const GUIDE_STEPS = [1, 2, 3, 4];
  const GUIDE_REAL = {
    sent: "服务已接收真实通知，但不代表你已收到。请在接收端确认，不要与带“模拟测试”标记的消息混淆。",
    failed: "真实通知发送失败，原因见“最近”。如果接收端其实已收到，也可以确认。",
    unknown: "真实通知在发送途中被中断，服务可能已收到，请在接收端核对。",
  };
  let testAttempt = null; // 最近一次测试的目标标识和服务是否接收，仅用于显示确认按钮
  let guideSkipped = ""; // 用户跳过测试时的目标标识

  // 旧 worker 没有此字段，返回 null 时沿用原来的配置卡片。
  function parseGuide(value) {
    if (!["active", "off", "dismissed", "done"].includes(value?.status) || typeof value.tested !== "boolean") return null;
    return {
      status: value.status, tested: value.tested, real: Object.hasOwn(GUIDE_REAL, value.real) ? value.real : "",
    };
  }

  function guideStep() {
    const { configured, config, guide, target } = snapshot;
    if (!configured) return 1;
    if (guide.real) return 4;
    if (!guide.tested && !config.enabled && guideSkipped !== target.id) return 2;
    return silence(snapshot) ? 3 : 4;
  }

  // 按已保存的策略说明怎样等到第一条真实通知。
  function guideWait({ mode, orcaMinutes, systemMinutes, waitForIdle }) {
    if (mode === "orca") {
      return waitForIdle ? t`请新开一个简短任务，完成后约 ${orcaMinutes} 分钟内不要操作 Orca。`
        : t`请新开一个任务，并在它结束前至少 ${orcaMinutes} 分钟不操作 Orca。`;
    }
    if (mode === "system") {
      return waitForIdle ? t`请新开一个简短任务，完成后约 ${systemMinutes} 分钟内不要操作电脑。`
        : t`请新开一个任务，并在它结束前至少 ${systemMinutes} 分钟不操作电脑。`;
    }
    return t("请新开一个简短任务，完成后会立即发送。");
  }

  // 服务已接收但没有收到时的检查项。
  const missingChecks = ({ target, style }) => [
    "检查接收端的机器人、频道和手机通知权限。",
    target.preset === "apprise" && "检查 Apprise 路由标签是否与服务端一致。没有匹配的渠道时，服务仍可能返回成功。",
    style.keyword ? "机器人要求关键词时，检查是否与“通知样式”中的服务关键词一致。"
      : "未设置服务关键词。机器人要求关键词时，请在“通知样式”中填写。",
  ].filter(Boolean).map((line) => t(line));

  // 文字未变时不改写，避免后台推送引起重复播报。
  function write(id, value) {
    if ($(id).textContent !== value) $(id).textContent = value;
  }

  function writeList(id, lines) {
    const list = $(id);
    if ([...list.children].map((item) => item.textContent).join("\n") === lines.join("\n")) return;
    list.replaceChildren(...lines.map((line) => {
      const item = document.createElement("li");
      item.textContent = line;
      return item;
    }));
  }

  // 焦点所在的控件被收起时交给附近的标题，其他时候不移动焦点。
  function keepFocus(id, fallbacks, update) {
    const held = $(id).contains(document.activeElement) ? document.activeElement : null;
    update();
    if (!held?.closest("[hidden]")) return;
    fallbacks.map($).find((node) => !node.closest("[hidden]"))?.focus({ preventScroll: true });
  }

  function renderGuide() {
    const { guide, target } = snapshot;
    const active = guide?.status === "active";
    $("guide-open").hidden = !guide || active;
    for (const id of ["guide-open", "guide-enable", "guide-received", "guide-dismiss", "test-received"]) {
      $(id).setAttribute("aria-disabled", String(busy));
    }
    keepFocus("test-confirm", ["test-title"], () => {
      $("test-confirm").hidden = !active || guide.tested || testing || isDirty() || testAttempt?.id !== target.id;
      write("test-confirm-text", t(testAttempt?.accepted
        ? "请在接收端查找带“模拟测试”标记的消息，收到后再继续。"
        : "如果接收端其实已收到带“模拟测试”标记的消息，可以继续。否则请按上面的提示处理后重试。"));
      writeList("test-checks", missingChecks(snapshot));
    });
    keepFocus("guide", ["guide-title", "tab-overview"], () => {
      $("guide").hidden = !active;
      if (guide) renderGuideSteps();
    });
  }

  function renderGuideSteps() {
    const { guide, config, configured, policy, target, rules } = snapshot;
    const step = guideStep();
    const draft = configured && step < 4 && isDirty();
    const off = step > 2 && !config.enabled;
    const real = step === 4 && guide.real !== "";
    const waiting = step === 4 && !real;
    // 开启后仍会阻止发送的原因，开启前就说明。
    const blocked = step > 2 ? silence({ ...snapshot, config: { ...config, enabled: true } }) : "";
    const filtered = step > 2 && (Object.values(BOT_MUTES).some(({ key }) => snapshot[key])
      || Boolean(rules) && Object.keys(RULE_FILTERS).some((name) => rules[name].mode !== "off"));

    write("guide-progress", t`第 ${step} 步，共 4 步`);
    for (const index of GUIDE_STEPS) {
      const skipped = (index === 2 && !guide.tested) || (index === 3 && off);
      write(`guide-state-${index}`, index > step ? "" : t(index === step ? "当前" : !skipped ? "已完成"
        : index === 2 ? "未测试" : "已关闭"));
      if (index === step) $(`guide-step-${index}`).setAttribute("aria-current", "step");
      else $(`guide-step-${index}`).removeAttribute("aria-current");
    }

    write("guide-text", draft ? t("服务页有未保存的修改。请先保存或放弃，再测试或开启。")
      : step === 1 ? t("填写地址后会列出将发送的内容，请核对后保存。保存不会发送消息，也不会开启通知。")
        : step === 2 ? t("在服务页点击“发送测试通知”才会联网，只发送一条模拟通知，不会开启真实通知。")
          : step === 3 ? t(off ? "请核对以下内容。点击“开启通知”后才会发送真实通知。" : "总开关已开启，但当前设置下不会发送。")
            : real ? t(GUIDE_REAL[guide.real]) : guideWait(policy));

    const facts = off && !draft;
    if (facts) {
      const lines = sentLines(snapshot);
      writeList("guide-facts", [
        t`开启后，任务通知会发送到 ${target.host}。`, t`策略：${conditionText(policy)}`,
        lines.fields, lines.session, lines.reply, lines.tag, lines.literal,
      ].filter(Boolean));
    } else writeList("guide-facts", []);
    $("guide-facts").hidden = !facts;

    const notes = [
      blocked && (off ? t`开启后仍不会发送：${blocked}。` : t`${blocked}。`),
      waiting && t("只跟踪开启后开始的任务。等待期间不要修改设置，否则待发通知会取消。"),
      filtered && t("已启用过滤或 Orca Bot 静音，这个任务可能被拦截。"),
      facts && (isPolicyDirty() || isFiltersDirty() || isContentDirty() || isStyleDirty())
        && t("其他页有未保存的修改，以上按已保存的设置列出。"),
    ].filter(Boolean);
    write("guide-note", notes.join(i18n.gap()));
    $("guide-note").hidden = !notes.length;

    write("guide-service", t(step === 1 ? "去填写" : "返回服务页"));
    for (const [name, shown] of Object.entries({
      service: step === 1 || draft,
      test: step === 2 && !draft,
      skip: step === 2 && !draft,
      enable: facts,
      received: real,
      missing: real,
      policy: step === 3 || waiting,
      filters: filtered || blocked !== "",
      "adjust-title": facts,
      "adjust-reply": facts,
      diag: step === 4,
    })) $(`guide-${name}`).hidden = !shown;
    writeList("guide-checks", missingChecks(snapshot));
    if (!real) setHelp($("guide-missing"), false);
  }

  // 只提交动作和当前目标标识，返回是否已保存。
  async function saveGuide(action, statusId) {
    const failed = "引导进度未能确认保存，请重试。";
    const { id } = snapshot.target;
    let saved = false;
    await exclusive(async () => {
      showStatus(statusId, "正在保存…");
      try {
        const result = await request("notify.guide", { action, id });
        if (result?.snapshot) applySnapshot(result.snapshot);
        saved = result?.ok === true;
        if (saved) showStatus(statusId);
        else showStatus(statusId, sentence(result, failed), "error");
      } catch {
        showStatus(statusId, failed, "error");
      }
    });
    return saved;
  }

  for (const id of ["test-missing", "guide-missing"]) {
    $(id).addEventListener("click", () => setHelp($(id), $(id).getAttribute("aria-expanded") !== "true"));
  }

  $("test-received").addEventListener("click", async () => {
    if (busy || !snapshot || !await saveGuide("tested", "test-confirm-result") || page !== "service") return;
    show("overview", "", true);
    $("guide-title").focus({ preventScroll: true });
  });

  // 只在面板中进入下一步，不发送也不开启。
  $("guide-skip").addEventListener("click", () => {
    if (!snapshot) return;
    guideSkipped = snapshot.target.id;
    renderGuide();
  });

  $("guide-enable").addEventListener("click", () => {
    if (!busy && snapshot) setFlag("enabled", true);
  });

  $("guide-received").addEventListener("click", async () => {
    if (busy || !snapshot || !await saveGuide("received", "guide-result")) return;
    showStatus("message", "已确认能收到真实通知，引导完成。", "ok");
  });

  $("guide-dismiss").addEventListener("click", async () => {
    if (busy || !snapshot || !await saveGuide("dismiss", "guide-result")) return;
    showStatus("message", "已跳过引导，可在概览底部重新打开。", "ok");
  });

  $("guide-open").addEventListener("click", async () => {
    if (busy || !snapshot) return;
    guideSkipped = "";
    if (!await saveGuide("resume", "message") || page !== "overview") return;
    $("guide-title").focus({ preventScroll: true });
    $("guide-title").scrollIntoView({ block: "start" });
  });

  $("guide-language").addEventListener("click", () => {
    $("language").focus({ preventScroll: true });
    $("language").scrollIntoView({ block: "nearest" });
  });

  $("guide-diag").addEventListener("click", () => {
    $("diag").open = true;
    const summary = $("diag").querySelector("summary");
    summary.focus({ preventScroll: true });
    summary.scrollIntoView({ block: "start" });
  });

  // ---- 失败后手动重发与自动重试 ----
  // worker 只提供类型、原因代码和时间，通知内容与目标不进入面板。

  let resendId = ""; // 正在确认的失败通知，被取代后须重新确认
  let resendBusy = false; // 与测试一样不占用 busy，期间仍可更改设置来取消
  let retryTarget = ""; // 正在确认的接收端
  let resendTimer = 0;

  // 旧 worker 没有此字段，返回 null 时不显示相关控件。
  function parseDelivery(value) {
    if (typeof value?.autoRetry !== "boolean" || typeof value.supported !== "boolean") return null;
    const { failure } = value;
    const valid = failure && text(failure.id) !== "" && Object.hasOwn(TYPE_NAMES, failure.kind)
      && Number.isFinite(failure.expiresAt) && Math.abs(failure.expiresAt) <= 8.64e15;
    return {
      autoRetry: value.autoRetry,
      supported: value.supported,
      resending: value.resending === true,
      failure: valid ? {
        id: failure.id, kind: failure.kind, expiresAt: failure.expiresAt,
        reason: Object.hasOwn(DIAG_REASONS, failure.reason) ? DIAG_REASONS[failure.reason] : "其他原因",
      } : null,
    };
  }

  const currentFailure = () => {
    const failure = snapshot?.delivery?.failure;
    return failure && failure.expiresAt > Date.now() ? failure : null;
  };

  function renderDelivery() {
    const delivery = snapshot?.delivery ?? null;
    const failure = currentFailure();
    clearTimeout(resendTimer);
    if (failure) {
      resendTimer = setTimeout(renderDelivery, Math.min(failure.expiresAt - Date.now() + 50, 2_147_483_647));
    }
    const sending = resendBusy || Boolean(delivery?.resending);
    if (!failure || failure.id !== resendId) {
      resendId = "";
      $("resend-confirm").hidden = true;
    }
    const focusLost = !failure && $("resend").contains(document.activeElement);
    $("resend").hidden = !failure;
    if (focusLost) $("tab-overview").focus({ preventScroll: true });
    $("resend-info").textContent = failure
      ? t`${t(TYPE_NAMES[failure.kind])} · ${t(failure.reason)} · ${localTime(failure.expiresAt)}前可重新发送` : "";
    $("resend-open").disabled = busy || sending;
    $("resend-accept").disabled = busy || sending;

    $("auto-retry-section").hidden = !delivery;
    if (!delivery) return;
    const { configured, target } = snapshot;
    const canEnable = configured && delivery.supported && target.id !== "" && !isDirty();
    if (!canEnable || retryTarget !== target.id) {
      retryTarget = "";
      $("auto-retry-confirm").hidden = true;
    }
    $("auto-retry").checked = delivery.autoRetry;
    $("auto-retry").disabled = busy || !(delivery.autoRetry || canEnable);
    $("auto-retry-accept").disabled = busy;
    $("auto-retry-hint").textContent = t(!configured ? "请先保存消息服务。"
      : !delivery.supported ? "当前服务不支持幂等键，不能自动重试。"
        : isDirty() && !delivery.autoRetry ? "服务有未保存的修改，请先保存或放弃。"
          : "默认关闭。仅在超时、连接中断或 HTTP 408、502、503、504 时，约 5 秒后重试一次，两次使用同一个幂等键。更换服务后自动关闭。");
  }

  $("resend-open").addEventListener("click", () => {
    const failure = currentFailure();
    if (busy || resendBusy || !failure) return;
    resendId = failure.id;
    $("resend-confirm").hidden = false;
    $("resend-cancel").focus();
  });

  $("resend-cancel").addEventListener("click", () => {
    resendId = "";
    $("resend-confirm").hidden = true;
    $("resend-open").focus();
  });

  $("resend-accept").addEventListener("click", async () => {
    if (busy || resendBusy || !resendId || $("resend-confirm").hidden) return;
    const id = resendId;
    resendId = "";
    resendBusy = true;
    $("tab-overview").focus({ preventScroll: true }); // 按钮会随提示一起隐藏
    showStatus("message", "正在重新发送…");
    renderDelivery();
    let message = "服务已接收重新发送的通知。";
    let tone = "ok";
    try {
      const result = await request("notify.delivery", { action: "resend", id, confirmed: true });
      if (result?.snapshot) applySnapshot(result.snapshot);
      if (result?.ok !== true) {
        message = msg`重新发送未成功：${sentence(result, msg("请稍后再试。"))}`;
        tone = "error";
      }
    } catch {
      message = "未能确认重新发送的结果，请先查看手机。";
      tone = "error";
    }
    resendBusy = false;
    renderDelivery();
    showStatus("message", message, tone);
  });

  async function saveRetry(enabled) {
    const { id } = snapshot.target;
    await exclusive(async () => {
      showStatus("auto-retry-result", "正在保存…");
      const failed = "自动重试设置未能确认保存，请检查开关后重试。";
      try {
        const result = await request("notify.delivery", enabled
          ? { action: "retry", enabled, confirmed: true, target: id } : { action: "retry", enabled });
        if (result?.snapshot) applySnapshot(result.snapshot);
        if (result?.ok !== true || snapshot.delivery?.autoRetry !== enabled) {
          showStatus("auto-retry-result", reported(result, failed), "error");
          return;
        }
        showStatus("auto-retry-result", enabled ? "已开启自动重试。" : "已关闭自动重试。", "ok");
      } catch {
        showStatus("auto-retry-result", failed, "error");
      }
    });
    relay("auto-retry-result");
  }

  // 开启前须确认接收端支持，确认之前开关保持关闭。
  $("auto-retry").addEventListener("change", (event) => {
    const enabled = event.target.checked;
    renderDelivery();
    if (busy || !snapshot?.delivery) return;
    showStatus("auto-retry-result");
    if (!enabled) {
      saveRetry(false);
      return;
    }
    retryTarget = snapshot.target.id;
    $("auto-retry-confirm").hidden = false;
    $("auto-retry-cancel").focus();
  });

  $("auto-retry-cancel").addEventListener("click", () => {
    retryTarget = "";
    $("auto-retry-confirm").hidden = true;
    $("auto-retry").focus();
  });

  $("auto-retry-accept").addEventListener("click", () => {
    // 目标在确认期间被更换时，renderDelivery 已收起确认框。
    if (busy || !snapshot || !retryTarget || retryTarget !== snapshot.target.id) return;
    retryTarget = "";
    $("auto-retry-confirm").hidden = true;
    $("auto-retry").focus();
    saveRetry(true);
  });

  // ---- Windows 本机快捷命令 ----

  async function controlAction(action, statusId, successText) {
    if (busy || !snapshot?.control.known) return;
    if (!snapshot.control.available && !["unmute", "disable"].includes(action)) return;
    await exclusive(async () => {
      showStatus(statusId, "正在处理…");
      try {
        const result = await request("notify.control", { action });
        if (result?.snapshot) applySnapshot(result.snapshot);
        if (result?.ok !== true) {
          showStatus(statusId, reported(result, "操作失败，请检查后重试。"), "error");
          return;
        }
        if (!result.snapshot) {
          showStatus(statusId, "操作已完成，但未能确认最新状态，请重新打开面板。", "warn");
          return;
        }
        const feedback = typeof successText === "function" ? successText(snapshot.control) : successText;
        showStatus(statusId, typeof feedback === "string" ? feedback : feedback.message,
          typeof feedback === "string" ? "ok" : feedback.tone);
      } catch {
        showStatus(statusId, "操作失败，请确认插件仍在运行后重试。", "error");
      }
    });
    if (statusId !== "message") relay(statusId);
  }

  $("control-enabled").addEventListener("change", (event) => {
    const enabled = event.target.checked;
    controlAction(enabled ? "enable" : "disable", "control-result",
      enabled ? "已允许本机当前用户进程控制。" : "本机控制已关闭。");
  });

  $("control-check").addEventListener("click", () => {
    controlAction("check", "control-result", (control) => {
      if (!control.enabled) return "已检测到控制工具，可以开启本机控制。";
      return {
        message: control.running
          ? "本机连接正常，请在新终端运行 orca-notify status 确认 PATH 已生效。"
          : "尚未连接，请重新检测或重启 Orca。",
        tone: control.running ? "ok" : "warn",
      };
    });
  });

  for (const id of ["header-unmute", "overview-unmute", "rules-unmute"]) {
    $(id).addEventListener("click", async () => {
      await controlAction("unmute", "message", "已取消静音。");
      // 取消后按钮随提示一起隐藏，焦点交给当前标签。
      const active = document.activeElement;
      if (!active || active === document.body || active.closest("[hidden]")) {
        $(`tab-${page}`).focus({ preventScroll: true });
      }
    });
  }

  function selectCommand(node) {
    node.focus();
    const selection = window.getSelection();
    const range = document.createRange();
    range.selectNodeContents(node);
    selection.removeAllRanges();
    selection.addRange(range);
  }

  for (const button of document.querySelectorAll("[data-copy-command]")) {
    const command = button.previousElementSibling;
    button.addEventListener("click", async () => {
      const value = command.dataset.command;
      if (window.isSecureContext && typeof navigator.clipboard?.writeText === "function") {
        try {
          await navigator.clipboard.writeText(value);
          showStatus("control-copy-result", msg`已复制：${value}`, "ok");
          return;
        } catch {
          // 宿主或系统可能拒绝剪贴板；继续提供手动复制退路。
        }
      }
      selectCommand(command);
      showStatus("control-copy-result", "无法直接写入剪贴板，已选中命令，请按 Ctrl+C 复制。", "warn");
    });
  }

  // ---- 最近记录与诊断 ----
  // 只在概览中展开时定时读取，不占用保存锁，也不触发 render，因此不影响草稿和其他操作。
  // worker 只给出固定代码，文字全部来自下面的表，未知代码不会原样显示或复制。

  const DIAG_INTERVAL = 2000;
  const DIAG_LIMIT = 20;
  const DIAG_RESULTS = {
    sent: { label: "已发送", tone: "ok" },
    failed: { label: "发送失败", tone: "error" },
    dropped: { label: "未发送", tone: "" },
    unknown: { label: "结果未知", tone: "warn" },
  };
  const DIAG_REASONS = {
    accepted: "服务已接收",
    "accepted-unconfirmed": "服务已接收，未能确认是否为 Bot 会话",
    "accepted-unverified": "服务已接收，未能确认业务结果",
    business: "业务失败，服务拒绝了消息",
    "business-target": "业务失败，机器人地址无效",
    "business-security": "业务失败，未通过机器人安全设置",
    "business-rate": "业务失败，发送过于频繁",
    auth: "认证失败",
    "rate-limit": "服务限流（HTTP 429）",
    "http-client": "服务拒绝请求（HTTP 4xx）",
    "http-server": "服务端错误（HTTP 5xx）",
    "http-other": "服务返回其他状态",
    timeout: "请求超时",
    network: "网络请求失败",
    interrupted: "发送途中因静音或设置更改而中止",
    activity: "等待期间有新操作",
    expired: "等待超时，提醒已过时",
    unconfirmed: "无法确认是否无人操作",
    "not-idle": "不活跃时长未满，不补发",
    superseded: "任务已恢复或被新状态取代",
    duplicate: "本轮已提醒过",
    muted: "临时静音",
    "bot-muted": "Orca Bot 专属静音",
    "type-off": "通知类型已关闭",
    "policy-never": "策略为永远不发送",
    "rules-unreadable": "通知规则读取失败，已暂停发送",
    "rule-type": "规则预设不含此类型",
    "quiet-hours": "免打扰时段",
    "rule-workspace": "工作区过滤",
    "rule-agent": "Agent 过滤",
    "rule-unconfirmed": "查不到名称，无法确认是否在允许的范围内",
    settings: "设置已更改，待发通知已清空",
    render: "生成卡片失败",
    internal: "内部错误",
  };
  const DIAG_MONITORS = {
    none: { label: "无需监测", tone: "" },
    starting: { label: "启动中", tone: "" },
    ok: { label: "正常", tone: "ok" },
    unavailable: { label: "不可用", tone: "warn" },
    stale: { label: "采样已过期", tone: "warn" },
  };
  const DIAG_TIME = new Intl.DateTimeFormat(undefined, {
    month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23",
  });

  let diagnostics = null; // 最近一次有效数据，读取失败时为空
  let diagJob = null; // 最近一次请求，其他响应一律丢弃
  let diagTimer = 0;
  let diagError = ""; // 最近一次读取失败的说明
  let diagShown = ""; // 列表已显示的记录，未变时不重绘

  function parseDiagnostics(value) {
    const isCount = (number) => Number.isSafeInteger(number) && number >= 0;
    const { policy, monitor, pending, sending, records } = value ?? {};
    if (!Object.hasOwn(DIAG_MONITORS, monitor) || !isCount(pending) || !isCount(sending)
      || !Object.hasOwn(POLICY_HINTS, policy?.mode) || !validMinutes(policy.orcaMinutes)
      || !validMinutes(policy.systemMinutes) || !Array.isArray(records)) {
      throw new Error("invalid diagnostics");
    }
    return {
      version: /^\d+\.\d+\.\d+$/.test(value.version) ? value.version : "未知",
      platform: /^[a-z\d]{1,16}$/.test(text(value.platform)) ? value.platform : "未知",
      enabled: value.enabled === true,
      muted: value.muted === true,
      policy: {
        mode: policy.mode, orcaMinutes: policy.orcaMinutes, systemMinutes: policy.systemMinutes,
        waitForIdle: policy.waitForIdle === true,
      },
      monitor, pending, sending,
      records: records.slice(0, DIAG_LIMIT).filter((item) => (
        Number.isFinite(item?.at) && Math.abs(item.at) <= 8.64e15 && Object.hasOwn(TYPE_NAMES, item.kind)
          && Object.hasOwn(DIAG_RESULTS, item.result) && isCount(item.count)
      )).map(({ at, kind, result, reason, count }) => ({
        time: DIAG_TIME.format(new Date(at)),
        kind: TYPE_NAMES[kind],
        result,
        reason: Object.hasOwn(DIAG_REASONS, reason) ? DIAG_REASONS[reason] : "其他原因",
        count,
      })),
    };
  }

  // 解析后的记录保留中文原文，显示和复制时再翻译。
  const recordText = ({ time, kind, result, reason, count }) => ({
    time, kind: t(kind), label: t(DIAG_RESULTS[result].label), tone: DIAG_RESULTS[result].tone,
    reason: t(reason) + (count > 1 ? t`（共 ${count} 次）` : ""),
  });

  const pendingText = ({ pending, sending }) => (
    t`${pending} 条` + (sending ? t`，另有 ${sending} 条发送中` : ""));

  function diagnosticsText(data) {
    const { policy, records } = data;
    const timed = Object.hasOwn(POLICY_TIMERS, policy.mode);
    return [
      t("Notify Bridge 诊断信息"),
      t`版本：${t(data.version)}`,
      t`平台：${t(data.platform)}`,
      t`总开关：${t(data.enabled ? "开" : "关")}`,
      t`策略：${conditionText(policy) + (timed ? ` · ${t(policy.waitForIdle ? "到时补发" : "不补发")}` : "")}`,
      t`临时静音：${t(data.muted ? "是" : "否")}`,
      t`活动监测：${t(DIAG_MONITORS[data.monitor].label)}`,
      t`待发通知：${pendingText(data)}`,
      t`最近记录：${records.length ? "" : t("无")}`.trimEnd(),
      ...records.map(recordText).map(({ time, kind, label, reason }) => (
        `- ${time} · ${kind} · ${label} · ${reason}`)),
    ].join("\n");
  }

  function diagnosticsItem(record) {
    const { time, kind, label, tone, reason } = recordText(record);
    const make = (tag, className, content = "") => {
      const node = document.createElement(tag);
      node.className = className;
      node.textContent = content;
      return node;
    };
    const outcome = make("span", "", label);
    outcome.dataset.tone = tone;
    const title = make("span", "");
    title.append(`${kind} · `, outcome);
    const head = make("p", "diag-head");
    head.append(title, " ", make("span", "muted num", time));
    const item = make("li", "");
    item.append(head, make("p", "muted", reason));
    return item;
  }

  function renderDiagnostics() {
    const monitor = diagnostics && DIAG_MONITORS[diagnostics.monitor];
    $("diag-pending").textContent = diagnostics ? pendingText(diagnostics) : "—";
    $("diag-monitor").textContent = monitor ? t(monitor.label) : "—";
    $("diag-monitor").dataset.tone = monitor ? monitor.tone : "";
    $("diag-monitor-help").hidden = diagnostics?.monitor !== "unavailable";
    $("diag-copy").disabled = !diagnostics;
    // 内容未变时不重写，避免定时读取引起重复播报或打断选择。
    if ($("diag-status").textContent !== t(diagError)) showStatus("diag-status", diagError, diagError ? "error" : "");
    const records = diagnostics ? diagnostics.records : [];
    $("diag-empty").hidden = !diagnostics || records.length > 0;
    $("diag-list").hidden = !records.length;
    const shown = JSON.stringify([i18n.language(), records]);
    if (shown === diagShown) return;
    diagShown = shown;
    $("diag-list").replaceChildren(...records.map(diagnosticsItem));
  }

  async function loadDiagnostics() {
    clearTimeout(diagTimer);
    const job = {};
    diagJob = job; // 收起或离开后，未完成的响应也会作废
    if (!$("diag").open || page !== "overview" || document.hidden) return;
    let error = "";
    let next = null;
    try {
      next = parseDiagnostics(await request("notify.diagnostics", {}));
    } catch {
      error = "暂时无法读取诊断信息，正在重试。若持续出现，请更新或重启插件。";
    }
    if (diagJob !== job) return;
    diagnostics = next;
    diagError = error;
    renderDiagnostics();
    diagTimer = setTimeout(loadDiagnostics, DIAG_INTERVAL);
  }

  function clearDiagnosticsCopy() {
    showStatus("diag-copy-result");
    $("diag-text").textContent = "";
    $("diag-text").hidden = true;
  }

  $("diag").addEventListener("toggle", () => {
    if (!$("diag").open) clearDiagnosticsCopy();
    loadDiagnostics();
  });
  document.addEventListener("visibilitychange", loadDiagnostics);

  $("diag-copy").addEventListener("click", async () => {
    if (!diagnostics) return;
    const value = diagnosticsText(diagnostics);
    clearDiagnosticsCopy();
    if (window.isSecureContext && typeof navigator.clipboard?.writeText === "function") {
      try {
        await navigator.clipboard.writeText(value);
        showStatus("diag-copy-result", "已复制诊断信息。", "ok");
        return;
      } catch {
        // 宿主或系统可能拒绝剪贴板；继续提供手动复制退路。
      }
    }
    // 等待剪贴板期间已收起或离开时，不再抢焦点。
    if (!$("diag").open || page !== "overview") return;
    $("diag-text").textContent = value;
    $("diag-text").hidden = false;
    selectCommand($("diag-text"));
    showStatus("diag-copy-result", "无法直接写入剪贴板，已选中诊断信息，请按 Ctrl+C 复制。", "warn");
  });

  // ---- 导出与导入偏好 ----
  // 白名单、校验和差异文字都由 worker 按当时的语言给出，面板只显示。确认时只提交预览标识，不再提交文本。

  const PREFS_MAX = 4096; // 与 worker 一致
  let prefsToken = ""; // 当前预览的标识

  const prefsShown = () => page === "overview" && $("prefs").open;

  function closePrefsPreview() {
    prefsToken = "";
    $("prefs-preview").hidden = true;
    $("prefs-changes").replaceChildren();
    $("prefs-notes").textContent = "";
  }

  // 切换语言后，已列出的差异仍是旧语言，须重新预览。粘贴的文本保留。
  function renewPrefsPreview() {
    if (!prefsToken) return;
    const focused = $("prefs-preview").contains(document.activeElement);
    closePrefsPreview();
    showStatus("prefs-result", "语言已更改，请重新预览。", "warn");
    if (focused) $("prefs-text").focus();
  }

  function openPrefsPreview({ token, changes, notes }) {
    prefsToken = token;
    $("prefs-changes").replaceChildren(...changes.map(({ label, from, to }) => {
      const item = document.createElement("li");
      item.textContent = t`${text(label)}：${text(from)} → ${text(to)}`;
      return item;
    }));
    const hints = [...notes.map(text), (isPolicyDirty() || isContentDirty() || isStyleDirty())
      && t("未保存的草稿会保留，之后保存草稿可能覆盖导入的设置。")].filter(Boolean);
    $("prefs-notes").textContent = hints.join(i18n.gap());
    $("prefs-notes").hidden = !hints.length;
    $("prefs-preview").hidden = false;
    $("prefs-cancel").focus();
  }

  $("prefs-export").addEventListener("click", async () => {
    if (busy || !snapshot) return;
    let value = "";
    showStatus("prefs-export-result");
    $("prefs-output").hidden = true;
    await exclusive(async () => {
      try {
        const result = await request("notify.preferences", { action: "export" });
        if (result?.ok === true) value = text(result.text);
        if (!value) showStatus("prefs-export-result", reported(result, "导出失败，请重试。"), "error");
      } catch {
        showStatus("prefs-export-result", "导出失败，请确认插件已更新并仍在运行。", "error");
      }
    });
    if (!value) return;
    $("prefs-output").textContent = value;
    $("prefs-output").hidden = false;
    if (window.isSecureContext && typeof navigator.clipboard?.writeText === "function") {
      try {
        await navigator.clipboard.writeText(value);
        showStatus("prefs-export-result", "已复制偏好 JSON。", "ok");
        return;
      } catch {
        // 宿主或系统可能拒绝剪贴板；继续提供手动复制退路。
      }
    }
    if (!prefsShown()) return;
    selectCommand($("prefs-output"));
    showStatus("prefs-export-result", "无法直接写入剪贴板，已选中偏好 JSON，请按 Ctrl+C 复制。", "warn");
  });

  // 文本改动后，原来的预览不再对应。
  $("prefs-text").addEventListener("input", () => {
    closePrefsPreview();
    showStatus("prefs-result");
  });

  $("prefs").addEventListener("toggle", () => {
    if (!$("prefs").open) closePrefsPreview();
  });

  $("prefs-check").addEventListener("click", async () => {
    if (busy || !snapshot) return;
    closePrefsPreview();
    const value = $("prefs-text").value;
    if (!value.trim() || value.length > PREFS_MAX) {
      showStatus("prefs-result", value.trim() ? msg`偏好数据过长，最多 ${PREFS_MAX} 个字符。` : "请先粘贴偏好 JSON。", "error");
      $("prefs-text").focus();
      return;
    }
    let ready = null;
    await exclusive(async () => {
      showStatus("prefs-result", "正在检查…");
      try {
        const result = await request("notify.preferences", { action: "preview", text: value });
        if (result?.ok !== true) {
          showStatus("prefs-result", sentence(result, "无法预览，请检查后重试。"), "error");
        } else if (!result.changes.length) {
          const notes = result.notes.map((note) => text(note) + i18n.gap()).join("");
          showStatus("prefs-result", notes ? msg`${{ raw: notes }}没有需要导入的更改。` : "没有需要导入的更改。", "ok");
        } else {
          ready = result;
          showStatus("prefs-result");
        }
      } catch {
        showStatus("prefs-result", "无法预览，请确认插件已更新并仍在运行。", "error");
      }
    });
    // 检查期间已收起或离开时不展开，避免回来后误点。
    if (ready && prefsShown()) openPrefsPreview(ready);
  });

  $("prefs-cancel").addEventListener("click", () => {
    closePrefsPreview();
    $("prefs-check").focus();
  });

  $("prefs-apply").addEventListener("click", async () => {
    if (busy || !snapshot || !prefsToken) return;
    const token = prefsToken;
    await exclusive(async () => {
      showStatus("prefs-result", "正在导入…");
      try {
        const result = await request("notify.preferences", { action: "apply", token });
        if (result?.snapshot) applySnapshot(result.snapshot);
        if (result?.ok === true) {
          $("prefs-text").value = "";
          showStatus("prefs-result", "偏好已导入，总开关和消息服务未改变。", "ok");
        } else {
          showStatus("prefs-result", sentence(result, "导入失败，请重新预览。"), "error");
        }
      } catch {
        showStatus("prefs-result", "未能确认导入结果，请重新预览核对。", "error");
        try {
          applySnapshot(await request("notify.snapshot", {}));
        } catch {
          // 无法重新读取时，保留草稿和最后一次已知状态。
        }
      }
      closePrefsPreview();
    });
    settle("prefs-result", "prefs-apply");
  });

  $("retry").addEventListener("click", load);

  // 保存栏因提示变高时，让正在编辑的字段保持可见。
  const chrome = new ResizeObserver(() => {
    measure();
    const active = document.activeElement;
    const bar = savebars.find((item) => item.offsetHeight > 0);
    if (!bar || !active || getComputedStyle(bar).position !== "sticky") return;
    if (!bar.parentElement.contains(active) || bar.contains(active)) return;
    const { top, bottom } = active.getBoundingClientRect();
    const edge = bar.getBoundingClientRect().top;
    if (top < window.innerHeight && bottom > edge) active.scrollIntoView({ block: "nearest" });
  });
  for (const node of [$("top"), ...savebars]) chrome.observe(node);

  i18n.set(i18n.fromLocale("")); // 页面原文为中文，知道 Orca 的语言之前一律用英文
  watchLocale();
  load();
})();
