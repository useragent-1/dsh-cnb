import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setImmediate } from 'node:timers/promises'
import { apply } from '../lib/index.js'

const home = mkdtempSync(join(tmpdir(), 'dsh-repair-'))
const oldHome = process.env.DSH_HOME
const originalFetch = globalThis.fetch
process.env.DSH_HOME = home
try {
  const dir = join(home, 'dsh-cnb')
  const book = join(dir, 'deployments.json')
  const repo = 'team/app'
  let owner = 'acc-1234abcd'
  const credentials = { async readRecord() { return { kind: 'grant', payload: { token: 'test', accountId: owner } } } }
  const open = () => apply({
    effect(fn) { fn(); return () => {} },
    get(key) { if (key === 'credentials') return credentials },
    inject() {},
  }, {})
  mkdirSync(dir, { recursive: true })
  writeFileSync(book, JSON.stringify({ items: [{
    repo, code: '179DKU', sn: 'original', memoryOwner: owner,
    credentials: [{ value: 'private-admin-password' }],
    plan: { services: [{ name: 'app', image: 'example/app' }], previewPorts: [8080] },
  }] }))
  let dispatches = 0
  let launchCount = 0
  let branch
  let launchBranch
  let sameBuild = false
  let missingBranch = false
  globalThis.fetch = async (url, init) => {
    const parsed = new URL(url)
    const path = parsed.pathname
    if (parsed.hostname === 'repair-8080.cnb.run') return new Response('OK')
    if (path === `/${repo}/-/npc/start`) {
      assert.equal(init.method, 'POST')
      const body = JSON.parse(init.body)
      assert.equal(body.npc, '@npc/WorkBuddyCode(deepseek-v4.1-flash)')
      assert.equal(body.branch, launchCount ? launchBranch : 'main')
      if (dispatches === 0) assert.match(body.userPrompt, /"state":"exited"/)
      assert.doesNotMatch(body.userPrompt, /private-admin-password|raw-secret|sk-my-secret/)
      branch = body.title.match(/dsh-repair-[a-f0-9]{16}/)[0]
      return Response.json({ sn: 'npc-' + ++dispatches })
    }
    if (path.includes('/git/contents/')) {
      assert.equal(parsed.searchParams.get('ref'), branch)
      if (missingBranch) return Response.json({}, { status: 404 })
      return Response.json({ content: '$:\n  vscode:\n    - stages: # MARKET_READY' })
    }
    if (path === `/${repo}/-/workspace/start`) {
      assert.equal(JSON.parse(init.body).branch, branch)
      launchCount++
      if (sameBuild) return Response.json({ sn: 'repaired' })
      launchBranch = branch
      return Response.json({ sn: 'repaired' })
    }
    if (path.includes('/workspace/detail/')) return Response.json({})
    if (path === '/workspace/list') return Response.json({ list: [
      { slug: repo, sn: 'original', business_id: 'old', status: 'running', branch: 'main' },
      { slug: repo, sn: 'repaired', business_id: 'repair', status: 'running', branch: launchBranch },
    ] })
    if (path.includes('/build/status/')) return Response.json({ status: 'success' })
    if (path.includes('/build/logs/stage/')) {
      return Response.json({ content: path.includes('/repaired/') ? [
        'MARKET_READY=1', 'MARKET_PORT=8080', 'MARKET_PORT_OK=8080',
        'MARKET_URL=https://other-8080.cnb.run',
      ] : ['MARKET_ERROR=raw-secret', 'MARKET_STATE=app:exited', 'MARKET_PORT_PENDING=8080'] })
    }
    throw new Error('Unexpected request: ' + path)
  }

  let api = open()
  const op = (name, body) => api.runOperation('market.' + name, body)
  const status = () => op('repair.status', { repo })
  async function waitForRepair() {
    for (let n = 0; n < 100; n++) {
      const result = await status()
      if (!result?.active) return result
      await setImmediate()
    }
    assert.fail('Repair did not finish')
  }

  const [started, duplicate] = await Promise.all([
    op('repair', { repo, feedback: '打开网页报错，token=sk-my-secret', npcRole: 'custom' }),
    op('repair', { repo, feedback: '重复提交' }),
  ])
  assert.equal(started.branch, duplicate.branch)
  const done = await waitForRepair()
  assert.equal(done.phase, 'verified', done.message)
  assert.equal(dispatches, 1)
  assert.equal(launchCount, 1)
  const row = (await op('deployments')).items[0]
  assert.equal(row.sn, 'repaired')
  assert.equal(row.environment.sn, 'repaired')
  assert.equal(row.branch, branch)
  assert.deepEqual(row.urls, ['https://repair-8080.cnb.run'])
  api = open()
  assert.equal((await status()).phase, 'verified')
  sameBuild = true
  await op('repair', { repo, feedback: '补充反馈' })
  const unsuccessful = await waitForRepair()
  assert.equal(unsuccessful.phase, 'failed', unsuccessful.message)
  assert.match(unsuccessful.message, /新构建号/)
  assert.equal(JSON.parse(readFileSync(book, 'utf8')).items[0].sn, 'repaired')
  const saved = JSON.parse(readFileSync(book, 'utf8'))
  const repair = saved.items[0].repair
  Object.assign(repair, { phase: 'failed', sn: null, message: 'NPC 任务失败，请查看 NPC 构建日志' })
  writeFileSync(book, JSON.stringify(saved))
  const taskFile = join(dir, 'npc-tasks.json')
  const records = JSON.parse(readFileSync(taskFile, 'utf8'))
  const old = records.items.find(item => item.id === repair.taskId)
  old.status = 'failed'
  old.failureConfirmed = true
  writeFileSync(taskFile, JSON.stringify(records))
  api = open()
  assert.equal((await status()).canRecheck, true)
  missingBranch = true
  await op('repair.resume', { repo })
  const answered = await waitForRepair()
  assert.equal(answered.phase, 'answered')
  assert.ok(answered.reply)
  assert.equal(answered.canRecheck, true)
  assert.equal(dispatches, 2)
  missingBranch = false
  await op('repair.resume', { repo })
  const retried = await waitForRepair()
  assert.equal(retried.taskId, old.id)
  assert.match(retried.message, /新构建号/)
  assert.equal(dispatches, 2)
  owner = 'acc-12345678'
  await assert.rejects(op('repair', { repo, feedback: '无权派单' }), /当前账号/)
  assert.equal((await op('deployments')).total, 0)
  assert.equal(dispatches, 2)
  console.log('market repair OK')
} finally {
  if (oldHome === undefined) delete process.env.DSH_HOME
  else process.env.DSH_HOME = oldHome
  globalThis.fetch = originalFetch
  rmSync(home, { recursive: true, force: true })
}
