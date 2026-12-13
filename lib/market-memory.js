// 只持久化故障分类、策略和验证结果，不保存原始日志、地址、仓库名或环境变量。
import { createHash, randomUUID } from 'node:crypto'
import { mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { isAccountId } from './accounts.js'

export const issues = {
  'retry-pull': '镜像拉取超时', reconnect: '应用连接依赖失败', gateway: '公网入口暂时不可用',
  port: '端口冲突', 'default-command': '启动参数不兼容', access: '权限不足', image: '镜像不可用',
  resource: '资源不足', dependency: '依赖未就绪', migration: '初始化任务失败',
  config: '配置缺失', auth: '应用认证失败', web: '网页未通过检查', prepare: '环境准备失败', unknown: '其他故障',
}
const strategies = {
  'retry-pull': ['等待 2 / 4 秒后重试', '等待 5 / 10 秒后重试'],
  reconnect: ['立即重连', '等待 8 秒再重连'],
  gateway: ['等待 1.5 秒复查', '等待 5 秒复查'],
  port: ['改用备用端口'],
  'default-command': ['恢复默认命令'],
}

export function classifyFailure(stage) {
  if (stage.block) return ({ network: 'retry-pull', command: 'default-command', start: 'unknown' })[stage.block] ?? stage.block
  if (stage.error?.startsWith('一次性任务')) return 'migration'
  if (stage.error?.startsWith('依赖服务')) return 'dependency'
  if (/Authentication failed|authentication failed/.test(stage.error)) return 'auth'
  if (/Invalid environment variables/.test(stage.error)) return 'config'
  if (/out of memory/.test(stage.error)) return 'resource'
  if (stage.portPending?.length) return 'web'
  return 'unknown'
}

function read(file) {
  try {
    const value = JSON.parse(readFileSync(file, 'utf8'))
    if (value?.version !== 1 || !Array.isArray(value.runs) || !Array.isArray(value.notes)) throw new Error()
    for (const run of value.runs) {
      if (typeof run.code !== 'string' || typeof run.passed !== 'boolean' || !Array.isArray(run.actions)
        || (run.cause !== null && !Object.hasOwn(issues, run.cause))
        || run.actions.some(action => !Object.hasOwn(strategies, action.issue) || typeof action.slow !== 'boolean')) throw new Error()
    }
    for (const note of value.notes) {
      if (!Object.hasOwn(issues, note.issue) || typeof note.code !== 'string' || typeof note.text !== 'string') throw new Error()
    }
    return value
  } catch (error) {
    if (error.code === 'ENOENT') return { version: 1, runs: [], notes: [] }
    throw new Error('无法读取自愈经验库，已保留原文件')
  }
}

function write(dir, file, value) {
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  const tmp = file + '.' + randomUUID()
  try {
    writeFileSync(tmp, JSON.stringify(value), { mode: 0o600, flag: 'wx' })
    renameSync(tmp, file)
  } catch {
    try { unlinkSync(tmp) } catch {}
    throw new Error('无法保存自愈经验，请检查目录写入权限')
  }
}

// 同一环境只计一次。第一次检查未通过，后来验证成功时更正结果。
// 不把无关阻断（例如凭据失效）作为调整重试策略的依据。
function observations(runs) {
  return runs.flatMap(({ code, at, actions, passed, cause }) => {
    const rows = actions.map(({ issue, slow }) => ({
      code, at, issue, slow, passed,
      relevant: passed || issue === cause || (issue === 'reconnect' && cause === 'web'),
    }))
    if (cause && !rows.some(row => row.issue === cause)) rows.push({ code, at, issue: cause, passed: false })
    return rows
  })
}

function selectPolicy(rows, code) {
  const policy = {}
  for (const issue of ['retry-pull', 'gateway', 'reconnect']) {
    const candidates = rows.filter(row => row.issue === issue && row.relevant)
    const local = candidates.filter(row => row.code === code)
    // 跨模板只借用拉取、网关两类基础设施经验。重连时机取决于应用本身。
    const samples = local.length >= 2 ? local : issue !== 'reconnect' && candidates.length >= 4 ? candidates : []
    if (!samples.length) continue
    const score = (slow) => {
      const attempts = samples.filter(row => row.slow === slow)
      return (1 + attempts.filter(row => row.passed).length) / (2 + attempts.length)
    }
    if (score(true) > score(false)) policy[issue] = true
  }
  return policy
}

export function marketMemory(home, accountId) {
  if (!home || !isAccountId(accountId)) throw new Error('请先登录 CNB 账号')
  const dir = join(home, 'dsh-cnb', 'market-memory')
  const file = join(dir, accountId + '.json')
  const view = (data, code) => {
    const rows = observations(data.runs)
    const groups = new Map()
    for (const row of rows) {
      const key = [row.code, row.issue, row.slow].join('/')
      if (!groups.has(key)) groups.set(key, {
        code: row.code, issue: row.issue, at: row.at, total: 0, passed: 0,
        action: row.slow === undefined ? null : strategies[row.issue][Number(row.slow)],
      })
      const group = groups.get(key)
      group.total++
      if (row.passed) group.passed++
    }
    const policy = code ? selectPolicy(rows, code) : {}
    return {
      issues, notes: data.notes, stats: [...groups.values()], count: data.runs.length,
      suggestions: Object.keys(policy).map(key => issues[key] + ' · ' + strategies[key][1]),
    }
  }
  return {
    list: code => view(read(file), code),
    policy: code => selectPolicy(observations(read(file).runs), code),
    note({ code, issue, text, remove = false }) {
      if (typeof issue !== 'string' || !Object.hasOwn(issues, issue)) throw new Error('请选择故障类型')
      if (typeof code !== 'string' || code.length > 100) throw new Error('模板编号无效')
      const data = read(file)
      const exists = entry => entry.code === code && entry.issue === issue
      data.notes = data.notes.filter(entry => !exists(entry))
      if (!remove) {
        if (typeof text !== 'string' || !text.trim() || text.length > 2000) throw new Error('请填写 1 至 2000 字的处理经验')
        data.notes.unshift({ code, issue, text: text.trim(), at: new Date().toISOString() })
      }
      write(dir, file, data)
    },
    record(code, result) {
      if (!code || !result.sn || !result.repo || !(result.publicChecked || result.cause)) return
      const id = createHash('sha256').update(JSON.stringify([code, result.repo, result.sn])).digest('hex')
      const data = read(file)
      const old = data.runs.find(run => run.id === id)
      if (old?.passed) return
      const passed = result.ok === true && result.publicChecked === true
        && (result.serviceOnly === true || result.urls?.length > 0)
      const cause = passed ? null : Object.hasOwn(issues, result.cause) ? result.cause : 'unknown'
      const actions = [...(old?.actions ?? [])]
      for (const action of result.actions ?? []) {
        if (!Object.hasOwn(strategies, action.issue) || actions.some(item => item.issue === action.issue)) continue
        actions.push({ issue: action.issue, slow: action.slow === true && strategies[action.issue].length > 1 })
      }
      // 没有自动动作的部署不计修复通过。保留原先观察到的未解决故障。
      if (!actions.length && passed) return
      const entry = { id, code, actions, cause, passed, at: old?.at ?? new Date().toISOString() }
      if (old) Object.assign(old, entry)
      else data.runs.unshift(entry)
      data.runs = data.runs.slice(0, 500)
      write(dir, file, data)
    },
  }
}
