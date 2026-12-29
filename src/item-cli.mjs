import { parseResult, withOrcaCli } from './orca-cli.mjs';

const MAX_BUFFER = 16 * 1024 * 1024;
const MAX_LIST_PAGES = 20;
const MAX_EVENT_PAGES = 5;

// 作为命令参数传入，不允许以连字符开头，以免被当作选项。
const isId = (v) => typeof v === 'string' && /^\w[\w:.-]{0,127}$/.test(v);
const eventNumber = (id) => (/^e\d+$/.test(id ?? '') ? Number(id.slice(1)) : null);

const isItem = (item) => isId(item?.uid) && isId(item.owner?.botId) && typeof item.status === 'string';

/** 事项的 ID 有效，且属于该 Bot。 */
export const isOwned = (item, bot) => isItem(item) && item.owner.botId === bot.id;

/** 本机未暂停的 Bot；带 server 的在其他主机上。 */
export const isLocalBot = (bot) => isId(bot?.id) && typeof bot.name === 'string' && bot.name.trim() !== ''
  && bot.paused !== true && !bot.server;

/**
 * 通过 Orca 自带的 CLI 只读查询事项。结果不完整、不匹配或查询失败时返回 null。
 * options 仅供测试注入。
 */
export function createItemReader(options = {}) {
  const query = (args, signal) => withOrcaCli(
    async (invoke) => parseResult(await invoke(args)), signal, { maxBuffer: MAX_BUFFER, ...options },
  );

  return {
    async roster(signal) {
      const result = await query(['bot', 'list', '--json'], signal);
      if (!Array.isArray(result?.bots)) return null;
      return result.bots.filter(isLocalBot).map(({ id, name, agent }) => ({ id, name, agent, paused: false }));
    },

    async list(bot, signal) {
      if (!isId(bot.id)) return null;
      const args = ['bot', 'item', 'list', '--bot', bot.id, '--limit', '100', '--json'];
      const rows = new Map();
      const cursors = new Set();
      let cursor = null;
      while (cursors.size < MAX_LIST_PAGES) {
        const result = await query(cursor ? [...args, '--cursor', cursor] : args, signal);
        if (!Array.isArray(result?.items) || (result.botId !== undefined && result.botId !== bot.id)
          || !result.items.every((row) => isOwned(row, bot))) return null;
        for (const row of result.items) rows.set(row.uid, row);
        if (result.nextCursor == null) return [...rows.values()];
        cursor = result.nextCursor;
        if (!isId(cursor) || cursors.has(cursor)) return null;
        cursors.add(cursor);
      }
      return null; // 列表不完整时不能判断事项是否已关闭
    },

    /**
     * 只读 after 之后的事件，省略时从头读起。事件由早及晚；没有读到最后时带 partial，此时缺少的是较新的事件。
     * 事项已属于其他 Bot 时照样返回，但不带事件，由调用方判断。
     */
    async show(bot, uid, signal, after = null) {
      if (!isId(uid) || (after !== null && !isId(after))) return null;
      const args = ['bot', 'item', 'show', uid, '--json'];
      const events = [];
      let detail = null;
      for (let page = 0; page < MAX_EVENT_PAGES; page += 1) {
        const result = await query(after ? [...args, '--after', after] : args, signal);
        if (!isItem(result?.item) || result.item.uid !== uid || !Array.isArray(result.events)) return null;
        const { item, openAsk } = result;
        if (!isOwned(item, bot)) return { item, events: [] };
        events.push(...result.events);
        detail = { item, events, ...(openAsk && { openAsk }) };
        // 没有 nextCursor 时，再用事件编号核对是否已读到事项的最后一个事件。
        const last = result.events.at(-1)?.id;
        const behind = eventNumber(last) !== null && eventNumber(last) < eventNumber(item.lastEventId);
        const next = result.nextCursor ?? (behind ? last : null);
        if (next === null) return detail;
        if (!isId(next) || next === after) break;
        after = next;
      }
      return { ...detail, partial: true };
    },
  };
}
