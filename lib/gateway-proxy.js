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

/** 默认监听端口：若干自建栈会在本机跑本地代理，取一个不容易撞的值。 */
export const DEFAULT_PROXY_PORT = 8793
const DEFAULT_HOST = '127.0.0.1'
const MAX_BODY = 32 * 1024 * 1024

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
export function attemptLadder(payload, options = {}) {
  const first = sanitizePayload(payload, options)
  const folded = foldSystem(first.payload)
  const masked = obfuscateNonUser(folded)
  const rows = [{ level: 0, body: first.payload, changes: first.changes }]
  if (folded !== first.payload) rows.push({ level: 1, body: folded, changes: [...first.changes, 'fold-system'] })
  if (masked !== folded) rows.push({ level: 2, body: masked, changes: [...first.changes, 'fold-system', 'obfuscate'] })
  return rows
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
    this.counters = { requests: 0, repairs: 0, fingerprints: 0, failures: 0, images: 0, imagesInlined: 0, imagesFailed: 0 }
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
    const url = this.upstreamOf(credential.repo, options.flavour ?? 'v2')
    const { payload: body, changes } = normalizeProtocol(prepared)
    // Drop only orphaned tool results. Do not clone or rewrite the transcript.
    if (body.messages.some(message => message?.role === 'tool')) {
      body.messages = body.messages.slice()
      const dropped = dropOrphanTools(body.messages)
      if (dropped) changes.push(`drop:orphan-tool×${dropped}`)
    }
    const started = performance.now()
    const result = (status, reason, extra = {}) => ({
      ok: !reason, status: status || 502, reason, repo: credential.repo, url,
      attempts: [{ level: 0, changes, status, reason, elapsedMs: Math.round(performance.now() - started) }],
      ...extra,
    })
    try {
      const response = await fetch(url, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${credential.token}`,
          'content-type': 'application/json',
          accept: 'text/event-stream',
          'user-agent': 'dsh-cnb-gateway/0.2',
        },
        body: JSON.stringify(body),
        signal: options.signal,
      })
      if (!response.ok) {
        const text = await response.text()
        const reason = classifyGatewayError(response.status, text)
        if (reason.kind === 'fingerprint') this.counters.fingerprints++
        // Keep response details out of lastCall, which is used for diagnostics.
        return result(response.status, reason, {
          errorBody: gatewayErrorBody(text, reason, response.status),
          retryAfter: response.headers.get('retry-after'),
        })
      }
      if (!response.body) return result(502, invalidResponse('上游没有返回响应体'))
      if (changes.length) this.counters.repairs++
      this.levels.set(0, (this.levels.get(0) ?? 0) + 1)
      return result(response.status, null, { response })
    } catch (error) {
      return result(0, { kind: 'network', label: `连不上网关：${error?.message ?? error}`, fix: '检查网络与本机 DNS。', code: null })
    }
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
  const input = vision ? ['text', 'image'] : ['text']
  return {
    id,
    object: 'model',
    owned_by: 'cnb',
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
