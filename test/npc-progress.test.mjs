import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { apply } from '../lib/index.js'
import { parseNpcStageLog, normalizeBuildStatusResponse, createNpcTaskStore } from '../lib/npc-tasks.js'

const oldHome = process.env.DSH_HOME
const home = process.env.DSH_HOME = mkdtempSync(join(tmpdir(), 'dsh-npc-progress-'))
const original = globalThis.fetch
const step = 'Master[agent][1] 2026-02-02 10:33:07 '
const lines = [
  step + 'started', '回答正文', step + 'thinking_end', 'private-reasoning',
  step + 'llm done (stop)',
]
assert.equal(parseNpcStageLog(lines).reply, '回答正文')
assert.equal(parseNpcStageLog(['DSH_NPC_REPLY_BEGIN','第一行','第二行','DSH_NPC_REPLY_END']).reply, '第一行\n第二行')
assert.equal(normalizeBuildStatusResponse({ stages: [{ status: 'error' }] }).status, 'failed')
assert.equal(normalizeBuildStatusResponse({ status: 'timed-out' }).status, 'failed')
assert.equal(normalizeBuildStatusResponse({ status: 'running', stages: [{ status: 'success' }] }).status, 'running')
let owner = 'acc-1234abcd'
const credentials = { async readRecord() { return { kind: 'grant', payload: { accountId: owner, token: 'test' } } } }
const repo = 'team/project'
let state = 'running'
let logs = 0, launched = 0, lastStage, pendingResolve
const tools = [
  '  Master[agent][1] 2026-02-02T10:33:07.150Z started',
  step + 'llm done (toolUse)',
  'Runner[sh] 2026-02-02 10:33:08.123 $ npm test',
  'Finished, code: 0',
]
try {
  globalThis.fetch = async (url, options) => {
    const path = new URL(url).pathname
    if (path.endsWith('/npc/start')) {
      assert.match(JSON.parse(options.body).userPrompt, /DSH_NPC_REPLY_BEGIN/)
      return Response.json({ sn: 'build-' + ++launched })
    }
    if (path.includes('/build/status/')) {
      if (state === 'fallback' || state === 'offline') return Response.json({ message: 'status unavailable' }, { status: 403 })
      if (state === 'early' || state === 'conflict') return Response.json({ status: 'error', pipelinesStatus: {} })
      if (state === 'failure') return Response.json({ status: 'failed', stages: [{ id: 'prepare', status: 'error', error: 'quota' }] })
      return Response.json({
        status: state === 'running' || state === 'delayed' ? 'running' : 'success',
        pipelinesStatus: { 'setup': { stages: [] }, 'npc-id': { stages: [
          { id: 'stage-0', name: 'setup', status: 'success' },
          { id: 'stage-1', name: 'npc go', status: state === 'running' ? 'running' : 'success' },
        ] } },
      })
    }
    if (path.endsWith('/build/logs') && state === 'conflict') return Response.json({ data: [
      { sn: 'other', status: 'success' }, { sn: 'build-' + launched, status: 'pending' },
    ] })
    if (path.endsWith('/build/logs')) return Response.json({ data: state === 'fallback' ? [{ sn: 'build-' + launched, status: 'success' }] : [] })
    if (path.includes('/build/logs/stage/')) {
      logs++
      lastStage = path
      if (state === 'running') return Response.json({ content: tools.join('\r\n') })
      if (state === 'delayed') return new Promise(resolve => { pendingResolve = () => resolve(Response.json({ content: tools })) })
      if (state === 'late') return Response.json({ content: [...tools, ...lines.map(line => ({ text: line.replace('[1]', '[2]') }))] })
      if (state === 'failure' && path.endsWith('/prepare')) return Response.json({ content: ['failure at prepare'] })
      if (state === 'offline') return Response.json({ message: 'logs unavailable' }, { status: 403 })
      if (state === 'fallback') return Response.json({ content: 'DSH_NPC_REPLY_BEGIN\n已处理\nDSH_NPC_REPLY_END' })
      return Response.json({ content: [] })
    }
    if (path.includes('/build/stop/')) return Response.json({})
    throw new Error('Unexpected URL ' + path)
  }
  const api = apply({ effect(fn) { fn(); return () => {} }, get(key) { if (key === 'credentials') return credentials }, inject() {} }, {})
  const op = (action, data) => api.runOperation('npc.' + action, data)
  const dispatch = () => op('dispatch', { repo, npcSlug: 'npc/WorkBuddyCode', prompt: '检查测试' })
  const { id } = await dispatch()
  const read = async (force = false) => (await op('tasks', { repo, selectedId: id, force })).items[0]
  const running = await read()
  assert.equal(lastStage.endsWith('/npc-id/stage-1'), true)
  assert.equal(running.status, 'running')
  assert.equal(running.result.commands[0].command, 'npm test')
  assert.equal(running.result.commands[0].ok, true)
  state = 'empty'
  const empty = await read()
  assert.equal(empty.status, 'succeeded')
  assert.ok(empty.finishedAt)
  assert.equal(empty.awaitingReply, true)
  assert.equal(empty.result.commands.length, 1)
  assert.equal(empty.result.reply, null)
  const count = logs
  await read()
  assert.equal(logs, count)
  const store = createNpcTaskStore({ home })
  store.update(id, { result: { ...empty.result, parsedAt: new Date(Date.now() - 6000).toISOString() } })
  state = 'late'
  const done = await read()
  assert.equal(done.result.reply, '回答正文')
  assert.equal(done.percent, 100)
  assert.equal(done.awaitingReply, false)
  assert.equal(done.result.turns, 2)
  assert.equal(done.result.messages.some(m => m.kind === 'tool'), true)
  assert.equal((await read()).result.reply, '回答正文')
  assert.equal(logs, count + 1)
  state = 'empty'
  assert.equal((await read(true)).result.reply, '回答正文')
  assert.ok(logs > count + 1)
  state = 'fallback'
  const task2 = await dispatch()
  const fallback = await op('progress', { id: task2.id })
  assert.equal(fallback.percent, 100)
  assert.equal(fallback.result.reply, '已处理')
  state = 'failure'
  const failed = await op('progress', { id: (await dispatch()).id })
  assert.equal(failed.status, 'failed')
  assert.match(failed.error, /quota/)
  assert.match(failed.result.output, /failure at prepare/)
  state = 'offline'
  const task3 = await dispatch()
  const offline = await op('progress', { id: task3.id })
  assert.ok(offline.pollError)
  assert.equal(offline.status, 'queued')
  state = 'delayed'
  const pending = op('progress', { id: task3.id })
  for (let n = 0; !pendingResolve && n < 100; n++) await new Promise(resolve => setImmediate(resolve))
  assert.ok(pendingResolve)
  await op('cancel', { id: task3.id })
  pendingResolve()
  assert.equal((await pending).status, 'canceled')
  state = 'early'
  const early = await dispatch()
  const waiting = await op('progress', { id: early.id })
  assert.equal(waiting.status, 'unknown')
  assert.equal(waiting.finishedAt, null)
  state = 'conflict'
  assert.equal((await op('progress', { id: early.id })).status, 'queued')
  state = 'running'
  assert.equal((await op('progress', { id: early.id })).status, 'running')
  const old = store.get(early.id)
  store.update(old.id, { status: 'failed', error: '旧错误', finishedAt: old.createdAt, failureConfirmed: undefined,
    result: { ...old.result, summary: '任务失败，NPC 没有正常完成' } })
  const recovered = (await op('tasks', { selectedId: old.id })).items.find(item => item.id === old.id)
  assert.equal(recovered.status, 'running')
  assert.equal(recovered.error, null)
  assert.equal(recovered.finishedAt, null)
  assert.doesNotMatch(recovered.result.summary, /任务失败/)
  state = 'late'
  store.update(old.id, { status: 'failed', failureConfirmed: true })
  assert.equal((await op('progress', { id: old.id, force: true })).status, 'succeeded')
  assert.equal(normalizeBuildStatusResponse({ status: 'error', pipelinesStatus: {
    pipeline: { status: 'pending', stages: [{ id: 'stage-1', name: 'run with npc', status: 'start' }] },
  } }).status, 'running')
  owner = 'acc-00000000'
  assert.equal((await op('tasks', { selectedId: id, force: true })).total, 0)
  console.log('NPC progress OK · stages, late replies, fallback, cancellation, account isolation')
} finally {
  globalThis.fetch = original
  if (oldHome === undefined) delete process.env.DSH_HOME
  else process.env.DSH_HOME = oldHome
  rmSync(home, { recursive: true, force: true })
}
