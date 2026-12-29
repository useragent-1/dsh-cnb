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
import { knownImageFor } from './service-images.js'
import { externalService, marketGateway, managedVariable, gatewayEnv, gatewayTarget, gatewayStage } from './market-gateway.js'
import { filterCatalogItems, UNAVAILABLE_IMAGES } from './pruned.js'
import { applyPortOverride } from './port-fixes.js'
import { imageTagFixFor } from './image-tags.js'
import { localizeTags } from './market-tags.js'
import { dshCatalogRow, DSH_MODELS, DSH_TEMPLATE_CODE } from './dsh-template.js'

const here = dirname(fileURLToPath(import.meta.url))

/** 目录文件：随插件发布，抓取自 Zeabur 的公开 GraphQL。 */
const CATALOG_FILE = join(here, 'market', 'catalog.json')
const RECOVERY_SH = readFileSync(join(here, 'market-recovery.sh'), 'utf8').trimEnd()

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

/**
 * 合成分类「Agent」的筛选键。
 *
 * 它不是上游标签：上游只有一个 15 条的 `AI-Agent` 标签（基本是 CNB 源码仓库），
 * 而目录里还有大量 AI 助手、Agent 框架、Agent Runtime 散落在别的标签下。
 * 面板分类条上的「Agent N」就是按下面的 {@link isAgentTemplate} 算出来的 ——
 * 过滤与计数共用这一个谓词，点进去的数量和标签上标的数字才对得上。
 */
export const AGENT_CATEGORY_TAG = 'Agent'
export const AGENT_CATEGORY_KEY = 'agent'

/** 名字里带 Assistant 但跟 AI Agent 无关的模板（如 IoT 的 Gladys Assistant）。 */
const AGENT_NAME_EXCLUDE = /gladys/i
/** 描述里虽然出现 agent、实际只是「支持/不依赖 Agent」的模板，不能算 Agent 分类。 */
const AGENT_DESC_NEGATIVE = /(?:无需|不需要|免)\s*agent|mesh\s*agent|agent\s*(?:部署|离线|客户端)|资产扫描|agent\s*interface|memory\s+system\s+for\s+AI\s+agents|API\s*代理服务器/i
const AGENT_NAME_HINT = /agent|claw|nanobot|openab|hermes|crewai/i
const AGENT_DESC_HINT = /(?:\bmulti[- ]?agent\b|\bagentic\b|\bAI\s+Agent\b|\bAI\s*助手框架\b|个人\s*AI\s*助手|智能体(?:开发|平台|应用|框架)|agent\s*(?:framework|runtime|platform|workflow|skills?)|(?:编码|编程|coding|code)\s*agent|agent\s*是一等公民)/i

/**
 * 一个模板是否属于「Agent」分类。
 *
 * 判据按可信度依次放宽（任一命中即算）：
 *   1. CNB 探索页仓库带 `cnbCat === 'AI-Agent'`（平台自己分好的类）；
 *   2. 标签里出现 Agent / Assistant / AI 助手（中英文归一化后）；
 *   3. 名字里有 agent / claw / nanobot / openab / hermes / crewai 等；
 *   4. 描述明确说自己是 multi-agent 框架、AI Agent、AI 助手、智能体平台等，
 *      且没有「无需 Agent」「Mesh Agent」这类否定语境。
 *
 * 纯函数：只读目录行，不依赖缓存，目录刷新后自动适用。
 * @param {unknown} row 目录条目（catalog.json 的 items 元素）
 */
export function isAgentTemplate(row) {
  if (row === null || typeof row !== 'object') return false
  if (row.cnbCat === 'AI-Agent') return true
  const name = String(row.n ?? '')
  if (AGENT_NAME_EXCLUDE.test(name)) return false
  const tags = localizeTags(row.g)
  if (tags.some((tag) => /agent|助手|assistant/i.test(tag))) return true
  if (AGENT_NAME_HINT.test(name)) return true
  const desc = `${row.z ?? ''} ${row.e ?? ''}`
  return AGENT_DESC_HINT.test(desc) && !AGENT_DESC_NEGATIVE.test(desc)
}

// Source imports and DSH Agent use independent deployment paths.
function usableItems(rows) {
  return filterCatalogItems(rows).filter(row => {
    if (row.kind === 'cnb-repo') return true
    if (row.c === DSH_TEMPLATE_CODE || row.dshTemplate) return false
    const plan = planDeployment(row)
    return !deploymentVerdict(plan).blocked &&
      !plan.services.some(service => !service.localBuild && UNAVAILABLE_IMAGES.has(service.image))
  })
}

/** @returns {{ source: string, fetchedAt: string, total: number, deployable: number, items: Array<Record<string, any>> }} */
export function readCatalog() {
  if (catalogCache !== null) return catalogCache
  const raw = readFileSync(CATALOG_FILE, 'utf8')
  const parsed = JSON.parse(raw)
  /**
   * 剔除名单在这里生效，而不是只在打包时删一次。
   *
   * 原因：catalog.json 是随插件发布的**快照**，而 `writeCatalog()` 会用上游
   * GraphQL 的返回整体覆盖它。所以「让某个模板消失」必须是一个持续生效的
   * 规则，而不是一次性的文件编辑 —— 否则用户点一下「刷新目录」就全回来了。
   * 见 lib/pruned.js。
   */
  const items = usableItems(parsed.items)
  /** 内置 DSH Agent 模板：不进 catalog.json，始终由插件按当前代码生成（刷新目录、升级插件后都是最新定义）。 */
  items.unshift(dshCatalogRow())
  catalogCache = {
    ...parsed,
    items,
    total: items.length,
    deployable: items.filter((row) => (row.s ?? []).some((service) => service.i !== '')).length,
    pruned: parsed.items.filter(row => row?.c !== DSH_TEMPLATE_CODE).length - (items.length - 1),
  }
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
  searchIndex = catalog.items.map((row) => {
    const tagsDisplay = localizeTags(row.g)
    if (row.dshTemplate || marketGateway(row)) tagsDisplay.push('CNB 模型')
    if (externalService(row)) tagsDisplay.push('需外部服务')
    /**
     * 标签在入索引前先归一化：同一行里混着 `Self-hosted` 与 `self-hosted`
     * 时，过滤与展示必须用同一个字符串，否则点「自托管」只筛出一部分。
     *
     * Agent 分类是合成标签：原始目录里没有统一的「Agent」标签，这里按
     * `isAgentTemplate` 给条目补一个 `agent` 键，`searchTemplates({ tag: 'agent' })`
     * 才能跨分页筛出全部 Agent 模板（而不是只筛第一页）。
     */
    const tags = tagsDisplay.map(normalizeQuery)
    const agent = isAgentTemplate(row)
    if (agent && !tags.includes(AGENT_CATEGORY_KEY)) tags.push(AGENT_CATEGORY_KEY)
    return {
      row,
      name: normalizeQuery(row.n),
      code: normalizeQuery(row.c),
      tags,
      /** 展示用（保留大小写与中文），摘要里直接给面板。 */
      tagsDisplay: agent ? [...tagsDisplay, AGENT_CATEGORY_TAG] : tagsDisplay,
      desc: normalizeQuery(row.z ?? row.e),
      summary: toSummary(row),
      hasImage: hasImage(row),
      rank: typeof row.d === 'number' ? row.d : 0,
      /** 内置 DSH Agent 模板：搜索/分类结果里置顶（不依赖部署量排序）。 */
      pinned: row.dshTemplate === true || row.c === DSH_TEMPLATE_CODE,
    }
  })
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
  // CNB 源码仓库和 DSH Agent 无需目录镜像，默认也展示。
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
    hits.sort((a, b) => (b.entry.pinned ? 1 : 0) - (a.entry.pinned ? 1 : 0) || b.score - a.score || b.entry.rank - a.entry.rank || (a.entry.name < b.entry.name ? -1 : a.entry.name > b.entry.name ? 1 : 0))
    scored = hits.map((hit) => hit.entry)
  } else {
    scored = [...entries].sort((a, b) => (b.pinned ? 1 : 0) - (a.pinned ? 1 : 0) || b.rank - a.rank || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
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

// 端口预览只能提供管理网页，无法为 VPN 客户端提供 UDP 隧道入口。
function networkRestriction(service) {
  if (imageLeaf(service?.i) !== 'wg-easy') return null
  return 'WireGuard Easy 需要主机网络管理权限和公网 UDP 入口。当前部署方式只提供 HTTPS 预览，无法通过管理页地址连接 VPN。'
}

function currentVariables(template) {
  const legacy = template.s?.some((s) => imageLeaf(s.i) === 'wg-easy' && /^v?15(?:[.-]|$)/.test(imageTagOf(s.i)))
  return legacy ? (template.v ?? []).filter((v) => !['PASSWORD', 'PASSWORD_HASH'].includes(v.k)) : template.v ?? []
}

// 只有基础运行时、没有代码的模板无法启动应用。两个历史条目只剩数据库。
function incompleteReason(template, primary) {
  if (!primary) return null
  const bareRuntime = !primary.build?.repo && /^(?:(?:docker[.]io\/)?library\/)?(?:node|python|ubuntu|alpine|debian|busybox|golang|openjdk)(?:[:@]|$)/.test(primary.i)
  return bareRuntime
    ? '模板只有基础运行时镜像，缺少应用代码和启动命令。请选用带应用镜像的版本。'
    : template.s?.length === 1 && ['81C1LL', 'NQ4H3A'].includes(template.c) && isDatabaseImage(primary.i)
      ? '模板只提供了数据库，缺少应用镜像。请选用包含主应用的版本。'
      : null
}

/** 列表行：只带够渲染卡片的信息，不带服务详情。 */
function toSummary(row) {
  const gateway = marketGateway(row)
  return {
    code: row.c,
    name: row.n,
    tags: localizeTags(row.g),
    /** 是否属于合成的「Agent」分类（面板据此标 Agent 徽标与筛选用）。 */
    agent: isAgentTemplate(row),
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
    networkRestriction: networkRestriction(row.s?.[0]),
    suspect: row.serviceSuspect === true || (row.s?.length === 1 && Boolean(incompleteReason(row, row.s[0]))),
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
    /** 内置「DSH Agent」部署模板（预配置网关 + 多模型 + 免 token 链接）。 */
    dsh: row.dshTemplate === true,
    cnbModels: Boolean(gateway),
    modelCount: row.dshTemplate ? DSH_MODELS.length : gateway?.models.length,
    externalService: externalService(row),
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
  const override = applyPortOverride(row.c, [])[0]
  if (override) return [{ name: row.n, port: override, kind: 'HTTP' }]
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
  for (const entry of buildSearchIndex()) {
    for (const label of new Set(entry.tagsDisplay)) {
      if (label === '无镜像') continue
      counts.set(label, (counts.get(label) ?? 0) + 1)
    }
  }
  /**
   * 「Agent」是合成分类，不在原始标签里：计数用与搜索索引完全相同的谓词
   * （`isAgentTemplate`），否则分类条上的数字会和点进去的结果对不上。
   */
  const agentCount = readCatalog().items.filter(isAgentTemplate).length
  if (agentCount > 0) counts.set(AGENT_CATEGORY_TAG, agentCount)
  /**
   * 置顶分类。
   *
   * `Agent` 是把散落在各标签下的智能体模板聚合起来的筛选分类，用户最常找；
   * `CNB` 是「CNB 探索页热门仓库」那一整类（61 个源码仓库，带 9 个子分类），
   * 与其它来源不是一个层级的东西 —— 其它标签是「什么应用」，它是「从哪来」。
   * 按数量排序它们会掉到后面，用户得往右滚才看得见；置顶后紧挨着「全部」，
   * 一眼就能发现这两个分类存在。
   *
   * 只影响排序，不影响计数与筛选。
   */
  const PINNED = [AGENT_CATEGORY_TAG, 'CNB', 'CNB 模型', '需外部服务']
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
/**
 * ===== 镜像家族判定：全插件唯一入口 =====
 *
 * 为什么要有这一段：审计发现 lib/market.js 里原来有 **五套互不一致** 的
 * 「这个镜像是什么」判定 ——
 *
 *   1. `imageKind()` 用 BOOT_HINTS[leaf] 整名 + 首 token 回退；
 *   2. `wiringFor()` 用 `/^(postgres|postgis)/i` 锚定**完整 image 串**；
 *   3. `planDeployment()` 的 INFRA_IMAGE 用精确整名；
 *   4. `isDatabaseImage()` 用另一套正则（含 valkey，但不含 postgresql）；
 *   5. `readinessProbe()` 再抄一遍。
 *
 * 五套表的家族清单、leaf 提取方式、是否剥 digest 各不相同，于是：
 *
 *   · `pgvector/pgvector:pg17` 是 postgres，但 2/3/4/5 全都不认 → 主应用拿不到 DSN；
 *   · `nuq-postgres@sha256:...` 被切成 `nuq-postgres@sha256` → 全都不认；
 *   · `valkey/valkey:8` 被 4 认成数据库，但 1 没有对应 BOOT_HINTS → 没有数据目录；
 *   · `redis/redis-stack-server` 被 3 认不出 → 被选成主应用，预览端口指向 6379。
 *
 * 修个案（MySQL 变量名、PG18 挂载点）永远修不完这一类：目录一更新就从另一个
 * 入口漏回来。所以这里收敛成**一个函数**，五处全部改调它。
 */

/**
 * 镜像名 → 归一化 leaf（剥 digest、去 tag、取最后一段、小写）。
 *
 * `ghcr.io/firecrawl/nuq-postgres@sha256:abc` → `nuq-postgres`
 * `pgvector/pgvector:pg17`                    → `pgvector`
 * `postgres`                                  → `postgres`
 * @param {string} image
 * @returns {string}
 */
export function imageLeaf(image) {
  let text = String(image ?? '').trim()
  // digest 必须先剥：否则 `nuq-postgres@sha256:abc` 会被切成 `nuq-postgres@sha256`。
  if (text.includes('@')) text = text.slice(0, text.indexOf('@'))
  const tail = text.split('/').pop() ?? ''
  const colon = tail.lastIndexOf(':')
  return (colon >= 0 ? tail.slice(0, colon) : tail).toLowerCase()
}

/**
 * 家族表：leaf 的 token 命中即归属。
 *
 * 用 token 而不是前缀，是因为同一个家族有太多命名习惯：
 *   `bitnami-postgresql`、`postgresql-ssl`、`postgres-vector-postgis`、
 *   `nuq-postgres`、`immich-postgres` …
 * 前缀匹配漏一半，token 匹配全覆盖。
 */
const FAMILIES = [
  ['postgres', /^(postgres|postgresql|postgis|pgvector|timescaledb|pgsql|pg)/],
  ['mysql', /^(mysql|mariadb|percona)$/],
  ['mongo', /^(mongo|mongodb)$/],
  // redis-stack-server / redis-stack 都是 redis 家族；valkey/keydb/dragonfly 是兼容实现。
  /**
   * Kvrocks 是 Apache 的 Redis 协议兼容存储（底层 RocksDB）。
   * 应用连它就是 `redis://host:6666`，探活也是 `redis-cli ping` ——
   * 归入 redis 家族，才能自动拿到数据目录、就绪探测与连接串。
   *
   * 实测反例：不归类时 `isDatabaseImage()` 为假 → deployScript 不会等它 →
   * LunaTV 在 Kvrocks 还没起来时就去校验密码，返回 `{"ok":true}` 但没有 token。
   */
  ['redis', /^(redis|valkey|keydb|dragonfly|redis-stack|kvrocks)$/],
  ['clickhouse', /^clickhouse/],
]

/**
 * 名字里带这些词的镜像**不是**数据库（`^pg` / `^postgres` 会误吃它们）：
 *   postgrest  = 无状态 HTTP 网关（PostgREST）
 *   postgresus = 备份工具
 *   pgadmin / pgbouncer / pgbackweb / postgres-meta = 管理/连接池
 */
const NOT_A_DATABASE = /^(postgrest|postgres-meta|postgresus|pgadmin|pgbouncer|pgbackweb|pgwatch|pgpool)/

/**
 * 镜像 → 数据库家族名（`postgres` / `mysql` / `mongo` / `redis` / `clickhouse`），不是数据库返回 `''`。
 *
 * @param {string} image
 * @returns {''|'postgres'|'mysql'|'mongo'|'redis'|'clickhouse'}
 */
export function engineOf(image) {
  const leaf = imageLeaf(image)
  if (leaf === '' || NOT_A_DATABASE.test(leaf)) return ''
  const tokens = [leaf, ...leaf.split(/[-_.]/)]
  for (const [family, pattern] of FAMILIES) {
    if (tokens.some((token) => pattern.test(token))) return family
  }
  return ''
}

/**
 * 可以**匿名拉取**的 registry。
 *
 * 用集合 + 后缀两种形态，是因为公共制品库既有固定域名（gcr.io）也有通配域名
 * （`*.azurecr.io` 的公开仓库、`*.aliyuncs.com` 的公开命���空间）。
 * 判断「要不要凭证」直接影响用户能不能部署成功，所以宁可宽一点：
 * 标错成 private 会让本来能用的模板被劝退，标错成 public 只是拉取时多一次失败。
 */
const ANONYMOUS_REGISTRIES = new Set([
  'docker.io',
  'ghcr.io',
  'quay.io',
  'registry.gitlab.com',
  'mcr.microsoft.com',
  'gcr.io',
  'public.ecr.aws',
  'docker.elastic.co',
  'codeberg.org',
  'docker.n8n.io',
  'docker.dragonflydb.io',
  'docker.litellm.ai',
  'atdr.meo.ws',
  'nabo.codimd.dev',
  'registry.k8s.io',
])

/** 后缀形式：阿里云/华为云的公开命名空间、Azure 公共镜像等。 */
const ANONYMOUS_REGISTRY_SUFFIX = [
  '.aliyuncs.com',
  '.myhuaweicloud.com',
  '.azurecr.io',
  '.github.io',
]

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
    /**
     * 哪些 registry 能匿名拉。
     *
     * 原来只有 5 个，于是 `gcr.io`、`public.ecr.aws`、`docker.elastic.co` 这些
     * **本来就匿名开放**的仓库被标成「需要凭证」（审计实测 10 个模板误报）。
     * 反过�� `asia-east1-docker.pkg.dev`、`registry-oci.zeabur.cloud` 确实是私有的。
     *
     * 名单按「公共制品库」列，不按「见过几次」列 —— 后者每换一批目录就要重写。
     */
    anonymous: ANONYMOUS_REGISTRIES.has(registry)
      || registry.endsWith('.pkg.dev') === false && ANONYMOUS_REGISTRY_SUFFIX.some((suffix) => registry.endsWith(suffix)),
    platformHosted: registry.endsWith('cnb.cool'),
  }
}

/**
 * PostgreSQL 的挂载点：**父目录** `/var/lib/postgresql`，不是 `.../data`。
 *
 * 这一条是实测出来的，不是抄文档：18 起官方镜像换过一次布局，
 * `PGDATA=/var/lib/postgresql/<major>/docker`，并且**主动拒绝**老的挂载点 ——
 * 容器直接 Exited (1)，日志原文是
 *
 *   Error: in 18+, these Docker images are configured to store database data in a
 *   format which is compatible with "pg_ctlcluster" …
 *   Counter to that, there appears to be PostgreSQL data in:
 *     /var/lib/postgresql/data (unused mount/volume)
 *
 * 而「数据库没部署」在面板上看起来就是环境起来了、站点 500 / 连不上库。
 *
 * 父目录这个挂载点对**所有**大版本都成立，因此统一用它，不再按 tag 分支
 * （按版本分支意味着每个新大版本都要再回来改一次，而且 digest 形态的引用
 * 还要额外解析）。本环境实测矩阵（2026-12，命名卷，同一个卷上起停两次）：
 *
 *   postgres:14        /var/lib/postgresql → Up，数据落在 .../data/PG_VERSION
 *   postgres:14-alpine /var/lib/postgresql → Up
 *   postgres:15        /var/lib/postgresql → Up
 *   postgres:16        /var/lib/postgresql → Up
 *   postgres:16-alpine /var/lib/postgresql → Up
 *   postgres:17        /var/lib/postgresql → Up
 *   postgres:18        /var/lib/postgresql → Up
 *   postgres:18-alpine /var/lib/postgresql → Up，数据落在 .../18/docker/PG_VERSION
 *   postgis/postgis:16-3.4 /var/lib/postgresql → Up
 *
 * 桶一句话：老版本仍然往 `data` 子目录写，新版本往 `<major>/docker` 写，
 * 两者都在父目录之下，所以父目录是唯一不用猜的答案。
 */
const POSTGRES_LEAVES = new Set(['postgres', 'postgis', 'pgvector', 'timescaledb', 'postgresql'])

/** PostgreSQL 类镜像统一的数据目录（见上面的实测矩阵）。 */
export const POSTGRES_DATA_PATH = '/var/lib/postgresql'

/**
 * 从完整镜像引用里抠出 tag 段（不是 digest 段）。
 *
 * 保留这个工具是因为别处还要读 tag（比如判断 `-alpine`）；挂载点已经不再依赖它，
 * 所以 digest 形态的引用（`postgres:18-bookworm@sha256:…`）不会再被误判。
 */
export function imageTagOf(raw) {
  const text = String(raw ?? '').trim()
  const body = text.includes('@') ? text.slice(0, text.indexOf('@')) : text
  const slash = body.lastIndexOf('/')
  const colon = body.lastIndexOf(':')
  return colon > slash ? body.slice(colon + 1) : ''
}

/** `18-alpine` / `18.7` / `pg18` / `16-3.4` → 主版本号；认不出返回 null。 */
export function postgresMajor(tag) {
  const text = String(tag ?? '').trim()
  const match = /^(?:pg)?(\d+)/i.exec(text)
  return match === null ? null : Number(match[1])
}

/** PostgreSQL 类镜像的数据目录。所有大版本同一个值 —— 理由见上面那段实测记录。 */
export function postgresDataPath(_tag) {
  return POSTGRES_DATA_PATH
}

/** 已知镜像的启动提示：没有它，容器起来三秒就退，日志里只有一行 usage。 */
const BOOT_HINTS = {
  postgres: { env: ['POSTGRES_PASSWORD=postgres'], dataPath: POSTGRES_DATA_PATH, args: [] },
  postgis: { env: ['POSTGRES_PASSWORD=postgres'], dataPath: POSTGRES_DATA_PATH, args: [] },
  pgvector: { env: ['POSTGRES_PASSWORD=postgres'], dataPath: POSTGRES_DATA_PATH, args: [] },
  timescaledb: { env: ['POSTGRES_PASSWORD=postgres'], dataPath: POSTGRES_DATA_PATH, args: [] },
  mysql: { env: ['MYSQL_ROOT_PASSWORD=mysql'], dataPath: '/var/lib/mysql', args: [] },
  mariadb: { env: ['MARIADB_ROOT_PASSWORD=mariadb'], dataPath: '/var/lib/mysql', args: [] },
  mongo: { env: [], dataPath: '/data/db', args: [] },
  redis: { env: [], dataPath: '/data', args: ['--appendonly', 'yes'] },
  minio: { env: ['MINIO_ROOT_USER=minio', 'MINIO_ROOT_PASSWORD=minio123'], dataPath: '/data', args: ['server', '/data', '--console-address', ':9001'] },
  /**
   * valkey 与 redis 同源（VALKEY 是 Redis 的 Linux 基金会分支），数据目录、启动参数完全一致。
   * 审计实测：`valkey/valkey:8` 被 `isDatabaseImage()` 认成数据库，但 BOOT_HINTS 里
   * 没有 valkey → 没有 dataPath → 容器重启数据全丢（13 个模板 / 11 个镜像）。
   */
  valkey: { env: [], dataPath: '/data', args: ['--appendonly', 'yes'] },
  /** Kvrocks 的数据目录是 /var/lib/kvrocks，别用 redis 的 /data。 */
  kvrocks: { env: [], dataPath: '/var/lib/kvrocks', args: [] },
  /** `postgresql` 是另一种常见写法（`pan93412/postgresql-ssl`、`bitnami-postgresql`）。 */
  postgresql: { env: ['POSTGRES_PASSWORD=postgres'], dataPath: POSTGRES_DATA_PATH, args: [] },
  // Stack 的 /entrypoint.sh 是 CMD。追加命令行参数会覆盖它，必须通过 REDIS_ARGS 传参。
  'redis-stack': { env: ['REDIS_ARGS=--appendonly yes'], dataPath: '/data', args: [] },
  'redis-stack-server': { env: ['REDIS_ARGS=--appendonly yes'], dataPath: '/data', args: [] },
  clickhouse: { env: [], dataPath: '/var/lib/clickhouse', args: [] },
  n8n: { env: ['N8N_SECURE_COOKIE=false'], dataPath: '/home/node/.n8n', args: [] },
  wordpress: { env: [], dataPath: '/var/www/html', args: [] },
  'uptime-kuma': { env: [], dataPath: '/app/data', args: [] },
  vaultwarden: { env: ['SIGNUPS_ALLOWED=true'], dataPath: '/data', args: [] },
}

/**
 * 家族兜底：BOOT_HINTS 里没有这个 leaf，但 `engineOf()` 说它属于某个数据库家族。
 *
 * 为什么需要它：BOOT_HINTS 是**枚举表**，目录里每出现一个新的 postgres 变体
 * （`pgvector`、`nuq-postgres`、`postgres-vector-postgis`、`supabase-postgres`…）
 * 都要回来加一行，漏了就没有数据目录、没有启动参数。而家族只有五个，
 * 用 `engineOf()` 兜底之后，任何新变体都自动拿到正确配置。
 *
 * 各家族的默认值就是官方镜像的约定：
 *   postgres  → POSTGRES_PASSWORD + /var/lib/postgresql
 *   mysql     → root 口令 + /var/lib/mysql
 *   mongo     → /data/db
 *   redis     → /data + appendonly
 *   clickhouse→ /var/lib/clickhouse
 * @param {string} image
 */
function familyHint(image) {
  switch (engineOf(image)) {
    case 'postgres':
      return { env: ['POSTGRES_PASSWORD=postgres'], dataPath: POSTGRES_DATA_PATH, args: [] }
    case 'mysql':
      return { env: ['MYSQL_ROOT_PASSWORD=mysql'], dataPath: '/var/lib/mysql', args: [] }
    case 'mongo':
      return { env: [], dataPath: '/data/db', args: [] }
    case 'redis':
      return { env: [], dataPath: '/data', args: ['--appendonly', 'yes'] }
    case 'clickhouse':
      return { env: [], dataPath: '/var/lib/clickhouse', args: [] }
    default:
      return null
  }
}

/** 从镜像名里认出它是什么，用来挑启动提示与默认端口。 */
export function imageKind(image) {
  if (normalizeImage(image) === null) return null
  /**
   * leaf 归一化与 `engineOf()` 同源（`imageLeaf` 会先剥 digest）。
   * 原来是「整名 → 首 token」两级回退，所以 `bitnami-postgresql` 只能退到
   * `bitnami`，落不到 postgres；现在退到**所有 token**，覆盖更全。
   */
  const leaf = imageLeaf(image)
  const name = BOOT_HINTS[leaf] !== undefined
    ? leaf
    : leaf.split(/[-_.]/).find((token) => BOOT_HINTS[token] !== undefined)
  /**
   * BOOT_HINTS 没有这个 leaf 时，交给 `familyHint()` 按家族兜底 ——
   * 而不是直接返回 null。目录里每出现一个新的 postgres/redis 变体
   * （`zawa-pg`、`pgvecto-rs`、`dragonfly`…）都不该再回来加一行表。
   */
  const hint = BOOT_HINTS[name ?? leaf] ?? familyHint(image)
  if (hint === null || hint === undefined) return null
  const resolvedName = name ?? leaf;
  /**
   * PostgreSQL 的 dataPath 现在就是一个常量（`POSTGRES_DATA_PATH`），
   * 不再按 tag 里的大版本分支 —— 父目���对所有版本都对，理由见那个常量的注释。
   */
  const dataPath = POSTGRES_LEAVES.has(resolvedName) ? postgresDataPath(imageTagOf(image)) : hint.dataPath
  return { leaf: resolvedName, ...hint, dataPath }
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
export function dockerRunCommand(input, recover = false) {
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
  // 部署脚本要先读取一次性任务退出码，再清理成功的容器。手动命令仍用 --rm。
  const restartArg = input.oneShot === true ? (recover ? '  --restart no' : '  --rm') : '  --restart unless-stopped'
  const parts = [`docker run -d --name ${name}`, restartArg]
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
  for (const key of input.gatewayKeys ?? []) parts.push(`  -e ${key}="$_market_key"`)
  const deferred = new Set(Array.isArray(input.deferredEnv) ? input.deferredEnv : [])
  for (const [key, value] of Object.entries(env)) {
    if (deferred.has(key)) {
      /**
       * 运行时才有的变量必须用 `${KEY:-}`，不能写 `$KEY`。
       *
       * stage 的 shell 带 `set -u`（我们自己写的），而域名变量只有在
       * `CNB_VSCODE_PROXY_URI` 存在时才会被 export。一旦那个前缀读不到，
       * `-e DOMAIN="$DOMAIN"` 就是「引用未绑定变量」—— 整条 `docker run` 直接中止，
       * 容器根本不会创建。
       *
       * 实测（本环境 2026-12，sub2api / gcli2api 两个模板都复现）：
       *   sh: 行 61: PUBLIC_DOMAIN: 未绑定的变量
       *   MARKET_FAIL=Sub2API=weishaw/sub2api:0.1.110
       * 而镜像其实已经拉下来了 —— 失败原因和镜像毫无关系。这正是「部署后
       * 拿不到对外地址」的另一条路径：不是地址没采到，是容器没起来。
       *
       * `${KEY:-}` 让未绑定时展开成空串：容器照常起来，只是应用拿不到域名，
       * 用户在站点上仍然能打开（应用会退回相对路径）。
       */
      parts.push(`  -e ${key}="\${${key}:-}"`)
      continue
    }
    // 值里可能有空格或引号，单引号最省事；单引号本身用 '\'' 转义。
    parts.push(`  -e ${key}='${String(value).replace(/'/g, `'\\''`)}'`)
  }
  /**
   * 端口映射：**只有主服务发布到宿主**，而且宿��端口可能与容器端口不同。
   *
   * 两个独立的问题，都在这里解决：
   *
   * 1. 原来侧车（数据库、worker、admin、bot…）也做 `-p 127.0.0.1:PORT:PORT`。
   *    它们其实只需要在同一 docker 网络里被主应用访问，用容器名就够了，
   *    根本不需要占宿主端口。更要命的是模板里常有多个服务**声明同一个端口**
   *    （实测 33 个模板：Plane 的 web/admin/space/live 全是 3000，WorkAdventure
   *    的 workadventure/back/uploader/icon 全是 8080）。第一个起来后，其余
   *    全部 `Bind for 0.0.0.0:3000 failed: port is already allocated` —— 容器
   *    创建失败，端口上永远没人。
   *
   * 2. 主服务如果声明的端口已经被**前一个部署**占着（同一个环境里重复部署），
   *    也会失败。所以宿主端口由调用方给（`hostPort`），冲突时换一个，
   *    容器内端口保持不变 —— 应用不需要知道外面映射到了哪儿。
   *
   * `input.publish === false` 表示这个服务不发布到宿主（侧车一律如此）。
   */
  const publish = input.publish !== false
  const hostPort = Number(input.hostPort ?? 0) > 0 ? Number(input.hostPort) : null
  /**
   * 协议必须显式写，并且要去重。
   *
   * 原实现忽略了 `port.kind === 'UDP'`。实测 `1NIQIX`（Syncthing）声明了
   * 22000/tcp 与 22000/udp 两条，生成出来是两行**完全相同**的
   * `-p 0.0.0.0:22000:22000` —— docker 以 `port is already allocated` 拒绝，
   * **整个容器起不来**（不是只丢 UDP）。3 个模板中招。
   *
   * 显式写 `/tcp` `/udp` 之后两种协议才能共存；同一种协议重复声明则只映射一次。
   */
  const seen = new Set()
  for (const port of input.ports ?? []) {
    if (!publish) continue
    const proto = String(port.kind ?? '').toUpperCase() === 'UDP' ? 'udp' : 'tcp'
    const key = `${port.port}/${proto}`
    if (seen.has(key)) continue
    seen.add(key)
    const onHost = hostPort ?? port.port
    parts.push(`  -p 0.0.0.0:${onHost}:${port.port}/${proto}`)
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
  const run = parts.join(' \\\n')
  // 回退只允许移除插件自动追加的选项，绝不改写镜像自带的启动命令。
  const optional = args.length && args[0].startsWith('--') ? args.length : 0
  lines.push(recover ? `market_run ${name} ${optional} ${run} || exit $?` : run)
  if (recover && input.oneShot) return lines.join('\n')
  /**
   * 等容器真的进入 running，而不是 `docker run -d` 一返回就当成功。
   *
   * 实测（Multica / Plane，同一台 runner 并发拉多个镜像时）：
   *   frontend  multica-web      Created      ← docker run 已返回，但还没起
   *   backend   multica-backend  Restarting
   * 单独跑同一个镜像时它是 running + HTTP 200，说明镜像本身没问题；差别在于
   * 一个 stage 里连续拉起 4~12 个容器时，docker 完成 run 的时刻早于容器真正
   * 进入 running。于是后面紧跟的 wait_port 探不到，报 PENDING。
   *
   * 这里最多等 30 秒确认状态收敛到 running/restarting/exited；仍是 created
   * 才记一条 WARN —— 不改变失败判定，只让「已启动」这件事可观测。
   */
  lines.push(`_i=0`)
  lines.push(`while [ "$_i" -lt 30 ]; do`)
  lines.push(`  _st=$(docker inspect -f '{{.State.Status}}' ${name} 2>/dev/null || echo missing)`)
  lines.push(`  case "$_st" in running|restarting|exited) break;; esac`)
  lines.push(`  _i=$((_i + 1)); sleep 1`)
  lines.push(`done`)
  lines.push(`if [ "\${_st:-missing}" = "created" ]; then echo "MARKET_WARN=${name} stayed in created state"; fi`)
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
  /**
   * 侧车识别改调 `engineOf()`（文件顶部的唯一家族判定）。
   *
   * 原来这四行是 `/^(postgres|postgis)/i` 这种**锚定完整 image 串**的正则，
   * 于是任何带命名空间前缀的镜像都漏判 —— 审计实测 35 个模板 / 38 个服务条目，
   * 其中 22 个模板的主应用**拿不到任何 DSN 变量**，启动即退出，端口无人监听。
   * 漏判清单里有 `pgvector/pgvector:pg17`（10 次）、`supabase/postgres`、
   * `ghcr.io/.../nuq-postgres@sha256:...`、`bitnami-postgresql` …
   *
   * `engineOf()` 用 leaf 的 token 判定并先剥 digest，上面这些全部命中。
   */
  /** MinIO 的 root 账号（BOOT_HINTS 里定义���默认值），供 S3 变量复用。 */
  const minioEnv = (BOOT_HINTS.minio?.env ?? ['MINIO_ROOT_USER=minio', 'MINIO_ROOT_PASSWORD=minio123'])
    .map((entry) => entry.slice(entry.indexOf('=') + 1))
  const pick = (family) => sidecars.find((service) => engineOf(service.i) === family)
  const db = pick('postgres')
  const maria = pick('mysql')
  const mongo = pick('mongo')
  const redis = pick('redis')
  const clickhouse = pick('clickhouse')

  /**
   * **每一个**数据库侧车都要有凭据，不能只给每个家族的第一个。
   *
   * 实测反例：Postiz 有两个 postgres（主库 + temporal 工作流库）、Astron Agent 有
   * 两个 mysql（业务 + casdoor 认证库）、FastGPT 有 aiproxy-pg。原来只给
   * `pick('postgres')` 选中的那一个设置口令，第二个库起来时是**空口令**，
   * 主应用拿着连接串去连必然 `Access denied` —— 用户只能自己去 .cnb.yml 补，
   * 而「数据库配置不该让用户做」正是这次要解决的问题。
   */
  const allDbSidecars = sidecars.filter((service) => isDatabaseImage(service.i))
  for (const service of allDbSidecars) {
    const kind = engineOf(service.i)
    if (kind === 'postgres') {
      sidecarEnv[service.n] = { POSTGRES_USER: 'app', POSTGRES_PASSWORD: dbPass, POSTGRES_DB: 'app' }
    } else if (kind === 'clickhouse') {
      // 官方镜像认这两个：口令 + 是否允许空口令登录。
      sidecarEnv[service.n] = { CLICKHOUSE_PASSWORD: dbPass, CLICKHOUSE_USER: 'default', CLICKHOUSE_DEFAULT_ACCESS_MANAGEMENT: '1' }
    } else if (kind === 'mysql') {
      /**
       * 变量名必须跟着**镜像**走，不是跟着「都是 MySQL 协议」走。
       *
       * `mysql:8` 只认 `MYSQL_*`；`mariadb:*` 只认 `MARIADB_*`。原来这里一律给
       * `MARIADB_*`，于是 `mysql:8.0.33` 起来时那几个变量全是它不认识的：
       *
       *   MySQL: Up（默认 root 口令是空的，照样起得来）
       *   New-API: Restarting —— `Error 1045 (28000): Access denied for user 'app'@…`
       *
       * 用户 `app` 和库 `app` **根本没被创建**（`show databases` 里只有
       * information_schema/mysql/performance_schema/sys）。主应用于是连不上库、
       * 端口 3000 永远没人监听 —— 用户看到的就是
       * `dial tcp 172.17.0.57:3000: connect: connection refused`。
       *
       * 所以按 leaf 名分派：mariadb 走 MARIADB_*，其余（mysql、mysql-server、
       * percona 等）走 MYSQL_*。
       */
      const image = String(service.i ?? '').toLowerCase()
      const isMaria = /mariadb/.test(image.split('/').pop() ?? '')
      sidecarEnv[service.n] = isMaria
        ? { MARIADB_ROOT_PASSWORD: dbPass, MARIADB_DATABASE: 'app', MARIADB_USER: 'app', MARIADB_PASSWORD: dbPass }
        : { MYSQL_ROOT_PASSWORD: dbPass, MYSQL_DATABASE: 'app', MYSQL_USER: 'app', MYSQL_PASSWORD: dbPass }
    }
  }

  /**
   * 主应用的变量按**主应用自己的习惯**命名，不是统一一套：
   * WordPress 只认 `WORDPRESS_DB_*`，n8n 认 `DB_POSTGRESDB_*`，其余多数认
   * `DATABASE_URL`。给错名字不会报错 —— 应用会退回内置 SQLite，而用户以为
   * 「部署成功了但数据不见了」。
   */
  const primaryKind = primaryImage.toLowerCase()
  /**
   * 选哪个库要**看应用认什么**，不能一律优先 Postgres。
   *
   * 实测反例 `websitecollection`：模板里同时有 `mysql-wordpress`（MySQL）和
   * `postgresql`（给 logto/umami 用）。原来 `db = postgres` 永远优先，于是
   * WordPress ���到 `DATABASE_URL=postgres://…` —— 它根本连不上。用户只能自己去改。
   *
   * 这里按应用族决定首选引擎：PHP 系（WordPress/Nextcloud/…）只认 MySQL，
   * 其余优�� Postgres、没有则退回 MySQL。
   */
  const prefersMysql = /wordpress|phpbb|mediawiki|owncloud|nextcloud|moodle|drupal|joomla|ghost|matomo|prestashop|magento/i.test(primaryKind)
  const effectiveDb = prefersMysql ? (maria ?? db) : (db ?? maria)
  const dbHost = effectiveDb?.n ?? ''
  const dbKind = effectiveDb === undefined || effectiveDb === null
    ? ''
    : (engineOf(effectiveDb.i) === 'postgres' ? 'postgres' : 'mysql')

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

  /**
   * Mongo 侧车：**不论有没有 Postgres 都要接**。
   *
   * 原来的条件是 `&& primaryEnv.DATABASE_URL === undefined`，于是当模板里同时有
   * Postgres 与 Mongo 时（LibreChat、assismeta、FastGPT 这类），`DATABASE_URL`
   * 已经指向 Postgres，Mongo 的连接串就被整个跳过 —— 应用启动时找不到
   * `MONGO_URL`，直接退出或退回本地内存库，用户看到的就是「数据库没配好」。
   *
   * 两个库本来就是并存关系，各给各的变量：
   *   DATABASE_URL = postgres://…（关系库）
   *   MONGO_URL    = mongodb://…（文档库）
   * 应用要哪个用哪个，互不覆盖。
   */
  if (mongo !== undefined) {
    sidecarEnv[mongo.n] = {}
    primaryEnv.MONGO_URL = `mongodb://${mongo.n}:27017/app`
    /**
     * 有一部分应用只认 `MONGODB_URI` / `MONGO_URI`（官方驱动与多数 Node 项目）。
     * 三个名字一起给，省得用户去 .cnb.yml 里补 —— 这正是「数据库配置不该让用户做」。
     */
    primaryEnv.MONGODB_URI = primaryEnv.MONGO_URL
    primaryEnv.MONGO_URI = primaryEnv.MONGO_URL
    primaryEnv.MONGO_HOST = mongo.n
    primaryEnv.MONGO_PORT = '27017'
  }
  /**
   * 多实例别名：第 2、3 个同类库也要有一条能被应用读到的连接串。
   *
   * 第一个实例保持标准变量名（`DATABASE_URL` / `REDIS_URL`），后续的按容器名
   * 生成大写变量（`TEMPORAL_POSTGRES_URL`、`REDIS_QUEUE_URL`…）—— 应用里
   * 通常就是拿服务名当变量前缀的（Zeabur 的惯例也是 `${SERVICE}_URL`）。
   * 这样 Postiz 的 temporal 库、ERPNext 的 redis-queue、FastGPT 的 aiproxy-pg
   * 都能直接拿到自己的连接串，用户不用手写任何一条。
   */
  const aliasKey = (name, suffix) =>
    `${String(name).toUpperCase().replace(/[^A-Z0-9]+/g, '_').replace(/^_+|_+$/g, '')}_${suffix}`
  for (const service of allDbSidecars) {
    const kind = engineOf(service.i)
    if (service === db || service === maria || service === mongo || service === redis || service === clickhouse) continue
    if (kind === 'postgres') {
      const url = `postgres://app:${encodeURIComponent(dbPass)}@${service.n}:5432/app`
      primaryEnv[aliasKey(service.n, 'URL')] = url
      primaryEnv[aliasKey(service.n, 'DSN')] = url
    } else if (kind === 'mysql') {
      primaryEnv[aliasKey(service.n, 'URL')] = `mysql://app:${encodeURIComponent(dbPass)}@${service.n}:3306/app`
      primaryEnv[aliasKey(service.n, 'DSN')] = `app:${encodeURIComponent(dbPass)}@tcp(${service.n}:3306)/app`
    } else if (kind === 'mongo') {
      primaryEnv[aliasKey(service.n, 'URL')] = `mongodb://${service.n}:27017/app`
    } else if (kind === 'redis') {
      primaryEnv[aliasKey(service.n, 'URL')] = `redis://${service.n}:6379`
    } else if (kind === 'clickhouse') {
      primaryEnv[aliasKey(service.n, 'URL')] = `http://default:${encodeURIComponent(dbPass)}@${service.n}:8123`
    }
  }
  /**
   * Redis 家族侧车的端口**不是固定的 6379**：
   *   · redis / valkey / keydb / dragonfly → 6379
   *   · kvrocks                            → 6666
   * 写死 6379 会让应用连不上 Kvrocks —— LunaTV 的 cookie 会话就存在那里，
   * 连不上时表现为「登录接口 ok 但进不去后台」。
   */
  const redisPort = redis === undefined ? 6379 : (imageLeaf(redis.i) === 'kvrocks' ? 6666 : 6379)
  if (redis !== undefined) {
    primaryEnv.REDIS_URL = `redis://${redis.n}:${redisPort}`
    /**
     * 有些应用（Langfuse 这一代）不读 `REDIS_URL`，而是分别读 HOST/PORT。
     * 实测 langfuse-worker：`Failed to initialize redis connection` → `MonitorQueue is unavailable`。
     * 给一份拆开的变量，两种写法都覆盖。
     */
    primaryEnv.REDIS_HOST = redis.n
    primaryEnv.REDIS_PORT = String(redisPort)
    primaryEnv.REDIS_CONNECTION_STRING = `redis://${redis.n}:${redisPort}`
  }
  /**
   * ClickHouse 侧车。
   *
   * 原来 `wiringFor()` **完全���有 clickhouse 分支** —— 7 个模板（Langfuse、Plausible、
   * TensorZero、OpenReplay、OpenPanel、umami…）的 CH 侧车起了，但主应用拿不到任何
   * 连接信息，于是启动时连不上分析库、进程退出、端口无人监听。
   *
   * 变量名按各家惯例都给一份：`CLICKHOUSE_URL` 是通用写法，
   * `CLICKHOUSE_HOST/PORT/USER/PASSWORD` 是 Langfuse / Plausible 这类应用的写法。
   */
  /**
   * LunaTV / MoonTV 家族的**存储模式**必须显式指定��否则密码校验被跳过。
   *
   * 读镜像源码（/app/.next/server/app/api/login/route.js）得到：
   *
   *   const f = process.env.NEXT_PUBLIC_STORAGE_TYPE || "localstorage"
   *   if ("localstorage" === f) {
   *     const t = process.env.PASSWORD
   *     if (!t) return NextResponse.json({ ok: true })   // 直接放行，无 token
   *   }
   *
   * 默认值就是 `localstorage` —— 在这种模式下，服务端**不做密码校验**，
   * 请求返回 `{"ok":true}` 却没有 token，前端于是停在未登录状态。
   * 这与「密码填没填对」无关，是模式选错了。
   *
   * 实测四种组合（每次都真起容器）：
   *   默认 localstorage + 有密码      → {"ok":true} 无 token，进不去
   *   kvrocks + 只给密码              → {"error":"用户名不能为空"} 400
   *   kvrocks + 用户名+密码           → {"ok":true} 有 token  ✅
   *   kvrocks + 用户名+错密码         → {"error":"用户名或密码错误"} 401 ✅ 正确拒绝
   *
   * 所以：模板里既然带了 Kvrocks 侧车，就必须把它设成存储后端。
   */
  {
    const leaf = imageLeaf(primaryImage)
    const kvrocks = sidecars.find((service) => /^kvrocks$/.test(imageLeaf(service.i)))
    if (kvrocks !== undefined && /^(lunatv|moontvplus|moontv|korevtv|kodaktv)$/.test(leaf)) {
      primaryEnv.NEXT_PUBLIC_STORAGE_TYPE = 'kvrocks'
      primaryEnv.KVROCKS_URL = `redis://${kvrocks.n}:6666`
      // 有的版本认这两个名字
      primaryEnv.KVROCKS_HOST = kvrocks.n
      primaryEnv.KVROCKS_PORT = '6666'
    }
  }

  /**
   * 对象存储（MinIO）侧车 → S3 变量。
   *
   * 38 个模板带 MinIO（Plane、Dify、FastGPT、OpenReplay、Langfuse…），而应用侧的
   * S3 凭据与 endpoint 从来没人注入 —— 它们各自用 `S3_*`、`AWS_*`、
   * `LANGFUSE_S3_*` 等不同前缀，全都指向「本地没有对象存储」的默认值。
   *
   * 实测 langfuse-web 的报错很典型：Zod 直接拒绝启动，
   *   `path: ["LANGFUSE_S3_EVENT_UPLOAD_BUCKET"] expected: "string", received: undefined`
   *
   * 这里给一份**通用 S3 变量**（`S3_ENDPOINT`/`S3_ACCESS_KEY_ID`… 与 AWS 兼容的
   * `AWS_*` 两套），覆盖绝大多数 S3 SDK；具名前缀（`LANGFUSE_S3_`）留给镜像 recipe
   * 处理 —— 那属于应用特化，不该在这里硬编码。
   *
   * 凭据用 MinIO 侧车自己的 root 账号，保证两边一致。
   */
  const minio = sidecars.find((service) => imageLeaf(service.i) === 'minio')
  if (minio !== undefined) {
    const minioUser = (minioEnv[0] ?? 'minio')
    const minioPass = (minioEnv[1] ?? 'minio123')
    const endpoint = `http://${minio.n}:9000`
    primaryEnv.S3_ENDPOINT = endpoint
    primaryEnv.S3_ACCESS_KEY_ID = minioUser
    primaryEnv.S3_SECRET_ACCESS_KEY = minioPass
    primaryEnv.S3_REGION = 'us-east-1'
    primaryEnv.S3_FORCE_PATH_STYLE = 'true'
    primaryEnv.S3_BUCKET = 'app'
    // AWS SDK 兼容名（很多应用直接用这两套）
    primaryEnv.AWS_ENDPOINT_URL = endpoint
    primaryEnv.AWS_ACCESS_KEY_ID = minioUser
    primaryEnv.AWS_SECRET_ACCESS_KEY = minioPass
    primaryEnv.AWS_REGION = 'us-east-1'
    /**
     * 具名前缀：通用的 `S3_*` 覆盖不了所有应用。
     *
     * Langfuse 的 Zod schema 在模块加载期就要求 `LANGFUSE_S3_EVENT_UPLOAD_BUCKET`
     * 是字符串（实测报 `received: undefined` 直接拒绝启动），它**不读** `S3_BUCKET`。
     * 这类「只认自己前缀」的应用按镜像 leaf 补一份即可，不必改通用逻辑。
     */
    const appLeaf = imageLeaf(primaryImage)
    if (/^langfuse/.test(appLeaf)) {
      const prefix = ['LANGFUSE_S3_EVENT_UPLOAD', 'LANGFUSE_S3_MEDIA_UPLOAD', 'LANGFUSE_S3_BATCH_EXPORT']
      for (const key of prefix) {
        primaryEnv[`${key}_BUCKET`] = 'langfuse'
        primaryEnv[`${key}_ENDPOINT`] = endpoint
        primaryEnv[`${key}_ACCESS_KEY_ID`] = minioUser
        primaryEnv[`${key}_SECRET_ACCESS_KEY`] = minioPass
        primaryEnv[`${key}_REGION`] = 'us-east-1'
        primaryEnv[`${key}_FORCE_PATH_STYLE`] = 'true'
      }
    }
    // Dify / FastGPT / Plane 用的是另一套常见写法
    if (/^(dify|web)$/.test(appLeaf) || /dify/i.test(String(primaryImage))) {
      primaryEnv.S3_API_ENDPOINT = endpoint
      primaryEnv.S3_BUCKET_NAME = 'app'
    }
  }

  if (clickhouse !== undefined) {
    primaryEnv.CLICKHOUSE_URL = `http://${clickhouse.n}:8123`
    primaryEnv.CLICKHOUSE_HOST = clickhouse.n
    primaryEnv.CLICKHOUSE_PORT = '8123'
    /**
     * 口令不能是空串。
     *
     * 实测 langfuse-web：`CLICKHOUSE_PASSWORD` 为空时它报
     *   `Error: CLICKHOUSE_PASSWORD is not set.` 然后退出。
     * 而 `clickhouse/clickhouse-server` 默认允许无口令登录 —— 两边的预期相反。
     * 所以这里统一给一个部署级随机口令，并同时写进 ClickHouse 侧车的环境
     * （`CLICKHOUSE_PASSWORD`），两边才对得上。
     */
    primaryEnv.CLICKHOUSE_USER = 'default'
    primaryEnv.CLICKHOUSE_PASSWORD = dbPass
    // 部分应用（Plausible）用这套名字
    primaryEnv.CLICKHOUSE_DATABASE_URL = `http://default@${clickhouse.n}:8123/`
    /**
     * Langfuse 家族用的是**原生 TCP 协议**做 migration，另外还要 HTTP 与 TCP 两套地址：
     *   `CLICKHOUSE_MIGRATION_URL=clickhouse://default:@clickhouse:9000`
     *   `CLICKHOUSE_CLUSTER_ENABLED=false`
     * 实测（stage 日志）：只给 `CLICKHOUSE_URL` 时 langfuse-web 直接报
     *   `Error: CLICKHOUSE_MIGRATION_URL is not configured.` 然后退出。
     */
    primaryEnv.CLICKHOUSE_MIGRATION_URL = `clickhouse://default:${encodeURIComponent(dbPass)}@${clickhouse.n}:9000`
    primaryEnv.CLICKHOUSE_CLUSTER_ENABLED = 'false'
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
  /**
   * 有镜像的服务才进 plan。
   *
   * 但 **`k=GIT` 且 `i` 为空** 的服务（实测 59 个，遍布 30+ 模板：new-api-leinao、
   * Timeful、AI 造局術 Builder…）不能就这么**静悄悄丢掉** —— 它们才是真正的
   * 应用容��，只是目录里没给镜像也没给 build 信息。丢掉之后主服务会落到
   * 后面的 postgres/redis 上，用户部署完看到的是 5432 端口。
   *
   * 所以这里统计一下，交给调用方在面板上明确说「这个模板的应用容器没有镜像，
   * 无法部署」—— 比起一个数据库冒充应用诚实得多。
   */
  const allServices = Array.isArray(template.s) ? template.s : []
  /**
   * 「有服务定义、但没有镜像」的那些 —— 不只看 `k=GIT`。
   *
   * 实测空镜像有两种来源：`GIT`（59 个，源码构建）与 `PREBUILT_V2`（6 个，
   * 上游只登记了端口没登记镜像）。后者同样意味着「这个容器没法起」——
   * 例如 `short-link-tracker` 的 8080 服务，正是用户要打开的那个应用。
   * 只认 GIT 会让这类模板绕过判定，部署完只剩 postgres+redis。
   */
  /**
   * 没有镜像的服务：能补就补，补不了才算「缺」。
   *
   * 上游把应用容器写成 `{ n: "Halo", k: "GIT", i: "", p: [{ p: 8080 }] }` ——
   * 名字和端口都对，只有镜像空着。这类应用基本都有官方镜像，所以先查
   * `KNOWN_SERVICE_IMAGES`（每一条都在真实 runner 上 `docker pull` 验过）；
   * 查到就用它，查不到才进入 missingImages、由 deploymentVerdict() 拒绝。
   *
   * 补的时候只补镜像，端口沿用模板自己声明的 `p` —— 那是作者写对过的信息。
   */
  /**
   * 两级修正：先补缺失的镜像，再修写错的 tag。
   *
   * tag 修正（`lib/image-tags.js`）针对「镜像还在、只是 tag 前缀写反」的情况：
   *   `blackcandy:v3.1.0` → `blackcandy:3.1.0`（仓库里只有不带 v 的）
   * 这类修对就能用，删掉可惜。依据是对每个 404 读一次 `tags/list` 实测命中的。
   */
  const filled = allServices.map((service) => {
    const image = String(service?.i ?? '')
    if (image !== '') return service
    const guess = knownImageFor(service?.n)
    if (guess === null) return service
    return { ...service, i: guess, imageFilledFrom: guess }
  }).map((service) => {
    const fixed = imageTagFixFor(template?.c)
    if (fixed === null || service.imageFilledFrom !== undefined || imageLeaf(fixed) !== imageLeaf(service.i)) return service
    return { ...service, i: fixed, imageTagFixedFrom: service.i }
  })
  const buildOnly = filled.filter((service) => String(service?.i ?? '') === '')
  const services = filled.filter((service) => typeof service.i === 'string' && service.i !== '')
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
  /**
   * 基础设施镜像：**不能当主应用**的那些。
   *
   * 原来的表是精确整名匹配，而且 leaf 提取不剥 digest，于是
   *   `redis/redis-stack-server`（leaf=redis-stack-server）、
   *   `supabase/postgres-meta`（leaf=postgres-meta）、
   *   `clickhouse/clickhouse-server`（leaf=clickhouse-server）
   * 全都不在表里 → 被当成应用候选 → 选中数据库当主应用 → 预览端口指向 5432/6379。
   * 审计实测 13 个模板中招（new-api-leinao、NineAI、Supabase×2、AigoTools…）。
   *
   * 现在分两层：家族判定交给 `engineOf()`（唯一入口），剩下的纯基础设施
   * （nginx/python/node/etcd…）用 token 匹配，两种做法都不再依赖精确整名。
   */
  const INFRA_TOKEN = /^(etcd|nginx|traefik|caddy|kong|envoy|minio|python|node|alpine|bash|busybox|ubuntu|debian|golang|openjdk|php|ruby|rust|java|dotnet|scratch|postgres-meta|wiremock|mailhog)$/i
  const isDataService = (service) => {
    if (engineOf(service?.i) !== '') return true
    const tokens = imageLeaf(service?.i).split(/[-_.]/)
    return tokens.some((token) => INFRA_TOKEN.test(token))
  }
  /**
   * 一次性任务：跑完即退，既不该当主应用，也不该 `--restart`。
   * 目录里没有 `command` 字段（实测 2517 个服务只有 n/k/i/p 四个键），
   * 所以只能靠服务名与镜像名识别。
   */
  /**
   * 一次性任务的名字特征。
   *
   * 边界要认**任意非字母数字**，不能只认 `-` / `_` —— 上游的写法是
   * `XXL-JOB Admin (Migrate)`、`ChatGPT Plus API (Migrate)`，`(Migrate)` 前面是
   * 空格加左括号，只认 `[-_]` 会漏掉，于是这两个「用 mysql 镜像跑 SQL」的容器
   * 被当成普通侧车，还带着 `--restart unless-stopped` 无限重启。
   */
  const ONESHOT_NAME =
    /**
     * `job` 不收：`XXL-JOB Admin` 是个正常应用（xxl-job-admin），被误判成一次性任务
     * 会变成 `--rm`、跑完即消失。真正的一次性任务用 migrate/init/seed 就能覆盖。
     */
    /(?:^|[^a-z0-9])(init|migrate|migrator|migration|migrations|seed|seeder|setup|bootstrap|prestart|pre-start|wait-for|waitfor|oneoff|one-shot)(?:[^a-z0-9]|$)/i
  const ONESHOT_IMAGE = /(migrate|migrator|init-job|db-init|wait-for-it|initdb)/i
  /**
   * 一次性任务判定，多一条「数据库镜像被当任务用」。
   *
   * 上游有些模板写成 `{ n: "XXL-JOB Admin (Migrate)", i: "mysql" }` —— 本意是
   * 「起一个 mysql 客户端跑段 SQL」，但目录里没有 `command`，于是容器只会打印
   * usage 然后退出。它既不是应用（不该当主服务），也不该被当成部署失败。
   * 归入一次性任务：`--rm`、不发布端口、不参与主服务挑选。
   */
  const isOneShot = (service) => ONESHOT_NAME.test(String(service?.n ?? ''))
    || ONESHOT_IMAGE.test(imageLeaf(service?.i))
    || (isDatabaseImage(service?.i) && ONESHOT_NAME.test(String(service?.n ?? '')))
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
  /**
   * 一次性任务在这里也要排除：`kan-migrate` 的镜像名里就含模板名 `kan`，
   * 会被 `matchesName` 命中并当成主应用 —— 而它跑完就退出，端口永远不监听。
   */
  const isInitLike = (service) =>
    /(^|[-_])(init|migrate|migrator|migration|migrations|seed|seeder|setup|bootstrap|prestart|wait-for|job)([-_]|$)/i.test(String(service?.n ?? "")) ||
    /(migrate|migrator|init-job|db-init|wait-for-it|initdb)/i.test(String(service?.i ?? "").split("/").pop().toLowerCase())
  /**
   * 反向代理优先：模板里如果同时有 `proxy`/`kong`/`caddy`/`nginx`/`gateway`/`traefik`
   * 这类**入口容器**，用户该打开的是它，不是后端某个前端。
   *
   * 实测 Plane：12 个服务里 `plane`（makeplane/plane-proxy:v1.3.1，8080）才是正确入口 ——
   * 它把 web/admin/space/live 按路径分发到同一域名下。选中 `web`（3000）打开的是
   * 一个只有前端静态资源的服务，admin/space 全部 404。Supabase 的 `kong`、
   * Langfuse 的 `web` 同理。
   *
   * 只在容器名叫这些、且**确实带端口**时才算 —— 不猜。
   */
  /**
   * 入口代理：**只有自带配置才配当入口**。
   *
   * `caddy:2-alpine`、`nginx`、`traefik` 这些裸镜像**没有配置**就什么都不会代理 ——
   * 实测 `Multica`：模板里 `gateway: caddy:2-alpine` 排在最后，把它选成主服务后
   * 它立刻退出（没有 Caddyfile），而真正的界面 `frontend`（3000）被降成侧车、
   * 连端口都没发布 —— 用户看到的仍然是 3000 上没人监听。
   *
   * 所以分成两类：
   *   · **自带默认路由的应用型代理** —— `kong`（Supabase 的 API 网关，有默认配置）、
   *     以及名字里明确是 `*-proxy` 的**项目自制**镜像（`plane-proxy`）；
   *   · **裸反向代理** —— `caddy`/`nginx`/`traefik`/`envoy`：不给配置就不选。
   *
   * 判据是镜像 leaf 的形态，不是服务名 —— 服务名叫什么都行。
   */
  /**
   * 入口代理白名单：**只有已经验证过「自带可用默认配置」的那些**。
   *
   * 逐一实测得出的结论（2026-12，本环境真实 docker run）：
   *
   *   `kong`（Supabase）        → 有默认 kong.yml，起得来，把 auth/rest/studio 都挂在 8000 下 ✓
   *   `plane-proxy`（Plane）    → **起不来**：`Error: adapting config using caddyfile:`
   *                               它需要挂载外部 Caddyfile；而同一套里的 `web`（3000）
   *                               自己就能返回 200 —— 选 `web` 才对 ✗
   *   `caddy` / `nginx` / …     → 裸镜像，没有配置什么都不代理 ✗
   *
   * 所以从「按名字猜代理」改成**显式白名单**：不在名单里的一律按普通应用对待。
   * 猜错的代价是主服务起不来；漏掉一个的代价只是打开的是内层服务，仍可用。
   */
  const KNOWN_GOOD_ENTRY = /^kong$/
  const isEntryProxy = (service) => KNOWN_GOOD_ENTRY.test(imageLeaf(service?.i))
  const entryProxy = services.find((service) => isEntryProxy(service)
    && (service.p ?? []).length > 0
    && !isOneShot(service)
    /**
     * 注意这里**不**排除 `isDataService`。
     *
     * `kong`/`traefik`/`caddy` 都属于「基础设施」，但在一套多服务编排里它们
     * 恰恰是**唯一正确的入口**：Supabase 的 `kong:2.8.1`（8000）把 auth/rest/
     * storage/studio 全挂在同一个域名下，选中 `meta`（postgres-meta，8080）
     * 打开的是一个管理 API，不是 Supabase Studio。
     *
     * 条件收紧为「带端口 + 不是一次性任务 + 模板里还有别的服务」——
     * 单独一个 kong 的模板本来也不会走这条分支（它是唯一服务时也是它的主服务）。
     */
    && services.length > 1)

  const named = services.filter((service) => matchesName(service) && !isDataService(service) && !isInitLike(service))
  const namedPrimary = named.find((service) => isFrontend(service) && hasHttp(service) && (service.p ?? []).length > 0)
    ?? named.find((service) => isFrontend(service) && (service.p ?? []).length > 0)
    ?? named.find((service) => hasHttp(service) && (service.p ?? []).length > 0)
    ?? named.find((service) => (service.p ?? []).length > 0)
    ?? named[0]

  /**
   * 「能当主应用」：不是数据库/基础设施，也不是一次性任务。
   *
   * 每一级候选都要过这一关。原来只有前三级过滤了 `isDataService`，最后两级
   * （`?? services.find(...)` 与 `?? services[0]`）是**裸兜底** —— 于是
   * 「所有服务都是基础设施」的模板会硬选第一个，而 Zeabur 目录里数据库
   * 常常写在最前面。审计实测 13 个模板因��把 postgres/redis/etcd 当成了主应用。
   */
  const isAppService = (service) => !isDataService(service) && !isOneShot(service)
  /**
   * 入口代理优先级最高：它就是为了「把多个服务收在一个域名下」而存在的。
   * 放在名字匹配之前 —— Plane 的 `web` 与模板名 `Plane` 有交集，
   * 名字匹配会先选中它，而正确入口是 `plane-proxy`。
   */
  // 有已核实的端口时，优先选实际声明了该入口的应用（如 Chibisafe 的前端）。
  const override = applyPortOverride(template.c, [])[0]
  const correctedEntry = override && services.find((service) => isAppService(service)
    && service.p?.some((port) => port.t === 'HTTP' && port.p === override))
  const appName = ({ '0X2ZY8': 'librechat', UU5HB2: 'librechat', '4ZDZET': 'LobeHub' })[template.c]
  const primary = (appName && services.find(s => s.n === appName)) ?? correctedEntry ?? entryProxy ?? namedPrimary
    ?? services.find((service) => isFrontend(service) && hasHttp(service) && isAppService(service))
    ?? services.find((service) => hasHttp(service) && isAppService(service))
    /**
     * 没有 HTTP 标记时，按网页端口的可能性挑。
     *
     * 这一支必须放在「第一个非数据服务」之前 —— 否则排在前面的 Backend 会赢，
     * 而用户想打开的是 Frontend。
     */
    ?? services
      .filter((service) => isAppService(service))
      .map((service) => ({ service, score: portScore(service) }))
      .filter((row) => row.score > 0)
      .sort((a, b) => b.score - a.score)[0]?.service
    /** 兜底也要优先「真的有端口」的那个：主应用没端口 = 预览地址注定 refused。 */
    ?? services.filter((service) => isAppService(service) && (service.p ?? []).length > 0)[0]
    ?? services.filter((service) => isAppService(service))[0]
    /** 纯数据库模板（主服务就是库）走这里，是合理的；previewPorts 会单独处理。 */
    ?? services[0]

  // 端口校正必须先于生成 docker run，详情、探测与域名注入复用同一组端口。
  const entryPorts = override
    ? [{ p: override, t: 'HTTP' }, ...(primary.p ?? []).filter((port) => port.t !== 'HTTP')]
    : primary.p ?? []
  const gateway = marketGateway(template)
  const sourceVariables = currentVariables(template)
  const variables = gateway ? sourceVariables.filter(v => !managedVariable(template, v.k)) : sourceVariables
  const provided = { ...options.env }
  const modelEnv = gateway && gatewayEnv(template)
  if (modelEnv) {
    const secrets = new Set(modelEnv.secrets)
    for (const key of Object.keys(provided)) {
      if (managedVariable(template, key) || secrets.has(key) || key === 'CNB_TOKEN') delete provided[key]
    }
  }
  if (variables !== template.v && imageLeaf(primary.i) === 'wg-easy') {
    delete provided.PASSWORD
    delete provided.PASSWORD_HASH
  }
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
   * 每个**应用容器**按它自己的镜像算一份连库信息。
   *
   * 原来整个模板只有一份 `wiringFor(primary.i, …)` —— 主服务是 logto 时，
   * 同模板里的 WordPress 侧车拿到的就是 logto 那套（`DATABASE_URL=postgres://…`），
   * 而 WordPress 只认 MySQL，启动后直接「数据库连接错误」。
   *
   * 这里按镜像逐个算：同一套侧车里，PHP 应用拿 MySQL、Node 应用拿 Postgres。
   * 纯函数、无 IO，代价可以忽略。
   */
  const wiringByImage = new Map()
  for (const service of services) {
    if (isDatabaseImage(service.i)) continue
    if (wiringByImage.has(service.i)) continue
    wiringByImage.set(service.i, wiringFor(service.i, sidecars, dbPassword))
  }
  /**
   * 管理员配置：模板声明的变量 + 镜像 recipe。
   *
   * 这里**只补非凭据类**的东西：域名在运行时注入，关闭公开注册这类开关默认
   * 打开。密码类变量一律不生成 —— 用户填了就用他的，留空就让镜像走自己的
   * 首启动流程，由用户在站点上设置（`admin.needsUserPassword` 会列出来）。
   */
  const admin = buildAdminProfile({ template: { ...template, v: variables }, primaryImage: primary.i, provided })
  /**
   * 需要运行时注入的域名变量名。
   *
   * `admin.injected` 里既有域名键，也有 `recipe:` 这种内部标记，这里只留变量名。
   */
  const domainKeys = admin.injected.filter((key) => !key.startsWith('recipe:'))
  const rows = services.map((service) => {
    const isPrimary = service === primary
    /**
     * 同一个服务里声明两次同一端口（Syncthing 的 22000 TCP + UDP 就是典型）
     * 要在**这里**去重，带着协议一起判重，不是简单按端口号 ——
     * 22000/tcp 与 22000/udp 是两条合法映射，而 22000/tcp 声明两次会让
     * `docker run` 报 `port is already allocated`，整个容器起不来。
     */
    const seenPorts = new Set()
    const ports = []
    const entries = isPrimary ? entryPorts : service.p ?? []
    for (const entry of entries) {
      const proto = String(entry.t ?? '').toUpperCase() === 'UDP' ? 'udp' : 'tcp'
      const key = `${entry.p}/${proto}`
      if (seenPorts.has(key)) continue
      seenPorts.add(key)
      ports.push({ port: entry.p, kind: entry.t, proto })
    }
    const kind = imageKind(service.i)
    const env = {}
    for (const entry of kind?.env ?? []) {
      const [key, value] = entry.split('=')
      env[key] = value
    }
    /**
     * 连接信息要发给**每一个应用容器**，不只是主服务。
     *
     * 原来只有 `isPrimary` 拿 `wiring.primaryEnv`，其余一律拿
     * `wiring.sidecarEnv[服务名]`（只有数据库自己有口令）。但模板里大量存在
     * **应用侧车** —— worker、backend、bot、crawler（实测 146 个模板）——
     * 它们和主服务是同一个应用的不同进程，需要**完全一样**的 DATABASE_URL /
     * REDIS_URL / CLICKHOUSE_*。
     *
     * 实测 Langfuse：主服务 langfuse-web 起来了，而 langfuse-worker 反复打印
     *   `Error: Required database environment variables are not set.`
     * 然后退出 —— worker 没有 DSN，整个应用就是半瘫的。
     *
     * 分派规则：
     *   · 数据库/缓存自己 → 只给它的 `sidecarEnv`（口令），不给主应用的 DSN
     *     （否则 postgres 会看到 DATABASE_URL 指向它自己，语义混乱）；
     *   · 其它所有容器（主服务 + 应用侧车）→ 给 `primaryEnv`。
     */
    /**
     * 「基础设施侧车」—— 数据库、缓存、对象存储、消息队列、代理。
     *
     * 这些容器**不该**收到主应用的 DSN：MinIO 拿到 `DATABASE_URL` 不会用，
     * 但会让变量表变得误导；postgres 拿到指向自己的 `DATABASE_URL` 更是语义错乱。
     * 只有「同一应用的另一个进程」（worker/backend/bot）才需要。
     */
    const INFRA_SIDECAR = /^(minio|rabbitmq|kafka|nats|zookeeper|memcached|elasticsearch|opensearch|qdrant|weaviate|milvus|chroma|neo4j|etcd|consul|traefik|caddy|nginx|envoy|kong|mailhog|mailpit|smtp|gotrue|realtime|supavisor|imgproxy|storage-api|edge-runtime|tempo|loki|prometheus|grafana)$/
    const leafOf = imageLeaf(service.i)
    const isInfraSidecar = !isPrimary && (isDatabaseImage(service.i) || INFRA_SIDECAR.test(leafOf))
    /**
     * 连库信息取「按这个容器自己的镜像算出来的」那一份。
     *
     * 主服务用 `wiring`（原来就是它），应用侧车用它自己的 `wiringByImage` 条目；
     * 这样同一模板里的 WordPress（只认 MySQL）不会拿到 logto 的 Postgres 连接串。
     * 基础设施侧车（库/缓存/对象存储）依然只拿自己的口令。
     */
    const ownWiring = wiringByImage.get(service.i) ?? wiring
    Object.assign(env, isInfraSidecar ? (wiring.sidecarEnv[service.n] ?? {}) : ownWiring.primaryEnv)
    /**
     * 管理员变量只挂在**主服务**上。
     *
     * 侧车是数据库/缓存，它们的口令由 `wiring` 按连接串的形态给（`app/app`），
     * 与主应用那边必须一致。把主应用的 `PASSWORD` 也塞给 postgres，会把
     * 数据库那侧的断言搅乱，反而连不上。
     */
    if (isPrimary) Object.assign(env, admin.env)
    // admin.env 已含表单输入。不要用应用的密码覆盖侧车的数据库凭据。
    if (!isPrimary && !isInfraSidecar) {
      for (const [key, value] of Object.entries(provided)) {
        if (typeof value === 'string' && value.trim()) env[key] = value.trim()
      }
    }
    const slug = String(service.n ?? 'app').replace(/[^A-Za-z0-9_.-]/g, '-')
    const adapter = gatewayTarget(template, service, isPrimary) ? modelEnv : null
    if (adapter) Object.assign(env, adapter.env)
    const runOptions = {
      gatewayKeys: adapter?.secrets,
      name: slug,
      image: service.i,
      ports,
      env,
      dataPath: kind?.dataPath ?? '',
      args: kind?.args ?? [],
      expose: isPrimary,
      /**
       * 只有主服务发布端口到宿主。
       *
       * 侧车（数据库、admin、worker、bot、proxy…）只要在同一网络里可达就行，
       * 用容器名当主机名；占宿主端口既没用，还会和主服务或彼此**抢同一个端口**
       * （实测 33 个模板中招，Plane 的 web/admin/space/live 全是 3000）。
       * 抢输的那个容器直接创建失败 → 端口没人监听。
       */
      publish: isPrimary,
      /**
       * 一次性任务（migrate / init / seed…）：**必须把这个标记传下去**。
       *
       * `dockerRunCommand()` 早就按 `input.oneShot` 分支生成 `--rm` 了，但这里
       * 一直没传，于是那个分支是死代码 —— 审计实测 5 个模板的 4 个 init 容器
       * （Kan-Migrate、zammad-init、AFFiNE-Migration、Teable 的 Migrator）
       * 仍然拿到 `--restart unless-stopped`。
       *
       * 后果是跑完即退的容器被 Docker **无限拉起**，每轮都去连库；库没起来时
       * 就是死循环重试，把 CPU 和日志都占满，而用户在预览地址上看到的仍然是
       * connection refused —— 因为那个容器本来就不监听任何端口。
       */
      oneShot: isOneShot(service),
      network: gateway || services.length > 1 ? NETWORK_NAME : '',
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
    }
    return {
      name: slug,
      image: service.i,
      localBuild: Boolean(service.build?.repo),
      oneShot: isOneShot(service),
      kind: kind?.leaf ?? null,
      primary: isPrimary,
      // 主应用对外，其余只在容器网络里可达（绑 127.0.0.1，不暴露到端口预览）。
      expose: isPrimary,
      ports,
      env,
      dataPath: kind?.dataPath ?? '',
      args: kind?.args ?? [],
      command: dockerRunCommand(runOptions),
      stageCommand: dockerRunCommand(runOptions, true),
    }
  })

  const httpPorts = entryPorts.filter((port) => port.t === 'HTTP').map((port) => port.p)
  const webHit = entryPorts.filter((port) => port.t === 'TCP'
    && ((port.p !== 443 && WEB_PORTS.includes(port.p)) || port.p === 5984)).map((port) => port.p)
  const finalPorts = [...new Set(httpPorts.length ? httpPorts : webHit)]
  const serviceOnly = finalPorts.length === 0 && entryPorts.length > 0
  const incomplete = incompleteReason(template, primary)
  /**
   * 「安装向导型」应用：它们**不读** DATABASE_URL，而是在网页上让你填数据库信息。
   *
   * 实测 Sub2API（weishaw/sub2api）：启动后打印
   *   `First run detected, starting setup wizard...`
   *   `Setup wizard available at http://0.0.0.0:8080`
   * 路由是 `/setup/test-db`、`/setup/install`，请求体字段是 Host/Port/User/Password/
   * Database/SSLMode ——**全是表单字段，没有一个来自环境变量**。
   *
   * 用户点「测试连接」报 `dial tcp [::1]:5432: connect: connection refused`，
   * 就是因为向导默认把 host 填成了 localhost，而 PostgreSQL 在另一个容器里、
   * 只有容器名能解析。他不知道该填什么，插件又不告诉他 —— 这一步必须补上。
   *
   * 这里把**该填的每个值**算好放进 `wizard`，面板直接展示成一张表：
   * 用户照着抄，不猜。
   */
  /**
   * 真正需要「网页安装向导」的镜像。
   *
   * 判据是**它有没有读取 DSN 环境变量**：
   *   · sub2api —— 实测启动打印 `First run detected, starting setup wizard...`，
   *     完全不读 `DATABASE_URL`，只在 /setup 里让用户手填；
   *   · new-api / one-api / veloera —— 认 `SQL_DSN` / `DATABASE_URL`，
   *     起来就用，没有向导页。
   *
   * 第一版把它们都算进来，会让 New API 的部署结果多出一张没用的「请填数据库」表。
   */
  const WIZARD_IMAGES = /^sub2api/i
  let wizard = null
  {
    const primaryImage = String(primary.i ?? '')
    if (WIZARD_IMAGES.test(imageLeaf(primaryImage))) {
      const pgService = sidecars.find((service) => engineOf(service.i) === 'postgres')
      const myService = sidecars.find((service) => engineOf(service.i) === 'mysql')
      const redisService = sidecars.find((service) => engineOf(service.i) === 'redis')
      const db = pgService ?? myService
      /** 容器名要和 dockerRunCommand 里一致（它做同样的字符清洗）。 */
      const containerName = (service) => String(service?.n ?? 'app').replace(/[^A-Za-z0-9_.-]/g, '-')
      if (db !== undefined) {
        const isPg = engineOf(db.i) === 'postgres'
        /**
         * 注意：这里用的是 `services`（模板原始服务）而不是 `rows` ——
         * 计算 wizard 的时机在 `rows` 建好之前，拿 `.name` 会是 undefined。
         * 容器名用与 dockerRunCommand 相同的清洗规则，保证填进去能解析。
         */
        wizard = {
          note:
            `${String(primary?.n ?? '')} 需要在网页的安装向导里手填数据库信息（它不读环境变量）。` +
            'Host 必须填容器名而不是 localhost —— 填 localhost 会连到它自己，报 connection refused。',
          /**
           * 字段名必须和 Go 结构体 `TestDatabaseRequest` 完全一致：
           *   DBName / SSLMode 是驼峰带大写的，写成 database / sslmode 会被
           *   校验拒掉：`Field validation for DBName failed on the required tag`。
           * 实测通过：{host, port, user, password, dbName, sslMode}。
           */
          database: {
            host: containerName(db),
            port: isPg ? 5432 : 3306,
            user: 'app',
            password: dbPassword,
            dbName: 'app',
            sslMode: isPg ? 'disable' : '',
          },
          ...(redisService === undefined
            ? {}
            : {
                redis: {
                  host: containerName(redisService),
                  port: imageLeaf(redisService.i) === 'kvrocks' ? 6666 : 6379,
                  password: '',
                },
              }),
        }
      }
    }
  }

  return {
    primary: rows.find((row) => row.primary) ?? rows[0],
    services: rows,
    previewPorts: finalPorts,
    /** 端口是推断出来的（不是模板显式声明的 HTTP 端口）—— 面板据此提示用户确认。 */
    previewPortsInferred: httpPorts.length === 0 && finalPorts.length > 0,
    /** 完全没有端口：预览地址无从产生，面板应拒绝部署或明确说明。 */
    previewPortsUnknown: entryPorts.length === 0,
    serviceOnly,
    variables,
    networkRestriction: networkRestriction(primary),
    incomplete,
    /** 安装向导需要手填的值（null 表示这个应用不需要向导）。 */
    wizard,
    needsDocker: rows.length > 0,
    /**
     * 只有源码、没有镜像的服务。非空表示这个模板「缺了应用容器」，
     * 部署出来的东西一定不是用户想要的那个应用。
     */
    missingImages: buildOnly.map((service) => ({ name: service.n ?? '', ports: service.p ?? [] })),
    gateway,
    externalService: externalService(template),
    network: gateway || rows.length > 1 ? NETWORK_NAME : '',
    /**
     * 管理员凭据与待注入的域名变量。
     *
     * 调用方要拿它做三件事：写进仓库 README、回显给用户、在 stage 里补域名。
     * 缺了这块，「一键即用」就只剩「一键起容器」—— 用户仍然不知道账号是什么。
     */
    admin,
  }
}

/** 这个镜像是不是「数据库/缓存」类侧车（需要等就绪的那种）。 */
export function isDatabaseImage(image) {
  /**
   * 直接问 `engineOf()` —— 这是全插件唯一的家族判定。
   *
   * 原来这里用 `String(image).split('/').pop().split(':')[0]`，有两个缺陷：
   *   · 不剥 digest：`nuq-postgres@sha256:abc` → `nuq-postgres@sha256`（18 个镜像受影响）；
   *   · 正则里没有 postgresql / pgvector 的完整覆盖，且会把 `postgrest`、
   *     `postgresus` 这些**不是数据库**的镜像误判进来（白等 120 秒）。
   */
  return engineOf(image) !== ''
}

/**
 * 生成「这个库起来了吗」的探测行。
 *
 * 每行必须是一个能独立返回 0/1 的 shell 片段 —— 调用方把它们塞进
 * `while` 循环体，任何一个探通就 `exit 0` 跳出。
 *
 * 为什么用镜像自带客户端而不是 `nc -z 端口`：
 *   · 端口通了不等于能接受连接（postgres 在 initdb 阶段会短暂监听又关掉）；
 *   · 这些镜像都自带官方客户端，比自己塞一个探测二进制可靠。
 *
 * @param {string} image @param {string} containerName
 * @returns {string[]}
 */
export function readinessProbe(image, containerName) {
  const family = engineOf(image)
  const exec = `docker exec ${containerName} `
  /**
   * 每个分支都必须**真的能探通**。审计发现 `redis-stack-server`、`postgrest`、
   * `mysql-datadir` 等 7 个镜像返回空数组，而 deployScript 的等待循环体是空的
   * —— 等于无条件空转 120 秒，最后还打一条误导性的「not ready」。
   * 现在空数组的调用方会直接跳过等待（见 deployScript），不会空转。
   */
  if (family === 'postgres') {
    return [
      `if ${exec}pg_isready -h 127.0.0.1 -U app -d app -q >/dev/null 2>&1; then exit 0; fi`,
      // 少数 postgres 变体镜像没有 pg_isready，退到 psql。
      `if ${exec}sh -c 'PGPASSWORD="$POSTGRES_PASSWORD" psql -h 127.0.0.1 -U app -d app -c "SELECT 1"' >/dev/null 2>&1; then exit 0; fi`,
    ]
  }
  if (family === 'mysql') {
    // 密码只存在于数据库容器内，不能由宿主 shell 展开。
    return [
      `if ${exec}sh -c 'MYSQL_PWD="\${MARIADB_ROOT_PASSWORD:-$MYSQL_ROOT_PASSWORD}" mariadb-admin ping -h 127.0.0.1 -uroot' >/dev/null 2>&1; then exit 0; fi`,
      `if ${exec}sh -c 'MYSQL_PWD="\${MARIADB_ROOT_PASSWORD:-$MYSQL_ROOT_PASSWORD}" mysqladmin ping -h 127.0.0.1 -uroot' >/dev/null 2>&1; then exit 0; fi`,
    ]
  }
  if (family === 'mongo') {
    return [
      `if ${exec}mongosh --quiet --eval 'db.runCommand({ping:1}).ok' >/dev/null 2>&1; then exit 0; fi`,
      `if ${exec}mongo --quiet --eval 'db.runCommand({ping:1}).ok' >/dev/null 2>&1; then exit 0; fi`,
    ]
  }
  if (family === 'redis') {
    const leaf = imageLeaf(image)
    const cli = leaf.includes('valkey') ? 'valkey-cli' : 'redis-cli'
    const port = leaf === 'kvrocks' ? 6666 : 6379
    return [`if ${exec}${cli} -p ${port} ping 2>/dev/null | grep -q PONG; then exit 0; fi`]
  }
  if (family === 'clickhouse') {
    return [`if ${exec}sh -c 'clickhouse-client --password "$CLICKHOUSE_PASSWORD" --query "SELECT 1"' >/dev/null 2>&1; then exit 0; fi`]
  }
  return []
}

// 所有库先启动，再并发探测。无论库的数量如何，只用一段 120 秒的等待窗口。
// 测试进程与实际脚本都只等待这里创建的子进程，避免误等其他后台任务。
function waitForDatabases(services) {
  const checks = services.map((service) => ({
    ...service, probes: readinessProbe(service.image, service.name),
  })).filter((service) => service.probes.length)
  if (!checks.length) return []
  const lines = ['_db_deadline=$(($(date +%s) + 120))']
  checks.forEach(({ name, probes }, index) => {
    lines.push(
      `echo "MARKET_WAIT=${name}"`,
      '(',
      '  while [ "$(date +%s)" -lt "$_db_deadline" ]; do',
      ...probes.map((probe) => '    ' + probe),
      `    _state=$(docker inspect -f '{{.State.Status}}' ${name} 2>/dev/null || echo missing)`,
      '    case "$_state" in dead|exited|missing) exit 1;; esac',
      '    sleep 2',
      '  done',
      '  exit 1',
      `) & _db_pid_${index}=$!`,
    )
  })
  lines.push('_db_failed=""')
  checks.forEach(({ name, image }, index) => {
    lines.push(
      `if ! wait "$_db_pid_${index}"; then`,
      `  echo "MARKET_FAIL=${name}=${image}"`,
      `  _db_failed="$_db_failed ${name}"`,
      'fi',
    )
  })
  lines.push(
    'if [ -n "$_db_failed" ]; then',
    '  echo "MARKET_ERROR=依赖服务未通过就绪检查：$_db_failed。已暂停启动应用，请检查对应容器日志。"',
    '  exit 1',
    'fi',
  )
  return lines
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

  return `# 由 dsh-cnb 模板市场生成 —— 从 Zeabur 模板「${String(template.n).replace(/[\r\n]+/g, ' ')}」翻译而来。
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
      stages: &marketStages
        - name: ${JSON.stringify('start ' + template.n)}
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
      stages: *marketStages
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
  lines.push('DOMAIN_FOR_APP=""', '_web=0', RECOVERY_SH)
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
  if (plan.gateway) lines.push(gatewayStage(plan.network))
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
  if (domainKeys.length && plan.previewPorts.length) lines.push(...domainInjectionScript(domainKeys, plan.previewPorts[0]))
  const dependencies = plan.services.filter((service) => !service.primary && !service.oneShot
    && (isDatabaseImage(service.image) || imageLeaf(service.image) === 'minio'))
  const remappable = plan.previewPorts.length === 1 && plan.primary.ports.length === 1
    && !plan.previewPortsInferred && !plan.wizard && !plan.primary.oneShot && !isDatabaseImage(plan.primary.image)
  const tasks = plan.services.filter((service) => service.oneShot)
  const apps = plan.services.filter((service) => !dependencies.includes(service) && !service.oneShot)
  const ordered = [...dependencies, ...tasks, ...apps.filter((service) => service.primary), ...apps.filter((service) => !service.primary)]
  lines.push('_app_reconnected=0')
  for (const service of ordered) {
    if (dependencies.length && service === ordered[dependencies.length]) lines.push(...waitForDatabases(dependencies))
    lines.push(`# ${service.primary ? '主服务' : '侧车'}：${service.image}`)
    // 在子 shell 内隔离每个服务的启动参数与重试状态。
    lines.push(`_rc=0`)
    lines.push(`(`)
    if (remappable && service.primary) lines.push(`  _web=${plan.previewPorts[0]}`)
    for (const line of (service.stageCommand ?? service.command).split('\n')) lines.push(`  ${line}`)
    lines.push(`) || _rc=$?`)
    lines.push(`if [ "$_rc" -ne 0 ]; then echo "MARKET_INFO=${service.name} run-exit=$_rc" ; fi`)
    if (service.oneShot) {
      // 迁移有副作用，超时或失败时保留现场，不能自动重跑。
      lines.push(
        `_task=failed; _i=0`,
        `while [ "$_rc" = 0 ] && [ "$_i" -lt 120 ]; do`,
        `  _task=$(docker inspect -f '{{.State.Status}}:{{.State.ExitCode}}' ${service.name} 2>/dev/null || echo missing)`,
        `  case "$_task" in running:*|created:*) sleep 1;; *) break;; esac`,
        `  _i=$((_i + 1))`,
        `done`,
        `if [ "$_task" != exited:0 ]; then`,
        `  echo "MARKET_FAIL=${service.name}=${service.image}"`,
        `  echo "MARKET_ERROR=一次性任务 ${service.name} 未正常完成（$_task），请检查日志。未自动重跑。"`,
        '  exit 1',
        'fi',
        `docker rm ${service.name} >/dev/null 2>&1 || true`,
        '',
      )
      continue
    }
    lines.push(`_st=$(docker inspect -f '{{.State.Status}}' ${service.name} 2>/dev/null || echo missing)`)
    if (!isDatabaseImage(service.image) && !dependencies.includes(service)) {
      lines.push('if [ "$_st" = exited ] || [ "$_st" = restarting ]; then')
      lines.push(`  if market_reconnect ${service.name}; then`)
      lines.push(`    _st=$(docker inspect -f '{{.State.Status}}' ${service.name} 2>/dev/null || echo missing)`)
      if (service.primary) lines.push('    _app_reconnected=1')
      lines.push('  fi')
      lines.push('fi')
    }
    lines.push(`echo "MARKET_STATE=${service.name}:$_st"`)
    lines.push(`if [ "$_rc" -ne 0 ] || [ "$_st" = "missing" ] || [ "$_st" = "created" ] || [ "$_st" = "dead" ] || [ "$_st" = "exited" ]; then`)
    lines.push(`  echo "MARKET_FAIL=${service.name}=${service.image}"`)
    if (service.primary || dependencies.includes(service)) {
      lines.push(`  echo "MARKET_ERROR=容器 ${service.name} 启动失败（$_st），请检查镜像和构建日志"`)
      lines.push('  exit 1')
    }
    lines.push(`fi`)
    lines.push('')
  }
  // 只探测网页入口，并行等待。鉴权、API 根路径 404 都能证明 HTTP 有响应，5xx 不能。
  if (plan.serviceOnly) {
    lines.push(`if [ "$(docker inspect -f '{{.State.Status}}' ${plan.primary.name})" != running ]; then`)
    lines.push('  echo "MARKET_ERROR=主容器未运行，请检查构建日志"; exit 1')
    lines.push('fi')
    lines.push('echo "MARKET_SERVICE_RUNNING=1"')
  } else {
    if (remappable) {
      const original = plan.previewPorts[0]
      const alternate = original === 18080 ? 18081 : 18080
      lines.push(`_published=$(docker port ${plan.primary.name} ${original}/tcp 2>/dev/null | head -1 || true)`)
      lines.push(`_entry=${original}`)
      lines.push(`if [ "$_published" = "0.0.0.0:${alternate}" ]; then`)
      lines.push(`  _entry=${alternate}`)
      lines.push(`  echo "MARKET_REMAP=${original}:${alternate}"`)
      lines.push('fi')
    }
    lines.push('wait_port() {')
    lines.push('  _p="$1"; _i=0')
    lines.push('  while [ "$_i" -lt 45 ]; do')
    lines.push('    _code=$(curl -s -o /dev/null -w "%{http_code}" -m 2 "http://127.0.0.1:$_p/") || _code=000')
    lines.push('    case "$_code" in [234]??) return 0;; esac')
    // 多端口应用只有唯一入口轮询可以触发重连。避免重启已响应其他端口的服务。
    if (plan.previewPorts.length === 1 && !plan.primary.oneShot && !isDatabaseImage(plan.primary.image)) {
      lines.push('    if [ "$_i" -eq 10 ] && [ "$_app_reconnected" = 0 ]; then')
      lines.push(`      market_reconnect ${plan.primary.name} || true`)
      lines.push('    fi')
    }
    lines.push('    _i=$((_i + 1)); sleep 2')
    lines.push('  done')
    lines.push('  return 1')
    lines.push('}')
    for (const port of plan.previewPorts) {
      const entry = remappable ? '$_entry' : port
      lines.push(`echo "MARKET_PORT=${entry}"`)
      lines.push(`wait_port ${entry} & _pid_${port}=$!`)
    }
    lines.push('_live=""')
    for (const port of plan.previewPorts) {
      const entry = remappable ? '$_entry' : port
      lines.push(`if wait "$_pid_${port}"; then`)
      lines.push(`  echo "MARKET_PORT_OK=${entry}"`)
      lines.push(`  _live="$_live ${entry}"`)
      lines.push('else')
      lines.push(`  echo "MARKET_PORT_PENDING=${entry}"`)
      lines.push('fi')
    }
  }

  if (plan.wizard !== null && plan.wizard !== undefined && plan.previewPorts.length > 0) {
    const port = plan.previewPorts[0]
    const admin = plan.wizard.admin ?? { email: 'admin@example.com', username: 'admin', password: 'admin12345' }
    const db = plan.wizard.database
    const redis = plan.wizard.redis ?? null
    const reach = `http://127.0.0.1:${port}`
    lines.push(`# 安装向导型应用：自动完成安装（${plan.primary.image}）`)
    lines.push(`if curl -s -m 5 "${reach}/setup/status" | grep -q '"needs_setup":true'; then`)
    /**
     * 逐字段手写 JSON，不用 jq —— 运行环境不保证有 jq，而字符串拼接在这里可控
     * （值来自插件自己算的密码，不含引号）。
     */
    const dbJson = JSON.stringify({
      host: db.host,
      port: Number(db.port),
      user: db.user,
      password: db.password,
      dbName: db.dbName,
      sslMode: db.sslMode,
    })
    const redisJson = redis === null
      ? null
      : JSON.stringify({ host: redis.host, port: Number(redis.port), password: redis.password ?? '', db: 0 })
    const installJson = JSON.stringify({
      database: JSON.parse(dbJson),
      ...(redisJson === null ? {} : { redis: JSON.parse(redisJson) }),
      admin: {
        email: admin.email,
        username: admin.username,
        password: admin.password,
      },
    })
    const quote = (text) => `'${String(text).replace(/'/g, `'\\''`)}'`
    lines.push(`  echo "MARKET_SETUP=installing"`)
    lines.push(`  curl -s -m 60 -X POST "${reach}/setup/install" -H 'content-type: application/json' -d ${quote(installJson)} > /tmp/market-install.json 2>&1 || true`)
    lines.push(`  cat /tmp/market-install.json | head -c 300 || true; echo`)
    lines.push(`  sleep 8`)
    lines.push(`  if curl -s -m 5 "${reach}/setup/status" | grep -q '"needs_setup":false'; then`)
    lines.push(`    echo "MARKET_INSTALLED=${admin.email} ${admin.password}"`)
    lines.push(`  else`)
    lines.push(`    echo "MARKET_SETUP=needs-manual: open the site and finish the wizard"`)
    lines.push(`  fi`)
    lines.push(`else`)
    lines.push(`  echo "MARKET_SETUP=already-installed"`)
    lines.push(`fi`)
    lines.push('')
  }

  lines.push('')
  // 只将探测通过的端口交给宿主，不给未就绪的端口生成预览地址。
  if (!plan.serviceOnly) {
    lines.push('PREVIEW="${CNB_VSCODE_PROXY_URI:-}"')
    lines.push('PREFIX="${CNB_BUSINESS_ID:-}${CNB_PREVIEW_DOMAIN:-}"')
    lines.push('if [ -z "$PREVIEW" ] && [ -n "$PREFIX" ]; then')
    lines.push('  PREVIEW="https://$PREFIX-{{port}}.cnb.run"')
    lines.push('fi')
    lines.push('if [ -n "$PREVIEW" ]; then')
    lines.push('  for p in $_live; do')
    lines.push('    echo "MARKET_URL=$(echo "$PREVIEW" | sed "s/{{port}}/$p/")"')
    lines.push('  done')
    lines.push('fi')
  }
  lines.push('# 容器清单永远打一遍：即使某个服务没起来，也要看得到哪些在跑。')
  lines.push('docker ps -a --format "table {{.Names}}\\t{{.Image}}\\t{{.Status}}"' + ' || true')
  lines.push('')
  if (!plan.serviceOnly) {
    lines.push('if [ -z "$_live" ]; then')
    // 仅记录容器状态与固定的诊断关键词，避免把应用日志中的凭据写入构建日志。
    lines.push('  _diagnosis=""')
    lines.push(`  for _svc in ${plan.services.map((service) => service.name).join(' ')}; do`)
    lines.push(`    _state=$(docker inspect -f '{{.State.Status}}' "$_svc" 2>/dev/null || echo missing)`)
    lines.push(`    _hints=$(docker logs --tail 80 "$_svc" 2>&1 | grep -Eo 'NEXTAUTH_SECRET|NEXTAUTH_URL|ENCRYPTION_KEY|SALT|DATABASE_URL|REDIS_HOST|CLICKHOUSE_URL|ECONNREFUSED|ENOTFOUND|Invalid environment variables|Authentication failed|password authentication failed|connection refused|out of memory' | sort -u | paste -sd, - || true)`)
    lines.push('    if [ "$_state" != running ] || [ -n "$_hints" ]; then')
    lines.push('      _diagnosis="$_diagnosis $_svc($_state) $_hints"')
    lines.push('    fi')
    lines.push('  done')
    lines.push('  echo "MARKET_ERROR=网页端口未响应或返回服务器错误，请检查构建日志和应用配置。$_diagnosis"')
    lines.push('  exit 1')
    lines.push('fi')
  }
  lines.push('echo "MARKET_READY=1"')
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
  const found = { urls: [], ports: [], portOk: [], portPending: [], failures: [], waits: [], installed: null, setup: null, dshToken: null }
  const clean = (line) => String(line ?? '').replace(/\x1b\[[0-9;]*m/g, '').trimEnd()
  for (const raw of lines) {
    const line = clean(raw)
    const state = /^MARKET_STATE=([a-zA-Z0-9_.-]+):(running|exited|restarting|missing|created|dead|paused|removing)$/.exec(line)
    if (state) {
      found.states ??= Object.create(null)
      found.states[state[1]] = state[2]
      continue
    }
    const remap = /^MARKET_REMAP=([0-9]+):(18080|18081)$/.exec(line)
    if (remap) {
      found.remap = { from: remap[1], to: remap[2] }
      continue
    }
    const action = /^MARKET_REPAIR=(port|default-command|retry-pull|reconnect):([a-zA-Z0-9_.-]+)(:slow)?$/.exec(line)
    if (action) {
      const labels = { port: '宿主端口冲突，改用备用端口', 'default-command': '恢复镜像默认启动命令', 'retry-pull': '重试拉取原镜像', reconnect: '重启应用以重新连接依赖' }
      found.repairs ??= []
      found.actions ??= []
      if (found.repairs.length < 40) {
        found.actions.push({ issue: action[1], slow: Boolean(action[3]) })
        found.repairs.push(action[2] + ' · ' + labels[action[1]])
      }
      continue
    }
    const block = /^MARKET_BLOCK=(access|image|port|resource|network|command|start):([a-zA-Z0-9_.-]+)$/.exec(line)
    if (block) {
      const reasons = {
        access: '镜像或运行权限被拒绝', image: '找不到匹配的镜像版本', port: '宿主端口已占用',
        resource: '磁盘或内存不足', network: '镜像拉取超时', command: '镜像启动命令不兼容', start: 'Docker 启动失败',
      }
      found.block = block[1]
      found.blocker = block[2] + ' · ' + reasons[block[1]]
      continue
    }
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
    /** DSH Agent：舞台里固定生成的登录 token（不含空格，单独一行）。 */
    if (line.startsWith('MARKET_DSH_TOKEN=')) {
      const value = line.slice('MARKET_DSH_TOKEN='.length).trim()
      if (value !== '') found.dshToken = value
      continue
    }
    if (line.startsWith('MARKET_ERROR=')) {
      found.error = line.slice('MARKET_ERROR='.length).trim()
      continue
    }
    /**
     * 单个服务没能起来。与 `MARKET_ERROR` 的区别很重要：
     *
     *   MARKET_ERROR  = 整个 stage 没法继续（docker 不可用），部署失败；
     *   MARKET_FAIL   = 某个镜像拉不到/起不来，其余服务照常，站点可能仍可用。
     *
     * 以前两者混在一起：任何一条 `docker run` 返回非零，errexit 就把整段脚本
     * 干掉，日志里连失败原因都没有。现在服务级失败单独记，且带上镜像名 ——
     * 「拉不到镜像」这件事必须让用户看见，否则他只会看到「部署成功但打不开」。
     */
    if (line.startsWith('MARKET_FAIL=')) {
      const rest = line.slice('MARKET_FAIL='.length).trim()
      const split = rest.indexOf('=')
      found.failures.push(split < 0
        ? { service: rest, image: '' }
        : { service: rest.slice(0, split), image: rest.slice(split + 1) })
      continue
    }
    if (line.startsWith('MARKET_WAIT=')) {
      found.waits.push(line.slice('MARKET_WAIT='.length).trim())
      continue
    }
    if (line.startsWith('MARKET_WARN=')) {
      found.warnings = found.warnings ?? []
      found.warnings.push(line.slice('MARKET_WARN='.length).trim())
      continue
    }
    /**
     * 自动安装的结果。
     *
     * `MARKET_INSTALLED=<邮箱> <密码>` 表示插件已经替你跑完了安装向导，
     * 用户拿着这两个值直接登录 —— 这条路径是他明确要的（「自动配置好然后
     * 给我登录密码和账户」）。
     */
    if (line.startsWith('MARKET_INSTALLED=')) {
      const rest = line.slice('MARKET_INSTALLED='.length).trim()
      const split = rest.lastIndexOf(' ')
      found.installed = split < 0
        ? { account: rest, password: null }
        : { account: rest.slice(0, split), password: rest.slice(split + 1) }
      continue
    }
    if (line.startsWith('MARKET_SETUP=')) {
      found.setup = line.slice('MARKET_SETUP='.length).trim()
      continue
    }
    if (line === 'MARKET_SERVICE_RUNNING=1') found.serviceOnly = true
    if (line === 'MARKET_READY=1') found.ready = true
  }
  return found
}

/**
 * 「这个应用需要大量自家专属配置」的镜像。
 *
 * 这些不是 bug，是应用的**设计**：Langfuse 启动时用 Zod 校验一整套
 * `LANGFUSE_*` 变量（S3 三个桶、Redis、ClickHouse、加密密钥、SALT…），
 * 缺一个就直接拒绝启动。目录里它们只声明了 1 个域名变量，剩下的靠作者写在
 * Zeabur 的部署说明里 —— 而那份说明不会被抓进模板目录。
 *
 * 插件能做的是：通用变量（DB/Redis/ClickHouse/S3）全部注入到位，
 * 然后**明确告诉用户还差什么**，而不是让他对着一条 Zod 报错猜。
 *
 * 判定用镜像 leaf，不收窄到具体版本 —— 这类应用换版本仍然需要同样多的配置。
 */
const DEEP_CONFIG_IMAGES = /^(langfuse|dify|supabase|openreplay|budibase|twenty|calcom|immich|appsmith)$/

/**
 * 深度特化应用的补充说明（没有则返回 null）。
 * @param {string} image
 */
export function deepConfigNote(image) {
  const leaf = imageLeaf(image)
  if (!DEEP_CONFIG_IMAGES.test(leaf)) return null
  return `${leaf} 还需要应用专用配置。请先按应用文档核对加密密钥、邮件和存储设置，缺少配置可能导致启动失败。`
}

export function deploymentVerdict(plan) {
  if (plan === null || plan === undefined) {
    return { deployable: false, blocked: true, reason: '模板里没有可用的镜像，无法生成部署配置', missingImages: [], noPort: false }
  }
  const missingImages = Array.isArray(plan.missingImages) ? plan.missingImages : []
  const noPort = !plan.serviceOnly && (plan.previewPortsUnknown === true || (plan.previewPorts ?? []).length === 0)
  if (plan.networkRestriction) return { deployable: false, blocked: true, reason: plan.networkRestriction, missingImages, noPort }
  if (plan.incomplete) return { deployable: false, blocked: true, reason: plan.incomplete, missingImages, noPort }
  if (missingImages.length > 0) {
    return {
      deployable: false,
      blocked: true,
      reason: `这个模板的应用容器只有源码没有镜像（${missingImages.map((row) => row.name).join(', ')}），` +
        '目录里也没给构建方式。部署出来只会起数据库，不是这个应用 —— 换个同类模板。',
      missingImages,
      noPort,
    }
  }
  if (noPort) {
    /**
     * 没有端口 = 没有预览地址。这里判 `blocked: true`，理由与「缺镜像」同类：
     *
     * 用户点「一键部署」期待的是「点开就能用」。对这类模板（实测 24 个，
     * 主要是 OpenAB 系列、Neo4j、几个 bot）部署出来的东西**一定打不开**，
     * 而且用户没有任何线索知道该补哪个端口 —— 镜像的端口只有作者知道。
     *
     * 与其给他一个 running 的环境和一句「你自己猜端口」，不如直接说清楚：
     * 这个模板在目录里没登记端口，当前无法一键部署。
     */
    return {
      deployable: false,
      blocked: true,
      reason: '这个模板没有声明任何端口，部署出来不会有可访问的地址（镜像监听哪个端口只有作者知道）。' +
        '目录数据缺失，当前无法一键部署 —— 换一个同类模板。',
      missingImages: [],
      noPort: true,
    }
  }
  if (plan.serviceOnly) {
    return { deployable: true, blocked: false, reason: '该模板仅提供网络服务，没有网页入口。部署会消耗额度，仅检查容器是否运行。', missingImages, noPort }
  }
  const deepNote = deepConfigNote(plan.primary?.image ?? '')
  return {
    deployable: true,
    blocked: false,
    reason: deepNote,
    /** 需要用户补应用专属配置（不影响部署，但部署完可能起不来）。 */
    needsAppConfig: deepNote !== null,
    missingImages: [],
    noPort: false,
  }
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
  const locals = (previous.items ?? []).filter((row) => row.kind === 'cnb-repo' && row.dshTemplate !== true && row.c !== DSH_TEMPLATE_CODE)
  const localCodes = new Set([...locals.map((row) => row.c), DSH_TEMPLATE_CODE])
  /**
   * 回源写入时也要过剔除名单：上游下一次抓取同样会带回这些残缺模板。
   * 名单里的条目前面已经在 readCatalog 被过滤掉，这里是「不要写回去」。
   */
  const merged = usableItems([...items.filter((row) => !localCodes.has(row.c)), ...locals])
  if (!merged.some(row => row.kind !== 'cnb-repo')) return { ok: false, reason: '没有可用的镜像模板，保留原目录' }
  // 内置 DSH Agent 模板不归 Zeabur 管：回源后仍要保留，并始终用当前代码里的定义。
  merged.unshift(dshCatalogRow())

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
  return { ok: true, count: merged.length - locals.length - 1, total: edges.length }
}
