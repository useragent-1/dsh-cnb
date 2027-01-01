import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createOctopPanel } from '../lib/octop-panel.js'
import { createDesktop } from '../lib/octop-desktop.js'

const panel = createOctopPanel()
const space = { sn: 'env1', channel: 'cloud', cloudModel: 'deepseek-v4.1-flash' }
const operator = { is_owner: true, owner_username: 'admin', agent_id: 'op', name: 'DSH 助理' }
const calls = []
const api = { operator, request: async (route, method = 'GET', body) => {
  calls.push({ route, method, body })
  if (route === 'agents?scope=all') return Response.json([operator, { ...operator, agent_id: 'other', is_owner: false }])
  if (route === 'agents/op/cron') return Response.json({ id: 'j1' })
  if (route === 'admin/providers') return Response.json([{ id: 3, name: 'test', api_key: 'private', models: [{ id: 'm' }] }])
  if (route === 'connectors/catalog') return Response.json([{ kind: 'github', phase: 'available', auth_kind: 'personal_token' }])
  if (route === 'connector-instances') return Response.json(method === 'POST' ? { credentials: body.credentials } : [])
  if (route === 'plugins/market') return Response.json([{ id: 'p', version: '1' }])
  if (route === 'knowledge-bases/kb/hit-test') return Response.json({ hits: [{ filename: 'a', text: 'answer', hidden: 'private' }] })
  if (route === 'auth/me') return Response.json({ username: 'admin', email: 'private' })
  assert.fail('Unexpected request ' + route)
} }
const run = (command, args = {}) => panel(space, { command, ...args }, api)
const job = { name: 'test', prompt: 'task', time: '09:05', role: 'op', enabled: false }
await assert.rejects(run('cronCreate', { ...job, role: 'other' }))
await assert.rejects(run('cronCreate', { ...job, time: '02:65' }))
await run('cronCreate', job)
assert.deepEqual(calls.at(-1), { route: 'agents/op/cron', method: 'POST', body: { name: 'test', prompt: 'task',
  trigger: 'cron:5 9 * * *', enabled: false, fresh_thread: true, model: 'cnb-cloud/deepseek-v4.1-flash' } })
const gateway = { id: 6, name: 'cnb-cloud', enabled: true, models: [{ id: space.cloudModel, enabled: true }] }
const testGateway = (model, fallback = false) => panel(space, { command: 'providerCloudTest', model }, {
  async request(path, method, body) {
    if (path === 'admin/providers') return Response.json([{ id: 1, name: 'cnb-npc' }, gateway])
    assert.equal(path, 'admin/providers/6/test')
    assert.equal(method, 'POST')
    assert.deepEqual(body, { model_id: space.cloudModel })
    return Response.json({ ok: true, fallback_used: fallback, latency_ms: 248.3 })
  },
})
assert.deepEqual(await testGateway(space.cloudModel), { passed: true, latency: 248 })
await assert.rejects(testGateway('cnb-npc'), /请选择/)
await assert.rejects(testGateway(space.cloudModel, true), /未通过/)
gateway.enabled = false
await assert.rejects(testGateway(space.cloudModel), /未启用/)
space.channel = 'npc'
await run('cronCreate', job)
assert.equal(calls.at(-1).body.model, 'cnb-npc/cnb-npc')
await assert.rejects(run('cronDelete', { item: 'j1' }))
await assert.rejects(run('cronRun', { item: '../users' }))
await assert.rejects(run('pluginInstall', { item: 'p', version: '2', confirm: true }))
await assert.rejects(run('kbDocs', { item: 'a?x=2' }))
const result = await run('connectorAdd', { kind: 'github', name: 'g', values: { token: 'private', extra: 'x' } })
assert.equal(calls.at(-1).body.visibility, 'owner')
assert.equal(calls.at(-1).body.credentials.extra, undefined)
assert.ok(!JSON.stringify([result, await run('providers'), await run('account'), await run('kbSearch', { item: 'kb', query: 'hi' })]).includes('private'))

const managed = { ...space, enabled: true }
const chat = { id: 2, username: 'dsh', role: 'user', disabled: false, permissions: ['usage'] }
const changes = []
const expert = { agent_id: 'don', owner_username: 'dsh', user_id: 2, is_shared: false, kind: 'expert', mcp_servers: ['other'] }
let group, connector, local = false
const desktopRequest = async (route, method, body) => {
  if (route === 'agents?scope=all') return Response.json([expert])
  if (route === 'user-groups' && !body) return Response.json(group ? [group] : [])
  if (route === 'user-groups') {
    group = { ...body, user_group_id: 'group1', enabled: true, member_ids: [] }
    return Response.json(group)
  }
  if (route === 'user-groups/group1/members') {
    assert.deepEqual(body.user_ids, [2])
    group.member_ids = body.user_ids
    return Response.json(body)
  }
  if (route === 'connector-instances' && !body) return Response.json(connector ? [connector] : [])
  if (route === 'connector-instances') {
    assert.equal(body.visibility, 'owner')
    connector = { ...body, instance_id: 'test', can_manage: true, owner_username: 'admin', status: 'active',
      mcp_server_name: 'open-computer-use__test' }
    return Response.json(connector)
  }
  if (route === 'connector-instances/test') {
    if (body.visibility === 'groups') {
      assert.equal(connector.status, 'disabled')
      assert.deepEqual(body.group_ids, ['group1'])
    }
    Object.assign(connector, body)
    return Response.json(connector)
  }
  if (route === 'agents/don') {
    assert.equal(method, 'PATCH')
    expert.mcp_servers = body.mcp_servers
    return Response.json(expert)
  }
  if (route === 'users') return Response.json([{ id: 1, username: 'admin', role: 'admin' }, chat])
  if (route === 'desktop/status') return Response.json({ ok: true, setup_state: 'ready', display: ':99' })
  if (route === 'computer-use/status') return Response.json({ ready: true, installed: true, platform: 'linux', remote_desktop: !local, display: ':99' })
  assert.equal(route, 'users/2')
  assert.equal(method, 'PATCH')
  assert.deepEqual(Object.keys(body), ['permissions'])
  changes.push(body.permissions)
  chat.permissions = body.permissions
  return Response.json(chat)
}
const access = (args = {}, user_id = 2) => panel(managed, {
  command: 'desktopAccess', sn: 'env1', enabled: true, confirm: true, ...args,
}, { agent: { ...expert, user_id }, request: desktopRequest })
await assert.rejects(access({ sn: 'env2' }))
await assert.rejects(access({ confirm: false }))
await assert.rejects(access({}, 1))
chat.disabled = true
await assert.rejects(access())
chat.disabled = false
assert.equal(changes.length, 0)
await access({ user_id: 1, permissions: ['admin'] })
await access()
assert.equal((await access({ command: 'desktop' })).access, true)
assert.equal((await access({ command: 'desktop' })).controlReady, true)
local = true
await assert.rejects(access({ command: 'desktopTools' }), /虚拟桌面/)
local = false
await access({ command: 'desktopTools' })
await access({ command: 'desktopTools' })
assert.equal((await access({ command: 'desktop' })).bound, true)
assert.deepEqual(expert.mcp_servers, ['other', 'open-computer-use__test'])
group.member_ids.push(3)
await assert.rejects(access({ command: 'desktopTools' }), /桌面组/)
await access({ enabled: false })
assert.equal(connector.status, 'disabled')
assert.equal(connector.visibility, 'owner')
assert.deepEqual(expert.mcp_servers, ['other'])
assert.deepEqual(changes, [['usage','desktop'],['usage']])

const original = globalThis.WebSocket
let socket
try {
  globalThis.WebSocket = class {
    constructor(url) { this.url = url; socket = this }
    send(v) { this.last = JSON.parse(v) }
    close() { this.closed = true }
  }
  const desktop = createDesktop()
  const use = (command, args = {}) => desktop(space, { command, ...args }, { origin: 'https://test.example/api/', token: 'secret' })
  const { session } = await use('desktopOpen')
  assert.equal(socket.url, 'wss://test.example/api/desktop-stream/ws')
  socket.onopen()
  assert.equal(socket.last.token, 'secret')
  socket.onmessage({ data: JSON.stringify({ type: 'frame', data: 'jpeg' }) })
  await assert.rejects(use('desktopFrame', { session: 'unknown' }))
  assert.deepEqual(await use('desktopFrame', { session }), { seq: 1, frame: 'jpeg' })
  await assert.rejects(use('desktopInput', { session, type: 'click', x: 3, y: -1 }))
  await use('desktopInput', { session, type: 'click', x: 0.2, y: 0.1 })
  assert.equal(socket.last.x, 2000)
  await use('desktopClose', { session })
  assert.ok(socket.closed)
} finally { globalThis.WebSocket = original }

const src = readFileSync(new URL('../client.js', import.meta.url), 'utf8')
const ui = src.slice(src.indexOf('    function AssistantSettings'), src.indexOf('    const TABS ='))
assert.ok(ui.includes("'don'"))
assert.doesNotMatch(ui, /星芽|›|dcnb-dot-jump/)
assert.match(ui, /dcnb-dot-typing/)
assert.match(ui, /onDrop: e =>/)
assert.match(ui, /type: 'file', multiple: true/)
assert.doesNotMatch(ui, /h\('a',|SpeechRecognition|你好，我是 Dot|打开 Octop|语音输入/)
assert.match(ui, /dotSection\('云环境'\),\s*h\(WorkspaceStatus,/)
assert.doesNotMatch(ui, /routeLabel|showPicker/)
// A workspace rename should survive reloading without changing another account or organization.
const displayState = {}
async function loadName(owner, org, writable = true) {
  let entry
  let read
  const api = async (op, input) => {
    if (op === 'ui.state.set' && writable) displayState[input.key] = input.state.value
    return { owner, state: displayState, written: writable }
  }
  const useName = Function('useState', 'useRef', 'useEffect', 'callApi',
    ui.slice(ui.indexOf('    function useAssistantName('), ui.indexOf('    function AssistantName(')) + 'return useAssistantName')(
    () => [entry, next => { entry = next }], () => ({ current: 0 }), effect => { read = effect }, api)
  useName(owner, org)
  read()
  await Promise.resolve()
  return useName(owner, org)
}
const identity = await loadName('one', 'team')
assert.equal(identity.name, 'don')
await identity.save('小蓝')
assert.equal((await loadName('one', 'team')).name, '小蓝')
assert.equal((await loadName('two', 'team')).name, 'don')
assert.equal((await loadName('one', 'other')).name, 'don')
await assert.rejects((await loadName('one', 'team', false)).save('test'), /未保存/)
assert.equal((await loadName('one', 'team')).name, '小蓝')
const phase = Function(ui.slice(ui.indexOf('    function workspacePhase('), ui.indexOf('    function WorkspaceStatus(')) + 'return workspacePhase')()
const env = { sn: 's', enabled: true, status: 'running', octop: true }
assert.equal(phase({ ...env, operation: '正在创建私有仓库' }).label, '正在创建私有仓库')
assert.equal(phase({ ...env, status: 'starting', octopPhase: 'ready' }).label, '正在启动工作区')
for (const [octopPhase, text] of Object.entries({ starting: '启动', installing: '安装', initializing: '初始化', loading: '加载', connecting: '连接' })) {
  const row = phase({ ...env, octopPhase })
  assert.equal(row.phase, 'loading')
  assert.ok(row.label.includes(text + ' Octop'))
}
assert.equal(phase({ ...env, octopPhase: 'ready' }).phase, 'loading')
assert.equal(phase({ ...env, octopUrl: 'online' }).phase, 'ready')
assert.equal(phase({ ...env, octop: false }).label, '工作区已就绪')
assert.equal(phase({ ...env, pendingSn: 's' }).phase, 'warning')
assert.equal(phase(env, 'offline').phase, 'warning')
assert.equal(phase({ ...env, status: 'stopped' }).phase, 'idle')
console.log('Octop panel OK · in-app UI, account isolation, schedules, credential filtering and desktop relay')
