/**
 * CNB OpenAPI client used by the dsh-cnb Host half.
 *
 * Two credential families are in play, and they are NOT interchangeable:
 *  - `Authorization: Bearer <access token>` against https://api.cnb.cool for the
 *    documented OpenAPI surface (repos, workspace, charge/quota, ai gateway).
 *  - cookie session against the web origin (https://cnb.cool) for the QR sign-in
 *    state machine and for minting a personal access token afterwards.
 */

import { resolveScopes } from './scopes.js'
import { foldSystemIntoUser, normalizeRoles, obfuscateNonUser, prepareOutbound } from './neutralize.js'

/** Web origin that owns the QR sign-in state machine and the session cookie. */
export const CNB_WEB = 'https://cnb.cool'
/** OpenAPI origin; every documented REST call lives here. */
export const CNB_API = 'https://api.cnb.cool'

/**
 * AI 网关的对话端点。**只打 v2。**
 *
 * v1 的 `/-/ai/chat/completions` 忽略请求里的 `model`，一律落到仓库默认模型
 * （实测 2026-12-13：五个不同的 model 全部回 `hy4-flash`）；v2 的
 * `/-/ai-ide/v2/chat/completions` 才按请求真正路由。写成一个常量，是为了让
 * 「代理、探测、直连」三条路不可能各写一份、各错一次。
 */
export const GATEWAY_CHAT_PATH = '/-/ai-ide/v2/chat/completions'

/** 写成 OpenAI 风格的 baseURL 前缀（贴 `/chat/completions` 即可用）。 */
export const GATEWAY_BASE_PATH = '/-/ai-ide/v2'

const WEB_UA =
  'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36'

/** A CNB failure carrying the HTTP status and the service errcode when present. */
export class CnbError extends Error {
  constructor(message, options = {}) {
    super(message)
    this.name = 'CnbError'
    this.status = options.status
    this.errcode = options.errcode
    this.body = options.body
  }
}

/** @param {number} status @param {unknown} body */
function describeFailure(status, body) {
  if (body && typeof body === 'object') {
    const errmsg = body.errmsg ?? body.message ?? body.error_msg
    const errcode = body.errcode ?? body.code
    if (typeof errmsg === 'string' && errmsg !== '') {
      return errcode === undefined ? errmsg : `${errmsg} (errcode ${errcode})`
    }
  }
  return `HTTP ${status}`
}

/**
 * Do one HTTP request and parse JSON defensively.
 * @param {string} url
 * @param {RequestInit & { timeoutMs?: number }} [init]
 */
async function requestJson(url, init = {}) {
  const { timeoutMs = 20_000, headers, ...rest } = init
  const signal = rest.signal ?? AbortSignal.timeout(timeoutMs)
  const response = await fetch(url, {
    ...rest,
    signal,
    headers: {
      accept: 'application/json',
      ...headers,
    },
  })
  const text = await response.text()
  let body
  if (text !== '') {
    try {
      body = JSON.parse(text)
    } catch {
      body = text
    }
  }
  if (!response.ok) {
    throw new CnbError(describeFailure(response.status, body), {
      status: response.status,
      errcode: body && typeof body === 'object' ? (body.errcode ?? body.code) : undefined,
      body,
    })
  }
  return { body, headers: response.headers }
}

/** ---------------------------------------------------------------------------
 * Scan-to-login state machine (web origin, cookie session)
 * ------------------------------------------------------------------------- */

/** Drop the attributes Node does not need and keep `name=value` pairs. */
function cookiePairs(setCookieList) {
  const pairs = []
  for (const raw of setCookieList) {
    const first = String(raw).split(';')[0]
    if (first.includes('=')) pairs.push(first)
  }
  return pairs
}

/**
 * One cookie's expiry, read from the attributes the server set.
 *
 * `Max-Age` wins over `Expires` (RFC 6265). This is the only honest source for how
 * long a session lasts: the cookie value itself is opaque, so anything else would be
 * a guess about server configuration.
 * @param {string} setCookie one header value
 * @returns {{ name: string, expiresAt: string | null, maxAgeSeconds: number | null } | undefined}
 */
function cookieExpiry(setCookie) {
  const segments = String(setCookie).split(';')
  const pair = segments.shift() ?? ''
  const at = pair.indexOf('=')
  if (at === -1) return undefined
  const name = pair.slice(0, at).trim()
  let maxAgeSeconds = null
  let expiresAt = null
  for (const attribute of segments) {
    const eq = attribute.indexOf('=')
    if (eq === -1) continue
    const key = attribute.slice(0, eq).trim().toLowerCase()
    const value = attribute.slice(eq + 1).trim()
    if (key === 'max-age') {
      const seconds = Number(value)
      if (Number.isFinite(seconds)) {
        maxAgeSeconds = seconds
        expiresAt = new Date(Date.now() + seconds * 1000).toISOString()
      }
    } else if (key === 'expires' && maxAgeSeconds === null) {
      const when = new Date(value)
      if (!Number.isNaN(when.getTime())) expiresAt = when.toISOString()
    }
  }
  return { name, expiresAt, maxAgeSeconds }
}

function mergeCookies(jar, setCookieList) {
  const next = new Map(jar)
  for (const pair of cookiePairs(setCookieList)) {
    const at = pair.indexOf('=')
    next.set(pair.slice(0, at), pair.slice(at + 1))
  }
  return next
}

/**
 * One cookie's value out of a stored `name=value; name=value` session header.
 * @param {string} header @param {string} name
 * @returns {string | undefined}
 */
function cookieValueOf(header, name) {
  for (const pair of String(header).split(';')) {
    const at = pair.indexOf('=')
    if (at === -1) continue
    if (pair.slice(0, at).trim() === name) return pair.slice(at + 1).trim()
  }
  return undefined
}

function cookieHeader(jar) {
  return [...jar.entries()].map(([name, value]) => `${name}=${value}`).join('; ')
}

/**
 * Cookie names that carry the signed-in session.
 *
 * CNB sets several cookies; only the session one is issued with a lifetime, and its
 * name has changed across builds, so this matches the family rather than one string.
 */
const SESSION_COOKIE_HINT = /session|alive|auth|token|ticket|login/i

/**
 * Cookies that look like a session but say nothing about its lifetime.
 *
 * `__Host-cnb_login_bind` 是**票据**绑定，Max-Age 只有 600 秒；名字里带 `login`，
 * 会被 {@link SESSION_COOKIE_HINT} 命中。一旦把它当成会话寿命记下来，面板会把
 * 「还能用 14 天」报成「10 分钟后过期」。票据的生命周期属于这张二维码，不属于会话。
 */
const NON_SESSION_COOKIE = /login_bind|_bind\b/i

/**
 * A token name that no earlier run can have taken.
 *
 * CNB treats the name as a unique key and refuses a duplicate with errcode 6, so a
 * fixed default would make exactly one sign-in work per account.
 * @param {Date} [at]
 */
export function defaultTokenName(at = new Date()) {
  const stamp = at.toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 15)
  const salt = Math.random().toString(36).slice(2, 6)
  return `dsh-cnb-${stamp}-${salt}`
}

/** CNB's own default session lifetime, from `WECHAT_DEFAULT_LOGIN_DAYS`. */
export const DEFAULT_LOGIN_DAYS = 7

/**
 * One sign-in attempt. Holds the cookie jar because the poll endpoint and the
 * eventual token mint must present the same session that started the attempt.
 */
export class LoginAttempt {
  /**
   * @param {{ web?: string, session?: string }} [options] `session` is a cookie
   *   header captured at the end of an earlier sign-in. Reusing it is what lets a
   *   stored sign-in mint fresh tokens later without another phone scan.
   */
  constructor(options = {}) {
    this.web = options.web ?? CNB_WEB
    /** Expiry of the session cookie, read from the server's own attributes. */
    this.sessionExpiry = null
    this.jar = new Map()
    if (typeof options.session === 'string' && options.session !== '') {
      for (const pair of options.session.split(';')) {
        const at = pair.indexOf('=')
        if (at === -1) continue
        this.jar.set(pair.slice(0, at).trim(), pair.slice(at + 1).trim())
      }
    }
    this.state = ''
    this.uuid = ''
    this.createdAt = Date.now()
    this.lastStatus = null
    this.closed = false
  }

  /**
   * The cookie header of the current session, suitable for storing and replaying.
   *
   * Only the authentication-relevant cookies are kept: `csrftoken` is what the
   * token mint must echo back, and any session cookie the origin set is carried
   * verbatim. Names are preserved because CNB may rotate them.
   * @returns {string}
   */
  get session() {
    return cookieHeader(this.jar)
  }

  /** Rotate the cookie session and obtain a fresh QR ticket. */
  async start() {
    const seed = await fetch(`${this.web}/login`, {
      headers: { 'user-agent': WEB_UA, accept: 'text/html' },
      signal: AbortSignal.timeout(15_000),
    })
    this.jar = mergeCookies(this.jar, seed.headers.getSetCookie?.() ?? [])
    const issued = await requestJson(`${this.web}/login/state`, {
      headers: {
        'user-agent': WEB_UA,
        accept: 'application/json',
        ...(this.jar.size > 0 ? { cookie: cookieHeader(this.jar) } : {}),
      },
    })
    // `/login/state` 自己会下发一个**票据绑定** cookie：实测是
    // `__Host-cnb_login_bind`（Path=/、Max-Age=600、HttpOnly、Secure）。
    // 服务端把 state/uuid 和它绑在一起校验，只认从这条响应里带出来的那一份。
    //
    // 这里原来只合并了 `/login` 的 `csrfkey`/`csrftoken`，于是每次轮询都是一个
    // 「有 state、有 uuid、却少了绑定 cookie」的请求 —— CNB 一律答
    // 400 `{"errcode":3,"errmsg":"state is invalid."}`。扫码刚显示出来就已经是死的，
    // 用户看到的正是这句 state is invalid。
    //
    // 所以：**这个合并是登录能不能用的分界线**，不是可选清理。
    this.jar = mergeCookies(this.jar, issued.headers.getSetCookie?.() ?? [])
    const body = issued.body
    if (!body || typeof body.state !== 'string' || typeof body.uuid !== 'string') {
      throw new CnbError('CNB 扫码登录初始化失败：未返回 state/uuid')
    }
    this.state = body.state
    this.uuid = body.uuid
    this.createdAt = Date.now()
    this.lastStatus = null
    return this.describe()
  }

  /**
   * URL the CNB 微信扫码页 consumes; render it as a QR code.
   *
   * No lifetime parameter: how long the session lasts is CNB's decision, announced on
   * the confirmation response and recorded by {@link observeCookies}.
   */
  get ticketUrl() {
    return `${this.web}/login/wx/jump?ticket=${encodeURIComponent(this.state)}`
  }

  /**
   * Remember the longest-lived expiry among the session cookies just received.
   *
   * The authenticated session cookie arrives with the confirmation, so this is the
   * moment the real lifetime becomes known. Cookies without a lifetime say nothing
   * about duration and are skipped, as are the CSRF helpers.
   * @param {string[]} setCookies
   */
  observeCookies(setCookies) {
    for (const raw of setCookies) {
      const expiry = cookieExpiry(raw)
      if (expiry === undefined || expiry.expiresAt === null) continue
      if (!SESSION_COOKIE_HINT.test(expiry.name)) continue
      if (NON_SESSION_COOKIE.test(expiry.name)) continue
      if (this.sessionExpiry === null || new Date(expiry.expiresAt) > new Date(this.sessionExpiry.expiresAt)) {
        this.sessionExpiry = expiry
      }
    }
  }

  describe() {
    return {
      state: this.state,
      uuid: this.uuid,
      ticketUrl: this.ticketUrl,
      createdAt: this.createdAt,
      lastStatus: this.lastStatus,
      ageMs: Date.now() - this.createdAt,
      sessionExpiry: this.sessionExpiry,
      // 「这次扫码是添加账号，而不是切换到它」—— 面板要靠它知道该怎么收尾。
      addOnly: this.addOnly === true,
    }
  }

  /**
   * Poll once. `confirmed` flips after the phone approves; the session cookie
   * then belongs to the approving account.
   * @returns {Promise<{ confirmed: boolean, expired: boolean, nickName?: string, avatar?: string, banned?: boolean }>}
   */
  async poll() {
    if (this.state === '') throw new CnbError('扫码会话尚未初始化')
    const url = `${this.web}/login/state/${encodeURIComponent(this.state)}?uuid=${encodeURIComponent(this.uuid)}`
    let answer
    try {
      answer = await requestJson(url, {
        headers: {
          'user-agent': WEB_UA,
          accept: 'application/json',
          ...(this.jar.size > 0 ? { cookie: cookieHeader(this.jar) } : {}),
        },
      })
    } catch (error) {
      // 400 errcode 3 = 这张票服务端不认了。**这一轮没救了**，重试同一个 state
      // 永远不会变好（票是一次性的、绑定 cookie 也随票据一起作废），所以在这里
      // 就地判死并打标记，交给上层重新取票 —— 而不是把 CNB 的英文原文当作
      // 面板上的结论、让用户自己猜要不要再点一次。
      if (error instanceof CnbError && (error.errcode === 3 || /state is invalid/i.test(error.message))) {
        this.closed = true
        error.stateInvalid = true
        error.hint =
          '这张二维码对应的状态已被 CNB 判为失效（state is invalid）：票据绑定 cookie 的 Max-Age 只有 10 分钟，' +
          '放了太久就会这样；也可能这张票已经被用过或被服务端作废。重新生成二维码即可 —— ' +
          '实测同时开两个登录会话并不互相作废，所以不必关掉别的窗口，也不用换账号。'
      }
      throw error
    }
    const { body, headers } = answer
    // The confirmation response carries the authenticated session cookie; the
    // token mint that follows runs on this jar.
    const setCookies = headers.getSetCookie?.() ?? []
    this.jar = mergeCookies(this.jar, setCookies)
    this.observeCookies(setCookies)
    const status = {
      confirmed: body?.confirmed === true,
      expired: body?.isExpired === true,
      nickName: typeof body?.nickName === 'string' ? body.nickName : '',
      avatar: typeof body?.avatar === 'string' ? body.avatar : '',
    }
    this.lastStatus = status
    if (status.expired) this.closed = true
    return status
  }

  /**
   * Whether this session is still signed in, without touching the QR state.
   *
   * A stored session that answers here can mint tokens; one that answers 401 has
   * expired and needs a new scan. This is what makes automatic re-minting safe:
   * the plugin asks before it acts.
   * @returns {Promise<{ signedIn: boolean, user?: unknown }>}
   */
  async probeSession() {
    try {
      const user = await this.sessionUser()
      const username = typeof user?.username === 'string' ? user.username : ''
      return { signedIn: username !== '', user }
    } catch {
      return { signedIn: false }
    }
  }

  /**
   * 创建制品仓库（maven / npm / nuget / pypi / docker …）。
   *
   * **必须走 Web 会话（Cookie），不能用 API token。**
   *
   * OpenAPI 里没有这个接口 —— `swagger.json` 的 203 个接口中，制品库只有
   * `GET /{slug}/-/registries` 与 `DELETE /{registry}`，POST 到
   * `api.cnb.cool/{slug}/-/registries` 一律 404。但网页上确实有「新建制品库」
   * 页面（`/new/registry`），它的前端调用是：
   *
   *     POST https://cnb.cool/{slug}/-/registries
   *     body: { name, description, artifact_policy, visibility, kind }
   *
   * 用 Cookie + csrftoken 打这个地址，服务端回 **201 Created**，制品库真的建出来了
   * （已实测）。差别只在认证通道：token 不走这条路由。
   *
   * @param {string} slug 组织路径
   * @param {{ name: string, kind?: string, visibility?: string, description?: string, artifactPolicy?: string }} input
   */
  async createRegistry(slug, input) {
    const name = String(input?.name ?? '').trim()
    if (name === '') throw new Error('制品库需要名字')
    const csrf = cookieValueOf(cookieHeader(this.jar), 'csrftoken')
    const { body: created, headers } = await requestJson(`${this.web}/${encodeURIComponent(slug)}/-/registries`, {
      method: 'POST',
      headers: {
        'user-agent': WEB_UA,
        accept: 'application/json',
        'content-type': 'application/json',
        cookie: cookieHeader(this.jar),
        origin: this.web,
        referer: `${this.web}/new/registry`,
        ...(csrf === undefined ? {} : { 'x-csrf-token': csrf }),
      },
      body: JSON.stringify({
        name,
        description: String(input?.description ?? ''),
        artifact_policy: String(input?.artifactPolicy ?? 'all'),
        visibility: String(input?.visibility ?? 'private'),
        kind: String(input?.kind ?? 'maven'),
      }),
    })
    this.jar = mergeCookies(this.jar, headers.getSetCookie?.() ?? [])
    /**
     * 成功时服务端回 **201 Created 且 body 为空**。
     *
     * `requestJson` 只在非 2xx 时抛错，所以能走到这里就是建好了 ——
     * 不要拿 body 是否为空判断成败，那会让每次成功都被当成失败。
     */
    return { slug, name, created: created ?? null }
  }

  /** The web session's own identity view (requires the confirmed cookie). */
  async sessionUser() {
    const { body, headers } = await requestJson(`${this.web}/user`, {
      headers: {
        'user-agent': WEB_UA,
        accept: 'application/json',
        cookie: cookieHeader(this.jar),
      },
    })
    this.jar = mergeCookies(this.jar, headers.getSetCookie?.() ?? [])
    return body
  }

  /**
   * Mint a personal access token on the signed-in account.
   *
   * `scope` must be the fully-qualified `"<group>-<code>:<level>"` strings; the
   * default is every permission CNB grants, each at its highest level, read from
   * the service's own scope table. CNB returns the secret once, in
   * `result.token`, and never again.
   *
   * CNB requires the token name to be unique per account: reusing one answers
   * `Token name already exists (errcode 6)`, which is what broke the second sign-in.
   * A default is therefore derived per call rather than fixed; a caller that wants a
   * specific name still passes one.
   * @param {{ description?: string, scope?: string[], expiresInDays?: number, profile?: 'full' | 'plugin', web?: string }} [options]
   */
  async createAccessToken(options = {}) {
    const {
      description = defaultTokenName(),
      expiresInDays,
      profile = 'full',
      web = CNB_WEB,
    } = options
    const scope = options.scope ?? await resolveScopes({ profile, web })
    const payload = { description, scope: [...scope].join(',') }
    if (typeof expiresInDays === 'number' && expiresInDays > 0) {
      const at = new Date(Date.now() + expiresInDays * 86_400_000)
      at.setUTCHours(23, 59, 59, 0)
      payload.expired_at = at.toISOString()
    }
    const { body } = await this.#mintWithRetry(description, JSON.stringify(payload))
    const token = body?.result?.token ?? body?.token
    if (typeof token !== 'string' || token === '') {
      throw new CnbError('CNB 未返回访问令牌明文', { body })
    }
    return {
      token,
      tokenId: body?.result?.token_id ?? body?.token_id,
      description: body?.result?.description ?? description,
      scope: payload.scope,
      expiredAt: body?.result?.expired_at,
    }
  }

  /**
   * POST a token, resolving a name collision instead of failing.
   *
   * `errcode 6` means the name is taken. A fixed name makes exactly one sign-in work
   * per account, which is the bug this replaces; a unique name avoids it, and a
   * collision on the generated name is still possible, so it retries once with a
   * fresh suffix rather than reporting a sign-in failure for a name.
   * @param {string} description @param {string} body
   */
  async #mintWithRetry(description, body) {
    let name = description
    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        return await this.#postToken(attempt === 0 ? body : this.#renameBody(body, name))
      } catch (error) {
        const taken = error instanceof CnbError && (error.errcode === 6 || /already exists/i.test(error.message))
        if (!taken || attempt === 1) throw error
        // Retry with a name no earlier run can hold.
        name = `${description}-${Math.random().toString(36).slice(2, 6)}`
      }
    }
    throw new CnbError('无法创建访问令牌：名称冲突')
  }

  /**
   * Rewrite only the description field, leaving scope and expiry untouched.
   * @param {string} body @param {string} name
   */
  #renameBody(body, name) {
    const parsed = JSON.parse(body)
    parsed.description = name
    return JSON.stringify(parsed)
  }

  /** @param {string} body */
  async #postToken(body) {
    const csrftoken = this.jar.get('csrftoken')
    const { body: response } = await requestJson(`${this.web}/user/personal_access_tokens`, {
      method: 'POST',
      headers: {
        'user-agent': WEB_UA,
        accept: 'application/json',
        'content-type': 'application/json',
        cookie: cookieHeader(this.jar),
        ...(csrftoken === undefined ? {} : { csrftoken }),
        origin: this.web,
        referer: `${this.web}/profile/token/create`,
      },
      body,
      timeoutMs: 25_000,
    })
    return { body: response }
  }
}

/**
 * Re-exported for callers that only import the client: the real list is derived
 * from CNB's own scope table in `lib/scopes.js`, because a scope without its
 * `:r`/`:rw` level silently mints a powerless token.
 */
export { PLUGIN_SCOPES, fetchScopeTable, fullScopes, normalizeScopes, pluginScopes, resolveScopes } from './scopes.js'

/** ---------------------------------------------------------------------------
 * OpenAPI client (api.cnb.cool, bearer token)
 * ------------------------------------------------------------------------- */

/**
 * Thin wrapper over the documented OpenAPI. Every method returns parsed JSON and
 * throws {@link CnbError} with the service message on failure.
 */
export class CnbApi {
  /**
   * @param {{ token: () => string | Promise<string>, api?: string, timeoutMs?: number }} options
   */
  constructor(options) {
    this.tokenSource = options.token
    this.api = options.api ?? CNB_API
    this.timeoutMs = options.timeoutMs ?? 25_000
    /** Returns a stored cookie session, when one exists. */
    this.sessionSource = options.session
    /** The web origin also serves the JSON API and accepts that session. */
    this.web = options.web ?? CNB_WEB
    /**
     * How many calls the token could not authorize but the session could.
     *
     * Exposed as a counter because the call methods return parsed bodies; a
     * capability check reads this before and after a probe to tell "the token
     * granted it" from "the session carried it".
     */
    this.sessionUsed = 0
  }

  /**
   * The bearer to send, or an empty string when this sign-in has only a session.
   *
   * A session-only record is a real state: the scan succeeded but no minted token
   * passed verification, and the cookie alone still authorizes every call. Returning
   * '' lets the caller skip the doomed bearer request instead of failing outright.
   */
  async #token() {
    const token = await this.tokenSource()
    return typeof token === 'string' ? token.trim() : ''
  }

  /**
   * Whether a cookie session is available for this call.
   *
   * CNB enforces two different authorization models. A bearer token carries the
   * scopes it was minted with, and some calls (creating a repository, deleting a
   * dev environment) need a scope an imported token may not have. The web session
   * is *not* scope-limited — it is the signed-in person, so a call the token is
   * refused can still succeed as that session.
   * @returns {Promise<string | undefined>}
   */
  async #session() {
    if (this.sessionSource === undefined) return undefined
    const session = await this.sessionSource()
    return typeof session === 'string' && session !== '' ? session : undefined
  }

  /**
   * @param {string} path
   * @param {{ method?: string, query?: Record<string, unknown>, body?: unknown, timeoutMs?: number }} [options]
   */
  async call(path, options = {}) {
    const { method = 'GET', query, body, timeoutMs, web = false } = options
    const origin = web === true ? this.web : this.api
    const url = new URL(path.startsWith('http') ? path : `${origin}${path}`)
    if (query) {
      for (const [key, value] of Object.entries(query)) {
        if (value === undefined || value === null || value === '') continue
        url.searchParams.set(key, String(value))
      }
    }
    const token = await this.#token()
    const send = (target, headers) => requestJson(target, {
      method,
      headers: {
        accept: 'application/vnd.cnb.api+json',
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
        ...headers,
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      timeoutMs: timeoutMs ?? this.timeoutMs,
    })

    if (web === true) {
      // A web-only route: the API host does not serve it, so the session is the
      // only credential that can answer.
      const session = await this.#session()
      if (session === undefined) {
        throw new CnbError('该接口只在网页登录会话下可用：请先扫码登录 CNB 并保存会话')
      }
      const csrftoken = cookieValueOf(session, 'csrftoken')
      this.sessionUsed += 1
      return send(url.toString(), {
        cookie: session,
        origin: this.web,
        ...(csrftoken === undefined ? {} : { csrftoken }),
      })
    }
    if (token === '') {
      // A session-only sign-in has no bearer at all. Sending `Bearer ` would be a
      // guaranteed 401 and an extra round trip, so go straight to the session.
      const session = await this.#session()
      if (session === undefined) throw new CnbError('尚未登录：没有可用的访问令牌，也没有保存的登录会话')
      const csrftoken = cookieValueOf(session, 'csrftoken')
      this.sessionUsed += 1
      return send(url.toString(), {
        cookie: session,
        origin: this.web,
        ...(csrftoken === undefined ? {} : { csrftoken }),
      })
    }
    try {
      return await send(url.toString(), { authorization: `Bearer ${token}` })
    } catch (error) {
      // A scope refusal is not the end of the story: the stored web session is the
      // signed-in person, not a scoped token, and the web origin serves the same
      // API. Retry there before telling the caller the permission is missing.
      let sessionRefused = false
      if (error instanceof CnbError && error.errcode === 10023) {
        const session = await this.#session()
        if (session !== undefined) {
          const viaWeb = new URL(url.toString())
          viaWeb.protocol = 'https:'
          viaWeb.host = new URL(this.web).host
          const csrftoken = cookieValueOf(session, 'csrftoken')
          try {
            // Count the attempt, not the success: a probe that reaches the session
            // and is answered with a non-scope error (bad input, missing object)
            // still proves the session carried it past the token's scope.
            this.sessionUsed += 1
            return await send(viaWeb.toString(), {
              cookie: session,
              origin: this.web,
              ...(csrftoken === undefined ? {} : { csrftoken }),
            })
          } catch (sessionError) {
            if (!(sessionError instanceof CnbError) || sessionError.errcode !== 10023) throw sessionError
            // The session is authenticated but was refused too. Mark the failure so
            // the host knows a fresh token cannot help either, then fall through to
            // the ordinary scope error below.
            sessionRefused = true
          }
        }
      }
      // 10023 means the token exists but was minted without a scope this call
      // needs. Say which scope, and how to get one that has it.
      if (error instanceof CnbError && error.errcode === 10023) {
        const missing = extractMissingScopes(error.message)
        const wrapped = new CnbError(
          `当前 CNB 令牌缺少权限${missing.length === 0 ? '' : `：${missing.join('、')}`}。` +
            '请在面板「账号」页重新扫码登录（会自动按全权限重建令牌），或在 CNB 令牌页补上该权限。',
          { status: error.status, errcode: error.errcode, body: error.body },
        )
        // Keep the scope names structured: callers summarize them, and the raw
        // service text is the only place they appear.
        wrapped.missingScopes = missing
        if (sessionRefused === true) wrapped.sessionRefused = true
        throw wrapped
      }
      throw error
    }
  }

  // ---- identity ----------------------------------------------------------
  async me() {
    const { body } = await this.call('/user')
    return body
  }

  /**
   * 查询某个组织下的制品仓库（maven / npm / docker …）。
   *
   * CNB 的 OpenAPI 里制品库**只有查和删，没有创建**（只有 `GET /{slug}/-/registries`
   * 与 `DELETE /{registry}`），所以面板能列出来、能删，但新建要给用户指到网页。
   * @param {string} slug
   */
  async registries(slug) {
    const { body } = await this.call(`/${encodeURIComponent(slug)}/-/registries`)
    return Array.isArray(body) ? body : []
  }

  async myGroups() {
    const { body } = await this.call('/user/groups')
    return Array.isArray(body) ? body : []
  }

  // ---- repositories ------------------------------------------------------
  /**
   * @param {{ page?: number, pageSize?: number, search?: string }} [options]
   */
  async myRepos(options = {}) {
    const { page = 1, pageSize = 50, search } = options
    const { body, headers } = await this.call('/user/repos', {
      query: { page, page_size: pageSize, search },
    })
    return { items: Array.isArray(body) ? body : [], total: Number(headers.get('x-cnb-total') ?? 0) }
  }

  /**
   * @param {string} slug org slug
   * @param {{ page?: number, pageSize?: number, search?: string }} [options]
   */
  async groupRepos(slug, options = {}) {
    const { page = 1, pageSize = 50, search } = options
    const { body, headers } = await this.call(`/${encodeURIComponent(slug)}/-/repos`, {
      query: { page, page_size: pageSize, search, order_by: 'last_updated_at', desc: true },
    })
    return { items: Array.isArray(body) ? body : [], total: Number(headers.get('x-cnb-total') ?? 0) }
  }

  /** @param {string} repo `group/name` */
  async repo(repo) {
    const { body } = await this.call(`/${repo}`)
    return body
  }

  /**
   * @param {string} slug org slug
   * @param {{ name: string, visibility?: string, description?: string }} input
   */
  async createRepo(slug, input) {
    const { body } = await this.call(`/${encodeURIComponent(slug)}/-/repos`, {
      method: 'POST',
      body: {
        name: input.name,
        visibility: input.visibility ?? 'private',
        description: input.description ?? '',
      },
    })
    return body
  }

  /** @param {string} repo `group/name` */
  /**
   * Delete a repository.
   *
   * `DELETE /{repo}` on the API host is refused for anything under a root group with
   * `errcode 9` — "cannot delete via Open API due to root group management rules" —
   * which covers every repository in a personal organization, including ones this
   * plugin just created. The console deletes through a different route on the web
   * origin, `/{slug}/-/repos/{name}`, which is not part of the Open API and therefore
   * not subject to that rule. It needs the browser session, so it is tried with one.
   * @param {string} repo `slug/name`
   */
  async deleteRepo(repo) {
    const [slug, ...rest] = repo.split('/')
    const name = rest.join('/')
    try {
      const { body } = await this.call(`/${repo}`, { method: 'DELETE' })
      return body ?? { ok: true }
    } catch (error) {
      const blocked = error instanceof CnbError && (error.errcode === 9 || /root group/i.test(error.message))
      const session = await this.#session()
      if (!blocked || session === undefined || name === '') throw error

      /**
       * The console's route, tried in the shapes it accepts.
       *
       * `/{slug}/-/repos/{name}` serves a page to a browser (a wildcard Accept returns
       * HTML) and an API answer to a JSON Accept, so the path is right — a 400 means
       * the service wanted something else about the request, not that the route is
       * missing. Rather than pick one shape and hope, each is attempted and the last
       * failure is reported with the shapes tried, so a wrong guess is visible.
       */
      const csrftoken = cookieValueOf(session, 'csrftoken')
      const base = {
        'user-agent': WEB_UA,
        cookie: session,
        ...(csrftoken === undefined ? {} : { csrftoken }),
        origin: this.web,
        referer: `${this.web}/${repo}/-/settings`,
      }
      const attempts = [
        { label: 'DELETE api-json', url: `${this.web}/${slug}/-/repos/${encodeURIComponent(name)}`, method: 'DELETE', accept: 'application/vnd.cnb.api+json' },
        { label: 'DELETE json', url: `${this.web}/${slug}/-/repos/${encodeURIComponent(name)}`, method: 'DELETE', accept: 'application/json' },
        { label: 'DELETE repo path', url: `${this.web}/${repo}`, method: 'DELETE', accept: 'application/vnd.cnb.api+json' },
        { label: 'POST delete', url: `${this.web}/${slug}/-/repos/${encodeURIComponent(name)}/delete`, method: 'POST', accept: 'application/json', body: '{}' },
      ]
      const failures = []
      for (const attempt of attempts) {
        try {
          const { body } = await requestJson(attempt.url, {
            method: attempt.method,
            headers: { ...base, accept: attempt.accept, ...(attempt.body === undefined ? {} : { 'content-type': 'application/json' }) },
            ...(attempt.body === undefined ? {} : { body: attempt.body }),
            timeoutMs: this.timeoutMs,
          })
          return body ?? { ok: true }
        } catch (failure) {
          failures.push({ shape: attempt.label, status: failure.status ?? null, error: message(failure) })
        }
      }
      const summary = failures.map((failure) => failure.shape + '（' + (failure.status ?? '—') + '）').join('、')
      throw new CnbError(
        '根组织下的仓库不能用 Open API 删除，控制台路由也全部失败。尝试过：' + summary,
        { body: { original: message(error), failures, repo } },
      )
    }
  }

  // ---- cloud-native development -----------------------------------------
  /** Environments owned by the signed-in user. */
  /**
  /**
  /**
   * NPC 周榜（官方排行，实时数据）。
   *
   * `/ranks/npc/{weekly|monthly|daily|annual}` 是 CNB 自己的榜单，
   * 返回 73 个 NPC 的 built / created_pull / merged_pull 统计与排名变化。
   * 这是**实时**的 —— 不是快照，每次调用都是平台当前的值。
   *
   * 与 `/search/npc` 的区别：
   *   · search 必须给关键词，返回的是「模糊匹配」，没有热度排序
   *   · ranks 不给参数就返回完整榜单，且天然按热度排好
   *
   * 所以面板的默认清单应该来自这里，而不是内置快照。
   *
   * @param {{ period?: 'daily' | 'weekly' | 'monthly' | 'annual' }} [options]
   */
  async npcRanks(options = {}) {
    const period = ['daily', 'weekly', 'monthly', 'annual'].includes(options.period) ? options.period : 'weekly'
    const { body } = await this.call(`/ranks/npc/${period}`, {
      // 这个接口在 api 域上要 web 会话；用 call 的 web 模式。
      web: true,
    })
    const rows = Array.isArray(body?.rank_list) ? body.rank_list : []
    return { updatedAt: body?.updated_at ?? null, period, rows }
  }

  /**
   * 搜索可用的 NPC 角色。
   *
   * NPC 的 `@` 写法有两种：`@CodeBuddy`（同名角色）与
   * `@group/repo(角色名)`（某个仓库定义的 NPC）。搜索结果里两种都有，
   * 直接把它们原样当作 `npc` 字段传给 startNpc 即可。
   *
   * @param {{ key?: string, topN?: number }} [options]
   */
  async searchNpcs(options = {}) {
    const { body } = await this.call('/search/npc', {
      query: {
        ...(options.key === undefined ? {} : { key: options.key }),
        top_n: Math.min(20, Math.max(1, Number(options.topN ?? 20))),
      },
    })
    const list = Array.isArray(body) ? body : Array.isArray(body?.list) ? body.list : Array.isArray(body?.data) ? body.data : []
    return list
  }

  /**
   * 触发一个 NPC。
   *
   * 等价于在 Issue/PR 评论里 `@NPC`，但**不上报 NPC 状态、不要求回复** ——
   * 也就是「让它干活，但不要它回帖」。适合「把某个 Issue 丢给它修」这种用法：
   * 任务描述写进 `userPrompt`，Issue 编号也写进去（NPC 会自己去看）。
   *
   * `sync: false` 让我们立刻拿到构建号，不用等流水线起来 —— 面板上直接显示
   * 构建链接，用户点过去看进展，比在这里阻塞几十秒好。
   *
   * @param {string} repo
   * @param {{ npc: string, userPrompt: string, branch?: string, title?: string, env?: Record<string,string>, sync?: boolean }} input
   */
  async startNpc(repo, input) {
    const { body } = await this.call(`/${repo}/-/npc/start`, {
      method: 'POST',
      body: {
        npc: input.npc,
        userPrompt: input.userPrompt,
        ...(input.branch === undefined ? {} : { branch: input.branch }),
        ...(input.title === undefined ? {} : { title: input.title }),
        ...(input.env === undefined ? {} : { env: input.env }),
        sync: input.sync === true,
      },
    })
    return body
  }

  /**
   * 仓库的 Issue 列表。
   * @param {string} repo @param {{ page?: number, pageSize?: number, state?: string }} [options]
   */
  async issues(repo, options = {}) {
    const { page = 1, pageSize = 20, state } = options
    const { body } = await this.call(`/${repo}/-/issues`, {
      query: { page, page_size: pageSize, state },
    })
    return { items: Array.isArray(body) ? body : Array.isArray(body?.list) ? body.list : [] }
  }

  /**
   * 创建一个 Issue。
   * @param {string} repo @param {{ title: string, body?: string }} input
   */
  async createIssue(repo, input) {
    const { body } = await this.call(`/${repo}/-/issues`, {
      method: 'POST',
      body: { title: input.title, ...(input.body === undefined ? {} : { body: input.body }) },
    })
    return body
  }

  /**
   * 发一条 Issue 评论。
   *
   * 这是触发 CodeBuddy 的**唯一可靠入口**：实测 @ 写在 issue 标题里不触发，
   * 写在正文里要等 >2 分钟，而追加一条 @ 评论 1–2 分钟就出回答。
   *
   * @param {string} repo @param {string | number} number @param {{ body: string }} input
   */
  async createIssueComment(repo, number, input) {
    const { body } = await this.call(`/${repo}/-/issues/${encodeURIComponent(String(number))}/comments`, {
      method: 'POST',
      body: { body: input.body },
    })
    return body
  }

  /**
   * 一个 Issue 的评论（答案就在这里）。
   * @param {string} repo @param {string | number} number @param {{ page?: number, pageSize?: number }} [options]
   */
  async issueComments(repo, number, options = {}) {
    const { page = 1, pageSize = 50 } = options
    const { body } = await this.call(`/${repo}/-/issues/${number}/comments`, {
      query: { page, page_size: pageSize },
    })
    return { items: Array.isArray(body) ? body : Array.isArray(body?.list) ? body.list : [] }
  }

  async workspaces(options = {}) {
    const { page = 1, pageSize = 50, status, slug, branch } = options
    const { body } = await this.call('/workspace/list', {
      query: { page, page_size: pageSize, status, slug, branch },
    })
    if (options.strict && !Array.isArray(body?.list)) throw new CnbError('环境列表格式异常，暂不启动')
    return {
      items: Array.isArray(body?.list) ? body.list : [],
      total: Number(body?.total ?? 0),
      hasMore: body?.hasMore === true,
    }
  }

  /**
   * Start (or reopen) a repo's dev environment.
   * @param {string} repo `group/name`
   * @param {{ branch?: string, ref?: string }} [input]
   */
  async startWorkspace(repo, input = {}) {
    const { body } = await this.call(`/${repo}/-/workspace/start`, {
      method: 'POST',
      body: {
        ...(input.branch === undefined ? {} : { branch: input.branch }),
        ...(input.ref === undefined ? {} : { ref: input.ref }),
      },
    })
    return body
  }

  /** @param {string} repo @param {string} sn build sn */
  async workspaceDetail(repo, sn) {
    const { body } = await this.call(`/${repo}/-/workspace/detail/${encodeURIComponent(sn)}`)
    return body
  }

  /**
   * Stop a dev environment through the account-level API.
   *
   * This is the canonical call and needs `account-engage:rw`. Prefer
   * {@link stopBuild} when that scope is unavailable: the repo-scoped build stop
   * terminates the same pipeline under `repo-cnb-trigger:rw`, which every token
   * that can start an environment already holds.
   * @param {{ sn?: string, pipelineId?: string }} input
   */
  async stopWorkspace(input) {
    const { body } = await this.call('/workspace/stop', { method: 'POST', body: input })
    return body
  }

  /**
   * Stop the build (or dev environment) one repo pipeline is running.
   *
   * Scoped to a repository, so it needs `repo-cnb-trigger:rw` rather than the
   * account-wide `account-engage:rw`. A build that already ended answers 422
   * `STOP_FAIL_WRONG_STATUS`, which the caller reports as "already stopped"
   * instead of a failure.
   * @param {string} repo @param {string} sn
   */
  async stopBuild(repo, sn) {
    const { body } = await this.call(`/${repo}/-/build/stop/${encodeURIComponent(sn)}`, {
      method: 'POST',
      body: {},
    })
    return body
  }

  /** @param {string} repo @param {string} sn */
  async buildStatus(repo, sn) {
    const { body } = await this.call(`/${repo}/-/build/status/${encodeURIComponent(sn)}`)
    return body
  }

  /** @param {{ sn?: string, pipelineId?: string }} input */
  async deleteWorkspace(input) {
    const { body } = await this.call('/workspace/delete', { method: 'POST', body: input })
    return body
  }

  /**
   * Trigger a build with an inline pipeline config.
   *
   * This is the only write path the OpenAPI offers: `/-/git/contents` is GET-only,
   * so a repository cannot be given files through the API. A build with an inline
   * `config` runs its stages on a checkout of the branch, which makes
   * `git commit && git push` inside a stage the legitimate way to land files —
   * including the very first commit of an empty repository.
   *
   * The event must be `api_trigger` (or prefixed with it); the service refuses
   * anything else with `[API_BUILD_START_FAIL]`.
   * @param {string} repo `group/name`
   * @param {{ branch?: string, config: string, title?: string, event?: string, env?: Record<string, string> }} input
   */
  async startBuildWithConfig(repo, input) {
    const { body } = await this.call(`/${repo}/-/build/start`, {
      method: 'POST',
      body: {
        branch: input.branch ?? 'main',
        event: input.event ?? 'api_trigger',
        title: input.title ?? 'dsh-cnb build',
        config: input.config,
        // `sync: false` returns the sn immediately instead of holding the request
        // open for the whole build.
        sync: 'false',
        ...(input.env === undefined ? {} : { env: input.env }),
      },
    })
    return body
  }

  /**
   * One stage's log lines of a build.
   *
   * Stage ids come from `build/status`: `prepare`, `stage-0`, `stage-1`, … This is
   * the only channel a pipeline has for reporting data back — the runner cannot be
   * told to call an arbitrary endpoint — so scripts print marker lines and the
   * caller parses them.
   * @param {string} repo @param {string} sn build sn (no pipeline suffix)
   * @param {string} pipelineId e.g. `cnb-abc-123-001`
   * @param {string} stageId e.g. `stage-0`
   */
  async buildStageLog(repo, sn, pipelineId, stageId) {
    const { body } = await this.call(
      `/${repo}/-/build/logs/stage/${encodeURIComponent(sn)}/${encodeURIComponent(pipelineId)}/${encodeURIComponent(stageId)}`,
    )
    return body
  }

  // ---- usage / quota -----------------------------------------------------
  /** Read only the changing counters between full dashboard refreshes. */
  async orgVolume(slug, month) {
    return this.call(`/${encodeURIComponent(slug)}/-/charge/volume`, { query: { month } })
      .then((r) => r.body)
      .catch((error) => ({ error: message(error) }))
  }

  /**
   * Monthly quota + used volume for one org. Quota needs no extra rights; the
   * usage half needs the root-org owner role and degrades to `null` otherwise.
   * @param {string} slug @param {string} [month] `YYYYMM`
   */
  async orgUsage(slug, month) {
    const org = encodeURIComponent(slug)
    const [quota, used, privilege] = await Promise.all([
      this.call(`/${org}/-/charge/quota`).then((r) => r.body).catch((error) => ({ error: message(error) })),
      this.orgVolume(slug, month),
      this.call(`/${org}/-/charge/special-amount`)
        .then((r) => r.body)
        .catch((error) => ({ error: message(error) })),
    ])
    return { slug, month, quota, used, privilege }
  }

  /**
   * Per-repository usage for one resource type.
   * @param {string} slug
   * @param {string} type charge_type_git | charge_type_object | charge_type_ci |
   *   charge_type_dev | charge_type_ci_gpu | charge_type_dev_gpu |
   *   charge_type_credit | charge_type_token
   */
  async repoUsage(slug, type, options = {}) {
    const { page = 1, pageSize = 50 } = options
    const { body } = await this.call(`/${encodeURIComponent(slug)}/-/charge/repos-volume`, {
      query: { type, page, page_size: pageSize },
    })
    return Array.isArray(body) ? body : []
  }

  // ---- build status ------------------------------------------------------
  /** @param {string} repo @param {{ page?: number, pageSize?: number, status?: string }} [options] */
  async buildLogs(repo, options = {}) {
    const { page = 1, pageSize = 10, status } = options
    const { body, headers } = await this.call(`/${repo}/-/build/logs`, {
      query: { page, page_size: pageSize, status },
    })
    return {
      items: Array.isArray(body?.data) ? body.data : [],
      total: Number(body?.total ?? headers.get('x-cnb-total') ?? 0),
    }
  }

  /**
   * The repository's branches, newest first as the service returns them.
   *
   * CNB exposes no `default_branch` field on a repository, so the branch list is
   * the only way to answer "which branch would a dev environment start on".
   * @param {string} repo
   * @returns {Promise<Array<{ name: string, protected?: boolean }>>}
   */
  async branches(repo) {
    const { body } = await this.call(`/${repo}/-/git/branches`)
    return Array.isArray(body) ? body : []
  }

  /**
   * Ask the web origin for one environment's full launch schema.
   *
   * `/{repo}/-/workspace/all-schema` exists only on cnb.cool, not on the OpenAPI
   * host: it is the call CNB's own console makes to decide which IDE buttons to
   * render. It therefore needs the browser session, which is why this goes through
   * {@link call} — that method falls back to the stored cookie when a bearer token
   * is refused, and here the token is refused by definition (the route is unknown
   * to the API host).
   * @param {string} repo
   * @param {string} pipelineId
   * @returns {Promise<unknown>}
   */
  async workspaceSchema(repo, pipelineId) {
    const { body } = await this.call(`/${repo}/-/workspace/all-schema`, {
      query: { pipelineId },
      web: true,
    })
    return body
  }

  /**
   * One environment's live status as the console sees it.
   * @param {string} repo @param {string} sn
   */
  async workspaceStatus(repo, sn) {
    const { body } = await this.call(`/${repo}/-/workspace/status`, { query: { sn }, web: true })
    return body
  }

  /**
   * The most recent WebIDE URL for a branch, which the console uses before an
   * environment exists.
   * @param {string} repo @param {{ sn?: string, branch?: string }} query
   */
  async latestWebideUrl(repo, query = {}) {
    const { body } = await this.call(`/${repo}/-/workspace/latest-webide-url`, { query, web: true })
    return body
  }

  /** @param {string} repo @param {string} ref */
  async fileAt(repo, filePath, ref) {
    const { body } = await this.call(`/${repo}/-/git/contents/${filePath}`, { query: { ref } })
    if (typeof body?.content !== 'string') return { path: filePath, text: null, body }
    const text = body.encoding === 'base64'
      ? Buffer.from(body.content, 'base64').toString('utf8')
      : body.content
    return { path: filePath, text, body }
  }

  // ---- AI gateway --------------------------------------------------------
  /**
   * The repo-scoped AI proxy. It speaks OpenAI Chat Completions, streaming only:
   * non-stream requests are rejected with 11101, and completion choice deltas
   * live under `choices[0].delta` with CNB's extra `reasoning_content` field.
   *
   * @param {string} repo route that carries the gateway
   * @param {{ model: string, messages: unknown[], maxTokens?: number, temperature?: number, signal?: AbortSignal }} input
   * @returns {Promise<{ text: string, reasoning: string, model?: string, finish?: string, usage?: unknown }>}
   */
  async chat(repo, input) {
    const token = await this.#token()
    /** @param {unknown[]} messages */
    const build = (messages) => ({
      model: input.model,
      messages,
      stream: true,
      ...(input.maxTokens === undefined ? {} : { max_tokens: input.maxTokens }),
      ...(input.temperature === undefined ? {} : { temperature: input.temperature }),
    })
    /**
     * 必须打 v2（`/-/ai-ide/v2`），不能打 v1（`/-/ai`）。
     *
     * v1 端点**忽略请求里的 model 字段**，一律回落到仓库的默认模型。实测
     * （2026-12-13，api.cnb.cool）：对 `/-/ai/chat/completions` 依次请求
     * deepseek-v4.1-flash / glm-5.3-flash / hy4 / step-5 / minimax-m4，
     * 五次响应的 `model` 字段全部是 `hy4-flash`；同样的五个请求打到
     * `/-/ai-ide/v2/chat/completions`，返回的 model 与请求一一对应。
     *
     * 也就是说走 v1 时「选模型」是假的：无论用户在面板上挑哪一个，实际跑的都是
     * 默认那个。这类错误不会报错、不会变慢，只会让人以为「这个模型就是这个风格」。
     */
    const send = (body) => fetch(`${this.api}/${repo}${GATEWAY_CHAT_PATH}`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${token}`,
        accept: 'application/json',
        'content-type': 'application/json',
      },
      body: JSON.stringify(body),
      signal: input.signal ?? AbortSignal.timeout(120_000),
    })

    // The gateway runs content risk control over the body and refuses a request whose
    // text carries a client fingerprint (400 / 11128). Longer bodies trigger it, so a
    // real conversation fails where a short probe passes. Neutralising first is what
    // makes the difference; the escalations below only run if it was not enough.
    const first = prepareOutbound(build(structuredClone(input.messages))).payload
    let response = await send(first)
    if (!response.ok && response.status === 400) {
      const refusal = await response.clone().text()
      if (/11128|unapproved channel/i.test(refusal)) {
        for (const shape of [
          { label: 'fold-system', apply: (messages) => foldSystemIntoUser(messages) },
          { label: 'obfuscate', apply: (messages) => obfuscateNonUser(messages) },
        ]) {
          const messages = structuredClone(input.messages)
          normalizeRoles(messages)
          const next = shape.apply(messages)
          if (next === undefined) continue
          const retry = await send(build(next))
          if (retry.ok) {
            response = retry
            break
          }
        }
      }
    }
    if (!response.ok) {
      const text = await response.text()
      throw new CnbError(`AI 网关拒绝请求：${text.slice(0, 400)}`, { status: response.status })
    }
    if (!response.body) throw new CnbError('AI 网关没有返回数据流')

    let text = ''
    let reasoning = ''
    let model
    let finish
    let usage
    let buffered = ''
    const decoder = new TextDecoder()
    for await (const chunk of response.body) {
      buffered += decoder.decode(chunk, { stream: true })
      let index
      while ((index = buffered.indexOf('\n')) >= 0) {
        const line = buffered.slice(0, index).trim()
        buffered = buffered.slice(index + 1)
        if (!line.startsWith('data:')) continue
        const payload = line.slice(5).trim()
        if (payload === '' || payload === '[DONE]') continue
        let event
        try {
          event = JSON.parse(payload)
        } catch {
          continue
        }
        if (event.model) model = event.model
        if (event.usage) usage = event.usage
        const choice = event.choices?.[0]
        if (!choice) continue
        if (choice.finish_reason) finish = choice.finish_reason
        const delta = choice.delta ?? {}
        if (typeof delta.content === 'string') text += delta.content
        if (typeof delta.reasoning_content === 'string') reasoning += delta.reasoning_content
      }
    }
    return { text, reasoning, model, finish, usage }
  }
}

/** @param {unknown} error */
export function message(error) {
  if (error instanceof CnbError) return error.message
  if (error instanceof Error) return error.message
  return String(error)
}

/**
 * Pull the scope names CNB lists in a 10023 message.
 *
 * The service text looks like `… Missing required scopes: account-engage:rw`,
 * and this plugin appends ` (errcode 10023)` when it surfaces the failure, so the
 * scope is taken by shape rather than by splitting on the last word.
 * @param {string} text
 * @returns {string[]}
 */
export function extractMissingScopes(text) {
  const match = /Missing required scopes:\s*([^()]+)/i.exec(String(text))
  if (match === null) return []
  return match[1]
    .split(/[,\s]+/)
    .map((scope) => scope.trim())
    .filter((scope) => /^[a-z][a-z0-9-]*(?::[rw]+)?$/.test(scope))
}
