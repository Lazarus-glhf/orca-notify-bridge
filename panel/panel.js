(() => {
  "use strict";

  const KEYS = ["enabled", "attention", "success", "failure", "cancelled", "neutral"];
  const PRESETS = { apprise: "Apprise", feishu: "飞书卡片", custom: "自定义 JSON" };
  const FIELDS = ["preset", "url", "headers", "template"];
  const LOCKABLE = [
    ...FIELDS, "use-example", "discard", "clear", "confirm-clear", "cancel-clear",
    "preview-kind", "preview", "check",
  ];

  const $ = (id) => document.getElementById(id);
  const switches = [...document.querySelectorAll("[data-key]")];

  let snapshot = null;
  let busy = false;
  let subscribed = false;
  let stale = false; // 编辑草稿期间，已保存的目标被别处更改

  const bridge = () => window.orca?.plugin;

  async function request(method, params) {
    const plugin = bridge();
    if (typeof plugin?.request !== "function") throw new Error("bridge unavailable");
    return plugin.request(method, params);
  }

  // textarea 会把换行统一为 LF，比较草稿前需保持一致。
  const text = (value) => (typeof value === "string" ? value.replace(/\r\n?/g, "\n") : "");

  function parseSnapshot(value) {
    if (KEYS.some((key) => typeof value?.config?.[key] !== "boolean")
      || !Object.hasOwn(PRESETS, value.target?.preset)) {
      throw new Error("invalid snapshot");
    }
    return {
      config: Object.fromEntries(KEYS.map((key) => [key, value.config[key]])),
      configured: value.configured === true,
      last: text(value.last).trim(),
      platform: text(value.platform),
      target: {
        preset: value.target.preset,
        host: text(value.target.host),
        template: text(value.target.template),
      },
      example: text(value.example),
    };
  }

  function showStatus(id, message = "", tone = "") {
    $(id).textContent = message;
    $(id).dataset.tone = tone;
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

  // ---- 渲染 ----

  function updateControls() {
    const locked = busy || !snapshot;
    for (const input of switches) input.disabled = locked;
    for (const id of LOCKABLE) $(id).disabled = locked;
    $("save").disabled = locked || !isDirty();
    $("retry").disabled = busy;
    $("panel").setAttribute("aria-busy", String(busy));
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
      const { config, configured, last, platform, target } = snapshot;
      const isWindows = /^win/i.test(platform);
      for (const input of switches) input.checked = config[input.dataset.key];

      $("summary").textContent = !config.enabled ? "已关闭"
        : !configured ? "已开启，等待配置目标"
        : !isWindows ? "已开启，当前平台不发送"
        : "已开启，仅在后台时发送";
      $("current-target").textContent = configured
        ? [PRESETS[target.preset], target.host].filter(Boolean).join(" · ")
        : "尚未配置";
      $("last").textContent = last || "暂无记录";
      $("platform-note").hidden = !platform || isWindows;
      $("retry").hidden = true;
      renderForm();
    }
    updateControls();
  }

  function applySnapshot(value) {
    const next = parseSnapshot(value);
    const keepDraft = isDirty();
    if (keepDraft && (next.target.preset !== snapshot.target.preset
      || next.target.host !== snapshot.target.host)) stale = true;
    snapshot = next;
    if (!keepDraft) {
      const { preset, template } = next.target;
      if ($("preset").value !== preset || $("template").value !== template || stale) resetForm();
    }
    render();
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
  $("preview-kind").addEventListener("change", clearPreview);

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
    const params = {
      preset: $("preset").value,
      template: draftTemplate(),
      kind: $("preview-kind").value,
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

  $("check").addEventListener("click", () => {
    exclusive(async () => {
      showStatus("check-result", "请现在切到其他窗口，约 3 秒后检测…");
      try {
        const { state } = await request("notify.check", {});
        if (state === "inactive") {
          showStatus("check-result", "Orca 在后台，符合发送条件。", "ok");
        } else if (state === "active") {
          showStatus("check-result", "Orca 在前台，不会发送。若刚才已切走，请重试。", "warn");
        } else {
          showStatus("check-result", "状态未知，不会发送。", "warn");
        }
      } catch {
        showStatus("check-result", "检测失败，请重试。", "error");
      }
    });
  });

  $("retry").addEventListener("click", load);

  load();
})();
