// Run the generated stage against deterministic Docker and HTTP stand-ins only.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { deployScript, planDeployment, parseDeployMarkers, findTemplate, deploymentVerdict } from '../lib/market.js'
import { checkPreview, previewCandidates, previewHistory } from '../lib/market-preview.js'

function run(mode, image = 'example/web', policy = {}) {
  const template = { c: 'TEST', n: 'web', v: [{ k: 'PUBLIC_DOMAIN', y: 'DOMAIN' }], s: [{ n: 'svc', i: image, p: [{ p: 8080, t: 'HTTP' }] }] }
  if (mode.startsWith('migration')) template.s.push({ n: 'migrate', i: 'example/migrate', p: [] })
  const plan = planDeployment(template, { env: { SOME_VALUE: "a b'c $HOME" } })
  const stage = deployScript(plan, template, policy).replace('cd /workspace', 'cd "$TMP"').replace('mkdir -p /workspace/.data', ':')
  const tmp = mkdtempSync(join(tmpdir(), 'market-recovery-'))
  try {
    const result = spawnSync('sh', ['-e'], {
      cwd: tmp, timeout: 4000, encoding: 'utf8', env: { TMP: tmp, MODE: mode, PATH: '/usr/bin:/bin', CNB_BUSINESS_ID: 'example' },
      input: `
sleep() { echo "$1" >> delays; }
docker() {
  case "$1" in
    run)
      echo "$@" >> runs
      case "$MODE" in
        auth) echo "401 Unauthorized password=private"; return 1;;
        offline) echo 'TLS handshake timeout'; return 1;;
        flaky) if [ ! -f retry ]; then touch retry; echo 'connection reset'; return 1; fi;;
        occupied) case "$*" in *0.0.0.0:8080:8080*) touch created; echo 'port is already allocated'; return 1;; esac;;
        command) case "$*" in *--appendonly*) touch created; echo 'exec: "--appendonly": executable file not found in $PATH'; return 1;; esac;;
      esac
      touch started;;
    inspect)
      case "$*" in *State.ExitCode*)
        case "$MODE" in migration) echo exited:0;; migrationTimeout) echo running:0;; *) echo exited:1;; esac
        return;;
      esac
      if [ -f started ]; then
        if [ "$MODE" = reconnect ] && [ ! -f restarted ]; then echo restarting; else echo running; fi
      elif [ -f created ]; then
        case "$*" in *State.Status*) echo created;; *) echo sha256:dummy;; esac
      else return 1; fi;;
    port) if [ "$MODE" = occupied ]; then echo '0.0.0.0:18080'; fi;;
    image) echo '["/entrypoint.sh"]';;
    logs) echo 'ECONNREFUSED';;
    restart) echo restart >> restarted;;
  esac
}
curl() {
  if [ "$MODE" = occupied ]; then case "$*" in *:18080/*) echo 200;; *) echo 503;; esac; return; fi
  if [ "$MODE" = slow ] && [ ! -f restarted ]; then echo 503; else echo 200; fi
}
${stage}`,
    })
    assert.equal(result.status, ['auth', 'offline', 'migrationFail', 'migrationTimeout'].includes(mode) ? 1 : 0, result.stderr + result.stdout)
    assert.doesNotMatch(result.stdout, /password=private/)
    const events = parseDeployMarkers(result.stdout.split('\n'))
    const runs = readFileSync(join(tmp, 'runs'), 'utf8').trim().split('\n')
    if (mode === 'slow' || mode === 'reconnect') assert.equal(readFileSync(join(tmp, 'restarted'), 'utf8'), 'restart\n')
    if (policy['retry-pull']) assert.equal(readFileSync(join(tmp, 'delays'), 'utf8'), '5\n10\n')
    if (policy.reconnect) assert.equal(readFileSync(join(tmp, 'delays'), 'utf8'), '8\n')
    return { events, runs }
  } finally {
    rmSync(tmp, { recursive: true, force: true })
  }
}
const migrated = run('migration')
assert.match(migrated.runs[0], /--name migrate --restart no/)
assert.equal(migrated.runs.length, 2)
assert.equal(migrated.events.ready, true)
for (const mode of ['migrationFail', 'migrationTimeout']) {
  const stopped = run(mode)
  assert.equal(stopped.runs.length, 1)
  assert.match(stopped.events.error, /未自动重跑/)
  assert.deepEqual(stopped.events.urls, [])
}
const clean = run('healthy')
assert.equal(clean.events.ready, true)
assert.equal(clean.events.repairs, undefined)
const failed = run('auth')
assert.equal(failed.runs.length, 1)
assert.match(failed.events.blocker, /权限/)
assert.equal(failed.events.ready, undefined)
for (const [mode, issue] of [['offline', 'retry-pull'], ['reconnect', 'reconnect']]) {
  const learned = run(mode, undefined, { [issue]: true })
  assert.deepEqual(learned.events.actions[0], { issue, slow: true })
  assert.match(learned.events.repairs[0], /按经验/)
}
const offline = run('offline')
assert.equal(offline.runs.length, 3)
assert.equal(offline.events.repairs.length, 2)
assert.deepEqual(offline.events.urls, [])
const flaky = run('flaky')
assert.equal(flaky.runs.length, 2)
assert.equal(flaky.runs[0], flaky.runs[1])
assert.equal(flaky.events.ready, true)
const occupied = run('occupied')
assert.equal(occupied.runs.length, 2)
assert.match(occupied.runs[1], /PUBLIC_DOMAIN=https:\/\/example-18080.cnb.run/)
assert.match(occupied.runs[1], /0.0.0.0:18080:8080\/tcp/)
assert.deepEqual(occupied.events.remap, { from: '8080', to: '18080' })
assert.deepEqual(occupied.events.urls, ['https://example-18080.cnb.run'])
const fallback = run('command', 'redis:7')
assert.equal(fallback.runs.length, 2)
assert.equal(fallback.runs[0], fallback.runs[1] + ' --appendonly yes')
assert.match(fallback.runs[1], /SOME_VALUE=a b'c \$HOME/)
assert.equal(fallback.events.ready, true)
assert.match(fallback.events.repairs[0], /默认启动命令/)
for (const mode of ['reconnect', 'slow']) {
  const result = run(mode)
  assert.equal(result.events.repairs.length, 1)
  assert.deepEqual(result.events.portOk, ['8080'])
}

const url = 'https://example-8080.cnb.run'
const pause = async () => {}
let counter = 0
const recovered = await checkPreview(url, async () => new Response(null, { status: ++counter === 1 ? 503 : 200 }), pause)
assert.equal(recovered.ok, true)
assert.equal(recovered.retried, true)
counter = 0
const blocked = await checkPreview(url, async () => { counter++; return new Response(null, { status: 403 }) }, pause)
assert.equal(blocked.ok, false)
assert.equal(counter, 1)
assert.deepEqual(previewCandidates('example', ['8080'], ['https://other-8080.cnb.run', 'http://localhost:8080']), [url])
assert.equal((await checkPreview(url, async () => Response.redirect('https://other.test/'), pause)).ok, false)
assert.equal((await checkPreview(url, async () => { throw Error('offline') }, pause)).ok, false)
const old = { ready: true, urls: [url], harvest: { portPending: ['51821', '51820'], portOk: [] } }
assert.deepEqual(previewHistory(old, null, true).urls, [])
for (const code of ['PB14XB', 'WNSZA0']) {
  const wg = planDeployment(findTemplate(code), { env: { PASSWORD_HASH: 'test' } })
  assert.match(deploymentVerdict(wg).reason, /UDP/)
  assert.doesNotMatch(wg.primary.command, /PASSWORD_HASH/)
}
const langfuse = planDeployment(findTemplate('3A2V0I'))
const redis = langfuse.services.find((service) => service.name === 'redis')
assert.equal(redis.env.REDIS_ARGS, '--appendonly yes')
assert.deepEqual(redis.args, [])
console.log('market recovery OK')
