/** Offline checks only. Never start Docker, query a registry or call CNB. */
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setImmediate } from 'node:timers/promises'

// 这台机器可能真的跑着 dsh 并配了云网关：那会让 apply() 的巡检去连 CNB。
// 隔离 DSH_HOME，保证本套件真的离线。
process.env.DSH_HOME = mkdtempSync(join(tmpdir(), 'dsh-cnb-market-'))

import { apply } from '../lib/index.js'
import {
  readCatalog, findTemplate, planDeployment, deploymentVerdict, deployScript, parseDeployMarkers,
} from '../lib/market.js'
import { PORT_OVERRIDES } from '../lib/port-fixes.js'

const batch = []
const counts = { web: 0, service: 0, incomplete: 0, source: 0 }
for (const template of readCatalog().items) {
  if (template.kind === 'cnb-repo') { counts.source++; continue }
  const plan = planDeployment(template)
  if (template.dshTemplate) continue
  assert.equal(deploymentVerdict(plan).blocked, false, template.c)
  const script = deployScript(plan, template)
  batch.push(script)
  if (plan.serviceOnly) {
    counts.service++
    assert.doesNotMatch(script, /MARKET_URL=|wait_port /)
  } else {
    counts.web++
    assert.ok(plan.previewPorts.length, template.c)
    for (const port of plan.previewPorts) {
      assert.ok(plan.primary.command.includes(`-p 0.0.0.0:${port}:${port}/tcp`), template.c)
      assert.ok(script.includes(`wait_port ${port} &`) ||
        (script.includes(`_entry=${port}\n`) && script.includes('wait_port $_entry &')), template.c)
    }
  }
  for (const sidecar of plan.services.filter((s) => !s.primary)) {
    assert.doesNotMatch(sidecar.command, /-p 0\.0\.0\.0:/)
  }
}
// One syntax-only shell invocation for the whole catalog.
const syntax = spawnSync('sh', ['-n'], { input: batch.join('\n'), encoding: 'utf8' })
assert.equal(syntax.status, 0, syntax.stderr)
console.log('market offline plans', counts)
for (const [code, port] of PORT_OVERRIDES) {
  const plan = planDeployment(findTemplate(code))
  assert.deepEqual(plan.previewPorts, [port], code)
  assert.ok(plan.primary.command.includes(`:${port}:${port}/tcp`), code)
}
assert.equal(planDeployment(findTemplate('SZ17UB')).primary.name, 'chibisafe')

const template = {
  c: 'demo', n: 'demo',
  v: [{ k: 'DATABASE_URL' }, { k: 'OPENAI_BASE_URL' }, { k: 'PUBLIC_DOMAIN', y: 'DOMAIN' }],
  s: [
    { n: 'pg', i: 'postgres:17', p: [{ p: 5432, t: 'TCP' }] },
    { n: 'demo', i: 'example/demo', p: [{ p: 8080, t: 'HTTP' }, { p: 8081, t: 'HTTP' }, { p: 12, t: 'UDP' }] },
  ],
}
const plan = planDeployment(template, { dbPassword: 'app-db-pass', env: { POSTGRES_PASSWORD: 'not-the-db-pass' } })
assert.equal(plan.services[0].env.POSTGRES_PASSWORD, 'app-db-pass')
assert.equal(plan.primary.env.DATABASE_URL, 'postgres://app:app-db-pass@pg:5432/app')
assert.equal(plan.primary.env.OPENAI_BASE_URL, undefined)
assert.deepEqual(plan.admin.deferred, ['PUBLIC_DOMAIN'])
// Only the synthetic fixture above runs through a stub shell. No catalog commands execute.
function simulate(code, state = 'running') {
  const script = deployScript(plan, template).replace('cd /workspace', ':').replace('mkdir -p /workspace/.data', ':')
  const run = spawnSync('sh', ['-e'], {
    input: `
exec 3>&1
docker() {
  case "$1" in
    inspect) echo ${state};;
    run) echo "$@" >&3;;
  esac
}
sleep() { :; }
curl() { case "$*" in *:8080/*) echo 503;; *) echo ${code};; esac; }
${script}`,
    env: { PATH: '/usr/bin:/bin', CNB_BUSINESS_ID: 'mock' }, encoding: 'utf8',
  })
  assert.equal(run.status, state === 'running' && code < 500 ? 0 : 1, run.stderr)
  if (state === 'running') assert.match(run.stdout, /PUBLIC_DOMAIN=https:\/\/mock-8080.cnb.run/)
  return run.stdout.split('\n')
}
const mixed = simulate(401)
const pending = simulate(502)
assert.deepEqual(parseDeployMarkers(mixed).urls, ['https://mock-8081.cnb.run'])
assert.deepEqual(parseDeployMarkers(pending).urls, [])
assert.match(parseDeployMarkers(simulate(200, 'exited')).error, /容器 pg/)

// A slow or failed second DB must not be hidden by a healthy web page.
const multi = { ...template, s: [...template.s, { n: 'cache', i: 'redis:7' }, { n: 'analytics', i: 'clickhouse/clickhouse-server:24' }] }
const multiPlan = planDeployment(multi)
const multiScript = deployScript(multiPlan, multi).replace('cd /workspace', ':').replace('mkdir -p /workspace/.data', ':')
assert.ok(multiScript.indexOf('docker run -d --name analytics') < multiScript.indexOf('MARKET_WAIT=pg'))
assert.ok(multiScript.indexOf('MARKET_WAIT=analytics') < multiScript.indexOf('wait "$_db_pid_0"'))
assert.equal(multiScript.match(/_db_deadline=/g).length, 1)
for (const blocked of [false, true]) {
  const run = spawnSync('sh', ['-e'], {
    input: `
exec 3>&1
docker() {
  case "$1" in
    inspect) echo running;;
    run) echo "STARTED=$4" >&3;;
    exec) if [ "$2" = cache ]; then echo PONG; fi
          if [ "$2" = analytics ]; then return ${blocked ? 1 : 0}; fi;;
  esac
}
date() { echo 0; }
sleep() { _db_deadline=0; }
curl() { echo 200; }
${multiScript}`,
    env: { PATH: '/usr/bin:/bin', CNB_BUSINESS_ID: 'mock' }, encoding: 'utf8', timeout: 4000,
  })
  assert.equal(run.status, blocked ? 1 : 0, run.stderr)
  const events = parseDeployMarkers(run.stdout.split('\n'))
  assert.deepEqual(events.waits, ['pg', 'cache', 'analytics'])
  assert.equal(run.stdout.includes('STARTED=demo'), !blocked)
  if (blocked) {
    assert.match(events.error, /analytics/)
    assert.deepEqual(events.failures.map((f) => f.service), ['analytics'])
    assert.deepEqual(events.urls, [])
  } else assert.equal(events.ready, true)
}

const originalFetch = globalThis.fetch
let logs = []
let manifest = 404
const requests = []
const json = (status, data) => new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } })
globalThis.fetch = async (url, init) => {
  const target = String(url)
  requests.push([target, init?.method ?? 'GET'])
  if (target.includes('/token?')) return json(200, { token: 'fake' })
  if (target.includes('/manifests/')) return json(manifest, { manifests: [{ platform: { os: 'linux', architecture: 'arm64' } }] })
  if (target.includes('/-/build/logs/stage/')) return json(200, { content: logs })
  return json(200, {})
}
try {
  const credentials = { async readRecord() { return { kind: 'grant', payload: { token: 'test' } } } }
  const api = apply({ effect(fn) { fn(); return () => {} }, get(key) { if (key === 'credentials') return credentials }, inject() {} }, {})
  const op = (key, input) => api.runOperation('market.' + key, input)
  async function job(key, input) {
    const { job: id } = await op(key, input)
    for (let i = 0; i < 40; i++) {
      await setImmediate()
      const view = await op('job', { id })
      if (view.state !== 'running') return view
    }
    assert.fail('unexpected long-running job')
  }
  const blocked = await job('deploy', { code: '0KU523' })
  assert.match(blocked.error, /模板目录里没有 0KU523/)
  assert.equal(requests.length, 0)
  const detail = await op('detail', { code: 'SX7RWH' })
  assert.equal(detail.deployable, false)
  assert.equal(detail.services[0].ports[0].p, 8765)
  assert.match((await job('deploy', { code: 'SX7RWH' })).error, /404/)
  manifest = 200
  assert.match((await job('deploy', { code: 'SX7RWH' })).error, /amd64/)
  manifest = 429
  const unknown = await op('detail', { code: 'UWW8XI' })
  assert.equal(unknown.deployable, true)
  assert.ok(unknown.imageCheck.unknown > 0)
  assert.ok(requests.some(([url]) => url.includes('/v2/tensorchord/pgvecto-rs/manifests/sha256:')))
  assert.ok(requests.every(([url, method]) => method === 'GET' && !url.includes('cnb.cool')))
  const refresh = async (lines) => {
    logs = lines
    const view = await job('refresh', { repo: 'mock/example', sn: 'mock', businessId: 'mock', waitMs: 1000 })
    assert.equal(view.state, 'done', view.error)
    return view.result
  }
  assert.equal((await refresh(pending)).ok, false)
  // Older generated scripts printed a URL and READY even for a pending port.
  assert.equal((await refresh(['MARKET_PORT_PENDING=8080', 'MARKET_READY=1', 'MARKET_URL=https://mock-8080.cnb.run'])).ok, false)
  assert.deepEqual((await refresh(mixed)).urls, ['https://mock-8081.cnb.run'])
  const remapped = await refresh(['MARKET_REPAIR=port:app', 'MARKET_REMAP=8080:18080',
    'MARKET_PORT=18080', 'MARKET_PORT_OK=18080', 'MARKET_URL=https://mock-18080.cnb.run', 'MARKET_READY=1'])
  assert.equal(remapped.ok, true)
  assert.deepEqual(remapped.urls, ['https://mock-18080.cnb.run'])
  assert.match(remapped.repairs[0], /备用端口/)
  const raw = await refresh(['MARKET_SERVICE_RUNNING=1', 'MARKET_READY=1'])
  assert.equal(raw.ok, true)
  assert.deepEqual(raw.urls, [])
  assert.equal((await refresh(['MARKET_ERROR=missing', ...mixed])).ok, false)
  assert.ok(requests.every(([, method]) => method === 'GET'))
} finally {
  globalThis.fetch = originalFetch
}

// --- 同一仓库有旧环境时，采集必须按当前 sn 纠正 business_id -----------------
//
// 实测事故：仓库里已有一个已关闭的历史环境（旧 business_id），新环境启动后
// `workspace/list` 返回的新旧两行里取到了旧行前缀，于是公网探测一直打旧地址
// 得到 HTTP 500 —— 新环境明明已监听 8801。这里钉住：传入的旧 businessId 会被
// 当前 sn 对应行的 business_id 覆盖，且只探测新前缀。
{
  const originalFetch2 = globalThis.fetch
  const requests2 = []
  const json2 = (status, data) => new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } })
  globalThis.fetch = async (url, init) => {
    const target = String(url)
    requests2.push(target)
    if (target.includes('/token?')) return json2(200, { token: 'fake' })
    if (target.includes('/workspace/list')) {
      return json2(200, { list: [
        { slug: 'mock/example', sn: 'new-sn', status: 'running', business_id: 'newbiz' },
        { slug: 'mock/example', sn: 'old-sn', status: 'closed', business_id: 'oldbiz' },
      ] })
    }
    if (target.includes('/-/build/logs/stage/')) {
      return json2(200, { content: ['MARKET_PORT=8080', 'MARKET_PORT_OK=8080', 'MARKET_URL=https://oldbiz-8080.cnb.run', 'MARKET_READY=1'] })
    }
    if (target.includes('-8080.cnb.run')) {
      const host = new URL(target).host
      return new Response(host.startsWith('oldbiz-') ? 'bad gateway' : 'ok', { status: host.startsWith('oldbiz-') ? 500 : 200 })
    }
    return json2(200, {})
  }
  try {
    const credentials = { async readRecord() { return { kind: 'grant', payload: { token: 'test' } } } }
    const api = apply({ effect(fn) { fn(); return () => {} }, get(key) { if (key === 'credentials') return credentials }, inject() {} }, {})
    const op = (key, input) => api.runOperation('market.' + key, input)
    const { job: id } = await op('refresh', { repo: 'mock/example', sn: 'new-sn', businessId: 'oldbiz', waitMs: 1500 })
    let view = null
    for (let i = 0; i < 80; i++) {
      await setImmediate()
      view = await op('job', { id })
      if (view.state !== 'running') break
    }
    assert.equal(view?.state, 'done', view?.error)
    assert.equal(view.result.ok, true, '新环境应被判定可用')
    assert.deepEqual(view.result.urls, ['https://newbiz-8080.cnb.run'], '地址必须来自当前 sn 的 business_id')
    assert.equal(view.result.businessId, 'newbiz')
    assert.ok(!requests2.some((target) => target.includes('oldbiz-8080.cnb.run')), '不能探测旧环境前缀')
  } finally {
    globalThis.fetch = originalFetch2
  }
}
