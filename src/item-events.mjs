// 根据事项的当前状态和历史事件判断可以提醒什么。只做判断，不查询，也不保存状态。

const OPEN = new Set(['planned', 'in_progress', 'working', 'waiting', 'needs_you']);
const CLOSED = new Set(['done', 'canceled']);

export const isTime = (v) => Number.isFinite(v) && v > 0;
export const isKey = (v) => typeof v === 'string' && v.length > 0;
const clip = (v, max) => (typeof v === 'string' ? Array.from(v.trim()).slice(0, max).join('') : '');

export const isOpen = (item) => OPEN.has(item.status);
export const isSnoozed = (item, now) => isTime(item.snoozedUntil) && item.snoozedUntil > now;

const typeOf = (event) => event?.kind ?? event?.type;
const madeOf = (events) => events?.find((event) => typeOf(event) === 'made');
const decisionsOf = (question) => (Array.isArray(question?.decisions) ? question.decisions : []);
const repliesOf = (decision) => (Array.isArray(decision?.replies) ? decision.replies : [])
  .map((reply) => ({ label: clip(reply?.label, 200), ...(reply?.recommended === true && { recommended: true }) }))
  .filter(({ label }) => label);

/** 事件编号在 Orca 中全局递增，从前一个编号之后读起即可包含该事件。无法推算时返回 null，从头读。 */
export function eventBefore(id) {
  const [, number] = /^e(\d+)$/.exec(id) ?? [];
  return Number(number) > 0 ? `e${number - 1}` : null;
}

// ---- 归属 ----
// 共用 Bot 的事项可能属于队友。只有能确认是本人的才算本人，未知来源、异常格式都算其他人。

const isSelf = (asker) => (asker?.kind === 'owner' && [undefined, 'owner'].includes(asker.role))
  || (asker?.kind === 'person' && asker.role === 'owner' && [undefined, 'orca'].includes(asker.source));
/** 含有本人以外的成员。没有该字段或为空时没有其他人。 */
const forOthers = (askers) => askers != null && !(Array.isArray(askers) && askers.every(isSelf));
const hasPeople = (people) => people != null && !(Array.isArray(people) && people.length === 0);
const madeByOthers = ({ actor, data }) => (actor?.kind === 'person' && !isSelf(actor)) || forOthers(data?.actsFor);

/** 'others' 为涉及其他人，'own' 为本人的。没有读到 made 事件就无法确认，返回 null。 */
export function originOf(item, events) {
  const made = (events ?? []).filter((event) => typeOf(event) === 'made');
  if (hasPeople(item.people) || forOthers(item.actsFor) || made.some(madeByOthers)) return 'others';
  return made.length ? 'own' : null;
}

// ---- 各类变化 ----
// 每项为 { slot, kinds, key, at, ok }：key 标识同一次变化，at 为发生时刻；ok 为是否应提醒，
// undefined 表示仅凭列表无法确定，需要历史事件。partial 表示缺少较新的事件，不能用来判断最近一次变化。

/** 当前向用户提出的问题。混合题同时属于两类。 */
function askOf({ status, question }, events, partial) {
  if (status !== 'needs_you') return null;
  const complete = Boolean(events) && !partial;
  const turned = complete
    ? events.findLast((event) => typeOf(event) === 'status' && event.data?.to === 'needs_you') ?? madeOf(events) : null;
  const key = [question?.eventId, turned?.id].find(isKey);
  const sources = [question?.asked, events?.find((event) => key && event?.id === key), turned];
  const at = sources.map((source) => source?.at).find(isTime);
  const by = sources.map((source) => source?.actor?.kind).find(isKey);
  const known = key && at && (by || complete);
  const decisions = decisionsOf(question);
  const choices = decisions.filter((decision) => repliesOf(decision).length).length;
  return {
    slot: 'ask',
    kinds: [choices && 'choice', (!choices || choices < decisions.length) && 'reply'].filter(Boolean),
    key,
    at,
    // 用户自己提问或改状态不提醒。
    ok: known ? [undefined, 'bot', 'orca'].includes(by) : events && false,
  };
}

const latest = (events, type, partial) => (partial ? undefined : events?.findLast((event) => typeOf(event) === type));

function assignedOf({ assignee }, events, partial) {
  if (assignee?.kind !== 'owner') return null;
  const event = latest(events, 'reassigned', partial);
  return {
    slot: 'assigned', kinds: ['assigned'], key: event?.id, at: event?.at,
    ok: events && (event?.data?.to?.kind === 'owner' && event.actor?.kind === 'bot'),
  };
}

/** 暂缓已到期，仍需用户处理。提前解除或有新提问时 Orca 会清空 snoozedUntil。 */
function snoozeOf({ status, assignee, snoozedUntil }) {
  if (!isTime(snoozedUntil) || (status !== 'needs_you' && assignee?.kind !== 'owner')) return null;
  return { slot: 'snooze', kinds: ['snooze'], key: snoozedUntil, at: snoozedUntil, ok: true };
}

const isUsageLimit = ({ actor, data }) => data?.to === 'waiting' && actor?.kind === 'orca' && actor.why === 'usage-limit';

/** 恢复时间改变时 Orca 会再写一条 waiting，连续的几条算同一次暂停，以第一条为准。 */
function usageOf({ status }, events, partial) {
  if (status !== 'waiting') return null;
  const moves = partial || !events ? [] : events.filter((event) => typeOf(event) === 'status');
  const start = moves.findLastIndex((event) => !isUsageLimit(event)) + 1;
  const first = moves[start] ?? moves.at(-1);
  // 只读到延续的部分，这次暂停在上次查询时已处理过。
  const continued = start === 0 && first?.data?.from === 'waiting';
  return {
    slot: 'usage', kinds: ['usage'], key: continued ? undefined : first?.id, at: first?.at,
    ok: events && (start < moves.length && !continued),
  };
}

const createdOf = ({ createdAt }, events) => ({
  slot: 'created', kinds: ['created'], key: 'made', at: createdAt, ok: events && madeOf(events)?.actor?.kind === 'bot',
});

function closedOf({ status, closedAt }, events, partial) {
  const event = latest(events, 'status', partial);
  return {
    slot: 'closed', kinds: [status], key: event?.id, at: event?.at ?? closedAt,
    ok: events && (event?.data?.to === status && event.actor?.kind === 'bot' && !forOthers(event.data.actsFor)),
  };
}

/** 按优先级列出当前成立的变化。已关闭的只看关闭，暂缓期间全部不提醒。 */
export function findingsOf(item, now, events, partial) {
  if (CLOSED.has(item.status)) return [closedOf(item, events, partial)];
  if (!isOpen(item) || isSnoozed(item, now)) return [];
  return [
    askOf(item, events, partial), assignedOf(item, events, partial), snoozeOf(item), usageOf(item, events, partial),
    createdOf(item, events),
  ].filter(Boolean);
}

// ---- 正文 ----

function openAskOf(openAsk) {
  const questions = (Array.isArray(openAsk?.questions) ? openAsk.questions : [])
    .map((text) => clip(text, 500)).filter(Boolean);
  return isKey(openAsk?.eventId) && questions.length ? { eventId: openAsk.eventId, questions } : null;
}

/** 发送前才读取的正文，只有提问类带问题。没有标题时返回 null。 */
export function contentOf({ item: { title, question }, openAsk }, kind) {
  const content = { title: clip(title, 200), question: '', options: [] };
  if (!content.title) return null;
  if (kind !== 'choice' && kind !== 'reply') return content;

  const ask = openAskOf(openAsk);
  const extra = {
    ...(question?.partiallyAnswered === true && { partiallyAnswered: true }), ...(ask && { openAsk: ask }),
  };
  const decisions = decisionsOf(question).map((decision) => ({
    question: clip(decision?.question, 500), replies: repliesOf(decision), ...(decision?.multi === true && { multi: true }),
  }));
  if (!decisions.length) return { ...content, question: clip(question?.text, 2000), ...extra };

  const gist = clip(question.gist, 500);
  // 多个问题时编号，便于看出选项属于哪个问题。
  const mark = (index) => (decisions.length > 1 ? `${index + 1}. ` : '');
  const lines = decisions.map((decision, index) => `${mark(index)}${decision.question}`);
  return {
    ...content,
    question: clip([gist, ...lines].filter(Boolean).join('\n'), 2000),
    options: decisions.flatMap(({ replies }, index) => replies.map(({ label }) => `${mark(index)}${label}`)),
    decisions,
    ...(gist && { gist }),
    ...extra,
  };
}
