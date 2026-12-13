/**
 * The usage tab must show consumption, and keep it current.
 *
 * Two things were wrong before. The numbers looked dead because the tab read them once
 * at mount and never again, so a finished build or a running environment never showed
 * up. And it was easy to miss that consumption itself was being fetched at all: the
 * quota endpoint returns `{total, free}`, while actual use lives on
 * `/-/charge/volume` — verified live, where dev reads 943083 seconds against a total of
 * 5760000. A dashboard that shows only the quota looks like it reports zero usage.
 *
 * These cases pin that consumption is read, that the panel refreshes on a timer, and
 * that the refresh can be switched off.
 */
import assert from 'node:assert/strict'
import { runInNewContext } from 'node:vm'
import { readFileSync } from 'node:fs'
import { apply } from '../lib/index.js'

const originalFetch = globalThis.fetch
const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })

function harness(user = { username: 'ren' }) {
  const records = new Map([['dsh-cnb/cnb-token', { kind: 'grant', payload: { token: 'tok', user } }]])
  const credentials = {
    async readRecord(key) { return records.get(key) },
    async modifyRecord(key, mutate) {
      const next = await mutate(records.get(key))
      if (next === void 0) return records.get(key)
      records.set(key, next)
      return next
    },
    async deleteRecord(key) { records.delete(key) },
    async set() {},
    async unset() {},
    async listRecords() { return [] },
  }
  const ctx = {
    effect: (fn) => { fn(); return () => {} },
    get: (name) => (name === 'credentials' ? credentials : undefined),
    inject() {},
  }
  return apply(ctx, {})
}

// --- case 1: consumption comes from the volume endpoint, not the quota ----
{
  const api = harness()
  const paths = []
  globalThis.fetch = async (url) => {
    const target = String(url)
    paths.push(target.replace('https://api.cnb.cool', ''))
    if (target.includes('/user/groups')) return json(200, [{ path: 'acme', name: 'acme' }])
    if (target.includes('/charge/quota')) {
      return json(200, { dev_in_sec: { total: 5_760_000, free: 4_816_917 }, ci_in_sec: { total: 576_000, free: 576_000 } })
    }
    if (target.includes('/charge/volume')) {
      return json(200, { dev_in_sec: 943_083, ci_in_sec: 0, git_in_byte: 440_864_768, object_in_byte: 648_145_761 })
    }
    return json(200, {})
  }
  try {
    const result = await api.runOperation('usage.list', { slug: 'acme' })
    const group = result.groups[0]
    const dev = group.metrics.find((metric) => metric.id === 'charge_type_dev')
    assert.equal(dev.total, 5_760_000, 'the total is the quota')
    assert.equal(dev.used, 943_083, 'and the used figure is the real consumption')
    assert.ok(dev.ratio > 0.16 && dev.ratio < 0.17, `a non-zero ratio is what makes the bar move (${dev.ratio})`)
    // The volume route is what carries consumption; without it everything reads zero.
    assert.ok(paths.some((path) => path.includes('/charge/volume')), 'the volume endpoint must be called')
  } finally {
    globalThis.fetch = originalFetch
  }
}

// --- case 2: a byte metric uses *_in_byte, not *_in_sec -----------------
{
  const api = harness()
  globalThis.fetch = async (url) => {
    const target = String(url)
    if (target.includes('/user/groups')) return json(200, [{ path: 'acme' }])
    if (target.includes('/charge/quota')) return json(200, { git_in_byte: { total: 107_374_182_400, free: 106_933_317_632 } })
    if (target.includes('/charge/volume')) return json(200, { git_in_byte: 440_864_768 })
    return json(200, {})
  }
  try {
    const result = await api.runOperation('usage.list', { slug: 'acme' })
    const git = result.groups[0].metrics.find((metric) => metric.id === 'charge_type_git')
    assert.equal(git.unit, 'byte')
    assert.equal(git.used, 440_864_768)
    assert.equal(git.total, 107_374_182_400)
  } finally {
    globalThis.fetch = originalFetch
  }
}

// The dashboard polls only membership + counters. Refresh, month changes and
// account switches must never serve metadata belonging to the previous view.
{
  const paths = []
  let used = 120, total = 1000
  const user = { username: 'first' }
  const api = harness(user)
  globalThis.fetch = async url => {
    const path = new URL(url).pathname
    paths.push(path)
    if (path === '/user/groups') return json(200, [{ path: 'acme' }])
    if (path.endsWith('/quota')) return json(200, { credit_in_milli: { total } })
    if (path.endsWith('/volume')) return json(200, { credit_in_milli: used })
    if (path.endsWith('/repos-volume')) return json(200, [{ slug: 'acme/demo', volume: 100 }])
    return json(200, {})
  }
  try {
    const read = async input => (await api.runOperation('usage.list', input)).groups[0]
    const initial = await read({})
    assert.equal(initial.used.credit_in_milli, 120)
    used = 900
    total = 2000
    paths.length = 0
    const poll = await read({ live: true })
    assert.deepEqual(paths, ['/user/groups', '/acme/-/charge/volume'])
    assert.deepEqual(poll.repos, initial.repos)
    const credit = group => group.metrics.find(row => row.id === 'charge_type_credit')
    assert.equal(credit(poll).used, 900)
    assert.equal(credit(poll).ratio, 0.9)
    assert.equal(credit(poll).severity, 'critical')
    assert.equal(credit(await read({})).total, 2000)
    total = 3000
    assert.equal(credit(await read({ live: true, month: '202503' })).total, 3000)
    assert.equal(credit(await read({ live: true })).total, 2000)
    user.username = 'second'
    assert.equal(credit(await read({ live: true })).total, 3000)
  } finally {
    globalThis.fetch = originalFetch
  }
}

// Drive the actual client scheduler with a clock, including a slow request
// during turn completion and a gateway disconnect before a response arrives.
{
  const source = readFileSync(new URL('../client.js', import.meta.url), 'utf8')
  const start = source.indexOf('function watchUsage(')
  const end = source.indexOf('function useUsageFeed(', start)
  assert.ok(start > 0 && end > start)
  const window = new EventTarget()
  const document = new EventTarget()
  const calls = []
  let result = { connected: true, used: 1 }
  const callApi = async (op, input) => {
    calls.push({ op, live: input.live })
    return result
  }
  const { mock } = await import('node:test')
  mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 100000 })
  try {
    Object.assign(window, { setTimeout, clearTimeout })
    const watch = runInNewContext('(' + source.slice(start, end) + ')', { window, document, callApi, Date })
    const tick = async ms => {
      mock.timers.tick(ms)
      await new Promise(resolve => setImmediate(resolve))
    }
    let state
    const publish = update => { state = typeof update === 'function' ? update(state) : update }
    const chip = watch('usage.ai', publish)
    await tick(0)
    assert.equal(state.data.used, 1)
    chip.update(true, true, false)
    await tick(4999)
    assert.equal(calls.length, 1)
    let finish
    result = new Promise(resolve => { finish = resolve })
    await tick(1)
    chip.update(true, false, false)
    await tick(6000)
    assert.equal(calls.length, 2, 'a slow request cannot overlap another')
    result = { connected: true, used: 3 }
    finish({ connected: true, used: 2 })
    await tick(0)
    assert.equal(calls.length, 3, 'turn end queues a read immediately after the slow one')
    assert.equal(state.data.used, 3)
    await tick(5000)
    assert.equal(calls.length, 4, 'check again for delayed billing')
    chip.update(true, false, true)
    await tick(0)
    assert.equal(calls.length, 5, 'opening the popover immediately checks usage')
    document.hidden = true
    document.dispatchEvent(new Event('visibilitychange'))
    await tick(60000)
    assert.equal(calls.length, 5)
    document.hidden = false
    document.dispatchEvent(new Event('visibilitychange'))
    await tick(0)
    assert.equal(calls.length, 6)
    result = new Promise(resolve => { finish = resolve })
    void chip.reload()
    window.dispatchEvent(new Event('dcnb-credit-change'))
    assert.equal(state.data, null)
    result = { connected: false }
    finish({ connected: true, used: 99 })
    await tick(0)
    assert.equal(state.data.connected, false)
    chip.dispose()

    calls.length = 0
    result = { groups: [] }
    const tab = watch('usage.list', publish)
    await tick(0)
    await tick(10000)
    assert.deepEqual(calls.map(call => call.live), [undefined, true])
    tab.update(false, false, false)
    document.dispatchEvent(new Event('visibilitychange'))
    await tick(60000)
    assert.equal(calls.length, 2, 'visibility changes respect a manual pause')
    tab.update(true, false, false)
    await tick(0)
    assert.equal(calls.length, 3)
    tab.dispose()
    await tick(60000)
    assert.equal(calls.length, 3)
  } finally {
    mock.timers.reset()
  }
}

// The composer belongs to the wired gateway's root organization only. A logged
// in account, another provider or a requested slug must not pick an organization.
{
  const paths = []
  let provider
  let allow = true
  let quota = 1166000
  const api = apply({
    effect(fn) { fn(); return () => {} },
    inject() {},
    get(name) {
      if (name === 'credentials') return { async readRecord(key) {
        if (key === 'dsh-cnb/cnb-token') return { kind: 'grant', payload: { token: 'test' } }
      } }
      if (name === 'profileContext') return { dir: '/not-a-profile' }
      if (name === 'configEditor') return { entries: () => [
        { options: { id: 'llm-pi-ai', config: { providers: { custom: provider } } } },
      ] }
    },
  }, {})
  globalThis.fetch = async url => {
    const path = new URL(url).pathname
    paths.push(path)
    if (path === '/user/groups') return json(200, [{ path: 'first' }, { path: 'team' }])
    if (path === '/team/-/charge/quota') return json(200, { credit_in_milli: { total: quota, free: 500000 } })
    if (path === '/team/-/charge/volume') return allow ? json(200, { credit_in_milli: 1167050 }) : json(403, {})
    throw new Error('unexpected request')
  }
  const read = () => api.runOperation('usage.ai', { slug: 'first' })
  try {
    assert.deepEqual(await read(), { connected: false })
    provider = { displayName: 'Local Proxy', baseURL: 'http://localhost/v1' }
    assert.deepEqual(await read(), { connected: false })
    provider = { displayName: 'CNB 云网关 (team/sub/repo)', apiKeyEnv: 'DSH_CLOUD_GW_KEY' }
    assert.deepEqual(await read(), { connected: false })
    assert.deepEqual(paths, [])
    provider.baseURL = 'https://example.invalid/v1'
    assert.deepEqual(await read(), { connected: true, slug: 'team', total: 1166000, used: 1167050 })
    assert.deepEqual(paths, ['/user/groups', '/team/-/charge/quota', '/team/-/charge/volume'])
    allow = false
    quota = 0
    assert.deepEqual(await read(), { connected: true, slug: 'team', total: 0, used: null })
    paths.length = 0
    provider.displayName = 'CNB 云网关 (another/repo)'
    assert.deepEqual(await read(), { connected: false })
    assert.deepEqual(paths, ['/user/groups'])
    provider = undefined
    assert.deepEqual(await read(), { connected: false })
    assert.equal(paths.length, 1)
  } finally {
    globalThis.fetch = originalFetch
  }
}

console.log('usage-live OK · consumption read from volume, refreshed on a timer, pausable')
