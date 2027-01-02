import { createHash, randomBytes } from 'node:crypto'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { gzipSync } from 'node:zlib'
import { join } from 'node:path'
import { CnbError } from './cnb-client.js'
import { countryCode, version, testUrls } from './openrung.js'
import { proxyEnv } from './vpn-scripts.js'
import { gatewayStage } from './market-gateway.js'
import { DSH_MODELS } from './dsh-template.js'
import { taskView } from './npc-tasks.js'

export const digest = text => createHash('sha256').update(text).digest('hex')

// Only the digest goes into .cnb.yml. No DSH or CNB login token enters Docker.
export function octopStage(hash, region = null) {
  if (!hash) return ''
  if (!/^[a-f0-9]{64}$/.test(hash)) throw new CnbError('Octop 连接配置无效')
  // Octop has its own loopback. Use the already verified CLI in that
  // namespace without exposing a proxy port on the Docker bridge.
  let bootstrap = ''
  let copyClient = ''
  if (region !== null) {
    const bypass = proxyEnv.NO_PROXY + ',market-cnb-ai'
    const env = { ...proxyEnv, NO_PROXY: bypass, no_proxy: bypass }
    bootstrap = readFileSync(new URL('./octop-proxy.py', import.meta.url), 'utf8') +
      `\nimport sys\nif sys.argv[1:2] != ["run"]:\n    start_openrung("${countryCode(region)}", ${JSON.stringify(env)}, ${JSON.stringify(testUrls)})\n`
    copyClient = `docker cp "$HOME/.dsh/openrung/cloud-${version}/openrung-client" dsh-cnb-octop:/tmp/dsh-openrung\n            `
  }
  const runtime = gzipSync(bootstrap + readFileSync(new URL('./octop-runtime.py', import.meta.url), 'utf8')).toString('base64')
  return `        - name: Octop + CNB NPC
          script: |
            set -eu
            docker network inspect dsh-octop >/dev/null 2>&1 || docker network create dsh-octop
            ${gatewayStage('dsh-octop').replaceAll('\n', '\n            ')}
            echo '${runtime}' | base64 -d | gzip -d > /tmp/dsh-octop.py
            # The plain version tag is lite. Prefer preinstalled Chromium + TigerVNC.
            for image in ghcr.nju.edu.cn/tencentcloud/octop:1.0.3-full ghcr.io/tencentcloud/octop:1.0.3-full \\
                         ghcr.nju.edu.cn/tencentcloud/octop:1.0.3 ghcr.io/tencentcloud/octop:1.0.3 python:3.12; do
              case "$image" in *-full) wait_sec=600 ;; *) wait_sec=240 ;; esac
              if docker image inspect "$image" >/dev/null 2>&1 || timeout "$wait_sec" docker pull "$image"; then break; fi
            done
            docker image inspect "$image" >/dev/null
            echo "Octop image: $image"
            docker rm -f dsh-cnb-octop >/dev/null 2>&1 || true
            docker create --name dsh-cnb-octop --network dsh-octop --restart unless-stopped --init --shm-size=1g \\
              -p 8088:8088 -p 8797:8797 -v dsh-cnb-octop-data:/data \\
              -e HOME=/data -e OCTOP_HOME=/data/.octop -e DSH_CLOUD_MODELS=${DSH_MODELS.join(',')} \\
              -e DSH_NPC_HASH=${hash} --entrypoint python "$image" -u /tmp/dsh-octop.py
            ${copyClient}docker cp /tmp/dsh-octop.py dsh-cnb-octop:/tmp/dsh-octop.py
            keyfile=$(mktemp)
            printf '%s' "$_market_key" > "$keyfile"
            docker cp "$keyfile" dsh-cnb-octop:/tmp/dsh-cloud-key
            rm -f "$keyfile"
            docker start dsh-cnb-octop
            for i in $(seq 1 180); do
              if curl -fsS http://127.0.0.1:8088/api/health 2>/dev/null; then exit 0; fi
              sleep 5
            done
            echo 'Octop startup timed out. Check docker logs dsh-cnb-octop in WebIDE.'
            exit 1
`
}

function key(root, repo, create) {
  const path = join(root, digest(repo) + '.octop-key')
  if (create && !existsSync(path)) writeFileSync(path, randomBytes(32).toString('hex'), { mode: 0o600, flag: 'wx' })
  if (!existsSync(path)) throw new CnbError('Octop 连接密钥缺失，请重新保存工作区设置')
  return readFileSync(path, 'utf8')
}

export function octopSettings(root, repo) {
  return { octopHash: digest(key(root, repo, true)) }
}

// Octop 1.0.3 asks its default provider (NPC) for a thread title even
// when the chat model is cnb-cloud. Handle only the stock title request.
// Older running workspaces send the same rendered two-message prompt.
function localTitle(prompt) {
  const rows = prompt.split('\n')
  if (rows.length !== 4 || rows[2] !== '对话记录：') return
  try {
    const [role, instruction] = JSON.parse(rows[1])
    const [author, request] = JSON.parse(rows[3])
    if (role !== 'system' || !instruction.startsWith('你为聊天会话撰写简短标题。') ||
        author !== 'user' || !request.includes('首次消息写一个会话标题')) return
    return request.split('\n---\n')[1]?.split('\n')[0].trim().slice(0, 32) || '新对话'
  } catch { return }
}

export function createOctopRelay(host, root) {
  const pending = new Set()
  async function request(space, op, payload) {
    if (!space.enabled || !space.octop || space.status !== 'running' || !/^[a-zA-Z0-9-]+$/.test(space.businessId || '')) {
      throw new CnbError('Octop 工作区尚未就绪')
    }
    const token = key(root, space.repo, false)
    if (digest(token) !== space.octopHash) throw new CnbError('Octop 连接密钥不匹配')
    const url = 'https://' + space.businessId + '-8797.cnb.run/' + op
    let response
    try {
      response = await fetch(url, {
        method: 'POST', redirect: 'error', signal: AbortSignal.timeout(10000),
        headers: { 'content-type': 'application/json', authorization: 'Bearer ' + token },
        body: JSON.stringify(payload),
      })
    } catch (error) {
      throw new CnbError(error.name === 'TimeoutError' ? '连接 Octop 超时，请检查云环境和网络'
        : '无法连接 Octop，请检查工作区和本机代理能否访问 cnb.run')
    }
    if (response.status === 409) throw new CnbError('Octop 正在处理上一个请求', { status: 409 })
    if (!response.ok) throw new CnbError('Octop 连接失败（HTTP ' + response.status + '）', { status: response.status })
    try { return await response.json() }
    catch { throw new CnbError('Octop 返回的内容不完整，请检查工作区连接') }
  }

  async function poll(session, space, api, { readinessOnly = false } = {}) {
    if (pending.has(space) || !space.businessId || space.sn === space.pendingSn) return
    pending.add(space)
    const sn = space.sn
    // CNB can start forwarding the port before Octop is listening. Only
    // readiness probes get a grace period, never task or credential requests.
    const starting = !space.octopReadyOnce && space.octopPhase !== 'ready'
    let probing = true
    try {
      const data = await request(space, 'poll', {})
      probing = false
      if (space.sn !== sn || !space.enabled || !space.octop || await host.owner() !== session.owner) return
      const { job, phase } = data
      if (!['starting', 'initializing', 'installing', 'loading', 'ready'].includes(phase)) throw new Error()
      if (phase === 'ready' || !starting) space.octopReadyOnce = true
      delete space.octopRetrySince
      space.parallelChats = data.parallelChats === true
      space.octopPhase = phase
      space.octopIssue = null
      space.octopSeen = Date.now()
      if (!job || readinessOnly) return
      if (!/^[a-f0-9]{32}$/.test(job.id) || typeof job.prompt !== 'string' || job.prompt.length > 32000) throw new Error()
      const done = value => request(space, 'poll', { id: job.id, ...value })
      const title = localTitle(job.prompt)
      if (title) return await done({ reply: title })
      if (space.octopJob?.id !== job.id) {
        // Record intent before starting a billable build. Never replay a timed out start.
        space.octopJob = { id: job.id, state: 'queued' }
        session.save()
        try {
          const task = await host.dispatch({
            repo: space.repo, branch: 'main', npcSlug: 'npc/WorkBuddyCode', npcRole: space.model,
            title: 'Octop · ' + job.id.slice(0, 10), prompt: job.prompt, octop: true,
          }, api, session.owner)
          Object.assign(space.octopJob, { taskId: task.id, log: task.buildUrl })
          session.save()
        } catch {
          space.octopJob.state = 'failed'
          await done({ error: 'NPC 派发失败，请检查组织额度和权限' })
        }
        return
      }
      const link = space.octopJob
      const record = host.tasks.get(link.taskId)
      if (!record || record.repo !== space.repo || record.owner !== session.owner) {
        link.state = 'failed'
        await done({ error: 'NPC 记录不可用，请查看 DSH 的 NPC 页' })
        return
      }
      const task = taskView(host.tasks.update(record.id, await host.progress(record, api), record))
      link.state = task.status
      link.percent = task.percent
      link.stage = task.currentStage?.name ?? null
      if (task.status === 'succeeded') {
        const reply = task.result?.reply || task.result?.draft
        if (!reply && (link.retries = (link.retries || 0) + 1) < 5) return
        await done(reply ? { reply } : { error: 'NPC 未返回正文，请查看构建日志' })
      } else if (['failed', 'canceled'].includes(task.status)) {
        await done({ error: task.status === 'failed' ? 'NPC 执行失败，请查看构建日志' : 'NPC 已取消' })
      }
    } catch (error) {
      if (space.sn === sn && space.enabled && space.octop && space.status === 'running' && space.pendingSn !== sn) {
        if (!starting) space.octopReadyOnce = true
        if (probing && starting && [500, 502, 503, 504].includes(error.status)) {
          space.octopRetrySince ??= Date.now()
          if (Date.now() - space.octopRetrySince < 180000) {
            space.octopPhase ||= 'starting'
            space.octopIssue = null
            return
          }
        } else {
          delete space.octopRetrySince
        }
        space.octopPhase = 'connecting'
        space.octopIssue = error instanceof CnbError ? error.message : '正在连接 Octop，请检查环境日志'
      }
    } finally {
      pending.delete(space)
    }
  }
  return { poll, request, credentials: space => request(space, 'credentials', {}) }
}
