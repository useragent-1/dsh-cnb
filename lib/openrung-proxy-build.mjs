// Optional Linux host adapter. Run explicitly with Node, never on plugin load.
// The upstream CLI is GPL-3.0-or-later. Keep the modified binary in the local
// profile, separate from the official release and from the npm package.
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { version } from './openrung.js'

const srcHash = '0a5206ab1a1814662ea9fd43211807336a133317264adb8865d234da42dfa00a'
const hash = path => createHash('sha256').update(readFileSync(path)).digest('hex')
const tag = 'client-v' + version
const target = { x64: 'linux-amd64', arm64: 'linux-arm64' }[process.arch]
if (process.platform !== 'linux' || !target) throw new Error('该适配仅用于 Linux x64 或 arm64 主机')
const dir = join(homedir(), '.dsh', 'openrung', version, target, 'https-upstream-v1')
mkdirSync(dir, { recursive: true, mode: 0o700 })
const tmp = mkdtempSync(join(dir, 'build-'))
const cwd = join(tmp, 'openrung-' + tag)
function replace(file, from, to) {
  const path = join(cwd, file)
  const text = readFileSync(path, 'utf8')
  if (text.split(from).length !== 2) throw new Error('OpenRung 源码结构不匹配，已停止')
  writeFileSync(path, text.replace(from, to))
}

try {
  const go = process.env.DSH_OPENRUNG_GO || 'go'
  const goVersion = execFileSync(go, ['version'], { encoding: 'utf8' })
  if (!goVersion.startsWith('go version go')) throw new Error('需要 Go 1.25.5 或更高版本')
  const archive = join(tmp, 'upstream.tar.gz')
  execFileSync('curl', ['-q', '-fsSL', '--proto', '=https', '--max-time', '90',
    'https://codeload.github.com/openrung/openrung/tar.gz/refs/tags/' + tag, '-o', archive])
  if (hash(archive) !== srcHash) throw new Error('OpenRung 源码校验失败')
  execFileSync('tar', ['xzf', archive], { cwd: tmp })
  // Gorilla needs to negotiate the HTTP proxy before the standard verified
  // TLS handshake. The stock native-front custom TLS dialer runs before CONNECT.
  replace('connectcore/wss.go', '"net/http"', '"net/http"\n\t"os"')
  replace('connectcore/wss.go', 'NativeFrontNoSNI: true,',
    'NativeFrontNoSNI: os.Getenv("DSH_OPENRUNG_USE_HTTPS_PROXY") != "1" || s.currentProtector() != nil,')
  replace('wsscore/client.go', '"net/http/httptrace"', '"net/http/httptrace"\n\t"os"')
  replace('wsscore/client.go', 'dialer.Proxy = nil', `dialer.Proxy = nil
	if os.Getenv("DSH_OPENRUNG_USE_HTTPS_PROXY") == "1" && opts.SocketProtector == nil {
		dialer.Proxy = http.ProxyFromEnvironment
	}`)
  const bin = join(tmp, 'openrung-client')
  execFileSync(go, ['build', '-mod=readonly', '-trimpath', '-tags', 'with_utls,with_external_windivert',
    '-o', bin, './cmd/client'], { cwd, stdio: 'inherit' })
  const info = execFileSync(bin, ['version'], { encoding: 'utf8' })
  if (!info.includes('client/' + version)) throw new Error('客户端版本不匹配')
  chmodSync(bin, 0o700)
  writeFileSync(join(tmp, 'installed.sha256'), hash(bin), { mode: 0o600 })
  for (const file of ['openrung-client', 'installed.sha256']) renameSync(join(tmp, file), join(dir, file))
  console.log('OpenRung ' + version + ' HTTPS 上游适配已安装')
} finally { rmSync(tmp, { recursive: true, force: true }) }
