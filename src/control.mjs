import { DEFAULT_LANGUAGE, format, localize } from './i18n.mjs';
import { describePolicy } from './policy.mjs';

const KEY = 'quickControl';
const DAY = 86_400_000;
const fail = (message) => ({ ok: false, message });
const UNSUPPORTED = '快捷命令仅支持 Windows 本机，不影响通知。';
// Why the separately installed tool cannot be used. Notifications never depend on it.
const TOOL_PROBLEMS = {
  missing: '未检测到控制工具，不影响通知。需要快捷命令时，请按“安装、更新或卸载工具”操作。',
  invalid: '已安装的控制工具未通过校验，插件不会运行它，不影响通知。请用下载的原版工具重新安装。',
  unregistered: '控制工具的安装记录或用户 PATH 异常，或工具无法运行，不影响通知。请用下载的原版工具重新安装。',
  unsupported: UNSUPPORTED,
};
const ACTIONS = ['enable', 'disable', 'check', 'unmute'];
export function muteEnd(value, now) {
  if (value === 'tomorrow-08:00') {
    const date = new Date(now);
    date.setDate(date.getDate() + 1);
    date.setHours(8, 0, 0, 0);
    return date.getTime();
  }
  const match = /^([1-9][0-9]{0,3})([mh])$/.exec(value);
  if (!match) return 0;
  const duration = Number(match[1]) * (match[2] === 'm' ? 60_000 : 3_600_000);
  return duration <= 7 * DAY ? now + duration : 0;
}

export function localTime(ms, language) {
  // hour12: false 在英文区域的午夜会显示 24:00，改用 h23。
  if (language === 'en') return new Date(ms).toLocaleString('en-US', { month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
  return new Date(ms).toLocaleString('zh-CN', { month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hour12: false });
}

// Explicit projection, independent of the PC panel's richer snapshot.
function receipt(title, { device, configured, config, policy, types, outcome }, until, language) {
  const say = (key, ...args) => format(key, language, ...args);
  const onOff = (value) => say(value ? '开' : '关');
  const time = until ? localTime(until, language) : '';
  const state = !configured ? say('请先在 PC 配置消息服务') : !config.enabled ? say('总开关已关闭')
    : policy.mode === 'never' ? say('策略禁止发送')
      : !types.length ? say('未开启任何类型')
        : until ? say('静音至 {0}', time) : say('按策略发送');
  return { ok: true, message: [
    `Notify Bridge · ${device || say('本机')}`, `✓ ${say(title)}`, '',
    say('总开关　{0}', onOff(config.enabled)),
    say('策略　　{0}', localize(describePolicy(policy).text, language)),
    say('补发　　{0}', onOff(policy.waitForIdle)), say('静音　　{0}', until ? say('{0} 结束', time) : say('无')),
    say('当前　　{0}', state), say('服务　　{0}', say(configured ? '已配置' : '未配置')),
    say('类型　　{0}', types.map((name) => say(name)).join(say('、')) || say('无')),
    say('最近　　{0}', say(outcome)),
    ...(until ? [say('静音期间的消息不补发。')] : []),
  ].join('\n') };
}

export function createControl({ bridge, storage, now, timers, stopped, busy,
  read, setEnabled, setPolicy, onMute, publish, language = () => DEFAULT_LANGUAGE }) {
  let enabled = false;
  let installed = false;
  let error = '';
  let until = 0;
  let timer;
  let writing = false;
  let managing = false;
  const activeUntil = () => until > now() ? until : 0;
  function schedule() {
    timers.clearTimeout(timer);
    if (stopped() || !until) return;
    const left = until - now();
    if (left <= 0) {
      until = 0;
      onMute(false);
      return;
    }
    timer = timers.setTimeout(schedule, Math.min(left, 60_000));
    timer?.unref?.();
  }
  async function persist(nextEnabled, nextUntil) {
    await storage.set(KEY, { enabled: nextEnabled, muteUntil: nextUntil });
    if (stopped()) throw new Error('stopped');
    enabled = nextEnabled;
    const previous = until;
    until = nextUntil > now() ? nextUntil : 0;
    if (until !== previous) {
      schedule();
      onMute(Boolean(until));
    }
  }
  // Failures are fixed source text, translated once here. Receipts are already localized.
  async function execute(command) {
    const reply = await run(command);
    return reply.ok ? reply : { ...reply, message: localize(reply.message, language()) };
  }
  async function run(command) {
    if (!enabled || stopped()) return fail('本机控制已关闭。');
    if (command === 'status') return receipt('通知状态', read(), activeUntil(), language());
    if (writing || busy() || managing) return fail('设置正在更新，请稍后重试。');
    writing = true;
    try {
      const { config, policy, configured } = read();
      let title;
      if (command === 'on' || command === 'off') {
        const next = command === 'on';
        if (next && !configured) return fail('请先在 PC 配置消息服务。');
        // Retry a failed off write even if the worker already paused locally.
        if (!next || !config.enabled) await setEnabled(next);
        title = next ? '总开关已开启' : '总开关已关闭';
      } else if (command === 'unmute') {
        await persist(enabled, 0);
        title = '已取消临时静音';
      } else if (/^mute [^\s]+$/.test(command)) {
        const end = muteEnd(command.slice(5), now());
        if (!end) return fail('静音时长无效，最长 7 天。');
        await persist(enabled, end);
        title = '已设置临时静音';
      } else {
        const match = /^mode (orca|system|always|never)(?: ([1-9]\d{0,2}))?$/.exec(command);
        if (!match || (match[2] && !['orca', 'system'].includes(match[1]))) return fail('不支持该命令。');
        const [, mode, minutes] = match;
        const next = { ...policy, mode };
        if (minutes) next[`${mode}Minutes`] = Number(minutes);
        if (mode !== policy.mode || (minutes && Number(minutes) !== policy[`${mode}Minutes`])) {
          const result = await setPolicy(next);
          if (!result.ok) return fail(result.error);
        }
        title = '发送策略已保存';
      }
      return stopped() ? fail('插件已停止。') : receipt(title, read(), activeUntil(), language());
    } catch { return fail('保存设置失败，请核对当前状态。'); }
    finally { writing = false; }
  }
  // While control is off this only reads and hashes the file, without running it.
  // A tool that was never installed is a normal state, not an error, unless needed.
  async function detect(full = enabled) {
    const state = await (full ? bridge.verify() : bridge.inspect());
    installed = state === 'ready';
    const problem = installed ? '' : TOOL_PROBLEMS[state] ?? TOOL_PROBLEMS.invalid;
    error = enabled || state !== 'missing' ? problem : '';
    return problem;
  }
  async function connect() {
    if (stopped() || !enabled || !installed || !bridge.available) return;
    await bridge.start(execute, (message) => { error = message; publish(); });
  }
  async function load() {
    try {
      const saved = await storage.get(KEY);
      if (saved != null) {
        if (typeof saved.enabled !== 'boolean' || !Number.isSafeInteger(saved.muteUntil)
          || saved.muteUntil < 0 || saved.muteUntil > 8.64e15) throw new Error('invalid');
        enabled = saved.enabled;
        until = saved.muteUntil > now() ? saved.muteUntil : 0;
        schedule();
      }
    } catch {
      error = '读取快捷设置失败，已暂停通知，请检查后手动开启。';
      return false;
    }
    if (bridge.available && !stopped()) {
      try {
        await detect();
        await connect();
      } catch { error = '启动本机控制失败，请检查其他 Orca 实例。'; }
    }
    return true;
  }
  async function manage(action) {
    if (stopped() || managing || writing || busy()) return '请稍后重试。';
    if (!ACTIONS.includes(action)) return '不支持该操作。';
    // A setting saved on Windows can still be turned off elsewhere.
    if (!bridge.available && (action === 'enable' || action === 'check')) return UNSUPPORTED;
    managing = true;
    try {
      let problem = '';
      switch (action) {
        case 'disable':
          await persist(false, activeUntil());
          bridge.stop();
          error = '';
          if (bridge.available) await detect();
          break;
        case 'enable':
          problem = await detect(true);
          if (problem) return problem;
          await persist(true, activeUntil());
          await connect();
          break;
        case 'check':
          problem = await detect();
          if (problem) { bridge.stop(); return problem; }
          if (!enabled) break;
          await connect();
          await bridge.check();
          break;
        case 'unmute': await persist(enabled, 0); break;
      }
      return '';
    } catch {
      error = '操作失败，请检查设置存储和本机连接，确认没有其他 Orca 实例已开启控制。';
      return error;
    } finally { managing = false; publish(); }
  }
  return {
    load, manage, activeUntil,
    refresh() { if (until && !activeUntil()) schedule(); },
    snapshot: () => ({ enabled, installed, running: bridge.running(), available: bridge.available,
      error, muteUntil: activeUntil() }),
    stop() { timers.clearTimeout(timer); bridge.stop(); },
  };
}
