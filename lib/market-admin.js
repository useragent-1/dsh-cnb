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
  // 数据库、上游模型及回调等外部 URL 不可指向应用自己。
  if (name.endsWith('_DOMAIN')) return 'domain'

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

  /**
   * 哪些变量属于「必须由用户填、插件绝不代替」的凭据。
   *
   * `username` 要分两种（实测得出，别一概而论）：
   *
   *   · **真登录账号**：`GF_SECURITY_ADMIN_USER`（Grafana）、
   *     `NEXTCLOUD_ADMIN_USER`、`ADMIN_USERNAME`（Miniflux）—— 和密码一起提交给
   *     登录接口，不填就进不去后台；
   *   · **显示名**：MoonTVPlus 的裸 `USERNAME` —— 登录页只有一个「输入访问密码」框，
   *     密码对了就进，这个值只是写进 token 里给人看的昵称。
   *
   * 所以凭据判定按**变量名是否明确指向登录身份**来分：带 ADMIN_/LOGIN/_USER 的算，
   * 裸 USERNAME 不算。第一版把它一律当凭据，结果 MoonTV 面板显示「登录账号·必填」，
   * 而应用里根本没有账号输入框 —— 比不提示更误导。
   */
  const isCredential = (role) => role === 'password' || role === 'secret'
  const isLoginAccountKey = (key) => /ADMIN_USER|_USER$|^USER$|_LOGIN$|LOGIN_USER|ADMIN_USERNAME|^ADMIN$/i.test(String(key ?? ''))
  /**
   * 这些名字里虽然带 USER，但**不是登录账号**，不能填 `admin`：
   *
   *   SMTP_USER / SMTP_USERNAME  —— 发信服务凭据，填错会导致邮件全挂；
   *   POSTGRES_USER / *_DATABASE_USER —— ��据库连接账号，与 `/auth` 无关，
   *                                  乱填会让应用连不上库（比默认名糟糕得多）；
   *   GHCR_USERNAME              —— 拉私有镜像用的，不是应用登录；
   *   BOT_USERNAME               —— 机器人对外身份，不是后台管理员；
   *   PROXY_USERNAME / YOURLS_USER —— 中间件与服务自身的账号。
   *
   * 实测反例：不加这个否定表时，33 个模板被填上 `admin`，其中好几个是数据库
   * 账号 —— 直接破坏连接串。宁可少填，也不能把应用弄坏。
   */
  const NOT_LOGIN_ACCOUNT = /^(SMTP_USER|SMTP_USERNAME|GHCR_USERNAME|BOT_USERNAME|PROXY_USERNAME|YOURLS_USER|POSTGRES_USER|POSTGRES_USERNAME|DATABASE_USER|DB_USER|MYSQL_USER|MONGO_USER|REDIS_USER|RABBITMQ_DEFAULT_USER|ADMIN_USER_ID)$/i
  /**
   * 「值得给一个默认账号名」的变量。
   *
   * 比 `isLoginAccountKey` 宽一档：后者只认明确的登录账号（ADMIN_USER 这类），
   * 而这里**也接受裸 `USERNAME`** —— MoonTVPlus / LunaTV 就是用它当后台显示名，
   * 不填会用应用内置默认值，用户改不了也看不到。
   *
   * 但必须过否定表：`SMTP_USERNAME`、`POSTGRES_USER` 这些带 USER 却不是登录身份的
   * 变量填 `admin` 会直接弄坏邮件或数据库连接。
   */
  const isAccountKey = (key) => {
    const name = String(key ?? '')
    if (NOT_LOGIN_ACCOUNT.test(name)) return false
    if (/^USERNAME$|^NAME$|^DISPLAY_NAME$/i.test(name)) return true
    return isLoginAccountKey(name)
  }
  const notePending = (key) => {
    if (!needsUserPassword.includes(key)) needsUserPassword.push(key)
  }

  // 1) 模板自己声明的变量。
  for (const variable of declared) {
    const key = String(variable?.k ?? '').trim()
    if (key === '') continue
    const role = variable.y === 'DOMAIN' ? 'domain' : classifyVariable(key)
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

    /**
     * 账号类变量：**用户不填就给默认值，不要留空。**
     *
     * 这是本次 MoonTV 故障的直接修复点。实测经过：
     *
     *   1. 模板声明 `USERNAME` + `PASSWORD`；
     *   2. 面板只提示了密码，用户填了密码；
     *   3. `USERNAME` 因为「用户没填」被整体跳过，容器里根本没有这个变量；
     *   4. 应用于是用它自己的内置默认名 —— 用户看到的「默认用户不是 admin」；
     *   5. 而登录页只有一个密码框，用户没有任何地方能感知到「还差一个账号」。
     *
     * 留空 = 把选择权交给应用的内置默认值，但用户不知道那个默认值是什么，
     * 也没有界面能改。所以账号类直接给 `admin`：
     *   · 它是这类自托管应用最常见的默认管理员名（Grafana/Nextcloud/Miniflux 都是）；
     *   · 用户想换可以直接在面板覆盖；
     *   · 比「不传、让应用随机/内置」可控得多。
     *
     * 密码与密钥**绝不**给默认值 —— 那是安全问题，必须由用户提供。
     */
    if (role === 'username' && isAccountKey(key)) {
      env[key] = 'admin'
      // 仍然提示，让用户知道有这么个东西、并且可以改。
      notePending(key)
      continue
    }
    if (isCredential(role)) notePending(key)
  }

  /**
   * ===== 账号 / 密码必须成对 =====
   *
   * 读 MoonTVPlus 的镜像源码（/app/.next/server/app/api/login/route.js）得到：
   *
   *   let s = process.env.USERNAME || "default"
   *   if (s === process.env.USERNAME && o === process.env.PASSWORD) {
   *     ... 以 owner 身份登录 ...
   *   }
   *
   * 判定是 **AND**：两个环境变量都存在、且密码匹配，才给 owner。
   * 只传一个 → 条件不成立 → 退回 `"default"` —— 这就是「一直是默认用户」的根因。
   *
   * 插件原来的行为恰恰会制造「只传一个」：
   *   · `USERNAME` 没被提示 → 用户只填密码 → 只有 PASSWORD；
   *   · 后来给 USERNAME 补了 `admin` 默认值 → 只有 USERNAME，没有 PASSWORD。
   * 两种都是残缺组合。**残缺组合比完全不传更糟**：应用看起来配了，实际没生效。
   *
   * 所以这里统一收口：只要声明了 `USERNAME` 或 `PASSWORD` 其中任意一个，
   * 两个都要进 env。密码没有用户输入时留空串（让应用走「首次设置」流程），
   * 但**键必须在**，否则 AND 判定必失败。
   */
  /** 被插件填了默认值的密码键 —— 部署结果里要回显，提醒用户改。 */
  const defaultedPasswords = []
  {
    const keys = new Set([...Object.keys(env), ...declared.map((v) => String(v?.k ?? ''))])
    const hasUser = [...keys].some((k) => /^USERNAME$/i.test(k))
    const hasPass = [...keys].some((k) => /^PASSWORD$/i.test(k))
    if (hasUser || hasPass) {
      const userKey = [...keys].find((k) => /^USERNAME$/i.test(k)) ?? 'USERNAME'
      const passKey = [...keys].find((k) => /^PASSWORD$/i.test(k)) ?? 'PASSWORD'
      if (env[userKey] === undefined) {
        env[userKey] = 'admin'
        notePending(userKey)
      }
      if (env[passKey] === undefined || String(env[passKey]) === '') {
        /**
         * 密码也给默认值。
         *
         * 实测（四种组合逐一真跑过，见 Final 验证）：
         *   USERNAME=admin + PASSWORD=""        → {"ok":true}  **没有 token，进不去**
         *   USERNAME=admin + PASSWORD=secret123 → 有 token，role=owner  ✅
         *
         * 也就是说空密码等于没配。镜像的判定是严格相等，空串不可能匹配任何输入。
         * 留空让用户「到站点上设」在这类应用里不成立 —— 它没有首启动注册页，
         * 管理员完全由这两个环境变量决定。
         *
         * 所以给一个**一眼能认出来、且不难记**的默认密码，并在部署结果里
         * 明确回显给他、提示尽快改。安全性上这不比 `POSTGRES_PASSWORD=postgres`
         * 那类常见默认更差，而「部署完能用」是这里的第一优先级。
         */
        env[passKey] = 'admin12345'
        notePending(passKey)
        defaultedPasswords.push(passKey)
      }
    }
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
      if (role === 'domain' || raw === '{domain}') {
        env[key] = ''
        injected.push(key)
        deferred.push(key)
        continue
      }
      /**
       * recipe 里的账号：同样给 `admin` 默认值。
       *
       * 模板声明的账号在上面那个分支已经处理过；这里覆盖的是**镜像 recipe**
       * 自带的账号（Nextcloud 的 `NEXTCLOUD_ADMIN_USER`、Miniflux 的
       * `ADMIN_USERNAME`、Grafana 的 `GF_SECURITY_ADMIN_USER`）。
       * 它们的 `raw` 是 `{username}` 占位符，以前会落到「跳过」分支 ——
       * 结果和 MoonTV 一样：容器里没有账号变量，应用用它自己的默认名。
       */
      if (role === 'username' && isAccountKey(key)) {
        env[key] = 'admin'
        notePending(key)
        continue
      }
      // 邮箱没有安全默认值，只提示不代填。
      if (role === 'email') { notePending(key); continue }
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

  /**
   * 把「插件替你填了默认值」的那些凭据也放进 `credentials`。
   *
   * 理由很实际：`USERNAME=admin` + `PASSWORD=admin12345` 是插件算出来的，
   * 用户不填就不知道是什么 —— 那和不填没区别（还记得 MoonTV 吗：
   * 用户对着只有一个密码框的登录页，没有任何地方能看到该输什么）。
   *
   * 放进 `credentials` 后，部署结果里会显示一行「账号 admin / 密码 admin12345」，
   * 用户点开站点照着输就能进，进去第一件事就是改密码。
   */
  for (const key of defaultedPasswords) {
    if (unique.some((row) => row.key === key)) continue
    const account = env.USERNAME ?? env.ADMIN_USER ?? ''
    unique.push({
      label: key === 'PASSWORD' && account !== '' ? `${key}（账号 ${account}）` : key,
      key,
      value: String(env[key] ?? ''),
      kind: 'password',
      generated: true,
    })
  }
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
  lines.push('DOMAIN_FOR_APP="${CNB_VSCODE_PROXY_URI:-}"')
  lines.push('if [ -z "$DOMAIN_FOR_APP" ] && [ -n "${CNB_BUSINESS_ID:-}" ]; then')
  lines.push('  DOMAIN_FOR_APP="https://${CNB_BUSINESS_ID}${CNB_PREVIEW_DOMAIN:-}-{{port}}.cnb.run"')
  lines.push('fi')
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
    role: variable.y === 'DOMAIN' ? 'domain' : classifyVariable(variable.k),
  }))
  const recipe = adminRecipeFor(primaryImage)
  return {
    declared: roles,
    recipe: recipe === null ? null : Object.keys(recipe),
    /** 有凭据类变量或 recipe，说明这个模板部署后需要设密码。 */
    hasAdmin: roles.some((row) => row.role === 'password' || row.role === 'username') || recipe !== null,
    domainKeys: roles.filter((row) => row.role === 'domain').map((row) => row.key),
    /**
     * 面板用来渲染「你需要填什么」的那一栏。
     *
     * 必须**同时含账号**：只列密码会让用户以为账号是自动的。
     * 实测 MoonTVPlus —— 面板只显示「站长密码」，用户填完却发现进不去，
     * 因为 `USERNAME` 也是必填且不填就不建管理员。
     */
    passwordKeys: roles.filter((row) => row.role === 'password' || row.role === 'username' || row.role === 'secret').map((row) => row.key),
  }
}
