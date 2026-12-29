/**
 * 目录剔除名单：部署不出来的模板。
 *
 * ## 为什么删而不是留着
 *
 * 这些模板在 Zeabur 目录里是残缺的 —— 应用容器只有名字和端口，没有镜像也没给
 * 构建方式（`k=GIT, i=""`），或者一个端口都没声明。它们在面板上表现为
 * 「可以点部署」，点下去要么只起一个数据库，要么拿到一个永远打不开的地址。
 *
 * 插件的职责是把能用的东西交付出去，不是把上游的残缺数据原样转述给用户。
 * 所以直接从此目录里剔除：搜不到、看不到、点不到。
 *
 * ## 为什么同时要在回源时过滤
 *
 * `writeCatalog()` 会用 Zeabur GraphQL 的返回**整体覆盖** catalog.json，
 * 如果只在文件里删一次，用户点一下「刷新目录」就全回来了。所以这份名单
 * 必须参与写入，见 `filterCatalogItems()`。
 *
 * ## 名单怎么来的
 *
 * 由 `deploymentVerdict()` 对全表 1722 条逐条判定得出，分两类：
 *   · missingImages —— 应用容器无镜像且无可用的已知镜像（见 service-images.js）
 *   · noPort        —— 一个端口都没声明，预览地址无从产生
 *
 * 复查方式（随时可重算，名单不会随目录更新失准）：
 *
 *   node --input-type=module -e '
 *     import * as m from "./lib/market.js"
 *     for (const t of m.readCatalog().items) {
 *       const plan = m.planDeployment(t, {})
 *       if (!plan) continue
 *       const v = m.deploymentVerdict(plan)
 *       if (v.blocked) console.log(t.c, t.n, v.noPort ? "no-port" : "missing-image")
 *     }'
 */

/**
 * 被剔除的模板 code → 剔除原因（便于日后复查为什么没有了）。
 * 由 `scripts/prune-catalog.mjs` 生成，勿手改。
 */
export const PRUNED_TEMPLATES = new Map([
  // 缺应用镜像（应用容器只有源码，且没有可用的已知镜像）
  ['C5WQBY', 'missing-image: backend/frontend'],
  ['0EHHPL', 'missing-image: new-api'],
  ['MNV81F', 'missing-image: Timeful'],
  ['NPGB6W', 'missing-image: aibuild-web'],
  ['3JBCWY', 'missing-image: nine-ai'],
  ['9PSGFO', 'missing-image: aigotools-crawler/aigotools-main'],
  ['USD9B2', 'missing-image: AstroShip'],
  ['SEFL7Z', 'missing-image: tg-dice-bot'],
  ['5MCVV7', 'missing-image: prappser-space'],
  ['A4Z83U', 'missing-image: Waline'],
  ['IXMXMM', 'missing-image: webapp/api-service'],
  ['37LKC1', 'missing-image: Strapi'],
  ['UMIPOL', 'missing-image: Chat-Chat'],
  ['VRVX72', 'missing-image: n8n-python-runner'],
  ['SKHTZA', 'missing-image: Bot'],
  ['0YPV4Q', 'missing-image: tianji'],
  ['CE71SC', 'missing-image: vector/embedding'],
  ['KB9Y99', 'missing-image: Twikoo'],
  ['H176X7', 'missing-image: dify-connector'],
  ['699HTM', 'missing-image: mcy-shop'],
  ['D67S8B', 'missing-image: Strapi'],
  ['NZFMQ8', 'missing-image: API/Web'],
  ['81HN7O', 'missing-image: telegram-dice-bot'],
  ['A2TNYB', 'missing-image: fastapi-postgresql'],
  ['ZZV8KE', 'missing-image: short-link-tracker'],
  ['7YJAKW', 'missing-image: Strapi'],
  ['IHLGUV', 'missing-image: Strapi'],
  ['SCWL67', 'missing-image: Strapi'],
  ['U5OZTB', 'missing-image: Strapi'],
  ['AJFORU', 'missing-image: Strapi'],
  ['ZPC61O', 'missing-image: Strapi'],
  ['2K1A1P', 'missing-image: Backend/Frontend'],
  ['XTLZSW', 'missing-image: Readur'],
  ['UKLIVV', 'missing-image: api/web'],
  ['48Z03Y', 'missing-image: Strapi'],
  ['NW20YI', 'missing-image: oxicloud'],
  ['I6HXSI', 'missing-image: Strapi'],
  ['T3SPYH', 'missing-image: OpenStock'],
  ['69RU79', 'missing-image: Strapi'],
  ['S8LGE1', 'missing-image: Strapi'],
  ['WDMQ57', 'missing-image: Strapi'],
  ['0U9UJU', 'missing-image: Strapi'],
  ['KQBJJ4', 'missing-image: Strapi'],
  ['WQA5HQ', 'missing-image: Strapi'],
  ['E81YVG', 'missing-image: Strapi'],
  ['63J7GP', 'missing-image: Strapi'],
  ['NMQCDI', 'missing-image: Strapi'],
  ['ASKMLJ', 'missing-image: Strapi'],
  ['19ZRCV', 'missing-image: Halo'],
  ['6S9GJD', 'missing-image: Strapi'],
  ['JYJGQC', 'missing-image: Strapi'],
  ['RVMMX5', 'missing-image: sutra-server/cross-page-service/sutra-web/as-yilin-model-adapter'],
  ['ZOHLSK', 'missing-image: codex-proxy-rs'],
  // 镜像确认拉不动（上游已删除或转私有，registry 返回 403/404）
  ['U0F21N', 'dead-image: ghcr.io/jigsawye/zawa-pg (registry 403)'],
  ['LW76NP', 'dead-image: ghcr.io/zeabur/phosphor-runtime (registry 403)'],
  ['97VMEF', 'dead-image: ghcr.io/su-kaka/gcli2api (registry 403, 上游仓库已删)'],
  ['JDM8CL', 'dead-image: ghcr.io/su-kaka/gcli2api (registry 403)'],
  ['603HUY', 'dead-image: ghcr.io/su-kaka/clewdr-docker (registry 403)'],
  ['ZVXF7V', 'dead-image: ghcr.io/su-kaka/clewdr-docker (registry 403)'],
  // 镜像 tag 在仓库里确实不存在（只有 sha-/branch- 构建产物，无版本号 tag）
  ['IML6GG', 'dead-tag: Fasten Health（registry 无对应版本 tag，仅有 sha/分支名）'],
  ['ESCJNR', 'dead-tag: Koodo Reader（registry 无对应版本 tag，仅有 sha/分支名）'],
  ['DLK605', 'dead-tag: Pigeon Pod（registry 无对应版本 tag，仅有 sha/分支名）'],
  ['34B58S', 'dead-tag: Workout Tracker（registry 无对应版本 tag，仅有 sha/分支名）'],
  ['Y9GRDA', 'dead-tag: Homebox（registry 无对应版本 tag，仅有 sha/分支名）'],
  ['ZS9P9Y', 'dead-tag: Nezha Monitoring（registry 无对应版本 tag，仅有 sha/分支名）'],
  ['5ERM1Q', 'dead-tag: Warpgate（registry 无对应版本 tag，仅有 sha/分支名）'],
  ['CHD2TB', 'dead-tag: atuin-server（registry 无对应版本 tag，仅有 sha/分支名）'],
  ['URE00J', 'dead-tag: EpicGames FreeGames（registry 无对应版本 tag，仅有 sha/分支名）'],
  ['WDY1EH', 'dead-tag: bytebase（registry 无对应版本 tag，仅有 sha/分支名）'],
  ['4WWMGC', 'dead-tag: ampache（registry 无对应版本 tag，仅有 sha/分支名）'],
  ['1L4Q2X', 'dead-tag: Homebox（registry 无对应版本 tag，仅有 sha/分支名）'],
  ['OM70AL', 'dead-tag: Fasten Health（registry 无对应版本 tag，仅有 sha/分支名）'],
  ['Y4D9CX', 'dead-tag: Warpgate（registry 无对应版本 tag，仅有 sha/分支名）'],
  ['LJKCV9', 'dead-tag: Workout Tracker（registry 无对应版本 tag，仅有 sha/分支名）'],
  ['7UX4BL', 'dead-tag: Homebox（registry 无对应版本 tag，仅有 sha/分支名）'],
  ['LA3JOQ', 'dead-tag: Koodo Reader（registry 无对应版本 tag，仅有 sha/分支名）'],
  ['DSXRI7', 'dead-tag: EpicGames FreeGames（registry 无对应版本 tag，仅有 sha/分支名）'],
  ['K3RQ7J', 'dead-tag: Pigeon Pod（registry 无对应版本 tag，仅有 sha/分支名）'],
  ['98ZFAT', 'dead-tag: Nezha Monitoring（registry 无对应版本 tag，仅有 sha/分支名）'],
  // 零端口（一个端口都没声明，预览地址无从产生）
  ['IIAM43', 'no-port: OpenAB Claude'],
  ['0MREY0', 'no-port: OpenAB Codex'],
  ['6BEPNC', 'no-port: OpenAB Native'],
  ['0NVS3E', 'no-port: OpenAB Copilot'],
  ['S8H649', 'no-port: OpenAB Gemini'],
  ['SSJNXB', 'no-port: OpenAB Antigravity'],
  ['HR8YS3', 'no-port: OpenAB Grok'],
  ['CMYTLR', 'no-port: OpenAB OpenCode'],
  ['7VGJ1M', 'no-port: OpenAB Cursor'],
  ['29WVKY', 'no-port: OpenAB Pi'],
  ['A644UR', 'no-port: OpenAB Hermes'],
  ['6VG49F', 'no-port: OpenAB Kiro'],
  ['2QHBXD', 'no-port: VTsuruEventFetcher'],
  ['FTAONK', 'no-port: Save it (telegram bot)'],
  ['9G7EMM', 'no-port: JavaScript and TypeScript Function'],
  ['PJFFYJ', 'no-port: Python Function'],
  ['Y338W1', 'no-port: Neo4j Graph Database'],
  ['ZBVZNH', 'no-port: OpenClaw devbox'],
  ['7PXZ9L', 'no-port: colanode-stack'],
  ['V0WIKI', 'no-port: Teleforwarder'],
  ['UVVJHT', 'no-port: Python Function for Crawlers'],
  ['5N0DP4', 'no-port: OpenAB MiMoCode'],
  ['LE88CM', 'no-port: OpenAB Pi'],
  ['YM0T8V', 'no-port: OpenAB AgentCore'],
])

/**
 * 从目录条目里剔除名单中的模板。
 * 读取（readCatalog）与回源写入（writeCatalog）都必须过这一道。
 * @template T @param {T[]} items @returns {T[]}
 */
export function filterCatalogItems(items) {
  if (!Array.isArray(items)) return []
  return items.filter(row => row != null && !PRUNED_TEMPLATES.has(row.c) && !isOpenClawTemplate(row))
}

// OpenClaw 的旧名称为 Clawdbot、Moltbot。刷新时也检查新编号的变体，
// 不根据描述做匹配，避免误删仅提到 OpenClaw 的通用工具。
const retiredCodes = new Set(['VTZ4FX', 'MA0RZR', 'H8L4G1', 'NCF4FK'])
const retiredName = /(?:^|[^a-z0-9])(?:open[ _-]?claw|clawdbot|moltbot)(?![a-z0-9])/i
function isOpenClawTemplate(row) {
  return retiredCodes.has(row.c) || retiredName.test(row.n ?? '')
}

// Anonymous manifest checks. Match exact refs so a repaired tag is eligible
// on refresh. Never add timeouts, rate limits or inconclusive 401 responses.
export const UNAVAILABLE_IMAGES = new Set([
  'bitnami/kafka:latest', // manifest 404
  'helllord/tldraw:v4.5.4', // no linux/amd64
  // Registry denied anonymous pulls.
  'ghcr.io/beromir/servas:v1.1.0',
  'ghcr.io/scribble-rs/scribble.rs:v0.9.12',
  'ghcr.io/open-wanderer/wanderer:v0.18.5',
  'ghcr.io/dagu-org/dagu:2.3.11',
  'ghcr.io/sheshbabu/zen:1.5.0',
  'ghcr.io/korean032/korevtv:latest',
  'ghcr.io/pimeng/phira-mp-ts:latest',
  'ghcr.io/korean032/kodaktv:latest',
  'ghcr.io/ace-step/ace-step-1.5:v0.1.0',
  'ghcr.io/goniszewski/grimoire:v0.5.0',
  'ghcr.io/mrmn2/pdfding:v1.7.1',
  'ghcr.io/conduwuit/conduwuit:v0.4.6',
  'ghcr.io/live-codes/livecodes:v48',
  'ghcr.io/dagu-org/dagu:2.3.10',
  'ghcr.io/9001/copyparty:v1.20.13',
  'ghcr.io/logdyhq/logdy:v0.17.1',
])
