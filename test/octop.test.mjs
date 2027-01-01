import assert from 'node:assert/strict'
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setImmediate } from 'node:timers/promises'
import { createAssistant } from '../lib/assistant.js'
import { digest } from '../lib/octop.js'

const home = mkdtempSync(join(tmpdir(), 'octop-dsh-'))
const originalFetch = globalThis.fetch
try {
  let owner = 'acc-aabbccdd'
  let yaml, job, reply, record, builds = 0
  const turns = []
  let numThreads = 0, history
  const api = {
    myGroups: async () => [{ path: 'team' }],
    createRepo: async () => {},
    fileAt: async () => ({ text: yaml }),
    workspaces: async ({ slug }) => ({ items: [{ slug, status: 'running', branch: 'main', business_id: 'demo', sn: 'one' }] }),
    workspaceDetail: async () => ({}),
  }
  const host = {
    home, web: 'https://cnb.cool', owner: async () => owner, context: async () => ({ owner, api }),
    write: async ({ files }) => {
      yaml = files[0].content
      return { sn: 'config', status: 'success' }
    },
    dispatch: async (input, client, account) => {
      assert.equal(account, owner)
      assert.equal(client, api)
      assert.equal(input.npcRole, 'hy4')
      assert.equal(input.prompt, 'question')
      builds++
      record = { ...input, id: 'npc-1', owner, status: 'queued' }
      return record
    },
    tasks: { get: () => record, update: (_, next) => next },
    progress: async () => ({ ...record, status: 'succeeded', result: { reply: 'answer' } }),
  }
  const assistant = createAssistant(host)
  const op = (name, args = {}) => assistant.operations['assistant.' + name]({ owner, org: 'team', ...args })
  const { defaults } = await op('state')
  await op('configure', { ...defaults, keepAlive: false })
  await setImmediate()
  const initial = await op('state')
  assert.equal(initial.space.busy, false)
  assert.equal(initial.space.octop, true)
  const root = join(home, 'dsh-cnb/assistant')
  const path = join(root, readdirSync(root).find(f => f.endsWith('.octop-key')))
  const key = readFileSync(path, 'utf8')
  assert.equal(statSync(path).mode & 0o777, 0o600)
  assert.ok(yaml.includes(digest(key)))
  assert.ok(yaml.includes('market-cnb-ai') && yaml.includes('dsh-cnb-octop'))
  assert.ok(!yaml.includes(key) && !JSON.stringify(initial).includes(key))
  globalThis.fetch = async (url, options) => {
    const target = new URL(url)
    if (target.origin === 'https://demo-8088.cnb.run') {
      if (target.pathname === '/api/auth/login') return Response.json({ access_token: 'local' })
      if (target.pathname === '/api/agents') return Response.json([{ owner_username: 'dsh', user_id: 2, agent_id: 'don' }])
      if (target.pathname === '/api/agents/don/threads') {
        assert.equal(target.searchParams.get('as_user'), '2')
        assert.equal(target.searchParams.get('rebind'), 'false')
        assert.equal(options.method, 'POST')
        return Response.json({ thread_id: ++numThreads === 1 ? 'octop-thread' : 'octop-thread-' + numThreads })
      }
      if (target.pathname.endsWith('/history')) {
        assert.equal(target.searchParams.get('as_user'), '2')
        return Response.json({ thread_id: target.pathname.split('/').at(-2), messages: [],
          last_turn: { id: 'old', status: 'done' }, turn_active: false, ...history })
      }
      assert.equal(target.pathname, '/api/agents/don/workspace/download')
      return new Response(target.searchParams.get('path') === 'uploads/a.txt' ? '附件正文' : Uint8Array.of(137,80,78,71))
    }
    if (url.endsWith('/credentials')) return Response.json({ username: 'admin', password: 'local' })
    assert.equal(new URL(url).origin, 'https://demo-8797.cnb.run')
    assert.equal(options.headers.authorization, 'Bearer ' + key)
    assert.equal(options.redirect, 'error')
    const body = JSON.parse(options.body)
    if (url.endsWith('/poll')) {
      if (body.reply) { reply = body.reply; job = null }
      return Response.json({ phase: 'ready', job })
    }
    if (url.endsWith('/turn')) {
      turns.push(body)
      return Response.json({ status: 'running' })
    }
    if (url.endsWith('/cancel')) return Response.json({ status: 'canceled' })
    return Response.json({ status: 'succeeded', remote: 'octop-thread', reply: 'OK' })
  }
  await assistant.pollOctop()
  assert.equal((await op('state')).space.octopUrl, 'https://demo-8088.cnb.run/')
  await assert.rejects(op('model', { model: 'bad' }))
  await op('model', { model: 'hy4' })
  await assert.rejects(op('send', { text: 'hi', channel: 'cloud', model: 'bad' }))
  await assert.rejects(op('runtime', { channel: 'other', cloudModel: 'step-5' }))
  await assert.rejects(op('runtime', { channel: 'cloud', cloudModel: 'bad' }))
  await op('runtime', { channel: 'cloud', cloudModel: 'step-5' })
  const saved = (await createAssistant(host).operations['assistant.state']({ owner, org: 'team' })).space
  assert.equal(saved.channel, 'cloud')
  assert.equal(saved.cloudModel, 'step-5')
  await op('send', { text: 'hi' })
  assert.equal(turns[0].model, 'cnb-cloud/step-5')
  assert.equal(builds, 0)
  const thread = (await op('progress')).space.threads[0]
  assert.ok(thread.turns[0].finishedAt)
  await op('runtime', { channel: 'npc', cloudModel: 'step-5' })
  const state = await op('send', { thread: thread.id, text: 'next' })
  assert.equal(turns[1].remote, 'octop-thread')
  assert.equal(turns[1].model, 'cnb-npc/cnb-npc')
  job = { id: '1'.repeat(32), prompt: 'question' }
  await Promise.all([assistant.pollOctop(), assistant.pollOctop()])
  assert.equal(builds, 1)
  const restarted = createAssistant(host)
  await restarted.pollOctop()
  assert.equal(builds, 1)
  assert.equal(reply, 'answer')
  assert.equal((await op('cancel', { taskId: state.space.threads[0].turns[1].taskId })).space.threads[0].turns[1].status, 'canceled')
  await assert.rejects(op('send', { files: Array(7).fill('many') }), /6 个/)
  await assert.rejects(op('send', { files: ['../private'] }), /文件路径无效/)
  const files = ['uploads/a.txt', 'uploads/photo.png']
  const attached = await op('send', { files, channel: 'cloud' })
  assert.notEqual(turns.at(-1).remote, turns[0].remote)
  assert.deepEqual(attached.space.threads[0].turns[0].files, files)
  assert.ok(attached.space.threads[0].turns[0].attachmentOnly)
  assert.match(turns.at(-1).text, /附件正文/)
  assert.match(turns.at(-1).text, /uploads\/photo.png/)
  assert.doesNotMatch(turns.at(-1).text, /�PNG/)
  await op('progress')
  // Octop requests a separate title through the default NPC provider,
  // even when the first turn was handled by the local gateway.
  job = { id: '3'.repeat(32), prompt: ['模型', JSON.stringify(['system', '你为聊天会话撰写简短标题。', null]),
    '对话记录：', JSON.stringify(['user', '请为下面这条首次消息写一个会话标题。\n\n---\n网关检查\n---', null])].join('\n') }
  await assistant.pollOctop()
  assert.equal(reply, '网关检查')
  assert.equal(builds, 1)

  const normal = globalThis.fetch
  const clock = Date.now
  let delay = 0
  let mode = 'lost'
  let ackId
  try {
    Date.now = () => clock() + delay
    globalThis.fetch = async (url, options) => {
      if (mode === 'lost' && url.endsWith('/turn')) {
        assert.equal(ackId, undefined)
        ackId = JSON.parse(options.body).id
        throw new TypeError('network')
      }
      if (url.endsWith('/progress')) {
        if (mode === 'lost') assert.equal(JSON.parse(options.body).id, ackId)
        if (mode === 'offline') throw new TypeError('network')
        if (mode === 'waiting') return Response.json({ status: 'running', stage: 'Octop' })
      }
      return normal(url, options)
    }
    const sendCloud = async () => (await op('send', { text: 'ping', channel: 'cloud' })).space.threads[0].turns[0]
    const current = async () => (await op('progress')).space.threads[0].turns[0]
    const recovered = await sendCloud()
    assert.equal(recovered.taskId, ackId)
    assert.equal(recovered.reply, 'OK')
    assert.ok(recovered.finishedAt)
    mode = 'offline'
    await sendCloud()
    await assert.rejects(current(), /连接 Octop/)
    mode = 'normal'
    assert.equal((await current()).status, 'succeeded')
    mode = 'offline'
    await sendCloud()
    await assert.rejects(current(), /连接 Octop/)
    delay = 91000
    assert.match((await current()).error, /90 秒/)
    mode = 'waiting'
    await sendCloud()
    delay = 181000
    const stalled = await current()
    assert.equal(stalled.status, 'failed')
    assert.match(stalled.error, /3 分钟/)
    assert.ok(stalled.finishedAt)
    await sendCloud()
    history = { messages: [{ role: 'user', content: 'ping' }], turn_active: true, last_turn: { id: 'new' } }
    delay += 181000
    assert.equal((await current()).status, 'running')
    assert.equal((await current()).status, 'running')
    history.turn_active = false
    history.last_turn.status = 'done'
    history.messages.push({ role: 'assistant', content: [{ type: 'thinking', text: 'private' }, { type: 'text', text: 'pong' }] })
    delay += 13000
    assert.equal((await current()).reply, 'pong')
    await sendCloud()
    history.messages[0].content = 'another question'
    delay += 181000
    assert.equal((await current()).status, 'failed')
    await sendCloud()
    history.messages[0].content = 'ping'
    history.hitl_pending = true
    delay += 13000
    assert.match((await current()).error, /等待操作确认/)
    assert.equal(builds, 1)
  } finally {
    Date.now = clock
    globalThis.fetch = normal
  }
  owner = 'acc-bbccddee'
  job = { id: '2'.repeat(32), prompt: 'question' }
  await assistant.pollOctop()
  assert.equal(builds, 1)
  console.log('Octop OK · gateway, NPC, routing, history, restart, isolation')
} finally {
  globalThis.fetch = originalFetch
  rmSync(home, { recursive: true, force: true })
}
