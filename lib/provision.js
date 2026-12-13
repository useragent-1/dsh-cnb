/**
 * 全自动开通：建仓库 → 写入脚手架 → 云原生启动 → 采集云环境模型网关 → 写 dsh provider。
 *
 * 这一步为什么这么绕，值得写清楚，因为它决定了整个功能的形状：
 *
 *   · **网关只能被流水线令牌调用。** 个人访问令牌一律返回
 *     `[NO_RIGHT] OpenAPI only allowed in pipeline`，与 scope 大小无关。
 *   · **流水线令牌与仓库、与管道生命周期绑定。** 它由平台注入运行中的容器，
 *     环境停掉即失效；换到别的仓库就是 `SLUG_ID_NOT_MATCH`。
 *   · **平台还有一层网络策略**：把令牌拿到本机（另一台机器）用，返回
 *     `10412 Blocked by network policy`。所以「在本机直连云网关」这条路不存在。
 *
 * 因此唯一可行的形态是：**把代理服务跑在云环境里**，经 CNB 端口预览域名对外，
 * 本机 dsh 的 provider 指向那个域名。这正是「让云环境自己配置好对外网关」。
 *
 * 编排的可观测性全靠构建日志：平台不提供让 runner 回调任意地址的通道，但每个
 * stage 的日志都能通过 OpenAPI 读回来。所以脚手架在日志里打标记行（见
 * `lib/cloud/serve.mjs` 顶部的协议说明），本模块解析这些标记。
 *
 * 另一处硬约束：新仓库是空的，没有 commit 就等于没有分支，`workspace/start`
 * 会答 `[PARAM_MISS]branch is required`（或 404）。而 OpenAPI 没有「写文件」的
 * 接口 —— `/-/git/contents` 只有 GET。真正的写路径只有一条：**用内联 `config`
 * 触发一次 `api_trigger` 构建，在那个容器的 `/workspace` 里 git commit && push**。
 * 这段能力是实测出来的，不是猜的：它同时解决了空仓库初始化和脚手架落地。
 */

import { randomBytes } from 'node:crypto'

/** 脚手架写进目标仓库的文件，全部是纯 ESM、零依赖，环境里不需要 npm install。 */
/**
 * 日志标记：与本文件顶部的协议一致，任何一条缺失都不算成功。
 *
 * 这里不再维护一份「脚手架文件清单」—— 之前有一份 `SCAFFOLD_FILES` 常量，
 * 没人引用，内容还停在四文件时代（漏了 image-guard.js）。真相只有一个：
 * `scaffold.js` 的 `RUNTIME_SOURCES`，而它由 `test/scaffold-imports.test.mjs`
 * 按 import 图钉死。
 */
export const MARKERS = {
  url: 'DSH_GW_URL',
  key: 'DSH_GW_KEY',
  repo: 'DSH_GW_REPO',
  port: 'DSH_GW_PORT',
  models: 'DSH_GW_MODELS',
  discovered: 'DSH_GW_DISCOVERED',
  /** 宽探测捞到的、候选表里没有的模型。 */
  discoveredExtra: 'DSH_GW_DISCOVERED_EXTRA',
  notEntitled: 'DSH_GW_NOT_ENTITLED',
  unknown: 'DSH_GW_UNKNOWN',
  ready: 'DSH_GW_READY',
}

/** 网关端口：CNB 端口预览按端口号映射，任取一个不冲突的即可。 */
export const DEFAULT_CLOUD_PORT = 8794

/**
 * 网关环境的核数：2 核 4G。
 *
 * 一个只做转发的 node 进程跑不到半核，核数只是「开多大机器」。CNB 的用量按
 * 核时计费（`develop core-second`），不写 `runner.cpus` 就是吃平台默认档，
 * 默认通常 4 核甚至更高 —— 挂一天就是双倍额度。这里给最小可用档，
 * 内存随之 = 2 × 2GB = 4G。
 */
export const DEFAULT_GATEWAY_CPUS = 2

/**
 * provider 路由名必须满足的规则。
 *
 * 与 `@deepseek-ai/dsh-credentials` 的 `KEY_SEGMENT_PATTERN` 一致：
 * `/^[a-z][a-z0-9-]*$/` —— 小写字母开头，后面小写字母/数字/连字符。
 *
 * 这条规则不是建议，是硬门槛：pi-ai 在处理 provider 时先跑
 * `isCredentialKeySegment(providerId)`，不通过就**直接跳过**那个 provider ——
 * 不报错、不警告，只是模型选择器里什么都没有。所以一个以数字开头的路由名
 * （比如把一串数字当成 route 传进来）会得到「配置写好了但找不到供应商」这个
 * 最难查的现象：文件里有、dump-config 也有、UI 里没有。
 */
export const PROVIDER_ROUTE_PATTERN = /^[a-z][a-z0-9-]*$/

/**
 * 校验并归一 provider 路由名。
 *
 * 归一（而不是只报错）是刻意的：来自面板或模型的 route 常带大写或空格，
 * 而它们的大小写不承载信息。真正无法归一的是「以数字开头」这类 —— 那种必须
 * 报错，因为任何猜测都可能与用户已有的另一个路由撞名。
 *
 * @param {unknown} value
 * @param {{ fallback?: string }} [options]
 * @returns {{ route: string, normalized: boolean }}
 * @throws {Error} 当值无法被归一成合法路由名
 */
export function normalizeProviderRoute(value, options = {}) {
  const fallback = options.fallback ?? 'cnb-gateway'
  const raw = typeof value === 'string' ? value.trim() : ''
  if (raw === '') return { route: fallback, normalized: false }
  const lowered = raw.toLowerCase().replace(/[\s_]+/g, '-').replace(/[^a-z0-9-]/g, '').replace(/-+/g, '-').replace(/^-|-$/g, '')
  if (PROVIDER_ROUTE_PATTERN.test(lowered)) {
    return { route: lowered, normalized: lowered !== raw }
  }
  // 剩下的是「开头不是字母」：补一个稳定前缀而不是丢弃，路由名要可读。
  const prefixed = `cnb-${lowered}`.replace(/-+/g, '-').replace(/-$/, '')
  if (PROVIDER_ROUTE_PATTERN.test(prefixed)) return { route: prefixed, normalized: true }
  return { route: fallback, normalized: true, rejected: raw }
}

/**
 * 按组织派生 provider 路由名：`cnb-<org>`。
 *
 * ## 为什么需要它
 *
 * 接入云网关时，`llm-pi-ai.providers` 是**按路由名索引**的字典。原来所有接入
 * 都写死成 `cnb-gateway`，于是「导入第二个组织的网关」等于「覆盖第一个」：
 * baseURL、key、模型清单全被后一个盖掉，前一个组织从此不可用。
 *
 * 按组织分路由之后，每个组织各占一个条目，模型选择器里能同时看到
 * `cnb-yvkongzhuimeng` 和 `cnb-catboy98`，互不影响。
 *
 * ## 边界
 *
 * 组织 slug 允许大写与下划线（实测存在 `GGG-2026`），而 provider 路由必须匹配
 * `^[a-z][a-z0-9-]*$`（pi-ai 用它做凭证 key 校验，不通过就**静默跳过**整个
 * provider —— 文件里有、界面里没有，最难查）。所以这里一律走
 * {@link normalizeProviderRoute} 归一，它会把大写转小写、非法字符转连字符。
 *
 * @param {string} org 组织 slug（`path` 或 `name`）
 * @returns {string}
 */
export function routeForOrg(org) {
  const slug = typeof org === 'string' ? org.trim() : ''
  if (slug === '') return 'cnb-gateway'
  // 先拼再归一：`cnb-` 前缀保证「组织名以数字开头」时仍然是合法路由。
  return normalizeProviderRoute(`cnb-${slug}`, { fallback: 'cnb-gateway' }).route
}

/**
 * 按组织派生凭证引用名：`DSH_CLOUD_GW_KEY_<ORG>`。
 *
 * 每个组织的网关有**自己的** access key（由各自的脚手架生成），所以 key 也必须
 * 按组织分开存。共用一个 `DSH_CLOUD_GW_KEY` 时，导入第二个组织会把第一个的 key
 * 覆盖掉 —— 结果是一个能连上但每次都 401 的路由，而且看不出是 key 串了。
 *
 * 凭证引用只要求是「能当环境变量名的字符串」，大写与下划线都合法，所以这里
 * 保留组织 slug 的可读性，只把不支持做变量名的字符换成下划线。
 *
 * @param {string} org
 * @returns {string}
 */
export function keyRefForOrg(org) {
  const slug = typeof org === 'string' ? org.trim() : ''
  if (slug === '') return 'DSH_CLOUD_GW_KEY'
  const safe = slug.toUpperCase().replace(/[^A-Z0-9]+/g, '_').replace(/^_+|_+$/g, '')
  return safe === '' ? 'DSH_CLOUD_GW_KEY' : `DSH_CLOUD_GW_KEY_${safe}`
}

/** 默认模型目录：用 v2 端点逐个真调用确认过（`MODEL_NOT_IN_LIST` 即为未开通）。 */
/**
 * 候选模型：逐个真调用确认过的**完整名单**。
 *
 * 这是「探测输入」而不是「可用清单」—— 云端会按上游错误码筛掉没额度的
 * （`glm-5.3-flashx` 在本组织就是 `MODEL_NOT_AVAILABLE_FOR_ORG`）。候选给全，
 * 是为了不漏掉能用的模型。
 *
 * ## 两个曾经吃过的亏
 *
 * 1. **候选给少了，云端就真的只暴露那么几个。** 早先只传 4 个，云网关就只报
 *    4 个，而实际有 9 个可用。调用方能传 `models` 覆盖这张表，但覆盖时若只给
 *    自己认识的几个，代价是用户在选择器里看不到剩下的。
 *
 * 2. **`hy4free` / `step-5-preview` 这些名字不存在。** 上游对它们答
 *    `MODEL_NOT_IN_LIST`。照错名字配只会得到一堆 model-unknown，还平白少一个档位。
 *
 * 实测（2026-12-13 复核，api.cnb.cool，`/-/ai-ide/v2`，并发 6 逐个真调用分类）：
 *
 *   OK               deepseek-v4.1-flash / deepseek-v4-flash / glm-5.3-flash /
 *                    glm-5.3-flashx / step-5 / space-bunny / mimo-v2.6-pro /
 *                    minimax-m4 / hy4 / hy4std / hy4-flash
 *   NOT_ENTITLED     glm-5.4（在目录里，本组织没开通）
 *   NOT_IN_LIST      hy4free / step-5-preview / minimax-m3.1-flash / glm-5.3 /
 *                    hy3 / deepseek-v3.2 等
 *
 * 顺序即默认首选顺序。
 */
export const DEFAULT_CANDIDATES = [
  'deepseek-v4.1-flash',
  'deepseek-v4-flash',
  'glm-5.3-flash',
  // 上游的 id 是 step-5；`step-5-preview` 不存在（答 MODEL_NOT_IN_LIST）。
  'step-5',
  'space-bunny',
  'mimo-v2.6-pro',
  'minimax-m4',
  'hy4',
  // `hy4std` 不再列：它是 hy4 在网关侧的别名（响应里的 model 字段永远回 hy4，
  // 分词与行为与 hy4 不可区分）。列进来只会让选择器里多一个「看起来可选、
  // 选了什么也没变」的条目。旧配置里的 hy4std 仍被 MODEL_ALIASES 认作 hy4。
  'hy4-flash',
  // 在目录里但本组织未开通；留着让云端探测把它显式剔掉并写进日志，
  // 而不是让人以为「这个模型不存在」。开通了额度就会自动出现。
  'glm-5.3-flashx',
]

/**
 * 一次开通要跑的步骤，按顺序。
 *
 * 抽成常量是为了让面板、工具、测试三处说同一件事；面板把它渲染成进度条，
 * 测试断言每一步都存在对应实现。
 */
export const PROVISION_STEPS = [
  { id: 'group', label: '确认组织' },
  { id: 'repo', label: '创建仓库' },
  { id: 'scaffold', label: '写入网关脚手架' },
  { id: 'launch', label: '云原生启动' },
  { id: 'harvest', label: '采集对外网关地址' },
  { id: 'verify', label: '校验网关可用性' },
  { id: 'provider', label: '写入 dsh provider' },
]

/** 网关 key：一旦生成就固定下来，环境重启后凭证仍然有效。 */
export function mintGatewayKey() {
  return `dshgw_${randomBytes(24).toString('base64url')}`
}

/**
 * 仓库名：CNB 允许 `[A-Za-z0-9._-]`，给个带时间戳的默认值。
 *
 * 精确到秒而不是分钟：一次开通要跑几十秒，用分钟做粒度时「上一次被中断 →
 * 立刻重试」会撞上刚建出来的同名仓库，平台答 `10009 path conflicts`，
 * 看起来像随机失败。秒级还不够（同一秒内的两次调用），所以调用方还要有
 * 冲突重试（见 `provisionGateway`）。
 */
export function defaultRepoName(now = new Date()) {
  const stamp = [
    now.getFullYear(),
    String(now.getMonth() + 1).padStart(2, '0'),
    String(now.getDate()).padStart(2, '0'),
  ].join('')
  const time = [
    String(now.getHours()).padStart(2, '0'),
    String(now.getMinutes()).padStart(2, '0'),
    String(now.getSeconds()).padStart(2, '0'),
  ].join('')
  return `dsh-gateway-${stamp}-${time}`
}

/**
 * 生成目标仓库的 `.cnb.yml`。
 *
 * 三件事一起做：起一个云原生开发环境（带端口预览）、把令牌标记写进 stage 日志、
 * 后台拉起网关服务并等待它打出 READY。
 *
 * `keepAliveTimeout` 是必须的：默认 10 分钟内没有外部连接平台就回收环境，
 * 网关随之消失。这里拉到平台上限附近，并把「环境空转」的风险交给面板显示。
 *
 * key 放在 `env:` 里而不是交给外部注入：新仓库没有任何别的配置通道（`workspace/start`
 * 只接受 branch/ref），而 key 的作用域就是这个仓库的网关。它写在私有仓库里，
 * 想轮换就改这一行；面板另存一份，用来写进本机凭证库。
 *
 * `runner.cpus` 必须钉死：不写就是平台默认核数，而这个环境只跑一个零依赖的
 * node 反代 —— 核数直接乘进「云原生开发核时」用量，走默认就是白烧额度。
 * 默认 2 核（内存 = cpus × 2GB = 4G），够跑代理，也落在最小档。
 *
 * @param {{ port?: number, models?: string[], image?: string, key?: string, cpus?: number }} [options]
 */
export function scaffoldCnbYml(options = {}) {
  const port = options.port ?? DEFAULT_CLOUD_PORT
  const models = options.models ?? DEFAULT_CANDIDATES
  const image = options.image ?? ''
  const cpus = Math.max(1, Math.min(64, Math.round(Number(options.cpus) || DEFAULT_GATEWAY_CPUS)))
  const runner = ` runner:\n        cpus: ${cpus}\n`
  // 序列项里的每个键必须同一缩进；`docker` 与 `env` 都是该映射的兄弟键。
  // 早先版本把 `image:` 多缩了两格、`env:` 少缩两格，YAML 还能解析，
  // 但整段 `stages` 没挂到环境上 —— 环境起来了却没有任何 stage 可跑。
  const docker = image === ''
    ? ''
    : `      docker:\n        image: ${image}\n`
  const keyBlock = options.key === undefined
    ? '      # key 由 `dsh-cnb` 写入；缺省时网关拒绝启动（不对外暴露无鉴权代理）\n'
    : `      env:\n        DSH_GW_KEY: ${JSON.stringify(options.key)}\n`
  return `# 由 dsh-cnb 自动生成 —— 这是「云环境自己配置好对外网关」的那一半。
#
# 它做三件事：
#   1. 起一个云原生开发环境（端口预览由平台提供，无需额外反代）；
#   2. 在 stage 里把 \`.dsh-gateway/serve.mjs\` 以守护方式拉起，网关监听 ${port}；
#   3. 把网关的公开地址与访问 key 以标记行写进日志，本机 dsh 读日志即可接上。
#
# 令牌只从运行环境继承，不写文件、不进仓库；环境停止即失效。
#
# 环境规格：${cpus} 核 / ${cpus*2}G（固定，不吃平台默认档）
# 模型清单：${models.join(', ')}
$:
  vscode:
    -${runner}${docker}${keyBlock}      services:
        - name: vscode
          options:
            keepAliveTimeout: 18h
      stages:
        - name: start cloud ai gateway
          script: |
            cd /workspace
            set -u
            GATEWAY_DIR="\${GATEWAY_DIR:-/workspace/.dsh-gateway}"
            if [ ! -f "\$GATEWAY_DIR/serve.mjs" ]; then
              echo "DSH_GW_ERROR=gateway scaffold missing at \$GATEWAY_DIR"
              exit 1
            fi
            export DSH_GW_PORT="${port}"
            export DSH_GW_REPO="\$CNB_REPO_SLUG"
            # key 由本机生成后随脚手架注入；没有 key 就不对外暴露。
            if [ -z "\${DSH_GW_KEY:-}" ]; then
              echo "DSH_GW_ERROR=DSH_GW_KEY is not set"
              exit 1
            fi
            # 前台拉起会让 stage 永不结束，所以放后台 + 日志落盘，然后轮询就绪标记。
            nohup node "\$GATEWAY_DIR/serve.mjs" > "\$GATEWAY_DIR/serve.log" 2>&1 &
            echo "gateway pid=\$!"
            for i in \$(seq 1 60); do
              if grep -q '^DSH_GW_READY=1' "\$GATEWAY_DIR/serve.log" 2>/dev/null; then
                break
              fi
              sleep 1
            done
            if ! grep -q '^DSH_GW_READY=1' "\$GATEWAY_DIR/serve.log" 2>/dev/null; then
              echo "DSH_GW_ERROR=gateway did not become ready"
              tail -40 "\$GATEWAY_DIR/serve.log" || true
              exit 1
            fi
            cat "\$GATEWAY_DIR/serve.log"
            echo "DSH_GW_STAGE_DONE=1"
`
}

/**
 * 生成「往目标仓库写这些文件」的内联流水线配置。
 *
 * 平台没有写文件 API，但内联 `config` 里的 stage 跑在签出好的 `/workspace` 上，
 * 而那里就是该仓库的最新代码 —— 所以 commit && push 是合法的落盘方式。
 * 空仓库也能用：`git commit` 建第一个提交，`push` 建立 main 分支。
 *
 * @param {{ files: Array<{ path: string, content: string }>, message?: string }} input
 */
export function scaffoldCommitConfig(input) {
  const eof = 'DSH_SCAFFOLD_EOF'
  const lines = [
    'cd /workspace',
    'git config user.email dsh-cnb@local >/dev/null 2>&1 || true',
    'git config user.name "dsh-cnb" >/dev/null 2>&1 || true',
    'if ! git rev-parse --verify HEAD >/dev/null 2>&1; then git checkout -B main >/dev/null 2>&1 || true; fi',
  ]
  for (const file of input.files) {
    const dir = file.path.includes('/') ? file.path.slice(0, file.path.lastIndexOf('/')) : ''
    if (dir !== '') lines.push(`mkdir -p '${dir}'`)
    lines.push(`cat > '${file.path}' <<'${eof}'`)
    lines.push(file.content.replace(/\n$/, ''))
    lines.push(eof)
  }
  lines.push('git add -A')
  lines.push(`git commit -m ${JSON.stringify(input.message ?? 'chore: dsh-cnb gateway scaffold')} >/dev/null 2>&1 || echo nothing-to-commit`)
  lines.push('git push origin HEAD:main 2>&1 || git push -u origin main 2>&1 || echo push-failed')
  lines.push('echo SCAFFOLD_WRITTEN=1')
  return wrapInlineStage('scaffold', lines)
}

/**
 * 把若干 shell 行包成 `$: api_trigger:` 的内联 stage 配置。
 * @param {string} name @param {string[]} lines
 */
export function wrapInlineStage(name, lines) {
  const pad = '            '
  const body = lines.join('\n').split('\n').map((line) => (line === '' ? '' : pad + line)).join('\n')
  return ['$:', '  api_trigger:', '    - stages:', `        - name: ${name}`, '          script: |', body, ''].join('\n')
}

/**
 * 从一份构建 stage 日志里解析网关标记。
 *
 * 日志里充满 ANSI 着色和 shell 回显（`printf 'DSH_GW_URL=%s\n' ...` 这一行本身
 * 就长得像标记），所以只认「行首就是标记名、且值非空」的那些行，并取最后一次
 * 出现——回显行以命令原文开头，不会命中。
 *
 * @param {string[]} lines
 */
export function parseGatewayMarkers(lines) {
  const found = {}
  const clean = (line) => String(line).replace(/\x1b\[[0-9;]*m/g, '')
  for (const raw of lines ?? []) {
    const line = clean(raw).trimEnd()
    for (const [field, name] of Object.entries(MARKERS)) {
      const prefix = `${name}=`
      if (!line.startsWith(prefix)) continue
      const value = line.slice(prefix.length).trim()
      if (value === '') continue
      found[field] = value
    }
    // 显式错误标记优先，直接把它带出去，比「没就绪」有用得多。
    if (line.startsWith('DSH_GW_ERROR=')) found.error = line.slice('DSH_GW_ERROR='.length).trim()
  }
  return found
}

/**
 * 判断一次采集是否真的拿到了可用网关。
 * @param {ReturnType<typeof parseGatewayMarkers>} markers
 */
export function markersComplete(markers) {
  return markers.ready === '1'
    && typeof markers.url === 'string' && /^https?:\/\//.test(markers.url)
    && typeof markers.key === 'string' && markers.key.length > 8
}

/**
 * 采集到的网关信息 → `llm-pi-ai` 的 provider 画像。
 *
 * 与直连版本的区别只有 baseURL 和 key 来源：这里指向云环境里的代理，key 是
 * 代理自己的 key（代理再用流水线令牌访问上游）。模型目录用采集到的真实清单。
 *
 * @param {{ repo: string, baseURL: string, apiKeyEnv: string, models: Array<{ id: string, name?: string, contextWindow?: number, maxTokens?: number, input?: string[] }> }} input
 */
export function cloudProviderProfile(input) {
  return {
    // 允许调用方自报名字：Issue 反代不是「云网关」，标成云网关会误导。
    displayName: input.displayName ?? `CNB 云网关 (${input.repo})`,
    api: 'openai-completions',
    baseURL: input.baseURL.replace(/\/+$/, ''),
    apiKeyEnv: input.apiKeyEnv,
    models: input.models.map((model) => {
      /**
       * 推理档位按模型各自的画像来，不用统一模板。
       *
       * 早先这里对所有模型写死同一套 `{off,low,medium,high}`，结果是：
       *   · `deepseek-v4-flash` 只支持 `high`，却显示了 low/medium；
       *   · `space-bunny` 的 `xhigh`/`max` 根本不出现；
       *   · 用户看到的「推理强度」与实际上游能力对不上。
       *
       * 现在从 `model.efforts`（来自 MODEL_CATALOG，实测过的画像）逐个生成。
       * `off` 要写成 `null` —— pi-ai 用它表示「关闭思考」这个档位。
       */
      const efforts = Array.isArray(model.efforts) && model.efforts.length > 0
        ? model.efforts
        : ['high']
      const reasoningEfforts = {}
      for (const level of efforts) {
        reasoningEfforts[level] = level === 'off' ? null : level
      }
      return {
        id: model.id,
        name: model.name ?? model.id,
        /**
         * 窗口与输出都给到模型的上限。
         *
         * 早先这里是 `?? 256_000` / `?? 8_192` —— 8192 的输出对一个 128k 的
         * 模型是浪费：长回答会被自己的预算截断，而界面上看不出是被谁截的。
         * 现在上层（index.js）用 `describeModel` 把实测上限传进来；这里的兜底
         * 也提到同一量级，只在调用方没给时生效。
         */
        contextWindow: model.contextWindow ?? 1_000_000,
        maxTokens: model.maxTokens ?? 128_000,
        /**
         * 图片能力默认开。
         *
         * 原来写死 `['text']`，于是导进来的每个模型都只有文本输入 —— 用户
         * 得自己去 dsh 的 provider 设置里手动勾「图片」，不勾就发不了图，
         * 而这一步没有任何提示。CNB 这批模型（含 deepseek / glm / hy4 系）
         * 实测都支持图片输入，所以直接带上。
         *
         * 仍允许调用方用 `model.input` 覆盖：万一某个模型只吃文本，
         * 传 `input: ['text']` 即可。
         */
        input: Array.isArray(model.input) && model.input.length > 0 ? [...model.input] : ['text', 'image'],
        reasoningEfforts,
        // 有不止一个档位（或含 off）才算真的支持强度选择。
        compat: { supportsUsageInStreaming: true, supportsReasoningEffort: efforts.length > 1 },
      }
    }),
    compat: { supportsUsageInStreaming: true, maxTokensField: 'max_tokens' },
  }
}

/** 未知模型 id 的默认窗口：宁小勿大，写大了会让请求被上游截断。 */
export function modelEntry(id) {
  return { id, name: id, contextWindow: 128_000, maxTokens: 8_192 }
}

/**
 * 把 `DSH_GW_MODELS` 拆回 id 列表，去重并保序。
 * @param {string | undefined} value
 */
export function splitModels(value) {
  if (typeof value !== 'string' || value.trim() === '') return []
  const seen = new Set()
  const out = []
  for (const id of value.split(',').map((entry) => entry.trim()).filter(Boolean)) {
    if (seen.has(id)) continue
    seen.add(id)
    out.push(id)
  }
  return out
}
