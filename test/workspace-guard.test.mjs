import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { apply } from '../lib/index.js'
import { createWorkspaceGuard } from '../lib/workspace-guard.js'
import { RESTART_COOLDOWN_MS } from '../lib/immortal.js'

// A stopped instance can linger in the list after startup, or disappear entirely.
{
  let at = 0
  let starts = 0
  let page = { items: [{ status: 'running', branch: 'release' }] }
  const check = createWorkspaceGuard({
    now: () => at,
    list: async () => page,
    open: async ({ branch }) => {
      assert.equal(branch, 'release')
      starts++
      return { sn: 'new' }
    },
  })
  const run = () => check('org/project', async () => true, (row) => row)
  assert.equal((await run()).status, 'running')
  page = { items: [{ status: 'starting' }, { status: 'closed' }] }
  assert.equal((await run()).status, 'starting')
  page = { items: [], hasMore: true }
  await assert.rejects(run(), /不完整/)
  assert.equal(starts, 0)
  page = { items: [] }
  await Promise.all([run(), run()])
  assert.equal(starts, 1)
  assert.equal((await run()).status, 'waiting')
  at += RESTART_COOLDOWN_MS
  await run()
  assert.equal(starts, 2)
}

// The first page can contain only old, closed instances.
{
  const old = Array.from({ length: 100 }, (_, i) => ({ sn: String(i), status: 'closed' }))
  let last = { sn: 'active', status: 'running' }
  let starts = 0
  const check = createWorkspaceGuard({
    list: async (_, page) => ({ items: page === 1 ? old : [last], total: 101 }),
    open: async () => { starts++; return { sn: 'new' } },
  })
  const run = () => check('org/project', async () => true, (row) => row)
  assert.equal((await run()).sn, 'active')
  last = old[0]
  await assert.rejects(run(), /分页重复/)
  assert.equal(starts, 0)
  last = { sn: 'active', status: 'closed' }
  assert.equal((await run()).sn, 'new')
  assert.equal(starts, 1)
}

const originalFetch = globalThis.fetch
const originalInterval = globalThis.setInterval
const originalTimeout = globalThis.setTimeout
const previewChecks = []
const dir = mkdtempSync(join(tmpdir(), 'cnb-guard-'))
const gateway = 'org/gw'
const project = 'org/project'
const other = 'org/not-selected'
const starts = []
const logs = []
const writes = []
let tick
let failWrite = true
let malformed = false
const rows = [gateway, project, other].map((slug) => ({
  slug, status: 'running', sn: 'old-' + slug.split('/')[1], branch: 'release',
  create_time: new Date(Date.now() - 18 * 3600000).toISOString(), business_id: 'old',
}))
let accountId = 'acc-12345678'
const values = new Map([
  ['DSH_CNB_GATEWAY_WATCH', JSON.stringify([other])],
  ['DSH_CNB_GATEWAY_WATCH_acc_12345678', JSON.stringify([project])],
])
const credentials = {
  async readRecord(key) { if (key === 'dsh-cnb/cnb-token') return { kind: 'grant', payload: { token: 'offline', accountId } } },
  async resolve(ref) { return { value: values.get(ref) } },
  async set(ref, value) { values.set(ref, value) },
}
const editor = {
  entries: () => [{ options: { id: 'llm-pi-ai' } }, { options: { id: 'agent-default-model' } }],
  async edit(entry, fn) {
    if (failWrite) throw new Error('offline editor')
    writes.push(fn({}))
  },
}
const effects = []
const ctx = {
  get(name) { return { credentials, profileContext: { dir }, configEditor: editor }[name] },
  effect(fn) { effects.push(fn()) },
  inject() {},
}
writeFileSync(join(dir, 'cordis.patch.yml'), [
  '- id: llm-pi-ai',
  '  config:',
  '    providers:',
  '      my-route:',
  '        displayName: "CNB 云网关 (org/gw)"',
  '        apiKeyEnv: DSH_CLOUD_GW_KEY',
  '        baseURL: https://old-8794.cnb.run/v1',
].join('\n'))
const flush = () => new Promise((resolve) => setImmediate(resolve))
try {
  globalThis.setTimeout = (fn, ms, ...args) => {
    if (ms !== 5000) return originalTimeout(fn, ms, ...args)
    previewChecks.push(fn)
    return { unref() {} }
  }
  globalThis.setInterval = (fn, ms, ...args) => {
    if (ms === 300000) tick = fn
    return originalInterval(fn, ms, ...args)
  }
  globalThis.fetch = async (url, init) => {
    const { pathname, searchParams } = new URL(url)
    if (pathname === '/workspace/list') {
      if (malformed) return Response.json({})
      const slug = searchParams.get('slug')
      return Response.json({ list: rows.filter((row) => !slug || row.slug === slug) })
    }
    if (pathname.endsWith('/-/workspace/start')) {
      const slug = pathname.slice(1).split('/-/')[0]
      starts.push(slug)
      assert.equal(JSON.parse(init.body).branch, 'release')
      const sn = 'new-' + slug.split('/')[1]
      rows.push({ slug, sn, status: 'running', business_id: slug === project ? null : sn })
      return Response.json({ sn })
    }
    if (pathname.includes('/workspace/detail/')) return Response.json({})
    if (pathname.includes('/build/logs/stage/')) {
      const sn = pathname.split('/stage/')[1].split('/')[0]
      logs.push(sn)
      return Response.json({ content: [
        'DSH_GW_URL=https://' + sn + '-8794.cnb.run/v1',
        'DSH_GW_KEY=offline-test-key', 'DSH_GW_MODELS=deepseek-v4.1-flash', 'DSH_GW_READY=1',
      ] })
    }
    throw new Error('unexpected request ' + pathname)
  }
  const api = apply(ctx, {})
  await flush()
  assert.equal(typeof tick, 'function')
  assert.deepEqual(starts, [], 'never stop or replace a running workspace, even at 18 hours')
  assert.deepEqual(logs, ['old-gw'])
  for (const row of rows) row.status = 'closed'
  malformed = true
  tick()
  await flush()
  assert.deepEqual(starts, [], 'a failed list is not an empty list')
  malformed = false
  tick()
  tick()
  await flush()
  assert.deepEqual(starts.sort(), [gateway, project].sort())
  assert.equal(logs.at(-1), 'new-gw')
  let status = await api.runOperation('keepalive.status', {})
  assert.match(status.lastError, /offline editor/)
  assert.equal(status.watched[0].url, null)
  // CNB returns the sn before it assigns the new preview domain.
  const fresh = rows.find((row) => row.sn === 'new-project')
  fresh.business_id = 'new-project'
  for (const check of previewChecks.splice(0)) check()
  await flush()
  status = await api.runOperation('keepalive.status', {})
  assert.equal(status.watched[0].status, 'running')
  assert.equal(status.watched[0].url, 'https://new-project-3080.cnb.run')
  failWrite = false
  tick()
  await flush()
  assert.equal(writes[0].providers['my-route'].baseURL, 'https://new-gw-8794.cnb.run/v1')
  assert.equal(writes[1].provider, 'my-route')
  status = await api.runOperation('keepalive.status', {})
  assert.equal(status.lastError, null)
  assert.equal(status.recovery.actual, 'https://new-gw-8794.cnb.run/v1')
  assert.equal(starts.length, 2)
  accountId = 'acc-87654321'
  assert.deepEqual((await api.runOperation('keepalive.status', {})).selected, [])
  await api.runOperation('cloud.watchSet', { list: [project] })
  await flush()
  assert.deepEqual((await api.runOperation('keepalive.status', {})).selected, [project])
  await api.runOperation('cloud.watchSet', { list: [] })
  await flush()
  assert.deepEqual((await api.runOperation('keepalive.status', {})).selected, [])
  accountId = 'acc-12345678'
  assert.deepEqual((await api.runOperation('keepalive.status', {})).selected, [project])
  await api.runOperation('cloud.syncNow', { repo: other })
  assert.equal(starts.length, 2, 'manual inspection cannot start unselected projects')
} finally {
  for (const dispose of effects) if (typeof dispose === 'function') dispose()
  globalThis.fetch = originalFetch
  globalThis.setInterval = originalInterval
  globalThis.setTimeout = originalTimeout
}
console.log('workspace-guard OK')
