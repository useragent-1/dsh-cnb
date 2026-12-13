import { RESTART_COOLDOWN_MS } from './immortal.js'

// 只恢复已结束的环境。启动中、停止中和未知状态都不能当作已回收。
const ENDED = new Set(['closed', 'stopped', 'canceled', 'cancelled', 'failed', 'success', 'expired', 'timeout'])

/** 每个仓库只允许一次在途巡检。旧记录可能比刚启动的实例更早出现在列表中。 */
export function createWorkspaceGuard({ list, open, now = Date.now }) {
  const pending = new Map()
  const attempts = new Map()
  const branches = new Map()

  async function inspect(repo, canStart) {
    const rows = []
    const seen = new Set()
    const pageSize = 100
    let total = 0
    for (let page = 1; ; page++) {
      const result = await list(repo, page, pageSize)
      const items = result.items
      if (items.some((row) => row.slug && row.slug !== repo)) throw new Error('环境列表包含其他仓库，暂不启动')
      const live = items.find((row) => String(row.status).startsWith('running'))
      if (live) {
        if (live.branch) branches.set(repo, live.branch)
        return { ...live, status: 'running' }
      }
      for (const row of items) {
        if (row.sn && seen.has(row.sn)) throw new Error('环境列表分页重复，暂不启动')
        if (row.sn) seen.add(row.sn)
        rows.push(row)
      }
      total = Math.max(total, result.total ?? 0)
      if (!result.hasMore && (total > 0 ? rows.length >= total : items.length < pageSize)) break
      if (items.length === 0 || page >= 20) throw new Error('环境列表不完整，暂不启动')
    }
    const transition = rows.find((row) => !ENDED.has(row.status))
    if (transition) return { status: transition.status ?? 'unknown', sn: transition.sn, note: '等待环境状态更新' }

    const previous = attempts.get(repo)
    if (previous && now() - previous.at < RESTART_COOLDOWN_MS) {
      const minutes = Math.ceil((RESTART_COOLDOWN_MS - (now() - previous.at)) / 60_000)
      const note = previous.error ?? '已请求启动，等待新实例'
      return { status: 'waiting', note: `${note}（${minutes} 分钟后可重试）`, sn: previous.sn, error: previous.error }
    }
    const latest = rows.sort((a, b) => Date.parse(b.create_time) - Date.parse(a.create_time))[0]
    const branch = latest?.branch || branches.get(repo)
    if (!await canStart()) return { status: 'disabled', note: '未开启自愈' }

    // 先记下请求再调用 CNB。网络超时不代表服务器没有启动实例。
    const attempt = { at: now() }
    attempts.set(repo, attempt)
    try {
      const started = await open({ repo, branch })
      if (!started.sn || rows.some((row) => row.sn === started.sn)) {
        throw new Error('未取得新环境编号，等待下轮巡检确认')
      }
      attempt.sn = started.sn
      if (started.branch) branches.set(repo, started.branch)
      return { status: 'starting', sn: started.sn, business_id: started.businessId, restarted: true }
    } catch (error) {
      attempt.error = error.message
      throw error
    }
  }

  return function check(repo, canStart, update) {
    if (!pending.has(repo)) {
      const task = inspect(repo, canStart).then(update).finally(() => pending.delete(repo))
      pending.set(repo, task)
    }
    return pending.get(repo)
  }
}
