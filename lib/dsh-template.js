import { runnerCpus } from './cpu.js'

/**
 * 内置「DSH Agent」部署模板：把一个**预配置好的 DeepSeek Harness Web** 部署到
 * CNB 云仓库里，开箱即用：
 *
 *   · 每次启动都是新的 DSH 环境：先清掉旧的 profile / 会话 / 凭证 / 插件记录，
 *     避免旧 provider（如 hy4std）被带进来；
 *   · 环境内跑一个本机 CNB AI 网关（127.0.0.1:8794，复用生产 `GatewayProxy`），
 *     令牌取平台注入的 `CNB_TOKEN` —— 不落盘、不写进仓库配置、不进日志；
 *   · DSH 以 `--profile web` 启动，`llm-pi-ai` 预置目录模型并指向本机网关；
 *   · 安装 pnpm 并加入 DSH 的 PATH：DSH 自带的插件管理器靠 pnpm 执行
 *     `view` / `add`，只装 DSH 的环境里没有 pnpm，添加插件会报 spawn pnpm ENOENT；
 *   · 入口就是 DSH 自己监听的 8801 端口（经 CNB 端口预览域名对外），
 *     流水线把 DSH 的登录 token 以 `MARKET_DSH_TOKEN=` 带回本机，
 *     面板据此拼出「免 token 直接打开」的 `?token=` 链接。
 *
 * 为什么不用反代 / 自写 launcher：
 *   · DSH 自带 `--public-url` / `--trusted-host` / `?token=` 登录流程，
 *     绑容器具体 IP（不能是 0.0.0.0，DSH 明确拒绝 wildcard）后，
 *     CNB 端口预览可以直接打进来，`?token=` 会 303 + Set-Cookie；
 *   · 少一个进程，少一层鉴权，少一处能泄漏令牌的环节。
 *
 * 为什么 `.cnb.yml` 里是 gzip+base64 内嵌：
 *   · 网关那 4 个模块源码 ~90KB，直接写进 stage script 会超过平台单个 argv
 *     的长度上限（本机实测 ~131KB）；压一遍后总脚本仍在安全线内；
 *   · 同时保证云端跑的就是本插件当前这份代码（而不是另抄一份）。
 *
 * 本模块是纯函数 + 零依赖 ESM：不读网络、不读磁盘，可离线 import 并断言。
 */
import { gzipSync } from 'node:zlib'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { DEFAULT_MODEL_ID, GATEWAY_MODEL_IDS, describeModel, highestEffort, orderEfforts, reasoningEffortMap, MODEL_CHOICES } from './model-catalog.js'

const here = dirname(fileURLToPath(import.meta.url))

/** 模板在目录里的 code（固定，面板/接口都靠它识别）。 */
export const DSH_TEMPLATE_CODE = 'DSH-AGENT'
/** 面板与接口共用的名称。 */
export const DSH_TEMPLATE_NAME = 'DSH Agent'
/** DSH Web 入口端口（也是唯一的对外端口）。 */
export const DSH_WEB_PORT = 8801
/** 环境内本机 CNB 网关端口（只绑回环，不对外）。 */
export const DSH_GATEWAY_PORT = 8794
/** 默认模型与默认推理档位。 */
export const DSH_DEFAULT_MODEL = DEFAULT_MODEL_ID
export const DSH_DEFAULT_EFFORT = 'max'
/** DSH 版本：锁定，避免上游发新版把模板的配置格式/行为带偏。 */
export const DSH_PACKAGE = '@deepseek-ai/dsh@0.3.0-rc.5'
/** npm 镜像：按顺序试，第一个通就用（都在 CNB 公网环境里实测可达）。 */
export const DSH_NPM_REGISTRIES = ['https://mirrors.tencent.com/npm/', 'https://registry.npmjs.org', 'https://registry.npmmirror.com']
export const DSH_MODELS = GATEWAY_MODEL_IDS
/** profile 里的 provider 路由名。 */
export const DSH_PROVIDER = 'cnb'
/** 环境变量名：网关 key（值随部署生成，写进仓库 .cnb.yml 的 env，不落本机公开文件）。 */
export const DSH_KEY_ENV = 'DSH_GW_KEY'
/** 环境内工作目录（相对仓库根）。 */
export const DSH_DIR = '.market/dsh-agent'

/** 模型展示名：取 MODEL_CHOICES 的 label（没有就用 id）。 */
function modelLabel(id) {
  return MODEL_CHOICES.find((choice) => choice.id === id)?.label ?? id
}

/**
 * 模板内置模型的元数据（面板、README、`/v1/models` 用）。
 * 图片输入全开；档位与上下文/输出窗口取自 `MODEL_CATALOG`（与当前环境一致）。
 */
export function dshModels(ids = DSH_MODELS) {
  const list = Array.isArray(ids) && ids.length > 0 ? ids : DSH_MODELS
  return list.map((id) => {
    const info = describeModel(id)
    return {
      id,
      label: modelLabel(id),
      name: info.name,
      efforts: orderEfforts(info.efforts),
      defaultEffort: highestEffort(id),
      contextWindow: info.contextWindow,
      maxTokens: info.maxTokens,
      vision: true,
    }
  })
}

/** 模板元信息（`market.detail` 的 `dshMeta`）。 */
export function dshMeta() {
  return {
    webPort: DSH_WEB_PORT,
    gatewayPort: DSH_GATEWAY_PORT,
    defaultModel: DSH_DEFAULT_MODEL,
    defaultEffort: DSH_DEFAULT_EFFORT,
    models: dshModels(),
  }
}

/**
 * 目录条目（`market.list` / `findTemplate` 用）。
 *
 * 与普通 Zeabur 模板不同：它是插件自带的（`kind: 'cnb-repo'` 之外的第三种来源），
 * 所以 `readCatalog()` 会把它注入 items；`dshTemplate: true` 是路由到
 * `deployDshTemplateNow` 的唯一判据。
 */
export function dshCatalogRow() {
  return {
    c: DSH_TEMPLATE_CODE,
    n: DSH_TEMPLATE_NAME,
    kind: 'template',
    dshTemplate: true,
    g: ['Agent', 'DSH', 'AI', 'CNB'],
    cnbCat: 'AI-Agent',
    d: 0,
    ic: '',
    z: `预配置的 DeepSeek​ Harness Web：内置本机 CNB 网关与 ${DSH_MODELS.length} 个模型（每个模型独立推理档位、图片输入全开），部署后直接给出免 token 的打开链接。`,
    e: '',
    v: [],
    s: [],
    languages: '',
    forks: 0,
    site: '',
    runMode: 'normal',
  }
}

/**
 * DSH profile 的 `cordis.patch.yml` 文本（块风格 YAML，`--dump-config` 已验证）。
 *
 * 注意：
 *   · 每个模型都显式声明 `reasoningEfforts` —— DSH 的 schema 要求至少一个非 off
 *     档位；`off: null` 是合法的「关掉思考」；
 *   · `input: [text, image]` 两行都写，pi-ai 才会开放贴图入口；
 *   · key 用 `apiKeyEnv: DSH_GW_KEY` 引用环境变量，**不**内联明文；DSH 启动时
 *     的 process 层环境就是 stage 里 export 的那个值；
 *   · `compat.supportsReasoningEffort: true` 时 pi-ai 才会向网关发 `reasoning_effort`。
 *
 * @param {{ keyEnv?: string, provider?: string, models?: string[], defaultModel?: string, defaultEffort?: string, displayName?: string }} [options]
 */
export function dshProfilePatch(options = {}) {
  const keyEnv = options.keyEnv ?? DSH_KEY_ENV
  const provider = options.provider ?? DSH_PROVIDER
  const defaultModel = options.defaultModel ?? DSH_DEFAULT_MODEL
  const defaultEffort = options.defaultEffort ?? DSH_DEFAULT_EFFORT
  const displayName = options.displayName ?? 'CNB 网关（模板预配置）'
  const models = Array.isArray(options.models) && options.models.length > 0 ? options.models : DSH_MODELS
  const lines = []
  lines.push('- id: agent-default-model')
  lines.push('  config:')
  lines.push(`    provider: ${provider}`)
  lines.push(`    model: ${defaultModel}`)
  lines.push(`    reasoningEffort: ${defaultEffort}`)
  lines.push('- id: llm-pi-ai')
  lines.push('  config:')
  lines.push('    providers:')
  lines.push(`      ${provider}:`)
  lines.push(`        displayName: ${displayName}`)
  lines.push('        api: openai-completions')
  lines.push(`        apiKeyEnv: ${keyEnv}`)
  lines.push(`        baseURL: http://127.0.0.1:${DSH_GATEWAY_PORT}/v1`)
  if (models.every(id => highestEffort(id))) lines.push(`        reasoning: ${defaultEffort}`)
  lines.push('        compat:')
  lines.push('          thinkingFormat: openai')
  lines.push('          supportsReasoningEffort: true')
  lines.push('          maxTokensField: max_tokens')
  lines.push('        models:')
  for (const model of dshModels(models)) {
    lines.push(`          - id: ${model.id}`)
    lines.push(`            name: ${model.label}`)
    lines.push(`            contextWindow: ${model.contextWindow}`)
    lines.push(`            maxTokens: ${model.maxTokens}`)
    lines.push('            input:')
    lines.push('              - text')
    lines.push('              - image')
    lines.push('            reasoningEfforts:')
    for (const [effort, wire] of Object.entries(reasoningEffortMap(model.id, model.efforts))) {
      lines.push(`              ${effort}: ${wire ?? 'null'}`)
    }
  }
  return lines.join('\n') + '\n'
}

/**
 * 环境内运行的网关入口（`.market/dsh-agent/gateway.mjs`）。
 *
 * 复用生产 `GatewayProxy`：流式透传、非流式聚合、11128/11288 修复阶梯、
 * 图片预处理都在里面；令牌取平台注入的 `CNB_TOKEN`，只存在于进程内存。
 */
export function dshGatewayScript() {
  return `/**
 * CNB AI 网关的本机代理（由 dsh-cnb DSH Agent 模板生成，复用生产模块）。
 *
 *   GET  /health                 开放，看进程是否起来
 *   GET  /v1/models              需要 key
 *   POST /v1/chat/completions    需要 key
 *
 * 令牌取 CNB_TOKEN（平台注入），不落盘、不进日志。
 */
import { GatewayProxy } from './gateway-proxy.js'
import { canonicalModelId } from './model-catalog.js'

const PORT = Number(process.env.AGENT_GW_PORT || ${DSH_GATEWAY_PORT})
const HOST = process.env.AGENT_GW_HOST || '127.0.0.1'
const KEY = (process.env.AGENT_GW_KEY || '').trim()
const TOKEN = (process.env.CNB_TOKEN || '').trim()
const REPO = (process.env.CNB_REPO_SLUG || '').trim()
const API = (process.env.CNB_API_ENDPOINT || 'https://api.cnb.cool').replace(/\\/+$/, '')
const MODELS = (process.env.AGENT_GW_MODELS || '${DSH_MODELS.join(',')}').split(',').map((id) => id.trim()).filter((id) => id !== '')

if (TOKEN === '') {
  console.error('[agent-gateway] CNB_TOKEN is missing: this gateway must run inside a CNB cloud environment')
  process.exit(1)
}
if (KEY === '') {
  console.error('[agent-gateway] AGENT_GW_KEY is missing: refusing to expose an unauthenticated proxy')
  process.exit(1)
}
if (REPO === '') {
  console.error('[agent-gateway] CNB_REPO_SLUG is missing: the gateway is repository-scoped')
  process.exit(1)
}

/** 去重（canonical id）：hy4std 与 hy4 是同一个模型，选单里只该出现一次。 */
const byCanonical = new Map()
for (const id of MODELS) {
  const key = canonicalModelId(id)
  if (!byCanonical.has(key)) byCanonical.set(key, id)
}
const catalog = [...byCanonical.values()]

const proxy = new GatewayProxy({
  port: PORT,
  host: HOST,
  apiKey: KEY,
  resolve: async () => ({ token: TOKEN, repo: REPO }),
  upstream: (repo, flavour) => API + '/' + repo + (flavour === 'v1' ? '/-/ai/chat/completions' : '/-/ai-ide/v2/chat/completions'),
  log: (line) => console.error('[agent-gateway] ' + line),
})
proxy.setModels(catalog)

await proxy.start()
console.error('[agent-gateway] ready on http://' + HOST + ':' + PORT + ' repo=' + REPO + ' models=' + catalog.length)

const keepAlive = setInterval(() => {}, 1 << 30)
const shutdown = () => {
  clearInterval(keepAlive)
  void proxy.stop().then(() => process.exit(0))
}
process.on('SIGTERM', shutdown)
process.on('SIGINT', shutdown)
`
}

/** DSH profile 的最小 `package.json`（与当前环境一致，只声明两个 bundle）。 */
export function dshProfilePackage() {
  return JSON.stringify({
    name: 'dsh-profile-web',
    private: true,
    dsh: { profile: { bundles: ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app'] } },
  }, null, 2) + '\n'
}

/**
 * 固定 DSH 登录 token 的源码补丁（`pin-token.cjs`）。
 *
 * DSH 的 launch token 默认每次启动随机生成，只打印在日志里。启动后 grep 日志
 * 拿 token 当然也行，但那样「日志没打印」与「token 是什么」就耦合了；直接给
 * `dsh-host-authentication-token` 注入一个 `DSH_WEB_TOKEN` 环境变量覆盖，token
 * 在部署时就确定，stage 打印标记也不依赖日志解析。
 */
export function dshTokenPatchScript() {
  return `// 由 dsh-cnb DSH Agent 模板生成：让 DSH 的 launch token 可由 DSH_WEB_TOKEN 固定。
// 目标包可能在顶层，也可能嵌套在 @deepseek-ai/dsh/node_modules 下，逐个找。
// 找不到目标文件或补丁已打过时安静退出（最坏情况退回从日志读 token）。
const fs = require('node:fs')
const path = require('node:path')
const root = __dirname
const candidates = [
  path.join(root, 'node_modules', '@deepseek-ai', 'dsh-host-authentication-token', 'lib', 'index.js'),
  path.join(root, 'node_modules', '@deepseek-ai', 'dsh', 'node_modules', '@deepseek-ai', 'dsh-host-authentication-token', 'lib', 'index.js'),
]
const anchor = 'function processLaunchToken(owner) {\\n'
const patch = '\\tconst forced = process.env.DSH_WEB_TOKEN;\\n\\tif (forced !== void 0 && forced !== \\"\\") return forced;\\n'
for (const file of candidates) {
  try {
    let text = fs.readFileSync(file, 'utf8')
    if (text.includes('process.env.DSH_WEB_TOKEN')) continue
    if (!text.includes(anchor)) continue
    text = text.replace(anchor, anchor + patch)
    fs.writeFileSync(file, text)
  } catch (error) {
    // try next candidate
  }
}
process.exit(0)
`
}

/**
 * 环境内安装 + 启动 DSH 的 setup 脚本（`.market/dsh-agent/setup.sh`）。
 *
 * 做七件事：
 *   1. 清掉旧的 DSH 运行记录（profile / 会话 / 凭证 / 插件状态），保证每次都是新的
 *      DSH 环境，不沿用旧 provider（例如历史配置里的 hy4std）；
 *   2. 起本机网关（零依赖，秒级）；
 *   3. 装 DSH（npm，装到 /workspace/.market/dsh-agent/node_modules；版本不符就重装）；
 *   4. 装 pnpm（npm，装到 $DIR 并软链进 $DIR/node_modules/.bin，已在 PATH 最前）：
 *      DSH 自带的插件管理器要靠 `pnpm view` / `pnpm add` 工作，只装 DSH 的环境里没有
 *      它，「添加插件」会直接报 spawn pnpm ENOENT；把 pnpm 固定在环境目录里，也
 *      不依赖宿主镜像预装；
 *   5. 写 profile（`$DSH_HOME/profiles/web/{package.json,cordis.patch.yml}`）；
 *   6. 给 `dsh-host-authentication-token` 打「固定 token」补丁；
 *   7. 起 DSH（绑容器具体 IP，不能用 0.0.0.0），等它监听并把 token 写到 /tmp/dsh-token。
 *
 * 依赖 stage 里已 export：`DSH_GW_KEY`、`DSH_PUBLIC_URL`、`DSH_BIND_HOST`、
 * `DSH_WEB_TOKEN`，以及平台注入的 `CNB_TOKEN`、`CNB_REPO_SLUG` 等。
 */
export function dshSetupScript() {
  return `#!/bin/bash
# 由 dsh-cnb DSH Agent 模板生成：清理旧记录 → 起网关 → 装 DSH/pnpm → 写 profile → 起 DSH → 输出 token。
set -u
DIR="\${DSH_AGENT_DIR:-/workspace/.market/dsh-agent}"
LOGS="$DIR/logs"
export PATH="$DIR/node_modules/.bin:$PATH"
export HOME="\${HOME:-/root}"
export DSH_HOME="\${DSH_HOME:-$HOME/.dsh}"
export AGENT_GW_PORT="${DSH_GATEWAY_PORT}"
export AGENT_GW_HOST="127.0.0.1"
export AGENT_GW_KEY="\${DSH_GW_KEY:-}"
export AGENT_GW_MODELS="\${DSH_MODELS:-${DSH_MODELS.join(',')}}"
export DSH_GW_KEY="\${DSH_GW_KEY:-}"
export DSH_PUBLIC_URL="\${DSH_PUBLIC_URL:-}"
export DSH_BIND_HOST="\${DSH_BIND_HOST:-127.0.0.1}"
export DSH_WEB_TOKEN="\${DSH_WEB_TOKEN:-}"
export CNB_API_ENDPOINT="\${CNB_API_ENDPOINT:-https://api.cnb.cool}"
mkdir -p "$LOGS" /workspace/.market

say() { echo "[dsh-agent] $*"; }
die() { echo "[dsh-agent] $*" >&2; exit 1; }

[ -n "\${DSH_GW_KEY:-}" ] || die "DSH_GW_KEY is missing: refusing to start"
[ -n "\${DSH_WEB_TOKEN:-}" ] || die "DSH_WEB_TOKEN is missing: refusing to start"
[ -n "\${CNB_TOKEN:-}" ] || say "WARN: CNB_TOKEN is missing — the gateway cannot call models outside a CNB cloud environment"

# 0) 新的 DSH 环境：清掉旧 profile / 会话 / 凭证 / 插件记录，避免旧 provider、旧会话、
#    旧插件安装记录被带进来。DSH_HOME 一定是非空绝对路径（上面给了默认值），删除前再兜一次底。
case "$DSH_HOME" in
  /?*) ;;
  *) die "DSH_HOME is not an absolute path: $DSH_HOME" ;;
esac
say "resetting old DSH records under $DSH_HOME"
rm -rf "$DSH_HOME/profiles/web" "$DSH_HOME/dsh-cnb" "$DSH_HOME/sessions" "$DSH_HOME/storages" "$DSH_HOME/attachments"
rm -f "$DSH_HOME/.credentials.yaml" "$DSH_HOME/cordis.patch.yml"
mkdir -p "$DSH_HOME/profiles/web"

# 1) 本机网关（零依赖，秒级）。
setsid nohup node "$DIR/gateway.mjs" > "$LOGS/gateway.log" 2>&1 < /dev/null &
say "gateway pid=$!"
for i in $(seq 1 30); do
  if curl -fsS -m 2 "http://127.0.0.1:${DSH_GATEWAY_PORT}/health" >/dev/null 2>&1; then
    say "gateway ready"
    break
  fi
  sleep 1
done
curl -fsS -m 2 "http://127.0.0.1:${DSH_GATEWAY_PORT}/health" >/dev/null 2>&1 || echo "[dsh-agent] WARN: gateway not ready yet (check $LOGS/gateway.log)"

# 2) 装 DSH（固定版本，递归依赖一起装到 $DIR）。
#    目录可能残留上次部署的旧版本（.market/ 被 .gitignore 忽略，环境复用时会留着）；
#    版本不一致就删掉旧 node_modules 重装，保证是「新的 DSH 环境」而不是旧版。
WANT_DSH_VERSION="${DSH_PACKAGE.split('@').pop()}"
HAVE_DSH_VERSION=""
if [ -x "$DIR/node_modules/.bin/dsh" ]; then
  HAVE_DSH_VERSION="$("$DIR/node_modules/.bin/dsh" --version 2>/dev/null | head -1 | tr -d '[:space:]')"
fi
if [ "$HAVE_DSH_VERSION" != "$WANT_DSH_VERSION" ]; then
  if [ -n "$HAVE_DSH_VERSION" ]; then
    say "old DSH \${HAVE_DSH_VERSION} found; replacing with \${WANT_DSH_VERSION}"
  fi
  rm -rf "$DIR/node_modules" "$DIR/package.json" "$DIR/package-lock.json"
  say "installing ${DSH_PACKAGE} ..."
  installed=0
  for REG in ${DSH_NPM_REGISTRIES.join(' ')}; do
    if (cd "$DIR" && npm install --no-audit --no-fund --loglevel=error --registry "$REG" ${DSH_PACKAGE} > "$LOGS/npm.log" 2>&1); then
      installed=1
      say "npm install ok via $REG"
      break
    fi
    say "npm install failed via $REG, trying next"
  done
  if [ "$installed" != "1" ]; then
    tail -25 "$LOGS/npm.log" >&2 || true
    die "npm install failed"
  fi
fi
[ -x "$DIR/node_modules/.bin/dsh" ] || die "dsh binary missing after npm install"
HAVE_DSH_VERSION="$("$DIR/node_modules/.bin/dsh" --version 2>/dev/null | head -1 | tr -d '[:space:]')"
[ "$HAVE_DSH_VERSION" = "$WANT_DSH_VERSION" ] || die "DSH version mismatch: wanted \${WANT_DSH_VERSION}, got \${HAVE_DSH_VERSION}"
say "dsh installed: \${HAVE_DSH_VERSION}"

# 3) 装 pnpm：DSH 的插件管理器（「添加插件」/ 插件更新）是转发给 pnpm 执行的，
#    只装 @deepseek-ai/dsh 不会带 pnpm；缺它时界面报 spawn pnpm ENOENT。
#    固定在 $DIR 里并让 $DIR/node_modules/.bin 留在 PATH 最前，DSH 启动后能找到。
if [ ! -x "$DIR/node_modules/.bin/pnpm" ]; then
  say "installing pnpm ..."
  pnpm_installed=0
  for REG in ${DSH_NPM_REGISTRIES.join(' ')}; do
    if (cd "$DIR" && npm install --no-audit --no-fund --loglevel=error --registry "$REG" pnpm@12.31.0 > "$LOGS/npm-pnpm.log" 2>&1); then
      pnpm_installed=1
      say "pnpm install ok via $REG"
      break
    fi
    say "pnpm install failed via $REG, trying next"
  done
  if [ "$pnpm_installed" != "1" ]; then
    tail -25 "$LOGS/npm-pnpm.log" >&2 || true
    die "pnpm install failed (the DSH plugin manager cannot work without pnpm)"
  fi
fi
[ -x "$DIR/node_modules/.bin/pnpm" ] || die "pnpm binary missing after install"
command -v pnpm >/dev/null 2>&1 || die "pnpm is installed but not on PATH"
say "pnpm installed: $(pnpm --version 2>/dev/null | head -1)"

# 4) 写 profile。
cp "$DIR/profile-package.json" "$DSH_HOME/profiles/web/package.json"
cp "$DIR/cordis.patch.yml" "$DSH_HOME/profiles/web/cordis.patch.yml"

# 5) 固定 token 补丁（候选路径已覆盖顶层与嵌套两种布局）。
node "$DIR/pin-token.cjs" || say "WARN: token pin patch failed"

# 6) 起 DSH：绑容器具体 IP（0.0.0.0 会被 DSH 拒绝），入口走 CNB 端口预览。
HOSTPART="\${DSH_PUBLIC_URL#*://}"
HOSTPART="\${HOSTPART%%/*}"
[ -n "$HOSTPART" ] || HOSTPART="localhost"
say "starting DSH on \${DSH_BIND_HOST}:${DSH_WEB_PORT} public=\${DSH_PUBLIC_URL}"
setsid nohup "$DIR/node_modules/.bin/dsh" --profile web --no-open \\
  --host "$DSH_BIND_HOST" --port ${DSH_WEB_PORT} \\
  --public-url "\${DSH_PUBLIC_URL}/" \\
  --trusted-host "$HOSTPART" \\
  --trusted-host "127.0.0.1:${DSH_WEB_PORT}" \\
  --trusted-host "\${DSH_BIND_HOST}:${DSH_WEB_PORT}" \\
  > "$LOGS/dsh.log" 2>&1 < /dev/null &
DSH_PID=$!
say "dsh pid=$DSH_PID"

# 7) 等就绪：优先用固定的 DSH_WEB_TOKEN，日志里的值做兜底。
for i in $(seq 1 180); do
  if printf '%s' "$DSH_WEB_TOKEN" > /tmp/dsh-token; then
    if curl -s -o /dev/null -m 2 -w '%{http_code}' "http://\${DSH_BIND_HOST}:${DSH_WEB_PORT}/" 2>/dev/null | grep -qE '^[234][0-9][0-9]$'; then
      say "DSH listening"
      break
    fi
  fi
  if [ "$i" -gt 20 ] && ! kill -0 "$DSH_PID" >/dev/null 2>&1; then
    tail -20 "$LOGS/dsh.log" >&2 || true
    die "DSH process exited early; see $LOGS/dsh.log"
  fi
  sleep 1
done
CODE="$(curl -s -o /dev/null -m 3 -w '%{http_code}' "http://\${DSH_BIND_HOST}:${DSH_WEB_PORT}/" 2>/dev/null || true)"
[ "$CODE" = "401" ] || [ "$CODE" = "200" ] || [ "$CODE" = "302" ] || [ "$CODE" = "303" ] || {
  tail -30 "$LOGS/dsh.log" >&2 || true
  die "DSH is not listening on \${DSH_BIND_HOST}:${DSH_WEB_PORT} (HTTP $CODE)"
}
printf '%s' "$DSH_WEB_TOKEN" > /tmp/dsh-token
say "setup done (DSH HTTP $CODE)"
`
}

/** 仓库根 README 的文本（不写 key、不写 token）。 */
export function dshReadme({ repo, models = DSH_MODELS } = {}) {
  const rows = dshModels(models)
    .map((model) => `| \`${model.id}\` | ${model.label} | ${model.efforts.join(' / ')} | ${model.contextWindow} | ${model.maxTokens} | 文字 + 图片 |`)
    .join('\n')
  return `# DSH Agent

由 [dsh-cnb](https://github.com/useragent-1/dsh-cnb) 模板市场部署到 CNB 云仓库 \`${repo ?? '(未指定)'}\`。
这是「DSH Agent」内置模板生成的环境：里面已经装好并配置好 DeepSeek​ Harness Web 与 ${models.length} 个模型，
不需要再填模型配置，打开即用。

## 里面有什么

- **全新的 DSH 环境**：固定 DSH ${DSH_PACKAGE.split('@').pop()}；每次环境启动都会先清掉旧的
  \`~/.dsh\` 运行记录（profile、会话、凭证、插件状态），不会沿用旧 provider 或旧插件。
- **DSH Web**：监听 ${DSH_WEB_PORT} 端口（实际绑定容器地址），经 CNB 端口预览对外。
  登录 token 在环境启动时固定生成，部署面板会给出免 token 直接打开的 \`?token=\` 链接。
- **pnpm**：DSH 自带的插件管理器（「添加插件」/ 插件更新）靠 \`pnpm\` 执行，环境里已把它装在
  \`/workspace/${DSH_DIR}/node_modules/.bin\` 并放进 DSH 的 PATH，不必再手动装。
- **本机 CNB 网关**：\`127.0.0.1:${DSH_GATEWAY_PORT}\`，把 DSH 的 OpenAI 兼容请求转发到
  \`https://api.cnb.cool/<repo>/-/ai-ide/v2/chat/completions\`。网关 key 由本机每次部署随机生成，
  写在仓库根 \`.cnb.yml\` 的 \`env.DSH_GW_KEY\`；模型调用所需的 CNB 令牌来自平台注入的
  \`CNB_TOKEN\`，**不落盘、不进仓库、不进日志**。
- **${models.length} 个模型**（每个模型声明自己的推理档位，图片输入全开）：

| 模型 id | 名称 | 推理档位 | 上下文 | 最大输出 | 输入 |
| --- | --- | --- | --- | --- | --- |
${rows}

默认模型 \`${DSH_DEFAULT_MODEL}\`，默认推理档位 \`${DSH_DEFAULT_EFFORT}\`。

## 怎么用

1. 在 dsh 的「模板市场」里部署本模板，等结果里出现「打开 DSH Web」按钮，点它即可。
2. 链接形如 \`https://<前缀>-${DSH_WEB_PORT}.cnb.run/?token=...\`，里面带登录 token，
   **请勿分享给他人**；token 在环境启动时生成，环境重建后会变化。
3. 需要再拿一次地址时，在「模板市场 → 部署记录」里点「刷新地址」。
4. 侧边栏「插件」里点「安装插件」即可正常搜索和安装插件（环境里已经装好 pnpm）。

## 怎么改

- 模型清单、推理档位、图片输入、profile 配置与安装/启动脚本都内嵌在 \`.cnb.yml\` 的 stage 里
  （以 gzip+base64 写入 \`.market/dsh-agent/\`，每次环境启动都会还原，请不要直接改那里）。
- 改网关 key：编辑 \`.cnb.yml\` 里 \`env.DSH_GW_KEY\` 的值（或删掉重新部署生成），提交后重启环境。
- 改模型：重新部署一次模板即可（模型表由 dsh-cnb 插件的 \`lib/dsh-template.js\` 生成）；
  也可在环境内临时编辑 \`~/.dsh/profiles/web/cordis.patch.yml\` 后重启 DSH，但重启环境会还原。
- 端口对外：CNB 端口预览只映射 \`${DSH_WEB_PORT}\`；网关 \`${DSH_GATEWAY_PORT}\` 只监听回环，不对外暴露。

## 排查

环境内日志在 \`/workspace/${DSH_DIR}/logs/\`（\`setup.log\`、\`npm.log\`、\`dsh.log\`、\`gateway.log\`）。
构建日志可在 dsh 的部署结果里点「构建日志」查看。

## 端口清单

- \`${DSH_WEB_PORT}\`（DSH Web，对外）
- \`${DSH_GATEWAY_PORT}\`（本机网关，仅回环）
`
}

/**
 * 生成部署用的 `.cnb.yml`。
 *
 * 结构：
 *   $: vscode:  —— 手动点「云原生开发」时也按这份配置起环境；
 *   main: api_trigger: —— 部署时由 OpenAPI 触发。
 * 两段共用同一个 YAML 锚点 `&marketDshStages`，所以脚本只写一次，体积可控。
 *
 * stage 里会把 `.market/dsh-agent/` 下的文件按 gzip+base64 还原，然后**前台**跑
 * `setup.sh`（装 DSH 约 1 分钟、起进程、等端口监听），最后打标记行退出。
 * 之所以让 stage 等到监听再退出：采集端看到 `MARKET_READY=1` 就立刻做公网探测，
 * 那时 DSH 必须已经在监听；DSH 进程用 `setsid nohup` 拉起，stage 结束后继续活着。
 *
 * @param {{ key: string, cpus?: number, keepalive?: string, models?: string[], defaultModel?: string, defaultEffort?: string, image?: string }} input
 */
export function buildDshCnbYml(input) {
  const cpus = runnerCpus(input.cpus, 4)
  const keepalive = input.keepalive ?? '18h'
  const models = input.models ?? DSH_MODELS
  const defaultModel = input.defaultModel ?? DSH_DEFAULT_MODEL
  const defaultEffort = input.defaultEffort ?? DSH_DEFAULT_EFFORT
  const image = input.image ?? 'cnbcool/default-dev-env:latest'
  const files = [
    ...dshGatewayFiles(),
    { path: 'setup.sh', content: dshSetupScript() },
    { path: 'pin-token.cjs', content: dshTokenPatchScript() },
    { path: 'profile-package.json', content: dshProfilePackage() },
    { path: 'cordis.patch.yml', content: dshProfilePatch({ models, defaultModel, defaultEffort }) },
  ]
  const lines = []
  lines.push('cd /workspace')
  lines.push('set -u')
  lines.push(`DIR="\${DSH_AGENT_DIR:-/workspace/${DSH_DIR}}"`)
  lines.push('mkdir -p "$DIR/logs" /data/home')
  for (const file of files) {
    const b64 = gzipSync(Buffer.from(file.content, 'utf8'), { level: 9 }).toString('base64')
    lines.push(`printf '%s' '${b64}' | base64 -d | gzip -d > "$DIR/${file.path}"`)
  }
  lines.push('chmod 0644 "$DIR"/*.js "$DIR"/*.mjs "$DIR"/*.cjs "$DIR"/*.json "$DIR"/*.yml "$DIR"/*.sh')
  lines.push('chmod 0755 "$DIR/setup.sh"')
  lines.push('')
  lines.push('export DSH_GW_KEY="${DSH_GW_KEY:-}"')
  lines.push(`export DSH_MODELS="\${DSH_MODELS:-${models.join(',')}}"`)
  lines.push(`export DSH_DEFAULT_MODEL="\${DSH_DEFAULT_MODEL:-${defaultModel}}"`)
  lines.push(`export DSH_DEFAULT_EFFORT="\${DSH_DEFAULT_EFFORT:-${defaultEffort}}"`)
  lines.push('export DSH_PUBLIC_URL="${CNB_VSCODE_PROXY_URI:-}"')
  lines.push(`export DSH_PUBLIC_URL="$(printf '%s' "$DSH_PUBLIC_URL" | sed 's|{{port}}|${DSH_WEB_PORT}|g')"`)
  lines.push('export DSH_BIND_HOST="$(hostname -I 2>/dev/null | awk \'{print $1}\')"')
  lines.push('if [ -z "$DSH_BIND_HOST" ]; then DSH_BIND_HOST="$(ip -4 addr 2>/dev/null | awk \'/inet /{print $2}\' | cut -d/ -f1 | head -1)"; fi')
  lines.push('if [ -z "$DSH_BIND_HOST" ]; then echo "MARKET_ERROR=cannot determine container IP"; exit 1; fi')
  lines.push('export DSH_BIND_HOST')
  lines.push('if [ -z "$DSH_PUBLIC_URL" ] || [ "$DSH_PUBLIC_URL" = "${CNB_VSCODE_PROXY_URI:-}" ]; then')
  lines.push('  echo "MARKET_WARN=CNB_VSCODE_PROXY_URI is missing; DSH --public-url falls back to local"')
  lines.push('  DSH_PUBLIC_URL="http://${DSH_BIND_HOST}:${DSH_WEB_PORT}"')
  lines.push('fi')
  lines.push('export DSH_PUBLIC_URL')
  lines.push('export DSH_WEB_TOKEN="$(node -e \'process.stdout.write(require("node:crypto").randomBytes(32).toString("base64url"))\')"')
  lines.push('')
  lines.push('echo "MARKET_PORT=8801"')
  lines.push('echo "MARKET_PORT_OK=8801"')
  lines.push('if bash "$DIR/setup.sh"; then')
  lines.push('  echo "MARKET_URL=${DSH_PUBLIC_URL}"')
  lines.push('  echo "MARKET_DSH_TOKEN=${DSH_WEB_TOKEN}"')
  lines.push('  echo "MARKET_READY=1"')
  lines.push('else')
  lines.push('  echo "MARKET_ERROR=DSH setup failed; see stage log and $DIR/logs"')
  lines.push('  exit 1')
  lines.push('fi')
  const script = lines.join('\n')
  const pad = (text) => text.split('\n').map((line) => (line === '' ? '' : `            ${line}`)).join('\n')
  const stage = [
    '      stages: &marketDshStages',
    '        - name: start DSH Agent',
    '          script: |',
    pad(script),
  ].join('\n')
  const envBlock = [
    '      env:',
    `        DSH_GW_KEY: ${JSON.stringify(input.key)}`,
    `        DSH_MODELS: ${JSON.stringify(models.join(','))}`,
    `        DSH_DEFAULT_MODEL: ${JSON.stringify(defaultModel)}`,
    `        DSH_DEFAULT_EFFORT: ${JSON.stringify(defaultEffort)}`,
  ].join('\n')
  return `# 由 dsh-cnb 内置模板「DSH Agent」自动生成。
#
# 这个仓库里跑的是一个预配置好的 DeepSeek​ Harness Web：
#   · 本机 CNB 网关（127.0.0.1:${DSH_GATEWAY_PORT}，令牌取平台注入的 CNB_TOKEN，不落盘）
#   · DSH Web 直接监听 ${DSH_WEB_PORT} 并对外（CNB 端口预览），登录 token 固定并由部署流程采集
#   · ${models.length} 个模型，各自带推理档位，图片输入全开
#
# 环境规格：${cpus} 核 / ${cpus * 2}G
# 模型清单：${models.join(', ')}
$:
  vscode:
    - runner:
        cpus: ${cpus}
      docker:
        image: ${image}
      services:
        - name: vscode
          options:
            keepAliveTimeout: ${keepalive}
${envBlock}
${stage}
main:
  api_trigger:
    - runner:
        cpus: ${cpus}
      docker:
        image: ${image}
      services:
        - name: vscode
          options:
            keepAliveTimeout: ${keepalive}
${envBlock}
      stages: *marketDshStages
`
}

export function dshGatewayFiles() {
  return [
    { path: 'gateway-proxy.js', content: readFileSync(join(here, 'gateway-proxy.js'), 'utf8') },
    { path: 'model-guard.js', content: readFileSync(join(here, 'model-guard.js'), 'utf8') },
    { path: 'image-guard.js', content: readFileSync(join(here, 'image-guard.js'), 'utf8') },
    { path: 'model-catalog.js', content: readFileSync(join(here, 'model-catalog.js'), 'utf8') },
    { path: 'gateway.mjs', content: dshGatewayScript() },
  ]
}
