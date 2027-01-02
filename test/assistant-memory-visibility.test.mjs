import assert from 'node:assert/strict'
import { createRepositoryMemory } from '../lib/assistant-memory.js'

const path = 'team/repo'
const space = { repo: path, sn: 'test' }
const session = {}
const warning = '无法确认助理仓库为私有，已停用云端记忆'
const store = createRepositoryMemory({}, async () => {})
let meta, reads = 0
const api = {
  async repo(slug) { assert.equal(slug, path); return meta },
  async fileAt(slug, name, branch) {
    assert.equal(slug, path); assert.equal(name, 'DSH-MEMORY.md'); assert.equal(branch, 'main')
    reads++
    return { text: 'test memory' }
  },
  async startBuildWithConfig() { assert.fail('visibility rejection must precede build submission') },
}
for (meta of [
  { visibility_level: 'Private' }, { visibility_level: 'Secret' },
  { visibility_level: 'private' }, { visibility: 'secret' },
  { visibility_level: 'Private', visibility: 'private' },
]) {
  const before = reads
  await store.restore(session, space, api, true)
  assert.equal(store.view(space).memoryReady, true)
  assert.equal(store.view(space).memory, 'test memory')
  assert.equal(reads, before + 1)
}
for (meta of [
  { visibility_level: 'Public' }, { visibility: 'public' },
  { visibility_level: 'internal' }, { visibility_level: true }, { visibility: 0 },
  { visibility: 'private?' }, { visibility_level: 'Public', visibility: 'private' },
  { visibility_level: 'Private', visibility: 'public' }, { visibility_level: 'Private', visibility: 'Secret' },
  {}, null,
]) {
  const before = reads
  await store.restore(session, space, api, true)
  assert.equal(store.view(space).memoryError, warning)
  assert.equal(store.view(space).memoryReady, false)
  assert.equal(store.view(space).memory, '')
  await assert.rejects(store.save(session, space, api, {
    repo: path, confirm: true, text: 'do not write', revision: '',
  }), { message: warning })
  assert.equal(reads, before)
}
