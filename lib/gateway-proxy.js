/** OpenAI Chat Completions adapter for a repository-scoped CNB gateway.
 * Streaming responses pass through directly. Only non-streaming clients need
 * aggregation. Channel denials are final and never replayed.
 */
import http from 'node:http'
import { once } from 'node:events'
import {
  classifyGatewayError,
  normalizeProtocol,
  dropOrphanTools,
  foldSystem,
  obfuscateNonUser,
  repairText,
  stripInlineToolCalls,
  parseInlineToolCalls,
  sanitizePayload,
} from './model-guard.js'
import { hasImageParts, prepareImages } from './image-guard.js'
import { MODEL_CATALOG, canonicalModelId, highestEffort } from './model-catalog.js'

/** 默认监听端口：若干自建栈会在本机跑本地代理，取一个不容易撞的值。 */
export const DEFAULT_PROXY_PORT = 8793
const DEFAULT_HOST = '127.0.0.1'
const MAX_BODY = 32 * 1024 * 1024

/**
 * 等上游**响应头**的上限。注意这不是整条请求的超时。
 *
 * 选 90s：正常首字在 0.5–5s（实测 deepseek 0.4–0.9s、glm 5s 左右），
 * 留 90s 是给「模型在长思考」的余量 —— 推理模型吐第一个 reasoning token 之前
 * 可能真的沉默十几秒。到了 90s 还没响应头，基本可以判定上游挂了而不是在思考。
 *
 * 为什么必须有它：没有超时的请求会永久占用 `MAX_CONCURRENCY` 名额，几个卡死的
 * 请求就能把整个网关拖成「不响应」，而且只能靠重启恢复。
 */
const UPSTREAM_HEADER_TIMEOUT_MS = 90_000

/**
 * 上游路径：v2 会按 model 路由，v1 不会。
 * @param {'v2' | 'v1'} flavour
 */
export function upstreamPath(flavour = 'v2') {
  return flavour === 'v1' ? '/-/ai/chat/completions' : '/-/ai-ide/v2/chat/completions'
}

/**
 * Legacy exported helper. The cloud HTTP path never builds alternate bodies.
 * @param {Record<string, any>} payload
 * @param {{ aggressive?: boolean }} [options]
 * @returns {Array<{ level: number, body: Record<string, any>, changes: string[] }>}
 */
/**
 * 一次把三级候选算出来：0 已修复 → 1 折 system → 2 逐词打散。
 *
 * 这是**急切的**方便版本，主要给测试与诊断用。生产路径（`forward()`）用
 * {@link attemptLadderLazy}：理由见那里的注释 —— 这两级是结构拷贝，
 * 每个请求都预先算三份等于把内存和 CPU 乘三，而命中率极低。
 *
 * @param {Record<string, any>} payload
 * @param {{ aggressive?: boolean }} [options]
 * @returns {Array<{ level: number, body: Record<string, any>, changes: string[] }>}
 */
export function attemptLadder(payload, options = {}) {
  const rows = []
  for (const row of attemptLadderLazy(payload, options)) rows.push(row)
  return rows
}

/**
 * 惰性分级的 11128 救援阶梯。
 *
 * ## 为什么必须是「换形态」而不是「原样重发」
 *
 * 上游对请求体做内容指纹风控，命中就整条 400 / 11128，而且**是确定性的**：
 * 同一份 body 重发 N 次全拦。所以重发原样毫无意义，唯一有效的动作是换形态：
 * 0 级做短语级修复与协议归一；仍被拦就把 system 折进首条 user（1 级）；
 * 再不行才逐词打散非 user 文本（2 级）。三级都保留语义。
 *
 * ## 为什么必须惰性
 *
 * `foldSystem` / `obfuscateNonUser` 都是**结构拷贝**（`{ ...payload, messages: [...] }`），
 * 不是原地改。急切版对每个请求都产出三份完整请求体：实测一份 653 KB 的会话
 * （真实长上下文量级）因此变成 ≈ 1.9 MB、每请求多约 1.9 ms CPU，并在 GC 前
 * 把内存占成三倍 —— 而这两级只有「0 级仍被指纹拦下」时才用得上。
 *
 * 生成器在 `yield` 处暂停：没被拦下时后两级**从不存在**。
 * 语义与急切版逐字段一致（同样跳过「形状没变」的级别）。
 *
 * @param {Record<string, any>} payload
 * @param {{ aggressive?: boolean }} [options]
 * @returns {Generator<{ level: number, body: Record<string, any>, changes: string[] }>}
 */
export function* attemptLadderLazy(payload, options = {}) {
  const first = sanitizePayload(payload, options)
  yield { level: 0, body: first.payload, changes: first.changes }
  // 走到这里说明已经吃过一次 11128，才值得付拷贝的代价。
  const folded = foldSystem(first.payload)
  if (folded === first.payload) return
  yield { level: 1, body: folded, changes: [...first.changes, 'fold-system'] }
  const masked = obfuscateNonUser(folded)
  if (masked === folded) return
  yield { level: 2, body: masked, changes: [...first.changes, 'fold-system', 'obfuscate'] }
}

function invalidResponse(label) {
  return { kind: 'upstream', label, fix: '请检查网关地址与上游响应。', code: null }
}

function gatewayErrorBody(text, reason, status) {
  if (reason.kind === 'fingerprint') return openAiError(reason, status)
  let parsed
  try { parsed = JSON.parse(text) } catch { /* a non-JSON gateway error */ }
  const error = parsed?.error ?? parsed
  if (typeof error?.message === 'string' && error.type) return { error }
  const body = openAiError(reason, status)
  const message = error?.message ?? error?.msg ?? error?.errmsg ?? (typeof error === 'string' ? error : null)
  if (typeof message === 'string' && message) body.error.message = message
  if (error?.param != null) body.error.param = error.param
  if (error?.code != null) body.error.code = error.code
  return body
}

// One accumulator per choice. A tool index is scoped to that choice, and its
// opaque ID is not an ordering key. Usage may arrive after the last choice.
function sseAccumulator(fallback) {
  const header = {
    id: 'chatcmpl-cnb', object: 'chat.completion', created: Math.floor(Date.now() / 1000),
    model: fallback.model ?? 'unknown', usage: null,
  }
  const rows = new Map()
  let done = false
  let error
  let pending = ''
  let continuations = 0
  function line(raw) {
    if (done || error || !raw.startsWith('data:')) return
    const data = raw.slice(5).trim()
    if (!data) return
    if (data === '[DONE]') {
      done = true
      return
    }
    let event
    try {
      event = JSON.parse(pending + data)
      pending = ''
    } catch {
      // Accept multi-line data but bound re-parsing of malformed upstream input.
      if (pending.length + data.length > 1_048_576 || ++continuations > 32) {
        error = { type: 'upstream', message: '上游流式事件格式异常' }
      } else pending += data + '\n'
      return
    }
    continuations = 0
    if (event?.error || event?.errcode || (event?.code && !event.choices)) {
      error = event.error ?? event
      return
    }
    if (typeof event?.id === 'string') header.id = event.id
    if (typeof event?.model === 'string') header.model = event.model
    if (typeof event?.created === 'number') header.created = event.created
    if (event?.usage != null) header.usage = event.usage
    if (event?.system_fingerprint != null) header.system_fingerprint = event.system_fingerprint
    if (event?.service_tier != null) header.service_tier = event.service_tier
    if (!Array.isArray(event?.choices)) return
    for (const [pos, choice] of event.choices.entries()) {
      const index = choice.index ?? pos
      let row = rows.get(index)
      if (!row) {
        row = { index, message: { role: 'assistant', content: null }, tools: new Map(), finish_reason: null }
        rows.set(index, row)
      }
      const delta = choice.delta ?? choice.message ?? {}
      if (choice.finish_reason) row.finish_reason = choice.finish_reason
      for (const field of ['content', 'reasoning_content', 'refusal']) {
        if (typeof delta[field] === 'string') row.message[field] = (row.message[field] ?? '') + delta[field]
      }
      if (choice.logprobs) {
        row.logprobs ??= {}
        for (const [key, values] of Object.entries(choice.logprobs)) {
          if (Array.isArray(values)) (row.logprobs[key] ??= []).push(...values)
        }
      }
      if (!Array.isArray(delta.tool_calls)) continue
      for (const [position, call] of delta.tool_calls.entries()) {
        const key = call.index ?? position
        let tool = row.tools.get(key)
        if (!tool) {
          tool = { id: `call_${key}`, type: 'function', function: { name: '', arguments: '' } }
          row.tools.set(key, tool)
        }
        if (call.id) tool.id = call.id
        if (typeof call.function?.name === 'string') tool.function.name += call.function.name
        if (typeof call.function?.arguments === 'string') tool.function.arguments += call.function.arguments
      }
    }
  }
  function finish() {
    if (error) return { error }
    if (pending || !rows.size || (!done && [...rows.values()].some(row => !row.finish_reason))) {
      return { error: { type: 'upstream', message: '上游返回了空流或不完整的响应' } }
    }
    const choices = []
    for (const { tools, ...row } of rows.values()) {
      const { message } = row
      if (tools.size) {
        message.tool_calls = [...tools].sort(([a], [b]) => a - b).map(([, call]) => call)
        if (message.content === '') message.content = null
      } else if (message.content?.includes('DSML')) {
        const parsed = parseInlineToolCalls(message.content)
        if (parsed) {
          message.content = parsed.rest || null
          message.tool_calls = parsed.calls
          row.finish_reason = 'tool_calls'
        } else {
          message.content = stripInlineToolCalls(message.content)
        }
      }
      row.finish_reason ??= message.tool_calls ? 'tool_calls' : 'stop'
      choices.push(row)
    }
    return { ...header, choices: choices.sort((a, b) => a.index - b.index) }
  }
  return { line, finish, get ended() { return done || Boolean(error) } }
}

export function aggregateSse(text, fallback = {}) {
  const state = sseAccumulator(fallback)
  for (const line of String(text).split(/\r\n|[\r\n]/)) {
    state.line(line)
    if (state.ended) break
  }
  return state.finish()
}

/** Decode incrementally. Retain only the current line and the final answer. */
async function readCompletion(body, model) {
  const state = sseAccumulator({ model })
  const decoder = new TextDecoder()
  let rest = ''
  for await (const chunk of body) {
    const text = decoder.decode(chunk, { stream: true })
    let offset = 0
    for (let i = 0; i < text.length; i++) {
      const c = text.charCodeAt(i)
      if (c !== 10 && c !== 13) continue
      state.line(rest + text.slice(offset, i))
      rest = ''
      offset = i + 1
      if (state.ended) return state.finish()
    }
    rest += text.slice(offset)
  }
  state.line(rest + decoder.decode())
  return state.finish()
}

/** Encode a JSON completion for a client that requested a stream. */
export function completionToSse(completion) {
  const { choices, usage, ...metadata } = completion
  const header = { ...metadata, object: 'chat.completion.chunk' }
  const frames = []
  const send = (index, delta, finish_reason = null, logprobs = null) => {
    frames.push(`data: ${JSON.stringify({ ...header, choices: [{ index, delta, finish_reason, logprobs }] })}\n\n`)
  }
  for (const [pos, choice] of choices.entries()) {
    const index = choice.index ?? pos
    const message = choice.message
    send(index, { role: message.role ?? 'assistant', content: '' })
    for (const key of ['reasoning_content', 'content', 'refusal']) {
      if (message[key]) send(index, { [key]: message[key] }, null, key === 'content' ? choice.logprobs : null)
    }
    if (message.tool_calls?.length) {
      send(index, { tool_calls: message.tool_calls.map((call, index) => ({ ...call, index })) })
    }
    send(index, {}, choice.finish_reason ?? (message.tool_calls?.length ? 'tool_calls' : 'stop'))
  }
  if (usage != null) frames.push(`data: ${JSON.stringify({ ...header, choices: [], usage })}\n\n`)
  frames.push('data: [DONE]\n\n')
  return frames.join('')
}

/**
 * OpenAI 形状的错误体，让 pi-ai 把原因显示到界面上而不是「未知失败」。
 * @param {{ kind: string, label: string, fix: string, code: number | null }} reason
 * @param {number} status
 */
export function openAiError(reason, status) {
  return {
    error: {
      message: `${reason.label}（${reason.kind}${reason.code === null ? '' : ` / ${reason.code}`}）：${reason.fix}`,
      type: reason.kind,
      code: reason.code === null ? reason.kind : String(reason.code),
      status,
    },
  }
}

/**
 * 网关代理。
 *
 * 一个实例对应一个「仓库 + 令牌来源」，因为流水线令牌与仓库绑定：
 * 换了仓库就是另一条路由，混用只会得到 SLUG_ID_NOT_MATCH。
 */
export class GatewayProxy {
  /**
   * @param {{
   *   port?: number, host?: string,
   *   resolve: () => Promise<{ token: string, repo: string } | undefined>,
   *   upstream?: (repo: string, flavour: 'v2' | 'v1') => string,
   *   log?: (line: string) => void,
   *   apiKey?: string,
   * }} options
   */
  constructor(options) {
    this.port = options.port ?? DEFAULT_PROXY_PORT
    this.host = options.host ?? DEFAULT_HOST
    this.resolve = options.resolve
    this.log = options.log ?? (() => {})
    /**
     * 客户端必须出示的 key。
     *
     * 一个跑在云环境里、经端口预览暴露到公网的网关，如果没有 key 就是一个人人可用的
     * 代理 —— 别人拿到域名就能烧你的 AI Credits。key 由本机生成，一边存凭证库，
     * 一边随脚手架注入环境，两边不落任何公开文件。
     */
    this.apiKey = options.apiKey ?? ''
    /** `DSH_GW_DEBUG=1` 时记录请求形状（不含内容），用于定位上游的参数拒绝。 */
    this.debug = options.debug ?? (process.env.DSH_GW_DEBUG === '1')
    this.upstreamOf = options.upstream ?? ((repo, flavour) => `https://api.cnb.cool/${repo}${upstreamPath(flavour)}`)
    this.server = null
    /** 最近一次调用的诊断，面板可以直接读，不必翻日志。 */
    this.lastCall = null
    this.counters = { requests: 0, repairs: 0, fingerprints: 0, failures: 0, images: 0, imagesInlined: 0, imagesFailed: 0, reasoningFallbacks: 0 }
    /** @type {Map<string, number>} 上级实际放行的尝试级别，用于观测 */
    this.levels = new Map()
  }

  get baseUrl() {
    return `http://${this.host}:${this.port}/v1`
  }

  /** @returns {Promise<{ url: string, port: number }>} */
  async start() {
    if (this.server !== null) return { url: this.baseUrl, port: this.port }
    const server = http.createServer((request, response) => {
      void this.#handle(request, response).catch((error) => {
        this.counters.failures += 1
        this.#send(response, 500, openAiError({ kind: 'proxy', label: `代理内部错误：${error?.message ?? error}`, fix: '查看插件日志。', code: null }, 500))
      })
    })
    /**
     * 关掉 Nagle、打开 keep-alive。
     *
     * 这两行是纯收益，不改变任何语义：
     *
     *   · `setNoDelay(true)`：SSE 每帧只有几十字节，Nagle 会攒到 40ms 才发。
     *     实测（本机 loopback，40 帧小包）默认首块 23ms、关掉后 5ms。
     *     真实链路上游本身会批量出帧（实测 p50 间隔 0ms），所以收益没有
     *     loopback 那么夸张，但「不再多等一次合包」这件事没有任何代价。
     *   · `setKeepAlive`：客户端（pi-ai）复用同一条连接发下一轮，省掉重建。
     *
     * `keepAliveTimeout` 给 75s：大于上游网关常见的 60s 空闲断连，
     * 保证「上一轮刚结束、下一轮立刻开始」时连接还活着。
     */
    server.on('connection', (socket) => {
      socket.setNoDelay(true)
      socket.setKeepAlive(true, 30_000)
    })
    server.keepAliveTimeout = 75_000
    server.headersTimeout = 80_000
    await new Promise((resolve, reject) => {
      server.once('error', reject)
      server.listen(this.port, this.host, resolve)
    })
    this.port = server.address().port
    this.server = server
    this.log(`gateway proxy listening on ${this.baseUrl}`)
    return { url: this.baseUrl, port: this.port }
  }

  async stop() {
    if (this.server === null) return
    const server = this.server
    this.server = null
    server.close()
    await once(server, 'close').catch(() => {})
  }

  /** @param {import('node:http').ServerResponse} response @param {number} status @param {unknown} body */
  #send(response, status, body) {
    if (response.writableEnded || response.destroyed) return
    if (response.headersSent) return response.destroy()
    const text = JSON.stringify(body)
    response.writeHead(status, {
      'content-type': 'application/json; charset=utf-8',
      'content-length': Buffer.byteLength(text),
      'cache-control': 'no-store',
    })
    response.end(text)
  }

  /** @param {import('node:http').IncomingMessage} request */
  async #readBody(request) {
    const chunks = []
    let size = 0
    for await (const chunk of request) {
      size += chunk.length
      if (size > MAX_BODY) throw new Error('请求体过大')
      chunks.push(chunk)
    }
    const text = (chunks.length === 1 ? chunks[0] : Buffer.concat(chunks, size)).toString('utf8')
    return text.trim() === '' ? {} : JSON.parse(text)
  }

  /**
   * 每次请求只发送一次。客户端断开时取消正在进行的上游请求。
   * @param {Record<string, any>} payload
   * @param {{ flavour?: 'v2' | 'v1', signal?: AbortSignal }} [options]
   */
  async forward(payload, options = {}) {
    const credential = await this.resolve()
    if (credential === undefined) {
      const reason = { kind: 'no-credential', label: '还没有可用的网关令牌', fix: '先跑一次自动配置：建仓库 → 起云环境 → 采集流水线令牌。', code: null }
      return { ok: false, status: 503, reason, attempts: [] }
    }
    // 先归一图片，纯文本请求跳过异步处理。
    let prepared = payload
    if (hasImageParts(payload)) {
      try {
        const result = await prepareImages(payload)
        prepared = result.payload
        this.counters.images += result.stats.images
        if (result.stats.inlined > 0) this.counters.imagesInlined += result.stats.inlined
        if (result.stats.failed > 0) this.counters.imagesFailed += result.stats.failed
        if (result.stats.failed > 0 || result.stats.oversize > 0 || result.stats.dropped > 0) {
          this.log(`images: ${result.stats.images} total, ${result.stats.inlined} inlined, `
            + `${result.stats.failed} unreachable, ${result.stats.oversize} oversize, ${result.stats.dropped} unusable`)
        }
      } catch (error) {
        // 归一本身出问题时仍按原样发送：宁可能让上游报错，也不要吞掉整条请求。
        this.log(`image preparation failed, sending the request unchanged: ${error?.message ?? error}`)
      }
    }
    const highest = highestEffort(prepared.model)
    if (highest && (prepared.reasoning_effort === 'max' ||
        (prepared.reasoning_effort === undefined && prepared.reasoning === undefined && prepared.thinking === undefined))) {
      prepared = { ...prepared, reasoning_effort: highest }
    }
    const url = this.upstreamOf(credential.repo, options.flavour ?? 'v2')
    const { payload: body, changes } = normalizeProtocol(prepared)
    // Drop only orphaned tool results. Do not clone or rewrite the transcript.
    if (body.messages.some(message => message?.role === 'tool')) {
      body.messages = body.messages.slice()
      const dropped = dropOrphanTools(body.messages)
      if (dropped) changes.push(`drop:orphan-tool×${dropped}`)
    }
    const started = performance.now()
    const attempts = []
    let level = 0
    let rowChanges = changes
    const result = (status, reason, extra = {}) => ({
      ok: !reason, status: status || 502, reason, repo: credential.repo, url,
      attempts, level,
      ...extra,
    })
    /**
     * 逐级取（惰性）：0 级一定发；只有被 11128 拦下才去建 1/2 级。
     *
     * 早先这条路径只发一次就返回 —— 于是「本机桥能过、云网关过不去」：同一个
     * 会话换个入口就 11128，看起来像网关坏了，其实只是少了这层阶梯。
     */
    const rows = attemptLadderLazy(prepared)
    let response = null
    let lastText = ''
    let lastReason = null
    let step = rows.next()
    while (!step.done) {
      const row = step.value
      level = row.level
      rowChanges = [...changes, ...row.changes.filter((entry) => !changes.includes(entry))]
      if (options.signal?.aborted === true) break
      let current
      /**
       * 只对「等响应头」这一步设超时，**不**覆盖正文。
       *
       * 之前这里直接把 `options.signal` 交给 fetch，没有任何超时：上游一旦
       * 只建了连接而不回响应头（容器刚重启、端口预览还在冒烟、上游抖动），
       * 这个请求就永久挂着。挂住的请求会一直占着连接池里的一个槽位
       * （undici 默认每 origin 的并发连接是有限的），后面所有请求排队等它
       * —— 表现是「网关突然不响应」，重启才好。
       *
       * 但也不能给整个请求设超时：流式回答本来就可能跑几分钟（长文生成、
       * 大量工具调用），一刀切会把它切断。所以用两个 signal 组合：
       *
       *   · header 超时：只在响应头到达之前计时，到了就取消；
       *   · 调用方的 signal：客户端断开时立即取消，与原来一致。
       *
       * 响应头一到就 `clearTimeout` 并断开这条计时，正文再长也不受影响。
       */
      const headerTimeoutMs = options.headerTimeoutMs ?? UPSTREAM_HEADER_TIMEOUT_MS
      const headerAbort = new AbortController()
      /**
       * 顺序很重要：先建 controller 再建 timer。反过来写会在 timer 回调里
       * 访问尚未初始化的 `headerAbort`（TDZ / undefined），超时那一刻直接抛错，
       * 而抛错发生在回调里，外面 try/catch 抓不到 —— 表现是进程级未捕获异常。
       */
      const headerTimer = setTimeout(() => headerAbort.abort(), headerTimeoutMs)
      headerTimer.unref?.()
      /**
       * `AbortSignal.any` 在 Node 20+ 才有；兜底用 `options.signal` 而不是自己
       * 手搓组合，理由是这个文件要能在云环境的裸 node 上跑（脚手架不装依赖）。
       * 拿不到 any 时退化成「只有调用方 signal」——也就是旧行为，不会更糟。
       */
      const fetchSignal = options.signal === undefined
        ? headerAbort.signal
        : (typeof AbortSignal.any === 'function' ? AbortSignal.any([options.signal, headerAbort.signal]) : options.signal)
      try {
        current = await fetch(url, {
          method: 'POST',
          headers: {
            authorization: `Bearer ${credential.token}`,
            'content-type': 'application/json',
            accept: 'text/event-stream',
            'user-agent': 'dsh-cnb-gateway/0.2',
          },
          body: JSON.stringify(row.body),
          signal: fetchSignal,
        })
      } catch (error) {
        clearTimeout(headerTimer)
        /**
         * 超时与「连不上」要分开说，因为处理动作完全不同：
         *   · 超时 —— 上游活着但不回话，通常过一会儿自己好，值得重试一次；
         *   · 连不上 —— DNS/网络/端口预览没映射，重试也是一样的结果。
         * 之前一律报「连不上网关」，用户看到会去查网络，而真正该做的是等一等。
         */
        const timedOut = headerAbort.signal.aborted && options.signal?.aborted !== true
        const reason = timedOut
          ? {
              kind: 'upstream-timeout',
              label: `上游 ${Math.round((options.headerTimeoutMs ?? UPSTREAM_HEADER_TIMEOUT_MS) / 1000)}s 内没有响应`,
              fix: '模型可能过载或在长时间思考；稍后重试，或换一个模型。',
              code: null,
            }
          : { kind: 'network', label: `连不上网关：${error?.message ?? error}`, fix: '检查网络与本机 DNS。', code: null }
        attempts.push({ level: row.level, changes: rowChanges, status: 0, reason, elapsedMs: Math.round(performance.now() - started) })
        return result(0, reason)
      }
      // 响应头已到：停掉计时，正文走多慢都不管。
      clearTimeout(headerTimer)
      if (current.ok) {
        response = current
        break
      }
      lastText = await current.text()
      lastReason = classifyGatewayError(current.status, lastText)
      attempts.push({
        level: row.level, changes: rowChanges, status: current.status, reason: lastReason,
        elapsedMs: Math.round(performance.now() - started),
      })
      response = current
      /**
       * 只有指纹拦截值得换形态：其余错误（额度、参数、鉴权）换 body 也不会变好，
       * 多试两级只是白烧两次往返。
       */
      if (lastReason.kind !== 'fingerprint') break
      const next = rows.next()
      if (next.done) break
      this.counters.repairs++
      this.log(`fingerprint at level ${row.level}; retrying with ${next.value.changes.filter((entry) => !row.changes.includes(entry)).join('+') || 'next shape'}`)
      step = next
    }
    if (response === null) {
      const reason = { kind: 'network', label: '请求在发出前被取消', fix: '重试一次。', code: null }
      return result(0, reason)
    }
    if (!response.ok) {
      if (lastReason?.kind === 'fingerprint') this.counters.fingerprints++
      // Keep response details out of lastCall, which is used for diagnostics.
      return result(response.status, lastReason, {
        errorBody: gatewayErrorBody(lastText, lastReason, response.status),
        retryAfter: response.headers.get('retry-after'),
      })
    }
    if (!response.body) return result(502, invalidResponse('上游没有返回响应体'))
    if (rowChanges.length) this.counters.repairs++
    this.levels.set(level, (this.levels.get(level) ?? 0) + 1)
    return result(response.status, null, { response })
  }

  /** @param {import('node:http').IncomingMessage} request @param {import('node:http').ServerResponse} response */
  async #handle(request, response) {
    // 路径比较必须在解析过的 pathname 上做：`/v1/models?key=…` 与 `/v1/models`
    // 是同一个路由，按原串比较会让带 key 的自检直接 404。
    const pathname = new URL(request.url ?? '/', 'http://localhost').pathname.replace(/\/+$/, '')
    if (request.method === 'GET' && (pathname === '/health' || pathname === '/v1/health')) {
      const credential = await this.resolve()
      return this.#send(response, 200, {
        status: 'ok',
        repo: credential?.repo ?? null,
        credential: credential === undefined ? 'missing' : 'ready',
        counters: this.counters,
        levels: Object.fromEntries(this.levels),
      })
    }
    // 公网可达的代理必须先验 key：否则任何人拿到域名就能消耗这个组织的 AI Credits。
    // `/health` 保持开放，好让远端轮询「服务起来了没」而不必先有 key。
    if (this.apiKey !== '' && readBearer(request) !== this.apiKey) {
      return this.#send(response, 401, {
        error: { message: 'unauthorized: 需要 Authorization: Bearer <网关 key>', type: 'auth', code: 'unauthorized' },
      })
    }
    if (request.method === 'GET' && (pathname === '/v1/models' || pathname === '/models')) {
      const models = await this.models()
      return this.#send(response, 200, { object: 'list', data: models.map((id) => modelEntry(id)) })
    }
    if (request.method !== 'POST' || !['/v1/chat/completions', '/chat/completions'].includes(pathname)) {
      return this.#send(response, 404, { error: { message: 'not found', type: 'proxy' } })
    }
    this.counters.requests += 1
    let payload
    try {
      payload = await this.#readBody(request)
    } catch (error) {
      return this.#send(response, 400, { error: { message: `请求体不合法：${error?.message ?? error}`, type: 'proxy' } })
    }
    if (!Array.isArray(payload?.messages) || payload.messages.length === 0) {
      return this.#send(response, 400, { error: { message: 'messages 不能为空', type: 'proxy' } })
    }
    const wantsStream = payload.stream === true
    const controller = new AbortController()
    response.on('close', () => {
      if (!response.writableEnded) controller.abort()
    })
    const result = await this.forward(payload, { signal: controller.signal })
    const call = this.lastCall = {
      at: new Date().toISOString(),
      model: payload.model ?? null,
      stream: wantsStream,
      ok: result.ok,
      attempts: result.attempts,
      ...(this.debug ? { shape: describeShape(payload) } : {}),
    }
    if (controller.signal.aborted) {
      call.ok = false
      await result.response?.body?.cancel().catch(() => {})
      return
    }
    if (!result.ok) {
      this.counters.failures += 1
      if (result.retryAfter) response.setHeader('retry-after', result.retryAfter)
      return this.#send(response, result.status, result.errorBody ?? openAiError(result.reason, result.status))
    }
    const upstream = result.response
    const json = /\bapplication\/(?:[\w.+-]+\+)?json\b/i.test(upstream.headers.get('content-type') ?? '')
    const streamHeaders = {
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-cache, no-transform',
      'x-accel-buffering': 'no',
    }
    if (wantsStream && !json) {
      response.writeHead(200, streamHeaders)
      response.flushHeaders()
      try {
        for await (const chunk of upstream.body) {
          if (response.destroyed) break
          if (!response.write(chunk)) await once(response, 'drain', { signal: controller.signal })
        }
        response.end()
      } catch (error) {
        if (!controller.signal.aborted) {
          call.ok = false
          this.counters.failures++
          this.log(`stream failed: ${error?.message ?? error}`)
          response.destroy()
        }
      }
      return
    }

    let completion
    try {
      completion = json ? await upstream.json() : await readCompletion(upstream.body, payload.model)
    } catch {
      if (controller.signal.aborted) return
      completion = { error: { message: '无法读取上游响应', type: 'upstream' } }
    }
    if (completion?.error || !Array.isArray(completion?.choices) || !completion.choices.length ||
        completion.choices.some(choice => !choice?.message)) {
      call.ok = false
      this.counters.failures++
      const text = JSON.stringify(completion ?? {})
      const reason = classifyGatewayError(502, text)
      const status = reason.kind === 'fingerprint' ? 400 : 502
      if (status === 400) this.counters.fingerprints++
      call.failure = reason.kind
      return this.#send(response, status, gatewayErrorBody(text, reason, status))
    }
    /**
     * 空正文回退：把 reasoning_content 顶到 content 上。
     *
     * ## 为什么必须有这一步
     *
     * 推理型模型（`glm-5.3-flash` / `hy4` / `step-5` / `minimax-m4` …）先写
     * `reasoning_content` 再写 `content`，两者**共用同一个 `max_tokens` 预算**。
     * 预算被思考吃光时上游返回 `finish_reason: 'length'` 且 `content` 是空串。
     *
     * 实测（2026-12-13，经云网关非流式）：`glm-5.3-flash` 在 `max_tokens: 64`
     * 下 `content=""`、`reasoning_content` 356 字，`finish_reason="length"`。
     * 客户端于是显示「模型没有回复」—— 用户看到的是故障，而实际上模型答了，
     * 只是把话说在了思考通道里。
     *
     * 取舍：宁可给用户看到「它想了什么」，也不要返回一个空字符串。这与
     * `stripInlineToolCalls` 的取舍是同一条原则（空回复比奇怪的回复更没用）。
     * 同时在正文前加一行短提示，说明这是被预算截断的思考内容，不是完整答案。
     */
    let reasoningFallback = false
    for (const choice of completion.choices) {
      const message = choice?.message
      if (message === undefined || message === null) continue
      /**
       * 有工具调用时 `content` 为空是**正确**的，不是「模型没答」。
       *
       * OpenAI 的语义：assistant 决定调工具时，正文留空、`tool_calls` 承载
       * 全部意图。此时若把 `reasoning_content` 顶到 `content` 上，客户端会
       * 看到「一段思考文字 + 一个工具调用」，而正文既不是答案也不是工具参数；
       * 有些客户端还会把这段文字当成用户可见回复播出去。
       *
       * 同一份 completion 在流式聚合路径里本来就带着 reasoning_content，
       * 客户端拿得到思考内容；这里不需要再替它「补正文」。
       */
      if (Array.isArray(message.tool_calls) && message.tool_calls.length > 0) continue
      const content = typeof message.content === 'string' ? message.content.trim() : ''
      if (content !== '') continue
      const thought = typeof message.reasoning_content === 'string' ? message.reasoning_content.trim() : ''
      if (thought === '') continue
      message.content = choice.finish_reason === 'length'
        ? `（思考被输出预算截断，以下为思考内容）\n${thought}`
        : thought
      reasoningFallback = true
      if (choice.finish_reason === 'length') choice.finish_reason = 'stop'
    }
    if (reasoningFallback) this.counters.reasoningFallbacks++
    if (wantsStream) {
      response.writeHead(200, streamHeaders)
      return response.end(completionToSse(completion))
    }
    return this.#send(response, 200, completion)
  }

  /** @type {string[]} */
  modelCache = []

  /** @param {string[]} ids */
  setModels(ids) {
    this.modelCache = [...new Set(ids)]
  }

  async models() {
    return this.modelCache
  }
}

/**
 * `/v1/models` 的单条模型描述。
 *
 * 只报 `{id, object, owned_by}` 时，客户端会把模型当成纯文本输入：DSH 的贴图
 * 入口置灰、其它客户端「选择图片」按钮不可点。把输入模态按 OpenAI / OpenRouter
 * 的通行字段报全，客户端才会开放图片入口。
 *
 * 注意这里报的是**展示字段**：pi-ai 真正读的是 provider 画像里的 `input`，
 * 两处都写才不会出现「界面说支持、发出去被拒」。
 *
 * @param {string} id
 * @param {boolean} [vision]
 */
export function modelEntry(id, vision = true) {
  const model = MODEL_CATALOG[canonicalModelId(id)]
  const input = vision ? ['text', 'image'] : ['text']
  return {
    id,
    object: 'model',
    owned_by: 'cnb',
    ...(model ? {
      name: model.label,
      context_length: model.contextWindow,
      max_completion_tokens: model.maxTokens,
      reasoning_efforts: model.efforts,
      default_reasoning_effort: highestEffort(id),
    } : {}),
    input_modalities: input,
    output_modalities: ['text'],
    architecture: { input_modalities: input, output_modalities: ['text'] },
    capabilities: { vision, tool_calls: true, streaming: true },
    supports_images: vision,
    supports_vision: vision,
  }
}

/** 从请求里取 bearer key；`?key=` 也接受，方便浏览器直接点 `/v1/models` 自检。 */function readBearer(request) {
  const header = String(request.headers.authorization ?? '')
  if (header.toLowerCase().startsWith('bearer ')) return header.slice(7).trim()
  const url = new URL(request.url ?? '/', 'http://localhost')
  return (url.searchParams.get('key') ?? '').trim()
}

export { dropOrphanTools, foldSystem, obfuscateNonUser, repairText }
export { classifyGatewayError, repairForGateway, sanitizePayload } from './model-guard.js'

/** 请求形状摘要：只描述结构，不含内容。 */
export function describeShape(payload) {
  const messages = Array.isArray(payload?.messages) ? payload.messages : []
  return {
    keys: Object.keys(payload ?? {}).sort(),
    messageCount: messages.length,
    roles: messages.map((m) => m?.role ?? null),
    // 每条消息的 content 类型（string / array / null / 其它）+ 段类型
    contents: messages.map((m) => {
      const content = m?.content
      if (typeof content === 'string') return `string(${content.length})`
      if (Array.isArray(content)) return `array[${content.map((p) => p?.type ?? typeof p).join(',')}]`
      if (content === null) return 'null'
      if (content === undefined) return 'absent'
      return typeof content
    }),
    toolCount: Array.isArray(payload?.tools) ? payload.tools.length : 0,
    maxTokens: payload?.max_tokens ?? null,
  }
}
