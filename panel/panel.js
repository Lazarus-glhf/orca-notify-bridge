(() => {
  "use strict";

  const KEYS = ["enabled", "attention", "success", "failure", "cancelled", "neutral"];
  const PRESETS = { apprise: "Apprise", feishu: "飞书卡片", custom: "自定义 JSON" };
  const FIELDS = ["preset", "url", "headers", "template"];
  const LOCKABLE = [
    ...FIELDS, "use-example", "discard", "clear", "confirm-clear", "cancel-clear",
    "preview-kind", "preview",
    "policy-mode", "policy-orca", "policy-system", "policy-discard",
    "content-enabled", "content-summary", "content-mode", "content-max", "content-question", "content-detect",
    "content-workspace", "content-agent", "content-code", "content-duration", "content-time", "content-discard",
    "style-preset", "style-title", "style-body", "style-show-title", "style-kind", "style-missing",
    "style-discard", "style-copy", "style-confirm-copy", "style-cancel-copy",
  ];

  const POLICY_HINTS = {
    orca: "仅 Windows。Orca 在前台但无人操作，或切到其他软件，都会计时。未满时长则等待剩余时间，期间回到 Orca 操作或提醒过时就取消。",
    system: "仅 Windows。整机没有键盘和鼠标输入时计时。未满时长则等待剩余时间，期间有输入或提醒过时就取消。",
    always: "不检测活跃状态，直接发送，不限平台。",
    never: "不检测，也不发送任何通知。",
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
  const CHARS_MIN = 50;
  const CHARS_MAX = 1000;
  const CHARS_ERROR = `最多字数请填写 ${CHARS_MIN} 到 ${CHARS_MAX} 的整数。`;

  const DEFAULT_PRESET = "status";
  const BUILTIN_STYLES = ["status", "session", "compact", "detail"];
  const STYLE_HINTS = {
    status: "先看状态和待确认事项，再看是哪个会话。",
    session: "先看是哪个会话，再看结果。",
    compact: "只留两行，适合手机横幅。",
    detail: "逐项列出“消息内容”中开启的字段。",
    custom: "自行编写标题和正文。",
  };
  const STYLE_VARS = [
    "session", "code", "agent", "workspace", "status", "icon",
    "detail", "duration", "time", "event", "type", "color",
    "reply", "summary", "question", "conclusion", "topic", "replyStatus",
  ];
  const TITLE_MAX = 120;
  const BODY_MAX = 1000;
  const SAMPLE_DELAY = 250;

  const $ = (id) => document.getElementById(id);
  const switches = [...document.querySelectorAll("[data-key]")];

  let snapshot = null;
  let busy = false;
  let subscribed = false;
  let stale = false; // 编辑草稿期间，已保存的目标被别处更改
  let styleStale = false; // 编辑草稿期间，已保存的样式被别处更改
  let policyStale = false; // 编辑草稿期间，已保存的策略被别处更改
  let contentStale = false; // 编辑草稿期间，已保存的消息内容设置被别处更改
  let sampleJob = null; // 最近一次示例请求，其他响应一律丢弃
  let sampleTimer = 0;

  const bridge = () => window.orca?.plugin;

  async function request(method, params) {
    const plugin = bridge();
    if (typeof plugin?.request !== "function") throw new Error("bridge unavailable");
    return plugin.request(method, params);
  }

  // textarea 会把换行统一为 LF，比较草稿前需保持一致。
  const text = (value) => (typeof value === "string" ? value.replace(/\r\n?/g, "\n") : "");

  // 单行输入框会去掉换行，标题比较前同样处理。
  const parseTemplates = (value) => ({
    title: text(value.title).replace(/\n/g, ""),
    body: text(value.body),
  });

  const validMinutes = (value) => Number.isInteger(value) && value >= 1 && value <= MINUTES_MAX;
  const validChars = (value) => Number.isInteger(value) && value >= CHARS_MIN && value <= CHARS_MAX;

  function parseSnapshot(value) {
    if (KEYS.some((key) => typeof value?.config?.[key] !== "boolean")
      || !Object.hasOwn(POLICY_HINTS, value.policy?.mode)
      || !validMinutes(value.policy.orcaMinutes)
      || !validMinutes(value.policy.systemMinutes)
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
      platform: text(value.platform),
      policy: {
        mode: value.policy.mode,
        orcaMinutes: value.policy.orcaMinutes,
        systemMinutes: value.policy.systemMinutes,
      },
      content: {
        mode: value.content.mode,
        maxChars: value.content.maxChars,
        ...Object.fromEntries(Object.keys(CONTENT_FLAGS).map((key) => [key, value.content[key]])),
      },
      target: {
        preset: value.target.preset,
        host: text(value.target.host),
        template: text(value.target.template),
      },
      example: text(value.example),
      style: {
        preset: value.style.preset,
        ...parseTemplates(value.style),
        showTitle: value.style.showTitle !== false,
      },
      styles: Object.fromEntries(BUILTIN_STYLES.map((key) => [key, parseTemplates(value.styles[key])])),
    };
  }

  function showStatus(id, message = "", tone = "") {
    $(id).textContent = message;
    $(id).dataset.tone = tone;
  }

  // ---- 策略草稿，与其他草稿互不影响 ----

  // 无效的分钟数读作 NaN。
  function readMinutes(field) {
    const raw = $(field).value.trim();
    const value = /^\d+$/.test(raw) ? Number(raw) : NaN;
    return validMinutes(value) ? value : NaN;
  }

  const readPolicy = () => ({
    mode: $("policy-mode").value,
    orcaMinutes: readMinutes("policy-orca"),
    systemMinutes: readMinutes("policy-system"),
  });

  // NaN 不等于任何值，因此无效输入始终视为未保存。
  const samePolicy = (a, b) => (
    a.mode === b.mode && a.orcaMinutes === b.orcaMinutes && a.systemMinutes === b.systemMinutes
  );

  const isPolicyDirty = () => Boolean(snapshot) && !samePolicy(readPolicy(), snapshot.policy);

  function clearPolicyInvalid() {
    for (const { field } of Object.values(POLICY_TIMERS)) $(field).removeAttribute("aria-invalid");
  }

  function resetPolicy() {
    $("policy-mode").value = snapshot.policy.mode;
    for (const { field, key } of Object.values(POLICY_TIMERS)) $(field).value = String(snapshot.policy[key]);
    policyStale = false;
    clearPolicyInvalid();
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
  });

  // 与策略相同，NaN 始终视为未保存。
  const sameContent = (a, b) => (
    a.mode === b.mode && a.maxChars === b.maxChars
      && Object.keys(CONTENT_FLAGS).every((key) => a[key] === b[key])
  );

  const isContentDirty = () => Boolean(snapshot) && !sameContent(readContent(), snapshot.content);

  // 两个开关都开启才会读取回复。
  const readsReply = (content) => content.enabled && content.showSummary;

  function resetContent() {
    $("content-mode").value = snapshot.content.mode;
    $("content-max").value = String(snapshot.content.maxChars);
    for (const [key, id] of Object.entries(CONTENT_FLAGS)) $(id).checked = snapshot.content[key];
    contentStale = false;
    $("content-max").removeAttribute("aria-invalid");
    clearPreview();
  }

  // ---- 目标草稿 ----

  function isDirty() {
    if (!snapshot) return false;
    const { preset, template } = snapshot.target;
    return $("preset").value !== preset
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

  function validHeaders(raw) {
    try {
      const value = JSON.parse(raw);
      if (!value || typeof value !== "object" || Array.isArray(value)) return false;
      if (Object.values(value).some((item) => typeof item !== "string")) return false;
      new Headers(value); // 借浏览器校验名称和值
      return true;
    } catch {
      return false;
    }
  }

  function readTarget() {
    clearInvalid();
    const preset = $("preset").value;
    const url = $("url").value.trim();
    const headers = $("headers").value.trim();
    const target = { preset, template: draftTemplate() };

    if (url) {
      const error = urlError(url);
      if (error) return invalid("url", error);
      target.url = url;
    } else if (needsUrl()) {
      return invalid("url", "请填写目标地址。");
    }

    if (headers && !validHeaders(headers)) {
      return invalid("headers", "请求头须为 JSON 对象，名称有效且值均为字符串。");
    }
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
  });

  const sameTemplates = (a, b) => a.title === b.title && a.body === b.body;
  const sameStyle = (a, b) => (
    a.preset === b.preset && a.showTitle === b.showTitle && sameTemplates(a, b)
  );

  const isStyleDirty = () => Boolean(snapshot) && !sameStyle(readStyle(), snapshot.style);

  // 内置样式不使用自定义文字，改用已保存的值，避免未完成的草稿影响预览。
  function previewStyle() {
    const style = readStyle();
    if (style.preset === "custom") return style;
    return { ...style, title: snapshot.style.title, body: snapshot.style.body };
  }

  function templateError(value, name, max) {
    if (value.length > max) return `${name}最多 ${max} 字。`;
    const rest = value.replace(/\{\{([a-zA-Z]+)\}\}/g, (match, key) => (STYLE_VARS.includes(key) ? " " : match));
    if (/\{\{|\}\}/.test(rest)) return `${name}中有无法识别的变量，请对照样式变量列表。`;
    if (/[a-z][a-z\d+.-]*:\/\/|\bwww\.|\]\(|javascript:|<[a-z/!]/i.test(rest)) {
      return `${name}中不能包含脚本或链接。`;
    }
    return "";
  }

  // 返回首个有误的字段，无误时返回 null。
  function styleProblem({ preset, title, body }) {
    const checks = [["style-title", title, "标题", TITLE_MAX], ["style-body", body, "正文", BODY_MAX]];
    for (const [field, value, name, max] of checks) {
      const message = preset === "custom" && !value.trim()
        ? `请填写${name}模板。`
        : templateError(value, name, max);
      if (message) return { field, message };
    }
    return null;
  }

  function clearStyleInvalid() {
    $("style-title").removeAttribute("aria-invalid");
    $("style-body").removeAttribute("aria-invalid");
  }

  function resetStyle() {
    const { preset, title, body, showTitle } = snapshot.style;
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

  function showSampleError(message) {
    $("style-sample").dataset.outdated = "true";
    showStatus("style-sample-result", message, "error");
  }

  // 参数未变时不重复请求，后台推送因此不会引起多余刷新。
  function queueSample(delay = SAMPLE_DELAY) {
    if (!snapshot) return;
    const params = {
      style: previewStyle(),
      kind: $("style-kind").value,
      missing: $("style-missing").checked,
      content: readContent(),
      replyExample: $("style-reply").value,
    };
    const key = JSON.stringify([params, snapshot.styles]);
    if (sampleJob?.key === key) return;
    const job = { key, params };
    sampleJob = job;
    clearTimeout(sampleTimer);
    sampleTimer = setTimeout(() => loadSample(job), delay);
  }

  async function loadSample(job) {
    const { params } = job;
    if (Number.isNaN(params.content.maxChars)) {
      showSampleError(CHARS_ERROR);
      return;
    }
    const problem = params.style.preset === "custom" ? styleProblem(params.style) : null;
    if (problem) {
      showSampleError(problem.message);
      return;
    }
    try {
      const result = await request("notify.sample", params);
      if (sampleJob !== job) return;
      if (result?.ok !== true || typeof result.title !== "string" || typeof result.body !== "string") {
        showSampleError(text(result?.error) || "无法生成示例，请检查模板。");
        return;
      }
      const card = $("style-sample");
      const color = text(result.color);
      $("style-sample-title").textContent = result.title;
      $("style-sample-body").textContent = result.body;
      if (CSS.supports("color", color)) card.style.setProperty("--sample-color", color);
      else card.style.removeProperty("--sample-color");
      card.dataset.outdated = "false";
      card.hidden = false;
      showStatus("style-sample-result");
    } catch {
      if (sampleJob !== job) return;
      sampleJob = null;
      showSampleError("示例生成失败，修改样式后会重试。");
    }
  }

  // ---- 渲染 ----

  function updateControls() {
    const locked = busy || !snapshot;
    for (const input of switches) input.disabled = locked;
    for (const id of LOCKABLE) $(id).disabled = locked;
    $("save").disabled = locked || !isDirty();
    $("style-save").disabled = locked || !isStyleDirty();
    $("policy-save").disabled = locked || !isPolicyDirty();
    $("content-save").disabled = locked || !isContentDirty();
    // 只有会读取回复的正常结束事件才有回复可模拟。
    const canSimulate = readsReply(readContent()) && $("style-kind").value === "success";
    $("style-reply").disabled = locked || !canSimulate;
    $("style-reply-hint").hidden = canSimulate;
    $("style-default").disabled = locked
      || ($("style-preset").value === DEFAULT_PRESET && $("style-show-title").checked);
    $("retry").disabled = busy;
    $("panel").setAttribute("aria-busy", String(busy));
  }

  function renderPolicy() {
    const mode = $("policy-mode").value;
    const dirty = isPolicyDirty();
    for (const [key, { field }] of Object.entries(POLICY_TIMERS)) $(`${field}-field`).hidden = key !== mode;
    $("policy-hint").textContent = POLICY_HINTS[mode];
    $("policy-state").textContent = dirty ? "未保存" : "已保存";
    $("policy-state").dataset.tone = dirty ? "warn" : "ok";
    $("policy-discard").hidden = !dirty;
    $("policy-stale-note").hidden = busy || !policyStale || !dirty;
  }

  function contentHint(content) {
    if (!content.enabled) return "当前选择：不读取回复。";
    if (!content.showSummary) return "回复摘要已关闭，因此不会读取回复。";
    return CONTENT_HINTS[content.mode];
  }

  function renderContent() {
    const content = readContent();
    const dirty = isContentDirty();
    $("content-reply-fields").hidden = !content.enabled;
    $("content-hint").textContent = contentHint(content);
    $("content-state").textContent = dirty ? "未保存" : "已保存";
    $("content-state").dataset.tone = dirty ? "warn" : "ok";
    $("content-discard").hidden = !dirty;
    $("content-stale-note").hidden = busy || !contentStale || !dirty;
  }

  // 摘要只反映已保存的设置，不受草稿影响。
  function summaryText({ config, configured, policy }, isWindows) {
    if (!config.enabled) return "已关闭";
    if (policy.mode === "never") return "已开启，但策略为永远不发送";
    if (!configured) return "已开启，等待配置目标";
    if (policy.mode === "always") return "已开启，永远发送";
    if (!isWindows) return "已开启，当前平台不发送";
    return policy.mode === "orca"
      ? `已开启，Orca 不活跃 ${policy.orcaMinutes} 分钟后发送`
      : `已开启，系统不活跃 ${policy.systemMinutes} 分钟后发送`;
  }

  function renderStyle() {
    const { preset, title, body } = readStyle();
    const custom = preset === "custom";
    const dirty = isStyleDirty();
    $("style-hint").textContent = STYLE_HINTS[preset];
    $("style-fields").hidden = !custom;
    $("style-copy").hidden = custom;
    $("style-title-count").textContent = `${title.length}/${TITLE_MAX}`;
    $("style-body-count").textContent = `${body.length}/${BODY_MAX}`;
    $("style-state").textContent = dirty ? "未保存" : "已保存";
    $("style-state").dataset.tone = dirty ? "warn" : "ok";
    $("style-discard").hidden = !dirty;
    $("style-stale-note").hidden = busy || !styleStale || !dirty;
  }

  function renderForm() {
    const preset = $("preset").value;
    const { configured } = snapshot;
    const dirty = isDirty();
    const newUrl = needsUrl() || $("url").value.trim() !== "";

    $("template-field").hidden = preset !== "custom";
    $("use-example").hidden = $("template").value.trim() !== "" || !snapshot.example;

    $("url").placeholder = needsUrl() ? "https://…" : "留空沿用已保存的地址";
    $("url").setAttribute("aria-required", String(needsUrl()));
    $("url-help").textContent = "仅发送至此服务，保存后仅显示主机名。";
    $("headers-help").textContent = newUrl
      ? "填写新地址时请重新填写认证头，留空即无认证。"
      : "留空沿用已保存的请求头，输入 {} 可删除。不回显。";

    $("target-state").textContent = dirty ? "未保存" : configured ? "已保存" : "未配置";
    $("target-state").dataset.tone = !dirty && configured ? "ok" : "warn";
    $("stale-note").hidden = busy || !stale || !dirty;
    $("draft-note").hidden = !dirty || !configured || !$("stale-note").hidden;
    $("discard").hidden = !dirty;
    $("clear").hidden = !configured;
    if (!configured) $("confirm").hidden = true;
  }

  function render() {
    if (snapshot) {
      const { config, configured, last, platform, policy, target } = snapshot;
      const isWindows = /^win/i.test(platform);
      for (const input of switches) input.checked = config[input.dataset.key];

      $("summary").textContent = summaryText(snapshot, isWindows);
      $("current-target").textContent = configured
        ? [PRESETS[target.preset], target.host].filter(Boolean).join(" · ")
        : "尚未配置";
      $("last").textContent = last || "暂无记录";
      $("platform-note").hidden = !platform || isWindows || !Object.hasOwn(POLICY_TIMERS, policy.mode);
      $("retry").hidden = true;
      renderPolicy();
      renderContent();
      renderStyle();
      renderForm();
    }
    updateControls();
  }

  function applySnapshot(value) {
    const next = parseSnapshot(value);
    const keepDraft = isDirty();
    if (keepDraft && (next.target.preset !== snapshot.target.preset
      || next.target.host !== snapshot.target.host)) stale = true;
    const keepStyle = isStyleDirty();
    if (keepStyle && !sameStyle(next.style, snapshot.style)) styleStale = true;
    const keepPolicy = isPolicyDirty();
    if (keepPolicy && !samePolicy(next.policy, snapshot.policy)) policyStale = true;
    const keepContent = isContentDirty();
    if (keepContent && !sameContent(next.content, snapshot.content)) contentStale = true;
    snapshot = next;
    if (!keepPolicy && isPolicyDirty()) resetPolicy();
    if (!isPolicyDirty()) policyStale = false;
    if (!keepContent && isContentDirty()) resetContent();
    if (!isContentDirty()) contentStale = false;
    if (!keepStyle && isStyleDirty()) resetStyle();
    if (!isStyleDirty()) styleStale = false;
    if (!keepDraft) {
      const { preset, template } = next.target;
      if ($("preset").value !== preset || $("template").value !== template || stale) resetForm();
    }
    render();
    queueSample(0);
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

  function load() {
    return exclusive(async () => {
      showStatus("message");
      $("summary").textContent = "正在读取设置…";
      subscribe();
      try {
        applySnapshot(await request("notify.snapshot", {}));
      } catch {
        if (snapshot) return;
        $("summary").textContent = "设置不可用";
        showStatus("message", "无法读取设置，请确认插件已启用且为最新版本。", "error");
        $("retry").hidden = false;
      }
    });
  }

  // 不展示或记录底层错误，防止其中夹带地址或凭据。
  async function configure(params, statusId, failureText) {
    showStatus(statusId, "正在保存…");
    try {
      applySnapshot(await request("notify.configure", params));
      return true;
    } catch {
      showStatus(statusId, failureText, "error");
      try {
        applySnapshot(await request("notify.snapshot", {}));
      } catch {
        // 无法重新读取时，回到最后一次已知状态。
      }
      return false;
    }
  }

  // ---- 交互 ----

  for (const input of switches) {
    input.addEventListener("change", () => {
      if (busy || !snapshot) {
        render();
        return;
      }
      const key = input.dataset.key;
      const { checked } = input;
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
    });
  }

  function policyChanged() {
    if (!snapshot) return;
    clearPolicyInvalid();
    showStatus("policy-result");
    renderPolicy();
    updateControls();
  }

  $("policy-mode").addEventListener("change", () => {
    if (!snapshot) return;
    // 隐藏的输入若无效则恢复已保存的值，避免看不见的错误阻止保存。
    for (const [mode, { field, key }] of Object.entries(POLICY_TIMERS)) {
      if (mode !== $("policy-mode").value && Number.isNaN(readMinutes(field))) {
        $(field).value = String(snapshot.policy[key]);
      }
    }
    policyChanged();
  });
  $("policy-orca").addEventListener("input", policyChanged);
  $("policy-system").addEventListener("input", policyChanged);

  $("policy-discard").addEventListener("click", () => {
    if (busy || !snapshot) return;
    resetPolicy();
    policyChanged();
    showStatus("policy-result", "已放弃未保存的策略修改。");
    $("policy-mode").focus();
  });

  $("policy-save").addEventListener("click", async () => {
    if (busy || !snapshot || !isPolicyDirty()) return;
    const policy = readPolicy();
    clearPolicyInvalid();
    const wrong = Object.values(POLICY_TIMERS).find(({ key }) => Number.isNaN(policy[key]));
    if (wrong) {
      $(wrong.field).setAttribute("aria-invalid", "true");
      showStatus("policy-result", `请填写 1 到 ${MINUTES_MAX} 的整数分钟。`, "error");
      $(wrong.field).focus();
      return;
    }
    await exclusive(async () => {
      showStatus("policy-result", "正在保存…");
      try {
        const result = await request("notify.policy", { policy });
        if (result?.ok !== true) {
          showStatus("policy-result", text(result?.error) || "策略未保存，请检查后重试。", "error");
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
    $("policy-result").focus();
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
      // 关闭读取会隐藏字数，无效时恢复已保存的值，避免看不见的错误阻止保存。
      if (snapshot && !$("content-enabled").checked && Number.isNaN(readMaxChars())) {
        $("content-max").value = String(snapshot.content.maxChars);
      }
      contentChanged(0);
    });
  }
  $("content-mode").addEventListener("change", () => contentChanged(0));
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
          showStatus("content-result", text(result?.error) || "内容设置未保存，请检查后重试。", "error");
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
    $("content-result").focus();
  });

  function draftChanged() {
    if (!snapshot) return;
    clearInvalid();
    showStatus("target-result");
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
  $("template").addEventListener("input", () => {
    clearPreview();
    draftChanged();
  });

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

  $("style-preset").addEventListener("change", () => styleChanged(0));
  $("style-show-title").addEventListener("change", () => styleChanged(0));
  $("style-title").addEventListener("input", () => styleChanged());
  $("style-body").addEventListener("input", () => styleChanged());

  function copyStyle() {
    const source = snapshot.styles[$("style-preset").value];
    if (!source) return;
    $("style-title").value = source.title;
    const content = readContent();
    const fields = readsReply(content) ? (content.mode === "excerpt"
      ? ["{{reply}}"] : ["{{question}}", "{{summary}}"]) : [];
    $("style-body").value = [...fields, source.body].join("\n");
    $("style-preset").value = "custom";
    styleChanged(0);
    showStatus("style-result", "已复制基础模板，请预览并按需调整字段。保存后生效。");
    $("style-title").focus();
  }

  $("style-copy").addEventListener("click", () => {
    if (busy || !snapshot) return;
    const draft = readStyle();
    const replaceable = (!draft.title.trim() && !draft.body.trim())
      || Object.values(snapshot.styles).some((item) => sameTemplates(item, draft));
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
      ? "已还原为状态/待办优先，保存后生效。自定义内容仍保留。"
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
    const problem = styleProblem(style);
    clearStyleInvalid();
    $("style-confirm").hidden = true;
    if (problem) {
      const custom = style.preset === "custom";
      if (custom) $(problem.field).setAttribute("aria-invalid", "true");
      showStatus("style-result", custom ? problem.message : `自定义草稿有误，${problem.message}`, "error");
      $(custom ? problem.field : "style-preset").focus();
      return;
    }
    await exclusive(async () => {
      showStatus("style-result", "正在保存…");
      try {
        const result = await request("notify.style", { style });
        if (result?.ok !== true) {
          showStatus("style-result", text(result?.error) || "样式未保存，请检查后重试。", "error");
          return;
        }
        applySnapshot(result.snapshot);
        if (snapshot.style.preset !== style.preset || snapshot.style.showTitle !== style.showTitle) {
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
    $("style-result").focus();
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
    await exclusive(async () => {
      const saved = await configure(
        { config: { ...snapshot.config, enabled: false }, target },
        "target-result",
        "目标未能确认保存，请检查地址、请求头和模板后重试。",
      );
      if (!saved) return;
      if (!snapshot.configured || snapshot.config.enabled || snapshot.target.preset !== target.preset) {
        showStatus("target-result", "目标未能确认生效，请检查后重试。", "error");
        return;
      }
      resetForm();
      showStatus("target-result", "目标已保存，总开关已关闭。请核对后手动开启。", "ok");
    });
    $("target-result").focus();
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
    $("target-result").focus();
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
          showStatus("preview-result", text(result?.error) || "无法生成预览，请检查模板。", "error");
        }
      } catch {
        showStatus("preview-result", "预览失败，请重试。", "error");
      }
    });
  });

  $("retry").addEventListener("click", load);

  load();
})();
