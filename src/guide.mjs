// 首次使用引导的进度。只保存 status 和 tested；测试和真实通知的结果只在内存中，且只对当时的目标有效。
// 这里不发送、不取消通知，也不改动任何设置。
const KEY = 'guide';
const SAVED = ['active', 'dismissed', 'done'];

/**
 * 依赖由 worker 提供：
 * targetId() 返回当前目标标识；stopped() 返回插件是否已停止；
 * enqueue(task) 与更换目标等写入串行执行；publish 推送快照。
 */
export function createGuide({ storage, targetId, stopped, enqueue, publish }) {
  let status = 'off'; // off：已配置过的旧用户，或无法确认，不主动显示
  let tested = false;
  let stored = false; // 是否有有效记录；首次保存目标时须写入，否则重启后会被当成旧用户
  let damaged = false; // 记录读不出来，其中可能有旧目标的 tested
  let attempted = ''; // 已完成测试请求的目标标识
  let real = { id: '', outcome: '' }; // 最近一次真实通知的结果及其目标

  const outcome = () => (real.id === targetId() ? real.outcome : '');

  async function write(next) {
    await storage.set(KEY, next);
    ({ status, tested } = next);
    stored = true;
    damaged = false;
  }

  /** 返回错误文字，成功时为空。排队期间目标可能已更换，因此执行时才核对。 */
  async function apply({ action, id } = {}) {
    if (stopped()) return '插件已停止';
    if (id !== targetId()) return '消息服务已更改，请核对后重试';
    let next;
    let restart = false;
    if (action === 'tested' || action === 'received') {
      if (status !== 'active') return '使用引导未在进行';
      if (action === 'tested' && (!id || attempted !== id)) return '请先发送一条测试通知';
      if (action === 'received' && !outcome()) return '还没有真实通知的发送记录';
      next = action === 'tested' ? { status, tested: true } : { status: 'done', tested };
    } else if (action === 'dismiss') {
      if (status !== 'active') return '使用引导未在进行';
      next = { status: 'dismissed', tested };
    } else if (action === 'resume') {
      if (status === 'active') return '';
      restart = status !== 'dismissed'; // 跳过后恢复原进度，其余从头开始
      next = { status: 'active', tested: !restart && tested };
    } else {
      return '不支持该操作';
    }
    try {
      await write(next);
    } catch {
      return '保存引导进度失败';
    }
    if (restart) {
      attempted = '';
      real = { id: '', outcome: '' };
    }
    publish();
    return stopped() ? '插件已停止' : '';
  }

  return {
    snapshot: () => ({ status, tested, real: outcome() }),
    handle: (params) => enqueue(() => apply(params ?? {})),
    /** 测试请求已得到结果。不推送，也不写入存储。 */
    attempt(id) { attempted = id; },
    /** 真实通知已发出：sent、failed 或 unknown。 */
    settle(id, result) {
      if (id && (status === 'active' || status === 'dismissed')) real = { id, outcome: result };
    },
    /** 写入新目标前调用，旧目标的测试确认不能沿用。写入失败时抛错，由调用方放弃更换。 */
    async reset() {
      if (damaged) await write({ status: 'dismissed', tested: false });
      else if (status !== 'off' && (tested || !stored)) await write({ status, tested: false });
    },
    /** 没有记录时，只有确认尚未配置过服务才算新用户。 */
    async load(fresh) {
      try {
        const saved = await storage.get(KEY);
        if (saved == null) {
          if (fresh) status = 'active';
        } else if (SAVED.includes(saved.status) && typeof saved.tested === 'boolean') {
          ({ status, tested } = saved);
          stored = true;
        } else {
          damaged = true;
        }
      } catch {
        damaged = true;
      }
    },
  };
}
