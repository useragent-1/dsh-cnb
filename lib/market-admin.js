/**
 * 模板部署的「管理员配置」补齐。
 *
 * ## 这个模块管什么、不管什么
 *
 * 管：**非凭据类**的管理员配置。域名（`PUBLIC_DOMAIN` 这类）、关闭公开注册、
 * 关掉匿名访问 —— 这些是「别让公网上的人抢注成管理员」的硬护栏，与用户的口令
 * 无关，应该默认打开。
 *
 * 不管：**密码**。密码类的变量一律不在插件里生成。理由有三条：
 *   1. 部署是别人的项目、别人的账号，替用户塞一个他不看的内容，等于让他在
 *      登录页上卡住；
 *   2. 生成的值会跟着 `.cnb.yml` 进仓库，任何能看到仓库的人都看得到；
 *   3. 同一份口令被复制到多处部署，是比弱口令更隐蔽的风险。
 * 用户留空就让镜像走它自己的首启动流程（建账号、或用文档里的默认口令），
 * 由用户在站点上设置 —— 面板会把「这些变量还空着」明确列出来。
 *
 * ## 为什么需要 domain 注入
 *
 * 目录里 1421 个模板声明了 `PUBLIC_DOMAIN` / `WORDPRESS_DOMAIN` 这类变量。
 * 它的值是端口预览地址，只有环境建起来、前缀分配之后才知道，所以生成 yml 时
 * 算不出来，必须由 stage 脚本在容器启动前算好、export 出去，再由容器命令里的
 * `-e KEY="$KEY"` 取走。
 */

import { randomBytes } from 'node:crypto'

/**
 * 变量角色分类。
 *
 * 顺序有意义：`PASSWORD` 要先于 `_KEY` 判断 —— `ADMIN_PASSWORD_KEY` 这种
 * （虽然罕见）应该当密码而不是 API key，因为它的用途决定了它要能登录。
 *
 * @param {string} key 变量名
 * @returns {'domain'|'password'|'username'|'email'|'secret'|'unknown'}
 */
export function classifyVariable(key) {
  const name = String(key ?? '').trim().toUpperCase()
  if (name === '') return 'unknown'

  // 域名类：这些值由平台在运行时给，用户填不了也不该填。
  if (/^(PUBLIC_|APP_|WEB_|SITE_|BASE_|API_|FRONTEND_)?(URL|DOMAIN|HOST|ORIGIN|ENDPOINT)$/.test(name)) {
    return 'domain'
  }
  if (name.endsWith('_DOMAIN') || name.endsWith('_URL')) return 'domain'

  if (/PASSWORD|_PASS$|^PASS$|PASSWD|_PWD$/.test(name)) return 'password'
  if (/ADMIN_EMAIL|_EMAIL$|^EMAIL$/.test(name)) return 'email'
  if (/USERNAME|_USER$|^USER$|LOGIN$|ADMIN_USER$|^ADMIN$/.test(name)) return 'username'
  if (/SECRET|TOKEN|_KEY$|^KEY$|APIKEY|SALT|SIGNATURE/.test(name)) return 'secret'
  return 'unknown'
}

/**
 * 已知应用的管理员变量名。
 *
 * 为什么需要一张表：目录里 1661 个模板中 178 个**完全没有声明变量**，但其中
 * 不少应用本身是有管理后台的 —— 它们的变量名是镜像的既定契约，只能照抄：
 *
 *   · Grafana 不认 `USERNAME`，只认 `GF_SECURITY_ADMIN_USER/PASSWORD`；
 *   · Vaultwarden 的镜像路径是 `vaultwarden/server`，leaf 是 `server`，
 *     光看 leaf 认不出它是密码管理器。
 *
 * 给错名字不会报错，只是**静默失效**。所以这张表按「镜像名 → 变量」硬编码，
 * 与目录声明同时生效。`{password}` / `{username}` 这类占位符只有用户**自己填了**
 * 对应的值才会被替换；没填的凭据类变量会被跳过（见 buildAdminProfile）。
 */
export const APP_ADMIN_RECIPES = {
  grafana: {
    GF_SECURITY_ADMIN_USER: '{username}',
    GF_SECURITY_ADMIN_PASSWORD: '{password}',
    GF_USERS_ALLOW_SIGN_UP: 'false',
  },
  nocodb: {
    NC_ADMIN_EMAIL: '{email}',
    NC_ADMIN_PASSWORD: '{password}',
    NC_DISABLE_SIGNUP: 'true',
  },
  ghost: {
    url: '{domain}',
  },
  miniflux: {
    ADMIN_USERNAME: '{username}',
    ADMIN_PASSWORD: '{password}',
    CREATE_ADMIN: '1',
  },
  'code-server': {
    PASSWORD: '{password}',
    AUTH: 'password',
  },
  vaultwarden: {
    SIGNUPS_ALLOWED: 'false',
    ADMIN_TOKEN: '{secret}',
  },
  jenkins: {
    JENKINS_ADMIN_ID: '{username}',
    JENKINS_ADMIN_PASSWORD: '{password}',
  },
  gitea: {
    GITEA__security__INSTALL_LOCK: 'true',
    GITEA__service__DISABLE_REGISTRATION: 'true',
  },
  memos: {
    MEMOS_MODE: 'prod',
  },
  immich: {
    IMMICH_ADMIN_EMAIL: '{email}',
    IMMICH_ADMIN_PASSWORD: '{password}',
  },
  jellyfin: {
    JELLYFIN_PublishedServerUrl: '{domain}',
  },
  nextcloud: {
    NEXTCLOUD_ADMIN_USER: '{username}',
    NEXTCLOUD_ADMIN_PASSWORD: '{password}',
  },
  duplicati: {
    DUPLICATI__WEBSERVICE_PASSWORD: '{password}',
  },
  filebrowser: {
    FB_NOAUTH: 'false',
  },
  adminer: {
    ADMINER_DEFAULT_SERVER: 'postgres',
  },
  /**
   * n8n：没有"管理员账号"这个概念，但**用户管理面板谁先注册谁就是 owner**。
   * 关掉公开注册，避免部署到公网后被人抢先注册成管理员。
   */
  n8n: {
    N8N_USER_MANAGEMENT_DISABLED: 'false',
  },
  /** 旧名：Vaultwarden 曾叫 bitwarden_rs，很多镜像仍用这个路径。 */
  bitwardenrs: {
    SIGNUPS_ALLOWED: 'false',
    ADMIN_TOKEN: '{secret}',
  },
  bitwarden: {
    SIGNUPS_ALLOWED: 'false',
    ADMIN_TOKEN: '{secret}',
  },
}

/**
 * 按镜像名找到对应的管理员 recipe。
 *
 * 匹配顺序：**从右往左**扫每一段路径，先整段再前缀。
 *
 * 只看 leaf 是不够的 —— `vaultwarden/server` 的 leaf 是 `server`，完全看不出
 * 这是个密码管理器，recipe 就永远匹配不上（实测正是这个坑：部署出来的
 * Vaultwarden 一个管理员变量都没有）。而 registry 前缀（`ghcr.io` 这种带点的）
 * 不含信息，所以跳过它们。
 *
 * @param {string} image
 * @returns {Record<string, string> | null}
 */
export function adminRecipeFor(image) {
  const raw = String(image ?? '').trim().toLowerCase()
  if (raw === '') return null
  const withoutTag = raw.split('@')[0].split(':')[0]
  const segments = withoutTag.split('/')
  for (let i = segments.length - 1; i >= 0; i -= 1) {
    const segment = segments[i]
    if (segment === '' || /[.:]/.test(segment)) continue
    if (APP_ADMIN_RECIPES[segment] !== undefined) return APP_ADMIN_RECIPES[segment]
    const prefix = segment.split(/[-_]/)[0]
    if (APP_ADMIN_RECIPES[prefix] !== undefined) return APP_ADMIN_RECIPES[prefix]
  }
  return null
}

/**
 * 把 recipe 里的占位符换成实际值。
 *
 * 占位符对应的值可能不存在（用户没填密码）—— 那种情况下替换成空串，调用方
 * 据此判断「这项跳过」。
 *
 * @param {Record<string, string>} recipe
 * @param {{ username?: string, password?: string, email?: string, secret?: string, domain?: string }} values
 */
export function resolveRecipe(recipe, values = {}) {
  const out = {}
  for (const [key, template] of Object.entries(recipe)) {
    out[key] = String(template)
      .replace(/\{password\}/g, values.password ?? '')
      .replace(/\{username\}/g, values.username ?? '')
      .replace(/\{email\}/g, values.email ?? '')
      .replace(/\{secret\}/g, values.secret ?? '')
      .replace(/\{domain\}/g, values.domain ?? '')
  }
  return out
}

/**
 * 为一次部署算出管理配置。
 *
 * 输入是模板声明、用户手填、镜像 recipe；输出是三份东西：
 *   · `env`：写进容器环境变量的值（不含任何插件生成的密码）；
 *   · `credentials`：**只有用户自己填过**的登录信息，回显给他核对；
 *   · `needsUserPassword`：留空、需要用户到站点上自己设置的变量名。
 *
 * 优先级：用户填的 > 模板声明 > 镜像 recipe。user 填了就用他的 ——
 * 一键配置不该覆盖用户自己的选择。
 *
 * @param {{
 *   template: Record<string, any>,
 *   primaryImage: string,
 *   provided?: Record<string, string>,
 * }} input
 * @returns {{
 *   env: Record<string, string>,
 *   credentials: Array<{ label: string, key: string, value: string, kind: string }>,
 *   injected: string[],
 *   needsUserPassword: string[],
 *   deferred: string[],
 * }}
 */
export function buildAdminProfile(input) {
  const template = input.template ?? {}
  const provided = input.provided ?? {}
  const declared = Array.isArray(template.v) ? template.v : []

  const env = {}
  const credentials = []
  const injected = []
  /** 用户没填、留给他自己设的凭据类变量。 */
  const needsUserPassword = []
  /** 需要 stage 运行时注入的域名类变量。 */
  const deferred = []

  const isCredential = (role) => role === 'password' || role === 'secret'
  const notePending = (key) => {
    if (!needsUserPassword.includes(key)) needsUserPassword.push(key)
  }

  // 1) 模板自己声明的变量。
  for (const variable of declared) {
    const key = String(variable?.k ?? '').trim()
    if (key === '') continue
    const role = classifyVariable(key)
    const mine = provided[key]

    if (typeof mine === 'string' && mine.trim() !== '') {
      env[key] = mine.trim()
      // 用户自己填的照样回显一次，方便核对 —— 这不是插件生成的东西。
      if (role === 'password' || role === 'username' || role === 'email') {
        credentials.push({ label: String(variable?.q ?? key), key, value: mine.trim(), kind: role })
      }
      continue
    }

    if (role === 'domain') {
      /**
       * 域名类：键必须进 `env`，值留空 —— 空值加上 deferred 标记，容器命令
       * 会写成 `-e PUBLIC_DOMAIN="$PUBLIC_DOMAIN"`，由 stage 里 export 的那份
       * 补上。若连键都不放进去，dockerRunCommand 根本不会生成这一行。
       *
       * 域名与密码不同：它不是用户的选择，而是平台的地址，替用户算好纯属省事。
       */
      env[key] = ''
      injected.push(key)
      deferred.push(key)
      continue
    }

    if (isCredential(role)) notePending(key)
  }

  // 2) 镜像 recipe：只补**非凭据类**的配置开关。
  const recipe = adminRecipeFor(input.primaryImage)
  if (recipe !== null) {
    let added = 0
    for (const [key, raw] of Object.entries(recipe)) {
      if (env[key] !== undefined) continue
      const role = classifyVariable(key)
      const mine = provided[key]

      if (typeof mine === 'string' && mine.trim() !== '') {
        env[key] = mine.trim()
        continue
      }
      // 凭据类一律交回用户：记进 needsUserPassword，不写进 env。
      if (isCredential(role)) {
        notePending(key)
        continue
      }
      // 域名类占位符（Ghost 的 `url`）同样走运行时注入。
      if (role === 'domain') {
        env[key] = ''
        injected.push(key)
        deferred.push(key)
        continue
      }
      // 其余（账号/邮箱占位）没有用户输入就没有意义，跳过。
      if (role === 'username' || role === 'email') continue
      // 未解析的占位符说明对应的值不存在，跳过而不是写个空字符串。
      if (raw === '' || /\{[a-z]+\}/.test(raw)) continue
      env[key] = raw
      added += 1
    }
    if (added > 0) injected.push(`recipe:${Object.keys(recipe).join(',')}`)
  }

  // 3) 用户手填但模板没声明的变量也要带上。
  for (const [key, value] of Object.entries(provided)) {
    if (typeof value !== 'string' || value.trim() === '') continue
    env[key] = value.trim()
  }

  // 去重：同一个 key 可能在声明与 recipe 里都出现。
  const seen = new Set()
  const unique = credentials.filter((row) => {
    const id = `${row.key}=${row.value}`
    if (seen.has(id)) return false
    seen.add(id)
    return true
  })

  return { env, credentials: unique, injected, needsUserPassword, deferred }
}

/**
 * 把登录信息整理成一段文本（写进仓库 README）。
 *
 * 这里**不会**出现「部署时自动生成」这类话 —— 插件不生成密码。文案对应两种
 * 真实情况：用户填了就列出值，没填就列出还需要他设置的变量名。
 *
 * @param {Array<{ label: string, key: string, value: string, kind: string }>} credentials
 * @param {{ url?: string, repo?: string, needsUserPassword?: string[] }} [context]
 */
export function formatCredentialBlock(credentials, context = {}) {
  const pending = Array.isArray(context.needsUserPassword) ? context.needsUserPassword : []
  const list = Array.isArray(credentials) ? credentials : []

  if (list.length === 0 && pending.length === 0) {
    return [
      '## 管理员账号',
      '',
      '这个模板没有要求管理员变量，镜像会在首次启动时自建账号。',
      '打开站点后按它的引导创建第一个管理员即可。',
      '',
    ].join('\n')
  }

  const lines = ['## 管理员账号', '']
  if (typeof context.url === 'string' && context.url !== '') lines.push(`站点：${context.url}`, '')

  if (list.length > 0) {
    lines.push('以下是你部署时填写的登录信息（插件不做任何生成）：', '')
    for (const row of list) lines.push(`- **${row.label}**：\`${row.value}\``)
    lines.push('')
  }

  if (pending.length > 0) {
    lines.push('以下变量部署时留空了，请在站点上自己设置：', '')
    lines.push(`- \`${pending.join('`, `')}\``)
    lines.push('')
    lines.push('打开站点后按它的首启动流程创建管理员，或者把密码填进面板再部署一次。')
    lines.push('')
  }
  return lines.join('\n')
}

/**
 * 给 `.cnb.yml` 的 stage 用：域名类变量的运行时注入片段。
 *
 * 为什么不在生成 yml 时就算好：端口预览前缀在环境创建时才分配，生成 yml 时
 * 无从得知。所以只能让 stage 在容器启动前把值算出来，再 export 给 `docker run`
 * 的 `-e KEY="$KEY"` 取走。
 *
 * @param {string[]} keys 需要注入的变量名
 * @param {number} port 主服务端口
 * @returns {string[]} shell 行
 */
export function domainInjectionScript(keys, port) {
  if (!Array.isArray(keys) || keys.length === 0) return []
  const lines = []
  lines.push('')
  lines.push('# 域名类变量：端口预览前缀只有环境内能读到，所以在这里算，再注入容器。')
  lines.push(`DOMAIN_FOR_APP="\${CNB_VSCODE_PROXY_URI:-}"`)
  lines.push(`DOMAIN_FOR_APP="$(echo "$DOMAIN_FOR_APP" | sed "s/{{port}}/${port}/")"`)
  lines.push('if [ -z "$DOMAIN_FOR_APP" ]; then')
  lines.push('  echo "MARKET_WARN=CNB_VSCODE_PROXY_URI is empty; domain variables stay unset"')
  lines.push('fi')
  for (const key of keys) {
    lines.push(`if [ -n "$DOMAIN_FOR_APP" ]; then export ${key}="$DOMAIN_FOR_APP"; fi`)
  }
  lines.push('')
  return lines
}

/** 随机串，只用于**非凭据**场景（如需临时值），不用于生成账号密码。 */
export function randomToken(bytes = 15) {
  return randomBytes(bytes).toString('base64url')
}

/** 供面板显示的「这个模板会补什么」摘要。 */
export function adminProfileSummary(template, primaryImage) {
  const declared = Array.isArray(template?.v) ? template.v : []
  const roles = declared.map((variable) => ({
    key: variable.k,
    label: variable.q ?? variable.k,
    role: classifyVariable(variable.k),
  }))
  const recipe = adminRecipeFor(primaryImage)
  return {
    declared: roles,
    recipe: recipe === null ? null : Object.keys(recipe),
    /** 有凭据类变量或 recipe，说明这个模板部署后需要设密码。 */
    hasAdmin: roles.some((row) => row.role === 'password' || row.role === 'username') || recipe !== null,
    domainKeys: roles.filter((row) => row.role === 'domain').map((row) => row.key),
    passwordKeys: roles.filter((row) => row.role === 'password').map((row) => row.key),
  }
}
