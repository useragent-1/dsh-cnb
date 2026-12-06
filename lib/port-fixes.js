/**
 * 端口校正表：模板声明的端口 ≠ 镜像实际监听的端口。
 *
 * ## 这类问题为什么必然打不开
 *
 * 插件生成的是 `-p 0.0.0.0:<port>:<port>` —— 宿主端口与容器端口**用同一个号**。
 * 如果应用其实在别的端口上监听，那宿主那个端口上永远没有进程，浏览器就是
 * `connection refused`。这正是本次排查的原始症状之一。
 *
 * ## 数据怎么来的（零额度，不启动任何容器）
 *
 * 直接向 registry 读镜像配置：token → manifest（含多架构）→ config blob，
 * 只取 `config.ExposedPorts`，**不下载任何层**。每个镜像几 KB。
 * 1578 个可部署模板里，784 个探到了确定的端口列表，其中 17 个与模板声明不符。
 *
 * ## 为什么不是「照 ExposedPorts 第一个就改」
 *
 * 因为 ExposedPorts 是**镜像作者声明的候选**，不一定是入口：
 *
 *   · `traefik` 暴露 80，但它的 dashboard 在 `--api.insecure` 下的 8080；
 *   · `cloudreve` 暴露 443/5212/6888，实际 Web 入口是 5212，443 要证书；
 *   · `otel/opentelemetry-collector` 暴露 4317/4318（OTLP），8888 是它自己的
 *     metrics 端点 —— 模板写 8888 反而可能是对的；
 *   · `nginx-rtmp` 暴露 1935（RTMP 协议），80 才是 HTTP 界面。
 *
 * 所以这张表**只收人工确认过的**：要么是「模板端口在镜像的暴露列表里完全不存在、
 * 而另一个端口唯一合理」的情形，要么是官方文档写明的入口端口。宁可不改，
 * 也不把一个能用的模板改坏 —— 改错的代价和原来一样，还会让人以为修过了。
 *
 * 复查方式：`node scripts/probe-ports.mjs` 会重新读一遍镜像元数据并打印差异。
 */

/**
 * 模板 code → 正确的对外端口。
 * 只列**确认**的；未列出的表示保持模板原样。
 */
export const PORT_OVERRIDES = new Map([
  // —— 模板端口在镜像暴露列表里不存在，且只暴露一个端口，目标唯一 ——
  ['B2NRVK', 8000],   // wger：模板写 80，镜像只暴露 8000
  ['SX7RWH', 8765],   // SolidInvoice：模板写 80，镜像只暴露 8765
  ['VZMPHJ', 8765],   // SolidInvoice（另一条目）
  ['QNE02O', 80],     // Mazanoke：模板写 3474，镜像只暴露 80
  ['5BY3N0', 80],     // Mazanoke（另一条目）
  ['SZ17UB', 8000],   // Chibisafe：模板写 8001，镜像只暴露 8000
  ['A839E9', 3002],   // Rybbit client：模板写 3000，镜像只暴露 3002
  ['I7WPY5', 8080],   // Leantime：模板写 80，镜像暴露 8080 + 9000（9000 是内部）
  ['MB167D', 80],     // Poznote：模板写 8040，镜像暴露 80 + 9000
  ['4U36WX', 80],     // Poznote（另一版本）

  // —— 以下**故意不改**，附理由，避免以后有人「顺手修」 ——
  // FFCM60 Traefik        模板 8080 = dashboard（需 --api.insecure），80 是入口，
  //                       选哪个取决于用户要访问什么，保持原样。
  // E7E45J / TP40XP Firecrawl  8080 是 API，3002 是 playwright 服务，模板可能有意指 3002。
  // DOT1PH Cloudreve      5212 是 Web，443 需证书；模板写 5210 仍有疑问，保持原样。
  // Z07UW5 OpenTelemetry   8888 是 collector 自身 metrics，模板写它可能是对的。
  // 6MNGFI Nginx RTMP     80 是 HTTP 界面、1935 是 RTMP，都要，保持原样。
  // 8Q8LIU LangFlow       7860 是旧版默认，8080 是新版；模板写 7860 仍可访问，保持原样。
])

/**
 * 给一个模板改正端口；没有覆盖时原样返回。
 * @param {string} code
 * @param {number[]} ports
 * @returns {number[]}
 */
export function applyPortOverride(code, ports) {
  const fixed = PORT_OVERRIDES.get(code)
  if (fixed === undefined) return ports
  return [fixed]
}
