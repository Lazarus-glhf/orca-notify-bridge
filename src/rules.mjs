// 通知规则：预设、定时免打扰、工作区和 Agent 过滤。只会减少通知，全部关闭时不影响任何行为。
// 这里只做校验和判断，不查询也不发送。返回的原因均为固定代码，不含名称或 ID。

const MAX_ITEMS = 50;
const MAX_ITEM_LENGTH = 512; // 与事件 ID 的长度上限一致
const TIME = /^(?:[01]\d|2[0-3]):[0-5]\d$/;
const MODES = ['off', 'include', 'exclude'];

/** 预设在通知类型开关之上再收窄，不改动那些开关；all 为不限制。 */
const PRESETS = Object.freeze({
  all: null,
  attention: ['attention'],
  problems: ['attention', 'failure'],
});

export const DEFAULT_RULES = Object.freeze({
  preset: 'all',
  // days 为开始当天的星期，0 是星期日。
  quiet: Object.freeze({
    enabled: false, start: '22:00', end: '08:00', days: Object.freeze([0, 1, 2, 3, 4, 5, 6]),
  }),
  workspaces: Object.freeze({ mode: 'off', items: Object.freeze([]) }),
  agents: Object.freeze({ mode: 'off', items: Object.freeze([]) }),
});

/** 各原因在“最近”中的固定文字。 */
export const RULE_REASONS = Object.freeze({
  'rules-unreadable': '通知规则读取失败',
  'rule-type': '规则预设不含此类型',
  'quiet-hours': '免打扰时段',
  'rule-workspace': '工作区过滤',
  'rule-agent': 'Agent 过滤',
  'rule-unconfirmed': '无法确认是否在允许的范围内',
});

/** 可以作为名称或 ID 填入规则的文字。 */
export const isRuleItem = (value) => typeof value === 'string' && value.trim() !== ''
  && value.trim().length <= MAX_ITEM_LENGTH && !/[\u0000-\u001f\u007f]/.test(value.trim());

function requireQuiet({ enabled, start, end, days } = {}) {
  if (typeof enabled !== 'boolean') throw new Error('免打扰开关无效');
  if (typeof start !== 'string' || typeof end !== 'string' || !TIME.test(start) || !TIME.test(end)) {
    throw new Error('免打扰时间须为 00:00 至 23:59');
  }
  if (start === end) throw new Error('免打扰的开始和结束时间不能相同');
  if (!Array.isArray(days) || !days.length || new Set(days).size !== days.length
    || !days.every((day) => Number.isInteger(day) && day >= 0 && day <= 6)) {
    throw new Error('请至少选择一个有效的免打扰日');
  }
  return { enabled, start, end, days: [...days].sort() };
}

function requireFilter({ mode, items } = {}, name) {
  if (!MODES.includes(mode)) throw new Error(`${name}过滤方式无效`);
  if (!Array.isArray(items) || !items.every(isRuleItem)) throw new Error(`${name}列表中有无效的内容`);
  const unique = [...new Set(items.map((item) => item.trim()))];
  if (unique.length > MAX_ITEMS) throw new Error(`${name}最多填写 ${MAX_ITEMS} 项`);
  if (mode !== 'off' && !unique.length) throw new Error(`请至少填写一个${name}`);
  return { mode, items: unique };
}

/** 校验并返回规范化的副本，任何无效值都抛错，不静默修正。 */
export function requireRules(input) {
  const { preset, quiet, workspaces, agents } = input ?? {};
  if (typeof preset !== 'string' || !Object.hasOwn(PRESETS, preset)) throw new Error('规则预设无效');
  return {
    preset,
    quiet: requireQuiet(quiet ?? undefined),
    workspaces: requireFilter(workspaces ?? undefined, '工作区'),
    agents: requireFilter(agents ?? undefined, 'Agent'),
  };
}

/** 从未保存过则全部关闭；已损坏时抛错，由调用方决定如何安全降级。 */
export const restoreRules = (stored) => requireRules(stored ?? DEFAULT_RULES);

/** 两份规则是否相同，无效的一律视为不同。 */
export function sameRules(a, b) {
  try {
    return JSON.stringify(requireRules(a)) === JSON.stringify(requireRules(b));
  } catch {
    return false;
  }
}

/**
 * time（毫秒）是否在免打扰时段内，按电脑本地时间，含开始、不含结束。
 * 跨午夜时，午夜之后的部分仍属于开始那天的星期。
 */
export function isQuiet({ enabled, start, end, days }, time) {
  if (!enabled) return false;
  const date = new Date(time);
  const pad = (value) => String(value).padStart(2, '0');
  const clock = `${pad(date.getHours())}:${pad(date.getMinutes())}`; // 两位补零，可直接按文字比较
  const today = date.getDay();
  if (start < end) return days.includes(today) && clock >= start && clock < end;
  return (days.includes(today) && clock >= start) || (days.includes((today + 6) % 7) && clock < end);
}

/** 只凭类型和时间即可判断的原因，允许时为空。 */
export function ruleBlock({ preset, quiet }, kind, time) {
  if (PRESETS[preset] && !PRESETS[preset].includes(kind)) return 'rule-type';
  return isQuiet(quiet, time) ? 'quiet-hours' : '';
}

/** 是否需要查询工作区名称和 Agent。 */
export const needsFacts = ({ workspaces, agents }) => workspaces.mode !== 'off' || agents.mode !== 'off';

/**
 * 判断所需的事实。工作区 ID 来自事件本身，名称和 Agent 事件不带，由宿主查询得到。
 * previous 是此前的结果，本次没有查到的名称沿用它。
 */
export function ruleFacts({ workspaceId, workspaceListId }, { workspace, agent } = {}, previous = {}) {
  return {
    ids: [workspaceId, workspaceListId],
    workspace: workspace || previous.workspace,
    agent: agent || previous.agent,
  };
}

/** 缺少名称时：排除无法证明命中，照常发送；只允许则无法证明在范围内，不发送。 */
function filterBlock({ mode, items }, values, known, code) {
  if (mode === 'off') return '';
  const hit = items.some((item) => values.includes(item));
  if (mode === 'exclude') return hit ? code : '';
  if (hit) return '';
  return known ? code : 'rule-unconfirmed';
}

/** 工作区按名称或 ID 精确匹配，区分大小写；Agent 按名称精确匹配，不分大小写。 */
export function factsBlock({ workspaces, agents }, { ids, workspace, agent }) {
  const lower = (value) => value?.toLowerCase();
  return filterBlock(workspaces, [...ids, workspace], Boolean(workspace), 'rule-workspace')
    || filterBlock({ ...agents, items: agents.items.map(lower) }, [lower(agent)], Boolean(agent), 'rule-agent');
}
