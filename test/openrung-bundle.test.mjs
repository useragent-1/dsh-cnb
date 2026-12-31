// Local-only. The test never starts a relay connection or changes OS settings.
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { windowsRoute, windowsExitIp } from '../lib/openrung-windows.js'
import { unpackClient, hashes } from '../lib/openrung.js'

for (const platform of Object.keys(hashes)) {
  const bytes = await unpackClient(platform)
  if (platform.startsWith('windows')) {
    assert.equal(bytes.subarray(0, 2).toString(), 'MZ')
    assert.equal(bytes.readUInt16LE(bytes.readUInt32LE(60) + 4), 0x8664)
  } else if (platform.startsWith('linux')) {
    assert.equal(bytes.readUInt32BE(0), 0x7f454c46)
    assert.equal(bytes.readUInt16LE(18), platform.endsWith('arm64') ? 183 : 62)
  } else assert.equal(bytes.readUInt32LE(0), 0xfeedfacf)
}
await assert.rejects(unpackClient('../bad'))

if (process.platform === 'linux') {
  const home = mkdtempSync(join(tmpdir(), 'openrung-offline-'))
  try {
    // No PATH for curl, tar or shell programs. Corrupt the cached executable
    // and its old sidecar together to check that a reinstall repairs it.
    execFileSync(process.execPath, ['--input-type=module', '-e', `
      import { installClient } from '${new URL('../lib/openrung.js', import.meta.url)}'
      import { readFileSync, writeFileSync } from 'node:fs'
      import { createHash } from 'node:crypto'
      import { dirname, join } from 'node:path'
      import assert from 'node:assert/strict'
      const signal = new AbortController().signal
      const path = await installClient(signal)
      const expected = readFileSync(path)
      writeFileSync(path, 'invalid')
      writeFileSync(join(dirname(path),'installed.sha256'),createHash('sha256').update('invalid').digest('hex'))
      assert.equal(await installClient(signal), path)
      assert.deepEqual(readFileSync(path), expected)
    `], { env: { HOME: home, PATH: '' } })
  } finally { rmSync(home, { recursive: true, force: true }) }
}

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
assert.match(windowsExitIp, /GetSystemWebProxy.*IsBypassed.*GetProxy.*GetResponse/s)
console.log('OpenRung OK · offline extraction, five executable hashes, Windows route messages')
