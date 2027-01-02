import { chatUser } from './octop-account.js'
import { randomUUID } from 'node:crypto'
import { CnbError } from './cnb-client.js'

const canUseDesktop = user => user.role === 'admin' || user.permissions.includes('desktop')

// Octop 1.0.3 uses an expert's default MCP list when user_turn omits
// mcp_servers. This works for existing DSH containers as well as new ones.
// Keep the connector off by default for other experts and restrict sharing
// to a dedicated group containing exactly the chat account.
async function desktopBinding(request, agent, user, revoking = false) {
  const [rows, groups, connectors] = await Promise.all(
    ['agents?scope=all', 'user-groups', 'connector-instances'].map(path => request(path).then(r => r.json())))
  const row = rows.find(r => r.agent_id === agent.agent_id && r.user_id === user.id && r.owner_username === 'dsh')
  if (!row || row.kind !== 'expert' || (!revoking && row.is_shared !== false) || !Array.isArray(row.mcp_servers)) {
    throw new CnbError('只能为 dsh 的私有助理绑定桌面')
  }
  const name = 'DSH 云桌面 · ' + row.agent_id.slice(0, 10)
  const description = 'DSH assistant desktop ' + row.agent_id
  const group = groups.find(g => g.name === name)
  const tool = connectors.find(c => c.display_name === name && c.can_manage && c.owner_username === 'admin')
  if (group && (group.description !== description || !/^[\w-]+$/.test(group.user_group_id) ||
      (!revoking && (!group.enabled || group.member_ids?.length !== 1 || group.member_ids[0] !== user.id)))) {
    throw new CnbError('专用桌面组成员或设置有变动，请检查 Octop 用户组')
  }
  if (tool && (tool.kind !== 'open-computer-use' || !/^[\w-]+$/.test(tool.instance_id || '') ||
      tool.mcp_server_name !== tool.kind + '__' + tool.instance_id || tool.default_open ||
      !group || !(tool.visibility === 'owner' || (tool.visibility === 'groups' &&
        tool.group_ids?.length === 1 && tool.group_ids[0] === group.user_group_id)))) {
    throw new CnbError('专用桌面连接器设置已变更，请检查 Octop 连接器')
  }
  const bound = tool?.status === 'active' && tool.visibility === 'groups' && row.mcp_servers.includes(tool.mcp_server_name)
  return { name, description, group, tool, row, bound }
}

async function bindDesktop(request, agent, user, enabled) {
  const state = await desktopBinding(request, agent, user, !enabled)
  const { row, name, description } = state
  let { group, tool } = state
  const update = mcp_servers => request('agents/' + row.agent_id, 'PATCH', { mcp_servers })
  if (!enabled) {
    if (!tool) return
    await request('connector-instances/' + tool.instance_id, 'PATCH', { status: 'disabled', visibility: 'owner' })
    if (row.mcp_servers.includes(tool.mcp_server_name)) {
      await update(row.mcp_servers.filter(s => s !== tool.mcp_server_name))
    }
    return
  }
  if (state.bound) return
  if (!group) {
    group = await (await request('user-groups', 'POST', { name, description })).json()
    if (!/^[\w-]+$/.test(group.user_group_id || '')) throw new CnbError('创建专用桌面组失败')
    const members = await (await request('user-groups/' + group.user_group_id + '/members', 'PUT', { user_ids: [user.id] })).json()
    if (members.user_ids?.length !== 1 || members.user_ids[0] !== user.id) throw new CnbError('无法核实桌面组成员')
  }
  if (!tool) {
    tool = await (await request('connector-instances', 'POST', { kind: 'open-computer-use', display_name: name,
      credentials: {}, visibility: 'owner', default_open: false })).json()
    if (!/^[\w-]+$/.test(tool.instance_id || '') || tool.visibility !== 'owner' ||
        tool.mcp_server_name !== 'open-computer-use__' + tool.instance_id) throw new CnbError('创建桌面连接器失败')
  }
  const route = 'connector-instances/' + tool.instance_id
  await request(route, 'PATCH', { status: 'disabled' })
  try {
    await request(route, 'PATCH', { visibility: 'groups', group_ids: [group.user_group_id] })
    const check = await desktopBinding(request, agent, user)
    if (check.tool?.instance_id !== tool.instance_id || check.tool.visibility !== 'groups' || check.tool.status !== 'disabled') {
      throw new CnbError('未能确认桌面连接器的访问范围')
    }
    await request(route, 'PATCH', { status: 'active' })
    await update([...new Set([...row.mcp_servers, tool.mcp_server_name])])
    if (!(await desktopBinding(request, agent, user)).bound) throw new CnbError('Octop 未确认桌面工具已连接')
  } catch (error) {
    await request(route, 'PATCH', { status: 'disabled', visibility: 'owner' })
    throw error
  }
}

async function setDesktopAccess(space, input, request, agent) {
  const { sn, enabled } = input
  if (!sn || sn !== space.sn || input.confirm !== true || typeof enabled !== 'boolean') {
    throw new CnbError('请在当前工作区确认远程桌面权限')
  }
  const user = await chatUser(request, agent)
  if (user.role === 'admin') throw new CnbError('管理员自带桌面权限，无法单独撤销')
  if (enabled && (agent.kind !== 'expert' || agent.is_shared !== false)) throw new CnbError('只能授权 dsh 私有助理')
  if (space.sn !== sn || !space.enabled) throw new CnbError('工作区已变更，请重新打开')
  if (!enabled) await bindDesktop(request, agent, user, false)
  if (user.permissions.includes('desktop') !== enabled) {
    const permissions = enabled ? [...user.permissions, 'desktop'] : user.permissions.filter(p => p !== 'desktop')
    await request('users/' + user.id, 'PATCH', { permissions })
    const verified = await chatUser(request, agent)
    if (verified.permissions.includes('desktop') !== enabled || !permissions.every(p => verified.permissions.includes(p))) {
      throw new CnbError('Octop 权限未通过复查，请刷新远程桌面')
    }
  }
  return { enabled }
}

async function installTools(space, input, request, agent) {
  if (!input.sn || input.sn !== space.sn || input.confirm !== true) throw new CnbError('请确认安装云桌面操控工具')
  const user = await chatUser(request, agent)
  if (!canUseDesktop(user)) throw new CnbError('请先授权助理操作云桌面')
  const status = await (await request('computer-use/status')).json()
  const desktop = await (await request('desktop/status')).json()
  if (!desktop.ok || !desktop.display || status.platform !== 'linux' || status.remote_desktop !== true ||
      status.display !== desktop.display || space.sn !== input.sn) {
    throw new CnbError('请先启动 Octop 虚拟桌面并确认操控目标为远程桌面')
  }
  if (!status.installed) {
    const result = await (await request('connectors/open-computer-use/install-cli', 'POST', undefined, 180000)).json()
    if (!result.installed) throw new CnbError('Octop 安装操控工具失败，请检查云端 npm 和网络')
  }
  const check = await (await request('computer-use/status')).json()
  if (!check.ready || !check.remote_desktop || check.display !== desktop.display || input.sn !== space.sn ||
      !canUseDesktop(await chatUser(request, agent))) throw new CnbError('请检查桌面授权和操控工具状态')
  await bindDesktop(request, agent, user, true)
  return { installed: true }
}

// Pre-upgrade workspaces only expose Octop's SSE endpoint. Do not treat an
// EOF or a successful download as proof that the virtual display started.
async function legacyInstall(request, job) {
  const response = await request('desktop/install', 'POST', undefined, 900000)
  const decoder = new TextDecoder()
  let buffer = ''
  for await (const chunk of response.body) {
    buffer += decoder.decode(chunk, { stream: true })
    if (buffer.length > 1024 * 1024) throw new CnbError('安装返回异常，请刷新桌面状态')
    const lines = buffer.split('\n')
    buffer = lines.pop()
    for (const line of lines) {
      if (!line.startsWith('data:')) continue
      const event = JSON.parse(line.slice(5))
      if (event.done) {
        if (!event.success) throw new CnbError('桌面安装失败，请保存助理工作区设置后重启，使用预装桌面的镜像')
        const check = await (await request('desktop/status')).json()
        if (!check.ok || check.setup_state !== 'ready' || !check.display) {
          throw new CnbError('安装后未检测到可用桌面，请刷新状态或重启工作区')
        }
        job.line = '远程桌面已就绪'
        return
      }
      if (event.log) job.line = /start|启动/i.test(event.log) ? '正在启动桌面' : '正在安装桌面组件'
    }
  }
  throw new CnbError('安装连接已结束，未收到完成确认，请刷新桌面状态')
}

// Keep the Octop bearer on the DSH server. Stream only while a viewer polls.
export function createDesktop() {
  const viewers = new WeakMap()
  const installs = new WeakMap()
  const changes = new WeakSet()
  function stop(space, view) {
    if (viewers.get(space) === view) viewers.delete(space)
    clearTimeout(view.timeout)
    view.socket.close()
    view.frame = null
  }
  function touch(space, view) {
    clearTimeout(view.timeout)
    view.timeout = setTimeout(() => stop(space, view), 20000)
    view.timeout.unref?.()
  }
  return async function desktop(space, input, { request, origin, token, agent, desktopInstall }) {
    const { command, session } = input
    const current = viewers.get(space)
    if (command === 'desktopAccess' || command === 'desktopTools') {
      if (changes.has(space)) throw new CnbError('正在更新桌面权限')
      changes.add(space)
      try {
        if (command === 'desktopAccess') return await setDesktopAccess(space, input, request, agent)
        return await installTools(space, input, request, agent)
      } finally { changes.delete(space) }
    }
    if (command === 'desktop' || command === 'desktopInstall') {
      let [status, user, tool] = await Promise.all([
        request('desktop/status').then(r => r.json()),
        chatUser(request, agent).catch(() => null),
        request('computer-use/status').then(r => r.json()).catch(() => null),
      ])
      const ready = () => status.ok && status.setup_state === 'ready' && !!status.display
      const start = command === 'desktopInstall'
      if (!ready() && start && !status.desktop_supported) throw new CnbError('当前环境不支持虚拟桌面')
      if (start && (!input.sn || input.sn !== space.sn)) throw new CnbError('工作区已变更，请重新打开远程桌面')
      let job = installs.get(space)
      if (job?.sn !== space.sn) job = null
      let legacy = !desktopInstall || !!job
      if (ready()) {
        installs.delete(space)
        job = null
      } else if (!legacy) {
        try {
          job = await desktopInstall(start ? 'start' : 'status')
          // The display can become ready between the two requests.
          if (job.failed === false && !job.busy) status = await (await request('desktop/status')).json()
          if (!job.busy && !job.failed) job = null
        } catch (error) {
          // Only old relays return 404. A transport error might mean the
          // cloud already started the job; never replay it via a second API.
          if (error.status !== 404) throw error
          legacy = true
        }
      }
      if (!ready() && legacy && start && !job?.busy) {
        job = { sn: space.sn, busy: true, started: Date.now(), line: '正在准备远程桌面' }
        installs.set(space, job)
        legacyInstall(request, job).catch(error => {
          job.failed = true
          job.line = error instanceof CnbError ? error.message : '安装连接中断，请刷新检查云端状态'
        }).finally(() => { job.busy = false })
      }
      const binding = user && canUseDesktop(user) ? await desktopBinding(request, agent, user).catch(() => null) : null
      const remote = !!status.display && tool?.platform === 'linux' && tool.remote_desktop === true && tool.display === status.display
      return { access: user ? canUseDesktop(user) : null, admin: user?.role === 'admin', remote,
        bound: !!binding?.bound, installed: !!tool?.installed,
        controlReady: remote && !!tool?.ready, missingSpi: !!tool?.missing_components?.includes('at-spi2-core'),
        ready: ready(), geometry: status.geometry, supported: status.desktop_supported, busy: !!job?.busy,
        failed: !!job?.failed, elapsed: job?.started ? Math.floor((Date.now() - job.started) / 1000) : job?.elapsed,
        line: job?.line || status.reason || status.setup_state }
    }
    if (command === 'desktopOpen') {
      if (current) stop(space, current)
      const socket = new WebSocket(origin.replace(/^https:/, 'wss:') + 'desktop-stream/ws')
      const view = { socket, id: randomUUID(), sn: space.sn, seq: 0 }
      viewers.set(space, view)
      touch(space, view)
      socket.onopen = () => socket.send(JSON.stringify({ type: 'start', token, quality: 55, max_fps: 3 }))
      socket.onmessage = event => {
        try {
          const data = JSON.parse(event.data)
          if (data.type === 'frame' && typeof data.data === 'string' && data.data.length < 6000000) {
            view.frame = data.data
            view.seq++
          }
          if (data.type === 'error') view.failed = true
        } catch { view.failed = true }
      }
      socket.onerror = socket.onclose = () => { view.failed = true }
      return { session: view.id }
    }
    if (!current || current.sn !== space.sn || current.id !== session) throw new CnbError('桌面会话已结束，请重新连接')
    if (command === 'desktopClose') {
      stop(space, current)
      return { closed: true }
    }
    if (current.failed) throw new CnbError('远程桌面连接中断，请重新连接')
    touch(space, current)
    if (command === 'desktopFrame') {
      // Wait for a real frame (authenticated stream), then only send changes.
      // Older Octop versions ignore this extension and keep the original ratio.
      const { width, height } = input
      if (current.frame && Number.isInteger(width) && Number.isInteger(height) &&
          width >= 320 && height >= 240 && width <= 1920 && height <= 1920 &&
          (width !== current.width || height !== current.height)) {
        current.socket.send(JSON.stringify({ type: 'dsh_viewport', width, height }))
        Object.assign(current, { width, height })
      }
      return { seq: current.seq, frame: current.seq === input.seq ? undefined : current.frame }
    }
    if (command !== 'desktopInput' || !current.frame) throw new CnbError('请先连接桌面')
    const { type, x, y, text, key } = input
    if (['click', 'dblclick', 'scroll'].includes(type) && [x, y].every(n => Number.isFinite(n) && n >= 0 && n <= 1)) {
      current.socket.send(JSON.stringify({ type, x: x * 10000, y: y * 10000, canvas_width: 10000, canvas_height: 10000,
        button: input.right ? 'right' : 'left', delta_y: input.up ? -240 : 240 }))
    } else if (type === 'type' && typeof text === 'string' && text.length <= 1000) {
      current.socket.send(JSON.stringify({ type, text }))
    } else if (type === 'key' && ['Enter','Backspace','Escape','Tab','ArrowUp','ArrowDown','ArrowLeft','ArrowRight'].includes(key)) {
      for (const event of ['keydown','keyup']) current.socket.send(JSON.stringify({ type: event, key }))
    } else throw new CnbError('无效的桌面操作')
    return { sent: true }
  }
}
