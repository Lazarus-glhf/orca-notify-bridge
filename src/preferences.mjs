// 非敏感偏好的导入导出。只处理下面 FIELDS 列出的开关、枚举和整数，不含任何自由文字。
// 总开关、消息服务、标签、模板、别名、关键词、会话标题与回复读取授权、静音和本机控制都不在其中。
import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';

import { DEFAULT_CONTENT, normalizeContent } from './content.mjs';
import { requirePolicy, restorePolicy } from './policy.mjs';
import { DEFAULT_STYLE, normalizeStyle } from './style.mjs';

export const FORMAT = 'orca-notify-bridge.preferences';
export const FORMAT_VERSION = 1;
/** 正常导出约 800 字，面板使用同一上限。 */
export const MAX_TEXT = 4096;
/** 预览后超过此时长须重新预览。 */
export const PREVIEW_MS = 10 * 60_000;
/** 导入期间保存原设置的存储键，平时为空。 */
export const JOURNAL_KEY = 'preferencesImport';
/** 导入可能改动的存储键，与 worker 一致。 */
const STATE_KEYS = ['config', 'policy', 'style', 'content'];

// 错误文案固定，不拼接任何输入，也不附带 cause。
function fail(message) {
  throw new Error(message);
}

// ---- 白名单 ----

const flag = { valid: (value) => typeof value === 'boolean', show: (value) => (value ? '开' : '关') };
const choice = (names) => ({
  valid: (value) => typeof value === 'string' && Object.hasOwn(names, value), show: (value) => names[value],
});
const integer = (min, max, unit) => ({
  valid: (value) => Number.isInteger(value) && value >= min && value <= max, show: (value) => `${value} ${unit}`,
});
const PRESET = choice({
  status: '状态/待办优先', session: '会话优先', compact: '极简两行', detail: '字段明细',
});

const FIELDS = {
  types: {
    attention: ['需要处理', flag],
    success: ['正常结束', flag],
    failure: ['执行失败', flag],
    cancelled: ['取消', flag],
    neutral: ['结果未确认', flag],
  },
  policy: {
    mode: ['发送策略', choice({
      orca: 'Orca 不活跃时发送', system: '操作系统不活跃时发送', always: '永远发送', never: '永远不发送',
    })],
    orcaMinutes: ['Orca 不活跃时长', integer(1, 120, '分钟')],
    systemMinutes: ['系统不活跃时长', integer(1, 120, '分钟')],
    waitForIdle: ['达到时长后补发', flag],
  },
  style: {
    // null 表示导出方使用自定义样式。自定义文字不导出，导入时保留现有预设。
    preset: ['样式预设', { ...PRESET, valid: (value) => value === null || PRESET.valid(value) }],
    devicePosition: ['别名位置', choice({ title: '标题开头', footer: '正文末尾' })],
  },
  content: {
    mode: ['提取方式', choice({ rules: '本地规则提取', excerpt: '原文摘录' })],
    maxChars: ['最多字数', integer(50, 1000, '字')],
    prioritizeQuestion: ['优先展示待确认事项', flag],
    detectStatus: ['自动识别回复状态', flag],
    showWorkspace: ['显示工作区', flag],
    showAgent: ['显示 Agent', flag],
    showCode: ['显示会话短码', flag],
    showDuration: ['显示时长', flag],
    showTime: ['显示时间', flag],
    timeZone: ['时间标准', choice({ beijing: '北京时间', local: '电脑本地时间' })],
  },
};
const SECTIONS = Object.keys(FIELDS);
const TYPES = Object.keys(FIELDS.types);

const pick = (section, source) => Object.fromEntries(
  Object.keys(FIELDS[section]).map((key) => [key, source[key]]));

/** 当前设置中可以导出的部分。逐项选取，新增设置不会自动进入。 */
function project({ config, policy, style, content }) {
  return {
    types: pick('types', config),
    policy: pick('policy', policy),
    style: { ...pick('style', style), preset: style.preset === 'custom' ? null : style.preset },
    content: pick('content', content),
  };
}

export const exportPreferences = (state) => (
  JSON.stringify({ format: FORMAT, version: FORMAT_VERSION, ...project(state) }, null, 2));

function hasExactKeys(value, keys) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const own = Reflect.ownKeys(value);
  return own.length === keys.length && keys.every((key) => own.includes(key));
}

/** 严格解析：字段须完整、无多余项、无重复键，值须在白名单内。 */
export function parsePreferences(text) {
  if (typeof text !== 'string') fail('偏好数据无效');
  if (text.length > MAX_TEXT) fail(`偏好数据过长，最多 ${MAX_TEXT} 个字符`);
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    fail('不是有效的 JSON，请粘贴完整的导出内容'); // 原始错误会引用输入内容
  }
  if (data?.format !== FORMAT) fail('不是 Notify Bridge 导出的偏好数据');
  if (data.version !== FORMAT_VERSION) fail('不支持此偏好数据的版本');
  if (!hasExactKeys(data, ['format', 'version', ...SECTIONS])) fail('偏好数据含有未知字段或缺少字段');
  for (const section of SECTIONS) {
    const fields = Object.entries(FIELDS[section]);
    if (!hasExactKeys(data[section], fields.map(([key]) => key))) fail('偏好数据含有未知字段或缺少字段');
    if (!fields.every(([key, [, { valid }]]) => valid(data[section][key]))) fail('偏好数据中有无效的值');
  }
  // JSON.parse 会静默合并同名键。合法的字符串都不含空白和转义，去掉空白后应与重新序列化的结果相同。
  if (text.replace(/[ \t\r\n]+/g, '') !== JSON.stringify(data)) fail('偏好数据含有重复字段或非标准写法');
  return data;
}

// ---- 导入计划 ----

const canSend = ({ config, policy }) => policy.mode !== 'never' && TYPES.some((key) => config[key]);

/** 只在现有设置上替换白名单字段，返回新设置、差异和提示。 */
function planImport(current, data) {
  const { config, policy, style, content } = current;
  const notes = [];
  const next = {
    config: { ...config, ...data.types },
    policy: requirePolicy({ ...policy, ...data.policy }),
    style,
    content: normalizeContent({ ...content, ...data.content }),
  };
  if (style.preset === 'custom') notes.push('当前使用自定义样式，样式预设和别名位置保持不变。');
  else {
    next.style = normalizeStyle({
      ...style, preset: data.style.preset ?? style.preset, devicePosition: data.style.devicePosition,
    });
  }
  // 导入不能代替用户重新开启通知。
  if (config.enabled && !canSend(current) && canSend(next)) {
    fail('当前设置不会发送任何通知，导入会恢复发送。请先关闭总开关再导入，核对后手动开启');
  }

  const [from, to] = [project(current), project(next)];
  const changes = SECTIONS.flatMap((section) => Object.entries(FIELDS[section])
    .filter(([key]) => from[section][key] !== to[section][key])
    .map(([key, [label, { show }]]) => (
      { label, from: show(from[section][key]), to: show(to[section][key]) })));

  const reads = content.enabled && content.showSummary;
  const wider = Object.keys(FIELDS.content)
    .some((key) => key.startsWith('show') && !content[key] && next.content[key])
    || (reads && (next.content.maxChars > content.maxChars
      || (content.mode === 'rules' && next.content.mode === 'excerpt')));
  if (wider) notes.push('导入后通知会包含更多内容，请核对。');
  if (config.enabled && changes.length) notes.push('总开关已开启，确认后立即按新设置发送。');
  return { next, changes, notes };
}

// ---- 存储 ----

/**
 * 宿主只能逐键写入，因此导入前先记下原值，全部写完再清除。中途失败或重启都恢复原值，
 * 不会留下只导入一部分的设置。恢复完成前，get 返回原值，set 会先完成恢复。
 */
export function createJournal(storage, stopped) {
  let undo = null; // 尚未恢复的原值
  let unreadable = false; // 无法得知上次导入是否完成

  const halt = () => { if (stopped()) fail('插件已停止'); };

  async function settle() {
    if (!undo) return;
    const entries = [...undo];
    halt(); // 停止后由下一个 worker 恢复
    await storage.set(JOURNAL_KEY, entries);
    for (const [key, value] of entries) {
      halt();
      await storage.set(key, value);
    }
    halt();
    await storage.set(JOURNAL_KEY, null);
    undo = null;
  }

  /** 启动时调用，返回是否有未完成的导入。 */
  async function recover() {
    let saved;
    try {
      saved = await storage.get(JOURNAL_KEY);
      unreadable = false;
    } catch {
      unreadable = true;
      return false;
    }
    if (saved == null) return false;
    const valid = Array.isArray(saved) && saved.length > 0 && saved.every((entry) => (
      Array.isArray(entry) && entry.length === 2 && STATE_KEYS.includes(entry[0])
        && entry[1] !== null && typeof entry[1] === 'object'));
    try {
      if (valid) {
        undo = new Map(saved);
        await settle();
      } else await storage.set(JOURNAL_KEY, null);
    } catch {
      // 原值仍由 get 返回，下次保存前再试。
    }
    return valid;
  }

  return {
    recover,
    pending: () => undo !== null,
    async get(key) {
      if (unreadable) fail('读取设置失败'); // 由调用方按读取失败安全降级
      return undo?.has(key) ? undo.get(key) : storage.get(key);
    },
    async set(key, value) {
      if (unreadable) {
        await recover();
        if (unreadable) fail('保存设置失败');
      }
      if (undo) await settle();
      return storage.set(key, value);
    },
    /** entries 为 [键, 原值, 新值]。任何一步失败都恢复原值并抛错。 */
    async commit(entries) {
      if (unreadable) fail('读取设置失败');
      await settle();
      halt();
      undo = new Map(entries.map(([key, before]) => [key, before]));
      try {
        await storage.set(JOURNAL_KEY, [...undo]);
        // 尚未改动任何设置，停止时清除记录，以免之后误恢复。
        if (stopped()) await storage.set(JOURNAL_KEY, null);
        for (const [key, , after] of entries) {
          halt();
          await storage.set(key, after);
        }
        halt();
        await storage.set(JOURNAL_KEY, null);
        undo = null;
      } catch (error) {
        await settle().catch(() => {});
        throw error;
      }
    },
  };
}

// ---- 面板接口 ----

/**
 * notify.preferences 的处理函数。read 返回当前设置，每次更改都会换成新对象，因此可按引用判断是否过期。
 * begin 与 end 之间 worker 拒绝其他写入，accept 在全部写入成功后一次性替换内存中的设置。
 */
export function createPreferences({
  journal, now, stopped, busy, read, validate, begin, end, accept,
}) {
  let plan = null; // 最近一次预览，只能使用一次

  const unchanged = (before) => {
    const current = read();
    return STATE_KEYS.every((key) => current[key] === before[key]);
  };

  /** 存储与内存不一致时，例如启动时读取失败，不能用内存中的后备值覆盖用户的文字。 */
  async function requireIntact({ config, policy, style, content }) {
    let intact = false;
    try {
      const [savedConfig, savedPolicy, savedStyle, savedContent] = await Promise.all(
        STATE_KEYS.map((key) => journal.get(key)));
      intact = (savedConfig == null || TYPES.every((key) => (
        typeof savedConfig[key] !== 'boolean' || savedConfig[key] === config[key])))
        && isDeepStrictEqual(restorePolicy(savedPolicy), { ...policy })
        && isDeepStrictEqual(normalizeStyle(savedStyle ?? DEFAULT_STYLE), { ...style })
        && isDeepStrictEqual(normalizeContent(savedContent ?? DEFAULT_CONTENT), { ...content });
    } catch {
      // 与内容不一致时同样处理，不透出底层错误。
    }
    if (!intact) fail('已保存的设置读取异常，请先检查并重新保存各项设置，再导入');
  }

  async function preview(text) {
    plan = null;
    const data = parsePreferences(text);
    const before = read();
    const { next, changes, notes } = planImport(before, data);
    validate(next);
    await requireIntact(before);
    if (stopped() || busy() || !unchanged(before)) fail('设置刚刚有更改，请重新预览');
    if (!changes.length) return { ok: true, token: '', changes, notes };
    plan = { token: randomUUID(), at: now(), before, next };
    return { ok: true, token: plan.token, changes, notes };
  }

  async function apply(token) {
    if (!plan || token !== plan.token) fail('预览已失效，请重新预览');
    const { at, before, next } = plan;
    plan = null;
    if (Math.abs(now() - at) > PREVIEW_MS) fail('预览已过期，请重新预览');
    if (!unchanged(before)) fail('设置在预览后有更改，请重新预览');
    begin(); // 与上面的检查之间没有 await
    try {
      await requireIntact(before);
      const entries = STATE_KEYS.filter((key) => !isDeepStrictEqual({ ...before[key] }, { ...next[key] }))
        .map((key) => [key, { ...before[key] }, next[key]]);
      try {
        await journal.commit(entries);
      } catch {
        fail(journal.pending()
          ? '导入失败，仍使用原设置。存储恢复后会在下次保存或重启时还原'
          : '导入失败，已恢复原设置');
      }
      if (!stopped()) accept(next);
    } finally {
      end();
    }
    if (stopped()) fail('插件已停止');
    return { ok: true };
  }

  return async function handle(params) {
    try {
      if (stopped()) fail('插件已停止');
      if (busy()) fail('设置正在更新，请稍后重试');
      switch (params?.action) {
        case 'export': return { ok: true, text: exportPreferences(read()) };
        case 'preview': return await preview(params.text);
        case 'apply': return await apply(params.token);
        default: return fail('不支持该操作');
      }
    } catch (error) {
      return { ok: false, error: error.message };
    }
  };
}
