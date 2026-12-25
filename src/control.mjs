import { describePolicy } from './policy.mjs';

const KEY = 'quickControl';
const DAY = 86_400_000;
const fail = (message) => ({ ok: false, message });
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

export function localTime(ms) {
  return new Date(ms).toLocaleString('zh-CN', { month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hour12: false });
}

// Explicit projection, independent of the PC panel's richer snapshot.
function receipt(title, { device, configured, config, policy, types, outcome }, until) {
  const state = !configured ? '请先在 PC 配置消息服务' : !config.enabled ? '总开关已关闭'
    : policy.mode === 'never' ? '策略禁止发送'
      : !types.length ? '未开启任何类型'
        : until ? `静音至 ${localTime(until)}` : '按策略发送';
  return { ok: true, message: [
    `Notify Bridge · ${device || '本机'}`, `✓ ${title}`, '',
    `总开关　${config.enabled ? '开' : '关'}`, `策略　　${describePolicy(policy).text}`,
    `补发　　${policy.waitForIdle ? '开' : '关'}`, `静音　　${until ? localTime(until) + ' 结束' : '无'}`,
    `当前　　${state}`, `服务　　${configured ? '已配置' : '未配置'}`,
    `类型　　${types.join('、') || '无'}`, `最近　　${outcome}`,
    ...(until ? ['静音期间的消息不补发。'] : []),
  ].join('\n') };
}

export function createControl({ bridge, storage, now, timers, stopped, busy,
  read, setEnabled, setPolicy, onMute, publish }) {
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
  async function execute(command) {
    if (!enabled || stopped()) return fail('本机控制已关闭。');
    if (command === 'status') return receipt('通知状态', read(), activeUntil());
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
      return stopped() ? fail('插件已停止。') : receipt(title, read(), activeUntil());
    } catch { return fail('保存设置失败，请核对当前状态。'); }
    finally { writing = false; }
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
        installed = await bridge.installed();
        if (enabled && !installed) error = '请重新安装控制工具。';
        await connect();
      } catch { error = '启动本机控制失败，请检查其他 Orca 实例。'; }
    }
    return true;
  }
  async function manage(action) {
    if (stopped() || managing || writing || busy()) return '请稍后重试。';
    if (action !== 'unmute' && !bridge.available) return '仅支持 Windows 本机。';
    managing = true;
    try {
      error = '';
      switch (action) {
        case 'install':
          await bridge.install();
          installed = await bridge.installed();
          if (!installed) throw new Error('install');
          await connect();
          break;
        case 'uninstall':
        case 'disable':
          await persist(false, activeUntil());
          bridge.stop();
          if (action === 'uninstall') { await bridge.uninstall(); installed = false; }
          break;
        case 'enable':
          if (!installed) return '请先安装控制工具。';
          await persist(true, activeUntil());
          await connect();
          break;
        case 'check':
          installed = await bridge.installed();
          if (!installed) { bridge.stop(); error = '请重新安装控制工具。'; return error; }
          if (!enabled) return '请先开启本机控制。';
          await connect();
          await bridge.check();
          break;
        case 'unmute': await persist(enabled, 0); break;
        default: return '不支持该操作。';
      }
      return '';
    } catch {
      error = action === 'install' || action === 'uninstall'
        ? '安装或卸载失败，请检查安装目录、文件占用和用户 PATH。'
        : '操作失败，请检查设置存储和本机连接，确认没有其他 Orca 实例已开启控制。';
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
