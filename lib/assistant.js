import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { createWorkspaceGuard } from './workspace-guard.js'
import { isAccountId } from './accounts.js'
import { CnbError, message } from './cnb-client.js'
import { DEFAULT_MODEL_ID, MODEL_CHOICES } from './model-catalog.js'
import { HOT_NPCS } from './hot-npcs.js'
import { taskView } from './npc-tasks.js'

const npcSlug = 'npc/WorkBuddyCode'
const roles = HOT_NPCS.find(npc => npc.slug === npcSlug).roles
const models = MODEL_CHOICES.filter(item => roles.includes(item.id)).map(({ id, label }) => ({ id, label }))
const finished = status => ['succeeded', 'failed', 'canceled'].includes(status)
const now = () => new Date().toISOString()
const port = 8796

// The NPC runs in a CNB build. Share committed work without overwriting WebIDE edits.
const workspaceService = `import http from 'node:http'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
const run = promisify(execFile)
const git = async (...args) => (await run('git', args, {
  cwd: '/workspace', timeout: 25000, env: { ...process.env, GIT_TERMINAL_PROMPT: '0' }
})).stdout.trim()
let state = 'starting'
async function sync() {
  try {
    if (await git('branch', '--show-current') !== 'main' || await git('status', '--porcelain')) {
      state = 'edited'
    } else {
      await git('fetch', 'origin', 'main')
      await git('merge', '--ff-only', 'FETCH_HEAD')
      state = 'synced'
    }
  } catch {
    state = 'pending'
  } finally {
    setTimeout(sync, 60000)
  }
}
http.createServer((req, res) => {
  res.setHeader('cache-control', 'no-store')
  if (req.method !== 'GET' || req.url !== '/health') return res.writeHead(404).end()
  res.end('dsh-assistant:' + state)
}).listen(${port}, '0.0.0.0')
void sync()
`

export function workspaceYaml({ cpus, hours }) {
  if (!Number.isInteger(cpus) || cpus < 1 || cpus > 64 ||
      !Number.isInteger(hours) || hours < 1 || hours > 18) {
    throw new CnbError('请选择 1–64 核和 1–18 小时的保活时长')
  }
  return `# Managed by DSH Assistant
$:
  vscode:
    - runner:
        cpus: ${cpus}
      docker:
        image: cnbcool/default-dev-env:latest
      services:
        - name: vscode
          options:
            keepAliveTimeout: ${hours}h
        - docker
      stages:
        - name: Assistant workspace
          script: |
            set -eu
            cd /workspace
            echo '${Buffer.from(workspaceService).toString('base64')}' | base64 -d > /tmp/dsh-assistant.mjs
            setsid node /tmp/dsh-assistant.mjs </dev/null >/tmp/dsh-assistant.log 2>&1 &
            for i in $(seq 1 20); do
              if curl -fsS http://127.0.0.1:${port}/health; then exit 0; fi
              sleep 1
            done
            exit 1
`
}

function promptFor(thread, text) {
  const recent = (thread?.turns ?? []).filter(turn => turn.status === 'succeeded').slice(-6)
    .map(turn => ({ user: turn.text.slice(0, 1500), assistant: turn.reply.slice(0, 2500) }))
  return [
    '你是 DSH 工作助理。请根据本轮需求直接回答或在当前仓库完成工作，汇报结果、验证情况及产物相对路径。',
    '本仓库 main 与用户的 WebIDE 工作区同步。需要交付文件时，测试后仅提交本次相关文件并推送 main，不要强推。普通问答不用提交。',
    '保留 .cnb.yml 和用户已有工作，不泄露凭据。用户未授权的对外发布、删除或计费操作请先说明。',
    recent.length ? '此前对话供参考：' + JSON.stringify(recent) : '',
    '本轮要求：' + text,
  ].filter(Boolean).join('\n')
}

export function createAssistant(host) {
  const sessions = new Map()
  const root = host.home && join(host.home, 'dsh-cnb', 'assistant')
  const defaults = { cpus: 2, hours: 18, keepAlive: true, model: DEFAULT_MODEL_ID }

  function load(owner) {
    if (!root || !isAccountId(owner)) throw new CnbError('请先登录 CNB')
    if (sessions.has(owner)) return sessions.get(owner)
    const file = join(root, owner + '.json')
    const data = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : { spaces: [], selected: null }
    const session = { data, owner, busy: new Set(), guards: new Map(), save() {
      mkdirSync(root, { recursive: true, mode: 0o700 })
      const tmp = file + '.' + randomUUID()
      writeFileSync(tmp, JSON.stringify(data), { mode: 0o600, flag: 'wx' })
      renameSync(tmp, file)
    } }
    sessions.set(owner, session)
    return session
  }

  function view(session, org) {
    const space = session.data.spaces.find(item => item.org === org)
    return {
      owner: session.owner, defaults, models, org: org ?? null,
      configured: session.data.spaces.map(({ org, enabled, keepAlive }) => ({ org, enabled, keepAlive })),
      space: space ? { ...space, busy: session.busy.has(org), repoUrl: host.web + '/' + space.repo } : null,
    }
  }

  async function ensureAccount(session) {
    if (await host.owner() !== session.owner) throw new CnbError('账号已切换，请重新打开助理')
  }

  function activeTurn(space) {
    return space.threads.map(thread => thread.turns.at(-1)).find(turn => turn && !finished(turn.status))
  }

  // Lock per account and organization before starting any billable operation.
  function background(session, space, fn) {
    if (session.busy.has(space.org)) throw new CnbError('该工作区正在处理请求')
    session.busy.add(space.org)
    space.error = null
    void fn().catch(error => {
      space.error = message(error)
    }).finally(() => {
      session.busy.delete(space.org)
      space.operation = null
      session.save()
    }).catch(error => { space.error = message(error) })
  }

  async function inspect(session, space, api, start, heartbeat) {
    if (!session.guards.has(space.org)) {
      const guard = { api }
      guard.check = createWorkspaceGuard({
        list: (repo, page, pageSize) => guard.api.workspaces({ slug: repo, branch: 'main', page, pageSize, strict: true }),
        open: input => host.open({ ...input, branch: 'main' }, guard.api),
      })
      session.guards.set(space.org, guard)
    }
    const guard = session.guards.get(space.org)
    guard.api = api
    await guard.check(space.repo, async () => {
      await ensureAccount(session)
      return start && space.enabled && space.configured
    }, async row => {
      const running = row.status === 'running'
      if (row.branch && row.branch !== 'main') throw new CnbError('当前云环境的分支与工作区不匹配')
      if (space.sn !== row.sn) {
        space.heartbeatError = null
        space.lastHeartbeat = null
        space.sync = null
        space.webide = null
      }
      space.sn = row.sn ?? null
      space.status = row.status === 'disabled' ? 'stopped' : row.status
      space.note = row.status === 'disabled' ? null : row.note
      space.checkedAt = now()
      if (!running) return
      if (!space.webide && row.sn) {
        const detail = await api.workspaceDetail(space.repo, row.sn).catch(() => null)
        if (/^https:\/\//.test(detail?.webide)) space.webide = detail.webide
      }
      if (!heartbeat || !space.enabled || !space.keepAlive) return
      try {
        if (!/^[a-zA-Z0-9-]+$/.test(row.business_id ?? '')) throw new Error()
        const url = `https://${row.business_id}-${port}.cnb.run/health`
        const response = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(12000) })
        const result = response.ok && /^dsh-assistant:(starting|edited|synced|pending)$/.exec(await response.text())
        if (!result) throw new Error()
        space.heartbeatError = null
        space.lastHeartbeat = now()
        space.sync = result[1]
      } catch {
        space.sync = null
        space.heartbeatError = '工作区心跳尚未就绪，请查看环境日志'
      }
    })
  }

  async function configure(session, space, api, settings) {
    const yml = workspaceYaml(settings)
    const fresh = !space.created
    if (fresh) {
      const groups = await api.myGroups()
      if (!groups.some(item => (item.path ?? item.name) === space.org)) throw new CnbError('当前账号无权使用这个组织')
      await ensureAccount(session)
      await api.createRepo(space.org, {
        name: space.repo.split('/')[1], visibility: 'private', description: 'DSH 助理专用工作区',
      })
      space.created = true
      session.save()
    }
    const previous = space.configured ? workspaceYaml(space) : null
    if (previous !== yml) {
      space.operation = '正在写入云环境配置'
      const current = fresh ? { text: null } : await api.fileAt(space.repo, '.cnb.yml', 'main').catch(error => {
        if (!space.configured && error.status === 404) return { text: null }
        throw error
      })
      if (current.text?.trim() !== yml.trim()) {
        if (current.text && current.text.trim() !== previous?.trim()) {
          throw new CnbError('仓库中的 .cnb.yml 已被手动修改，请先在仓库确认配置')
        }
        await ensureAccount(session)
        const result = await host.write({ repo: space.repo, files: [{ path: '.cnb.yml', content: yml }],
          message: 'chore: configure DSH assistant workspace' }, api)
        space.configLog = host.web + '/' + space.repo + '/-/build/logs/' + result.sn
        if (result.status !== 'success') throw new CnbError('写入配置未完成，请检查配置日志后重试')
        const file = await api.fileAt(space.repo, '.cnb.yml', 'main')
        if (file.text?.trim() !== yml.trim()) throw new CnbError('仓库尚未收到配置，稍后可重试')
      }
      if (space.configured && space.sn) space.pendingSn = space.sn
      space.configured = true
    }
    Object.assign(space, settings)
    if (!settings.keepAlive) {
      space.sync = null
      space.heartbeatError = null
    }
    space.enabled = true
    session.save()
    space.operation = '正在连接工作区'
    await inspect(session, space, api, true, true)
  }

  async function refreshTurn(session, space, api, cancel) {
    const turn = activeTurn(space)
    if (!turn) return
    const record = host.tasks.get(turn.taskId)
    if (!record || record.owner !== session.owner || record.repo !== space.repo) {
      turn.status = 'failed'
      turn.error = '原任务记录已失效，请查看构建日志'
      return
    }
    await ensureAccount(session)
    const task = cancel ? await host.cancel({ id: turn.taskId }, api)
      : taskView(host.tasks.update(record.id, await host.progress(record, api), record))
    Object.assign(turn, {
      status: task.status, percent: task.percent, stage: task.currentStage?.name ?? null,
      reply: String(task.result?.reply || task.result?.draft || task.result?.summary || '').slice(0, 32000),
      error: task.error || task.pollError || null,
      steps: (task.result?.commands ?? []).slice(-8).map(command => command.description || command.command.slice(0, 240)),
    })
  }

  async function send(session, space, api, input) {
    if (activeTurn(space)) throw new CnbError('请等待本轮任务结束')
    const text = typeof input.text === 'string' ? input.text.trim() : ''
    if (!text || text.length > 6000) throw new CnbError('请输入 1–6000 字的任务')
    let thread = space.threads.find(item => item.id === input.thread)
    if (input.thread && !thread) throw new CnbError('找不到这个会话')
    if (!space.enabled || !space.configured) throw new CnbError('请先启动工作区')
    await inspect(session, space, api, false, false)
    if (space.status !== 'running') throw new CnbError('工作区尚未运行，请稍后再试')
    await ensureAccount(session)
    const task = await host.dispatch({
      repo: space.repo, branch: 'main', npcSlug, npcRole: space.model,
      title: '助理 · ' + text.slice(0, 36).replace(/\s+/g, ' '), prompt: promptFor(thread, text),
    }, api, session.owner)
    if (!thread) thread = { id: randomUUID(), title: text.slice(0, 36), turns: [] }
    thread.turns.push({
      text, taskId: task.id, model: space.model, createdAt: now(), status: task.status, percent: 0,
      log: host.web + '/' + space.repo + '/-/build/logs/' + encodeURIComponent(task.sn),
      reply: '',
    })
    space.threads = [thread, ...space.threads.filter(item => item.id !== thread.id)]
    session.save()
  }

  async function handle(action, input = {}) {
    const { owner, api } = await host.context()
    const session = load(owner)
    if (input.owner && owner !== input.owner) throw new CnbError('当前账号已切换')
    const org = input.org ?? session.data.selected
    let space = session.data.spaces.find(item => item.org === org)
    if (action === 'state') {
      if (space && !session.busy.has(org)) space.operation = null
      return view(session, org)
    }
    if (input.owner !== owner || typeof org !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9_.-]*$/.test(org ?? '')) throw new CnbError('请确认当前账号和组织')
    if (session.busy.has(org)) throw new CnbError('该工作区正在处理请求')
    if (action === 'configure') {
      if (space && activeTurn(space)) throw new CnbError('请先结束正在运行的任务')
      const settings = { cpus: input.cpus, hours: input.hours, keepAlive: input.keepAlive === true, model: input.model }
      workspaceYaml(settings)
      if (!models.some(item => item.id === settings.model)) throw new CnbError('请选择支持的助理模型')
      if (!space) {
        space = { ...settings, org, repo: org + '/dsh-assistant-' + randomUUID().slice(0, 8),
          threads: [], status: 'stopped', enabled: false, configured: false, created: false }
        session.data.spaces.push(space)
      }
      session.data.selected = org
      session.save()
      space.operation = space.created ? '正在应用设置' : '正在创建私有仓库'
      background(session, space, () => configure(session, space, api, settings))
      return view(session, org)
    }
    if (!space) throw new CnbError('请先创建助理工作区')
    session.busy.add(org)
    try {
      if (action === 'send') await send(session, space, api, input)
      if (action === 'progress' || action === 'cancel') {
        if (action === 'cancel' && activeTurn(space)?.taskId !== input.taskId) throw new CnbError('任务已变化，请刷新')
        await refreshTurn(session, space, api, action === 'cancel')
      }
      if (action === 'stop') {
        if (activeTurn(space)) throw new CnbError('请先结束正在运行的任务')
        space.enabled = false
        session.save()
        await inspect(session, space, api, false, false)
        if (space.sn && ['running', 'starting', 'waiting', 'pending', 'queued'].includes(space.status)) {
          await ensureAccount(session)
          await host.stop({ repo: space.repo, sn: space.sn }, api)
          space.status = 'stopping'
        }
        session.guards.delete(org)
      }
      if (action === 'check' && space.configured) await inspect(session, space, api, false, true)
      if (action === 'stop' || action === 'send') space.error = null
    } finally {
      session.busy.delete(org)
      session.save()
    }
    return view(session, org)
  }

  async function patrol() {
    if (!root || !existsSync(root)) return
    const owner = await host.owner()
    if (!isAccountId(owner) || !root || !existsSync(join(root, owner + '.json'))) return
    const session = load(owner)
    for (const space of session.data.spaces) {
      if (session.busy.has(space.org) || !space.enabled || !space.configured) continue
      if (!space.keepAlive && !activeTurn(space)) continue
      const { owner: current, api } = await host.context()
      if (current !== owner) return
      background(session, space, async () => {
        await refreshTurn(session, space, api, false)
        if (space.keepAlive) await inspect(session, space, api, true, true)
      })
    }
  }

  return {
    operations: Object.fromEntries(['state', 'configure', 'check', 'stop', 'send', 'progress', 'cancel']
      .map(action => ['assistant.' + action, input => handle(action, input)])),
    patrol,
    protectedRepos() {
      if (!root || !existsSync(root)) return []
      return readdirSync(root).filter(name => name.endsWith('.json') && isAccountId(name.slice(0, -5)))
        .flatMap(name => load(name.slice(0, -5)).data.spaces.map(space => space.repo))
    },
  }
}
