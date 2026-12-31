// Only accept stable CLI assets from the official repository. Desktop, server,
// volunteer and prerelease artifacts are never candidates.
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { chmod, mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { promisify } from 'node:util'
import baseline from './openrung-baseline.json' with { type: 'json' }

const exec = promisify(execFile)
const api = 'https://api.github.com/repos/openrung/openrung/releases'
const releases = 'https://github.com/openrung/openrung/releases/download/client-v'
const sha = buffer => createHash('sha256').update(buffer).digest('hex')
const validVersion = v => typeof v === 'string' && /^\d{1,6}\.\d{1,6}\.\d{1,6}$/.test(v)
const compare = (a, b) => a.localeCompare(b, 'en', { numeric: true })
const assetIds = { 'windows-amd64': 720998569, 'linux-amd64': 720998570, 'linux-arm64': 720998568,
  'darwin-amd64': 720998572, 'darwin-arm64': 720998576 }
const fileName = target => 'openrung-client-' + target + (target.startsWith('windows-') ? '.zip' : '.tar.gz')
const curl = process.platform === 'win32' ? 'curl.exe' : 'curl'
const common = ['-q', '-fsSL', '--proto', '=https', '--proto-redir', '=https', '--connect-timeout', '8']

export function latestClient(list, target) {
  const candidates = []
  for (const row of list) {
    const v = row.tag_name?.match(/^client-v([\d.]+)$/)?.[1]
    if (!validVersion(v) || row.draft || row.prerelease || compare(v, baseline.version) <= 0) continue
    const asset = row.assets?.find(a => a.name === fileName(target))
    if (!asset || !Number.isSafeInteger(asset.id) || !/^sha256:[a-f0-9]{64}$/.test(asset.digest)) continue
    candidates.push({ version: v, id: asset.id, hash: asset.digest.slice(7) })
  }
  return candidates.sort((a,b) => compare(b.version, a.version))[0]
}

async function lookup(target, signal) {
  const { stdout } = await exec(curl, [...common, '--max-time', '7', api + '?per_page=30'],
    { windowsHide: true, signal, timeout: 8500, maxBuffer: 4 * 1024 * 1024 })
  return latestClient(JSON.parse(stdout), target)
}

export async function downloadArchive(info, target, tmp, signal) {
  const file = fileName(target)
  const urls = [releases + info.version + '/' + file, api + '/assets/' + info.id]
  let mismatch = false
  for (const url of urls) {
    try {
      await exec(curl, [...common, '--max-time', '90', '--max-filesize', '67108864', '-H', 'Accept: application/octet-stream',
        '-o', file, url], { cwd: tmp, windowsHide: true, signal, timeout: 95000 })
      if (sha(await readFile(join(tmp, file), { signal })) === info.hash) return file
      mismatch = true
    } catch { signal.throwIfAborted() }
  }
  throw new Error(mismatch ? 'OpenRung 下载文件校验失败，已取消安装' : 'OpenRung 下载失败，请检查 GitHub 连接和 curl，再重试')
}

async function extract(file, target, tmp, exe, signal) {
  const stem = 'openrung-client-' + target
  const options = { cwd: tmp, signal, windowsHide: true, timeout: 60000 }
  if (target.startsWith('windows-')) {
    // Windows ships bsdtar with ZIP support. Older machines may lack
    // tar.exe, so fall back to .NET with absolute paths (PowerShell 5).
    try {
      await exec('tar.exe', ['-xf', file, stem + '/' + exe], options)
    } catch {
      signal.throwIfAborted()
      const script = [
        "$ErrorActionPreference='Stop'",
        'Add-Type -AssemblyName System.IO.Compression.FileSystem',
        '$zip = [IO.Compression.ZipFile]::OpenRead($env:DSH_ZIP)',
        "try { [IO.Compression.ZipFileExtensions]::ExtractToFile($zip.GetEntry('" + stem + '/' + exe + "'), $env:DSH_EXE, $true) } finally { $zip.Dispose() }",
      ].join('\n')
      await mkdir(join(tmp, stem), { recursive: true })
      await exec('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
        ...options, env: { ...process.env, DSH_ZIP: join(tmp, file), DSH_EXE: join(tmp, stem, exe) },
      })
    }
  } else {
    await exec('tar', ['xf', file, stem + '/' + exe], options)
  }
  const source = join(tmp, stem, exe)
  await chmod(source, 0o700)
  return source
}

async function load(file) {
  try { return JSON.parse(await readFile(file, 'utf8')) ?? {} } catch { return {} }
}

export function clientInstaller({ root, target, hashes, discover = lookup, download = downloadArchive, unpack = extract }) {
  const exe = target.startsWith('windows-') ? 'openrung-client.exe' : 'openrung-client'
  const folder = version => join(root, version, target)
  const file = join(root, target + '.json')
  const pinned = { version: baseline.version, id: assetIds[target], hash: hashes[target] }
  async function cached(version, expected, signal) {
    if (!validVersion(version) || !expected) return
    const path = join(folder(version), exe)
    try {
      if (sha(await readFile(path, { signal })) === expected) return { path, version }
    } catch { signal.throwIfAborted() }
  }
  return async function install(signal, progress = () => {}) {
    if (!pinned.hash) throw new Error('该系统没有官方 OpenRung 客户端')
    const state = await load(file)
    const saved = validVersion(state.version) && compare(state.version, pinned.version) > 0
      ? await cached(state.version, state.sha256, signal) : null
    const previous = saved || await cached(pinned.version, baseline.sha256[target], signal)
    if (previous && Date.now() - state.checkedAt < 86400000 && state.checkedAt <= Date.now()) return previous
    const remember = async record => {
      const temp = await mkdtemp(join(root, 'metadata-'))
      try {
        await writeFile(join(temp, 'state'), JSON.stringify(record), { mode: 0o600 })
        await rename(join(temp, 'state'), file)
      } finally { await rm(temp, { recursive: true, force: true }) }
    }
    const checkedAt = Date.now()
    progress('正在检查 OpenRung 版本')
    let latest
    try { latest = await discover(target, signal) } catch { signal.throwIfAborted() }
    if (previous && (!latest || compare(previous.version, latest.version) >= 0)) {
      await remember({ ...state, checkedAt }).catch(() => {})
      return previous
    }
    const candidates = latest ? [latest] : []
    if (!previous) candidates.push(pinned)
    for (const info of candidates) {
      const dir = folder(info.version)
      await mkdir(dir, { recursive: true, mode: 0o700 })
      const tmp = await mkdtemp(join(dir, 'install-'))
      try {
        progress('正在下载 OpenRung v' + info.version)
        const archive = await download(info, target, tmp, signal)
        progress('正在校验并安装客户端')
        const source = await unpack(archive, target, tmp, exe, signal)
        const sum = sha(await readFile(source, { signal }))
        if (info === pinned && sum !== baseline.sha256[target]) throw new Error('OpenRung 客户端校验失败')
        const path = join(dir, exe)
        signal.throwIfAborted()
        await rename(source, path)
        // Only promote an update after a real connection succeeds. On failure,
        // the next connect uses the previous client during the cooldown.
        if (previous) await remember({ ...state, checkedAt }).catch(() => {})
        return { path, version: info.version, verified: () => remember({ version: info.version, sha256: sum, checkedAt }) }
      } catch (err) {
        signal.throwIfAborted()
        if (info === pinned) throw err.cmd ? new Error('OpenRung 解压失败，请检查 PowerShell 或 tar') : err
      } finally { await rm(tmp, { recursive: true, force: true }) }
    }
    return previous
  }
}
