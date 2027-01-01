import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, writeFileSync, rmSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import { parse } from 'yaml'
import { gunzipSync } from 'node:zlib'
import { workspaceYaml } from '../lib/assistant.js'
import { windowsLaunch, windowsSupervisor } from '../lib/openrung-windows.js'
import { createOpenRung, hasHttpsUpstream, relayDiagnostics, parseExitTrace, relayCountries } from '../lib/openrung.js'
import { buildVpnChange, inspectVpn, planVpn, readVpnSource } from '../lib/vpn-cloud.js'
import { vpnCommands, vpnStage, vpnTrial } from '../lib/vpn-scripts.js'
import { scaffoldCnbYml } from '../lib/provision.js'
import { readCatalog, planDeployment, buildDeployCnbYml } from '../lib/market.js'

assert.deepEqual(parseExitTrace('fl=xx\nip=192.0.2.1\nloc=DE\n'), { ip: '192.0.2.1', country: 'DE' })
assert.deepEqual(parseExitTrace('ip=2001:db8::1\r\nloc=sg\r\n'), { ip: '2001:db8::1', country: 'SG' })
for (const loc of ['XX', 'invalid', '']) {
  assert.deepEqual(parseExitTrace('ip=192.0.2.1\nloc=' + loc), { ip: '192.0.2.1', country: null })
}
assert.throws(() => parseExitTrace('ip=example.org\nloc=GB'))
assert.throws(() => parseExitTrace('loc=JP'))
assert.deepEqual(relayCountries({ relays: [
  { country_code: 'US', public_host: 'hidden', client_id: 'hidden' }, { country_code: 'us' },
  { country_code: 'DE' }, null, { country_code: '__proto__' }, { country_code: '123' },
] }), { US: 2, DE: 1 })
assert.throws(() => relayCountries({}))
assert.doesNotMatch(vpnCommands({ country: '' }).linux, /-relay-country/)

const winBin = String.raw`C:\Users\测试 & spaces\openrung-client.exe`
const launch = windowsLaunch(winBin, 'SG', { SystemRoot: 'C:\\Windows' })
assert.equal(launch.file, 'powershell.exe')
assert.equal(launch.options.env.DSH_OPENRUNG_BINARY, winBin)
assert.equal(launch.options.env.DSH_OPENRUNG_REGION, 'SG')
assert.equal(launch.options.windowsHide, true)
assert.deepEqual(launch.options.stdio, ['pipe', 'pipe', 'pipe'])
assert.equal(launch.args.at(-1), windowsSupervisor)
assert.ok(!windowsSupervisor.includes(winBin))
assert.match(windowsSupervisor, /!AllocConsole\(\).*Process\.Start\(start\).*SetConsoleCtrlHandler\(IntPtr.Zero, true\).*input.ReadByte\(\).*GenerateConsoleCtrlEvent\(0, 0\)/s)
const desktopError = relayDiagnostics()
desktopError.observe('Add-Type : ConstrainedLanguage')
assert.match(desktopError.message(''), /PowerShell/)

assert.equal(hasHttpsUpstream({}), false)
assert.equal(hasHttpsUpstream({ HTTPS_PROXY: 'http://127.0.0.1:17890' }), false)
assert.equal(hasHttpsUpstream({ https_proxy: 'http://localhost:17890' }), false)
assert.equal(hasHttpsUpstream({ HTTPS_PROXY: 'http://proxy:8080', NO_PROXY: '*' }), false)
assert.equal(hasHttpsUpstream({ HTTPS_PROXY: 'invalid' }), false)
assert.equal(hasHttpsUpstream({ https_proxy: 'http://proxy:8080' }), true)
assert.equal(hasHttpsUpstream({ HTTPS_PROXY: 'http://proxy:8080', NO_PROXY: 'localhost' }), true)
const report = relayDiagnostics()
report.observe('relay some.internal.example:443 not reachable: dial tcp: connection refused')
assert.match(report.message(''), /直连/)
report.observe('WSS handshake failed (connection_refused)')
assert.match(report.message(''), /WebSocket/)
assert.ok(!report.message('').includes('some.internal.example'))
report.observe('status: connected via test')
report.observe('deadline exceeded')
assert.match(report.message(''), /超时/)
assert.doesNotMatch(report.message(''), /直连|WebSocket/)

const settings = { cpus: '0.5C', hours: 18, octopHash: 'a'.repeat(64) }
const assistantJob = parse(workspaceYaml({ ...settings, vpn: true, vpnCountry: 'jp' })).$.vscode[0]
assert.equal(assistantJob.runner.cpus, 0.5)
assert.equal(assistantJob.env.HTTPS_PROXY, 'http://127.0.0.1:17890')
assert.deepEqual(assistantJob.stages.map(item => item.name), ['DSH OpenRung', 'Assistant workspace', 'Octop + CNB NPC'])
assert.match(assistantJob.stages[0].script, /-relay-country JP/)
const dockerScript = assistantJob.stages[2].script
assert.match(dockerScript, /docker cp .*openrung-client" dsh-cnb-octop:\/tmp\/dsh-openrung/)
assert.equal(spawnSync('sh', ['-n'], { input: dockerScript }).status, 0)
const compressed = dockerScript.match(/echo '([A-Za-z0-9+/=]+)' \| base64 -d \| gzip -d > \/tmp\/dsh-octop.py/)[1]
const runtime = gunzipSync(Buffer.from(compressed, 'base64')).toString()
assert.match(runtime, /start_openrung\("JP", .*"NO_PROXY":"[^"]*market-cnb-ai"/)
assert.equal(spawnSync('python3', ['-c', 'import sys; compile(sys.stdin.read(), "octop", "exec")'], { input: runtime }).status, 0)
assert.doesNotMatch(workspaceYaml(settings), /dsh-openrung|HTTPS_PROXY/)
assert.throws(() => workspaceYaml({ ...settings, vpn: true, vpnCountry: 'ZZ;' }))

const template = readCatalog().items.find(t => t.kind !== 'cnb-repo' && !t.dshTemplate)
const market = buildDeployCnbYml({ template, plan: planDeployment(template), cpus: 2 })
const gateway = scaffoldCnbYml({ key: 'originalSecret', port: 5123 })
const simple = '$:\n  vscode:\n    - services:\n        - vscode\n'
const trigger = 'main:\n  push:\n    - stages: []\n'
const multi = simple + '    - services:\n        - vscode\n'
for (const source of [null, '', trigger, simple, simple.trimEnd(), gateway, market, multi, simple.replaceAll('\n', '\r\n')]) {
  const { output } = planVpn(source, true, 'jp')
  assert.equal(inspectVpn(output).country, 'JP')
  assert.equal(planVpn(output, false).output, source)
  const config = parse(output)
  for (const job of config.$.vscode) {
    assert.equal(job.env.HTTPS_PROXY, 'http://127.0.0.1:17890')
    assert.equal(job.env.all_proxy, 'socks5h://127.0.0.1:17890')
    assert.equal(job.stages[0].script, vpnStage('JP') + '\n')
  }
  if (source === market) {
    assert.equal(config.main.api_trigger[0].env.HTTPS_PROXY, config.$.vscode[0].env.HTTPS_PROXY)
    assert.equal(config.main.api_trigger[0].stages.length, 2)
  }
  assert.throws(() => planVpn(output, true))
  assert.throws(() => planVpn(output.replace('17890', '9999'), false))
}
assert.throws(() => planVpn(gateway, true, 'jp; echo injected'))
assert.throws(() => planVpn(gateway.replace('DSH_GW_KEY:', 'HTTP_PROXY:'), true))
assert.throws(() => planVpn('bad: [', true))
assert.throws(() => buildVpnChange('', planVpn('', true), 'main; false'))
assert.throws(() => planVpn(market.replace('api_trigger:', 'push:'), true))
assert.throws(() => planVpn(market, 'false'))
await assert.rejects(readVpnSource({ fileAt: async () => { throw Object.assign(new Error('denied'), { status: 403 }) } }, 'a/b', 'main'))
for (const [key, command] of Object.entries(vpnCommands({ country: 'sg' }))) {
  if (key === 'windows') {
    assert.match(command, /Get-FileHash/)
    assert.ok(!command.includes('${version}'))
  } else assert.equal(spawnSync('bash', ['-n'], { input: command }).status, 0)
}

assert.equal(await readVpnSource({ fileAt: async () => ({ text: null, body: null }) }, 'a/b', 'main'), null)
await assert.rejects(readVpnSource({ fileAt: async () => ({ text: null, body: { size: 99 } }) }, 'a/b', 'main'))
assert.equal(await readVpnSource({ fileAt: async () => ({ text: null, body: { type: 'empty', size: 0 } }) }, 'a/b', 'main'), null)
// CNB allows inline echo commands which a YAML parser can mistake for a map.
const malformed = simple + '      stages:\n        - name: ready\n          script: echo "ready: 2 CPUs"\n'
const fixed = planVpn(malformed, true)
assert.equal(fixed.repairLine, 7)
assert.equal(parse(fixed.output).$.vscode[0].stages[1].script, 'echo "ready: 2 CPUs"')
assert.equal(parse(planVpn(fixed.output, false).output).$.vscode[0].stages[0].script, 'echo "ready: 2 CPUs"')
assert.equal(fixed.edits.slice().reverse().reduce((text, edit) =>
  text.slice(0, edit.at) + edit.insert + text.slice(edit.end), malformed), fixed.output)
assert.throws(() => planVpn(malformed.replace('echo ', 'other '), true))
const trial = parse(vpnTrial('sg')).$.api_trigger[0]
assert.equal(trial.runner.cpus, 2)
assert.ok(!trial.services)
const trialScript = trial.stages[0].script
assert.doesNotMatch(trialScript, /git (?:push|commit|add)|workspace\/start/)
assert.match(trialScript, /--noproxy '' --proxy "http:\/\/127\.0\.0\.1:17890"/)
assert.match(trialScript, /--noproxy '' --proxy "socks5h:\/\/127\.0\.0\.1:17890"/)
assert.match(trialScript, /-relay-country SG/)
assert.equal(spawnSync('sh', ['-n'], { input: trialScript }).status, 0)
assert.throws(() => vpnTrial('SG; echo injected'))

const tmp = mkdtempSync(join(tmpdir(), 'dsh-vpn-'))
try {
  // Run the actual emitted build script against a disposable local Git remote.
  const cwd = join(tmp, 'work')
  const remote = join(tmp, 'remote')
  const quiet = { stdio: 'pipe' }
  execFileSync('git', ['init', '--bare', remote], quiet)
  execFileSync('git', ['init', '-b', 'topic/vpn', cwd], quiet)
  const git = (...args) => execFileSync('git', args, { cwd, ...quiet })
  git('remote', 'add', 'origin', remote)
  const path = join(cwd, '.cnb.yml')
  writeFileSync(path, gateway)
  git('add', '.cnb.yml')
  git('-c', 'user.name=test', '-c', 'user.email=test@localhost', 'commit', '-m', 'seed')
  const change = (source, enabled) => {
    const plan = planVpn(source, enabled)
    const config = buildVpnChange(source, plan, 'topic/vpn')
    assert.ok(!config.includes('originalSecret'))
    const script = parse(config).$.api_trigger[0].stages[0].script.replace('cd /workspace', 'cd .')
    execFileSync('sh', ['-c', script], { cwd, ...quiet })
    assert.equal(existsSync(path) ? readFileSync(path, 'utf8') : null, plan.output)
    return plan.output
  }
  assert.equal(change(change(gateway, true), false), gateway)
  writeFileSync(path, gateway + '# changed\n')
  assert.throws(() => change(gateway, true))
  assert.equal(readFileSync(path, 'utf8'), gateway + '# changed\n')
  rmSync(path)
  assert.equal(change(change(null, true), false), null)

  const bin = join(tmp, 'mock')
  writeFileSync(bin, `#!/usr/bin/env node
if (process.argv.slice(2).join(' ') !== 'connect -headless -relay-country SG' || process.env.OPENRUNG_PROXY_PORT!=='17890') process.exit(1)
process.on('SIGINT',()=>process.exit(0))
console.log('status: connected via Test')
setInterval(()=>{},500)
`, { mode: 0o700 })
  let ready = false
  let verified = true
  const checks = []
  let winRoute = 'inactive'
  let systemVerified = false
  const client = createOpenRung({
    install: async () => bin, probe: async () => ready, verify: async () => verified,
    route: () => ({ observe() {}, async check(repair) { checks.push(repair); return winRoute } }),
    systemRequest: async () => systemVerified,
    queryIp: async () => ({ ip: '192.0.2.1', country: 'DE' }),
  })
  try {
    await client.connect({ country: 'sg' })
    assert.throws(() => client.connect({}))
    await wait(20)
    assert.equal((await client.status()).state, 'connecting')
    ready = true
    for (let i = 0; i < 120 && (await client.status()).state !== 'unverified'; i++) await wait(25)
    // A successful HTTPS request through an explicitly specified port cannot
    // stand in for the Windows application proxy.
    const localOnly = await client.status()
    assert.equal(localOnly.httpsVerified, true)
    assert.equal(localOnly.systemProxy, 'inactive')
    assert.equal(localOnly.state, 'unverified')
    await assert.rejects(client.exitIp())
    await client.retry()
    await wait(10)
    assert.equal((await client.status()).state, 'unverified')
    winRoute = 'active'
    await client.retry(true)
    await wait(10)
    assert.deepEqual(checks, [true, false, true])
    // Settings alone cannot prove a Windows application can send HTTPS.
    assert.equal((await client.status()).state, 'unverified')
    assert.match((await client.status()).error, /系统代理的 HTTPS/)
    systemVerified = true
    await client.retry()
    await wait(10)
    assert.equal((await client.status()).state, 'connected')
    const { connectionId } = await client.status()
    assert.ok(connectionId)
    assert.deepEqual(await client.exitIp(), { ip: '192.0.2.1', country: 'DE', connectionId })
    await client.retry()
    await wait(10)
    assert.equal((await client.status()).connectionId, connectionId)
    assert.equal((await client.status()).relay, 'Test')
    verified = false
    await client.retry()
    await wait(10)
    assert.equal((await client.status()).state, 'unverified')
    verified = true
    await client.retry()
    await wait(10)
    assert.equal((await client.status()).state, 'connected')
  } finally { await client.stop() }
  for (let i = 0; i < 20 && (await client.status()).state !== 'disconnected'; i++) await wait(25)
  assert.equal((await client.status()).state, 'disconnected')
  await client.connect()
  await wait(10)
  assert.equal((await client.status()).state, 'failed')
} finally { rmSync(tmp, { recursive: true, force: true }) }
console.log('VPN OK · client lifecycle, shell commands, branch guard, market, gateway and reversible commits')
