import { CnbError } from './cnb-client.js'

// The target comes from Octop's managed expert, never from the browser.
export async function chatUser(request, agent) {
  const users = await (await request('users')).json()
  const user = users.find(row => row.username === 'dsh' && row.id === agent?.user_id)
  if (!user || !Number.isSafeInteger(user.id) || user.id <= 0 || !['user', 'admin'].includes(user.role) ||
      user.disabled !== false || !Array.isArray(user.permissions) || !user.permissions.every(p => typeof p === 'string')) {
    throw new CnbError('无法确认 Octop 的 dsh 账号，请检查用户设置')
  }
  return user
}

export async function promoteChatUser(space, input, { request, agent }) {
  if (input.confirm !== true || !input.sn || input.sn !== space.sn || input.repo !== space.repo ||
      !space.repo || agent?.owner_username !== 'dsh' || agent.kind !== 'expert' || agent.is_shared !== false) {
    throw new CnbError('请在当前工作区确认 dsh 私有助理的管理员授权')
  }
  const actor = await (await request('auth/me')).json()
  if (actor.role !== 'admin' || actor.username !== 'admin') throw new CnbError('请重新连接 Octop 管理账号')
  const user = await chatUser(request, agent)
  if (user.role === 'admin') return { chatRole: 'admin' }
  const rows = await (await request('agents?scope=all')).json()
  const owned = rows.filter(r => r.user_id === user.id)
  if (!owned.some(r => r.agent_id === agent.agent_id && r.owner_username === 'dsh') ||
      owned.some(r => r.is_shared !== false) || space.sn !== input.sn || !space.enabled) {
    throw new CnbError('助理已共享或工作区已变更，无法授权')
  }
  // Octop resets resource policy fields on role changes. Preserve explicit limits.
  const patch = { role: 'admin' }
  for (const key of ['workspace_root_dir', 'token_quota', 'max_agents', 'allowed_backend_types', 'default_backend_type']) {
    if (user[key] != null) patch[key] = user[key]
  }
  await request('users/' + user.id, 'PATCH', patch)
  if ((await chatUser(request, agent)).role !== 'admin') throw new CnbError('Octop 未确认角色变更，请刷新检查')
  return { chatRole: 'admin' }
}
