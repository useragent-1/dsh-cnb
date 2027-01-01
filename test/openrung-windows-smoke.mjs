// Run only in an isolated Windows test account. This changes the current user's
// system proxy temporarily. The loopback fixture accepts our two test hosts only.
import assert from 'node:assert/strict'
import { isIP } from 'node:net'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import { createOpenRung, installClient } from '../lib/openrung.js'

if (process.platform !== 'win32' || process.env.RUNNER_ENVIRONMENT !== 'github-hosted') {
  throw new Error('Use an isolated Windows GitHub runner')
}
const signal = AbortSignal.timeout(180000)
const cli = await installClient(signal, console.log)
const output = execFileSync(cli.path, ['version'], { encoding: 'utf8', timeout: 15000 })
assert.ok(output.includes('client/' + cli.version))
console.log('Verified official Windows download and executable')
const previous = process.cwd()
const dir = mkdtempSync(join(tmpdir(), 'proxy smoke '))
process.chdir(dir)
// The supervisor starts "node connect -headless" with its normal pipe protocol.
// Keep a count of actual CONNECT requests; none is issued through a public relay.
writeFileSync('connect', `
const http = require('node:http')
const net = require('node:net')
const fs = require('node:fs')
const server = http.createServer()
server.on('connect', (req, client, first) => {
  const hosts = ['example.com:443','www.cloudflare.com:443']
  if (!hosts.includes(req.url)) return client.destroy()
  const upstream = net.connect(443, req.url.split(':')[0], () => {
    fs.appendFileSync('hits', 'x')
    client.write('HTTP/1.1 200 Connection established\\r\\n\\r\\n')
    if (first.length) upstream.write(first)
    upstream.pipe(client).pipe(upstream)
  })
  upstream.on('error', () => client.destroy())
  client.on('error', () => upstream.destroy())
})
process.on('SIGINT', () => process.exit(0))
server.listen(17890,'127.0.0.1',()=>console.log('status: connected via LocalTest'))
`)
const snapshot = () => execFileSync('powershell.exe', ['-NoProfile','-NonInteractive','-Command',
  "$key=Get-ItemProperty -LiteralPath 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings'; [int]$key.ProxyEnable; [string]$key.ProxyServer; [string]$key.AutoConfigURL; [string]$key.ProxyOverride"],
{ encoding: 'utf8' })
const before = snapshot()
const live = process.argv.includes('--live')
const client = live ? createOpenRung({ install: async () => cli }) : createOpenRung({ install: async () => process.execPath })
async function until(end, seconds) {
  let last
  for (let i=0; i<seconds*4; i++) {
    const state = await client.status()
    if (state.state !== last) console.log(state.state, state.step, state.error)
    last = state.state
    if (end.includes(state.state) || state.state === 'failed') return state
    await wait(250)
  }
  throw new Error('Timeout in state ' + last)
}
try {
  await client.connect()
  const status = await until(['connected','unverified'], live ? 140 : 70)
  assert.equal(status.state, 'connected')
  assert.equal(status.systemProxy, 'active')
  assert.ok(snapshot().includes('127.0.0.1:17890'))
  if (live) {
    assert.equal(status.httpsVerified, true)
    const exit = await client.exitIp()
    assert.ok(isIP(exit.ip))
    assert.ok(exit.country === null || /^[A-Z]{2}$/.test(exit.country))
    assert.equal(exit.connectionId, status.connectionId)
    console.log('Official OpenRung client, WinINet, HTTPS and exit lookup verified')
  } else {
    const { readFileSync } = await import('node:fs')
    assert.ok(readFileSync('hits').length >= 2, 'Explicit and system-selected HTTPS requests must reach the fixture')
  }
} finally {
  await client.stop()
  const result = await until(['disconnected'], 20)
  assert.equal(result.state, 'disconnected')
  assert.ok(snapshot() === before, 'System proxy was not restored')
  process.chdir(previous)
  rmSync(dir, { recursive: true, force: true })
}
console.log('WinINet, HTTPS transport and restoration OK')
