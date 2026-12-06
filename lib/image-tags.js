/**
 * 镜像 tag 修正表：模板里的 tag 写错了，仓库里其实是另一个写法。
 *
 * ## 为什么会有这种错
 *
 * Zeabur 目录里的镜像名是人手填的，`v3.1.0` 与 `3.1.0` 这种前缀差异经常写反。
 * 实测（只读 registry 的 tags 列表，零额度）：
 *
 *   `ghcr.io/blackcandy-org/blackcandy:v3.1.0`  → 实际只有 `3.1.0`
 *   `ghcr.io/sbondco/watcharr:3.0.1`            → 实际只有 `v3.0.1`
 *
 * 这类**不是镜像没了，是名字写错了**。修对就能用，删了可惜。
 *
 * ## 怎么确认的
 *
 * 对每个报 `manifest 404` 的镜像，读它的 `tags/list`，尝试「去掉 v 前缀」与
 * 「加上 v 前缀」两种写法，命中才收进表里。14 个模板因此救回。
 *
 * 剩下 20 个模板的 tag 在仓库里确实不存在（只有 sha-… 或 branch-… 这类
 * 构建产物 tag，没有版本号），无从修正 —— 那些走 `PRUNED_TEMPLATES`。
 */

/**
 * 模板 code → 修正后的镜像地址（整条替换）。
 */
export const IMAGE_TAG_FIXES = new Map([
  ['YKJHX6', 'ghcr.io/blackcandy-org/blackcandy:3.1.0'],
  ['B8SZO6', 'ghcr.io/blackcandy-org/blackcandy:3.1.0'],
  ['J1VC72', 'ghcr.io/swingmx/swingmusic:v2.1.4'],
  ['0JTCIY', 'ghcr.io/swingmx/swingmusic:v2.1.4'],
  ['GF8URZ', 'ghcr.io/explodingcamera/liwan:1.4.0'],
  ['YYQ5YA', 'ghcr.io/explodingcamera/liwan:1.4.0'],
  ['8I3667', 'ghcr.io/sbondco/watcharr:v3.0.1'],
  ['BXRFE5', 'ghcr.io/sbondco/watcharr:v3.0.1'],
  ['DIBUJN', 'ghcr.io/varbhat/exatorrent:1.3.0'],
  ['569XM1', 'ghcr.io/varbhat/exatorrent:1.3.0'],
  ['D1DULB', 'ghcr.io/danvergara/morphos-server:0.6.0'],
  ['FSMSCE', 'ghcr.io/danvergara/morphos-server:0.6.0'],
  ['JWY3YW', 'ghcr.io/tchapi/davis-standalone:5.4.1'],
  ['U2BYYN', 'ghcr.io/tchapi/davis-standalone:5.4.1'],
])

/**
 * 这个模板的主镜像该不该被替换；不替换返回 `null`。
 * @param {string} code
 * @returns {string | null}
 */
export function imageTagFixFor(code) {
  const fixed = IMAGE_TAG_FIXES.get(code)
  return fixed === undefined ? null : fixed
}
