import { gzipSync } from 'node:zlib'
import { DSH_DEFAULT_MODEL, DSH_GATEWAY_PORT, DSH_MODELS, dshGatewayFiles } from './dsh-template.js'

const url = `http://market-cnb-ai:${DSH_GATEWAY_PORT}/v1`
const model = DSH_DEFAULT_MODEL
const models = DSH_MODELS.join(',')
const modelKey = /^(?:OPENAI_API_KEY|LLM_API_KEY|ZEABUR_AI_?HUB_API_KEY)$/
const managed = /^(?:(?:OPENAI|LLM|ANTHROPIC|MISTRAL|DEEPSEEK|GEMINI|GOOGLE_AI_STUDIO|GROQ|TOGETHER|OPENROUTER|ZEABUR_AI_?HUB)_(?:API_KEY|KEY|API_BASE|BASE_URL|API_BASE_URL|API_ENDPOINT|MODEL|PROVIDER)|AGENT_MODEL|ZEROCLAW_MODEL)$/

// Only Chat Completions can be routed to the CNB gateway. Keep independent
// services (e.g. voice recognition and search) visible on mixed templates.
const external = new Map([
  [['KMFMPR', 'S09JF8', 'WUWK3K', 'RW99XV'], 'Gemini 原生接口及密钥'],
  [['5LDAVF', 'KLCX86', 'Z7TQIR', '1E1Y97', '0KHVFA', 'D4PKTE'], 'Claude 授权或 Anthropic 兼容服务'],
  [['4BL5CO', '9482PG', 'RF09H0'], 'Codex 登录或支持 Responses 的模型服务'],
  [['R2R9BA'], '阿里云百炼及金融数据源'],
  [['LSJA84'], 'OpenRouter 及视觉服务'],
  [['KLC6B6'], 'emaki 视频生成接口'],
  [['12LLKI'], 'Telegram，Kiro Pro+ 另需授权'],
  [['UQSMOJ'], 'Grok 服务'],
  [['DBF21M', '580W5X'], 'ChatGPT 账户或上游服务'],
  [['OSPC37'], 'Anthropic 原生接口，OpenAI 选项不能代替必填配置'],
  [['ENT880'], '可选的语音输入需要 Groq，文字对话使用 CNB'],
  [['H126IM'], 'Gemini 或向量服务，聊天模型使用 CNB'],
  [['1LSRA6'], 'Zep 记忆服务，聊天模型使用 CNB'],
].flatMap(([codes, reason]) => codes.map(code => [code, reason])))

export function externalService(template) {
  return external.get(template.c) ?? null
}

// No generic API_KEY replacement: trading, storage and login keys are unrelated.
const profiles = {
  WDW3RS: { HINDSIGHT_API_LLM_PROVIDER: 'openai', HINDSIGHT_API_LLM_BASE_URL: url, HINDSIGHT_API_LLM_MODEL: model },
  OSWTT7: { ENABLE_OPENAI_API: 'true', OPENAI_API_BASE_URLS: url, DEFAULT_MODELS: model },
  '2TW3ZN': { LLM_PROVIDER: 'generic-openai', GENERIC_OPEN_AI_BASE_PATH: url, GENERIC_OPEN_AI_MODEL_PREF: model, GENERIC_OPEN_AI_MODEL_TOKEN_LIMIT: '8192' },
  VZGGTI: { OPENAI_PROXY_URL: url, OPENAI_MODEL_LIST: '-all,+' + DSH_MODELS.join(',+') },
  FGYYQW: { OPENAI_PROXY_URL: url },
  '4ZDZET': { OPENAI_PROXY_URL: url },
  '11VGDH': { API_BASE_URL: url, ZEROCLAW_MODEL: model, PROVIDER: 'openai' },
  '0X2ZY8': { ENDPOINTS: 'openAI', OPENAI_REVERSE_PROXY: url + '/chat/completions', OPENAI_MODELS: models },
  Z7QFT0: { AI_PROVIDER: 'openai', AI_MODEL: model },
  EH3W1O: { INFERENCE_TEXT_MODEL: model, INFERENCE_IMAGE_MODEL: model },
  K1Y73H: { OPENAI_API_MODEL: model },
  MZ6RJE: {}, '70RI89': {}, K9XL7P: {}, F6PMCU: {}, '1LSRA6': {},
}
profiles.UU5HB2 = profiles['0X2ZY8']
profiles.WB1I15 = profiles.EH3W1O

export function marketGateway(template) {
  const code = template.c
  if (['4BL5CO', 'OSPC37'].includes(code)) return null
  const keys = (template.v ?? []).map(v => v.k)
  if (!Object.hasOwn(profiles, code) && !keys.some(k => modelKey.test(k))) return null
  return { url, model, models: DSH_MODELS }
}

export function managedVariable(template, key) {
  if (template.c === 'ENT880' && key === 'GROQ_API_KEY') return false
  if (template.c === 'H126IM' && key === 'GEMINI_API_KEY') return false
  return managed.test(key) || (['11VGDH', 'VZGGTI', 'K1Y73H'].includes(template.c) && ['API_KEY', 'API_BASE_URL'].includes(key))
}

export function gatewayTarget(template, service, primary) {
  if (['E7E45J', 'TP40XP', '6Y1ZUG'].includes(template.c)) return /^(api|worker)$/i.test(service.n)
  return primary
}

export function gatewayEnv(template) {
  const env = { OPENAI_BASE_URL: url, OPENAI_API_BASE: url, OPENAI_MODEL: model, ...profiles[template.c] }
  const secrets = ['OPENAI_API_KEY']
  const keys = (template.v ?? []).map(v => v.k)
  if (keys.includes('LLM_API_KEY') || ['K9XL7P', 'F6PMCU'].includes(template.c)) {
    Object.assign(env, { LLM_BASE_URL: url, LLM_MODEL: model })
    secrets.push('LLM_API_KEY')
  }
  if (keys.includes('LLM_PROVIDER')) env.LLM_PROVIDER = 'openai'
  if (keys.includes('AGENT_MODEL')) env.AGENT_MODEL = 'openai/' + model
  if (template.c === 'WDW3RS') secrets.push('HINDSIGHT_API_LLM_API_KEY')
  if (template.c === 'OSWTT7') secrets.push('OPENAI_API_KEYS')
  if (template.c === '2TW3ZN') secrets.push('GENERIC_OPEN_AI_API_KEY')
  if (template.c === '11VGDH') secrets.push('API_KEY')
  if (['E7E45J', 'TP40XP', '6Y1ZUG'].includes(template.c)) Object.assign(env, { MODEL_NAME: model, MODEL_NAME_SMALL: model })
  return { env, secrets }
}

// Node runs inside the application network. Receive the short-lived CNB
// credential through a FIFO so docker inspect and the repository omit it.
const bootstrap = String.raw`
import fs from "node:fs"
import { execFileSync } from "node:child_process"
import { gunzipSync } from "node:zlib"
execFileSync("mkfifo", ["-m", "600", "input"])
const [token, repo, key, api, data] = fs.readFileSync("input", "utf8").trim().split("\n")
fs.unlinkSync("input")
Object.assign(process.env, {
  CNB_TOKEN: token, CNB_REPO_SLUG: repo, CNB_API_ENDPOINT: api,
  AGENT_GW_KEY: key, AGENT_GW_HOST: "0.0.0.0",
})
for (const file of JSON.parse(gunzipSync(Buffer.from(data, "base64")))) {
  fs.writeFileSync(file.path, file.content)
}
await import("./gateway.mjs")
`

let bundle
export const gatewayImage = 'node:24-alpine'
export function gatewayStage(network) {
  bundle ??= gzipSync(JSON.stringify(dshGatewayFiles())).toString('base64')
  return `set +x
gw_fail() { echo "MARKET_ERROR=CNB model gateway: $1"; exit 1; }
[ -n "\${CNB_TOKEN:-}" ] && [ -n "\${CNB_REPO_SLUG:-}" ] || gw_fail "missing CNB_TOKEN or CNB_REPO_SLUG"
_market_key=$(od -An -N32 -tx1 /dev/urandom | tr -d ' \\n')
[ "\${#_market_key}" = 64 ] || gw_fail "key generation failed"
docker rm -f market-cnb-ai >/dev/null 2>&1 || true
docker run -d --name market-cnb-ai --network ${network} --user node -w /tmp --init ${gatewayImage} node --input-type=module -e '${bootstrap}' >/dev/null || gw_fail "container start failed"
{
  printf '%s\\n' "$CNB_TOKEN" "$CNB_REPO_SLUG" "$_market_key" "\${CNB_API_ENDPOINT:-https://api.cnb.cool}"
  echo '${bundle}'
} | docker exec -i market-cnb-ai sh -c '
  for i in 1 2 3 4 5; do [ -p /tmp/input ] && exec timeout 10 sh -c "cat > /tmp/input"; sleep 1; done; exit 1
' || gw_fail "initialization failed"
docker exec market-cnb-ai node --input-type=module -e '
  for (let i = 0; i < 10; i++) {
    try {
      const res = await fetch("http://127.0.0.1:${DSH_GATEWAY_PORT}/health", { signal: AbortSignal.timeout(1500) })
      if (res.ok && (await res.json()).credential === "ready") process.exit(0)
    } catch {}
    await new Promise(r => setTimeout(r, 1000))
  }
  process.exit(1)
' || gw_fail "health check failed"`
}
