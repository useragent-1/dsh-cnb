import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setImmediate } from 'node:timers/promises'
import { apply } from '../lib/index.js'
import { marketMemory, classifyFailure } from '../lib/market-memory.js'
import { checkPreview } from '../lib/market-preview.js'

const home = mkdtempSync(join(tmpdir(), 'dsh-memory-'))
const oldHome = process.env.DSH_HOME
const orig = globalThis.fetch
process.env.DSH_HOME = home
try {
  const dir = join(home, 'dsh-cnb')
  const repo = 'private/hidden'
  const code = '179DKU'
  let owner = 'acc-1234abcd'
  const other = 'acc-12345678'
  const filename = join(dir, 'market-memory', owner + '.json')
  const memory = marketMemory(home, owner)
  const credentials = { async readRecord() { return { kind: 'grant', payload: { token: 'test', accountId: owner } } } }
  const open = () => apply({ effect(fn) { fn(); return () => {} }, get(key) { if (key === 'credentials') return credentials }, inject() {} }, {})
  let sn = 'attempt1'
  let logs = ['MARKET_REPAIR=retry-pull:app', 'MARKET_REPAIR=retry-pull:app', 'MARKET_BLOCK=network:app', 'MARKET_ERROR=super-secret']
  globalThis.fetch = async (url, init) => {
    assert.equal(init?.method ?? 'GET', 'GET')
    const path = new URL(url).pathname
    const data = path === '/workspace/list' ? { list: [{ slug: repo, sn, business_id: 'mock', status: 'running' }] }
      : path.includes('/-/build/logs/stage/') ? { content: logs } : {}
    return Response.json(data)
  }
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'deployments.json'), JSON.stringify({ items: [{ repo, code, sn, memoryOwner: owner }] }))
  let api = open()
  const op = (name, input) => api.runOperation('market.' + name, input)
  const refresh = async () => {
    const { job } = await op('refresh', { repo, waitMs: 1000 })
    for (let n = 0; n < 80; n++) {
      await setImmediate()
      const view = await op('job', { id: job })
      if (view.state === 'running') continue
      assert.equal(view.state, 'done', view.error)
      return view.result
    }
    assert.fail('refresh never finished')
  }

  assert.equal((await refresh()).cause, 'retry-pull')
  await refresh()
  assert.equal((await op('memory', { code })).count, 1)
  assert.equal(memory.list().stats[0].total, 1)
  assert.deepEqual(memory.policy(code), {})
  sn = 'attempt2'
  await refresh()
  assert.deepEqual(memory.policy(code), { 'retry-pull': true })
  assert.deepEqual(memory.policy('OTHER'), {})
  assert.equal(statSync(filename).mode & 0o777, 0o600)
  assert.doesNotMatch(readFileSync(filename, 'utf8'), /private|hidden|super-secret|attempt2|token|mock/)

  const note = { owner, code, issue: 'retry-pull', text: '手动排查 $(exit 77)' }
  await op('note', note)
  await op('note', { ...note, code: '', issue: 'unknown', text: '全局提示' })
  api = open()
  const list = await op('memory', { code })
  assert.equal(list.notes.length, 2)
  assert.equal(list.suggestions.length, 1)
  const { yml } = await op('plan', { code })
  assert.match(yml, /_pull_delay=5/)
  assert.doesNotMatch(yml, /exit 77|全局提示/)
  await op('note', { ...note, text: '改过的说明' })
  assert.equal(memory.list().notes[0].text, '改过的说明')
  await op('note', { ...note, remove: true })
  assert.equal(memory.list().notes.length, 1)
  await assert.rejects(op('note', { ...note, issue: '__proto__' }))
  await assert.rejects(op('note', { ...note, text: '  ' }))
  await assert.rejects(op('note', { ...note, text: 'a'.repeat(2001) }))
  await assert.rejects(op('note', { ...note, code: 'bogus' }))
  owner = other
  await assert.rejects(op('note', note))
  assert.equal((await op('memory')).count, 0)
  assert.equal((await op('memory')).notes.length, 0)
  assert.doesNotMatch((await op('plan', { code })).yml, /_pull_delay=5/)
  owner = note.owner

  sn = 'attempt3'
  logs = ['MARKET_REPAIR=retry-pull:app:slow', 'MARKET_PORT_PENDING=8080', 'MARKET_ERROR=网页端口未响应']
  await refresh()
  logs = ['MARKET_REPAIR=retry-pull:app:slow', 'MARKET_PORT_OK=8080', 'MARKET_READY=1']
  assert.equal((await refresh()).ok, true)
  await refresh()
  assert.equal(memory.list().count, 3)
  assert.equal(memory.list().stats.find(row => row.action.includes('5 / 10')).passed, 1)
  assert.ok(memory.list().stats.every(row => row.issue === 'retry-pull'))

  const cases = marketMemory(home, other)
  for (let i = 0; i < 4; i++) {
    cases.record('OTHER', { repo, sn: String(i), actions: [{ issue: 'gateway' }], cause: 'gateway', ok: false })
    cases.record('OTHER', { repo, sn: 'db' + i, actions: [{ issue: 'reconnect' }], cause: 'web', ok: false })
  }
  assert.deepEqual(cases.policy(code), { gateway: true })
  assert.deepEqual(cases.policy('OTHER'), { gateway: true, reconnect: true })
  const delayed = []
  await checkPreview('https://mock-8080.cnb.run', async () => new Response(null, { status: 503 }), ms => delayed.push(ms), true)
  assert.deepEqual(delayed, [5000])
  assert.equal(classifyFailure({ error: 'novel message with password' }), 'unknown')
  assert.equal(classifyFailure({ error: '一次性任务失败' }), 'migration')
  assert.equal(classifyFailure({ block: 'access' }), 'access')
  assert.equal(classifyFailure({ error: 'web exited Invalid environment variables' }), 'config')
  assert.equal(classifyFailure({ error: 'password authentication failed' }), 'auth')
  const unrelated = { repo, sn: 'unrelated', actions: [{ issue: 'retry-pull' }], cause: 'access' }
  cases.record(code, unrelated)
  cases.record(code, { ...unrelated, sn: 'unrelated2' })
  assert.equal(cases.policy(code)['retry-pull'], undefined)
  for (let i = 0; i < 6; i++) {
    cases.record(code, { repo, sn: 'probe' + i, actions: [{ issue: 'gateway', slow: true }], cause: 'gateway' })
  }
  assert.equal(cases.policy(code).gateway, undefined)

  writeFileSync(filename, 'broken')
  assert.throws(() => memory.list(), /保留原文件/)
  assert.throws(() => memory.note(note))
  assert.equal(readFileSync(filename, 'utf8'), 'broken')
  assert.match((await op('plan', { code })).yml, /_pull_delay=2/)
  console.log('market memory OK')
} finally {
  if (oldHome === undefined) delete process.env.DSH_HOME
  else process.env.DSH_HOME = oldHome
  globalThis.fetch = orig
  rmSync(home, { recursive: true, force: true })
}
