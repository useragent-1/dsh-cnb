// Local-only. The test never starts a relay connection or changes OS settings.
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { mkdtempSync, rmSync, writeFileSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { windowsRoute, windowsExitIp, windowsIpFallback } from '../lib/openrung-windows.js'
import { clientInstaller, latestClient } from '../lib/openrung-download.js'
import { hashes } from '../lib/openrung.js'

const target = 'windows-amd64'
const release = (tag_name, opts = {}) => ({ tag_name, assets: [{ name: 'openrung-client-windows-amd64.zip', id: 7, digest: 'sha256:' + 'a'.repeat(64) }], ...opts })
const newest = latestClient([release('client-v0.6.3'), release('client-v0.6.10'), release('desktop-v2.0.0'),
  release('client-v0.9.0', { prerelease: true }), release('client-v0.9.1', { draft: true }), release('client-v0.9.2', { assets: [] }),
  release('client-v0.9.3', { assets: [{ name: 'openrung-client-windows-amd64.zip', id: 7 }] })], target)
assert.equal(newest.version, '0.6.10')
assert.equal(latestClient([release('client-v0.5.5')], target), undefined)
assert.equal(latestClient([release('client-v0.9.0')], 'linux-amd64'), undefined)
const root = mkdtempSync(join(tmpdir(), 'openrung-download-'))
try {
  let downloads = 0
  const signal = new AbortController().signal
  const install = clientInstaller({ root, target, hashes,
    discover: async () => newest,
    download: async () => { downloads++; return 'fixture' },
    unpack: async (file, platform, dir, exe) => {
      assert.equal(platform, target)
      assert.equal(exe, 'openrung-client.exe')
      writeFileSync(join(dir, exe), file)
      return join(dir, exe)
    } })
  const first = await install(signal)
  await first.verified()
  assert.equal((await install(signal)).path, first.path)
  assert.equal(downloads, 1)
  writeFileSync(first.path, 'corrupt')
  const fixed = await install(signal)
  assert.equal(downloads, 2)
  assert.equal(readFileSync(fixed.path, 'utf8'), 'fixture')
  await fixed.verified()
  const state = join(root, target + '.json')
  const expire = () => writeFileSync(state, JSON.stringify({ ...JSON.parse(readFileSync(state)), checkedAt: 0 }))
  expire()
  const offline = clientInstaller({ root, target, hashes, discover: async () => { throw new Error('offline') } })
  assert.equal((await offline(signal)).path, first.path)
  expire()
  const failUpdate = clientInstaller({ root, target, hashes,
    discover: async () => ({ ...newest, version: '0.7.0' }), download: async () => { throw new Error('offline') } })
  assert.equal((await failUpdate(signal)).path, first.path)
  const aborted = AbortSignal.abort()
  await assert.rejects(install(aborted), { name: 'AbortError' })
} finally { rmSync(root, { recursive: true, force: true }) }

const child = new EventEmitter()
const commands = []
child.stdin = { writable: true, write: data => commands.push(data) }
const route = windowsRoute(child)
const apply = route.check(true)
route.observe('status: connected')
route.observe('DSH_WININET inactive')
assert.equal(await apply, 'inactive')
const probe = route.check(false)
route.observe('DSH_WININET active')
assert.equal(await probe, 'active')
const close = route.check(false)
child.emit('close')
assert.equal(await close, 'unavailable')
assert.deepEqual(commands, ['A','Q','Q'])
for (const request of [windowsExitIp, windowsIpFallback]) {
  assert.match(request, /GetSystemWebProxy.*IsBypassed.*GetProxy.*127\.0\.0\.1:17890.*GetResponse.*ReadToEnd/s)
}
assert.ok(windowsExitIp.includes('https://www.cloudflare.com/cdn-cgi/trace'))
assert.ok(windowsIpFallback.includes('https://api.ipify.org/'))
console.log('OpenRung OK · official release filtering, cache, update fallback, Windows route messages')
