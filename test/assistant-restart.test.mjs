import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setImmediate } from 'node:timers/promises'
import { createAssistant, workspaceYaml } from '../lib/assistant.js'
import { digest } from '../lib/octop.js'

const owner = 'acc-1234abcd', org = 'team', repo = org + '/dsh-assistant-test'
const settings = { cpus: 8, hours: 18, vpn: true, vpnCountry: '', octop: true, keepAlive: true, model: 'deepseek-v4.1-flash' }
const config = workspaceYaml(settings)
const note = 'memory fixture'
const row = (sn, status) => ({ slug: repo, branch: 'main', sn, status, business_id: sn })
const originalFetch = globalThis.fetch
async function scenario(mode) {
  const home = mkdtempSync(join(tmpdir(), 'assistant-restart-'))
  const dir = join(home, 'dsh-cnb', 'assistant')
  mkdirSync(dir, { recursive: true })
  const old = row('old', 'running')
  let rows = [old], buildStatus = 'running', stops = 0, starts = 0, pauses = 0, listCalls = 0
  let prompt = '', nextTask = 0
  const active = mode === 'active' ? [{ id: 'active', turns: [{ status: 'running' }] }] : []
  const space = { ...settings, org, repo, enabled: true, configured: true, created: true,
    configDigest: digest(config.trim()), sn: 'old', businessId: 'old', status: 'running', threads: active }
  writeFileSync(join(dir, owner + '.json'), JSON.stringify({ spaces: [space], selected: org }))
  globalThis.fetch = async url => {
    assert.match(String(url), /^https:\/\/old-8796\.cnb\.run\/health$/)
    return new Response(mode === 'dirty' ? 'dsh-assistant:edited' : 'dsh-assistant:synced')
  }
  const api = {
    async workspaces(args) {
      assert.equal(args.slug, repo); assert.equal(args.branch, 'main'); assert.equal(args.strict, true)
      listCalls++
      return { items: mode === 'other' ? [...rows, row('foreign', 'running')] : rows, total: mode === 'partial' ? 1000 : 0 }
    },
    async buildStatus(r, sn) { assert.equal(r, repo); assert.equal(sn, 'old'); return { status: buildStatus } },
    async workspaceDetail() { return {} },
    async repo(r) { assert.equal(r, repo); return { visibility_level: 'Private' } },
    async fileAt(r, path) {
      assert.equal(r, repo)
      return { text: path === '.cnb.yml' ? mode === 'changed-config' ? 'bad' : config : note }
    },
  }
  const host = {
    home, web: 'https://cnb.cool', owner: async () => owner, context: async () => ({ owner, api }),
    tasks: { list: () => mode === 'active-npc' ? [{}] : [] },
    async stop(input) {
      assert.deepEqual(input, { repo, sn: 'old' })
      stops++
      if (mode === 'stop-error') throw new Error('stop acknowledgement lost')
      if (mode !== 'still-live') { rows = []; buildStatus = 'closed' }
      if (mode === 'missing-unconfirmed') buildStatus = 'running'
    },
    async open(input) {
      assert.deepEqual(input, { repo, branch: 'main' }); assert.equal(buildStatus, 'closed')
      assert.equal(stops, 1); assert.equal(rows.length, 0)
      starts++
      if (mode === 'unknown-start') throw new Error('start acknowledgement lost')
      if (mode === 'same-sn') return { sn: 'old' }
      rows = [row('new', mode === 'starting' ? 'starting' : 'running')]
      return { sn: 'new' }
    },
    async restartPause() { pauses++ },
    async dispatch(input) {
      prompt = input.prompt
      return { id: 'task-' + ++nextTask, status: 'queued', sn: 'npc-1' }
    },
  }
  const assistant = createAssistant(host)
  const op = (name, input = {}) => assistant.operations['assistant.' + name]({ owner, org, ...input })
  async function settled() {
    for (let i = 0; i < 200; i++) {
      await setImmediate()
      const result = (await op('state')).space
      if (!result.busy) return result
    }
    assert.fail('restart did not settle')
  }
  try {
    await assert.rejects(op('restart', { sn: 'wrong', confirm: true }))
    await assert.rejects(op('restart', { sn: 'old' }))
    if (mode === 'direct-npc') {
      await assert.rejects(op('send', { text: 'question', directNpc: true, channel: 'cloud' }))
      await assert.rejects(op('send', { text: 'question', directNpc: true, channel: 'npc', files: ['x'] }))
      const result = (await op('send', { text: 'question', directNpc: true, channel: 'npc' })).space
      assert.equal(result.threads[0].turns[0].channel, 'npc')
      assert.ok(prompt.includes(note))
      assert.equal(starts, 0)
      return
    }
    if (mode === 'active' || mode === 'active-npc') {
      await assert.rejects(op('restart', { sn: 'old', confirm: true }))
      assert.equal(starts, 0); assert.equal(stops, 0)
      return
    }
    assert.equal((await op('restart', { sn: 'old', confirm: true })).space.busy, true)
    await assert.rejects(op('restart', { sn: 'old', confirm: true }))
    const after = await settled()
    if (mode === 'success') {
      assert.equal(after.status, 'running'); assert.equal(after.sn, 'new'); assert.equal(after.enabled, true)
      assert.equal(after.memoryReady, true); assert.equal(after.memory, note); assert.equal(after.restartPending, undefined)
      assert.equal(after.error, null); assert.equal(starts, 1); assert.equal(stops, 1)
      for (const [k, v] of Object.entries(settings)) assert.equal(after[k], v)
      assert.equal(after.repo, repo)
    } else {
      assert.ok(after.error)
      if (['dirty', 'other', 'changed-config', 'partial'].includes(mode)) {
        assert.equal(stops, 0); assert.equal(starts, 0); assert.equal(after.enabled, true)
      } else {
        assert.equal(stops, 1); assert.equal(after.enabled, false)
        assert.equal(starts, ['unknown-start', 'same-sn', 'starting'].includes(mode) ? 1 : 0)
        assert.ok(after.restartPending)
        const replacement = createAssistant(host)
        await replacement.patrol()
        assert.equal(starts, ['unknown-start', 'same-sn', 'starting'].includes(mode) ? 1 : 0)
        await assert.rejects(op('configure', settings))
        if (mode === 'starting') {
          rows = [row('new', 'running')]
          const recovered = (await op('check')).space
          assert.equal(recovered.status, 'running'); assert.equal(recovered.sn, 'new'); assert.equal(recovered.enabled, true)
          assert.equal(recovered.restartPending, undefined); assert.equal(starts, 1)
        }
      }
    }
  } finally { rmSync(home, { recursive: true, force: true }) }
}
try {
  for (const mode of ['success', 'active', 'active-npc', 'dirty', 'other', 'changed-config', 'partial', 'still-live', 'missing-unconfirmed',
    'stop-error', 'unknown-start', 'same-sn', 'starting', 'direct-npc']) {
    await scenario(mode)
    console.log('assistant restart:', mode, 'OK')
  }
} finally { globalThis.fetch = originalFetch }
