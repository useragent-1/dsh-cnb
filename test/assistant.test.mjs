import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setImmediate } from 'node:timers/promises'
import { apply } from '../lib/index.js'
import { createAssistant, workspaceYaml } from '../lib/assistant.js'

const oldHome = process.env.DSH_HOME
const home = process.env.DSH_HOME = mkdtempSync(join(tmpdir(), 'dsh-assist-'))
const originalFetch = globalThis.fetch
try {
  let owner = 'acc-1234abcd'
  const credentials = { async readRecord() { return { kind: 'grant', payload: { token: 'test', accountId: owner } } } }
  let repo, file, sn, prompt, heartbeat = true
  let starts = 0, creates = 0, tasks = 0, pings = 0
  globalThis.fetch = async (url, init) => {
    const parsed = new URL(url)
    const path = parsed.pathname
    const body = init?.body && JSON.parse(init.body)
    if (parsed.hostname === 'demo-8796.cnb.run') {
      pings++
      return new Response(heartbeat ? 'dsh-assistant:synced' : '<html>')
    }
    if (path === '/user/groups') return Response.json([{ path: 'team' }, { path: 'second' }])
    if (path === '/team/-/repos') {
      creates++
      assert.match(body.name, /^dsh-assistant-[a-f0-9]{8}$/)
      assert.equal(body.visibility, 'private')
      repo = 'team/' + body.name
      return Response.json({})
    }
    if (path === '/' + repo + '/-/build/start') {
      const script = body.config.replace(/^ {12}/gm, '')
      file = script.split("<<'DSH_SCAFFOLD_EOF'\n")[1].split('\nDSH_SCAFFOLD_EOF')[0]
      return Response.json({ sn: 'configure' })
    }
    if (path.endsWith('/git/contents/.cnb.yml')) return Response.json({ content: file })
    if (path === '/workspace/list') return Response.json({ list: sn ? [
      { slug: repo, branch: 'main', sn, status: 'running', business_id: 'demo' },
    ] : [] })
    if (path === '/' + repo + '/-/workspace/start') {
      assert.equal(body.branch, 'main')
      sn = 'env-' + ++starts
      return Response.json({ sn })
    }
    if (path.includes('/workspace/detail/')) return Response.json({ webide: 'https://cnb.cool/ide' })
    if (path === '/workspace/stop') {
      assert.equal(body.sn, sn)
      sn = null
      return Response.json({})
    }
    if (path === '/' + repo + '/-/npc/start') {
      assert.equal(body.npc, '@npc/WorkBuddyCode(deepseek-v4.1-flash)')
      assert.equal(body.branch, 'main')
      prompt = body.userPrompt
      return Response.json({ sn: 'npc-' + ++tasks })
    }
    if (path.includes('/build/status/')) return Response.json({ status: 'success' })
    if (path.includes('/build/logs/stage/')) return Response.json({ content: [] })
    if (path.endsWith('/build/stop/npc-2')) return Response.json({})
    throw new Error('Unexpected request: ' + path)
  }
  const api = apply({
    effect(fn) { fn(); return () => {} },
    get(key) { if (key === 'credentials') return credentials },
    inject() {},
  }, {})
  const op = (name, body = {}) => api.runOperation('assistant.' + name, { owner, org: 'team', ...body })
  const initial = await api.runOperation('assistant.state', {})
  assert.equal(initial.org, null)
  assert.equal(initial.defaults.model, 'deepseek-v4.1-flash')
  assert.ok(initial.models.some(item => item.id === initial.defaults.model))
  const settings = { ...initial.defaults, cpus: 4, hours: 6, octop: false }
  async function wait(org = 'team') {
    for (let i = 0; i < 100; i++) {
      await setImmediate()
      const { space } = await op('state', { org })
      if (!space.busy) return space
    }
    assert.fail('assistant still busy')
  }
  await assert.rejects(op('configure', { ...settings, org: '../bad' }))
  await assert.rejects(op('configure', { ...settings, cpus: 65 }))
  await assert.rejects(op('configure', { ...settings, hours: 19 }))
  await assert.rejects(op('configure', { ...settings, model: 'unknown' }))
  await op('configure', { ...settings, org: 'unavailable' })
  assert.match((await wait('unavailable')).error, /无权/)
  assert.equal(creates, 0)
  assert.equal((await op('configure', settings)).space.busy, true)
  const created = await wait()
  assert.equal(created.error, null)
  assert.equal(created.status, 'starting')
  assert.equal(file, workspaceYaml(settings).trim())
  assert.match(file, /runner:\s+cpus: 4/)
  assert.match(file, /keepAliveTimeout: 6h/)
  assert.equal((await op('check')).space.sync, 'synced')
  heartbeat = false
  assert.match((await op('check')).space.heartbeatError, /心跳/)
  heartbeat = true
  assert.equal((await op('state', { org: 'second' })).space, null)
  const sent = (await op('send', { text: '第一个问题' })).space.threads[0]
  assert.ok(sent.turns[0].log.endsWith('/npc-1'))
  await assert.rejects(op('send', { text: '重复' }))
  await assert.rejects(op('stop'))
  await assert.rejects(op('configure', settings))
  assert.equal((await op('progress')).space.threads[0].turns[0].status, 'succeeded')
  const next = (await op('send', { text: '继续', thread: sent.id })).space.threads[0]
  assert.match(prompt, /第一个问题/)
  assert.equal(next.turns.length, 2)
  await assert.rejects(op('cancel', { taskId: sent.turns[0].taskId }))
  assert.equal((await op('cancel', { taskId: next.turns[1].taskId })).space.threads[0].turns[1].status, 'canceled')
  await assert.rejects(op('configure', { ...settings, vpn: true, vpnCountry: 'SG;bad' }))
  await op('configure', { ...settings, vpn: true, vpnCountry: 'sg' })
  const proxied = await wait()
  assert.equal(proxied.vpnCountry, 'SG')
  assert.equal(proxied.pendingSn, sn)
  assert.match(file, /-relay-country SG/)
  assert.equal(starts, 1)
  const count = pings
  await op('configure', { ...settings, cpus: 8, keepAlive: false })
  assert.equal((await wait()).pendingSn, sn)
  assert.doesNotMatch(file, /OpenRung|HTTPS_PROXY/)
  assert.equal((await op('check')).space.cpus, 8)
  assert.equal(pings, count)
  assert.equal(starts, 1)
  assert.equal(creates, 1)
  assert.equal((await op('stop')).space.enabled, false)
  assert.equal((await op('check')).space.status, 'stopped')
  owner = 'acc-55555555'
  assert.equal((await op('state')).space, null)
  await assert.rejects(op('configure', { ...settings, owner: initial.owner }))
  owner = initial.owner
  await op('configure', settings)
  assert.equal((await wait()).status, 'starting')
  assert.equal(starts, 2)
  const host = {
    home, owner: async () => owner, context: async () => ({ owner, api: { workspaces: async () => ({ items: [] }) } }),
    open: async () => ({ sn: 'env-' + ++starts }),
  }
  const restarted = createAssistant(host)
  assert.ok(restarted.protectedRepos().includes(repo))
  assert.equal((await restarted.operations['assistant.state']()).space.threads[0].id, sent.id)
  await restarted.patrol()
  await setImmediate()
  await restarted.patrol()
  await setImmediate()
  assert.equal(starts, 3)
  await op('stop')
  await createAssistant(host).patrol()
  await setImmediate()
  assert.equal(starts, 3)
  file = 'manually edited'
  await op('configure', { ...settings, cpus: 5 })
  assert.match((await wait()).error, /手动修改/)
  assert.equal(file, 'manually edited')
  console.log('assistant OK · organization, workspace, NPC, persistence, restart and stop')
} finally {
  globalThis.fetch = originalFetch
  if (oldHome === undefined) delete process.env.DSH_HOME
  else process.env.DSH_HOME = oldHome
  rmSync(home, { recursive: true, force: true })
}
