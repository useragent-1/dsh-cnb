/**
 * 上游目录里 `i` 为空（`k=GIT` / `PREBUILT_V2`）的服务 → 已知可用镜像。
 *
 * ## 为什么需要这张表
 *
 * 审计发现 55 个模板的应用容器**只有名字和端口，没有镜像**：
 *
 *   { "n": "Strapi", "k": "GIT", "i": "", "p": [{ "p": 1337, "t": "HTTP" }] }
 *
 * Zeabur 上的原意是「从 Git 仓库构建」，但目录里既没有仓库地址也没有 Dockerfile
 * （`build` 字段为空），所以插件无法构建。结果是主服务被过滤掉，只剩数据库，
 * 部署出来不是用户要的东西。
 *
 * 这些应用绝大多数有官方镜像。这里给出**实测能在 CNB runner 上 docker pull 成功**
 * 的地址，让一键部署真的能跑起来。
 *
 * ## 收录规则（严格执行）
 *
 * 1. 只收**实测拉取成功**的镜��� —— 表里每一条都在真实 runner 上 `docker pull` 过。
 *    （实测反例：`strapi/strapi` 与 `imcrazytwkr/twikoo` 都是 `denied`，
 *    所以它们**不在**表里 —— 宁可不猜，也不给一个拉不动的地址。）
 * 2. 匹配按「服务名 → 镜像 leaf」的归一化名，不按模板 code，这样目录更新也能命中。
 * 3. 端口不在这里指定 —— 沿用模板自己声明的 `p`，那是作者写对过的信息。
 */

/** 服务名归一化：`New API` / `new-api` / `new_api` → `newapi`。 */
export function serviceKey(name) {
  return String(name ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '')
}

/**
 * 服务名 → 官方镜像（均在 2026-12 于 CNB runner 实测 `docker pull` 成功）。
 * 键是 `serviceKey()` 的产物。
 */
export const KNOWN_SERVICE_IMAGES = {
  // ---- 实测 OK ----
  halo: 'halohub/halo:2',                    // Halo With MySQL
  reader: 'miniflux/miniflux:latest',        // Miniflux Reader ×2
  miniflux: 'miniflux/miniflux:latest',
  waline: 'lizheming/waline:latest',         // Waline 评论系统
  tianji: 'moonrailgun/tianji:latest',       // Tianji 统计
  newapi: 'calciumion/new-api:latest',       // new-api-leinao
  docmost: 'docmost/docmost:latest',
  // ---- 注意 ----
  // strapi / twikoo 的官方镜像在本环境的 registry 上返回 denied，
  // 故意不收录：给了也拉不动，会让用户以为「这次能部署」。
}

/**
 * 给一个没有镜像的服务挑镜像；没有把握时返回 `null`。
 *
 * @param {string} serviceName
 * @returns {string | null}
 */
export function knownImageFor(serviceName) {
  const key = serviceKey(serviceName)
  if (key === '') return null
  if (KNOWN_SERVICE_IMAGES[key] !== undefined) return KNOWN_SERVICE_IMAGES[key]
  return null
}
