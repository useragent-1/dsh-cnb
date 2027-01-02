import { skillIcon } from './octop-icons.js'
import { randomUUID } from 'node:crypto'
import { CnbError } from './cnb-client.js'
import { createOctopPanel } from './octop-panel.js'

const limit = 8 * 1024 * 1024
const guides = new Set(['AGENTS.md', 'MEMORY.md', 'USER.md', 'PROACTIVE.md', 'BOOTSTRAP.md'])

function browserCommand(input) {
  const { action, seq, lease, event } = input
  if (['watch', 'retry', 'enable', 'observe'].includes(action)) {
    const payload = { action, seq: Number.isSafeInteger(seq) ? seq : 0 }
    const { width, height } = input
    if (action !== 'observe' && Number.isInteger(width) && Number.isInteger(height) &&
        width >= 320 && width <= 1600 && height >= 240 && height <= 1600) Object.assign(payload, { width, height })
    return payload
  }
  if (!['take', 'release', 'input'].includes(action) || !/^[0-9a-f]{24}$/.test(lease || '')) {
    throw new CnbError('不支持的浏览器操作')
  }
  if (action !== 'input') return { action, lease }
  const { type, x, y, deltaY, key, text, url, tab_id } = event || {}
  let command
  if (['goback', 'goforward', 'reload', 'tab_new'].includes(type)) command = { type }
  if (type === 'type' && typeof text === 'string' && text.length > 0 && text.length <= 4096) command = { type, text }
  if (type === 'keydown' && ['Enter', 'Backspace', 'Delete', 'Escape', 'Tab', 'Home', 'End',
    'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'a'].includes(key)) command = { type, key }
  if (type === 'tab_switch' && /^[a-z0-9_-]{1,128}$/i.test(tab_id || '')) command = { type, tab_id }
  if (type === 'navigate' && typeof url === 'string' && url.length <= 2048 && URL.canParse(url)) {
    const target = new URL(url)
    if (['https:', 'http:'].includes(target.protocol) && !target.username && !target.password) command = { type, url: target.href }
  }
  if (Number.isInteger(x) && Number.isInteger(y) && x >= 0 && x < 1280 && y >= 0 && y < 800) {
    if (type === 'click') command = { type, x, y }
    if (type === 'scroll' && Number.isInteger(deltaY) && deltaY && Math.abs(deltaY) <= 1600) command = { type, x, y, deltaY }
  }
  if (!command) throw new CnbError('无效的浏览器输入')
  return { action, lease, event: command }
}

function validPath(path) {
  return typeof path === 'string' && path.length <= 512 &&
    path.split('/').every(part => part && !part.startsWith('.') && !/[\\:\x00-\x1f\x7f]/.test(part))
}

// Octop's admin API supports as_user. Never let the client specify the origin,
// target account, agent ID or API route. Only the DSH agent's workspace is used.
export function createOctopWorkspace(relay) {
  const panel = createOctopPanel()
  const sessions = new WeakMap()
  const uploads = new WeakMap()
  async function access(space, password) {
    const id = space.businessId
    if (!space.octop || !space.enabled || space.status !== 'running' || !/^[a-z0-9-]+$/i.test(id || '')) {
      throw new CnbError('请先启动 Octop')
    }
    const cached = sessions.get(space)
    if (!password && cached?.sn === space.sn && cached.id === id && cached.until > Date.now()) return cached.call
    const origin = 'https://' + id + '-8088.cnb.run/api/'
    let token
    async function request(route, method = 'GET', body, timeout = 25000) {
      const form = body instanceof FormData
      const headers = token ? { authorization: 'Bearer ' + token } : {}
      if (body && !form) headers['content-type'] = 'application/json'
      const response = await fetch(origin + route, {
        headers, method, redirect: 'error', signal: AbortSignal.timeout(timeout),
        body: form ? body : JSON.stringify(body),
      })
      if (!response.ok) {
        if (response.status === 401 || route === 'auth/login') {
          sessions.delete(space)
          throw new CnbError('请重新连接 Octop 管理账号')
        }
        throw new CnbError('Octop 请求失败（HTTP ' + response.status + '）')
      }
      return response
    }
    const login = password ? { username: 'admin', password } : await relay.credentials(space)
    token = (await (await request('auth/login', 'POST', login)).json()).access_token
    if (!token) throw new CnbError('请重新连接 Octop 管理账号')
    const rows = await (await request('agents?scope=all')).json()
    const agent = rows.find(row => row.owner_username === 'dsh')
    if (!agent || !Number.isInteger(agent.user_id) || !/^[a-z0-9_-]+$/i.test(agent.agent_id)) {
      throw new CnbError('未找到 DSH 助理，请检查 Octop 初始化状态')
    }
    const call = (endpoint, path, method, body) => {
      const params = new URLSearchParams({ as_user: agent.user_id, from_workspace: 'true' })
      if (path) params.set('path', path)
      return request('agents/' + agent.agent_id + '/' + endpoint + '?' + params, method, body)
    }
    const operator = rows.find(row => row.owner_username === 'admin' && row.is_owner && row.name === 'DSH 助理')
      || rows.find(row => row.owner_username === 'admin' && row.is_owner)
    // These methods are host-only. The public workspace command dispatcher
    // must not accept a client-supplied thread, agent or user ID.
    const threads = 'agents/' + agent.agent_id + '/threads'
    const asUser = '?as_user=' + agent.user_id
    call.createThread = async () => {
      const row = await (await request(threads + asUser + '&rebind=false', 'POST', {}, 10000)).json()
      if (typeof row?.thread_id !== 'string' || !/^[a-z0-9_-]{1,160}$/i.test(row.thread_id)) throw new CnbError('Octop 未返回有效会话编号')
      return row.thread_id
    }
    call.history = async remote => {
      if (!/^[a-z0-9_-]{1,160}$/i.test(remote)) throw new CnbError('Octop 会话编号无效')
      return (await request(threads + '/' + remote + '/history' + asUser + '&limit=32', 'GET', undefined, 6000)).json()
    }
    call.panel = input => panel(space, input, { request, operator, origin, token, agent,
      desktopInstall: action => relay.request(space, 'desktop-install', { action }) })
    sessions.set(space, { sn: space.sn, id, call, until: Date.now() + 30 * 60 * 1000 })
    return call
  }

  async function workspace(space, input) {
    const { command, path } = input
    if (command === 'browser') {
      if (!space.sn || space.sn !== input.sn) throw new CnbError('工作区已变更，请重新打开云浏览器')
      const payload = browserCommand(input)
      let result
      try {
        result = await relay.request(space, 'browser', payload)
      } catch (error) {
        if (error.status === 412) throw new CnbError('控制权已变更，请等待画面同步')
        if (error.status === 404 || (payload.action === 'observe' && error.status === 400)) return { state: 'legacy' }
        throw error
      }
      if (payload.lease) {
        if (!result?.accepted) throw new CnbError('浏览器未确认操作')
        return { accepted: true }
      }
      const { state, frame, host, lease, control, headless, tabs } = result
      const domain = value => typeof value === 'string' && /^[a-z0-9.:-]{1,160}$/i.test(value) ? value : ''
      const session = {}
      if (state === 'live' && /^[0-9a-f]{24}$/.test(lease || '') && ['user', 'agent', 'yielding'].includes(control)) {
        session.control = control
        session.lease = lease
        if (typeof headless === 'boolean') session.headless = headless
        if (Array.isArray(tabs)) session.tabs = tabs.slice(0, 24).filter(t => /^[a-z0-9_-]{1,128}$/i.test(t?.id || ''))
          .map(t => ({ id: t.id, host: domain(t.host), active: t.active === true }))
      }
      if (!['live', 'starting', 'missing', 'disabled', 'installing', 'error'].includes(state) ||
          !Number.isSafeInteger(result.seq) || (frame !== undefined && (typeof frame !== 'string' ||
            frame.length > 3000000 || !frame.startsWith('/9j/') || /[^a-zA-Z0-9+/=]/.test(frame)))) {
        throw new CnbError('云浏览器未返回有效画面')
      }
      if (['starting', 'installing', 'error'].includes(state)) {
        if (typeof result.line === 'string') session.line = result.line.slice(0, 160)
        if (Number.isSafeInteger(result.elapsed) && result.elapsed >= 0) session.elapsed = result.elapsed
        if (result.installFailed === true) session.installFailed = true
      }
      return { ...session, state, seq: result.seq, host: domain(host),
        frame: state === 'live' ? frame : undefined }
    }
    if (command === 'connect') {
      if (typeof input.password !== 'string' || !input.password) throw new CnbError('请输入管理密码')
      await access(space, input.password)
      return { connected: true }
    }
    if (command === 'upload') {
      const { offset, size, name, content } = input
      if (!validPath(name) || name.includes('/') || name.length > 160 || !Number.isInteger(size) ||
          size < 1 || size > limit || !Number.isInteger(offset) || typeof content !== 'string' ||
          content.length > 180000 || !/^[a-zA-Z0-9+/]+=*$/.test(content)) throw new CnbError('请选择 8 MB 以内的文件')
      if (offset === 0) {
        const id = randomUUID()
        const upload = { name, size, id, offset: 0, chunks: [], sn: space.sn }
        uploads.set(space, upload)
        setTimeout(() => { if (uploads.get(space)?.id === id) uploads.delete(space) }, 300000).unref?.()
      }
      const upload = uploads.get(space)
      if (!upload || (offset && upload.id !== input.uploadId) || size !== upload.size || name !== upload.name ||
          offset !== upload.offset || space.sn !== upload.sn) throw new CnbError('上传已失效，请重新选择文件')
      const bytes = Buffer.from(content, 'base64')
      if (!bytes.length || bytes.length + offset > size) throw new CnbError('文件大小不符')
      upload.chunks.push(bytes)
      upload.offset += bytes.length
      if (upload.offset < size) return { uploadId: upload.id }
      uploads.delete(space)
      const call = await access(space)
      const data = new FormData()
      data.append('file', new Blob(upload.chunks), name)
      const target = 'uploads/' + upload.id.slice(0, 10) + '-' + name
      await call('workspace/upload', target, 'POST', data)
      return { path: target }
    }
    if (command === 'desktopInput') {
      if (space.sn !== input.sn || !input.sn || !/^[0-9a-f]{24}$/.test(input.lease || '')) throw new CnbError('请先接管云桌面')
      const result = await relay.request(space, 'browser', { action: 'desktopCheck', lease: input.lease })
        .catch(error => {
          if (error.status === 412) throw new CnbError('控制权已变更，请重新接管桌面')
          throw error
        })
      if (!result?.accepted || space.sn !== input.sn) throw new CnbError('请先接管云桌面')
    }
    const call = await access(space)
    if (command === 'installSubagent') {
      if (!/^[a-zA-Z0-9_-][a-zA-Z0-9_.-]{0,159}$/.test(input.slug)) throw new CnbError('无效子助理')
      await call('subagents/install', null, 'POST', { slug: input.slug })
      return { saved: true }
    }
    if (command === 'password') {
      if (typeof input.oldPassword !== 'string' || !input.oldPassword || typeof input.newPassword !== 'string' ||
          input.newPassword.length < 12 || input.newPassword.length > 128) throw new CnbError('请填写原密码和 12–128 位新密码')
      await call.panel(input)
      sessions.delete(space)
      await access(space, input.newPassword)
      return { saved: true }
    }
    if (typeof command === 'string' && /^(desktop|cron|connector|knowledge|kb|plugin|expert|provider|usage|account|subCatalog)/.test(command)) {
      return call.panel(input)
    }
    if (command === 'skills' || command === 'subagents') {
      const rows = await (await call(command)).json()
      return { items: rows.map(r => ({ slug: r.slug, name: r.label?.zh || r.display_name || r.name,
        description: r.description, enabled: r.enabled, icon: skillIcon(r.slug, r.name) })) }
    }
    if (command === 'skill') {
      if (!/^[a-zA-Z0-9_-][a-zA-Z0-9_.-]{0,159}$/.test(input.slug) || typeof input.enabled !== 'boolean') throw new CnbError('无效技能')
      await call('skills/' + input.slug + (input.enabled ? '/enable' : '/disable'), null, 'POST')
      return { enabled: input.enabled }
    }
    if (command === 'tree') {
      if (path !== '' && !validPath(path)) throw new CnbError('目录无效')
      const rows = await (await call('workspace/tree', path || '/')).json()
      return { items: rows.filter(row => validPath(row.path) && !guides.has(row.path))
        .map(row => ({ path: row.path, dir: row.is_dir, size: row.size, modified: row.modified_at })) }
    }
    if (!validPath(path)) throw new CnbError('文件路径无效')
    if (command === 'read') {
      const file = await (await call('workspace/file', path)).json()
      return { text: file.content.slice(0, 100000), truncated: file.content.length > 100000 }
    }
    if (command === 'save' && guides.has(path) && typeof input.text === 'string' && input.text.length <= 48000) {
      const current = await (await call('workspace/file', path)).json()
      if (current.content !== input.original) throw new CnbError('云端内容已变更，请返回后重新打开')
      await call('workspace/file', path, 'PUT', { content: input.text })
      return { saved: true }
    }
    if (command === 'download' || command === 'attachment') {
      const result = await call('workspace/download', path)
      const parts = []
      let total = 0
      for await (const chunk of result.body) {
        total += chunk.length
        if (total > limit) throw new CnbError('大于 8 MB 的文件请通过 Octop 下载')
        if (command === 'attachment' && total > 19200) return { path }
        parts.push(chunk)
      }
      const bytes = Buffer.concat(parts)
      if (command === 'attachment') {
        const text = bytes.toString('utf8')
        if (text.length > 4800 || /[\x00-\x08\x0e-\x1f\ufffd]/.test(text)) return { path }
        return { path, text }
      }
      return { content: bytes.toString('base64') }
    }
    throw new CnbError('不支持的 Octop 操作')
  }
  workspace.createThread = async space => (await access(space)).createThread()
  workspace.history = async (space, remote) => (await access(space)).history(remote)
  return workspace
}
