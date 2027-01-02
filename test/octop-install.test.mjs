import assert from 'node:assert/strict'
import { setImmediate } from 'node:timers/promises'
import { createDesktop } from '../lib/octop-desktop.js'
import { createOctopWorkspace } from '../lib/octop-workspace.js'
import { octopStage } from '../lib/octop.js'

const stage = octopStage('a'.repeat(64))
assert.match(stage, /for image in [^\n]*octop:1\.0\.3-full .*ghcr.io\/tencentcloud\/octop:1\.0\.3-full/)
assert.match(stage, /--shm-size=1g/)
const space = { sn: 'first' }
const start = { command: 'desktopInstall', sn: space.sn }
const poll = { command: 'desktop', sn: space.sn }
let ready = false, installs = 0
const request = async route => {
  if (route === 'desktop/status') return Response.json(ready
    ? { ok: true, setup_state: 'ready', display: ':99' }
    : { ok: false, desktop_supported: true, setup_state: 'needs_start' })
  if (route === 'desktop/install') {
    installs++
    return new Response('data:{"log":"starting"}\r\n\r\ndata: {"done":true,"success":true}\n\n')
  }
  return Response.json([])
}
const actions = []
const api = { request, desktopInstall: async action => {
  actions.push(action)
  return { busy: true, line: '正在启动远程桌面', elapsed: 7, password: 'secret' }
} }
const desktop = createDesktop()
await assert.rejects(desktop(space, { ...start, sn: 'other' }, api), /工作区已变更/)
assert.equal((await desktop(space, start, api)).busy, true)
// New DSH instance can recover the running cloud install without submitting it again.
const resumed = await createDesktop()(space, poll, api)
assert.equal(resumed.elapsed, 7)
assert.equal(resumed.password, undefined)
assert.deepEqual(actions, ['start', 'status'])
await assert.rejects(desktop(space, start, { request, desktopInstall: async () => { throw Error('timeout') } }), /timeout/)
assert.equal(installs, 0)
const legacy = { request, desktopInstall: async () => { throw Object.assign(new Error(), { status: 404 }) } }
await desktop(space, start, legacy)
await setImmediate()
const missing = await desktop(space, poll, legacy)
assert.equal(missing.failed, true)
assert.equal(missing.busy, false)
assert.match(missing.line, /未检测到/)
assert.equal(installs, 1)
ready = true
assert.equal((await desktop(space, poll, legacy)).ready, true)
assert.equal((await desktop(space, start, api)).ready, true)
assert.deepEqual(actions, ['start', 'status'])
const browser = createOctopWorkspace({ request: async () => ({
  state: 'error', seq: 9, line: 'Chromium 安装失败', installFailed: true, token: 'secret'
}) })
const result = await browser(space, { sn: space.sn, command: 'browser', action: 'watch' })
assert.equal(result.installFailed, true)
assert.equal(result.line, 'Chromium 安装失败')
assert.equal(result.token, undefined)
console.log('Octop installation, reconnect, verification and legacy fallback OK')
