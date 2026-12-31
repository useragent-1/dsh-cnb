// The official CLI owns the tunnel, relay selection and OS proxy restoration.
// DSH never runs a relay, binds a LAN port, or requests TUN privileges.
import { windowsLaunch } from './openrung-windows.js'
import { spawn, execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdtemp, mkdir, rename, rm, writeFile, chmod, readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { createConnection } from 'node:net'
import { createInterface } from 'node:readline'
import { promisify } from 'node:util'

const exec = promisify(execFile)
export const version = '0.5.6'
export const release = 'https://github.com/openrung/openrung/releases/download/client-v' + version
// Pinned to the upstream client-v0.5.6 SHA256SUMS (not desktop or volunteer).
export const hashes = {
  'linux-amd64': '48a729c5d6a67982a1ab2468b089eae5c90a978b6c2f925a9490775d9698d3a5',
  'linux-arm64': '6cd2577553c940fa3d4d76258e08d01f5cfc321ac5203aa415edb7860a6646a0',
  'darwin-amd64': '0c348016ea692db124e1dd646f4115ada2b214e8890a2465951815ede195a78e',
  'darwin-arm64': '6f9a19bac3a56f504402d7ccbec7c8426906438c197c40fb5d01f9e57d94ba70',
  'windows-amd64': 'a848192ec84e1cf33a6b9a9146be7ccbbd69cb2410b7d8ba7adb528141727d4e',
}
export const proxyPort = 17890
export function countryCode(input = '') {
  if (typeof input !== 'string' || !/^(?:[a-zA-Z]{2})?$/.test(input)) throw new Error('地区请填两位国家代码，留空自动选择')
  return input.toUpperCase()
}
const digest = data => createHash('sha256').update(data).digest('hex')
const windows = process.platform === 'win32'
// Windows on ARM (Windows 11) runs the official x64 release via emulation.
const target = (windows ? 'windows' : process.platform) + '-' +
  (process.arch === 'x64' || (windows && process.arch === 'arm64') ? 'amd64' : process.arch)
const executable = windows ? 'openrung-client.exe' : 'openrung-client'
const dir = join(homedir(), '.dsh', 'openrung', version, target)
const binary = join(dir, executable)

const adapterDir = join(dir, 'https-upstream-v1')
const adapter = join(adapterDir, executable)

// Only use an explicitly installed Linux adapter with an existing forward
// proxy. Never point the outer connection at the local OpenRung listener.
export function hasHttpsUpstream(env) {
  const value = env.HTTPS_PROXY || env.https_proxy
  if (!value || (env.NO_PROXY || env.no_proxy || '').trim() === '*') return false
  try {
    const url = new URL(value)
    return url.protocol === 'http:' && Number(url.port) !== proxyPort
  } catch { return false }
}

async function cached(root = dir) {
  try {
    const expected = await readFile(join(root, 'installed.sha256'), 'utf8')
    return digest(await readFile(join(root, executable))) === expected
  } catch { return false }
}

export async function installClient(signal) {
  if (!hashes[target]) throw new Error('当前系统没有官方 OpenRung 客户端')
  if (process.platform === 'linux' && hasHttpsUpstream(process.env) && await cached(adapterDir)) return adapter
  if (await cached()) return binary
  const stem = 'openrung-client-' + target
  const file = stem + (windows ? '.zip' : '.tar.gz')
  await mkdir(dir, { recursive: true, mode: 0o700 })
  const tmp = await mkdtemp(join(dir, 'install-'))
  try {
    // curl honors the host's existing HTTPS proxy even on Node 22.
    await exec(windows ? 'curl.exe' : 'curl', ['-q', '-fsSL', '--proto', '=https', '--max-time', '90',
      '--max-filesize', '67108864', '-o', file, release + '/' + file], { cwd: tmp, signal, windowsHide: true })
    const data = await readFile(join(tmp, file))
    if (digest(data) !== hashes[target]) throw new Error('客户端 SHA-256 校验失败，已取消安装')
    if (windows) {
      await exec('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
        "$ErrorActionPreference='Stop'; Expand-Archive -LiteralPath '" + file + "' -DestinationPath . -Force"],
      { cwd: tmp, windowsHide: true, signal })
    } else {
      await exec('tar', ['xf', file, stem + '/' + executable], { cwd: tmp, signal })
    }
    const source = join(tmp, stem, executable)
    await chmod(source, 0o700)
    const sum = digest(await readFile(source))
    await rename(source, binary)
    await writeFile(join(dir, 'installed.sha256'), sum, { mode: 0o600 })
    return binary
  } finally { await rm(tmp, { recursive: true, force: true }) }
}

// Explicit --noproxy overrides inherited exemptions. A working broker or a
// listening socket alone does not establish that traffic exits the relay.
export const testUrls = ['https://example.com/', 'https://www.cloudflare.com/robots.txt']
export async function verifyProxy(signal) {
  for (const url of testUrls) {
    try {
      const { stdout } = await exec(windows ? 'curl.exe' : 'curl', ['-q', '-fsS', '--max-time', '8',
        '--noproxy', '', '--proxy', 'http://127.0.0.1:' + proxyPort, '-o', windows ? 'NUL' : '/dev/null',
        '-w', '%{http_code}', url], { signal, windowsHide: true, timeout: 10000 })
      if (stdout.trim() === '200') return true
    } catch { if (signal.aborted) break }
  }
  return false
}

function listening() {
  return new Promise(resolve => {
    const socket = createConnection({ host: '127.0.0.1', port: proxyPort, timeout: 1000 })
    const finish = value => { socket.destroy(); resolve(value) }
    socket.once('connect', () => finish(true)).once('error', () => finish(false)).once('timeout', () => finish(false))
  })
}

// A direct connection refusal can be followed by a successful WSS retry.
// Keep only categories, not relay addresses, tickets or upstream credentials.
export function relayDiagnostics() {
  const failures = new Set()
  return {
    observe(line) {
      if (/^status: connected\b/.test(line)) failures.clear()
      if (/DshOpenRungConsole|Add-Type|ConstrainedLanguage|No private console/i.test(line)) failures.add('windows')
      if (/connection refused|network is unreachable|no route to host/i.test(line)) failures.add('tcp')
      if (/WSS handshake failed|WSS fallback failed/i.test(line)) failures.add('wss')
      if (/handshake|certificate/i.test(line)) failures.add('tls')
      if (/timed? out|deadline exceeded/i.test(line)) failures.add('timeout')
      if (/no (matching|usable) relays?/i.test(line)) failures.add('empty')
    },
    message(country) {
      if (failures.has('windows')) return 'Windows 无法启动 OpenRung 后台进程，请检查 PowerShell 是否允许 Add-Type 和创建控制台。'
      if (failures.has('tcp')) {
        const backup = failures.has('wss') ? '，备用 WebSocket 也未连通' : ''
        return 'DSH 主机无法直连 OpenRung 中继' + backup + '。请检查主机的出站网络。电脑和 CNB 环境可以独立连接。'
      }
      if (failures.has('empty') && country) return '当前地区没有可用的中继，请清空地区后重试。'
      if (failures.has('wss')) return 'OpenRung 备用 WebSocket 连接失败，请检查主机的 HTTPS 代理。'
      if (failures.has('tls')) return 'OpenRung 安全握手失败，请检查主机时间和证书信任设置。'
      if (failures.has('timeout')) return 'OpenRung 连接超时，请检查网络并重试。'
      return 'OpenRung 未能建立连接，请检查网络或稍后重试。'
    },
  }
}

export function createOpenRung({ install = installClient, probe = listening, verify = verifyProxy } = {}) {
  let run = null
  let lastError = ''
  const status = async () => {
    const current = run
    let state = current?.state ?? (lastError ? 'failed' : 'disconnected')
    if (state === 'connected' && !await probe()) state = 'connecting'
    if (current && ['connected', 'unverified'].includes(state) && Date.now() - current.checkedAt > 60000) {
      void check(current)
      state = 'verifying'
    }
    if (current !== run) return status()
    return { state, upstream: !!current?.upstream, checkedAt: current?.checkedAt ?? null, error: state === 'unverified'
      ? '中继已响应，但 HTTPS 验证未通过。请重试或断开。' : lastError, version, target, supported: !!hashes[target], port: proxyPort,
      country: current?.country ?? '', relay: state === 'connected' ? current.relay : '' }
  }
  async function check(session) {
    session.state = 'verifying'
    const seq = ++session.seq
    const ok = await verify(session.controller.signal).catch(() => false)
    if (session !== run || session.controller.signal.aborted || session.seq !== seq) return
    session.checkedAt = Date.now()
    session.state = ok ? 'connected' : 'unverified'
  }
  async function start(session) {
    const { signal } = session.controller
    try {
      if (await probe()) throw new Error('本机端口 17890 已占用，请先关闭其他代理实例')
      const bin = await install(signal)
      signal.throwIfAborted()
      session.state = 'connecting'
      const env = { OPENRUNG_PROXY_PORT: String(proxyPort) }
      for (const [key, value] of Object.entries(process.env)) {
        if (/^(PATH|HOME|TMP|TEMP|TMPDIR|SystemRoot|WINDIR|ProgramFiles|ComSpec|PSModulePath|PATHEXT|USERPROFILE|APPDATA|LOCALAPPDATA|PROGRAMDATA|XDG_CONFIG_HOME|XDG_CACHE_HOME|SSL_CERT_FILE|SSL_CERT_DIR|HTTPS?_PROXY|NO_PROXY|ALL_PROXY|LANG|LC_ALL)$/i.test(key)) env[key] = value
      }
      if (bin === adapter && hasHttpsUpstream(env)) {
        env.DSH_OPENRUNG_USE_HTTPS_PROXY = '1'
        session.upstream = true
      }
      const launch = windows ? windowsLaunch(bin, session.country, env) : {
        file: bin,
        args: ['connect', '-headless', ...(session.country ? ['-relay-country', session.country] : [])],
        options: { stdio: ['ignore', 'pipe', 'pipe'], env },
      }
      const child = spawn(launch.file, launch.args, launch.options)
      child.stdin?.on('error', () => {}) // The CLI may exit just before stop().
      session.child = child
      const diagnostic = relayDiagnostics()
      const lines = createInterface({ input: child.stdout })
      lines.on('line', line => {
        diagnostic.observe(line)
        const match = /^status: (\w+)(?: via (.*))?$/.exec(line)
        if (!match || signal.aborted) return
        session.seq++
        if (match[1] === 'connected') void check(session)
        else session.state = 'connecting'
        session.relay = match[2]?.slice(0, 80) ?? ''
      })
      // Don't expose raw broker responses, proxy credentials or CLI logs via the panel.
      createInterface({ input: child.stderr }).on('line', diagnostic.observe)
      await new Promise((resolve, reject) => {
        child.once('error', reject)
        child.once('close', resolve)
      })
      if (!signal.aborted) lastError = diagnostic.message(session.country)
    } catch (error) {
      if (!signal.aborted) lastError = error.cmd
        ? '获取客户端失败，请检查 GitHub 连通性、curl 和 ' + (windows ? 'PowerShell' : 'tar')
        : error.message
    } finally { if (run === session) run = null }
  }
  async function stop() {
    const session = run
    if (!session) return status()
    session.state = 'disconnecting'
    session.controller.abort()
    if (session.child?.pid && session.child.exitCode === null) {
      try {
        if (windows) session.child.stdin.end()
        else session.child.kill('SIGINT')
      } catch {
        if (run === session) throw new Error('无法发送停止信号，请检查 OpenRung 进程和系统代理')
      }
    }
    return status()
  }
  return {
    status, stop,
    retry() {
      if (!run || !['unverified', 'connected'].includes(run.state)) throw new Error('请等待中继连接完成')
      void check(run)
      return status()
    },
    connect(input = {}) {
      if (run) throw new Error('OpenRung 已在运行，请先断开')
      const country = countryCode(input.country)
      lastError = ''
      run = { state: 'installing', seq: 0, controller: new AbortController(), country }
      void start(run)
      return status()
    },
  }
}
