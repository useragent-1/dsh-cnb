/**
 * NPC 任务的纯函数辅助与持久化存储。
 *
 * - 纯函数把 CNB `build/status` 的原始状态归一化成前端可直接消费的形状。
 * - createNpcTaskStore 把任务记录保存到 `<home>/dsh-cnb/npc-tasks.json`
 *   （version 1，临时文件 + rename 原子写入，权限 0600；损坏文件自动回退为空）。
 */
import { randomBytes, randomUUID } from 'node:crypto'
import { mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'

const TERMINAL_STATUSES = new Set(['succeeded', 'failed', 'canceled'])
const STAGE_STATE_BY_NAME = new Map([
  ['pending', 'pending'],
  ['queued', 'pending'],
  ['start', 'running'],
  ['running', 'running'],
  ['in_progress', 'running'],
  ['success', 'success'],
  ['succeeded', 'success'],
  ['error', 'error'],
  ['failed', 'error'],
  ['failure', 'error'],
  ['timeout', 'error'],
  ['timed_out', 'error'],
  ['cancel', 'canceled'],
  ['canceled', 'canceled'],
  ['cancelled', 'canceled'],
  ['closed', 'canceled'],
  ['skipped', 'skipped'],
])

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function resolveHome(home) {
  const explicit = typeof home === 'string' ? home.trim() : ''
  if (explicit !== '') return explicit
  const envHome = typeof process.env.DSH_HOME === 'string' ? process.env.DSH_HOME.trim() : ''
  if (envHome !== '') return envHome
  return join(homedir(), '.dsh')
}

function normalizeKey(value) {
  return typeof value === 'string' ? value.trim().toLowerCase().replace(/[\s-]+/g, '_') : ''
}

/**
 * 把单个 stage 的原始状态映射成 6 种归一化状态之一。
 * 未知状态一律按 pending 处理。
 * @param {unknown} status
 * @returns {'pending'|'running'|'success'|'error'|'canceled'|'skipped'}
 */
export function mapStageState(status) {
  const key = normalizeKey(status)
  return STAGE_STATE_BY_NAME.get(key) ?? 'pending'
}

function stageStateOf(stage) {
  if (typeof stage === 'string') return mapStageState(stage)
  if (!isPlainObject(stage)) return 'pending'
  if (typeof stage.state === 'string') return mapStageState(stage.state)
  return mapStageState(stage.status ?? stage.rawStatus ?? stage.stageStatus ?? stage.stageState)
}

function collectStageStates(stages) {
  if (Array.isArray(stages)) return stages.map(stageStateOf)
  if (isPlainObject(stages)) return Object.values(stages).map(stageStateOf)
  return []
}

function deriveStatusFromStages(states) {
  if (states.includes('running')) return 'running'
  if (states.includes('error')) return 'failed'
  if (states.includes('canceled')) return 'canceled'
  if (states.length > 0 && states.every((state) => state === 'success' || state === 'skipped')) {
    return 'succeeded'
  }
  return 'unknown'
}

/**
 * 把 CNB 任务/流水线的原始状态归一化为任务状态。
 * 终态：succeeded / failed / canceled；非终态：queued / running / unknown。
 * @param {unknown} rawStatus
 * @param {unknown} [stages]
 */
export function normalizeTaskStatus(rawStatus, stages) {
  const key = normalizeKey(rawStatus)
  const states = collectStageStates(stages)

  if (key === 'success' || key === 'succeeded') return 'succeeded'
  if (mapStageState(key) === 'error') return 'failed'
  if (key === 'cancel' || key === 'canceled' || key === 'cancelled' || key === 'closed') return 'canceled'
  if (!key && states.length && !states.every(state => state === 'pending')) return deriveStatusFromStages(states)
  if (key === 'pending' || key === 'queued' || key === '') {
    return states.some((state) => state === 'running') ? 'running' : 'queued'
  }
  if (key === 'running' || key === 'in_progress' || key === 'start') return 'running'
  // unknown 或其他未识别值：从 stages 推导
  return deriveStatusFromStages(states)
}

/**
 * 计算进度百分比。成功直接 100；否则按已完成 stage 比例（running 计 0.5）。
 * @param {unknown} stages
 * @param {unknown} [status]
 */
export function computePercent(stages, status) {
  const key = normalizeKey(status)
  if (key === 'succeeded' || key === 'success') return 100
  const states = collectStageStates(stages)
  if (states.length === 0) return 0
  let sum = 0
  for (const state of states) {
    if (state === 'success' || state === 'skipped') sum += 1
    else if (state === 'running') sum += 0.5
  }
  const percent = Math.round((100 * sum) / states.length)
  return Math.max(0, Math.min(['running', 'queued', 'unknown'].includes(key) ? 99 : 100, percent))
}

function parseDurationMs(value) {
  if (typeof value === 'number' && Number.isFinite(value) && value >= 0) return Math.round(value)
  if (typeof value !== 'string') return null
  const text = value.trim()
  if (text === '') return null
  if (/^\d+(?:\.\d+)?$/.test(text)) return Math.round(Number(text))
  const unitMs = { ms: 1, s: 1000, m: 60_000, h: 3_600_000, d: 86_400_000 }
  const re = /(\d+(?:\.\d+)?)\s*(ms|s|m|h|d)/gi
  let total = 0
  let matched = false
  let match
  while ((match = re.exec(text)) !== null) {
    matched = true
    total += Number(match[1]) * unitMs[match[2].toLowerCase()]
  }
  return matched ? Math.round(total) : null
}

function rawStageArray(rawStages) {
  if (Array.isArray(rawStages)) return rawStages
  if (isPlainObject(rawStages)) {
    return Object.entries(rawStages).map(([key, value]) =>
      isPlainObject(value) ? { ...value, id: value.id ?? key } : { id: key, status: value },
    )
  }
  return []
}

/**
 * 归一化 stage 列表：`{id,name,status,duration}` → `{id,name,state,durationMs}`。
 * 兼容 CNB 的多种字段别名（stageId/title/state/stageStatus/durationMs/elapsed…）。
 * @param {unknown} rawStages
 */
export function normalizeStages(rawStages) {
  return rawStageArray(rawStages).map((raw, index) => {
    if (!isPlainObject(raw)) {
      const fallbackId = `stage-${index}`
      return { id: fallbackId, name: fallbackId, state: mapStageState(raw), durationMs: 0 }
    }
    const rawId = raw.id ?? raw.stageId ?? raw.stageID ?? raw.key ?? raw.name ?? raw.title ?? raw.displayName ?? `stage-${index}`
    const id = String(rawId)
    const rawName = raw.name ?? raw.title ?? raw.displayName ?? raw.stageName ?? id
    const name = String(rawName)
    const rawStatus = raw.state ?? raw.status ?? raw.stageStatus ?? raw.stageState ?? raw.result ?? raw.phase ?? 'pending'
    const state = mapStageState(typeof rawStatus === 'string' ? rawStatus : 'pending')

    const durationRaw = raw.durationMs ?? raw.duration_ms ?? raw.elapsedMs ?? raw.elapsed_ms
      ?? raw.duration ?? raw.elapsed ?? raw.costMs ?? raw.cost_ms ?? raw.cost ?? raw.time
    let durationMs = parseDurationMs(durationRaw)
    if (durationMs === null && raw.startTime !== undefined && raw.endTime !== undefined) {
      const start = Date.parse(String(raw.startTime))
      const end = Date.parse(String(raw.endTime))
      if (Number.isFinite(start) && Number.isFinite(end) && end >= start) durationMs = end - start
    }
    if (durationMs === null || !Number.isFinite(durationMs) || durationMs < 0) durationMs = 0

    return { id, name, state, durationMs }
  })
}

function pickStage(stage) {
  return { id: stage.id, name: stage.name, state: stage.state }
}

/**
 * 选出当前 stage：首个 running → 首个 failed(error) → 首个 pending → 最后一个。
 * @param {unknown} stages
 * @param {unknown} [_status]
 */
export function pickCurrentStage(stages, _status) {
  const list = normalizeStages(stages)
  if (list.length === 0) return null
  const running = list.find((stage) => stage.state === 'running')
  if (running) return pickStage(running)
  const failed = list.find((stage) => stage.state === 'error')
  if (failed) return pickStage(failed)
  const pending = list.find((stage) => stage.state === 'pending')
  if (pending) return pickStage(pending)
  return pickStage(list[list.length - 1])
}

function firstNonEmptyString(...values) {
  for (const value of values) {
    if (typeof value === 'string' && value.trim() !== '') return value.trim()
    if (typeof value === 'number' && Number.isFinite(value)) return String(value)
  }
  return null
}

function errorString(value) {
  if (typeof value === 'string') {
    const text = value.trim()
    return text === '' ? null : text
  }
  if (isPlainObject(value)) {
    for (const key of ['error', 'errmsg', 'message', 'msg', 'reason', 'detail', 'errorMessage', 'error_message']) {
      const text = errorString(value[key])
      if (text !== null) return text
    }
  }
  return null
}

function extractStageError(rawStages) {
  let fallback = null
  for (const raw of rawStageArray(rawStages)) {
    if (!isPlainObject(raw)) continue
    const state = mapStageState(raw.state ?? raw.status ?? raw.stageStatus ?? raw.stageState)
    const text = errorString(
      raw.error ?? raw.errmsg ?? raw.errorMessage ?? raw.error_message ?? raw.failReason
        ?? raw.reason ?? (state === 'error' ? raw.message : null),
    )
    if (text === null) continue
    if (state === 'error') return text
    if (fallback === null) fallback = text
  }
  return fallback
}

function pickPipeline(body, preferredId) {
  const raw = body.pipelinesStatus ?? body.pipelines
  const hasNpc = pipeline => rawStageArray(pipeline.stages ?? pipeline.stageStatus).some(stage => /\bnpc\b/i.test(stage?.name ?? stage?.title))
  if (Array.isArray(raw)) {
    const pipelines = raw.filter(isPlainObject)
    if (pipelines.length === 0) return { pipeline: null, pipelineId: null }
    if (preferredId !== null) {
      const match = pipelines.find((pipeline) =>
        pipeline.pipelineId === preferredId || pipeline.id === preferredId || pipeline.key === preferredId)
      if (match) return { pipeline: match, pipelineId: firstNonEmptyString(match.pipelineId, match.id, preferredId) }
    }
    const first = pipelines.find(hasNpc) ?? pipelines[0]
    return { pipeline: first, pipelineId: firstNonEmptyString(first.pipelineId, first.id) }
  }
  if (isPlainObject(raw)) {
    const entries = Object.entries(raw).filter(([, value]) => isPlainObject(value))
    if (entries.length > 0) {
      if (preferredId !== null && Object.hasOwn(raw, preferredId) && isPlainObject(raw[preferredId])) {
        const pipeline = raw[preferredId]
        return { pipeline, pipelineId: firstNonEmptyString(pipeline.pipelineId, pipeline.id, preferredId) }
      }
      if (preferredId !== null) {
        const match = entries.find(([, pipeline]) => pipeline.pipelineId === preferredId || pipeline.id === preferredId)
        if (match) {
          const [key, pipeline] = match
          return { pipeline, pipelineId: firstNonEmptyString(pipeline.pipelineId, pipeline.id, key) }
        }
      }
      const [key, pipeline] = entries.find(([, pipeline]) => hasNpc(pipeline)) ?? entries[0]
      return { pipeline, pipelineId: firstNonEmptyString(pipeline.pipelineId, pipeline.id, key) }
    }
  }
  // 没有 pipelinesStatus 时，body 本身可能就直接携带 stages
  if (isPlainObject(body) && (body.stages !== undefined || body.stageStatus !== undefined)) {
    return { pipeline: body, pipelineId: firstNonEmptyString(body.pipelineId, body.pipelineID) }
  }
  return { pipeline: null, pipelineId: null }
}

/**
 * 解析 CNB `build/status` 响应。
 *
 * @param {unknown} body
 * @param {{ pipelineId?: string }} [options]
 * @returns {{ status: string, pipelineId: string|null, stages: Array<object>, currentStage: object|null, percent: number, error: string|null }}
 */
export function normalizeBuildStatusResponse(body, options = {}) {
  const source = isPlainObject(body) ? body : {}
  const preferredId = firstNonEmptyString(options?.pipelineId, source.pipelineId, source.pipelineID)
  const { pipeline, pipelineId: pickedId } = pickPipeline(source, preferredId)
  const rawStages = pipeline?.stages ?? pipeline?.stageStatus ?? pipeline?.stageStatuses ?? source.stages ?? []
  const stages = normalizeStages(rawStages)

  const rawStatus = firstNonEmptyString(
    source.status,
    source.buildStatus,
    source.state,
    pipeline?.status,
    pipeline?.state,
  ) ?? (isPlainObject(body) ? '' : 'unknown')
  let status = normalizeTaskStatus(rawStatus, stages)
  // CNB 刚受理时，顶层状态有时早于实际执行流水线返回错误。
  if (status === 'failed') {
    const pipelineState = mapStageState(pipeline?.status ?? pipeline?.state)
    if (pipelineState === 'running' || stages.some(stage => stage.state === 'running')) status = 'running'
    else if (pipelineState === 'success') status = 'succeeded'
  }
  const currentStage = pickCurrentStage(stages, status)
  const percent = computePercent(stages, status)
  const pipelineId = firstNonEmptyString(pickedId, source.pipelineId, source.pipelineID, preferredId)
  const error = extractStageError(rawStages)
    ?? errorString(pipeline?.error ?? pipeline?.errmsg ?? pipeline?.errorMessage ?? pipeline?.error_message)
    ?? errorString(source.error ?? source.errmsg ?? source.errorMessage ?? source.error_message)
    ?? null

  return { status, pipelineId, stages, currentStage, percent, error: status === 'failed' ? error : null }
}

/** 去掉终端 ANSI 控制序列（CSI / OSC / 两字节 ESC）。 */
function stripAnsi(text) {
  return String(text)
    .replace(/\u001B\][^\u0007]*(?:\u0007|\u001B\\)/g, '')
    .replace(/\u001B\[[0-?]*[ -/]*[@-~]/g, '')
    .replace(/\u009B[0-?]*[ -/]*[@-~]/g, '')
    .replace(/\u001B[@-_]/g, '')
}

/**
 * 取日志尾部若干行：去 ANSI、去行尾空白、丢空行，保留最后 limit 行，
 * 最后按 maxChars 从末尾截断。
 * @param {string|string[]} lines
 * @param {number} [limit]
 * @param {number} [maxChars]
 */
export function tailOutput(lines, limit = 40, maxChars = 8000) {
  const rawLines = Array.isArray(lines)
    ? lines.flatMap((line) => String(line ?? '').split(/\r\n|\r|\n/))
    : typeof lines === 'string'
      ? lines.split(/\r\n|\r|\n/)
      : []

  const cleaned = []
  for (const raw of rawLines) {
    const text = stripAnsi(raw).replace(/[ \t]+$/, '')
    if (text.trim() === '') continue
    cleaned.push(text)
  }

  const limitNumber = Number(limit)
  const lim = Number.isFinite(limitNumber) ? Math.max(0, Math.floor(limitNumber)) : 40
  const maxCharsNumber = Number(maxChars)
  const cap = Number.isFinite(maxCharsNumber) ? Math.max(0, Math.floor(maxCharsNumber)) : 8000
  if (lim === 0 || cap === 0) return ''

  let joined = cleaned.slice(-lim).join('\n')
  if (joined.length > cap) joined = joined.slice(-cap)
  return joined
}

// ---------------------------------------------------------------- NPC 日志解析

const NPC_STAGE_LABELS = new Map([
  ['prepare', '准备运行环境'],
  ['stage-0', 'NPC 执行任务'],
  ['beforeend', '收尾处理'],
  ['debugdetection', '调试检测'],
  ['end', '结束清理'],
])

/**
 * 把 CNB 的 stage 名翻成中文（进度摘要、阶段列表共用）。
 * NPC 执行阶段（stage-N / 名称里带 npc）统一显示为「NPC 执行任务」。
 * @param {unknown} stageId
 * @param {unknown} [stageName]
 */
export function describeNpcStage(stageId, stageName) {
  const id = String(stageId ?? '').trim()
  const name = String(stageName ?? '').trim()
  const key = id.toLowerCase()
  if (NPC_STAGE_LABELS.has(key)) return NPC_STAGE_LABELS.get(key)
  if (/^stage-\d+$/i.test(id) || /npc/i.test(name)) return 'NPC 执行任务'
  return name || id || '执行中'
}

const NPC_MASTER_LINE = /^Master\[agent\](?:\[(\d+)\])?\s+(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2}:\d{2})(?:[.,]\d+)?(?:Z|[+-]\d{2}:?\d{2})?\s*(.*)$/i
const NPC_RUNNER_LINE = /^Runner\[[^\]]*\](?:\[[^\]]*\])?\s+(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2}:\d{2})(?:[.,]\d+)?(?:Z|[+-]\d{2}:?\d{2})?\s+\$\s?(.*)$/i
const NPC_FINISHED_LINE = /^Finished,\s*code:\s*(-?\d+)/i
/** NPC 启动前的环境探测命令，不算 NPC 实际干的活。 */
const NPC_BOOT_COMMAND = /^(?:echo\s+~|pwd|cat\s+(?:\.\/)?(?:AGENTS|CODEBUDDY)\.md|cnb\s+skills\s+list\b).*$/i

/**
 * 去掉 ANSI 控制序列并保留原始行（不丢空行，Markdown 回答需要空行）。
 * @param {unknown} lines
 */
export function stripNpcLogLines(lines) {
  const entries = Array.isArray(lines) ? lines : [lines]
  return entries.flatMap(entry => {
    const text = isPlainObject(entry) ? entry.content ?? entry.text ?? entry.message ?? entry.line : entry
    return typeof text === 'string' ? text.split(/\r\n|\r|\n/) : []
  }).map(line => stripAnsi(line).replace(/[ \t]+$/, '')
    .replace(/^\s*(?:\[?\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}[\d.:Z+-]*\]?\s+)?(?=(?:Master|Runner)\[|Finished,)/i, ''))
}

function trimBlankLines(lines) {
  let start = 0
  let end = lines.length
  while (start < end && lines[start].trim() === '') start += 1
  while (end > start && lines[end - 1].trim() === '') end -= 1
  return lines.slice(start, end)
}

/**
 * 解析器版本：动作文案或解析规则变化时递增，让已解析过的旧任务在下次刷新时
 * 自动重新解析一遍（旧记录没有这个字段，视为 0）。
 */
export const NPC_PARSER_VERSION = 3

const NPC_READ_ACTION = /^(?:读取|查看文档|查看文件|查看 package\.json|查看网关|查看 CNB 流水线配置)/

/**
 * 把一条 shell 命令翻成中文动作说明（保留原文到 command 字段）。
 * 只做保守识别：认不出来的命令返回「执行命令」，不臆测。
 * @param {unknown} command
 */
export function describeNpcCommand(command) {
  const text = String(command ?? '').replace(/\s+/g, ' ').trim()
  if (text === '') return '执行命令'
  const found = []
  const add = (index, label) => {
    if (index < 0 || typeof label !== 'string' || label === '') return
    if (found.some((item) => item.label === label)) return
    found.push({ index, label })
  }
  const scan = (regex, label) => {
    regex.lastIndex = 0
    let match
    while ((match = regex.exec(text)) !== null) {
      add(match.index, typeof label === 'function' ? label(match) : label)
      if (match[0] === '') regex.lastIndex += 1
    }
  }

  scan(/docs\/[\w./-]+\.md\b/gi, (match) => `查看文档 ${match[0]}`)
  scan(/cnb-gateway\/README\.md\b/gi, '查看网关说明 cnb-gateway/README.md')
  if (!/cnb-gateway\/README\.md/i.test(text)) scan(/\bREADME\.md\b/gi, '读取 README 了解项目说明')
  scan(/\bpackage\.json\b/gi, '查看 package.json 的依赖与脚本')
  scan(/\.cnb\.yml\b/gi, '查看 CNB 流水线配置 .cnb.yml')
  scan(/\bgit\s+log\b/gi, '查看 Git 提交历史')
  scan(/\bgit\s+diff\b/gi, '查看代码改动')
  scan(/\bgit\s+status\b/gi, '查看工作区状态')
  scan(/\bgit\s+(?:checkout|switch|branch)\b/gi, '切换或查看 Git 分支')
  scan(/\bgit\s+commit\b/gi, '提交代码改动')
  scan(/\bgit\s+push\b/gi, '推送代码改动')
  scan(/\bls\b/gi, '列出项目文件')
  scan(/\bfind\b/gi, '扫描仓库文件结构')
  scan(/\b(?:grep|rg)\b/gi, '搜索代码内容')
  // `sed -n '1,200p' README_CN.md`：只读查看文件片段（`sed -i` 归入修改，不在这里认）。
  scan(/\bsed\s+-n\s+(?:'[^']*'|"[^"]*"|\S+)\s+([A-Za-z0-9_./-]+)/gi, (match) => {
    const file = match[1]
    if (file.startsWith('-') || /^\/dev\/null$/.test(file)) return ''
    return `查看文件 ${file} 的内容`
  })
  scan(/\b(?:npm|pnpm|yarn|bun)\s+(?:run\s+)?test\b|\bnode\s+--test\b|\bpytest\b|\bgo\s+test\b|\bcargo\s+test\b/gi, '运行测试')
  scan(/\b(?:npm|pnpm|yarn|bun)\s+(?:install|i)\b/gi, '安装依赖')
  scan(/\b(?:npm|pnpm|yarn|bun)\s+run\s+build\b/gi, '构建项目')
  scan(/\bnode\s+([\w./-]+\.(?:mjs|js|cjs))\b/gi, (match) => `运行脚本 ${match[1]}`)
  scan(/\bsed\s+-i\b|\bapply_patch\b|\btee\b|\bcat\s*>\s*\S|(?:^|\s)(?:rm|mv|cp|mkdir|touch)\s+/g, '修改或整理项目文件')

  if (!found.some((item) => NPC_READ_ACTION.test(item.label))) {
    scan(/\bcat\s+([\w./-]+)\b/gi, (match) => {
      const file = match[1]
      if (file.startsWith('-') || /^\/dev\/null$|^\/proc\/|^\/sys\//.test(file)) return ''
      return `读取文件 ${file}`
    })
    // `head -40` 这种没有文件名的用法（管道截断）不再被当成人文件名 "-40"。
    scan(/\bhead\s+(?:-n\s*\d+|-c\s*\d+|-?\d+)?\s*([A-Za-z0-9_./-]+)/gi, (match) => {
      const file = match[1]
      if (file.startsWith('-') || /^(?:\d+|\/dev\/null)$/.test(file)) return ''
      return `查看文件 ${file} 的开头`
    })
    scan(/\btail\s+(?:-n\s*\d+|-c\s*\d+|-?\d+)?\s*([A-Za-z0-9_./-]+)/gi, (match) => {
      const file = match[1]
      if (file.startsWith('-') || /^(?:\d+|\/dev\/null)$/.test(file)) return ''
      return `查看文件 ${file} 的末尾`
    })
  }

  if (found.length === 0) return '执行命令'
  found.sort((a, b) => a.index - b.index)
  return found.map((item) => item.label).join('；')
}

/**
 * 解析 CNB NPC 执行阶段（通常是 stage-0 / npc go）的日志。
 *
 * 日志形状（去 ANSI 后）：
 *   Master[agent][N] 2026-... started
 *   <本轮可见文本 / 最终回答，可多行>
 *   Master[agent][N] ... thinking_end...
 *   <思考文本，可多行>
 *   Master[agent][N] ... llm done (toolUse|stop), ...
 *   Runner[...] ... $ <命令>
 *   <命令输出>
 *   Finished, code: N, ...
 *
 * 返回中文进度消息、命令列表、最终回复（仅取 llm done (stop) 那一轮的可见文本，
 * 思考文本单列不混进回复）。
 * @param {unknown} lines
 */
export function parseNpcStageLog(lines) {
  const cleaned = stripNpcLogLines(lines)
  const turns = []
  const messages = []
  const commands = []
  let currentTurn = null
  let activeCommand = null
  let activeMessage = null
  let agentStarted = false
  let modelName = ''
  let reply = ''
  let doneInfo = null

  const firstStartText = (turnIndex) =>
    turnIndex <= 1 ? '开始第 1 轮思考，分析任务要求' : `开始第 ${turnIndex} 轮思考，结合上一步结果继续分析`
  const pushMessage = (message) => {
    messages.push(message)
    return message
  }
  const finalizeTurn = (turn) => {
    if (turn === null || turn.answer !== undefined) return
    turn.answer = trimBlankLines(turn.answerLines).join('\n').trim()
    turn.thinking = trimBlankLines(turn.thinkLines).join('\n').trim()
  }

  for (const line of cleaned) {
    const master = NPC_MASTER_LINE.exec(line)
    if (master !== null) {
      const turnIndex = master[1] === undefined ? null : Number(master[1])
      const time = master[3]
      const rest = master[4] ?? ''
      if (turnIndex !== null) {
        if (/^started\b/i.test(rest)) {
          agentStarted = true
          const trailing = rest.slice('started'.length).trim()
          if (currentTurn !== null) finalizeTurn(currentTurn)
          currentTurn = {
            index: turnIndex,
            phase: 'answer',
            answerLines: trailing === '' ? [] : [trailing],
            thinkLines: [],
            doneKind: null,
            at: time,
          }
          turns.push(currentTurn)
          pushMessage({
            kind: 'progress',
            turn: turnIndex,
            at: time,
            text: firstStartText(turnIndex),
          })
          continue
        }
        if (/^thinking_end/i.test(rest)) {
          if (currentTurn !== null) currentTurn.phase = 'thinking'
          continue
        }
        const llm = /^llm done\b(?:\s*\(([^)]*)\)|[ ,:]+(?:finish_reason=)?(\w+))?/i.exec(rest)
        if (llm !== null) {
          const kind = String(llm[1] ?? llm[2] ?? '').trim().toLowerCase()
          if (currentTurn !== null) {
            currentTurn.phase = 'after'
            currentTurn.doneKind = kind
            finalizeTurn(currentTurn)
            if (kind === 'stop' && currentTurn.answer !== '') reply = currentTurn.answer
          }
          pushMessage({
            kind: 'progress',
            turn: turnIndex,
            at: time,
            text: kind === 'stop' ? '思考完成，正在整理最终回复' : '思考完成，准备执行下一步操作',
          })
          continue
        }
        if (rest.trim() !== '' && currentTurn !== null) {
          if (currentTurn.phase === 'thinking') currentTurn.thinkLines.push(rest)
          else if (currentTurn.phase === 'answer') currentTurn.answerLines.push(rest)
        }
        continue
      }
      if (/^\[agent\]\s*starting\b/i.test(rest)) {
        agentStarted = true
        if (modelName !== '') {
          pushMessage({
            kind: 'progress',
            at: time,
            text: `NPC 已启动（模型 ${modelName}），开始分析任务要求`,
          })
        }
        continue
      }
      const modelMatch = /\bmodel=([^\s,]+)/.exec(rest)
      if (modelMatch !== null && !agentStarted) modelName = modelMatch[1]
      const doneMatch = /^done\.\s*(\d+)\s*turns?,\s*(\d+)\s*messages?/i.exec(rest)
      if (doneMatch !== null) {
        doneInfo = { turns: Number(doneMatch[1]), messages: Number(doneMatch[2]) }
      }
      continue
    }

    const runner = NPC_RUNNER_LINE.exec(line)
    if (runner !== null) {
      const time = runner[2]
      const command = (runner[3] ?? '').trim()
      if (command === '' || (!agentStarted && NPC_BOOT_COMMAND.test(command))) {
        activeCommand = null
        activeMessage = null
        continue
      }
      const description = describeNpcCommand(command)
      const cmd = {
        index: commands.length + 1,
        command,
        description,
        turn: currentTurn?.index ?? null,
        at: time,
        code: null,
        ok: null,
      }
      commands.push(cmd)
      activeCommand = cmd
      activeMessage = pushMessage({
        kind: 'tool',
        turn: cmd.turn,
        at: time,
        text: description,
        command,
        code: null,
        ok: null,
      })
      continue
    }

    const finished = NPC_FINISHED_LINE.exec(line)
    if (finished !== null) {
      if (activeCommand !== null && activeMessage !== null) {
        const code = Number(finished[1])
        activeCommand.code = code
        activeCommand.ok = code === 0
        activeMessage.code = code
        activeMessage.ok = code === 0
      }
      activeCommand = null
      activeMessage = null
      continue
    }

    if (currentTurn !== null && currentTurn.phase === 'answer') currentTurn.answerLines.push(line)
    else if (currentTurn !== null && currentTurn.phase === 'thinking') currentTurn.thinkLines.push(line)
  }

  if (currentTurn !== null) finalizeTurn(currentTurn)
  // 有些 NPC 只输出普通文本，不包含 Master 的轮次标记。仅把明确标出的回答当作结果。
  const visible = currentTurn?.answer || (turns.length === 0 ? cleaned.join('\n') : '')
  const block = [...visible.matchAll(/^DSH_NPC_REPLY_BEGIN\s*$\n([\s\S]*?)^DSH_NPC_REPLY_END\s*$/gm)].at(-1)
  if (block?.[1]?.trim()) reply = block[1].trim()
  const draft = !reply && currentTurn && !currentTurn.doneKind
    ? visible.replace(/^DSH_NPC_REPLY_BEGIN\s*/m, '') : ''
  return {
    messages,
    commands,
    reply: reply.trim(),
    draft: draft.trim(),
    turns: turns.map((turn) => ({
      index: turn.index,
      doneKind: turn.doneKind,
      answer: turn.answer ?? '',
      thinking: turn.thinking ?? '',
    })),
    turnCount: doneInfo?.turns ?? turns.length,
    done: doneInfo,
    agentStarted,
  }
}

const EMPTY_RESULT = Object.freeze({
  summary: null,
  output: '',
  error: null,
  buildLogUrl: null,
  pr: null,
  commits: null,
  reply: null,
  replyNote: null,
  draft: null,
  messages: [],
  commands: [],
  turns: 0,
  parsedAt: null,
  logStageId: null,
  parserVersion: 0,
})

function defaultResult() {
  return { ...EMPTY_RESULT, messages: [], commands: [] }
}

function normalizeNpcMessage(value) {
  if (!isPlainObject(value)) return null
  const text = typeof value.text === 'string' ? value.text : ''
  const command = typeof value.command === 'string' ? value.command : ''
  if (text === '' && command === '') return null
  const turnRaw = Number(value.turn)
  const codeRaw = Number(value.code)
  return {
    kind: typeof value.kind === 'string' && value.kind !== '' ? value.kind : (command !== '' ? 'tool' : 'progress'),
    text: text || command,
    ...(command === '' ? {} : { command }),
    ...(Number.isFinite(turnRaw) && turnRaw > 0 ? { turn: Math.floor(turnRaw) } : {}),
    ...(typeof value.at === 'string' && value.at !== '' ? { at: value.at } : {}),
    ...(value.code === null || value.code === undefined || !Number.isFinite(codeRaw) ? {} : { code: Math.round(codeRaw) }),
    ...(typeof value.ok === 'boolean' ? { ok: value.ok } : {}),
  }
}

function normalizeNpcCommand(value) {
  if (!isPlainObject(value)) return null
  const command = typeof value.command === 'string' ? value.command : ''
  if (command === '') return null
  const indexRaw = Number(value.index)
  const turnRaw = Number(value.turn)
  const codeRaw = Number(value.code)
  return {
    index: Number.isFinite(indexRaw) && indexRaw > 0 ? Math.floor(indexRaw) : null,
    command,
    description: typeof value.description === 'string' ? value.description : '',
    ...(Number.isFinite(turnRaw) && turnRaw > 0 ? { turn: Math.floor(turnRaw) } : {}),
    ...(typeof value.at === 'string' && value.at !== '' ? { at: value.at } : {}),
    ...(value.code === null || value.code === undefined || !Number.isFinite(codeRaw) ? {} : { code: Math.round(codeRaw) }),
    ...(typeof value.ok === 'boolean' ? { ok: value.ok } : {}),
  }
}

function normalizeResult(value) {
  if (!isPlainObject(value)) return defaultResult()
  const messages = Array.isArray(value.messages)
    ? value.messages.map(normalizeNpcMessage).filter((item) => item !== null)
    : []
  const commands = Array.isArray(value.commands)
    ? value.commands.map(normalizeNpcCommand).filter((item) => item !== null)
    : []
  const turnsRaw = Number(value.turns)
  return {
    summary: value.summary ?? null,
    output: typeof value.output === 'string' ? value.output : '',
    error: value.error ?? null,
    buildLogUrl: value.buildLogUrl ?? null,
    pr: value.pr ?? null,
    commits: value.commits ?? null,
    reply: typeof value.reply === 'string' && value.reply.trim() !== '' ? value.reply : null,
    replyNote: typeof value.replyNote === 'string' && value.replyNote !== '' ? value.replyNote : null,
    draft: typeof value.draft === 'string' && value.draft.trim() !== '' ? value.draft : null,
    messages,
    commands,
    turns: Number.isFinite(turnsRaw) && turnsRaw >= 0 ? Math.floor(turnsRaw) : 0,
    parsedAt: typeof value.parsedAt === 'string' && value.parsedAt !== '' ? value.parsedAt : null,
    logStageId: typeof value.logStageId === 'string' && value.logStageId !== '' ? value.logStageId : null,
    parserVersion: (() => {
      const raw = Number(value.parserVersion)
      return Number.isFinite(raw) && raw >= 0 ? Math.floor(raw) : 0
    })(),
  }
}

function normalizeCurrentStage(value) {
  if (value === undefined || value === null) return null
  if (typeof value === 'string') {
    const text = value.trim()
    return text === '' ? null : { id: text, name: text, state: 'pending' }
  }
  if (!isPlainObject(value)) return null
  const id = firstNonEmptyString(value.id, value.name, value.stageId) ?? ''
  if (id === '') return null
  const name = firstNonEmptyString(value.name, value.title, id) ?? id
  const state = mapStageState(value.state ?? value.status ?? 'pending')
  return { id, name, state }
}

/**
 * 任务记录的公开视图：白名单字段，自动剥离 owner / credentials 等内部字段。
 * @param {unknown} record
 */
export function taskView(record) {
  const r = isPlainObject(record) ? record : {}
  const stages = normalizeStages(Array.isArray(r.stages) ? r.stages : [])
  const status = normalizeTaskStatus(r.status ?? 'queued', stages)
  const currentStage = r.currentStage === undefined
    ? pickCurrentStage(stages, status)
    : normalizeCurrentStage(r.currentStage)
  const percentRaw = Number(r.percent)
  const percent = Number.isFinite(percentRaw)
    ? Math.max(0, Math.min(100, Math.round(percentRaw)))
    : computePercent(stages, status)
  return {
    id: r.id ?? null,
    repo: r.repo ?? '',
    npc: r.npc ?? r.npcSlug ?? '',
    npcSlug: r.npcSlug ?? r.npc ?? '',
    npcRole: r.npcRole ?? '',
    prompt: r.prompt ?? '',
    title: r.title ?? '',
    branch: r.branch ?? '',
    sn: r.sn ?? null,
    pipelineId: r.pipelineId ?? null,
    buildUrl: r.buildUrl ?? null,
    status,
    percent,
    currentStage,
    stages,
    result: normalizeResult(r.result),
    error: r.error ?? null,
    pollError: r.pollError ?? null,
    createdAt: r.createdAt ?? null,
    updatedAt: r.updatedAt ?? r.createdAt ?? null,
    finishedAt: r.finishedAt ?? null,
    awaitingReply: status === 'succeeded' && !firstNonEmptyString(r.result?.reply)
      && Date.now() - Date.parse(r.finishedAt) < 120_000,
  }
}

/**
 * 把一次 `build/status` 响应合并进任务记录，返回新对象（不持久化）。
 * 调用方用 `store.update(record.id, next)` 落盘即可。
 *
 * @param {unknown} record
 * @param {unknown} statusBody
 * @param {object} [extra]
 */
export function applyStatus(record, statusBody, extra = {}) {
  const base = isPlainObject(record) ? record : {}
  const patch = isPlainObject(extra) ? extra : {}
  const normalized = normalizeBuildStatusResponse(statusBody, {
    pipelineId: patch.pipelineId ?? base.pipelineId ?? undefined,
  })
  const status = normalized.status
  const terminal = TERMINAL_STATUSES.has(status)
  const now = new Date().toISOString()
  const error = patch.error !== undefined
    ? patch.error
    : (normalized.error ?? (status === 'failed' ? (base.error ?? null) : null))

  return {
    ...base,
    ...patch,
    status,
    percent: normalized.percent,
    currentStage: normalized.currentStage,
    stages: normalized.stages,
    pipelineId: normalized.pipelineId ?? patch.pipelineId ?? base.pipelineId ?? null,
    error,
    pollError: patch.pollError ?? null,
    updatedAt: typeof patch.updatedAt === 'string' && patch.updatedAt !== '' ? patch.updatedAt : now,
    finishedAt: terminal
      ? (patch.finishedAt ?? (base.status === status ? base.finishedAt : null) ?? now)
      : (patch.finishedAt !== undefined ? patch.finishedAt : null),
  }
}

function writeJsonAtomic(file, doc) {
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 })
  const tmp = `${file}.${process.pid}.${randomUUID()}.tmp`
  try {
    writeFileSync(tmp, `${JSON.stringify(doc, null, 2)}\n`, { mode: 0o600, flag: 'wx' })
    renameSync(tmp, file)
  } catch {
    try { unlinkSync(tmp) } catch {}
    throw new Error('无法保存 NPC 任务，请检查目录写入权限')
  }
}

function timestampOf(item) {
  const parsed = Date.parse(String(item?.updatedAt ?? ''))
  return Number.isFinite(parsed) ? parsed : 0
}

function sortNewestFirst(items) {
  return items.slice().sort((a, b) => timestampOf(b) - timestampOf(a))
}

/**
 * 创建 NPC 任务持久化存储。
 *
 * @param {{ home?: string, maxItems?: number }} [options]
 */
export function createNpcTaskStore(options = {}) {
  const home = resolveHome(options.home)
  const dir = join(home, 'dsh-cnb')
  const file = join(dir, 'npc-tasks.json')
  const maxItemsRaw = Number(options.maxItems)
  const maxItems = Number.isFinite(maxItemsRaw) && maxItemsRaw >= 1 ? Math.floor(maxItemsRaw) : 100

  function emptyDoc() {
    return { version: 1, updatedAt: null, items: [] }
  }

  function load() {
    let parsed
    try {
      parsed = JSON.parse(readFileSync(file, 'utf8'))
    } catch {
      return emptyDoc()
    }
    if (!isPlainObject(parsed) || parsed.version !== 1 || !Array.isArray(parsed.items)) return emptyDoc()
    return {
      version: 1,
      updatedAt: typeof parsed.updatedAt === 'string' ? parsed.updatedAt : null,
      items: parsed.items.filter((item) => isPlainObject(item) && typeof item.id === 'string' && item.id !== ''),
    }
  }

  function persist(doc) {
    const next = {
      version: 1,
      updatedAt: new Date().toISOString(),
      items: doc.items,
    }
    writeJsonAtomic(file, next)
    return next
  }

  function list(filter = {}) {
    const { owner, repo, activeOnly } = isPlainObject(filter) ? filter : {}
    let items = sortNewestFirst(load().items)
    if (typeof owner === 'string' && owner !== '') items = items.filter((item) => item.owner === owner)
    if (typeof repo === 'string' && repo !== '') items = items.filter((item) => item.repo === repo)
    if (activeOnly) {
      items = items.filter((item) => !TERMINAL_STATUSES.has(normalizeTaskStatus(item.status, item.stages)))
    }
    return items
  }

  function get(id) {
    if (typeof id !== 'string' || id === '') return null
    return load().items.find((item) => item.id === id) ?? null
  }

  function all() {
    return sortNewestFirst(load().items)
  }

  function create(record) {
    if (!isPlainObject(record)) throw new Error('NPC 任务记录必须是对象')
    const doc = load()
    const now = new Date().toISOString()
    let id = typeof record.id === 'string' ? record.id.trim() : ''
    if (id === '') {
      do {
        id = `npc-${Date.now().toString(36)}-${randomBytes(3).toString('hex')}`
      } while (doc.items.some((item) => item.id === id))
    } else if (doc.items.some((item) => item.id === id)) {
      throw new Error(`NPC 任务已存在：${id}`)
    }

    const stages = normalizeStages(record.stages)
    const status = normalizeTaskStatus(record.status ?? 'queued', stages)
    const percentRaw = Number(record.percent)
    const percent = record.percent !== undefined && record.percent !== null && Number.isFinite(percentRaw)
      ? Math.max(0, Math.min(100, Math.round(percentRaw)))
      : computePercent(stages, status)

    const created = {
      ...record,
      id,
      status,
      percent,
      stages,
      currentStage: record.currentStage !== undefined ? record.currentStage : pickCurrentStage(stages, status),
      result: normalizeResult(record.result),
      createdAt: typeof record.createdAt === 'string' && record.createdAt !== '' ? record.createdAt : now,
      updatedAt: typeof record.updatedAt === 'string' && record.updatedAt !== '' ? record.updatedAt : now,
      finishedAt: record.finishedAt ?? (TERMINAL_STATUSES.has(status) ? now : null),
    }

    const combined = [created, ...doc.items.filter((item) => item.id !== created.id)]
    const trimmed = sortNewestFirst(combined).slice(0, maxItems)
    persist({ version: 1, updatedAt: doc.updatedAt, items: trimmed })
    return created
  }

  function update(id, patch, previous) {
    if (typeof id !== 'string' || id === '') return null
    if (!isPlainObject(patch)) throw new Error('任务更新必须是对象')
    const doc = load()
    const idx = doc.items.findIndex((item) => item.id === id)
    if (idx === -1) return null
    const current = doc.items[idx]
    // 取消或完成时可能仍有旧的状态请求在途中。
    if (previous && previous.updatedAt !== current.updatedAt) return current
    if (TERMINAL_STATUSES.has(current.status) && patch.status && patch.status !== current.status) {
      if (current.status !== 'failed' || previous?.status !== 'failed') return current
    }
    const next = {
      ...current,
      ...patch,
      id: current.id,
      createdAt: current.createdAt,
      updatedAt: new Date().toISOString(),
    }
    doc.items[idx] = next
    persist(doc)
    return next
  }

  function remove(id) {
    if (typeof id !== 'string' || id === '') return false
    const doc = load()
    const before = doc.items.length
    doc.items = doc.items.filter((item) => item.id !== id)
    if (doc.items.length === before) return false
    persist(doc)
    return true
  }

  return {
    home,
    dir,
    file,
    maxItems,
    list,
    get,
    all,
    create,
    update,
    remove,
    applyStatus: (record, statusBody, extra = {}) => applyStatus(record, statusBody, extra),
  }
}
