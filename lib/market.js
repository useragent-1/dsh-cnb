/**
 * 模板市场：把 Zeabur 模板目录翻译成「CNB 云仓库 + 云原生开发环境」的部署配置。
 *
 * ## 为什么不是「照抄 Zeabur」
 *
 * Zeabur 的模板是一条 **compose 式**的编排：几个服务各自带镜像、端口、变量，
 * 由平台负责建网络、注入 `DATABASE_URL`、生成域名。CNB 没有这一层，直接照搬
 * 就只有一堆跑不起来的镜像。所以这里的做法是：
 *
 *   1. **单镜像 → 一个仓库**：仓库根写 `.cnb.yml`，`docker.image` 指到那个镜像，
 *      `vscode` 服务把环境拉起来，`stages` 在容器里把它跑成后台进程；
 *   2. **侧车（postgres/redis/…）→ 同一环境里的容器**：CNB 的 `services:`
 *      是平台提供的服务容器，不是任意镜像，所以数据库写在 stage 脚本里用
 *      `docker run` 拉起，并把 `-p` 绑到回环 —— 主应用在同容器网络里访问
 *      `127.0.0.1:5432`，端口预览也不会把数据库暴露到公网；
 *   3. **端口预览 → 唯一对外入口**：CNB 给每个环境一个
 *      `https://<prefix>-<port>.cnb.run`，而前缀只在环境内由
 *      `CNB_VSCODE_PROXY_URI` 暴露。所以部署成功后必须进环境读一次，
 *      地址不能凭空拼 —— 拼出来的一定是错的。
 *
 * ## 一个硬约束
 *
 * 写文件只能走「内联 `api_trigger` 构建里 `git commit && push`」，因为 OpenAPI
 * 的 `/-/git/contents` 只有 GET。这条路径是 plugin 里已经验证过的
 * （`writeFilesThroughBuild`），这里复用同一个函数，不另起一套。
 *
 * 本模块只做三件纯计算的事：目录查询、`docker run` 命令行生成、`.cnb.yml` 生成。
 * 需要网络的编排留在 `index.js`，那里已经有 client/token/build 的全套上下文。
 */

import { readFileSync } from 'node:fs'
import { randomBytes } from 'node:crypto'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { buildAdminProfile, domainInjectionScript } from './market-admin.js'
import { localizeTags } from './market-tags.js'

const here = dirname(fileURLToPath(import.meta.url))

/** 目录文件：随插件发布，抓取自 Zeabur 的公开 GraphQL。 */
const CATALOG_FILE = join(here, 'market', 'catalog.json')

/** 目录缓存：JSON 有 700KB，重复 parse 不值得。 */
let catalogCache = null

/**
 * 搜索索引：与 `catalogCache` 同生命周期，首次搜索时建立一次。
 *
 * ## 为什么需要它
 *
 * 原来的 `searchTemplates` 对**每次请求**都把全表的名称、代号、标签、描述
 * 重新 `toLowerCase()` 一遍，再对整表排序。1661 条时这是 2–10 ms，看不出问题；
 * 实测 5 万条时会到 70–165 ms —— 因为那些归一化字符串对同一个条目永远相同，
 * 每次请求重算纯粹是浪费。
 *
 * 这里在首次搜索时把「小写化的名字/代号/标签/描述」与「已格式化的摘要」各算
 * 一次并存起来，之后每次搜索只读。内存代价是目录的两三倍，但目录本身很小
 * （1 万条约 4 MB JSON，索引约 10 MB），换来的是一次性 O(n) 构建 + 每请求
 * 只做字符串比较。
 *
 * 目录被 `writeCatalog` 刷新时会一并失效。
 */
let searchIndex = null

/** 标签统计缓存：全表扫一遍的结果，随目录刷新失效。 */
let tagCache = null

/** @returns {{ source: string, fetchedAt: string, total: number, deployable: number, items: Array<Record<string, any>> }} */
export function readCatalog() {
  if (catalogCache !== null) return catalogCache
  const raw = readFileSync(CATALOG_FILE, 'utf8')
  catalogCache = JSON.parse(raw)
  searchIndex = null
  tagCache = null
  return catalogCache
}

/**
 * 建立（或复用）搜索索引。
 *
 * 每条 `{ row, name, code, tags, desc, summary, hasImage, rank }`：
 *   · `row` 保留原始对象，取详情时不需要再查一遍；
 *   · `summary` 是面板要的字段，预先算好避免每次切片都重建对象；
 *   · `rank` 是部署量，空查询按它排序（稳定且无需 localeCompare）。
 */
function buildSearchIndex() {
  if (searchIndex !== null) return searchIndex
  const catalog = readCatalog()
  searchIndex = catalog.items.map((row) => ({
    row,
    name: normalizeQuery(row.n),
    code: normalizeQuery(row.c),
    /**
     * 标签在入索引前先归一化：同一行里混着 `Self-hosted` 与 `self-hosted`
     * 时，过滤与展示必须用同一个字符串，否则点「自托管」只筛出一部分。
     */
    tags: localizeTags(row.g).map(normalizeQuery),
    /** 展示用（保留大小写与中文），摘要里直接给面板。 */
    tagsDisplay: localizeTags(row.g),
    desc: normalizeQuery(row.z ?? row.e),
    summary: toSummary(row),
    hasImage: hasImage(row),
    rank: typeof row.d === 'number' ? row.d : 0,
  }))
  return searchIndex
}

/** 目录被改写（回源刷新）后必须调用：索引与缓存都要重建。 */
function invalidateSearchIndex() {
  searchIndex = null
}

/** 目录里的仓库代号大小写不一，但查询是给人用的：一律小写比较。 */
function normalizeQuery(value) {
  return String(value ?? '').trim().toLowerCase()
}

/**
 * 一次搜索：名字 > 标签 > 描述，按部署量兜底排序。
 *
 * 打分而不是过滤，是因为「AI」这种词在标签、描述、名字里都出现；只按
 * `includes` 过滤会把真正相关的排到后面。部署量是唯一可信的「这个模板有人用」
 * 信号，所以它只作为同分时的次序，不参与权重 —— 否则一个描述里恰好命中
 * 关键词的热门模板会压过名字命中的冷门模板。
 * @param {{ q?: string, tag?: string, page?: number, pageSize?: number, withImage?: boolean }} [input]
 */
export function searchTemplates(input = {}) {
  const catalog = readCatalog()
  const q = normalizeQuery(input.q)
  const tag = normalizeQuery(input.tag)
  const pageSize = Math.min(120, Math.max(1, Math.round(Number(input.pageSize) || 40)))
  const page = Math.max(1, Math.round(Number(input.page) || 1))

  /**
   * 读索引而不是原始 items：归一化字段与摘要都已经算好，这里只做比较。
   * 原来每次请求都要对全表 `toLowerCase()` 一遍，那是规模上来后唯一的瓶颈。
   */
  const index = buildSearchIndex()

  let entries = index
  /**
   * **默认显示全部**，包括上游没给镜像的条目。
   *
   * 原来的判断是 `input.withImage !== false` —— 也就是默认过滤掉无镜像项，
   * 结果上游 1825 条里那 164 条在面板上根本搜不到。用户的原话是「差的也放上
   * 就行了，反正我就堆数量」：能不能部署是一回事，能不能被找到是另一回事。
   * 现在只有调用方**显式**传 `withImage: true` 才过滤。
   */
  if (input.withImage === true) entries = entries.filter((entry) => entry.hasImage)
  if (tag !== '' && tag !== 'all') {
    entries = entries.filter((entry) => entry.tags.includes(tag))
  }

  let scored
  if (q !== '') {
    const needle = q
    const hits = []
    for (const entry of entries) {
      let score = 0
      if (entry.name === needle || entry.code === needle) score = 100
      else if (entry.name.startsWith(needle)) score = 80
      else if (entry.name.includes(needle)) score = 60
      else if (entry.tags.includes(needle)) score = 50
      else if (entry.tags.some((t) => t.includes(needle))) score = 35
      else if (entry.desc.includes(needle)) score = 15
      if (score === 0) continue
      hits.push({ entry, score })
    }
    /**
     * 排序不用 `localeCompare`：对 5 万条排序时它是主要开销之一，而这里的
     * 名字是 `[A-Za-z0-9._-]` 的仓库名风格，用 `<` 比较结果一致且快得多。
     * 顺序不稳定的部分由 `rank` 与名字兜住 ���— 同一模板的次序是确定的。
     */
    hits.sort((a, b) => b.score - a.score || b.entry.rank - a.entry.rank || (a.entry.name < b.entry.name ? -1 : a.entry.name > b.entry.name ? 1 : 0))
    scored = hits.map((hit) => hit.entry)
  } else {
    scored = [...entries].sort((a, b) => b.rank - a.rank || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
  }

  const total = scored.length
  const start = (page - 1) * pageSize
  const items = scored.slice(start, start + pageSize).map((entry) => entry.summary)
  return {
    total,
    page,
    pageSize,
    pages: Math.max(1, Math.ceil(total / pageSize)),
    catalogTotal: catalog.total,
    deployable: catalog.deployable,
    fetchedAt: catalog.fetchedAt,
    source: catalog.source,
    items,
  }
}

/** 列表行：只带够渲染卡片的信息，不带服务详情。 */
function toSummary(row) {
  return {
    code: row.c,
    name: row.n,
    tags: localizeTags(row.g),
    deployments: row.d ?? 0,
    icon: row.ic ?? '',
    description: row.z || row.e || '',
    services: (row.s ?? []).length,
    ports: primaryPorts(row),
    /**
     * 上游配置不完整：模板声明了应用，但镜像栏里填的是数据库/基础运行时，
     * 或者干脆是空的。容器能起，但起的不是那个应用。
     *
     * 必须带到摘要里，面板才能在卡片上提示 —— 只在数据里标着，用户看不到，
     * 等于没标。
     */
    suspect: row.serviceSuspect === true,
    /** 不可直接部署（没有可用镜像）时也带上，面板据此禁用部署按钮。 */
    noImage: row.noImage === true,
    /**
     * CNB 源码仓库条目（`kind: 'cnb-repo'`）。
     *
     * 与镜像条目是两种东西：这些没有 `s`（没有服务/镜像），正确的用法是
     * fork 到自己组织再开 WebIDE。面板据此换一套按钮，而不是显示「部署」。
     * 不带这个标记的话，用户点部署只会得到「没有可用镜像」。
     */
    kind: row.kind === 'cnb-repo' ? 'cnb-repo' : 'template',
    /** 源仓库路径（`group/name`），fork 与跳转都要用。 */
    repo: row.repo ?? null,
    /** 二级分类（仅 CNB 条目有），面板用它做子分类筛选。 */
    category: row.cnbCat ?? null,
    /** 主要语言，卡片上显示，帮人快速判断技术栈。 */
    language: row.languages ?? null,
    forks: typeof row.forks === 'number' ? row.forks : null,
    /** 项目主页/视频（很多 CNB 仓库挂着 B 站教程）。 */
    site: row.site ?? null,

    /**
     * 启动类型 —— 只有 CNB 仓库关心这个。
     *
     *   normal      普通节点，克隆后可以启动，能跑
     *   gpu         需要 cnb:arch:amd64:gpu；没有 GPU 额度时启动会失败，
     *               而且 GPU 核时很贵，所以面板要拦一下
     *   no-config   仓库里没有 .cnb.yml，启动后没有默认服务
     *   unknown     没扫到（网络失败等），按「可启动」处理，让用户自己判断
     */
    runMode: row.runMode ?? null,
  }
}

/** 一个模板里值得做端口预览的端口：HTTP 优先，最多三个。 */
function primaryPorts(row) {
  const http = []
  const tcp = []
  for (const service of row.s ?? []) {
    for (const port of service.p ?? []) {
      const entry = { name: service.n, port: port.p, kind: port.t }
      if (port.t === 'HTTP') http.push(entry)
      else tcp.push(entry)
    }
  }
  const seen = new Set()
  return [...http, ...tcp].filter((entry) => {
    const key = `${entry.port}`
    if (seen.has(key)) return false
    seen.add(key)
    return true
  }).slice(0, 3)
}

function hasImage(row) {
  return (row.s ?? []).some((service) => typeof service.i === 'string' && service.i !== '')
}

/** @param {string} code */
export function findTemplate(code) {
  const wanted = String(code ?? '').trim().toUpperCase()
  if (wanted === '') return undefined
  return readCatalog().items.find((row) => String(row.c).toUpperCase() === wanted)
}

/** 标签云：给面板做筛选条，按模板数排序。 */
export function templateTags() {
  if (tagCache !== null) return tagCache
  /**
   * 计数用**归一化后的展示名**，不��原始字符串。
   *
   * 原来直接 `String(tag)` 计数，于是 `Self-hosted`(254) 与 `self-hosted`(148)
   * 在侧栏里是两个条目，各点一次只筛出自己那一半。归一化之后它们合并成
   * 一个「自托管」，过滤条件与展示名一致（`searchTemplates` 也用同一���函数），
   * 所以点进去的数量与侧栏标的数字对得上。
   *
   * 顺带跳过「无镜像」这类内部标记标签 —— 它是我给不可部署条目打的，不是分类。
   */
  const counts = new Map()
  for (const row of readCatalog().items) {
    for (const label of localizeTags(row.g)) {
      if (label === '无镜像') continue
      counts.set(label, (counts.get(label) ?? 0) + 1)
    }
  }
  /**
   * 置顶分类。
   *
   * `CNB` 是「CNB 探索页热门仓库」那一整类（61 个源码仓库，带 9 个子分类），
   * 与其它来源不是一个层级的东西 —— 其它标签是「什么应用」，它是「从哪来」。
   * 按数量排序它会掉到第 12 位，用户得往右滚才看得见；置顶后紧挨着「全部」，
   * 一眼就能发现这个分类存在。
   *
   * 只影响排序，不影响计数与筛选 —— 点进去筛出来的仍是那 61 条。
   */
  const PINNED = ['CNB']
  tagCache = [...counts.entries()]
    .map(([tag, count]) => ({ tag, count }))
    .sort((a, b) => {
      const pa = PINNED.indexOf(a.tag)
      const pb = PINNED.indexOf(b.tag)
      if (pa !== pb) {
        if (pa === -1) return 1
        if (pb === -1) return -1
        return pa - pb
      }
      return b.count - a.count || (a.tag < b.tag ? -1 : a.tag > b.tag ? 1 : 0)
    })
  return tagCache
}

// ---------------------------------------------------------------- 镜像 → 启动

/**
 * 镜像地址归一化，顺带判断能不能在 CNB 里直接拉。
 *
 * `docker.io/library/n8n` 与 `n8n` 是同一个镜像，但 `docker.cnb.cool/...` 是
 * 平台自己的制品库 —— 后者说不定要凭证，标出来让用户知道，而不是等环境起来
 * 才发现拉不动。
 * @param {string} image
 */
export function normalizeImage(image) {
  const raw = String(image ?? '').trim()
  if (raw === '') return null
  const digest = raw.includes('@') ? raw.slice(raw.indexOf('@') + 1) : ''
  const body = digest === '' ? raw : raw.slice(0, raw.indexOf('@'))
  // 只有最后一段里的冒号才是 tag：`registry:5000/app` 的冒号属于主机名。
  const slash = body.lastIndexOf('/')
  const colon = body.lastIndexOf(':')
  const hasTag = colon > slash
  const name = hasTag ? body.slice(0, colon) : body
  const tag = hasTag ? body.slice(colon + 1) : 'latest'
  const first = name.split('/')[0]
  // 名字里带点或冒号的第一段是 registry 主机名，没有就是 Docker Hub 官方镜像。
  const registry = name.includes('/') && /[.:]/.test(first) ? first : 'docker.io'
  /**
   * Docker Hub 的「官方镜像」只有**单段名**才补 `library/`：
   * `n8n` → `library/n8n`，而 `n8nio/n8n` 已经是完整路径，补成
   * `library/n8nio` 会指到一个不存在的仓库（拉取 404，而界面看起来正常）。
   */
  const repository = registry === 'docker.io' && !name.includes('/') ? `library/${name}` : name
  return {
    raw,
    registry,
    repository,
    tag: digest === '' ? tag : digest,
    /** 这几个仓库匿名可拉；其余（含平台制品库）可能要凭证，标出来而不是等环境起不来。 */
    anonymous: ['docker.io', 'ghcr.io', 'quay.io', 'registry.gitlab.com', 'mcr.microsoft.com'].includes(registry),
    platformHosted: registry.endsWith('cnb.cool'),
  }
}

/** 已知镜像的启动提示：没有它，容器起来三秒就退，日志里只有一行 usage。 */
const BOOT_HINTS = {
  postgres: { env: ['POSTGRES_PASSWORD=postgres'], dataPath: '/var/lib/postgresql/data', args: [] },
  postgis: { env: ['POSTGRES_PASSWORD=postgres'], dataPath: '/var/lib/postgresql/data', args: [] },
  mysql: { env: ['MYSQL_ROOT_PASSWORD=mysql'], dataPath: '/var/lib/mysql', args: [] },
  mariadb: { env: ['MARIADB_ROOT_PASSWORD=mariadb'], dataPath: '/var/lib/mysql', args: [] },
  mongo: { env: [], dataPath: '/data/db', args: [] },
  redis: { env: [], dataPath: '/data', args: ['--appendonly', 'yes'] },
  minio: { env: ['MINIO_ROOT_USER=minio', 'MINIO_ROOT_PASSWORD=minio123'], dataPath: '/data', args: ['server', '/data', '--console-address', ':9001'] },
  clickhouse: { env: [], dataPath: '/var/lib/clickhouse', args: [] },
  n8n: { env: ['N8N_SECURE_COOKIE=false'], dataPath: '/home/node/.n8n', args: [] },
  wordpress: { env: [], dataPath: '/var/www/html', args: [] },
  'uptime-kuma': { env: [], dataPath: '/app/data', args: [] },
  vaultwarden: { env: ['SIGNUPS_ALLOWED=true'], dataPath: '/data', args: [] },
}

/** 从镜像名里认出它是什么，用来挑启动提示与默认端口。 */
export function imageKind(image) {
  const normalized = normalizeImage(image)
  if (normalized === null) return null
  const leaf = normalized.repository.split('/').pop().toLowerCase()
  // 整名优先，再退到前缀：`uptime-kuma` 不能被 `-` 截成 `uptime`，
  // 而 `postgres-17-alpine` 与 `mongo` 这类变体又确实只有前缀对得上。
  if (BOOT_HINTS[leaf] !== undefined) return { leaf, ...BOOT_HINTS[leaf] }
  const prefix = leaf.split(/[-_]/)[0]
  return BOOT_HINTS[prefix] === undefined ? null : { leaf: prefix, ...BOOT_HINTS[prefix] }
}

/**
 * 生成「在环境里把这个镜像跑起来」的 shell。
 *
 * 几个刻意选择：
 *
 *   · **`--restart unless-stopped`**：环境重启（`immortal` 那套会重启环境换 18 小时）
 *     之后容器要自己回来，否则用户第二天看到的是「站点 502，但环境是 running」；
 *   · **数据目录绑到 `/workspace`**：CNB 的 `/workspace` 是仓库 checkout，会随
 *     环境保留；`/var/lib/...` 是容器层，环境一重建就没了；
 *   · **端口绑 `0.0.0.0`**：端口预览要求服务监听 `0.0.0.0`，绑 `127.0.0.1` 的
 *     服务从预览域名打不进来（文档明写）。数据库例外：它只给同容器网络用。
 * @param {{
 *   name: string, image: string, ports?: Array<{port: number, kind?: string}>,
 *   env?: Record<string, string>, dataPath?: string, args?: string[],
 *   expose?: boolean, deferredEnv?: string[],
 * }} input
 */
export function dockerRunCommand(input) {
  const image = String(input.image ?? '').trim()
  const name = String(input.name ?? 'app').replace(/[^A-Za-z0-9_.-]/g, '-')
  const lines = []
  const env = input.env ?? {}
  const args = input.args ?? []
  const expose = input.expose !== false
  const dataPath = input.dataPath ?? ''
  const network = String(input.network ?? '').trim()
  /**
   * 源码构建：上游把服务标成 `k=GIT` 时没有现成镜像，只有仓库地址。
   *
   * 这条路比拉镜像慢得多（实测 PDF2PPT 要 218 秒、成品 2.96 GB），
   * 所以只在**没有镜像可选**时才走 —— 调用方负责判断。
   *
   * `build` 形如 `{ repo, ref, context, dockerfile, image }`：
   *   · clone 到 `/workspace/.build/<name>`，放在 workspace 里是因为
   *     环境重建后它还在，第二次部署能命中 Docker 层缓存；
   *   · 构建出的镜像打成本地 tag（`<name>:local`），不推任何 registry。
   */
  const build = input.build ?? null
  if (build !== null && typeof build.repo === 'string' && build.repo !== '') {
    const srcDir = `/workspace/.build/${name}`
    const ref = String(build.ref ?? '').trim()
    const ctx = String(build.context ?? '.')
    /**
     * `-f` 必须给**绝对路径**：docker build 的 `-f` 是相对调用者的 cwd，
     * 不是相对 context。上一版写 `-f Dockerfile.prod` 导致
     * `open Dockerfile.prod: no such file or directory` —— 明明文件就在
     * context 里，只是 docker 不在那个目录找。
     */
    const dockerfileArg = typeof build.dockerfile === 'string' && build.dockerfile !== ''
      ? ` -f ${srcDir}/${ctx}/${build.dockerfile}`
      : ''
    lines.push('')
    lines.push(`# ${name} 无现成镜像，从源码构建：${build.repo}`)
    lines.push(`if [ ! -d ${srcDir}/.git ]; then`)
    lines.push(`  rm -rf ${srcDir}`)
    lines.push(`  mkdir -p /workspace/.build`)
    lines.push(`  git clone --depth 1 ${ref === '' ? '' : `--branch ${ref} `}${build.repo} ${srcDir} || {`)
    lines.push(`    echo "MARKET_ERROR=clone failed for ${name}"`)
    lines.push(`    exit 1`)
    lines.push(`  }`)
    lines.push(`fi`)
    lines.push(`if ! docker image inspect dsh-market/${name}:local >/dev/null 2>&1; then`)
    lines.push(`  echo "MARKET_INFO=building ${name} (may take several minutes)"`)
    lines.push(`  if ! docker build -t dsh-market/${name}:local${dockerfileArg} ${srcDir}/${ctx}; then`)
    lines.push(`    echo "MARKET_ERROR=build failed for ${name}"`)
    lines.push(`    exit 1`)
    lines.push(`  fi`)
    lines.push(`fi`)
    lines.push('')
  }

  lines.push(`docker rm -f ${name} >/dev/null 2>&1 || true`)
  const parts = [`docker run -d --name ${name}`, '  --restart unless-stopped']
  if (network !== '') {
    // 同一个自定义网络 + 别名：主应用用容器名当主机名就能连上侧车，
    // 这也是模板里 `DATABASE_URL` 之类变量的正确形态。
    parts.push(`  --network ${network}`, `  --network-alias ${name}`)
  }
  /**
   * 值分两种来源，引号不能混用：
   *
   *   · 已知值 → 单引号包起来，shell 不展开（密码里的 `$`、反引号才安全）；
   *   · 运行时才有的值（域名类）→ 必须写成 `-e KEY="$KEY"`，交给 shell 展开。
   *
   * 早先只有单引号一条路，那样 stage 里 `export PUBLIC_DOMAIN=...` 拿到的是
   * 字面量，注入形同虚设。
   */
  const deferred = new Set(Array.isArray(input.deferredEnv) ? input.deferredEnv : [])
  for (const [key, value] of Object.entries(env)) {
    if (deferred.has(key)) {
      parts.push(`  -e ${key}="$${key}"`)
      continue
    }
    // 值里可能有空格或引号，单引号最省事；单引号本身用 '\'' 转义。
    parts.push(`  -e ${key}='${String(value).replace(/'/g, `'\\''`)}'`)
  }
  for (const port of input.ports ?? []) {
    // 数据库这类服务不对外：绑回环，只有同一网络里的主应用能连。
    const bind = expose ? '0.0.0.0' : '127.0.0.1'
    parts.push(`  -p ${bind}:${port.port}:${port.port}`)
  }
  /**
   * 数据卷：用 **Docker 命名卷**，不用宿主目录 bind mount。
   *
   * ## 为什么换掉 bind mount
   *
   * 原来是 `-v /workspace/.data/<name>:<dataPath>`。问题在于宿主目录属主是
   * root，而容器里的服务以非 root 运行（postgres=999、mysql=999、redis=999）。
   * 实测连续踩了三层坑：
   *
   *   1. 容器起来就 `Restarting`，日志说写不进去；
   *   2. 加了 chown 之后能写，但 postgres 初始化到一半就报
   *      `could not open directory "pg_notify": No such file or directory`；
   *   3. 再修脏目录自愈，同一条错误换个形态又来（根文件属主仍是 root，
   *      PG 无法在其下创建运行时子目录）。
   *
   * 这些都是 bind mount 在「非 root 容器 + 宿主 root 目录」组合下的固有问题。
   * 命名卷由 Docker 管理，首次挂载时会把卷内容初始化为镜像里该路径的属主，
   * 权限天然正确 —— 这也是 Docker 官方对数据库类容器的推荐做法。
   *
   * ## 代价（必须说清楚）
   *
   * 命名卷不进 `/workspace`，**环境重建后数据不保留**。但它至少能跑起来；
   * 而 bind mount 是根本跑不起来。要持久化可以用 `docker cp` 导出，或者
   * 之后单独做备份机制 —— 先解决「能跑」。
   */
  const volumeName = `dsh-market-${name}`.toLowerCase().replace(/[^a-z0-9_.-]/g, '-')
  if (dataPath !== '') {
    parts.push(`  -v ${volumeName}:${dataPath}`)
  }
  /**
   * 源码构建模式下，`docker run` 用的是刚才 build 出来的本地 tag
   * （`<name>:local`），不是上游那个错误的镜像名。
   */
  const runImage = build !== null && typeof build.repo === 'string' && build.repo !== ''
    ? `dsh-market/${name}:local`
    : image
  parts.push(`  ${runImage}`)
  if (args.length > 0) parts.push(`  ${args.join(' ')}`)
  lines.push(parts.join(' \\\n'))
  return lines.join('\n')
}

/**
 * 主应用 ↔ 侧车的连接参数。
 *
 * 这一步是「照搬模板」最容易断的地方：Zeabur 平台会替你把 `DATABASE_URL`、
 * `REDIS_URL` 注入进主服务，而这里没有那一层 —— 不显式写，就是容器都 running、
 * 应用一直 500。所以按「主应用是什么 + 有哪些侧车」直接生成对应的变量表。
 *
 * 凭据用固定值而不是随机：这个环境只有这一个应用在用，而随机值一旦没同步
 * 到两边，症状是「数据库密码错误」，比默认密码更难查。
 *
 * @param {string} primaryImage
 * @param {Array<{n: string, i: string, p: Array<{p: number, t: string}>}>} sidecars
 * @returns {{ primaryEnv: Record<string, string>, sidecarEnv: Record<string, Record<string, string>> }}
 */
export function wiringFor(primaryImage, sidecars, dbPassword = 'app') {
  const primaryEnv = {}
  const sidecarEnv = {}
  /**
   * 数据库口令由调用方生成（每次部署一份），侧车与主应用**引用同一个值**。
   * 默认参数只是为了让这个纯函数在没有调用方传值时仍可单测。
   */
  const dbPass = dbPassword
  const has = (pattern) => sidecars.find((service) => pattern.test(service.i))
  const db = has(/^(postgres|postgis)/i)
  const maria = has(/^(mariadb|mysql)/i)
  const mongo = has(/^mongo/i)
  const redis = has(/^(redis|valkey)/i)

  const kindOf = (image) => {
    if (/^(postgres|postgis)/i.test(image)) return 'postgres'
    if (/^(mariadb|mysql)/i.test(image)) return 'mysql'
    if (/^mongo/i.test(image)) return 'mongo'
    return 'redis'
  }

  for (const service of [db, maria, mongo].filter(Boolean)) {
    const kind = kindOf(service.i)
    if (kind === 'postgres') {
      sidecarEnv[service.n] = { POSTGRES_USER: 'app', POSTGRES_PASSWORD: dbPass, POSTGRES_DB: 'app' }
    } else if (kind === 'mysql') {
      sidecarEnv[service.n] = { MARIADB_ROOT_PASSWORD: dbPass, MARIADB_DATABASE: 'app', MARIADB_USER: 'app', MARIADB_PASSWORD: dbPass }
    }
  }

  /**
   * 主应用的变量按**主应用自己的习惯**命名，不是统一一套：
   * WordPress 只认 `WORDPRESS_DB_*`，n8n 认 `DB_POSTGRESDB_*`，其余多数认
   * `DATABASE_URL`。给错名字不会报错 —— 应用会退回内置 SQLite，而用户以为
   * 「部署成功了但数据不见了」。
   */
  const primaryKind = primaryImage.toLowerCase()
  const dbHost = db?.n ?? maria?.n ?? ''
  const dbKind = db !== undefined ? 'postgres' : (maria !== undefined ? 'mysql' : '')

  if (dbHost !== '' && /wordpress/i.test(primaryKind)) {
    primaryEnv.WORDPRESS_DB_HOST = `${dbHost}:${dbKind === 'postgres' ? 5432 : 3306}`
    primaryEnv.WORDPRESS_DB_NAME = 'app'
    primaryEnv.WORDPRESS_DB_USER = 'app'
    primaryEnv.WORDPRESS_DB_PASSWORD = dbPass
  } else if (dbHost !== '' && /n8n/i.test(primaryKind)) {
    primaryEnv.DB_TYPE = 'postgresdb'
    primaryEnv.DB_POSTGRESDB_HOST = dbHost
    primaryEnv.DB_POSTGRESDB_PORT = String(dbKind === 'postgres' ? 5432 : 3306)
    primaryEnv.DB_POSTGRESDB_DATABASE = 'app'
    primaryEnv.DB_POSTGRESDB_USER = 'app'
    primaryEnv.DB_POSTGRESDB_PASSWORD = dbPass
  } else if (dbHost !== '' && dbKind !== '') {
    // 口令里可能有 `@` `/` 这类 URL 保留字符，必须 encode，否则连接串会解析错。
    const encoded = encodeURIComponent(dbPass)
    primaryEnv.DATABASE_URL = dbKind === 'postgres'
      ? `postgres://app:${encoded}@${dbHost}:5432/app`
      : `mysql://app:${encoded}@${dbHost}:3306/app`
  }

  if (mongo !== undefined && primaryEnv.DATABASE_URL === undefined) {
    sidecarEnv[mongo.n] = {}
    primaryEnv.MONGO_URL = `mongodb://${mongo.n}:27017/app`
  }
  if (redis !== undefined) {
    primaryEnv.REDIS_URL = `redis://${redis.n}:6379`
  }

  /**
   * 有些应用**不认**通用变量名，只认自己那套。给错名字不会报错，
   * 应用会退回内置 SQLite 或直接连不上库，用户在界面上只看到「数据库未连接」。
   *
   * New API（calciumion/new-api）就是典型：官方 compose 用的是
   *   SQL_DSN=postgresql://user:pass@host:5432/db
   *   REDIS_CONN_STRING=redis://host:6379
   * 而上面的通用逻辑只给了 DATABASE_URL / REDIS_URL。
   */
  const isNewApi = /new-api/i.test(String(primaryImage))
  if (isNewApi) {
    if (dbHost !== '' && dbKind === 'postgres') {
      const encoded = encodeURIComponent(dbPass)
      primaryEnv.SQL_DSN = `postgresql://app:${encoded}@${dbHost}:5432/app`
    } else if (dbHost !== '' && dbKind === 'mysql') {
      const encoded = encodeURIComponent(dbPass)
      primaryEnv.SQL_DSN = `app:${encoded}@tcp(${dbHost}:3306)/app`
    }
    if (redis !== undefined) primaryEnv.REDIS_CONN_STRING = `redis://${redis.n}:6379`
  }

  return { primaryEnv, sidecarEnv }
}

/**
 * 把一条 Zeabur 模板翻译成这个仓库要跑的东西。
 *
 * 「主服务」的判定：第一个有 HTTP 端口的服务；没有 HTTP 端口就取第一个。
 * 之所以不用「第一个服务」，是因为不少模板把 postgres 写在最前面
 * （`Chronos`、`ShiftFlow` 都是），照抄会把数据库当主应用暴露出去。
 * @param {Record<string, any>} template
 * @param {{ env?: Record<string, string> }} [options]
 */
export function planDeployment(template, options = {}) {
  const services = (template.s ?? []).filter((service) => typeof service.i === 'string' && service.i !== '')
  if (services.length === 0) return null
  /**
  /**
   * 主服务的挑选：**名字能对上应用**优先，其次才看端口标记。
   *
   * 原来的逻辑是「第一个带 HTTP 端口的服务」，但实测 Zeabur 的端口标记经常
   * 落在错误的容器上：
   *
   *   n8n-2   → 主服务被选成 `n8n-init`（`bash:5.3.20`，只是初始化脚本），
   *             真正的应用 `n8nio/n8n:2.50.6` 反而成了侧车；
   *   Timeful → 主服务选成 `mongo:7`；
   *   Dify-*  → 主服务选成 `nginx:1.27`。
   *
   * 这类条目点部署会起一个空壳容器，用户看到 502 却不知道为什么。
   *
   * 新顺序：
   *   1. 镜像名与该模板名字有交集，且带 HTTP 端口 —— 最可靠的信号；
   *   2. 镜像名与名字有交集（即便没有 HTTP 标记）—— 应用容器常常忘了标端口；
   *   3. 第一个带 HTTP 端口、且不是基础设施镜像的；
   *   4. 第一个非数据服务的；
   *   5. 兜底第一个。
   *
   * 「基础设施镜像」名单要足够宽：只看 postgres|mysql 不够，bash、busybox、
   * nginx 这些同样是上游会错标进来的。
   */
  const INFRA_IMAGE = /^(postgres|postgis|mysql|mariadb|mongo|redis|valkey|clickhouse|etcd|nginx|traefik|caddy|minio|python|node|alpine|bash|busybox|ubuntu|debian|golang|openjdk|php|ruby|rust|java|dotnet|scratch)$/i
  const imageLeaf = (service) => String(service?.i ?? '').split('/').pop().split(':')[0]
  const isDataService = (service) => INFRA_IMAGE.test(imageLeaf(service))
  /** 模板名字里的有效词：n8n-2 → ['n8n']。 */
  const nameTokens = String(template?.n ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .split(' ')
    .filter((token) => token.length >= 3)
  const matchesName = (service) => {
    const image = String(service?.i ?? '').toLowerCase()
    return nameTokens.some((token) => image.includes(token))
  }
  const hasHttp = (service) => (service.p ?? []).some((port) => port.t === 'HTTP')

  /**
   * 前端优先。
   *
   * 有前后端拆分时，用户想打开的是**界面**，不是 API。实测 `Magpie` 的四个服务是
   * `Backend(5656) / Frontend(80) / Postgres / Redis` —— 两个镜像都没包含项目名，
   * 所以走不到「名字匹配」那一支，兜底选中的是排在前面的 Backend，用户点开只会
   * 看到一个 API 端口。
   *
   * 只在**服务名或镜像名明确是前端**时才优先，不猜。
   */
  const isFrontend = (service) => {
    const text = `${service?.n ?? ''} ${service?.i ?? ''}`.toLowerCase()
    return /\b(web|frontend|front-end|ui|client|portal|dashboard)\b/.test(text)
  }
  /**
   * 端口类型里没有 `HTTP` 标记时，按端口号猜哪个是网页服务。
   *
   * 实测 1661 个镜像模板里有 84 个（5%）**所有端口都是 TCP/UDP**，一个 HTTP 标记
   * 都没有 —— Zeabur 的数据就是这样。`Magpie` 是典型：`Backend(5656)`、
   * `Frontend(80)`、`Postgres`、`Redis` 全是 TCP，于是 `hasHttp()` 恒假，
   * 主服务只能落到兜底分支，选中排在前面的 Backend，用户点开看到的是 API 端口。
   *
   * 判据用「常见网页端口」而不是「第一个端口」：80/443/3000/8080 这些几乎总是
   * 界面，20000+ 这种高位端口通常是服务端口（Magpie 的 20000-20010 就是代理端口）。
   */
  const WEB_PORTS = [80, 443, 3000, 3001, 5000, 5173, 8000, 8008, 8080, 8081, 8888, 9000]
  const portScore = (service) => {
    const ports = (service?.p ?? []).map((port) => Number(port.p)).filter((p) => Number.isFinite(p))
    for (const preferred of WEB_PORTS) {
      if (ports.includes(preferred)) return WEB_PORTS.length - WEB_PORTS.indexOf(preferred)
    }
    // 没有任何常见网页端口时，端口号越小越可能是界面（1-9999 优先于 20000+）
    const smallest = ports.length === 0 ? Number.POSITIVE_INFINITY : Math.min(...ports)
    return smallest < 10000 ? 1 : 0
  }

  /**
   * 名字匹配时也要**前端优先**。
   *
   * 后端与前端的镜像常常共享项目名（`kuuchen/magpie-backend` 与
   * `kuuchen/magpie-frontend` 都含 `magpie`），于是「名字匹配」这一支会
   * 两个都命中，然后 `find` 取到排在前面的 Backend —— 用户点开看到 API 端口。
   * 所以名字匹配内部再分一次：命中的服务里，前端优先。
   */
  const named = services.filter((service) => matchesName(service) && !isDataService(service))
  const namedPrimary = named.find((service) => isFrontend(service) && hasHttp(service))
    ?? named.find((service) => isFrontend(service))
    ?? named.find((service) => hasHttp(service))
    ?? named[0]

  const primary = namedPrimary
    ?? services.find((service) => isFrontend(service) && hasHttp(service) && !isDataService(service))
    ?? services.find((service) => hasHttp(service) && !isDataService(service))
    /**
     * 没有 HTTP 标记时，按网页端口的可能性挑。
     *
     * 这一支必须放在「第一个非数据服务」之前 —— 否则排在前面的 Backend 会赢，
     * 而用户想打开的是 Frontend。
     */
    ?? services
      .filter((service) => !isDataService(service))
      .map((service) => ({ service, score: portScore(service) }))
      .filter((row) => row.score > 0)
      .sort((a, b) => b.score - a.score)[0]?.service
    ?? services.find((service) => !isDataService(service))
    ?? services[0]

  const provided = options.env ?? {}
  const sidecars = services.filter((service) => service !== primary)
  /**
  /**
   * 数据库内部口令：**随机生成，并且必须回显给用户**。
   *
   * 分类原则（用户的明确要求）：
   *   · 用户**能**填的 → 交给用户填，插件不插手（模板声明的 `PASSWORD` 这类）；
   *   · 用户**不能**填的 → 插件随机生成，但一定要写进用户看得到的地方。
   *
   * 数据库口令属于后者：它由侧车启动参数与主应用连接串共同决定，用户既没有
   * 输入口、也不该去改（改错一半就连不上）。所以随机生成，并作为
   * `generatedSecrets` 一起返回 —— 面板要显示、README 要落盘。
   *
   * 反面教材是固定的 `app/app`：跨部署共用同一个弱口令，一处泄露全网同款。
   */
  const dbPassword = options.dbPassword ?? randomBytes(18).toString('base64url')
  const wiring = wiringFor(primary.i, sidecars, dbPassword)
  /**
   * 管理员配置：模板声明的变量 + 镜像 recipe。
   *
   * 这里**只补非凭据类**的东西：域名在运行时注入，关闭公开注册这类开关默认
   * 打开。密码类变量一律不生成 —— 用户填了就用他的，留空就让镜像走自己的
   * 首启动流程，由用户在站点上设置（`admin.needsUserPassword` 会列出来）。
   */
  const admin = buildAdminProfile({ template, primaryImage: primary.i, provided })
  /**
   * 需要运行时注入的域名变量名。
   *
   * `admin.injected` 里既有域名键，也有 `recipe:` 这种内部标记，这里只留变量名。
   */
  const domainKeys = admin.injected.filter((key) => !key.startsWith('recipe:'))
  const rows = services.map((service) => {
    const isPrimary = service === primary
    const ports = (service.p ?? []).map((port) => ({ port: port.p, kind: port.t }))
    const kind = imageKind(service.i)
    const env = {}
    for (const entry of kind?.env ?? []) {
      const [key, value] = entry.split('=')
      env[key] = value
    }
    // 侧车的账号密码与主应用的连接参数必须对得上，否则容器个个 running、
    // 应用却一直白屏 —— 这是 compose 模板里最容易在「手工搬」时丢掉的一环。
    Object.assign(env, isPrimary ? wiring.primaryEnv : (wiring.sidecarEnv[service.n] ?? {}))
    /**
     * 管理员变量只挂在**主服务**上。
     *
     * 侧车是数据库/缓存，它们的口令由 `wiring` 按连接串的形态给（`app/app`），
     * 与主应用那边必须一致。把主应用的 `PASSWORD` 也塞给 postgres，会把
     * 数据库那侧的断言搅乱，反而连不上。
     */
    if (isPrimary) Object.assign(env, admin.env)
    // 变量名以用户填的为准：它们就是模板里 `variables` 的 key。
    for (const [key, value] of Object.entries(provided)) {
      if (typeof value !== 'string' || value.trim() === '') continue
      env[key] = value.trim()
    }
    const slug = String(service.n ?? 'app').replace(/[^A-Za-z0-9_.-]/g, '-')
    return {
      name: slug,
      image: service.i,
      kind: kind?.leaf ?? null,
      primary: isPrimary,
      // 主应用对外，其余只在容器网络里可达（绑 127.0.0.1，不暴露到端口预览）。
      expose: isPrimary,
      ports,
      env,
      dataPath: kind?.dataPath ?? '',
      args: kind?.args ?? [],
      command: dockerRunCommand({
        name: slug,
        image: service.i,
        ports,
        env,
        dataPath: kind?.dataPath ?? '',
        args: kind?.args ?? [],
        expose: isPrimary,
        network: services.length > 1 ? NETWORK_NAME : '',
        /**
         * 这个服务的源码构建信息。
         *
         * 上游把服务标成 k=GIT 时，`i`（镜像）那一栏往往填的是数据库或
         * 基础运行时 —— 那是错的。真正的来源是 build 里记录的仓库地址。
         * 有它就构建，没有就还是按镜像跑（保持原行为）。
         */
        build: service.build ?? null,
        /**
         * 域名类变量在 stage 里才拿得到（端口预览前缀由平台创建环境时分配），
         * 所以容器命令里不能写成字面量，要标记成「交给 shell 展开」。
         * 只有主服务有这个需求：域名是它的对外地址。
         */
        deferredEnv: isPrimary ? domainKeys : [],
      }),
    }
  })

  const previewPorts = (primary.p ?? []).filter((port) => port.t === 'HTTP').map((port) => port.p)
  const fallbackPort = (primary.p ?? [])[0]?.p ?? 8080
  return {
    primary: rows.find((row) => row.primary) ?? rows[0],
    services: rows,
    previewPorts: previewPorts.length > 0 ? previewPorts : [fallbackPort],
    needsDocker: rows.length > 0,
    /** 侧车数量 > 0 才需要建自定义网络：单容器直接跑更省事，也少一个失败点。 */
    network: rows.length > 1 ? NETWORK_NAME : '',
    /**
     * 管理员凭据与待注入的域名变量。
     *
     * 调用方要拿它做三件事：写进仓库 README、回显给用户、在 stage 里补域名。
     * 缺了这块，「一键即用」就只剩「一键起容器」—— 用户仍然不知道账号是什么。
     */
    admin,
  }
}

/** 模板里的多容器走同一个网络，容器名即主机名。 */
const NETWORK_NAME = 'market'

/**
 * CNB 平台真正支持的 CPU 核数范围。
 *
 * 这条夹紧以前只是「不报错」：早先写死 `Math.max(1, Math.min(64, ...))` 意味着
 * 用户填 65 会被静默改成 64 —— 但平台对 65 是直接拒绝的
 * （`No runner for namespace: global tags: cnb:arch:default, cpus: 65`），
 * 对 0 / 负数则是**回落默认 8 核**，两种都不是用户想要的。所以这里把范围
 * 变成显式契约，面板上的下拉框与它同源。
 *
 * 范围来自官方文档 `docs.cnb.cool/zh/build/build-node.html`：
 *   · `cnb:arch:amd64`      → 1 ~ 64 核（默认 8），最大 18 小时
 *   · `cnb:arch:arm64:v8`   → 1 ~ 16 核（默认 8）
 *   · `cnb:arch:amd64:gpu`  → 固定 16 核 48GB，不可调
 * 任意整数都成立（实测 1/3/5/63 都被按数值分配），不是只有 2 的幂；
 * 内存恒等于 cpus × 2GB。
 */
export const MARKET_CPUS_MIN = 1
export const MARKET_CPUS_MAX = 64
export const MARKET_CPUS_DEFAULT = 4

/**
 * 面板下拉框的候选档位：从最小到最大，外加两端边界值。
 *
 * 为什么不是 1~64 全列：64 个选项里绝大多数永远没人选，找 4 核要滚很久。
 * 这里取「2 的幂 + 1 核 + 平台上限」，覆盖了从最小到最大的每一次翻倍，
 * 相邻档位的成本是两倍关系 —— 用户一眼就能看出翻倍的代价。
 * 想精确设成别的值（比如 6 核），后端 `normalizeMarketCpus` 照样接受，
 * 下拉框只是常用预设，不是白名单。
 */
export const MARKET_CPUS_PRESETS = [1, 2, 4, 8, 16, 32, 64]

/**
 * 把面板/工具传来的核数收敛到平台可用的整数。
 *
 * 非数字、空串、0、负数一律回落到默认档 —— 与平台行为一致（平台对这些值也
 * 是回落到 8 核），但不跟着回落到 8：4 核是模板市场的默认，回落到平台默认
 * 等于悄悄翻倍成本。超上限则夹到上限而不是报错：用户点「部署」时最不想看到
 * 的是一句参数错误。真正需要提醒的边界在 UI 里已经用下拉框表达。
 *
 * @param {unknown} value
 * @returns {number}
 */
export function normalizeMarketCpus(value) {
  const raw = Number(value)
  if (!Number.isFinite(raw) || raw < MARKET_CPUS_MIN) return MARKET_CPUS_DEFAULT
  return Math.min(MARKET_CPUS_MAX, Math.round(raw))
}

/**
 * 下拉框与面板用的档位清单（带内存标注，内存 = 核数 × 2GB）。
 * @returns {Array<{ cpus: number, memoryGb: number, label: string, note: string | null }>}
 */
export function marketCpusChoices() {
  return MARKET_CPUS_PRESETS.map((cpus) => ({
    cpus,
    memoryGb: cpus * 2,
    label: `${cpus} 核 / ${cpus * 2}G`,
    note: cpus === MARKET_CPUS_MIN
      ? '最小档：够跑一个轻量服务'
      : cpus === MARKET_CPUS_MAX
        ? '平台上限（amd64 最高 64 核）'
        : null,
  }))
}

/**
 * 生成仓库根目录的 `.cnb.yml`。
 *
 * 结构与 `dsh-cnb` 自己的网关脚手架同构（那边已经踩过缩进的坑）：
 * `$:` 是兜底事件、`vscode:` 是「点云原生开发」时创建的环境。
 * 单独还写了一份 `main: api_trigger` ——自动部署走的是 `build/start` 带内联
 * config，但它最后要把文件推到 main，那条流水线不能依赖 `$:` 的匹配（空仓库
 * 没有分支时 `$:` 不保证命中），所以显式给 main 也来一条。
 *
 * @param {{
 *   template: Record<string, any>, plan: ReturnType<typeof planDeployment>,
 *   keepalive?: string, cpus?: number, image?: string,
 * }} input
 */
export function buildDeployCnbYml(input) {
  const plan = input.plan
  const template = input.template
  const cpus = normalizeMarketCpus(input.cpus)
  const keepalive = input.keepalive ?? '18h'
  const script = deployScript(plan, template)

  /**
   * 单引号会把 `${...}` 原样保留，`script: |` 块标量则保留换行。
   * 这里用块标量而不是 array：array 里每一项是独立行，多行 `docker run`
   * 的续行符会断掉（实测 YAML 还能解析，但 shell 拿到的是两行）。
   */
  const block = (text) => text.split('\n').map((line) => (line === '' ? '' : `            ${line}`)).join('\n')

  return `# 由 dsh-cnb 模板市场生成 —— 从 Zeabur 模板「${template.n}」翻译而来。
#
# 模板里原本由 Zeabur 代劳的那部分（建服务、注入 DATABASE_URL、发域名），
# 这里换成了：一个仓库 + 一个云原生开发环境 + 每个服务一个容器。
# 数据目录挂在 /workspace/.data 下，环境重建后仍在。
#
# 端口预览：业务端口会拿到 https://<prefix>-<port>.cnb.run，
# 前缀属于这个环境，只能在环境内读到 —— 所以地址由「部署」动作采集，不写死。
$:
  vscode:
    - runner:
        cpus: ${cpus}
      docker:
        image: ${input.image ?? 'cnbcool/default-dev-env:latest'}
      services:
        - name: vscode
          options:
            keepAliveTimeout: ${keepalive}
        - docker
      stages:
        - name: start ${template.n}
          script: |
${block(script)}
main:
  api_trigger:
    - runner:
        cpus: ${cpus}
      docker:
        image: ${input.image ?? 'cnbcool/default-dev-env:latest'}
      services:
        - name: vscode
          options:
            keepAliveTimeout: ${keepalive}
        - docker
      stages:
        - name: start ${template.n}
          script: |
${block(script)}
`
}

/**
 * 环境里真正跑的那段 shell。
 *
 * 顺序是有讲究的：先等 docker daemon（`services: docker` 挂上之后才有 sock），
 * 再拉起每个容器，最后把端口预览地址打出来当标记行 —— 平台日志是唯一能
 * 把环境内的信息带回本机的通道（runner 不能回调任意地址）。
 * @param {ReturnType<typeof planDeployment>} plan
 * @param {Record<string, any>} template
 */
export function deployScript(plan, template) {
  const lines = []
  lines.push('cd /workspace')
  lines.push('set -u')
  lines.push('mkdir -p /workspace/.data')
  lines.push('')
  lines.push('# docker 服务由平台挂载，sock 出现有延迟；等不到就直接放弃，别让 stage 吊死。')
  lines.push('for i in $(seq 1 60); do')
  lines.push('  if docker info >/dev/null 2>&1; then break; fi')
  lines.push('  sleep 1')
  lines.push('done')
  lines.push('if ! docker info >/dev/null 2>&1; then')
  lines.push(`  echo "MARKET_ERROR=docker daemon is not available in this environment"`)
  lines.push('  exit 1')
  lines.push('fi')
  lines.push('')
  if (typeof plan.network === 'string' && plan.network !== '') {
    // 先建网络再跑容器：模板里的 `DATABASE_URL` 之类是「容器名当主机名」，
    // 默认 bridge 下那是解析不了的。`|| true` 是因为重复创建会报 already exists。
    lines.push(`docker network create ${plan.network} >/dev/null 2>&1 || true`)
    lines.push('')
  }
  /**
   * 域名类变量在这里注入。
   *
   * 面板上那句「自动使用端口预览域名」以前只是一句承诺：`PUBLIC_DOMAIN` 这类
   * 值要等环境建起来、端口前缀分配之后才知道，生成 yml 时算不出来。所以只能在
   * stage 里算，再 export 出去，由容器命令里的 `-e KEY="$KEY"` 取走。
   * 目录里有 1447 个模板声明了 `PUBLIC_DOMAIN`，这一句覆盖的是它们全部。
   */
  const domainKeys = Array.isArray(plan.admin?.injected)
    ? plan.admin.injected.filter((key) => !key.startsWith('recipe:'))
    : []
  if (domainKeys.length > 0) lines.push(...domainInjectionScript(domainKeys, plan.previewPorts[0] ?? 8080))
  for (const service of plan.services) {
    lines.push(`# ${service.primary ? '主服务' : '侧车'}：${service.image}`)
    lines.push(service.command)
    lines.push('')
  }
  lines.push('# 给容器一点启动时间，然后把端口探一遍：起来失败要在这里看出来，')
  lines.push('# 而不是等用户打开预览域名看到 502 才去猜。')
  lines.push('sleep 6')
  for (const service of plan.services) {
    if (service.expose !== true) continue
    for (const port of service.ports) {
      lines.push(`echo "MARKET_PORT=${port.port}"`)
      lines.push(`if curl -s -o /dev/null -m 3 "http://127.0.0.1:${port.port}/" ; then`)
      lines.push(`  echo "MARKET_PORT_OK=${port.port}"`)
      lines.push('else')
      lines.push(`  echo "MARKET_PORT_PENDING=${port.port}"`)
      lines.push('fi')
    }
  }
  lines.push('')
  lines.push('# 端口预览前缀只属于这个环境，从环境变量里取，不猜。')
  lines.push('PREVIEW="${CNB_VSCODE_PROXY_URI:-}"')
  lines.push('if [ -n "$PREVIEW" ]; then')
  lines.push('  for p in ' + plan.previewPorts.join(' ') + '; do')
  lines.push('    echo "MARKET_URL=$(echo "$PREVIEW" | sed "s/{{port}}/$p/")"')
  lines.push('  done')
  lines.push('fi')
  lines.push('')
  lines.push('docker ps --format "table {{.Names}}\\t{{.Image}}\\t{{.Status}}\\t{{.Ports}}" || true')
  lines.push(`echo "MARKET_READY=1"`)
  void template
  return lines.join('\n')
}

/**
 * 从 stage 日志里解析部署标记。
 *
 * 与网关那套标记协议同源：只认行首就是标记名、且值非空的行 —— shell 回显
 * 会把命令原文打出来（`echo "MARKET_URL=..."`），那种行以 `echo` 开头，不会命中。
 * @param {string[]} lines
 */
export function parseDeployMarkers(lines) {
  const found = { urls: [], ports: [], portOk: [], portPending: [] }
  const clean = (line) => String(line ?? '').replace(/\x1b\[[0-9;]*m/g, '').trimEnd()
  for (const raw of lines) {
    const line = clean(raw)
    if (line.startsWith('MARKET_URL=')) {
      const url = line.slice('MARKET_URL='.length).trim()
      if (url !== '' && !found.urls.includes(url)) found.urls.push(url)
      continue
    }
    if (line.startsWith('MARKET_PORT_OK=')) {
      found.portOk.push(line.slice('MARKET_PORT_OK='.length).trim())
      continue
    }
    if (line.startsWith('MARKET_PORT_PENDING=')) {
      found.portPending.push(line.slice('MARKET_PORT_PENDING='.length).trim())
      continue
    }
    if (line.startsWith('MARKET_PORT=')) {
      found.ports.push(line.slice('MARKET_PORT='.length).trim())
      continue
    }
    if (line.startsWith('MARKET_ERROR=')) {
      found.error = line.slice('MARKET_ERROR='.length).trim()
      continue
    }
    if (line.startsWith('MARKET_READY=')) found.ready = true
  }
  return found
}

/** 仓库名：CNB 允许 `[A-Za-z0-9._-]`，模板名里常带空格与 `+`。 */
export function repoNameFor(template, at = new Date()) {
  const base = String(template?.n ?? 'app')
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 40) || 'app'
  const stamp = `${at.getFullYear()}${String(at.getMonth() + 1).padStart(2, '0')}${String(at.getDate()).padStart(2, '0')}`
  return `tpl-${base}-${stamp}`
}

/** 部署记录存哪：与 cleanup.json 同一层，profile 内的 `~/.dsh/dsh-cnb/`。 */
export function deploymentFile(home) {
  return home === undefined ? null : join(home, 'dsh-cnb', 'deployments.json')
}

// ------------------------------------------------------------- 回源与重写

/** Zeabur 的公开 GraphQL：页面 `/zh-CN/templates` 的数据源，无需鉴权。 */
const GRAPHQL = 'https://api.zeabur.com/graphql'

/**
 * 回源抓一次目录并覆盖本地文件。
 *
 * 之所以允许覆盖：模板目录是**外部事实**，随上游变化；插件里那份只是快照，
 * 用来在断网时仍能浏览。抓失败时保留原文件并返回原因，绝不清空 ——
 * 一个空目录比一份略旧的目录糟得多。
 *
 * 只收有镜像的模板：没有镜像就没有容器可跑，列出来只会让人点了报错。
 * @returns {Promise<{ ok: boolean, count?: number, reason?: string }>}
 */
export async function writeCatalog() {
  const query = `{ templates(limit: 5000) { edges { node {
    code name iconURL tags deploymentCnt createdAt description
    localization(locale: "zh-CN") { description }
    variables { key question type }
    services { name template spec { source { image } ports { id port type } } }
  } } } }`
  let payload
  try {
    const response = await fetch(GRAPHQL, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ query }),
      signal: AbortSignal.timeout(30_000),
    })
    payload = await response.json()
  } catch (error) {
    return { ok: false, reason: `抓取失败：${error?.message ?? error}` }
  }
  if (Array.isArray(payload?.errors) && payload.errors.length > 0) {
    return { ok: false, reason: `上游返回错误：${String(payload.errors[0]?.message ?? '').slice(0, 160)}` }
  }
  const edges = payload?.data?.templates?.edges
  if (!Array.isArray(edges)) return { ok: false, reason: '上游返回的结构不认识（没有 edges）' }

  const cut = (text, limit) => {
    const flat = String(text ?? '').replace(/\s+/g, ' ').trim()
    return flat.length > limit ? `${flat.slice(0, limit)}…` : flat
  }
  const items = []
  for (const edge of edges) {
    const node = edge?.node
    if (!node?.code || !node?.name) continue
    const services = (node.services ?? []).map((service) => ({
      n: service.name,
      k: service.template,
      i: String(service?.spec?.source?.image ?? ''),
      p: (service?.spec?.ports ?? []).map((port) => ({ p: port.port, t: port.type })),
    }))
    if (!services.some((service) => service.i !== '')) continue
    const zh = String(node?.localization?.description ?? '')
    items.push({
      c: node.code,
      n: node.name,
      g: (node.tags ?? []).slice(0, 5),
      d: node.deploymentCnt ?? 0,
      ic: node.iconURL ?? '',
      z: cut(zh, 200),
      e: zh === '' ? cut(node.description, 200) : '',
      v: (node.variables ?? []).map((variable) => ({ k: variable.key, q: variable.question, y: variable.type })).slice(0, 6),
      s: services,
    })
  }
  if (items.length === 0) return { ok: false, reason: '上游没有返回任何带镜像的模板' }

  /**
   * 回源时**必须保留本地扩展条目**。
   *
   * 踩过的坑：`writeCatalog` 原来用一个全新的 document 整体覆盖文件，于是面板上
   * 点一次「刷新目录」就把本插件做的所有本地加工全冲掉了 ——
   *   · 去重（2583 → 1618）
   *   · 剔除死链与配置不完整的条目
   *   · 新增的 CNB 探索页仓库分类（61 条）
   * 用户看到的现��是「分类突然没了」，而日志里写着「刷新成功」。
   *
   * 判据很简单：**Zeabur 只负责 Zeabur 的条��**。凡是 `kind` 不是普通模板的
   * （目前只有 `cnb-repo`），都不归上游管，回源时原样保留。
   */
  const previous = catalogCache ?? (() => {
    try {
      return JSON.parse(readFileSync(CATALOG_FILE, 'utf8'))
    } catch {
      return { items: [] }
    }
  })()
  const locals = (previous.items ?? []).filter((row) => row.kind === 'cnb-repo')
  const localCodes = new Set(locals.map((row) => row.c))
  const merged = [...items.filter((row) => !localCodes.has(row.c)), ...locals]

  const document = {
    source: 'https://zeabur.com/zh-CN/templates',
    api: GRAPHQL,
    fetchedAt: new Date().toISOString(),
    total: merged.length,
    deployable: merged.filter((row) => (row.s ?? []).some((s) => s.i !== '')).length,
    items: merged,
    sources: [...new Set(['zeabur', ...(locals.length > 0 ? ['cnb-explore'] : [])])],
  }
  try {
    const { writeFileSync } = await import('node:fs')
    writeFileSync(CATALOG_FILE, JSON.stringify(document))
  } catch (error) {
    return { ok: false, reason: `写盘失败：${error?.message ?? error}` }
  }
  catalogCache = document
  /**
   * 索引与标签缓存必须一起失效。
   *
   * 它们是从 `catalogCache.items` 派生出来的快照：只换 catalogCache 而不清
   * 这两个，回源刷新后搜索与标签仍然是旧的一份 —— 表面"刷新成功"，实际
   * 新条目搜不到，这是最难察觉的那种不一致。
   */
  invalidateSearchIndex()
  tagCache = null
  return { ok: true, count: items.length, total: edges.length }
}
