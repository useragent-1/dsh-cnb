// 只访问本次环境的 CNB HTTPS 入口。日志可能包含任意内容，不跟随站外跳转，
// 不转发 CNB 登录态。只读响应头，避免下载完整页面或长连接内容。
async function probe(url, fetchImpl, options = {}) {
  let current = new URL(url)
  const origin = current.origin
  const signal = AbortSignal.timeout(6000)
  try {
    for (let hop = 0; hop < 4; hop++) {
      const response = await fetchImpl(current.href, { redirect: 'manual', credentials: 'omit', signal })
      await response.body?.cancel()
      if (response.ok) return { ok: true, url, status: response.status }
      // DSH 模板的根路径未登录回 401：那是「鉴权在工作」，不是「打不开」。
      if (options.allowAuthStatus === true && response.status === 401) return { ok: true, url, status: 401, authRequired: true }
      const location = response.headers.get('location')
      if (response.status >= 300 && response.status < 400 && location) {
        const next = new URL(location, current)
        if (next.origin !== origin || next.username || next.password) {
          return { ok: false, url, reason: '入口跳转至其他站点，请手动确认访问权限。' }
        }
        current = next
        continue
      }
      return { ok: false, url, transient: [502, 503, 504].includes(response.status), reason: `公网入口返回 HTTP ${response.status}，请检查访问权限或应用路由。` }
    }
    return { ok: false, url, reason: '入口连续重定向，请检查应用的对外域名设置。' }
  } catch {
    return { ok: false, url, transient: true, reason: 'DSH 暂时无法连接公网入口，可手动打开确认，或稍后刷新地址。' }
  }
}

// 端口刚发布时网关可能还没同步。仅重试临时错误，不在访问被拒时重新部署。
export async function checkPreview(url, fetchImpl = fetch, pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms)), slow = false, options = {}) {
  if (!/^https:\/\/[a-z0-9-]+-[0-9]+\.cnb\.run\/?$/i.test(url)) return { ok: false, reason: '无效预览地址' }
  let result = await probe(url, fetchImpl, options)
  if (!result.transient) return result
  await pause(slow ? 5000 : 1500)
  result = await probe(url, fetchImpl, options)
  return { ...result, retried: true }
}

export function previewCandidates(businessId, ports, reported) {
  const valid = new Set(ports.map(String).filter((p) => /^[1-9]\d{0,4}$/.test(p) && Number(p) <= 65535))
  const urls = new Set()
  for (const url of reported) {
    const match = /^https:\/\/([a-z0-9-]+)-([0-9]+)\.cnb\.run\/?$/i.exec(url)
    if (!match || !valid.has(match[2]) || (businessId && match[1] !== businessId)) continue
    urls.add(url)
  }
  if (!urls.size && businessId && /^[a-z0-9-]+$/i.test(businessId)) {
    for (const port of valid) urls.add(`https://${businessId}-${port}.cnb.run`)
  }
  return [...urls]
}

// 旧版把未通过端口检查的地址也记成了成功。只修正展示，不改写原始记录。
export function previewHistory(row, running, listed) {
  if (!row.harvest || row.plan?.serviceOnly) return {}
  const { portOk = [], portPending = [] } = row.harvest
  if (!portOk.length && portPending.length) {
    return { ready: false, urls: [], previewReason: '部署时网页端口未响应，旧地址不可用。' }
  }
  if (listed && (!running || (row.sn && running.sn !== row.sn))) {
    return { ready: false, urls: [], previewReason: running ? '环境已重建，请刷新地址。' : '原环境已停止，预览地址已失效。' }
  }
  if (row.harvest.reason && !row.harvest.ok) return { ready: false, urls: [], previewReason: row.harvest.reason }
  if (!row.harvest.publicChecked) {
    return { ready: false, urls: [], previewReason: '旧记录未验证公网入口，请刷新地址。' }
  }
  return { previewReason: row.harvest.reason }
}
